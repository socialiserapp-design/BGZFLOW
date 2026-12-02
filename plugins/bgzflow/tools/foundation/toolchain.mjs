import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { collectChangeSet, isGeneratedOrVendoredPath, isSensitivePath, isEnvFilePath } from './standard-checks.mjs';
import { baselinePath, evaluateBaseline, resetBaseline } from './baseline.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_DIR = path.join(HERE, 'toolchain-configs');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(HERE, 'toolchain-manifest.json'), 'utf8'));

export const CHECK_FIELDS = ['lint', 'format', 'complexity', 'silentFailure', 'boundaries', 'deadCode', 'duplication', 'secrets', 'security'];
const JS_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx']);
const DEFAULT_TIMEOUT_MS = 300000;
const DEAD_CODE_TIMEOUT_MS = 600000;
// A pnpm audit of a large workspace took about three minutes on a busy machine.
const AUDIT_TIMEOUT_MS = 600000;
const OUTPUT_MAX_BUFFER = 256 * 1024 * 1024;
const FINDING_CAP = 20;
const statusCache = new Map();

export function toolchainDir() {
  const fromEnv = process.env.BGZ_TOOLCHAIN_DIR;
  if (typeof fromEnv === 'string' && fromEnv.trim()) return path.resolve(fromEnv.trim());
  return path.join(os.homedir(), '.bgzflow', 'toolchain');
}

function toolchainRoot() {
  return path.join(toolchainDir(), 'v' + MANIFEST.schemaVersion);
}

function binPath(tool) {
  const spec = MANIFEST.tools[tool];
  return path.join(toolchainRoot(), 'node_modules', spec.package, spec.bin);
}

export function runProcess(command, args, { cwd, timeoutMs = DEFAULT_TIMEOUT_MS, shell = false, maxBuffer = OUTPUT_MAX_BUFFER, env } = {}) {
  const res = spawnSync(command, args, {
    cwd,
    shell,
    env: env ? { ...process.env, ...env } : process.env,
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer,
  });
  // ENOBUFS means the tool wrote more than the buffer: a size problem, never a timeout.
  const outputTooLarge = Boolean(res.error && res.error.code === 'ENOBUFS');
  const timedOut = Boolean(res.error && !outputTooLarge && (res.error.code === 'ETIMEDOUT' || res.signal === 'SIGTERM'));
  return {
    ok: !res.error && res.status === 0,
    code: res.status,
    stdout: String(res.stdout || ''),
    stderr: String(res.stderr || ''),
    timedOut,
    outputTooLarge,
    error: res.error,
  };
}

function firstLine(text) {
  const clean = String(text || '').replace(/\u001b\[[0-9;]*m/g, '');
  for (const line of clean.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed) return trimmed.slice(0, 300);
  }
  return '';
}

export function tooLargeReason() {
  return 'tool output was too large to read (over 256 MB)';
}

function failureReason(res) {
  if (res.error && res.error.code === 'ENOBUFS') return tooLargeReason();
  const line = firstLine(res.stderr) || firstLine(res.stdout);
  if (line) return line;
  if (res.error && res.error.message) return String(res.error.message).slice(0, 300);
  return 'tool exited with code ' + String(res.code);
}

function timeoutReason(timeoutMs) {
  return 'timed out after ' + timeoutMs + 'ms';
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function normalizeRel(value, cwd) {
  if (!value) return '';
  let rel = String(value).replace(/\\/g, '/');
  const root = path.resolve(cwd).replace(/\\/g, '/');
  if (rel.startsWith(root + '/')) rel = rel.slice(root.length + 1);
  rel = rel.replace(/^\.\//, '');
  return rel;
}

function publicFinding(finding) {
  return {
    file: String(finding.file || ''),
    line: Number(finding.line) || 0,
    rule: String(finding.rule || ''),
    message: String(finding.message || '').slice(0, 300),
  };
}

function sanitizeMessage(text) {
  return String(text || '').replace(/[A-Za-z0-9_@+=/.-]{32,}/g, '[redacted]').slice(0, 300);
}

export function toolchainStatus() {
  const root = toolchainRoot();
  if (statusCache.has(root)) return statusCache.get(root);
  const tools = {};
  for (const name of Object.keys(MANIFEST.tools)) {
    const spec = MANIFEST.tools[name];
    // Reading the installed package version is fast on a busy machine; running every binary to ask its version is not.
    const bin = binPath(name);
    const pkgFile = path.join(toolchainRoot(), 'node_modules', spec.package, 'package.json');
    let found = null;
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
      found = typeof pkg.version === 'string' ? pkg.version : null;
    } catch {
      found = null;
    }
    const ok = Boolean(fs.existsSync(bin) && found && found.includes(spec.version));
    tools[name] = { wanted: spec.version, found, ok };
  }
  const packages = {};
  for (const spec of MANIFEST.packages) {
    const pkgFile = path.join(toolchainRoot(), 'node_modules', spec.name, 'package.json');
    let found = null;
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
      found = typeof pkg.version === 'string' ? pkg.version : null;
    } catch {
      found = null;
    }
    packages[spec.name] = { wanted: spec.version, found, ok: Boolean(found && found.includes(spec.version)) };
  }
  const result = {
    installed: Object.values(tools).every(t => t.ok) && Object.values(packages).every(p => p.ok),
    manifestVersion: MANIFEST.schemaVersion,
    tools,
    packages,
  };
  statusCache.set(root, result);
  return result;
}

export function installToolchain({ log } = {}) {
  const emit = typeof log === 'function' ? log : () => {};
  const root = toolchainRoot();
  fs.mkdirSync(root, { recursive: true });
  const pkg = {
    name: 'bgzflow-toolchain',
    version: '1.0.0',
    private: true,
    dependencies: Object.fromEntries(MANIFEST.packages.map(p => [p.name, p.version])),
  };
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify(pkg, null, 2) + '\n', 'utf8');
  emit('installing pinned tools into ' + root);
  const res = runProcess('npm install --ignore-scripts --no-audit --no-fund', [], {
    cwd: root,
    timeoutMs: 900000,
    shell: true,
  });
  if (!res.ok) {
    throw new Error('toolchain install failed: ' + (res.timedOut ? 'npm install timed out' : failureReason(res)));
  }
  statusCache.delete(root);
  const status = toolchainStatus();
  const versions = {};
  for (const [name, info] of Object.entries(status.tools)) {
    versions[name] = info.found;
    emit(name + ': ' + (info.found || 'not found'));
  }
  if (!status.installed) throw new Error('toolchain install finished but a tool did not start');
  return { installed: true, dir: root, schemaVersion: MANIFEST.schemaVersion, versions, tools: status.tools };
}

function commandText(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

export function resolveStandardChecks({ codeDir, gatesConfig } = {}) {
  void codeDir;
  const gates = gatesConfig && typeof gatesConfig === 'object' && !Array.isArray(gatesConfig) ? gatesConfig : {};
  const offMap = gates.toolchainOff && typeof gates.toolchainOff === 'object' && !Array.isArray(gates.toolchainOff)
    ? gates.toolchainOff
    : {};
  const resolved = [];
  for (const field of CHECK_FIELDS) {
    const offReason = typeof offMap[field] === 'string' ? offMap[field].trim() : '';
    if (offReason) {
      resolved.push({ field, source: 'off', reason: offReason });
      continue;
    }
    if (field === 'silentFailure' || field === 'secrets') {
      resolved.push({ field, source: 'toolchain' });
      continue;
    }
    const command = commandText(gates[field]);
    if (command) {
      resolved.push({ field, source: 'project', command });
      continue;
    }
    resolved.push({ field, source: 'toolchain' });
  }
  return resolved;
}

function readGatesConfig(cwd) {
  try {
    const file = path.join(cwd, '.bgzflow', 'config.json');
    if (!fs.existsSync(file)) return {};
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return parsed && typeof parsed === 'object' && parsed.gates && typeof parsed.gates === 'object' && !Array.isArray(parsed.gates)
      ? parsed.gates
      : {};
  } catch {
    return {};
  }
}

function addedLineMap(changeSet) {
  const map = new Map();
  for (const item of (changeSet && changeSet.addedLines) || []) {
    if (!item || !item.file) continue;
    if (!map.has(item.file)) map.set(item.file, new Set());
    map.get(item.file).add(Number(item.line));
  }
  return map;
}

function addedLineTexts(changeSet) {
  const map = new Map();
  for (const item of (changeSet && changeSet.addedLines) || []) {
    if (!item || !item.file) continue;
    if (!map.has(item.file)) map.set(item.file, []);
    map.get(item.file).push({ line: Number(item.line) || 0, text: String(item.text || '') });
  }
  return map;
}

function changeHasSource(changeSet) {
  return ((changeSet && changeSet.files) || []).some(entry => entry && entry.path && JS_EXT.has(path.extname(entry.path).toLowerCase()));
}

function changeHasPackageJson(changeSet) {
  return ((changeSet && changeSet.files) || []).some(entry => entry && /(^|\/)package\.json$/.test(String(entry.path || '').replace(/\\/g, '/')));
}

function dependencyFileChanged(changeSet) {
  return ((changeSet && changeSet.files) || []).some(entry => entry && /(^|\/)(package\.json|npm-shrinkwrap\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/.test(String(entry.path || '').replace(/\\/g, '/')));
}

function isNewPath(ctx, rel) {
  const base = ctx.changeSet && ctx.changeSet.base;
  if (!base) return false;
  const res = runProcess('git', ['cat-file', '-e', base + ':' + String(rel).replace(/\\/g, '/')], { cwd: ctx.cwd, timeoutMs: 30000 });
  return !res.ok;
}

function sourceChangeFiles(cwd, changeSet) {
  const files = [];
  for (const entry of (changeSet && changeSet.files) || []) {
    if (!entry || !entry.path) continue;
    if (!JS_EXT.has(path.extname(entry.path).toLowerCase())) continue;
    if (isGeneratedOrVendoredPath(entry.path)) continue;
    if (!fs.existsSync(path.join(cwd, entry.path))) continue;
    files.push(entry.path);
  }
  return [...new Set(files)];
}

// Windows limits one command line to about 32,000 characters, so long file lists run in batches.
const MAX_ARG_CHARS = 20000;
function chunkFiles(files) {
  const chunks = [];
  let current = [];
  let size = 0;
  for (const file of files) {
    const cost = file.length + 3;
    if (current.length > 0 && size + cost > MAX_ARG_CHARS) {
      chunks.push(current);
      current = [];
      size = 0;
    }
    current.push(file);
    size += cost;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

function resultBase(field, source, status, reason, extra = {}) {
  return {
    field,
    source,
    status,
    findings: [],
    newCount: 0,
    knownCount: 0,
    baselineCreated: false,
    reason: reason || '',
    ...extra,
  };
}

function lineResult(field, source, findings) {
  const capped = findings.slice(0, FINDING_CAP).map(publicFinding);
  return {
    field,
    source,
    status: capped.length > 0 ? 'fail' : 'pass',
    findings: capped,
    newCount: capped.length,
    knownCount: 0,
    baselineCreated: false,
    reason: '',
  };
}

// Runs Biome over the files in batches. The result carries every diagnostic, or null when a batch failed.
function runBiome(cwd, mode, files, { only, skip, write, config = 'biome.json', timeoutMs } = {}) {
  const head = [mode];
  if (only) head.push('--only=' + only);
  if (skip) head.push('--skip=' + skip);
  if (write) head.push('--write');
  head.push('--reporter=json', '--max-diagnostics=none', '--config-path', path.join(CONFIG_DIR, config));
  const diagnostics = [];
  let last = { ok: true, code: 0, stdout: '', stderr: '', timedOut: false };
  for (const chunk of chunkFiles(files)) {
    last = runProcess(process.execPath, [binPath('biome'), ...head, ...chunk], { cwd, timeoutMs });
    const parsed = last.timedOut ? null : parseJson(last.stdout);
    if (!parsed || !Array.isArray(parsed.diagnostics)) return { ...last, diagnostics: null };
    for (const diag of parsed.diagnostics) diagnostics.push(diag);
  }
  return { ...last, diagnostics };
}

function biomeDiagnostics(res) {
  return Array.isArray(res.diagnostics) ? res.diagnostics : null;
}

function runLintCheck(field, ctx) {
  if (!ctx.changeSet || ctx.changeSet.skipped) {
    return resultBase(field, 'toolchain', 'skipped', (ctx.changeSet && ctx.changeSet.reason) || 'no change set');
  }
  const files = sourceChangeFiles(ctx.cwd, ctx.changeSet);
  if (files.length === 0) return resultBase(field, 'toolchain', 'pass', '');
  const only = field === 'complexity' ? 'complexity/noExcessiveCognitiveComplexity' : '';
  const skip = field === 'lint' ? 'complexity/noExcessiveCognitiveComplexity' : '';
  const res = runBiome(ctx.cwd, 'lint', files, { only, skip, timeoutMs: ctx.timeoutMs });
  if (res.timedOut) return resultBase(field, 'toolchain', 'error', timeoutReason(ctx.timeoutMs));
  const diags = biomeDiagnostics(res);
  if (!diags) return resultBase(field, 'toolchain', 'error', failureReason(res));
  const added = addedLineMap(ctx.changeSet);
  const findings = [];
  for (const diag of diags) {
    if (String(diag.severity || '') !== 'error') continue;
    const location = diag.location || {};
    const file = normalizeRel(location.path, ctx.cwd);
    const line = Number(location.start && location.start.line) || 1;
    const lines = added.get(file);
    if (!lines || !lines.has(line)) continue;
    findings.push({
      file,
      line,
      rule: String(diag.category || (field === 'complexity' ? 'complexity' : 'lint')),
      message: String(diag.message || 'lint error'),
    });
  }
  return lineResult(field, 'toolchain', findings);
}

function textChangeFiles(cwd, changeSet) {
  const files = [];
  for (const entry of (changeSet && changeSet.files) || []) {
    if (!entry || !entry.path) continue;
    if (isGeneratedOrVendoredPath(entry.path) || isSensitivePath(entry.path)) continue;
    if (!fs.existsSync(path.join(cwd, entry.path))) continue;
    files.push(entry.path);
  }
  return [...new Set(files)];
}

function offsetAt(text, line, column) {
  let offset = 0;
  for (let current = 1; current < line; current++) {
    const next = text.indexOf('\n', offset);
    if (next < 0) return text.length;
    offset = next + 1;
  }
  return Math.min(text.length, offset + Math.max(0, column - 1));
}

function isCatchBlockAt(source, line, column) {
  const offset = offsetAt(source, line, column);
  const before = source.slice(Math.max(0, offset - 500), offset).replace(/\s+$/, '');
  return /\bcatch\s*(?:\([^)]*\))?\s*$/.test(before);
}

function runSilentFailureCheck(ctx) {
  if (!ctx.changeSet || ctx.changeSet.skipped) {
    return resultBase('silentFailure', 'toolchain', 'skipped', (ctx.changeSet && ctx.changeSet.reason) || 'no change set');
  }
  const files = sourceChangeFiles(ctx.cwd, ctx.changeSet);
  if (files.length === 0) return resultBase('silentFailure', 'toolchain', 'pass', '');
  const res = runBiome(ctx.cwd, 'lint', files, {
    only: 'suspicious/noEmptyBlockStatements',
    config: 'biome-silent-failure.json',
    timeoutMs: ctx.timeoutMs,
  });
  if (res.timedOut) return resultBase('silentFailure', 'toolchain', 'error', timeoutReason(ctx.timeoutMs));
  const diags = biomeDiagnostics(res);
  if (!diags) return resultBase('silentFailure', 'toolchain', 'error', failureReason(res));
  const added = addedLineMap(ctx.changeSet);
  const sources = new Map();
  const findings = [];
  for (const diag of diags) {
    if (String(diag.category || '') !== 'lint/suspicious/noEmptyBlockStatements') continue;
    const location = diag.location || {};
    const file = normalizeRel(location.path, ctx.cwd);
    const line = Number(location.start && location.start.line) || 1;
    const column = Number(location.start && location.start.column) || 1;
    const lines = added.get(file);
    if (!lines || !lines.has(line)) continue;
    if (!sources.has(file)) {
      try { sources.set(file, fs.readFileSync(path.join(ctx.cwd, file), 'utf8')); }
      catch { sources.set(file, ''); }
    }
    if (!isCatchBlockAt(sources.get(file), line, column)) continue;
    findings.push({ file, line, rule: 'silentFailure', message: 'empty catch block' });
  }
  return lineResult('silentFailure', 'toolchain', findings);
}

function runSecretsCheck(ctx) {
  if (!ctx.changeSet || ctx.changeSet.skipped) {
    return resultBase('secrets', 'toolchain', 'skipped', (ctx.changeSet && ctx.changeSet.reason) || 'no change set');
  }
  const findings = [];
  const newSensitive = ((ctx.changeSet.sensitiveFiles) || []).filter(item => item && item.isNew).map(item => item.path);
  for (const rel of newSensitive) {
    if (!isEnvFilePath(rel)) continue;
    findings.push({ file: rel, line: 1, rule: 'envFileNotIgnored', message: 'environment file is new and not ignored by git' });
  }
  // New key files are scanned whole by the tool; nothing from them is ever printed.
  const keyFiles = newSensitive.filter(rel => /\.(pem|key)$/i.test(rel));
  const wholeFile = new Set(keyFiles);
  const files = [...textChangeFiles(ctx.cwd, ctx.changeSet), ...keyFiles];
  if (files.length === 0) return lineResult('secrets', 'toolchain', findings);
  const added = addedLineMap(ctx.changeSet);
  for (const chunk of chunkFiles(files)) {
    const res = runProcess(process.execPath, [
      binPath('secretlint'),
      '--secretlintrc', path.join(CONFIG_DIR, 'secretlintrc.json'),
      '--format=json',
      '--no-gitignore',
      ...chunk,
    ], { cwd: ctx.cwd, timeoutMs: ctx.timeoutMs });
    if (res.timedOut) return resultBase('secrets', 'toolchain', 'error', timeoutReason(ctx.timeoutMs));
    const parsed = parseJson(res.stdout);
    if (!Array.isArray(parsed)) return resultBase('secrets', 'toolchain', 'error', failureReason(res));
    collectSecretFindings(parsed, { cwd: ctx.cwd, added, wholeFile, findings });
  }
  return lineResult('secrets', 'toolchain', findings);
}

function collectSecretFindings(parsed, { cwd, added, wholeFile, findings }) {
  for (const entry of parsed) {
    const file = normalizeRel(entry && entry.filePath, cwd);
    const lines = added.get(file);
    const whole = wholeFile.has(file);
    if (!lines && !whole) continue;
    for (const message of (entry && entry.messages) || []) {
      const line = Number(message && message.loc && message.loc.start && message.loc.start.line) || 1;
      if (!whole && !lines.has(line)) continue;
      findings.push({
        file,
        line,
        rule: String((message && message.ruleId) || 'secrets'),
        message: sanitizeMessage(message && message.message),
      });
    }
  }
}

function runDuplicationCheck(ctx) {
  if (!ctx.changeSet || ctx.changeSet.skipped) {
    return resultBase('duplication', 'toolchain', 'skipped', (ctx.changeSet && ctx.changeSet.reason) || 'no change set');
  }
  const files = sourceChangeFiles(ctx.cwd, ctx.changeSet);
  if (files.length === 0) return resultBase('duplication', 'toolchain', 'pass', '');
  const duplicates = [];
  for (const chunk of chunkFiles(files)) {
    const outcome = jscpdDuplicates(ctx, chunk);
    if (outcome.error) return resultBase('duplication', 'toolchain', 'error', outcome.error);
    for (const dup of outcome.duplicates) duplicates.push(dup);
  }
  const added = addedLineMap(ctx.changeSet);
  const findings = [];
  const seen = new Set();
  for (const dup of duplicates) {
    const sides = [dup.firstFile, dup.secondFile].filter(Boolean);
    for (const side of sides) {
      const file = normalizeRel(side.name, ctx.cwd);
      const lines = added.get(file);
      if (!lines) continue;
      const start = Number(side.start) || 1;
      const end = Number(side.end) || start;
      let touches = false;
      for (let line = start; line <= end; line++) {
        if (lines.has(line)) { touches = true; break; }
      }
      if (!touches) continue;
      const key = file + ':' + start;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push({
        file,
        line: start,
        rule: 'duplication',
        message: 'duplicated ' + (dup.lines || '?') + ' lines (' + (dup.tokens || '?') + ' tokens)',
      });
    }
  }
  return lineResult('duplication', 'toolchain', findings);
}

// One jscpd run over one batch of files. The report goes to a temp folder that is always removed.
function jscpdDuplicates(ctx, files) {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bgz-jscpd-'));
  try {
    const res = runProcess(process.execPath, [
      binPath('jscpd'),
      '--config', path.join(CONFIG_DIR, 'jscpd.json'),
      '--reporters', 'json',
      '--output', outDir,
      '--min-tokens', '50',
      '--silent',
      ...files,
    ], { cwd: ctx.cwd, timeoutMs: ctx.timeoutMs });
    if (res.timedOut) return { error: timeoutReason(ctx.timeoutMs) };
    if (res.outputTooLarge) return { error: tooLargeReason() };
    const reportPath = path.join(outDir, 'jscpd-report.json');
    if (!fs.existsSync(reportPath)) return res.ok ? { duplicates: [] } : { error: failureReason(res) };
    const report = parseJson(fs.readFileSync(reportPath, 'utf8'));
    if (!report || !Array.isArray(report.duplicates)) return { error: 'could not read the jscpd report' };
    return { duplicates: report.duplicates };
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

function gitShow(cwd, ref, rel) {
  const res = runProcess('git', ['show', ref + ':' + rel.replace(/\\/g, '/')], { cwd, timeoutMs: 30000 });
  return { exists: res.ok, text: res.stdout };
}

// One Biome run tests every base version, instead of one process per file.
function baseFormattedSet(entries, timeoutMs) {
  if (entries.length === 0) return new Set();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bgz-base-'));
  try {
    const names = new Map();
    entries.forEach((entry, index) => {
      const name = 'base' + index + path.extname(entry.rel).toLowerCase();
      fs.writeFileSync(path.join(dir, name), entry.text, 'utf8');
      names.set(name, entry.rel);
    });
    const res = runBiome(dir, 'format', [...names.keys()], { timeoutMs });
    const diags = biomeDiagnostics(res);
    if (!diags) return new Set(entries.map(entry => entry.rel));
    const unformatted = new Set();
    for (const diag of diags) {
      if (!String(diag.category || '').startsWith('format')) continue;
      const rel = names.get(normalizeRel(diag.location && diag.location.path, dir));
      if (rel) unformatted.add(rel);
    }
    return new Set(entries.map(entry => entry.rel).filter(rel => !unformatted.has(rel)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function runFormatCheck(ctx) {
  if (!ctx.changeSet || ctx.changeSet.skipped) {
    return resultBase('format', 'toolchain', 'skipped', (ctx.changeSet && ctx.changeSet.reason) || 'no change set');
  }
  if (!ctx.changeSet.base) return resultBase('format', 'toolchain', 'skipped', 'no base ref');
  const files = sourceChangeFiles(ctx.cwd, ctx.changeSet);
  if (files.length === 0) return resultBase('format', 'toolchain', 'pass', '');
  const faults = formatFaults(ctx, files);
  if (faults.error) return resultBase('format', 'toolchain', 'error', faults.error);
  return lineResult('format', 'toolchain', faults.findings);
}

// Every format fault in the change, uncapped: new files that are not formatted,
// and files that were formatted at the base and are not now. An old file that was never formatted is left alone.
function formatFaults(ctx, files) {
  const res = runBiome(ctx.cwd, 'format', files, { timeoutMs: ctx.timeoutMs });
  if (res.timedOut) return { error: timeoutReason(ctx.timeoutMs) };
  const diags = biomeDiagnostics(res);
  if (!diags) return { error: failureReason(res) };
  const unformatted = new Set();
  for (const diag of diags) {
    if (!String(diag.category || '').startsWith('format')) continue;
    unformatted.add(normalizeRel(diag.location && diag.location.path, ctx.cwd));
  }
  const findings = [];
  const pending = [];
  for (const file of unformatted) {
    if (!files.includes(file)) continue;
    const shown = gitShow(ctx.cwd, ctx.changeSet.base, file);
    if (!shown.exists) {
      findings.push({ file, line: 1, rule: 'format', message: 'new file is not formatted' });
      continue;
    }
    pending.push({ rel: file, text: shown.text });
  }
  const formattedAtBase = baseFormattedSet(pending, ctx.timeoutMs);
  for (const entry of pending) {
    if (formattedAtBase.has(entry.rel)) {
      findings.push({ file: entry.rel, line: 1, rule: 'format', message: 'previously formatted file is no longer formatted' });
    }
  }
  return { findings };
}

// Only changed source files are cruised, so dependency-cruiser follows their imports instead of the whole disk.
// A cycle or an unresolvable import is new only when the import that makes it sits on an added line.
function nearestTsConfig(cwd, rel) {
  const root = path.resolve(cwd);
  let dir = path.dirname(path.resolve(root, rel));
  while (true) {
    const within = path.relative(root, dir);
    if (within.startsWith('..') || path.isAbsolute(within)) return '';
    const candidate = path.join(dir, 'tsconfig.json');
    if (fs.existsSync(candidate)) return candidate;
    if (dir === root) return '';
    const parent = path.dirname(dir);
    if (parent === dir) return '';
    dir = parent;
  }
}

function typescriptSupportInstalled() {
  return fs.existsSync(path.join(toolchainRoot(), 'node_modules', 'typescript', 'package.json'));
}

function resolvesJsSpecifierToTypeScript(cwd, from, spec) {
  if (!/\.(js|jsx|mjs|cjs)$/.test(spec)) return false;
  const base = path.resolve(path.dirname(path.join(cwd, from)), spec);
  const candidates = spec.endsWith('.js') ? ['.ts', '.tsx'] : spec.endsWith('.jsx') ? ['.tsx', '.ts'] : spec.endsWith('.mjs') ? ['.mts', '.ts'] : ['.cts', '.ts'];
  return candidates.some(ext => fs.existsSync(base.replace(/\.(js|jsx|mjs|cjs)$/, ext)));
}

// React Native reads './Button' from Button.ios.tsx, Button.android.tsx or Button.native.tsx.
const PLATFORM_FILE = /\.(ios|android|native|web|macos|windows)\.(ts|tsx|js|jsx)$/;
function resolvesToPlatformFile(cwd, from, spec) {
  const target = path.resolve(path.dirname(path.join(cwd, from)), spec);
  const places = [[path.dirname(target), path.basename(target)], [target, 'index']];
  return places.some(([dir, name]) => fs.existsSync(dir) && fs.statSync(dir).isDirectory()
    && fs.readdirSync(dir).some(entry => PLATFORM_FILE.test(entry) && entry.replace(PLATFORM_FILE, '') === name));
}

function runBoundariesCheck(ctx) {
  if (!ctx.changeSet || ctx.changeSet.skipped) {
    return resultBase('boundaries', 'toolchain', 'skipped', (ctx.changeSet && ctx.changeSet.reason) || 'no change set');
  }
  const files = sourceChangeFiles(ctx.cwd, ctx.changeSet);
  if (files.length === 0) return resultBase('boundaries', 'toolchain', 'pass', 'no changed source file');
  if (!typescriptSupportInstalled()) {
    return resultBase('boundaries', 'toolchain', 'error', 'TypeScript support is missing from the standard toolchain: run bgz toolchain install');
  }
  const addedText = addedLineTexts(ctx.changeSet);
  const groups = new Map();
  for (const file of files) {
    const tsConfig = nearestTsConfig(ctx.cwd, file);
    if (!groups.has(tsConfig)) groups.set(tsConfig, []);
    groups.get(tsConfig).push(file);
  }
  const findings = [];
  const seen = new Set();
  for (const [tsConfig, groupFiles] of groups) {
    for (const chunk of chunkFiles(groupFiles)) {
      const cruise = withTsConfig => {
        const args = [
          binPath('dependency-cruiser'),
          '--config', path.join(CONFIG_DIR, 'dependency-cruiser.json'),
          '--output-type', 'json',
          '--no-progress',
        ];
        if (withTsConfig) args.push('--ts-config', tsConfig);
        args.push(...chunk);
        const run = runProcess(process.execPath, args, { cwd: ctx.cwd, timeoutMs: ctx.timeoutMs });
        const json = run.timedOut || run.outputTooLarge ? null : parseJson(run.stdout);
        return { run, parsed: json && Array.isArray(json.modules) ? json : null };
      };
      let { run: res, parsed } = cruise(Boolean(tsConfig));
      // A tsconfig that extends a package this worktree has not installed cannot be read.
      // Relative imports and their cycles need no tsconfig, so the check runs again without it.
      if (!parsed && tsConfig && !res.timedOut && !res.outputTooLarge) ({ run: res, parsed } = cruise(false));
      if (res.timedOut) return resultBase('boundaries', 'toolchain', 'error', timeoutReason(ctx.timeoutMs));
      if (res.outputTooLarge) return resultBase('boundaries', 'toolchain', 'error', tooLargeReason());
      if (!parsed) return resultBase('boundaries', 'toolchain', 'error', failureReason(res));
      for (const module of parsed.modules) {
        const from = normalizeRel(module.source, ctx.cwd);
        const lines = addedText.get(from);
        if (!lines) continue;
        for (const dep of module.dependencies || []) {
          const rules = Array.isArray(dep.rules) ? dep.rules.map(r => String(r.name || '')).filter(Boolean) : [];
          // The config's rules decide: a cycle that runs only through type imports breaks no rule.
          if (rules.length === 0) continue;
          const spec = String(dep.module || '');
          if (!spec) continue;
          const hit = lines.find(item => item.text.includes(spec));
          if (!hit) continue;
          const circular = rules.includes('no-circular');
          if (!circular) {
            const relative = spec.startsWith('./') || spec.startsWith('../');
            if (!relative || spec.includes('?')) continue;
            if (resolvesJsSpecifierToTypeScript(ctx.cwd, from, spec)) continue;
            if (resolvesToPlatformFile(ctx.cwd, from, spec)) continue;
          }
          const rule = circular ? 'circular import' : 'unresolvable import';
          const key = 'boundaries|' + rule + '|' + from + '|' + spec;
          if (seen.has(key)) continue;
          seen.add(key);
          findings.push({
            file: from,
            line: hit.line,
            rule,
            message: circular ? 'circular import: ' + spec : 'unresolvable import: ' + spec,
          });
        }
      }
    }
  }
  return lineResult('boundaries', 'toolchain', findings);
}

// knip still reads the whole project, but a finding survives only when the code it names is new in this change.
function runDeadCodeCheck(ctx) {
  if (!fs.existsSync(path.join(ctx.cwd, 'package.json'))) {
    return resultBase('deadCode', 'toolchain', 'skipped', 'not a Node project (no package.json)');
  }
  if (!ctx.changeSet || ctx.changeSet.skipped) {
    return resultBase('deadCode', 'toolchain', 'skipped', (ctx.changeSet && ctx.changeSet.reason) || 'no change set');
  }
  if (!changeHasSource(ctx.changeSet) && !changeHasPackageJson(ctx.changeSet)) {
    return resultBase('deadCode', 'toolchain', 'pass', 'no changed source file or package.json');
  }
  const timeoutMs = Number.isFinite(Number(ctx.deadCodeTimeoutMs)) && Number(ctx.deadCodeTimeoutMs) > 0
    ? Number(ctx.deadCodeTimeoutMs)
    : DEAD_CODE_TIMEOUT_MS;
  const res = runProcess(process.execPath, [binPath('knip'), '--reporter', 'json', '--no-progress'], {
    cwd: ctx.cwd,
    timeoutMs,
  });
  if (res.timedOut) return resultBase('deadCode', 'toolchain', 'error', timeoutReason(timeoutMs));
  if (res.outputTooLarge) return resultBase('deadCode', 'toolchain', 'error', tooLargeReason());
  const parsed = parseJson(res.stdout);
  if (!parsed || !Array.isArray(parsed.issues)) return resultBase('deadCode', 'toolchain', 'error', failureReason(res));
  const addedText = addedLineTexts(ctx.changeSet);
  const changed = new Set((ctx.changeSet.files || []).map(entry => entry.path));
  const findings = [];
  const seen = new Set();
  const add = (rule, file, line, message) => {
    const key = rule + '|' + file + '|' + line + '|' + message;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ key, file, line: Number(line) || 0, rule, message: sanitizeMessage(message) });
  };
  for (const issue of parsed.issues) {
    const file = normalizeRel(issue.file, ctx.cwd);
    const lines = addedText.get(file) || [];
    const hasLine = value => lines.some(entry => entry.line === Number(value));
    for (const item of issue.files || []) {
      if (!changed.has(file) || !isNewPath(ctx, file)) continue;
      add('unusedFile', file, 0, 'unused file: ' + String(item.name || file));
    }
    for (const item of issue.exports || []) {
      if (hasLine(item.line)) add('unusedExport', file, item.line, 'unused export: ' + String(item.name || ''));
    }
    for (const item of issue.types || []) {
      if (hasLine(item.line)) add('unusedType', file, item.line, 'unused type: ' + String(item.name || ''));
    }
    for (const item of issue.enumMembers || []) {
      if (hasLine(item.line)) add('unusedEnumMember', file, item.line, 'unused enum member: ' + String(item.name || ''));
    }
    for (const item of issue.namespaceMembers || []) {
      if (hasLine(item.line)) add('unusedNamespaceMember', file, item.line, 'unused namespace member: ' + String(item.name || ''));
    }
    const dependencyFindings = (rule, items) => {
      for (const item of items || []) {
        const name = String(item.name || '');
        if (!name) continue;
        const hit = lines.find(entry => entry.text.includes('"' + name + '"'));
        if (!hit) continue;
        add(rule, file, hit.line, name + ': ' + (rule === 'unlistedDependency' ? 'unlisted dependency' : 'unused dependency'));
      }
    };
    dependencyFindings('unusedDependency', issue.dependencies);
    dependencyFindings('unusedDevDependency', issue.devDependencies);
    dependencyFindings('unlistedDependency', issue.unlisted);
  }
  return lineResult('deadCode', 'toolchain', findings);
}

function lockfileKind(cwd) {
  if (fs.existsSync(path.join(cwd, 'package-lock.json'))) {
    return { manager: 'npm', file: 'package-lock.json', command: 'npm audit --json' };
  }
  if (fs.existsSync(path.join(cwd, 'pnpm-lock.yaml'))) {
    return { manager: 'pnpm', file: 'pnpm-lock.yaml', command: 'pnpm audit --json' };
  }
  if (fs.existsSync(path.join(cwd, 'yarn.lock'))) {
    return { manager: 'yarn', file: 'yarn.lock', command: 'yarn npm audit --json' };
  }
  return null;
}

function runAuditCheck(ctx) {
  if (!fs.existsSync(path.join(ctx.cwd, 'package.json'))) {
    return { skip: 'not a Node project (no package.json)' };
  }
  const hasBaseline = fs.existsSync(baselinePath('security', { baselineDir: ctx.baselineDir }));
  if (hasBaseline && !dependencyFileChanged(ctx.changeSet)) {
    return { pass: 'no dependency change' };
  }
  const lock = lockfileKind(ctx.cwd);
  if (!lock) return { skip: 'no lockfile found (package-lock.json, pnpm-lock.yaml or yarn.lock)' };
  const timeoutMs = Math.max(ctx.timeoutMs || 0, AUDIT_TIMEOUT_MS);
  const read = run => {
    let json = run.timedOut ? null : parseJson(run.stdout);
    if (!json && !run.timedOut && lock.manager === 'yarn') {
      const items = run.stdout.split(/\r?\n/).map(line => parseJson(line)).filter(Boolean);
      if (items.length) json = { __yarn: items };
    }
    return { run, json };
  };
  const shellAudit = command => read(runProcess(command, [], { cwd: ctx.cwd, timeoutMs, shell: true, env: { COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' } }));
  let res;
  let parsed;
  if (lock.manager === 'pnpm') {
    // The toolchain's own pinned pnpm reads the lockfile: a project-pinned older pnpm can run out of memory here,
    // and pnpm is often not on PATH at all. The setting stops it from switching to the project's version.
    const pnpmBin = path.join(toolchainRoot(), 'node_modules', 'pnpm', 'bin', 'pnpm.cjs');
    if (!fs.existsSync(pnpmBin)) return { error: 'pnpm is missing from the standard toolchain: run bgz toolchain install' };
    ({ run: res, json: parsed } = read(runProcess(process.execPath, [pnpmBin, 'audit', '--json'], {
      cwd: ctx.cwd,
      timeoutMs,
      env: { npm_config_manage_package_manager_versions: 'false', COREPACK_ENABLE_STRICT: '0' },
    })));
  } else {
    ({ run: res, json: parsed } = shellAudit(lock.command));
    // yarn is often installed only through corepack, which ships with Node.
    if (!parsed && !res.timedOut && lock.manager === 'yarn') ({ run: res, json: parsed } = shellAudit('corepack ' + lock.command));
  }
  if (res.timedOut) return { error: timeoutReason(timeoutMs) };
  if (!parsed) {
    const outOfMemory = /heap out of memory/i.test(res.stderr + res.stdout);
    return {
      error: 'the dependency audit could not run (' + lock.command + '): ' + (outOfMemory
        ? 'the package manager ran out of memory'
        : firstLine(res.stderr) || firstLine(res.stdout) || 'no JSON output (the package manager may be unavailable or offline)'),
    };
  }
  if (parsed.error && typeof parsed.error === 'object') {
    return { error: String(parsed.error.summary || parsed.error.message || parsed.error.code || 'audit failed').slice(0, 300) };
  }
  const findings = [];
  const seen = new Set();
  const push = (name, severity, title) => {
    const level = String(severity || '').toLowerCase();
    if (level !== 'high' && level !== 'critical') return;
    const key = 'security|' + name + '|' + level + '|' + String(title || '');
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({
      key,
      file: lock.file,
      line: 0,
      rule: 'security',
      message: (name + ': ' + (title || 'known vulnerability') + ' (' + level + ')').slice(0, 300),
    });
  };
  if (parsed.vulnerabilities && typeof parsed.vulnerabilities === 'object' && !Array.isArray(parsed.vulnerabilities)) {
    for (const [name, info] of Object.entries(parsed.vulnerabilities)) {
      if (!info || typeof info !== 'object') continue;
      const via = Array.isArray(info.via) ? info.via : [];
      const titled = via.find(item => item && typeof item === 'object' && (item.title || item.name));
      push(name, info.severity, titled ? (titled.title || titled.name) : '');
    }
  } else if (parsed.advisories && typeof parsed.advisories === 'object') {
    for (const advisory of Object.values(parsed.advisories)) {
      if (!advisory || typeof advisory !== 'object') continue;
      push(String(advisory.module_name || advisory.name || 'dependency'), advisory.severity, advisory.title || '');
    }
  } else if (Array.isArray(parsed)) {
    for (const advisory of parsed) {
      if (!advisory || typeof advisory !== 'object') continue;
      push(String(advisory.module_name || advisory.name || 'dependency'), advisory.severity, advisory.title || '');
    }
  } else if (parsed.__yarn) {
    for (const item of parsed.__yarn) {
      const advisory = item && item.data && (item.data.advisory || {});
      if (!advisory || typeof advisory !== 'object') continue;
      push(String(advisory.module_name || advisory.name || 'dependency'), advisory.severity, advisory.title || '');
    }
  }
  return { findings };
}

function runWholeProjectCheck(field, ctx) {
  const outcome = runAuditCheck(ctx);
  if (outcome.error) return resultBase(field, 'toolchain', 'error', outcome.error);
  if (outcome.skip) return resultBase(field, 'toolchain', 'skipped', outcome.skip);
  if (outcome.pass) return resultBase(field, 'toolchain', 'pass', outcome.pass);
  const baseline = evaluateBaseline(field, outcome.findings, { baselineDir: ctx.baselineDir });
  return {
    field,
    source: 'toolchain',
    status: baseline.status,
    findings: outcome.findings.slice(0, FINDING_CAP).map(publicFinding),
    newCount: baseline.newCount,
    knownCount: baseline.knownCount,
    baselineCreated: baseline.baselineCreated,
    reason: '',
  };
}

export function runStandardCheck(field, options = {}) {
  const name = String(field || '');
  if (!CHECK_FIELDS.includes(name)) {
    return resultBase(name, 'toolchain', 'error', 'unknown check field: ' + name);
  }
  const cwd = path.resolve(options.codeDir || process.cwd());
  const gatesConfig = options.gatesConfig && typeof options.gatesConfig === 'object'
    ? options.gatesConfig
    : readGatesConfig(cwd);
  const resolved = resolveStandardChecks({ codeDir: cwd, gatesConfig }).find(entry => entry.field === name);
  const source = resolved ? resolved.source : 'toolchain';
  if (source === 'off') return resultBase(name, 'off', 'off', resolved.reason);
  const baselineDir = path.resolve(options.baselineDir || path.join(cwd, '.bgzflow', 'baselines'));
  const timeoutMs = Number.isFinite(Number(options.timeoutMs)) && Number(options.timeoutMs) > 0
    ? Number(options.timeoutMs)
    : DEFAULT_TIMEOUT_MS;
  const ctx = {
    cwd,
    baselineDir,
    timeoutMs,
    deadCodeTimeoutMs: gatesConfig.deadCodeTimeoutMs,
    changeSet: options.changeSet,
    baseRef: options.baseRef || '',
    gatesConfig,
  };
  if (source === 'project') {
    const res = runProcess(resolved.command, [], { cwd, timeoutMs, shell: true });
    if (res.timedOut) return resultBase(name, 'project', 'error', timeoutReason(timeoutMs));
    return resultBase(name, 'project', res.ok ? 'pass' : 'fail', res.ok ? '' : failureReason(res));
  }
  if (!toolchainStatus().installed) {
    return resultBase(name, 'toolchain', 'error', 'standard toolchain not installed: run bgz toolchain install');
  }
  if (!ctx.changeSet) {
    ctx.changeSet = collectChangeSet(cwd, {
      base: ctx.baseRef,
      maxFiles: gatesConfig.maxChangeFiles,
      maxAddedLines: gatesConfig.maxChangeAddedLines,
    });
  }
  if (name === 'format') return runFormatCheck(ctx);
  if (name === 'secrets') return runSecretsCheck(ctx);
  if (name === 'duplication') return runDuplicationCheck(ctx);
  if (name === 'lint' || name === 'complexity') return runLintCheck(name, ctx);
  if (name === 'silentFailure') return runSilentFailureCheck(ctx);
  if (name === 'boundaries') return runBoundariesCheck(ctx);
  if (name === 'deadCode') return runDeadCodeCheck(ctx);
  return runWholeProjectCheck(name, ctx);
}

export function runAllStandardChecks(options = {}) {
  const cwd = path.resolve(options.codeDir || process.cwd());
  const gatesConfig = options.gatesConfig && typeof options.gatesConfig === 'object'
    ? options.gatesConfig
    : readGatesConfig(cwd);
  const changeSet = options.changeSet || collectChangeSet(cwd, {
    base: options.baseRef || '',
    maxFiles: gatesConfig.maxChangeFiles,
    maxAddedLines: gatesConfig.maxChangeAddedLines,
  });
  const checks = [];
  for (const entry of resolveStandardChecks({ codeDir: cwd, gatesConfig })) {
    checks.push(runStandardCheck(entry.field, { ...options, codeDir: cwd, gatesConfig, changeSet }));
  }
  const ok = checks.every(check => check.status === 'pass' || check.status === 'skipped' || check.status === 'off');
  return { checks, ok };
}

export function fixChangedFiles(options = {}) {
  const cwd = path.resolve(options.cwd || process.cwd());
  const gatesConfig = options.gatesConfig && typeof options.gatesConfig === 'object'
    ? options.gatesConfig
    : readGatesConfig(cwd);
  const emit = typeof options.log === 'function' ? options.log : () => {};
  const changeSet = collectChangeSet(cwd, {
    base: options.base || '',
    maxFiles: gatesConfig.maxChangeFiles,
    maxAddedLines: gatesConfig.maxChangeAddedLines,
  });
  if (changeSet.skipped) throw new Error('fix refused: ' + (changeSet.reason || 'no change set'));
  if (!toolchainStatus().installed) throw new Error('standard toolchain not installed: run bgz toolchain install');
  const files = sourceChangeFiles(cwd, changeSet);
  const resolved = new Map(resolveStandardChecks({ codeDir: cwd, gatesConfig }).map(entry => [entry.field, entry]));
  const fields = [];
  const skipped = [];
  for (const field of ['lint', 'format']) {
    const entry = resolved.get(field);
    if (!entry || entry.source === 'toolchain') {
      fields.push(field);
    } else if (entry.source === 'project') {
      skipped.push(field);
      emit(field + ': skipped because the project ' + field + ' command is configured: ' + entry.command);
    } else {
      skipped.push(field);
      emit(field + ': skipped because the project ' + field + ' command is switched off: ' + entry.reason);
    }
  }
  if (files.length === 0) {
    emit('fix changed 0 files');
    return { changed: [], skipped };
  }
  const before = new Map();
  for (const file of files) {
    try { before.set(file, fs.readFileSync(path.join(cwd, file), 'utf8')); }
    catch { before.set(file, null); }
  }
  for (const field of fields) {
    // Format rewrites only the files the gate reports, so an old file in another style is not rewritten whole.
    let targets = files;
    if (field === 'format') {
      const faults = formatFaults({ cwd, changeSet, timeoutMs: options.timeoutMs }, files);
      if (faults.error) throw new Error('format fix failed: ' + faults.error);
      targets = [...new Set(faults.findings.map(finding => finding.file))];
      if (targets.length === 0) continue;
    }
    const res = runBiome(cwd, field, targets, { write: true, timeoutMs: options.timeoutMs });
    if (res.timedOut) throw new Error(field + ' fix timed out after ' + (options.timeoutMs || DEFAULT_TIMEOUT_MS) + 'ms');
    if (biomeDiagnostics(res) === null) throw new Error(field + ' fix failed: ' + failureReason(res));
  }
  const changed = [];
  for (const file of files) {
    let after = null;
    try { after = fs.readFileSync(path.join(cwd, file), 'utf8'); }
    catch { after = null; }
    if (before.get(file) !== after) changed.push(file);
  }
  emit('fix changed ' + changed.length + ' file' + (changed.length === 1 ? '' : 's') + (changed.length ? ': ' + changed.join(', ') : ''));
  return { changed, skipped };
}

export { resetBaseline };
