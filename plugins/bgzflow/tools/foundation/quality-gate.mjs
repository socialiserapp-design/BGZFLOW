import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { collectChangeSet, isGeneratedOrVendoredPath, isSensitivePath, isSourcePath, scanFileSizeFindings } from './standard-checks.mjs';
import { runStandardCheck, toolchainDir, toolchainStatus } from './toolchain.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_DIR = path.join(HERE, 'toolchain-configs');
const JS_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx']);
const PLATFORM_FILE = /\.(ios|android|native|web|macos|windows)\.(ts|tsx|js|jsx)$/;
const TEST_PATH_RE = /(?:^|\/)(?:__tests__|tests?|fixtures|mocks)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const COMMENT_LINE_RE = /^\s*(?:\/\/|\/\*|\*)/;
const OPAQUE_ERR_RE = /\bthrow\s+new\s+Error\s*\(\s*(?:(['"])(?:error|failed|fail|unknown error|something went wrong)\1)?\s*\)/i;
const FETCH_CALL_RE = /(?:^|[^\w$.])fetch\s*\(/;
const TIMEOUT_SIGNAL_RE = /\b(?:signal|timeout|AbortSignal|AbortController)\b/i;
const HOOK_START = '# >>> bgzflow quality gate >>>';
const HOOK_END = '# <<< bgzflow quality gate <<<';

const biomeBin = () => path.join(toolchainDir(), 'v1', 'node_modules', '@biomejs', 'biome', 'bin', 'biome');
const depCruiserBin = () => path.join(toolchainDir(), 'v1', 'node_modules', 'dependency-cruiser', 'bin', 'dependency-cruiser.mjs');

function runCmd(cmd, args, { cwd, timeoutMs = 15000 } = {}) {
  const res = spawnSync(cmd, args, { cwd, encoding: 'utf8', windowsHide: true, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 });
  return {
    ok: !res.error && res.status === 0,
    stdout: String(res.stdout || ''),
    stderr: String(res.stderr || ''),
    timedOut: Boolean(res.error && (res.error.code === 'ETIMEDOUT' || res.signal === 'SIGTERM')),
  };
}

function normalizeRel(filePath, root) {
  return path.relative(path.resolve(root), path.resolve(root, filePath)).split(path.sep).join('/').replace(/^\.\//, '');
}

function existingAncestor(targetDir) {
  let cur = path.resolve(targetDir);
  while (cur && !fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) return '';
    cur = parent;
  }
  if (fs.existsSync(cur) && fs.statSync(cur).isFile()) return path.dirname(cur);
  return fs.existsSync(cur) ? cur : '';
}

export function resolveGitRoot(targetDir) {
  if (!targetDir) return '';
  const start = existingAncestor(targetDir);
  if (!start) return '';
  const res = runCmd('git', ['rev-parse', '--show-toplevel'], { cwd: start, timeoutMs: 5000 });
  if (!res.ok) return '';
  const out = res.stdout.trim();
  try { return fs.realpathSync.native(out); } catch { return path.resolve(out); }
}

export function loadArchitectureContract(codeDir) {
  if (!codeDir) return null;
  const contractPath = path.join(path.resolve(codeDir), '.bgzflow', 'architecture.json');
  if (!fs.existsSync(contractPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(contractPath, 'utf8').replace(/^\uFEFF/, ''));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isIgnoredByContract(rel, contract) {
  const ignore = Array.isArray(contract?.ignorePaths) ? contract.ignorePaths : [];
  return ignore.some(raw => {
    const pat = String(raw || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    return pat && (rel === pat || rel.startsWith(pat + '/'));
  });
}

function archError(file, rule, message) {
  return { ok: false, finding: { file, line: 1, rule, message } };
}

function checkSubRootLayout(rel, parts, cfg) {
  if (!cfg.subRoots || typeof cfg.subRoots !== 'object' || parts.length < 3) return { ok: true };
  const subAllowed = cfg.subRoots[parts[0]];
  if (!Array.isArray(subAllowed) || !subAllowed.length || parts[1].startsWith('.')) return { ok: true };
  if (subAllowed.includes(parts[1])) return { ok: true };
  return archError(rel, 'architecture/sub-dir', `Folder "${parts[0]}/${parts[1]}" is not allowed by .bgzflow/architecture.json. Use: ${subAllowed.join(', ')}.`);
}

/**
 * Validate whether a newly created file path matches the repository architecture layout contract.
 */
export function checkArchitecturePath(codeDir, filePath, contract = null) {
  const cfg = contract || loadArchitectureContract(codeDir);
  if (!cfg) return { ok: true };
  const rel = normalizeRel(filePath, codeDir);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return { ok: true };
  if (rel.startsWith('.bgzflow/') || rel.startsWith('.git/') || isGeneratedOrVendoredPath(rel) || isIgnoredByContract(rel, cfg)) return { ok: true };

  const parts = rel.split('/');
  if (parts.length === 1) {
    if (cfg.forbiddenRootSourceFiles !== false && isSourcePath(rel)) {
      const dirs = Array.isArray(cfg.allowedTopDirs) ? cfg.allowedTopDirs.join(', ') : 'declared source folders';
      return archError(rel, 'architecture/root-source', `Do not place source file "${rel}" at repo root. Move it into one of the declared folders: ${dirs}.`);
    }
    return { ok: true };
  }

  const top = parts[0];
  if (Array.isArray(cfg.allowedTopDirs) && cfg.allowedTopDirs.length && !top.startsWith('.') && !cfg.allowedTopDirs.includes(top)) {
    return archError(rel, 'architecture/top-dir', `Top-level folder "${top}" is not in .bgzflow/architecture.json. Place files under: ${cfg.allowedTopDirs.join(', ')}.`);
  }
  return checkSubRootLayout(rel, parts, cfg);
}

function countFileLines(text) {
  if (!text) return 0;
  const lines = String(text).split(/\r?\n/);
  return lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;
}

function getChangedLineSetForFile(cwd, rel) {
  if (!runCmd('git', ['cat-file', '-e', 'HEAD:' + rel], { cwd, timeoutMs: 3000 }).ok) {
    return { isNew: true, lines: null, headLines: 0 };
  }
  const headText = runCmd('git', ['show', 'HEAD:' + rel], { cwd, timeoutMs: 3000 });
  const diff = runCmd('git', ['diff', '-U0', '--no-color', 'HEAD', '--', rel], { cwd, timeoutMs: 3000 });
  const set = new Set();
  let curLine = 0;
  for (const row of diff.stdout.split(/\r?\n/)) {
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
    if (m) { curLine = Number(m[1]); continue; }
    if (!row.startsWith('+++') && !row.startsWith('---') && row.startsWith('+')) set.add(curLine++);
  }
  return { isNew: false, lines: set, headLines: countFileLines(headText.stdout) };
}

function parseJsonSafe(text) {
  try { return JSON.parse(text); } catch { return null; }
}

function runSingleBiome(cwd, absFile, configFile, { only = '', timeoutMs = 2500 } = {}) {
  const bin = biomeBin();
  if (!fs.existsSync(bin)) return [];
  const args = [bin, 'lint'];
  if (only) args.push('--only=' + only);
  args.push('--reporter=json', '--max-diagnostics=none', '--config-path', path.join(CONFIG_DIR, configFile), absFile);
  const res = runCmd(process.execPath, args, { cwd, timeoutMs });
  if (res.timedOut) return [];
  const parsed = parseJsonSafe(res.stdout);
  return Array.isArray(parsed?.diagnostics) ? parsed.diagnostics : [];
}

export const DEFAULT_MAX_FILE_LINES = 600;

function checkFileSizeLimit(rel, lineCount, contract, diffInfo) {
  const maxLines = Number(contract?.maxFileLines) > 0 ? Number(contract.maxFileLines) : DEFAULT_MAX_FILE_LINES;
  const grew = diffInfo.isNew || lineCount > diffInfo.headLines;
  if (lineCount <= maxLines || !grew) return [];
  return [{ file: rel, line: lineCount, rule: 'fileSize', message: `File has ${lineCount} lines (limit ${maxLines}) and grew. Split responsibilities into focused modules before adding more code.` }];
}

function collectBiomeLintErrors(gitRoot, absFile, rel, lineAllowed, timeoutMs) {
  const findings = [];
  for (const diag of runSingleBiome(gitRoot, absFile, 'biome.json', { timeoutMs })) {
    const line = Number(diag.location?.start?.line) || 1;
    if (String(diag.severity || '') !== 'error' || !lineAllowed(line)) continue;
    findings.push({ file: rel, line, rule: String(diag.category || 'lint'), message: String(diag.message || 'lint error') });
  }
  return findings;
}

function collectSilentFailureErrors(gitRoot, absFile, rel, linesArr, lineAllowed, timeoutMs) {
  const findings = [];
  const sfDiags = runSingleBiome(gitRoot, absFile, 'biome-silent-failure.json', { only: 'suspicious/noEmptyBlockStatements', timeoutMs });
  for (const diag of sfDiags) {
    const line = Number(diag.location?.start?.line) || 1;
    const isMatch = String(diag.category || '') === 'lint/suspicious/noEmptyBlockStatements' && lineAllowed(line);
    if (isMatch && /\bcatch\b/.test(linesArr[line - 1] || '')) {
      findings.push({ file: rel, line, rule: 'silentFailure', message: 'Empty catch block detected. Handle, log, or rethrow the error.' });
    }
  }
  return findings;
}

function isTestFilePath(rel) {
  return TEST_PATH_RE.test(String(rel || '').replace(/\\/g, '/'));
}

function extractImportSpecifier(text) {
  const fromMatch = /(?:^\s*(?:import|export)\b[^'"]*\bfrom\s*|require\s*\(\s*)(['"])([^'"]+)\1/.exec(text);
  if (fromMatch) return fromMatch[2];
  const bareImport = /^\s*import\s+(['"])([^'"]+)\1/.exec(text);
  return bareImport ? bareImport[2] : '';
}

function checkModulePrivacyLine(rel, lineNum, text) {
  if (COMMENT_LINE_RE.test(text)) return null;
  const spec = extractImportSpecifier(text);
  if (!spec) return null;
  const isInternal = /\.\.\/.*\/(?:internal|private)(?:\/|$)/i.test(spec);
  const isDeepClimb = /(?:\.\.\/){3,}/.test(spec);
  if (!isInternal && !isDeepClimb) return null;
  return {
    file: rel,
    line: lineNum,
    rule: 'architecture/module-privacy',
    message: `Module privacy violation importing "${spec}". Import from the module's public entry instead of internals or deep parent paths.`,
  };
}

function checkMissingTimeoutLine(rel, lineNum, linesArr) {
  const text = linesArr[lineNum - 1] || '';
  if (COMMENT_LINE_RE.test(text) || !FETCH_CALL_RE.test(text)) return null;
  const windowText = linesArr.slice(lineNum - 1, lineNum + 5).join('\n');
  if (TIMEOUT_SIGNAL_RE.test(windowText)) return null;
  return {
    file: rel,
    line: lineNum,
    rule: 'resilience/missing-timeout',
    message: 'Add a timeout (e.g. signal: AbortSignal.timeout(...)) to external fetch calls so they cannot hang in production.',
  };
}

function checkOpaqueErrorLine(rel, lineNum, text) {
  if (COMMENT_LINE_RE.test(text) || !OPAQUE_ERR_RE.test(text)) return null;
  return {
    file: rel,
    line: lineNum,
    rule: 'observability/opaque-error',
    message: 'Avoid bare generic Error throws (such as empty or "failed"). Include what failed and diagnostic context so issues can be pinpointed.',
  };
}

function collectEngineeringPatternFindings(rel, linesArr, lineAllowed) {
  if (isTestFilePath(rel)) return [];
  const findings = [];
  for (let i = 0; i < linesArr.length; i++) {
    const lineNum = i + 1;
    if (!lineAllowed(lineNum)) continue;
    const text = linesArr[i];
    const candidates = [
      checkModulePrivacyLine(rel, lineNum, text),
      checkMissingTimeoutLine(rel, lineNum, linesArr),
      checkOpaqueErrorLine(rel, lineNum, text),
    ];
    for (const item of candidates) {
      if (item) findings.push(item);
    }
  }
  return findings;
}

function resolveFastTarget(projectRoot, filePath) {
  if (!filePath || typeof filePath !== 'string') return null;
  const absFile = path.isAbsolute(filePath) ? path.resolve(filePath) : path.resolve(projectRoot || process.cwd(), filePath);
  if (!fs.existsSync(absFile) || !fs.statSync(absFile).isFile()) return null;
  const gitRoot = resolveGitRoot(path.dirname(absFile)) || (projectRoot ? path.resolve(projectRoot) : path.dirname(absFile));
  const rel = normalizeRel(absFile, gitRoot);
  if (isGeneratedOrVendoredPath(rel) || rel.startsWith('.bgzflow/')) return null;
  return { absFile, gitRoot, rel };
}

/**
 * Fast (<2s) single-file quality gate run on PostToolUse after saving a JS/TS file.
 */
export function runFastEditQualityCheck(projectRoot, filePath, options = {}) {
  const target = resolveFastTarget(projectRoot, filePath);
  if (!target) return { ok: true, findings: [], message: '' };

  const { absFile, gitRoot, rel } = target;
  const contract = loadArchitectureContract(gitRoot);
  const diffInfo = fs.existsSync(path.join(gitRoot, '.git')) ? getChangedLineSetForFile(gitRoot, rel) : { isNew: true, lines: null, headLines: 0 };
  const findings = [];
  if (contract && diffInfo.isNew) {
    const arch = checkArchitecturePath(gitRoot, rel, contract);
    if (!arch.ok && arch.finding) findings.push(arch.finding);
  }
  if (JS_EXT.has(path.extname(rel).toLowerCase())) {
    const text = fs.readFileSync(absFile, 'utf8');
    const linesArr = text.split(/\r?\n/);
    const timeoutMs = options.timeoutMs || 2500;
    const lineAllowed = line => diffInfo.isNew || !diffInfo.lines || diffInfo.lines.has(line);
    findings.push(
      ...checkFileSizeLimit(rel, countFileLines(text), contract, diffInfo),
      ...collectBiomeLintErrors(gitRoot, absFile, rel, lineAllowed, timeoutMs),
      ...collectSilentFailureErrors(gitRoot, absFile, rel, linesArr, lineAllowed, timeoutMs),
      ...collectEngineeringPatternFindings(rel, linesArr, lineAllowed),
    );
  }
  if (!findings.length) return { ok: true, findings: [], message: '' };
  const top = findings.slice(0, 4).map(f => `${f.file}:${f.line} [${f.rule}] ${f.message}`).join(' | ');
  return { ok: false, findings, message: `Quality gate failed on edited code: ${top}` };
}

function parseDiffHeader(row, filesMap, sensitiveSet) {
  const raw = row.slice(4).trim();
  const rel = raw === '/dev/null' ? '' : raw.replace(/^b\//, '');
  if (!rel || isGeneratedOrVendoredPath(rel)) return null;
  if (isSensitivePath(rel)) { sensitiveSet.add(rel); return null; }
  if (!filesMap.has(rel)) filesMap.set(rel, { path: rel, added: 0, removed: 0, addedLines: [], lines: undefined });
  return filesMap.get(rel);
}

function applyDiffRow(cur, row, newLine) {
  if (row.startsWith('+')) {
    cur.added++;
    cur.addedLines.push({ file: cur.path, line: newLine, text: row.slice(1) });
    return newLine + 1;
  }
  if (row.startsWith('-')) { cur.removed++; return newLine; }
  return row.startsWith(' ') ? newLine + 1 : newLine;
}

function parseAddedLinesFromDiff(diffText, filesMap, sensitiveSet) {
  let cur = null;
  let newLine = 0;
  for (const row of String(diffText || '').split(/\r?\n/)) {
    if (row.startsWith('diff --git ')) { cur = null; continue; }
    if (row.startsWith('+++ ')) { cur = parseDiffHeader(row, filesMap, sensitiveSet); continue; }
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
    if (m) { newLine = Number(m[1]); continue; }
    if (cur) newLine = applyDiffRow(cur, row, newLine);
  }
}

function populateLineCounts(cwd, list) {
  const addedLines = [];
  for (const f of list) {
    const abs = path.join(cwd, f.path);
    if (fs.existsSync(abs)) {
      try { f.lines = countFileLines(fs.readFileSync(abs, 'utf8')); } catch { f.lines = undefined; }
    }
    addedLines.push(...f.addedLines);
  }
  return addedLines;
}

export function buildStagedChangeSet(codeDir) {
  const cwd = path.resolve(codeDir);
  const diffRes = runCmd('git', ['diff', '--cached', '--no-color', '-U0'], { cwd, timeoutMs: 15000 });
  const filesMap = new Map();
  const sensitive = new Set();
  parseAddedLinesFromDiff(diffRes.stdout, filesMap, sensitive);

  const list = [...filesMap.values()];
  const addedLines = populateLineCounts(cwd, list);
  const newFiles = runCmd('git', ['diff', '--cached', '--name-only', '--diff-filter=A'], { cwd, timeoutMs: 5000 }).stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const headExists = runCmd('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd, timeoutMs: 3000 }).ok;
  const sensitiveFiles = [...sensitive].map(rel => ({ path: rel, isNew: !headExists || !runCmd('git', ['cat-file', '-e', 'HEAD:' + rel], { cwd, timeoutMs: 3000 }).ok }));
  return { changeSet: { skipped: false, gitRepo: true, hard: false, tooLarge: false, reason: '', base: headExists ? 'HEAD' : '', files: list, addedLines, sensitiveFiles }, newFiles };
}

function nearestTsConfig(cwd, rel) {
  const root = path.resolve(cwd);
  let dir = path.dirname(path.resolve(root, rel));
  while (true) {
    const within = path.relative(root, dir);
    if (within.startsWith('..') || path.isAbsolute(within)) return '';
    const candidate = path.join(dir, 'tsconfig.json');
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (dir === root || parent === dir) return '';
    dir = parent;
  }
}

function resolvesTsOrPlatform(cwd, from, spec) {
  if (!spec.startsWith('./') && !spec.startsWith('../')) return false;
  const base = path.resolve(path.dirname(path.join(cwd, from)), spec);
  if (/\.(js|jsx|mjs|cjs)$/.test(spec)) {
    if (fs.existsSync(base.replace(/\.(js|jsx|mjs|cjs)$/, '.ts')) || fs.existsSync(base.replace(/\.(js|jsx|mjs|cjs)$/, '.tsx'))) return true;
  }
  const dir = path.dirname(base);
  const stem = path.basename(base);
  return fs.existsSync(dir) && fs.statSync(dir).isDirectory() && fs.readdirSync(dir).some(e => PLATFORM_FILE.test(e) && e.replace(PLATFORM_FILE, '') === stem);
}

function checkDepRules(gitRoot, from, dep, hit, seen) {
  const out = [];
  const spec = String(dep.module || '');
  const rules = (dep.rules || []).filter(r => r && (r.severity === 'error' || !r.severity));
  for (const rule of rules) {
    const rName = String(rule.name || 'coupling');
    if (rName === 'not-to-unresolvable' && resolvesTsOrPlatform(gitRoot, from, spec)) continue;
    const key = `${from}|${spec}|${rName}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ file: from, line: hit.line, rule: `coupling/${rName}`, message: `Dependency rule "${rName}" violated importing "${spec}". Keep module boundaries decoupled.` });
  }
  return out;
}

function collectModuleDepFindings(gitRoot, mod, lines, seen) {
  const from = normalizeRel(mod.source, gitRoot);
  const out = [];
  for (const dep of mod.dependencies || []) {
    if (!Array.isArray(dep.rules) || !dep.rules.length) continue;
    const spec = String(dep.module || '');
    const stem = spec.replace(/\.(js|jsx|mjs|cjs|ts|tsx)$/, '');
    const hit = lines.find(l => l.text.includes(spec) || (stem.length > 2 && l.text.includes(stem)));
    if (hit) out.push(...checkDepRules(gitRoot, from, dep, hit, seen));
  }
  return out;
}

function groupFilesByTsConfig(gitRoot, sourceFiles) {
  const groups = new Map();
  for (const f of sourceFiles) {
    const ts = nearestTsConfig(gitRoot, f);
    if (!groups.has(ts)) groups.set(ts, []);
    groups.get(ts).push(f);
  }
  return groups;
}

function cruiseGroup(bin, cfgPath, gitRoot, tsConfig, chunk, timeoutMs) {
  const run = useTs => {
    const extra = useTs && tsConfig ? ['--ts-config', tsConfig] : [];
    return parseJsonSafe(runCmd(process.execPath, [bin, '--config', cfgPath, '--output-type', 'json', '--no-progress', ...extra, ...chunk], { cwd: gitRoot, timeoutMs }).stdout);
  };
  return run(Boolean(tsConfig)) || (tsConfig ? run(false) : null);
}

function buildAddedLineMap(lines = []) {
  const map = new Map();
  for (const ln of lines) {
    if (!map.has(ln.file)) map.set(ln.file, []);
    map.get(ln.file).push(ln);
  }
  return map;
}

function runScopedDependencyCheck(gitRoot, changeSet, { timeoutMs = 20000 } = {}) {
  const bin = depCruiserBin();
  if (!fs.existsSync(bin)) return [];
  const sourceFiles = (changeSet.files || []).map(f => f.path).filter(p => JS_EXT.has(path.extname(p).toLowerCase()) && !isGeneratedOrVendoredPath(p) && fs.existsSync(path.join(gitRoot, p)));
  if (!sourceFiles.length) return [];

  const repoCfg = path.join(gitRoot, '.bgzflow', 'dependency-cruiser.json');
  const cfgPath = fs.existsSync(repoCfg) ? repoCfg : path.join(CONFIG_DIR, 'dependency-cruiser.json');
  const addedMap = buildAddedLineMap(changeSet.addedLines);
  const findings = [];
  const seen = new Set();
  for (const [tsConfig, chunk] of groupFilesByTsConfig(gitRoot, sourceFiles)) {
    const json = cruiseGroup(bin, cfgPath, gitRoot, tsConfig, chunk, timeoutMs);
    for (const mod of json?.modules || []) {
      const lines = addedMap.get(normalizeRel(mod.source, gitRoot)) || [];
      if (lines.length) findings.push(...collectModuleDepFindings(gitRoot, mod, lines, seen));
    }
  }
  return findings;
}

function resolveDeepChangeSet(gitRoot, stagedOnly, base) {
  if (stagedOnly) return buildStagedChangeSet(gitRoot);
  const changeSet = collectChangeSet(gitRoot, { base });
  if (changeSet.skipped) return { changeSet, newFiles: [] };
  const isNew = rel => !changeSet.base || !runCmd('git', ['cat-file', '-e', `${changeSet.base}:${rel}`], { cwd: gitRoot, timeoutMs: 3000 }).ok;
  return { changeSet, newFiles: (changeSet.files || []).filter(f => isNew(f.path)).map(f => f.path) };
}

function collectArchAndSizeFindings(gitRoot, changeSet, newFiles) {
  const findings = [];
  const contract = loadArchitectureContract(gitRoot);
  if (contract) {
    for (const rel of newFiles) {
      const arch = checkArchitecturePath(gitRoot, rel, contract);
      if (!arch.ok && arch.finding) findings.push(arch.finding);
    }
  }
  const maxLines = Number(contract?.maxFileLines) > 0 ? Number(contract.maxFileLines) : 800;
  findings.push(...scanFileSizeFindings(changeSet.files, { maxLines }));
  return findings;
}

function collectDeepPatternFindings(gitRoot, changeSet) {
  const addedMap = buildAddedLineMap(changeSet.addedLines);
  const findings = [];
  for (const fileObj of changeSet.files || []) {
    const rel = fileObj.path;
    if (!JS_EXT.has(path.extname(rel).toLowerCase()) || isTestFilePath(rel)) continue;
    const lineSet = new Set((addedMap.get(rel) || []).map(l => l.line));
    if (!lineSet.size) continue;
    const abs = path.join(gitRoot, rel);
    if (!fs.existsSync(abs)) continue;
    const linesArr = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
    findings.push(...collectEngineeringPatternFindings(rel, linesArr, ln => lineSet.has(ln)));
  }
  return findings;
}

function collectToolchainFindings(gitRoot, changeSet) {
  if (!toolchainStatus().installed) return [];
  const findings = [];
  const hasJsTs = changeSet.files.some(f => JS_EXT.has(path.extname(f.path).toLowerCase()));
  const fields = hasJsTs ? ['lint', 'complexity', 'silentFailure', 'secrets', 'duplication'] : ['secrets'];
  for (const field of fields) {
    const res = runStandardCheck(field, { codeDir: gitRoot, changeSet, timeoutMs: 25000 });
    if (res.status === 'fail' && Array.isArray(res.findings)) findings.push(...res.findings);
  }
  if (hasJsTs) {
    findings.push(...runScopedDependencyCheck(gitRoot, changeSet, { timeoutMs: 20000 }));
    findings.push(...collectDeepPatternFindings(gitRoot, changeSet));
  }
  return findings;
}

/**
 * Deep diff/staged-scoped quality gate enforcing Choice 1A across Biome, architecture, coupling, duplication, and secrets.
 */
export function runDeepQualityGate(codeDir, { stagedOnly = false, base = '' } = {}) {
  const gitRoot = resolveGitRoot(codeDir);
  if (!gitRoot) return { ok: true, skipped: true, findings: [], summary: 'not a git repository' };
  const { changeSet, newFiles } = resolveDeepChangeSet(gitRoot, stagedOnly, base);
  if (changeSet.skipped) return { ok: true, skipped: true, findings: [], summary: changeSet.reason || 'skipped' };
  if (!changeSet.files.length) return { ok: true, skipped: false, findings: [], summary: 'no changed files' };

  const findings = [
    ...collectArchAndSizeFindings(gitRoot, changeSet, newFiles),
    ...collectToolchainFindings(gitRoot, changeSet),
  ];
  const summary = findings.length ? `${findings.length} quality violation(s) in changed code` : `all changed-code quality gates passed (${changeSet.files.length} file(s))`;
  return { ok: findings.length === 0, skipped: false, gitRoot, findings, summary };
}

/**
 * Install or update the BGZFLOW pre-commit quality gate hook without overwriting existing hook behavior.
 */
export function installRepoPreCommitHook(codeDir, bgzCliPath = path.join(HERE, 'bgz.mjs')) {
  const gitRoot = resolveGitRoot(codeDir);
  if (!gitRoot) throw new Error('Target directory is not inside a git repository: ' + codeDir);
  const hooksDirRes = runCmd('git', ['rev-parse', '--git-path', 'hooks'], { cwd: gitRoot, timeoutMs: 5000 });
  if (!hooksDirRes.ok) throw new Error('Could not resolve git hooks folder for ' + gitRoot);
  const hooksRel = hooksDirRes.stdout.trim();
  const hooksDir = path.isAbsolute(hooksRel) ? hooksRel : path.join(gitRoot, hooksRel);
  fs.mkdirSync(hooksDir, { recursive: true });

  const preCommitPath = path.join(hooksDir, 'pre-commit');
  const cliForward = path.resolve(bgzCliPath).split(path.sep).join('/');
  const block = [
    HOOK_START,
    'if [ "${BGZFLOW_SKIP_PRECOMMIT:-0}" != "1" ]; then',
    `  node "${cliForward}" quality-check --staged --cwd "$(git rev-parse --show-toplevel)" || exit 1`,
    'fi',
    HOOK_END,
  ].join('\n');

  const existing = fs.existsSync(preCommitPath) ? fs.readFileSync(preCommitPath, 'utf8').replace(/\r\n/g, '\n') : '';
  const blockRe = new RegExp(`${HOOK_START}[\\s\\S]*?${HOOK_END}`, 'm');
  const next = blockRe.test(existing)
    ? existing.replace(blockRe, block)
    : (existing.trim() ? existing.trimEnd() + '\n\n' + block + '\n' : '#!/bin/sh\n' + block + '\n');
  fs.writeFileSync(preCommitPath, next, { encoding: 'utf8', mode: 0o755 });
  return { ok: true, gitRoot, preCommitPath };
}

const VALUE_OPT_MAP = { '--cwd': 'cwd', '--file': 'file', '--base': 'base' };
const BOOL_OPT_MAP = { '--staged': 'staged', '--install-hook': 'installHook', '--json': 'json' };

function parseQualityCliArgs(args) {
  const opts = { cwd: process.cwd(), file: '', staged: false, installHook: false, base: '', json: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (VALUE_OPT_MAP[a] && args[i + 1]) opts[VALUE_OPT_MAP[a]] = args[++i];
    else if (BOOL_OPT_MAP[a]) opts[BOOL_OPT_MAP[a]] = true;
  }
  return opts;
}

export async function runQualityCheckCli(args = []) {
  const opts = parseQualityCliArgs(args);
  if (opts.installHook) {
    const res = installRepoPreCommitHook(opts.cwd);
    console.log(opts.json ? JSON.stringify(res) : `Installed pre-commit quality gate at ${res.preCommitPath}`);
    return 0;
  }
  const result = opts.file ? runFastEditQualityCheck(opts.cwd, opts.file) : runDeepQualityGate(opts.cwd, { stagedOnly: opts.staged, base: opts.base });
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.ok) {
    console.log('quality-check ok: ' + (result.summary || 'passed'));
  } else {
    console.error('quality-check FAILED:');
    for (const f of result.findings || []) console.error(`- ${f.file}:${f.line || 1} [${f.rule}] ${f.message}`);
  }
  return result.ok ? 0 : 1;
}
