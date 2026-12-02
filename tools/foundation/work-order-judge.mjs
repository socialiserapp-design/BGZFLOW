import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { runDeepQualityGate, loadArchitectureContract } from './quality-gate.mjs';

// Judging half of the work-order runner: what changed, whether it stayed in scope, and whether the checks pass.
const GIT_TIMEOUT_MS = 120000;
function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesAllowed(file, list) {
  const entries = Array.isArray(list) ? list : [];
  return entries.some(entry => {
    const pattern = String(entry).replace(/\\/g, '/');
    if (!pattern) return false;
    if (pattern.endsWith('/')) return file === pattern.slice(0, -1) || file.startsWith(pattern);
    if (pattern.includes('*')) {
      return new RegExp('^' + pattern.split('*').map(escapeRegex).join('.*') + '$').test(file);
    }
    return file === pattern;
  });
}

export function isSkipped(file) {
  if (file.startsWith('.bgzflow/')) return true;
  return !file.includes('/') && /TRACKER.*\.html$/i.test(file);
}

export function gitStatus(cwd) {
  const run = spawnSync('git', ['-c', 'core.quotepath=false', 'status', '--porcelain', '-z', '-uall'], { cwd, encoding: 'utf8', windowsHide: true, timeout: GIT_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 });
  const parts = String(run.stdout || '').split('\0');
  const entries = [];
  for (let index = 0; index < parts.length; index += 1) {
    const record = parts[index];
    if (!record) continue;
    const status = record.slice(0, 2);
    const file = record.slice(3).replace(/\\/g, '/');
    entries.push({ file, untracked: status === '??' });
    if (status[0] === 'R' || status[1] === 'R' || status[0] === 'C' || status[1] === 'C') index += 1;
  }
  return entries;
}

function countLines(text) {
  if (!text) return 0;
  const lines = text.split(/\r?\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.length;
}

function headFile(cwd, file) {
  const run = spawnSync('git', ['-c', 'core.quotepath=false', 'show', 'HEAD:' + file], { cwd, encoding: 'utf8', windowsHide: true, timeout: GIT_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 });
  return run.status === 0 ? String(run.stdout || '') : '';
}

function diffLines(cwd, file) {
  const run = spawnSync('git', ['-c', 'core.quotepath=false', 'diff', 'HEAD', '--unified=0', '--', file], { cwd, encoding: 'utf8', windowsHide: true, timeout: GIT_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 });
  const added = [];
  let removed = 0;
  for (const line of String(run.stdout || '').split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) added.push(line.slice(1));
    else if (line.startsWith('-')) removed += 1;
  }
  return { added, removed };
}

function depNames(parsed) {
  const names = [];
  for (const key of ['dependencies', 'devDependencies']) {
    const block = parsed && parsed[key];
    if (block && typeof block === 'object') names.push(...Object.keys(block));
  }
  return names;
}

function readJson(text) {
  try { return JSON.parse(text); } catch { return {}; }
}

export function fileHash(file) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
  catch { return null; }
}

function killTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, timeout: 15000 });
    return;
  }
  try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
}

export function runWorker(command, { cwd, capMs }) {
  return new Promise(resolve => {
    let finished = false;
    let hitCap = false;
    let timer = null;
    let stdout = '';
    let stderr = '';
    const finish = (code, signal, error) => {
      if (finished) return;
      finished = true;
      if (timer) { clearTimeout(timer); timer = null; }
      resolve({ stdout, stderr, code: code == null ? 1 : code, signal: signal || null, timedOut: hitCap, error: error || null });
    };
    let child;
    try {
      child = spawn(command, { cwd, shell: true, windowsHide: true, detached: process.platform !== 'win32' });
    } catch (error) {
      finish(1, null, error);
      return;
    }
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', error => finish(1, null, error));
    child.on('close', (code, signal) => finish(code, signal, null));
    timer = setTimeout(() => {
      hitCap = true;
      killTree(child.pid);
      setTimeout(() => finish(child.exitCode, child.signalCode, null), 1500);
    }, capMs);
  });
}

function checkDiffBudget(diffBudget, changed, added) {
  if (!diffBudget || typeof diffBudget !== 'object') return [];
  const out = [];
  if (diffBudget.maxFiles > 0 && changed.length > diffBudget.maxFiles) {
    out.push('Diff budget exceeded: changed ' + changed.length + ' files (limit ' + diffBudget.maxFiles + ').');
  }
  if (diffBudget.maxAddedLines > 0 && added > diffBudget.maxAddedLines) {
    out.push('Diff budget exceeded: added ' + added + ' lines (limit ' + diffBudget.maxAddedLines + '). Strip unrequested additions.');
  }
  return out;
}

const TEST_FILE_RE = /(?:^|\/)(?:__tests__|tests?|e2e)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const MOCK_MIRAGE_RE = /\b(?:vi|jest)\.(?:mock|doMock)\(\s*['"`](?:\.{1,2}\/[^'"`]+|(?:node:)?child_process|puppeteer(?:-core)?|playwright(?:-core)?|fluent-ffmpeg|execa)['"`]|\bmock\.module\(\s*['"`]\.{1,2}\/[^'"`]+['"`]/;

export function judgeOrder({ cwd, allowed = [], protectedPaths = [], checks = [], role = 'build', allowPackages = [], allowUnitMocks = false, diffBudget = null, baseline = null, workerExit = null } = {}) {
  let entries = gitStatus(cwd).filter(entry => !isSkipped(entry.file));
  const base = baseline instanceof Map ? baseline : (baseline && typeof baseline === 'object' ? new Map(Object.entries(baseline)) : null);
  if (base) {
    entries = entries.filter(entry => {
      if (!base.has(entry.file)) return true;
      return fileHash(path.join(cwd, entry.file)) !== base.get(entry.file);
    });
  }
  const changed = entries.map(entry => entry.file);
  const untracked = new Set(entries.filter(entry => entry.untracked).map(entry => entry.file));
  const addedLines = [];
  const mockMirageFiles = [];
  let added = 0;
  let removed = 0;

  for (const file of changed) {
    let fileAdded = [];
    if (untracked.has(file)) {
      const text = fs.readFileSync(path.join(cwd, file), 'utf8');
      added += countLines(text);
      fileAdded = text.split(/\r?\n/);
      if (fileAdded[fileAdded.length - 1] === '') fileAdded.pop();
    } else {
      const diff = diffLines(cwd, file);
      added += diff.added.length;
      removed += diff.removed;
      fileAdded = diff.added;
    }
    addedLines.push(...fileAdded);
    if (!allowUnitMocks && TEST_FILE_RE.test(file) && fileAdded.some(line => MOCK_MIRAGE_RE.test(line))) {
      mockMirageFiles.push(file);
    }
  }

  const joined = addedLines.join('\n');
  const countOf = pattern => (joined.match(pattern) || []).length;
  const newPackages = [];
  for (const file of changed.filter(name => name === 'package.json' || name.endsWith('/package.json'))) {
    const before = new Set(depNames(readJson(headFile(cwd, file))));
    const after = depNames(readJson(fs.readFileSync(path.join(cwd, file), 'utf8')));
    for (const name of after) {
      if (!before.has(name) && !newPackages.includes(name) && !allowPackages.includes(name)) newPackages.push(name);
    }
  }

  const metrics = {
    added,
    removed,
    newFiles: changed.filter(file => untracked.has(file)),
    placeholders: countOf(/TODO|FIXME|XXX/g) + countOf(/not implemented|implement this|rest of the code|existing code/gi),
    emptyCatches: countOf(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/g),
    skippedTests: countOf(/\.skip\(|\.only\(|xit\(|xdescribe\(|\{\s*skip:\s*true|\{\s*only:\s*true|\.todo\(/g),
    mockMirageFiles,
    newPackages,
  };

  const problems = [];
  for (const file of changed) {
    if (!matchesAllowed(file, allowed)) problems.push('Changed file outside the only-touch list: ' + file + '.');
    if (matchesAllowed(file, protectedPaths)) problems.push('Changed protected file: ' + file + '.');
    if (role === 'review') problems.push('Review job changed ' + file + '.');
  }
  if (workerExit !== null && workerExit !== undefined) {
    if (Number(workerExit) !== 0) problems.push('worker exited with code ' + workerExit + '.');
    else if (role === 'build' && changed.length === 0) problems.push('the worker changed nothing.');
  }
  if (metrics.placeholders > 0) problems.push('Added lines contain ' + metrics.placeholders + ' placeholder marker(s).');
  if (metrics.emptyCatches > 0) problems.push('Added lines contain ' + metrics.emptyCatches + ' empty catch block(s).');
  if (metrics.skippedTests > 0) problems.push('Added lines contain ' + metrics.skippedTests + ' skipped test(s).');
  if (mockMirageFiles.length) problems.push('Added test lines mock first-party module(s) or core runners (mock-mirage) in: ' + mockMirageFiles.join(', ') + '. Test real module behaviour through its public interface or a real integration boundary instead.');
  if (metrics.newPackages.length) problems.push('New package(s) added: ' + metrics.newPackages.join(', ') + '.');
  problems.push(...checkDiffBudget(diffBudget, changed, added));

  if (role === 'build' && changed.length > 0) {
    const hasJsTs = changed.some(file => /\.(?:js|mjs|cjs|ts|tsx|jsx)$/i.test(file));
    if (hasJsTs || loadArchitectureContract(cwd)) {
      const qgate = runDeepQualityGate(cwd, { stagedOnly: false });
      if (!qgate.ok) {
        for (const f of (qgate.findings || []).slice(0, 6)) {
          problems.push(`Quality gate: ${f.file}:${f.line || 1} [${f.rule}] ${f.message}`);
        }
      }
    }
  }

  const results = [];
  for (const cmd of Array.isArray(checks) ? checks : []) {
    const run = spawnSync(cmd, { cwd, shell: true, encoding: 'utf8', windowsHide: true, timeout: 15 * 60 * 1000, maxBuffer: 16 * 1024 * 1024 });
    const exit = run.status == null ? 1 : run.status;
    const output = (String(run.stdout || '') + String(run.stderr || '')).replace(/\s+$/, '');
    const tail = output ? output.split(/\r?\n/).slice(-8) : [];
    results.push({ cmd, exit, tail });
    if (exit !== 0) problems.push('Check failed: ' + cmd);
  }

  return { accepted: problems.length === 0, problems, changed, metrics, checks: results };
}

export function renderVerdict(verdict, { title } = {}) {
  const problems = Array.isArray(verdict.problems) ? verdict.problems : [];
  const changed = Array.isArray(verdict.changed) ? verdict.changed : [];
  const metrics = verdict.metrics || {};
  const body = [];
  if (title) body.push('Order: ' + title);
  body.push('Changed: ' + (changed.length ? changed.join(', ') : 'none'));
  body.push('Lines: +' + (metrics.added || 0) + ' -' + (metrics.removed || 0));
  for (const problem of problems) body.push('- ' + problem);
  for (const check of Array.isArray(verdict.checks) ? verdict.checks : []) {
    if (check.exit === 0 || !Array.isArray(check.tail) || !check.tail.length) continue;
    body.push('Check: ' + check.cmd);
    for (const line of check.tail.slice(-4)) body.push('  ' + line);
  }
  const lines = body.slice(0, 14);
  lines.push(verdict.accepted ? 'VERDICT: ACCEPTED BY SCRIPT' : 'VERDICT: FAILED (' + problems.length + ' problem(s))');
  return lines.join('\n');
}
