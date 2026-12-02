import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { toolchainDir } from './toolchain.mjs';

// Project-agnostic changed-files mutation runner backed by BGZFLOW's shared StrykerJS install.
// Mutates ONLY changed non-test JS/TS files using the project's own test command, leaving the
// repository working tree untouched (temp config, tempDir, and JSON report live under os.tmpdir()).

const JS_TS_CODE_RE = /\.(?:[cm]?[jt]sx?)$/i;
const TEST_OR_CONFIG_RE = /(?:^|\/)(?:__tests__|tests?|__mocks__|fixtures|mocks|e2e|dist|build|coverage|node_modules|\.bgzflow)\/|\.(?:test|spec|d|config)\.[cm]?[jt]sx?$/i;

export function strykerBinPath() {
  return path.join(toolchainDir(), 'v1', 'node_modules', '@stryker-mutator', 'core', 'bin', 'stryker.js');
}

function listChangedCodeFiles(cwd, base = '') {
  const files = new Set();
  const add = raw => {
    for (const line of String(raw || '').split(/\r?\n/)) {
      const rel = line.trim().replace(/\\/g, '/').replace(/^\.\//, '');
      if (!rel || !JS_TS_CODE_RE.test(rel) || TEST_OR_CONFIG_RE.test(rel)) continue;
      if (fs.existsSync(path.join(cwd, rel))) files.add(rel);
    }
  };
  if (base) {
    const diff = spawnSync('git', ['-c', 'core.quotepath=false', 'diff', '--name-only', base], { cwd, encoding: 'utf8', windowsHide: true, timeout: 15000 });
    if (diff.status === 0) add(diff.stdout);
  }
  const status = spawnSync('git', ['-c', 'core.quotepath=false', 'status', '--porcelain'], { cwd, encoding: 'utf8', windowsHide: true, timeout: 15000 });
  if (status.status === 0) {
    for (const row of String(status.stdout || '').split(/\r?\n/)) {
      if (!row || row.length < 4) continue;
      const target = row.slice(3).includes(' -> ') ? row.slice(3).split(' -> ').pop() : row.slice(3);
      add(target);
    }
  }
  return [...files].sort();
}

function summarizeReport(reportJson, minScore) {
  let killed = 0;
  let survived = 0;
  let timeout = 0;
  let noCoverage = 0;
  let compileError = 0;
  const survivors = [];
  const files = reportJson?.files || {};
  for (const [filePath, data] of Object.entries(files)) {
    for (const m of data?.mutants || []) {
      const st = String(m.status || '');
      if (st === 'Killed') killed += 1;
      else if (st === 'Timeout') timeout += 1;
      else if (st === 'Survived') {
        survived += 1;
        survivors.push({ file: filePath, line: m.location?.start?.line || 0, mutator: m.mutatorName || 'unknown', replacement: String(m.replacement || '').slice(0, 80) });
      } else if (st === 'NoCoverage') {
        noCoverage += 1;
        survivors.push({ file: filePath, line: m.location?.start?.line || 0, mutator: m.mutatorName || 'unknown', replacement: String(m.replacement || '').slice(0, 80), uncovered: true });
      } else if (st === 'CompileError') compileError += 1;
    }
  }
  const detected = killed + timeout;
  const undetected = survived + noCoverage;
  const totalScored = detected + undetected;
  const score = totalScored > 0 ? Math.round((detected / totalScored) * 1000) / 10 : 100;
  return {
    ok: totalScored === 0 ? true : score >= minScore,
    score,
    minScore,
    counts: { killed, timeout, survived, noCoverage, compileError, totalScored },
    survivors: survivors.slice(0, 25),
  };
}

/**
 * Run changed-files StrykerJS mutation testing on any JS/TS repo using its own test command.
 */
export function runMutationCheck({ cwd = process.cwd(), files = [], base = '', testCmd = '', minScore = 60, timeoutMs = 180000 } = {}) {
  const root = path.resolve(cwd);
  const bin = strykerBinPath();
  if (!fs.existsSync(bin)) {
    return { ok: false, status: 'missing-tool', reason: 'StrykerJS is not installed in BGZFLOW shared toolchain. Run `bgz toolchain install`.' };
  }
  const targets = (Array.isArray(files) && files.length ? files : listChangedCodeFiles(root, base))
    .map(f => String(f).trim().replace(/\\/g, '/').replace(/^\.\//, ''))
    .filter(f => f && JS_TS_CODE_RE.test(f) && !TEST_OR_CONFIG_RE.test(f) && fs.existsSync(path.join(root, f)));
  if (!targets.length) {
    return { ok: true, status: 'skipped', reason: 'No changed non-test JS/TS source files to mutate.', targets: [] };
  }
  const cmd = String(testCmd || '').trim() || 'npm test';
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'bgz-stryker-'));
  const reportFile = path.join(scratch, 'mutation-report.json');
  const configFile = path.join(scratch, 'stryker.config.json');
  const tempDirRel = '.bgzflow-stryker-tmp';
  try {
    const config = {
      testRunner: 'command',
      commandRunner: { command: cmd },
      mutate: targets,
      coverageAnalysis: 'off',
      reporters: ['json'],
      jsonReporter: { fileName: reportFile },
      tempDirName: tempDirRel,
      cleanTempDir: 'always',
      concurrency: Math.max(1, Math.min(4, os.cpus().length - 1)),
      disableTypeChecks: true,
      allowConsoleColors: false,
      timeoutMS: 15000,
    };
    fs.writeFileSync(configFile, JSON.stringify(config, null, 2), 'utf8');
    const cleanEnv = { ...process.env };
    delete cleanEnv.NODE_TEST_CONTEXT;
    const run = spawnSync(process.execPath, [bin, 'run', configFile], {
      cwd: root,
      env: cleanEnv,
      encoding: 'utf8',
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (!fs.existsSync(reportFile)) {
      const detail = (run.stderr || run.stdout || run.error?.message || 'Stryker exited without writing a report').trim().slice(-600);
      return { ok: false, status: 'error', targets, testCmd: cmd, exitCode: run.status, reason: detail };
    }
    const reportJson = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
    const summary = summarizeReport(reportJson, Number(minScore) || 60);
    return {
      ...summary,
      status: summary.ok ? 'pass' : 'fail',
      targets,
      testCmd: cmd,
      reason: summary.ok
        ? `Mutation score ${summary.score}% >= ${summary.minScore}% (${summary.counts.killed + summary.counts.timeout}/${summary.counts.totalScored} mutants caught).`
        : `Mutation score ${summary.score}% < ${summary.minScore}% (${summary.counts.survived + summary.counts.noCoverage} uncaught mutant(s) — tests failed to catch real injected bugs).`,
    };
  } finally {
    try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { /* ignore cleanup errors */ }
    try { fs.rmSync(path.join(root, tempDirRel), { recursive: true, force: true }); } catch { /* ignore cleanup errors */ }
  }
}
