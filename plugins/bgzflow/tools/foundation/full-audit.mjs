import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditPaths, listArtifacts, pageArtifact, readJsonFile, renderPage, sha256, spillArtifact, spillLines, writeJsonFile } from './full-audit-store.mjs';
import { assignChunks, detectCapabilities, planWorkers, toolVersions } from './full-audit-capabilities.mjs';
import { CHUNK_LIMITS, DEFAULT_MAX_FILE_BYTES, buildLedger, buildVerticalSlices, computeFingerprint, ledgerDigest, readHead, sliceChunks } from './full-audit-ledger.mjs';
import { computeCoverage, logChunk, logTemplate, renderCoverage, renderTriage, triageLogs } from './full-audit-coverage.mjs';
import { renderScanSummary, runScan } from './full-audit-scan.mjs';
import { renderValidation, validateReport } from './full-audit-validate.mjs';

// bgz audit: the full-spectrum audit engine. Deterministic steps first (ledger, chunks, scan, coverage,
// report gate); model judgment happens between them and is held to what these steps can check.

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(HERE, '..', '..');
export const DEPTHS = ['full', 'feature', 'architecture', 'bugs'];
export const HOST_MODES = ['probe', 'real-run'];

const USAGE = [
  'Usage: bgz audit <command> [options]',
  '',
  '  init       --target <dir> [--out <dir>] [--depth full|feature|architecture|bugs] [--feature <name>]',
  '             [--scope <path,path>] [--exclude <path,path>] [--tracked-only] [--include-docs] [--max-file-kb <n>]',
  '             [--host-mode probe|real-run] [--spend-cap <amount>] [--workers "bulk=<a>,<b>;frontier=<c>"]',
  '             [--no-versions] [--refresh] [--json]',
  '             Capability self-check, coverage ledger (SHA-256 + line count), reading chunks,',
  '             run fingerprint and the 3-question startup prompt.',
  '  scan       --audit <dir> [--json]      Deterministic scan + Architecture X-Ray; spilled to <dir>/artifacts.',
  '  xray       --audit <dir> [--json]      Print the 1-page Principal Engineer Architecture X-Ray.',
  '  log-chunk  --audit <dir> --chunk <id> --worker <name> [--model <m>] (--file <json> | --stdin)',
  '             --audit <dir> --chunk <id> --template     Print a blank learning log for that chunk.',
  '  coverage   --audit <dir> [--json]      Exit 1 unless every ledger file is read and unchanged.',
  '  triage     --audit <dir> [--labels <jsonl>] [--json]   Cluster the learning logs into a compact index.',
  '  validate   --audit <dir> --report <file> [--json]      Mechanical report gate; exit 1 on rejection.',
  '  page       --audit <dir> --list',
  '             --audit <dir> --file <name> [--head <n> | --tail <n> | --lines <a-b> | --grep <regex> [--context <n>]] [--max <n>]',
  '',
  'Exit code: 0 ok, 1 gate failed or command error, 2 usage error.',
].join('\n');

const VALUE_FLAGS = ['target', 'out', 'depth', 'feature', 'scope', 'exclude', 'max-file-kb', 'host-mode', 'spend-cap', 'workers', 'audit', 'chunk', 'worker', 'model', 'file', 'report', 'labels', 'head', 'tail', 'lines', 'grep', 'context', 'max'];
const BOOLEAN_FLAGS = ['include-docs', 'tracked-only', 'no-versions', 'refresh', 'json', 'stdin', 'template', 'list'];

class UsageError extends Error {}

function parseArgs(args) {
  const flags = {};
  for (let index = 0; index < args.length; index += 1) {
    const name = String(args[index]).replace(/^--/, '');
    if (!String(args[index]).startsWith('--')) throw new UsageError('Unexpected argument: ' + args[index]);
    if (BOOLEAN_FLAGS.includes(name)) { flags[name] = true; continue; }
    if (!VALUE_FLAGS.includes(name)) throw new UsageError('Unknown option: --' + name);
    if (args[index + 1] === undefined) throw new UsageError('Missing value for --' + name);
    index += 1;
    flags[name] = args[index];
  }
  return flags;
}

const csv = raw => String(raw || '').split(',').map(part => part.trim().replace(/\\/g, '/').replace(/^\.\//, '')).filter(Boolean);

function requireAudit(flags) {
  if (!flags.audit) throw new UsageError('Missing --audit <dir> (the folder bgz audit init created).');
  return path.resolve(flags.audit);
}

function auditSkillDigest(pluginRoot) {
  const root = path.join(pluginRoot, 'skills', 'bg-full-spectrum-audit');
  const out = {};
  const walk = dir => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.md')) out[path.relative(root, full).replace(/\\/g, '/')] = sha256(fs.readFileSync(full));
    }
  };
  walk(root);
  return out;
}

function resolveAnswers({ depth, feature, hostMode, spendCap }) {
  if (depth && !DEPTHS.includes(depth)) throw new UsageError('--depth must be one of: ' + DEPTHS.join(', ') + '.');
  if (hostMode && !HOST_MODES.includes(hostMode)) throw new UsageError('--host-mode must be probe or real-run.');
  if (hostMode === 'real-run' && !String(spendCap || '').trim()) throw new UsageError('--host-mode real-run needs --spend-cap <amount>: a real end-to-end run is never started without a stated cap.');
  const pending = [];
  if (!depth) pending.push('depth');
  if (!hostMode) pending.push('hostMode');
  return { depth: depth || 'full', feature: feature || '', hostMode: hostMode || 'probe', spendCap: hostMode === 'real-run' ? String(spendCap).trim() : '', pending };
}

/** The short prompt shown at startup: three questions, with what was detected so the user can just confirm. */
export function buildStartupPrompt({ targetName, totals, chunkCount, answers, plan, caps }) {
  const given = key => (answers.pending.includes(key) ? '' : ' [given]');
  const roles = plan.roles;
  const frontier = [...new Set([roles.tracer, roles.adversarialVerifier].filter(Boolean))].join(', ') || 'none named';
  const lines = [
    'BGZ AUDIT: 3 answers start the run (reply like "1a 2a 3 ok").',
    '1. Target and depth for "' + targetName + '": (a) full product/codebase  (b) feature: <name or path>  (c) architecture  (d) bugs. Now: ' + answers.depth + given('depth'),
    '2. Live host: (a) read-only probe  (b) authorised real end-to-end run with spend cap: <amount>. Now: ' + (answers.hostMode === 'real-run' ? 'real run, cap ' + answers.spendCap : 'read-only probe') + given('hostMode'),
    '3. Workers: bulk chunk reading -> ' + (roles.bulkReaders.join(', ') || 'none named') + '; tracing, synthesis, adversarial check -> ' + frontier + '. OK, or name changes.',
    'Scope found: ' + totals.files + ' files, ' + totals.lines + ' lines, ' + chunkCount + ' reading chunks.',
    'Runs here: ' + caps.local.length + ' capability group(s). Route: ' + caps.route.length + '. Blocked: ' + (caps.blocked.map(item => item.what).join('; ') || 'nothing') + '.',
  ];
  return lines.join('\n');
}

/** Where the lines are, by top-level folder, so the user can see at a glance what the scope really contains. */
function largestAreas(files, top = 6) {
  const areas = new Map();
  for (const file of files) {
    const folder = file.path.includes('/') ? file.path.slice(0, file.path.indexOf('/')) : '(root)';
    const area = areas.get(folder) || { folder, files: 0, lines: 0 };
    area.files += 1;
    area.lines += file.lines;
    areas.set(folder, area);
  }
  return [...areas.values()].sort((a, b) => b.lines - a.lines).slice(0, top);
}

function resegment(segments, lines) {
  return segments.filter(segment => segment.startLine <= Math.max(1, lines)).map(segment => {
    const endLine = segment.toEnd || segment.endLine > lines ? lines : segment.endLine;
    return { ...segment, endLine, lines: Math.max(0, endLine - segment.startLine + 1) };
  });
}

/** Keep existing chunks (and their logs), drop removed files, resize changed ones, and append chunks for new files. */
function refreshChunks(auditDir, ledger) {
  const paths = auditPaths(auditDir);
  const old = readJsonFile(paths.chunks, 'Chunk list').chunks;
  const current = new Map(ledger.files.map(file => [file.path, file]));
  const seen = new Set();
  const kept = [];
  for (const chunk of old) {
    const files = chunk.files.flatMap(segment => (current.has(segment.path) ? resegment([segment], current.get(segment.path).lines) : []));
    for (const segment of files) seen.add(segment.path);
    if (files.length) kept.push({ ...chunk, files, lines: files.reduce((sum, segment) => sum + segment.lines, 0) });
  }
  const fresh = ledger.files.filter(file => !seen.has(file.path));
  const lastNumber = old.reduce((max, chunk) => Math.max(max, Number(chunk.id.slice(1)) || 0), 0);
  return [...kept, ...sliceChunks(fresh, ledger.imports, CHUNK_LIMITS, { firstNumber: lastNumber + 1 })];
}

function previousFingerprints(paths, refresh) {
  if (!refresh || !fs.existsSync(paths.manifest)) return [];
  const old = readJsonFile(paths.manifest, 'Audit manifest');
  return [...(old.previousFingerprints || []), old.fingerprint];
}

function resolveLocations(options) {
  if (!options.target) throw new UsageError('Missing --target <dir>: the folder to audit.');
  const target = path.resolve(options.target);
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) throw new Error('Audit target is not a folder: ' + target);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');
  return {
    target,
    auditDir: path.resolve(options.out || path.join(target, '.bgzflow', 'audits', stamp)),
    ledgerOptions: { scope: options.scope || [], exclude: options.exclude || [], includeDocs: Boolean(options.includeDocs), trackedOnly: Boolean(options.trackedOnly), maxFileBytes: options.maxFileBytes || DEFAULT_MAX_FILE_BYTES },
  };
}

/**
 * Start (or refresh) an audit: capability self-check, coverage ledger, chunks, fingerprint, startup prompt.
 * `capabilities` may be injected by tests; otherwise the machine is probed.
 */
export async function initAudit(options = {}) {
  const { target, auditDir, ledgerOptions } = resolveLocations(options);
  const answers = resolveAnswers(options);
  const paths = auditPaths(auditDir);
  const caps = options.capabilities || await detectCapabilities({ versions: options.versions !== false, hostMode: answers.hostMode });
  const ledger = buildLedger(target, { ...ledgerOptions, auditDir });
  if (!ledger.files.length) throw new Error('No owned source files found in ' + target + ' (scope: ' + (ledgerOptions.scope.join(', ') || 'whole target') + '). Check --target, --scope and --exclude.');
  const refresh = Boolean(options.refresh && fs.existsSync(paths.chunks));
  const chunks = refresh ? refreshChunks(auditDir, ledger) : sliceChunks(ledger.files, ledger.imports);
  const slices = buildVerticalSlices(ledger.files, ledger.imports);
  const plan = planWorkers({ caps, workers: options.workers || '', chunkCount: chunks.length });
  const assignment = assignChunks(chunks.map(chunk => chunk.id), plan.readers);
  for (const chunk of chunks) chunk.assignee = assignment[chunk.id] || '';
  const head = readHead(target);
  const scope = { depth: answers.depth, feature: answers.feature, hostMode: answers.hostMode, ...ledgerOptions };
  const print = computeFingerprint({ head: head.head, dirty: head.dirty, content: ledgerDigest(ledger.files), scope, tools: toolVersions(caps), roles: plan.roles, skills: auditSkillDigest(options.pluginRoot || PLUGIN_ROOT) });
  const prompt = buildStartupPrompt({ targetName: path.basename(target), totals: ledger.totals, chunkCount: chunks.length, answers, plan, caps });
  const manifest = {
    schema: 2, createdAt: new Date().toISOString(), target, options: ledgerOptions, answers,
    head: head.head, dirty: head.dirty, headDiagnostic: head.diagnostic,
    fingerprint: print.fingerprint, components: print.components, previousFingerprints: previousFingerprints(paths, refresh), roles: plan.roles,
  };
  fs.mkdirSync(paths.logs, { recursive: true });
  writeJsonFile(paths.manifest, manifest);
  writeJsonFile(paths.ledger, { source: ledger.source, diagnostic: ledger.diagnostic, totals: ledger.totals, godFiles: ledger.godFiles, excludedByReason: ledger.excludedByReason, outOfScope: ledger.outOfScope, excluded: ledger.excluded.filter(item => item.reason === 'secret-file'), files: ledger.files });
  writeJsonFile(paths.chunks, { limits: CHUNK_LIMITS, chunks });
  writeJsonFile(paths.slices, { slices });
  writeJsonFile(paths.capabilities, caps);
  fs.writeFileSync(paths.prompt, prompt + '\n', 'utf8');
  const artifacts = [
    spillLines(auditDir, 'excluded.jsonl', ledger.excluded),
    spillArtifact(auditDir, 'worker-plan.json', { ...plan, assignment }),
  ];
  return {
    auditDir, fingerprint: print.fingerprint, refreshed: refresh, source: ledger.source, diagnostic: ledger.diagnostic,
    totals: ledger.totals, godFiles: ledger.godFiles, chunks: chunks.length, slices: slices.length, excludedByReason: ledger.excludedByReason, outOfScope: ledger.outOfScope,
    untracked: ledger.untracked, untrackedSkipped: ledger.untrackedSkipped, largestAreas: largestAreas(ledger.files),
    answers, plan, capabilities: { local: caps.local, route: caps.route, blocked: caps.blocked }, prompt, artifacts,
  };
}

function renderInit(result) {
  const lines = [result.prompt, '', 'Audit folder: ' + result.auditDir, 'Run fingerprint: ' + result.fingerprint + (result.refreshed ? ' (refreshed)' : '')];
  lines.push('Ledger: ' + result.totals.files + ' files, ' + result.totals.lines + ' lines, ' + result.slices + ' vertical slices via ' + result.source + (result.diagnostic ? ' (' + result.diagnostic + ')' : ''));
  if (result.godFiles && result.godFiles.length) {
    lines.push('God files (>=600 lines): ' + result.godFiles.length + ' (' + result.godFiles.filter(g => g.severity === 'critical').length + ' critical >=2,000 lines) — top: ' + result.godFiles.slice(0, 5).map(g => g.path + ' (' + g.lines + 'L)').join(', '));
  }
  const excluded = Object.entries(result.excludedByReason).map(([reason, count]) => reason + ' ' + count).join(', ');
  lines.push('Left out with a reason (artifacts/excluded.jsonl): ' + (excluded || 'nothing') + (result.outOfScope ? '; outside --scope: ' + result.outOfScope : ''));
  lines.push('Largest areas: ' + result.largestAreas.map(area => area.folder + ' ' + area.files + ' files / ' + area.lines + ' lines').join('; '));
  if (result.untracked) lines.push('Includes ' + result.untracked + ' untracked file(s) git does not ignore. Use --tracked-only, --scope or --exclude to narrow the audit.');
  if (result.untrackedSkipped) lines.push('Left out ' + result.untrackedSkipped + ' untracked file(s) (--tracked-only).');
  lines.push('Can run here:', ...result.capabilities.local.map(item => '  - ' + item));
  if (result.capabilities.route.length) lines.push('Route to another authorised provider:', ...result.capabilities.route.map(item => '  - ' + item));
  if (result.capabilities.blocked.length) lines.push('Blocked:', ...result.capabilities.blocked.map(item => '  - ' + item.what + ': ' + item.why + '. Needs: ' + item.needs));
  for (const note of result.plan.notes) lines.push('Note: ' + note);
  if (result.answers.pending.length) lines.push('Waiting on the startup answers above (' + result.answers.pending.join(', ') + '); defaults are in use until then.');
  return lines.join('\n');
}

function readLogInput(flags, input) {
  const raw = flags.file ? fs.readFileSync(path.resolve(flags.file), 'utf8') : input;
  if (!String(raw || '').trim()) throw new UsageError('log-chunk needs the learning log as JSON: --file <json> or --stdin. Use --template to get the shape.');
  try { return JSON.parse(raw); }
  catch (error) { throw new Error('The learning log is not valid JSON: ' + error.message); }
}

const emit = (io, flags, value, text) => io.write(flags.json ? JSON.stringify(value, null, 2) : text);

async function cmdInit(flags, io) {
  const result = await initAudit({
    target: flags.target, out: flags.out, depth: flags.depth, feature: flags.feature, hostMode: flags['host-mode'], spendCap: flags['spend-cap'],
    scope: csv(flags.scope), exclude: csv(flags.exclude), includeDocs: flags['include-docs'], trackedOnly: flags['tracked-only'], workers: flags.workers,
    maxFileBytes: flags['max-file-kb'] ? Number(flags['max-file-kb']) * 1000 : undefined, versions: !flags['no-versions'], refresh: flags.refresh,
  });
  emit(io, flags, result, renderInit(result));
  return 0;
}

function cmdScan(flags, io) {
  const summary = runScan(requireAudit(flags));
  emit(io, flags, summary, renderScanSummary(summary));
  return 0;
}

function cmdXray(flags, io) {
  const auditDir = requireAudit(flags);
  const paths = auditPaths(auditDir);
  const jsonFile = path.join(paths.artifacts, 'architecture-xray.json');
  const mdFile = path.join(paths.artifacts, 'architecture-xray.md');
  if (!fs.existsSync(jsonFile) || !fs.existsSync(mdFile)) throw new Error('Architecture X-Ray is missing; run bgz audit scan --audit "' + auditDir + '" first.');
  emit(io, flags, readJsonFile(jsonFile, 'Architecture X-Ray'), fs.readFileSync(mdFile, 'utf8'));
  return 0;
}

function cmdLogChunk(flags, io) {
  const auditDir = requireAudit(flags);
  if (!flags.chunk) throw new UsageError('Missing --chunk <id>.');
  if (flags.template) { io.write(JSON.stringify(logTemplate(auditDir, flags.chunk), null, 2)); return 0; }
  const result = logChunk(auditDir, { chunk: flags.chunk, worker: flags.worker, model: flags.model, log: readLogInput(flags, io.input) });
  const text = result.ok
    ? 'Logged ' + result.chunk + ' (revision ' + result.revision + ', ' + result.files + ' file notes, ' + result.findings + ' findings).'
    : 'Learning log for ' + result.chunk + ' rejected:\n' + result.problems.map(item => '- ' + item).join('\n');
  emit(io, flags, result, text);
  return result.ok ? 0 : 1;
}

function cmdCoverage(flags, io) {
  const auditDir = requireAudit(flags);
  const coverage = computeCoverage(auditDir);
  spillArtifact(auditDir, 'coverage.json', coverage);
  emit(io, flags, { ok: coverage.ok, percent: coverage.percent, totals: coverage.totals, unread: coverage.unread.length, stale: coverage.stale.length, missing: coverage.missing.length, newFiles: coverage.newFiles.length }, renderCoverage(coverage));
  return coverage.ok ? 0 : 1;
}

function cmdTriage(flags, io) {
  const triage = triageLogs(requireAudit(flags), { labelsFile: flags.labels ? path.resolve(flags.labels) : '' });
  emit(io, flags, { findings: triage.findings, logs: triage.logs, classifier: triage.classifier, clusters: triage.clusters.map(cluster => ({ cluster: cluster.cluster, count: cluster.count })), artifacts: triage.artifacts }, renderTriage(triage));
  return 0;
}

function cmdValidate(flags, io) {
  if (!flags.report) throw new UsageError('Missing --report <file>.');
  const result = validateReport(requireAudit(flags), path.resolve(flags.report));
  emit(io, flags, result, renderValidation(result));
  return result.ok ? 0 : 1;
}

function cmdPage(flags, io) {
  const auditDir = requireAudit(flags);
  if (flags.list) { io.write(listArtifacts(auditDir).map(item => item.name + '  ' + item.bytes + ' bytes').join('\n')); return 0; }
  if (!flags.file) throw new UsageError('Missing --file <name> (or use --list).');
  const page = pageArtifact(auditDir, flags.file, { head: flags.head, tail: flags.tail, range: flags.lines, grep: flags.grep, context: flags.context, max: flags.max });
  emit(io, flags, page, renderPage(page));
  return 0;
}

const COMMANDS = { init: cmdInit, scan: cmdScan, xray: cmdXray, 'log-chunk': cmdLogChunk, coverage: cmdCoverage, triage: cmdTriage, validate: cmdValidate, page: cmdPage };

export async function runAuditCli(args = [], { write = console.log, writeErr = console.error, input = '' } = {}) {
  const sub = args[0];
  if (!sub || ['help', '--help', '-h'].includes(sub) || args.includes('--help')) { write(USAGE); return 0; }
  const command = COMMANDS[sub];
  if (!command) { writeErr('Unknown audit command: ' + sub + '\n' + USAGE); return 2; }
  try {
    return await command(parseArgs(args.slice(1)), { write, input });
  } catch (error) {
    writeErr('bgz audit ' + sub + ': ' + error.message);
    return error instanceof UsageError ? 2 : 1;
  }
}
