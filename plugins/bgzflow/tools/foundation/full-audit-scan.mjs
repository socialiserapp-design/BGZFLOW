import fs from 'node:fs';
import path from 'node:path';
import { redact, sha256, spillArtifact, spillLines } from './full-audit-store.mjs';
import { loadAudit } from './full-audit-coverage.mjs';
import { TEST_FILE_RE, scanFile } from './full-audit-detectors.mjs';
import { buildArchitectureXray, renderArchitectureXray } from './full-audit-architecture.mjs';

// Deterministic scan: read every ledger file, run the detectors, then join the per-file facts into the
// cross-file pictures the report needs (dead wires, duplicate engines, coupling, runtime dependencies).
// The full result is spilled to disk; callers get counts and file names, never the whole payload.

const PAID_NAME = /(API_KEY|SECRET_KEY|ACCESS_KEY|_TOKEN|_SECRET)$|ANTHROPIC|OPENAI|GEMINI|GOOGLE_AI|ELEVEN|REPLICATE|FAL_|STRIPE|RESEND|TWILIO|RUNWAY|KLING|LUMA|SUNO|DEEPSEEK|XAI_|GROQ|MISTRAL|OPENROUTER|TYPESAFE/;
const ENV_FILE = /(^|\/)\.env(\.[\w.-]+)?$/i;
const ENV_ASSIGN = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/;
const TEXTUAL_CROSS_PACKAGE = /^(?:\.\.\/){2,}[\w@.-]+\/(?:src|lib|dist)\//;
const GENERIC_EXPORTS = new Set(['default', 'handler', 'config', 'metadata', 'loader', 'action', 'main', 'run', 'setup', 'register', 'middleware', 'generateMetadata', 'generateStaticParams']);
const ENGINE_RUNTIME = { chromium: 'any', ffmpeg: 'any', unshare: 'linux-only' };
const KNOWN_PROBES = {
  chromium: 'chromium --version || chromium-browser --version || google-chrome --version',
  'chromium-sandbox': 'cat /proc/sys/kernel/unprivileged_userns_clone 2>/dev/null; id -u',
  ffmpeg: 'ffmpeg -version | head -n 1 && ffprobe -version | head -n 1',
  unshare: 'command -v unshare && unshare --net true && echo NETNS_OK',
  fonts: 'fc-list | wc -l',
  procfs: 'test -r /proc/self/status && echo PROC_OK',
  'linux-platform-branch': 'uname -s',
  'content-security-policy': 'curl -sI <public-url> | grep -i content-security-policy',
  'network-allowlist': 'curl -sS -o /dev/null -w "%{http_code}" <required-upstream-url>',
};

/** A read-only command that proves one runtime dependency on the real host. */
export function probeCommand(dep, kind) {
  if (KNOWN_PROBES[dep]) return KNOWN_PROBES[dep];
  if (kind === 'native-binding') return 'node -e "require(\'' + dep + '\'); console.log(\'LOAD_OK\')"';
  if (kind === 'system-package') return 'dpkg -s ' + dep + ' | head -n 2';
  return 'command -v ' + dep + ' && ' + dep + ' --version';
}

function pushTo(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}

/** Names only. A value on the right-hand side of an env file is never read into memory beyond this line test. */
function envNamesIn(text) {
  const out = [];
  text.split(/\r?\n/).forEach((line, index) => {
    const match = ENV_ASSIGN.exec(line);
    if (match) out.push({ name: match[1], line: index + 1 });
  });
  return out;
}

function configEnvNames(rel, text) {
  const out = [];
  const lines = text.split(/\r?\n/);
  let inVars = false;
  lines.forEach((line, index) => {
    for (const match of line.matchAll(/secrets\.([A-Z][A-Z0-9_]+)/g)) out.push({ name: match[1], line: index + 1 });
    if (!rel.endsWith('.toml')) return;
    if (/^\s*\[/.test(line)) inVars = /^\s*\[(?:env\.[\w-]+\.)?vars\]/.test(line);
    else if (inVars && ENV_ASSIGN.test(line)) out.push({ name: ENV_ASSIGN.exec(line)[1], line: index + 1 });
  });
  return out;
}

function collectDeclaredEnv(target, ledger) {
  const declared = new Map();
  const add = (rel, entries) => { for (const entry of detach(entries)) pushTo(declared, entry.name, { file: rel, line: entry.line }); };
  const secretEnvFiles = (ledger.excluded || []).filter(item => item.reason === 'secret-file' && ENV_FILE.test(item.path)).map(item => item.path);
  const envFiles = ledger.files.map(file => file.path).filter(rel => ENV_FILE.test(rel));
  for (const rel of [...envFiles, ...secretEnvFiles]) {
    const text = readText(target, rel);
    if (text !== null) add(rel, envNamesIn(text));
  }
  for (const file of ledger.files) {
    if (!/\.(ya?ml|toml)$/i.test(file.path)) continue;
    const text = readText(target, file.path);
    if (text !== null) add(file.path, configEnvNames(file.path, text));
  }
  return declared;
}

function readText(target, rel) {
  try { return fs.readFileSync(path.join(target, rel), 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error('Scan could not read ' + rel + ' (' + error.code + '). Check read access to the audit target.');
  }
}

function packageDirs(ledger) {
  return new Set(ledger.files.filter(file => file.path.split('/').pop() === 'package.json').map(file => path.posix.dirname(file.path)));
}

/** Nearest folder holding a package.json; '(root)' for the root package, '' when no package.json sits above the file. */
function nearestPackage(rel, dirs) {
  let dir = rel;
  for (let cut = dir.lastIndexOf('/'); cut > 0; cut = dir.lastIndexOf('/')) {
    dir = dir.slice(0, cut);
    if (dirs.has(dir)) return dir;
  }
  return dirs.has('.') ? '(root)' : '';
}

/**
 * Copy a value so none of its strings point back into a file's text. A substring kept from a file
 * (an evidence line, an import path) otherwise holds that whole file in memory for the rest of the scan.
 */
function detach(value) {
  return JSON.parse(JSON.stringify(value));
}

function detachResult(result) {
  const copy = detach({ ...result, flagTokens: [...result.flagTokens] });
  copy.flagTokens = new Map(copy.flagTokens);
  return copy;
}

function dockerPackages(rel, text, state) {
  text.split(/\r?\n/).forEach((line, index) => {
    const match = /apt-get\s+install\s+(.*)/.exec(line);
    if (!match) return;
    for (const word of match[1].replace(/\\$/, '').split(/\s+/)) {
      if (/^[a-z0-9][a-z0-9.+-]+$/.test(word)) pushTo(state.runtime, detach(word), detach({ kind: 'system-package', platform: 'linux-only', file: rel, line: index + 1, evidence: redact(line) }));
    }
  });
}

const SCREEN_PATH = /(^|\/)(app|screens|pages|routes)\/.+\.(tsx|jsx|vue|svelte)$/;

/** Facts that count whatever kind of file they came from. */
function absorbShared(state, rel, result) {
  state.findings.push(...result.findings);
  for (const def of result.flagDefs) pushTo(state.flagDefs, def.name, { file: rel, line: def.line });
  for (const [name, count] of result.flagTokens) state.flagTokens.set(name, (state.flagTokens.get(name) || 0) + count);
  for (const site of result.runtimeSites) pushTo(state.runtime, site.dep, { kind: site.kind, platform: site.platform, file: rel, line: site.line, evidence: site.evidence });
  for (const tool of result.mcpTools) state.mcpTools.push({ ...tool, file: rel });
  for (const item of result.imports) state.imports.push({ ...item, file: rel });
  for (const item of result.paidAi) state.paidAi.push({ file: rel, ...item });
  for (const item of result.godFunctions || []) state.godFunctions.push({ file: rel, ...item });
  for (const item of result.tableWrites || []) state.tableWrites.push({ file: rel, ...item });
  for (const item of result.buildPatches || []) state.buildPatches.push({ file: rel, ...item });
}

/** Facts that only product code can establish: a reference inside a test does not make a wire live. */
function absorbProduct(state, rel, result) {
  for (const entry of result.entries) state.entries.push({ ...entry, file: rel });
  if (result.uiHandlers && SCREEN_PATH.test(rel)) state.entries.push({ kind: 'screen', name: path.posix.basename(rel), file: rel, line: 1, uiHandlers: result.uiHandlers });
  for (const ref of result.envRefs) pushTo(state.envRefs, ref.name, { file: rel, line: ref.line });
  for (const mention of result.envMentions) pushTo(state.envMentions, mention.name, { file: rel, line: mention.line });
  for (const site of result.engineSites) pushTo(state.engines, site.engine, { file: rel, line: site.line, evidence: site.evidence });
  for (const item of result.exports) pushTo(state.exports, item.name, { file: rel, line: item.line });
}

function absorb(state, rel, result) {
  absorbShared(state, rel, result);
  if (!TEST_FILE_RE.test(rel)) { absorbProduct(state, rel, result); return; }
  for (const ref of result.envRefs) pushTo(state.envTestRefs, ref.name, { file: rel, line: ref.line });
}

function envInventory(state, declared) {
  const names = new Set([...declared.keys(), ...state.envRefs.keys(), ...state.envTestRefs.keys()]);
  const rows = [];
  for (const name of [...names].sort()) {
    const code = state.envRefs.get(name) || [];
    const tests = state.envTestRefs.get(name) || [];
    const mentions = state.envMentions.get(name) || [];
    const declaredIn = declared.get(name) || [];
    // A name that product code mentions (for example through a config helper) outranks a test-only read.
    let status = 'unused';
    if (!declaredIn.length) status = 'undeclared';
    else if (code.length) status = 'wired';
    else if (mentions.length) status = 'indirect';
    else if (tests.length) status = 'test-only';
    rows.push({ name, paid: PAID_NAME.test(name), status, declaredIn: declaredIn.slice(0, 5), referenceCount: code.length, references: code.slice(0, 5), mentions: mentions.slice(0, 3) });
  }
  return rows;
}

function envFindings(rows) {
  return rows.filter(row => row.status === 'unused' || row.status === 'test-only').map(row => ({
    class: 'unused-env',
    kind: (row.paid ? 'paid-key-' : 'declared-') + (row.status === 'unused' ? 'never-read' : 'read-only-in-tests'),
    file: row.declaredIn[0].file,
    line: row.declaredIn[0].line,
    evidence: row.name + '=[value not read]',
    detail: 'Env var ' + row.name + ' is configured but no product code reads it' + (row.paid ? ': a paid capability no user can reach.' : '.'),
    name: row.name,
  }));
}

function flagInventory(state) {
  return [...state.flagDefs.entries()].map(([name, definitions]) => ({
    name,
    definitions: definitions.slice(0, 5),
    otherReferences: Math.max(0, (state.flagTokens.get(name) || 0) - definitions.length),
  })).sort((a, b) => a.otherReferences - b.otherReferences || a.name.localeCompare(b.name));
}

function engineMap(state, dirs) {
  const engines = [];
  const findings = [];
  for (const [engine, sites] of state.engines) {
    const files = [...new Set(sites.map(site => site.file))];
    const packages = [...new Set(files.map(file => nearestPackage(file, dirs) || file.split('/').slice(0, 2).join('/')))];
    const folders = new Set(files.map(file => path.posix.dirname(file)));
    const duplicate = files.length >= 2 && folders.size >= 2;
    engines.push({ engine, duplicate, files: files.length, packages, sites: sites.slice(0, 12) });
    if (duplicate) {
      findings.push({ class: 'duplicate-engine', kind: engine, file: sites[0].file, line: sites[0].line, evidence: sites[0].evidence,
        detail: 'The ' + engine + ' runner is launched from ' + files.length + ' files in ' + packages.length + ' package(s): ' + files.slice(0, 6).join(', ') + '. One owner should launch it.', engine });
    }
  }
  return { engines: engines.sort((a, b) => b.files - a.files), findings };
}

function crossPackageImports(state, dirs) {
  const out = [];
  for (const item of state.imports) {
    const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(item.file), item.spec));
    const from = nearestPackage(item.file, dirs);
    const to = resolved.startsWith('../') ? '(outside repo)' : nearestPackage(resolved, dirs);
    const crosses = (from && to && from !== to) || TEXTUAL_CROSS_PACKAGE.test(item.spec);
    if (!crosses || TEST_FILE_RE.test(item.file)) continue;
    out.push({ class: 'cross-package-import', kind: 'relative-import-across-packages', file: item.file, line: item.line, evidence: item.spec,
      detail: 'Relative import reaches from ' + (from || 'this module') + ' into ' + (to || 'another package') + ' (' + item.spec + '): use the package\'s public entry point.', fromPackage: from, toPackage: to });
  }
  return out;
}

function parallelImplementations(state, dirs) {
  const out = [];
  for (const [name, sites] of state.exports) {
    if (name.length < 6 || GENERIC_EXPORTS.has(name)) continue;
    const packages = new Set(sites.map(site => nearestPackage(site.file, dirs) || site.file.split('/')[0]));
    if (packages.size >= 2) out.push({ name, packages: [...packages], sites: sites.slice(0, 6) });
  }
  return out.sort((a, b) => b.packages.length - a.packages.length).slice(0, 200);
}

function runtimeInventory(state) {
  const merged = new Map();
  for (const [engine, sites] of state.engines) {
    if (!(engine in ENGINE_RUNTIME)) continue;
    for (const site of sites) pushTo(merged, engine, { kind: 'binary', platform: ENGINE_RUNTIME[engine], ...site });
  }
  for (const [dep, sites] of state.runtime) for (const site of sites) pushTo(merged, dep, site);
  const dependencies = [];
  const findings = [];
  for (const [dep, sites] of [...merged.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const platform = sites.some(site => site.platform === 'linux-only') ? 'linux-only' : 'any';
    const kind = sites[0].kind;
    const probe = probeCommand(dep, kind);
    dependencies.push({ dep, kind, platform, siteCount: sites.length, sites: sites.slice(0, 8).map(site => ({ file: site.file, line: site.line })), probe });
    findings.push({ class: 'runtime-dependency', kind, file: sites[0].file, line: sites[0].line, evidence: sites[0].evidence,
      detail: 'Runtime dependency "' + dep + '" (' + kind + ', ' + platform + ') must be proven on the real host: ' + probe, dep });
  }
  return { dependencies, findings };
}

function newState() {
  return { findings: [], entries: [], envRefs: new Map(), envTestRefs: new Map(), envMentions: new Map(), flagDefs: new Map(), flagTokens: new Map(), engines: new Map(), runtime: new Map(), mcpTools: [], imports: [], exports: new Map(), paidAi: [], godFunctions: [], tableWrites: [], buildPatches: [] };
}

function scanLedgerFiles(target, ledger, declaredNames) {
  const state = newState();
  const counters = { filesScanned: 0, linesScanned: 0, changedSinceInit: 0, unreadable: 0 };
  for (const file of ledger.files) {
    const text = readText(target, file.path);
    if (text === null) { counters.unreadable += 1; continue; }
    counters.filesScanned += 1;
    counters.linesScanned += file.lines;
    if (sha256(Buffer.from(text, 'utf8')) !== file.sha256) counters.changedSinceInit += 1;
    if (file.path.split('/').pop().toLowerCase().startsWith('dockerfile')) dockerPackages(file.path, text, state);
    absorb(state, file.path, detachResult(scanFile(file.path, text, { declaredEnv: declaredNames })));
  }
  return { state, counters };
}

function countByClass(findings) {
  const out = {};
  for (const finding of findings) out[finding.class] = (out[finding.class] || 0) + 1;
  return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1]));
}

/** Build the whole scan result for an initialised audit. Pure of side effects apart from reading the target. */
export function buildScan(auditDir) {
  const { manifest, ledger } = loadAudit(auditDir);
  const declared = collectDeclaredEnv(manifest.target, ledger);
  const { state, counters } = scanLedgerFiles(manifest.target, ledger, new Set(declared.keys()));
  const dirs = packageDirs(ledger);
  const envVars = envInventory(state, declared);
  const engines = engineMap(state, dirs);
  const crossImports = crossPackageImports(state, dirs);
  const runtime = runtimeInventory(state);
  const arch = buildArchitectureXray({ ledger, state, dirs });
  const hazardClasses = new Set(['hardcoded-disabled-flag', 'hardcoded-branch-gate', 'dropped-parameter', 'silent-fallback']);
  const findings = [...state.findings, ...envFindings(envVars), ...engines.findings, ...crossImports, ...runtime.findings, ...arch.findings]
    .map((finding, index) => ({ id: 'f' + String(index + 1).padStart(5, '0'), ...finding }));
  for (const tool of state.mcpTools) state.entries.push({ kind: 'mcp-tool', name: tool.name, file: tool.file, line: tool.line });
  return {
    schema: 2,
    fingerprint: manifest.fingerprint,
    generatedAt: new Date().toISOString(),
    ...counters,
    summary: { findings: findings.length, byClass: countByClass(findings) },
    sections: {
      architecture: arch.xray,
      trace: { entryPoints: state.entries, hazards: findings.filter(finding => hazardClasses.has(finding.class)).length },
      deadWire: { envVars, mcpTools: state.mcpTools, featureFlags: flagInventory(state), paidAiCallsites: state.paidAi },
      coupling: {
        engines: engines.engines,
        crossPackageImports: crossImports.length,
        crossPackageImporters: [...new Set(crossImports.map(item => item.file))].sort(),
        parallelImplementations: parallelImplementations(state, dirs),
      },
      runtime: { dependencies: runtime.dependencies, mockMirage: findings.filter(finding => finding.class === 'mock-mirage').length },
    },
    findings,
  };
}

function deadWireChecklist(scan) {
  const { envVars, mcpTools, featureFlags } = scan.sections.deadWire;
  const lines = ['# Dead-wire checklist', '', 'Every row must be accounted for in the report section "Dead-wire & unused-capability sweep".', '', '| Item | Type | Scanner status | Where |', '|---|---|---|---|'];
  for (const row of envVars) lines.push('| ' + row.name + ' | env' + (row.paid ? ' (paid)' : '') + ' | ' + row.status + ' (' + row.referenceCount + ' code refs) | ' + (row.declaredIn[0] ? row.declaredIn[0].file + ':' + row.declaredIn[0].line : 'not declared') + ' |');
  for (const tool of mcpTools) lines.push('| ' + tool.name + ' | mcp-tool' + (tool.strict ? ' (strict)' : '') + ' | omits: ' + (tool.omitted.join(', ') || 'none') + '; never read: ' + (tool.neverRead.join(', ') || 'none') + ' | ' + tool.file + ':' + tool.line + ' |');
  for (const flag of featureFlags) lines.push('| ' + flag.name + ' | flag (false) | ' + flag.otherReferences + ' other reference(s) | ' + flag.definitions[0].file + ':' + flag.definitions[0].line + ' |');
  return lines.join('\n') + '\n';
}

function probePlan(scan) {
  const lines = ['# Runtime probe plan', '', 'Run each probe read-only on the real target host and save its output under artifacts/probes/.', 'A dependency that cannot be probed is declared UNVERIFIED / BLOCKED with the exact missing tool or access.', ''];
  for (const dep of scan.sections.runtime.dependencies) {
    lines.push('## ' + dep.dep + ' (' + dep.kind + ', ' + dep.platform + ', ' + dep.siteCount + ' site(s))');
    lines.push('- First site: ' + dep.sites[0].file + ':' + dep.sites[0].line);
    lines.push('- Probe: `' + dep.probe + '`');
    lines.push('- Report line (proven): `- ' + dep.dep + ': [Observed] VERIFIED-ON-HOST | host=<name> | evidence=artifacts/probes/' + dep.dep.replace(/[^\w.-]+/g, '_') + '.txt`');
    lines.push('- Report line (not proven): `- ' + dep.dep + ': [Unverified] UNVERIFIED / BLOCKED | needs=<exact missing tool or access>`', '');
  }
  return lines.join('\n') + '\n';
}

function scanMarkdown(scan, top = 40) {
  const lines = ['# Deterministic scan', '', 'Fingerprint: ' + scan.fingerprint, 'Files scanned: ' + scan.filesScanned + ' (' + scan.linesScanned + ' lines)', '', '## Findings by class'];
  for (const [name, count] of Object.entries(scan.summary.byClass)) lines.push('- ' + name + ': ' + count);
  for (const name of Object.keys(scan.summary.byClass)) {
    lines.push('', '## ' + name);
    const rows = scan.findings.filter(finding => finding.class === name);
    for (const finding of rows.slice(0, top)) lines.push('- ' + finding.id + ' ' + finding.file + ':' + finding.line + ' [' + finding.kind + '] ' + finding.detail);
    if (rows.length > top) lines.push('- … ' + (rows.length - top) + ' more: bgz audit page --file findings.jsonl --grep "' + name + '"');
  }
  return lines.join('\n') + '\n';
}

/** Run the scan and spill everything to <audit-dir>/artifacts. Returns a compact summary only. */
export function runScan(auditDir) {
  const scan = buildScan(auditDir);
  // scan.json holds the inventories; the findings, which can run to hundreds of thousands, live in findings.jsonl.
  const { findings: _findings, ...inventory } = scan;
  const artifacts = [
    spillArtifact(auditDir, 'scan.json', inventory),
    spillLines(auditDir, 'findings.jsonl', scan.findings),
    spillArtifact(auditDir, 'scan.md', scanMarkdown(scan)),
    spillArtifact(auditDir, 'architecture-xray.json', scan.sections.architecture),
    spillArtifact(auditDir, 'architecture-xray.md', renderArchitectureXray(scan.sections.architecture)),
    spillArtifact(auditDir, 'dead-wire-checklist.md', deadWireChecklist(scan)),
    spillArtifact(auditDir, 'runtime-probe-plan.md', probePlan(scan)),
  ];
  const dead = scan.sections.deadWire;
  const arch = scan.sections.architecture;
  return {
    fingerprint: scan.fingerprint,
    filesScanned: scan.filesScanned,
    linesScanned: scan.linesScanned,
    changedSinceInit: scan.changedSinceInit,
    findings: scan.summary.findings,
    byClass: scan.summary.byClass,
    inventory: {
      godFiles: arch.godFiles.length,
      criticalGodFiles: arch.criticalGodFiles.length,
      buildTimePatches: arch.buildTimePatches.length,
      sharedTableWriters: arch.sharedTableWriters.length,
      duplicateRoutes: arch.duplicateRoutes.length,
      deadUnimportedFiles: arch.deadUnimportedCount,
      entryPoints: scan.sections.trace.entryPoints.length,
      envVars: dead.envVars.length,
      mcpTools: dead.mcpTools.length,
      featureFlags: dead.featureFlags.length,
      paidAiCallsites: dead.paidAiCallsites.length,
      engines: scan.sections.coupling.engines.map(engine => engine.engine + (engine.duplicate ? ' (duplicated)' : '')),
      runtimeDependencies: scan.sections.runtime.dependencies.map(dep => dep.dep),
    },
    artifacts,
  };
}

export function renderScanSummary(summary) {
  const lines = ['Scan: ' + summary.filesScanned + ' files, ' + summary.linesScanned + ' lines, ' + summary.findings + ' candidate finding(s)'];
  for (const [name, count] of Object.entries(summary.byClass)) lines.push('  ' + name + ': ' + count);
  const inv = summary.inventory;
  lines.push('Architecture X-Ray: ' + inv.godFiles + ' god file(s) (' + inv.criticalGodFiles + ' critical >=2000 lines), ' + inv.buildTimePatches + ' build-time rewrite(s), ' + inv.sharedTableWriters + ' shared DB table conflict(s), ' + inv.duplicateRoutes + ' duplicate route(s), ' + inv.deadUnimportedFiles + ' unimported file(s)');
  lines.push('Inventory: ' + inv.entryPoints + ' entry points, ' + inv.envVars + ' env vars, ' + inv.mcpTools + ' MCP tool schemas, ' + inv.featureFlags + ' hardcoded-off flags, ' + inv.paidAiCallsites + ' paid-AI call sites');
  lines.push('Engines: ' + (inv.engines.join(', ') || 'none found'));
  lines.push('Runtime dependencies (' + inv.runtimeDependencies.length + '): ' + (inv.runtimeDependencies.slice(0, 20).join(', ') || 'none found') + (inv.runtimeDependencies.length > 20 ? ', …' : ''));
  if (summary.changedSinceInit) lines.push('Note: ' + summary.changedSinceInit + ' file(s) changed since init; coverage will mark them stale.');
  lines.push('Spilled to disk:');
  for (const artifact of summary.artifacts) lines.push('  ' + artifact.name + ' (' + artifact.lines + ' lines, ' + artifact.bytes + ' bytes)');
  lines.push('Page selectively: bgz audit page --audit <dir> --file findings.jsonl --grep <class> | --head N | --tail N | --lines A-B');
  return lines.join('\n');
}
