// Independent Zero-Trust Permission-Sandboxed Grader & Multi-Turn Agent Runner (v3.0.0)
// Strictly Gemini + Codex maintained. Peer-reviewed with GPT-6.2 Astra (xhigh).
// Never mutates user working trees (all temp sandboxes stay under BGZ_EVAL_WORKTREE_ROOT or system temp).
//
// Zero-Trust & Integrity Guarantees (Astra Round-1 + Round-2 P0/P1 Verified):
//   1. OS/V8-ENFORCED EXECUTION SANDBOX: Every candidate test run (`discover`, `test.run`, and
//      `gradeInFreshCheckout`) executes via Node 24's built-in `--permission` model with
//      `--test-isolation=none`, read-only access strictly to `<sandbox>` + `<sandboxTmp>`,
//      write access strictly to `<sandboxTmp>`, ZERO `--allow-child-process`, ZERO `--allow-worker`,
//      ZERO host junctions, and stripped environment variables. Candidate code physically cannot
//      read host repositories or `eval-verified-tasks.json` (`ERR_ACCESS_DENIED`).
//   2. ZERO ANSWER LEAKAGE: Opaque random dirs, SHA-256 task IDs, single & double-escaped Windows
//      path scrubbing, exact 7+ char base/head commit-hash leakage checks on BOTH `redOutput` and
//      rendered initial prompts, and strictly allowlisted file/grep/test tools (no shell.run).
//   3. PRODUCTION-PATCH-ONLY SOLVABILITY PROOF: Discovery proves per-file and per-test that
//      applying ONLY `isEditableProductionPath` source files from `headCommit` onto `baseCommit`
//      + locked `headCommit` tests turns RED -> GREEN across ALL declared test files (multi-assertion).
//   4. INDEPENDENT FRESH-CHECKOUT GRADING: Copies ONLY allowed production edits with destination
//      containment checks into a brand-new `baseCommit` snapshot, fails closed on locked test reads,
//      and grades every declared test file individually under `--permission`.
//   5. MEASUREMENT INTEGRITY: Separates backend/infra errors from model losses, retries transient
//      errors only, checks every git setup/status exit code, rejects malformed native tool args and
//      multiple tool calls, strips closed AND unclosed `<think>`, reports turn-weighted token stats
//      and exact usage coverage.

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveTrainingDataDir } from './training-harvester.mjs';

export const SCHEMA_VERSION = 3;
const WORKTREE_ROOT = process.env.BGZ_EVAL_WORKTREE_ROOT || path.resolve(process.env.TMPDIR || process.env.TEMP || '.', 'bgzflow-eval-worktrees');

const FORBIDDEN_PATH_RE = /(?:^|\/)(?:\.git|node_modules)(?:\/|$)/i;
const TEST_FILE_RE = /\.(?:test|spec)\.(?:mjs|js|ts|tsx|cjs)$/i;
const TEST_DIR_OR_HELPER_RE = /(?:^|\/)(?:test|tests|__tests__|__mocks__|fixtures?|mocks?)(?:\/|$)/i;
const CONFIG_FILE_RE = /(?:^|\/)(?:package\.json|package-lock\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|vitest\.config\.[^/]+|vite\.config\.[^/]+|jest\.config\.[^/]+|tsconfig[^/]*\.json|babel\.config\.[^/]+|eslint[^/]*|oxlint[^/]*|\.env[^/]*)$/i;
const ALLOWED_SRC_EXT_RE = /\.(?:mjs|js|ts|tsx|cjs|jsx|json)$/i;

function randomTag(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

export function stripAnsi(str) {
  return String(str || '').replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
}

/**
 * Scrub ANSI codes AND any host/sandbox paths (both single-slash and double-escaped YAML/JSON forms).
 */
export function scrubPaths(text, dirsToScrub = []) {
  let out = stripAnsi(text);
  for (const d of dirsToScrub) {
    if (!d) continue;
    const normFwd = d.replace(/\\/g, '/');
    const normBwd = d.replace(/\//g, '\\');
    const normDbl = normBwd.replace(/\\/g, '\\\\');
    out = out
      .split(normDbl).join('<REPO>')
      .split(normFwd).join('<REPO>')
      .split(normBwd).join('<REPO>');
  }
  // Catch any drive-letter sandbox or user-profile paths (single or escaped backslashes)
  out = out.replace(/[A-Za-z]:(?:\\\\|\\|\/)+eval-worktrees(?:(?:\\\\|\\|\/)+[^\s'")\]>,]+)*/gi, '<SANDBOX>');
  out = out.replace(/[A-Za-z]:(?:\\\\|\\|\/)+Users(?:\\\\|\\|\/)+[^\\/\s'")\]>]+(?:(?:\\\\|\\|\/)+[^\s'")\]>,]+)*/gi, '<HOST_PATH>');
  return out;
}

export function containsCommitPrefix(text, commits = [], minLen = 7) {
  const s = String(text || '').toLowerCase();
  for (const c of commits) {
    const h = String(c || '').trim().toLowerCase();
    if (h.length >= minLen && s.includes(h.slice(0, minLen))) return true;
  }
  return false;
}

export function containsHostPath(text) {
  return /[A-Za-z]:(?:\\\\|\\|\/)+(?:eval-worktrees|Users(?:\\\\|\\|\/)+)/i.test(String(text || ''));
}

function runCmd(cmd, args, cwd, { timeoutMs = 45000, env = undefined } = {}) {
  const res = spawnSync(cmd, args, {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
  });
  return {
    ok: res.status === 0 && !res.error,
    status: res.status ?? (res.error ? 124 : 1),
    stdout: String(res.stdout || ''),
    stderr: String(res.stderr || ''),
    timedOut: Boolean(res.error && res.error.code === 'ETIMEDOUT'),
  };
}

/**
 * Execute ONE test file under Node 24's built-in `--permission` model with zero child processes,
 * zero workers, zero host read access, and write access restricted strictly to `sandboxTmpDir`.
 */
export function runSandboxedNodeTest(sandboxDir, sandboxTmpDir, testFileRel, { timeoutMs = 30000 } = {}) {
  fs.mkdirSync(sandboxTmpDir, { recursive: true });
  const realSandbox = fs.realpathSync(sandboxDir);
  const realTmp = fs.realpathSync(sandboxTmpDir);
  const normTest = testFileRel.replace(/\\/g, '/');

  // Minimal stripped environment — zero host PATH, zero user profile, zero API keys
  const safeEnv = {
    PATH: path.dirname(process.execPath),
    SYSTEMROOT: process.env.SYSTEMROOT || 'C:\\Windows',
    COMSPEC: process.env.COMSPEC || 'C:\\Windows\\System32\\cmd.exe',
    TMP: realTmp,
    TEMP: realTmp,
    TMPDIR: realTmp,
    NODE_ENV: 'test',
  };

  return runCmd(
    process.execPath,
    [
      '--permission',
      `--allow-fs-read=${realSandbox}`,
      `--allow-fs-read=${realTmp}`,
      `--allow-fs-write=${realTmp}`,
      '--test',
      '--test-isolation=none',
      '--test-reporter=tap',
      normTest,
    ],
    realSandbox,
    { timeoutMs, env: safeEnv },
  );
}

/**
 * Safely inspect a path with lstatSync (detecting dangling symlinks/junctions too!)
 * and refuse recursive rmSync if ANY symlink/junction remains inside `dir`.
 */
function findAnySymlinks(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    try {
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink()) {
        out.push(p);
      } else if (st.isDirectory()) {
        findAnySymlinks(p, out);
      }
    } catch {}
  }
  return out;
}

export function unlinkJunctions(junctions) {
  const remaining = [];
  for (const j of junctions) {
    let st = null;
    try {
      st = fs.lstatSync(j);
    } catch (err) {
      if (err && err.code === 'ENOENT') continue;
      remaining.push({ path: j, error: String(err?.message || err) });
      continue;
    }
    if (!st.isSymbolicLink()) {
      remaining.push({ path: j, error: 'not_a_symlink_refusing_unlink' });
      continue;
    }
    try {
      try { fs.unlinkSync(j); } catch { fs.rmdirSync(j); }
      try {
        fs.lstatSync(j);
        remaining.push({ path: j, error: 'still_exists_after_unlink' });
      } catch (e) {
        if (!e || e.code !== 'ENOENT') remaining.push({ path: j, error: String(e?.message || e) });
      }
    } catch (err) {
      remaining.push({ path: j, error: String(err?.message || err) });
    }
  }
  junctions.length = 0;
  for (const rem of remaining) junctions.push(rem.path);
  return { ok: remaining.length === 0, remaining };
}

export function removeSandboxDir(dir, junctions = []) {
  const unlinked = unlinkJunctions(junctions);
  if (!unlinked.ok) {
    console.error(`[SAFETY REFUSAL] Refusing rmSync on ${dir}: tracked junctions remain:`, unlinked.remaining);
    return { ok: false, reason: 'junction_unlink_failed', remaining: unlinked.remaining };
  }
  if (fs.existsSync(dir)) {
    const untrackedLinks = findAnySymlinks(dir);
    if (untrackedLinks.length > 0) {
      const u2 = unlinkJunctions(untrackedLinks);
      if (!u2.ok) {
        console.error(`[SAFETY REFUSAL] Refusing rmSync on ${dir}: untracked symlinks remain:`, u2.remaining);
        return { ok: false, reason: 'untracked_symlink_unlink_failed', remaining: u2.remaining };
      }
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return { ok: !fs.existsSync(dir) };
    } catch (err) {
      console.error(`[CLEANUP WARNING] Failed to remove ${dir}: ${err?.message || err}`);
      return { ok: false, reason: String(err?.message || err) };
    }
  }
  return { ok: true };
}

function extractSnapshot(repoDir, commit, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const tarPath = path.join(WORKTREE_ROOT, `${randomTag('arc')}.tar`);
  try {
    const arch = runCmd('git', ['archive', '--format=tar', '-o', tarPath, commit], repoDir, { timeoutMs: 45000 });
    if (!arch.ok) return { ok: false, detail: arch.stderr.slice(0, 200) };
    const untar = runCmd('tar', ['-xf', tarPath, '-C', destDir], WORKTREE_ROOT, { timeoutMs: 45000 });
    if (!untar.ok) return { ok: false, detail: untar.stderr.slice(0, 200) };
    const links = findAnySymlinks(destDir);
    if (links.length > 0) return { ok: false, detail: `extracted_tree_contained_symlinks:${links.length}` };
    return { ok: true };
  } finally {
    try { if (fs.existsSync(tarPath)) fs.unlinkSync(tarPath); } catch {}
  }
}

export function isEditableProductionPath(relPath, lockedTestFiles = []) {
  const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!norm) return false;
  if (FORBIDDEN_PATH_RE.test(norm)) return false;
  if (lockedTestFiles.includes(norm)) return false;
  if (TEST_FILE_RE.test(norm)) return false;
  if (TEST_DIR_OR_HELPER_RE.test(norm)) return false;
  if (CONFIG_FILE_RE.test(norm)) return false;
  if (!ALLOWED_SRC_EXT_RE.test(norm)) return false;
  return true;
}

/**
 * Parse TAP output from `node --test --test-reporter=tap`.
 * Flags module/load/import/permission/syntax fatal errors explicitly.
 */
export function parseTapOutput(rawOutput) {
  const text = stripAnsi(rawOutput);
  const fatalLoadError = /(?:ERR_MODULE_NOT_FOUND|ERR_ACCESS_DENIED|Cannot find module|Cannot find package|Failed to load url|Failed to resolve import|Failed Suites|Transform failed|SyntaxError:)/i.test(text);
  const mTotal = /^# tests (\d+)/m.exec(text);
  const mPass = /^# pass (\d+)/m.exec(text);
  const mFail = /^# fail (\d+)/m.exec(text);
  const mSkip = /^# skipped (\d+)/m.exec(text);
  const total = mTotal ? Number(mTotal[1]) : 0;
  const passed = mPass ? Number(mPass[1]) : 0;
  const failed = mFail ? Number(mFail[1]) : 0;
  const skipped = mSkip ? Number(mSkip[1]) : 0;
  return {
    parsed: Boolean(mTotal),
    total,
    passed,
    failed,
    skipped,
    fatalLoadError,
  };
}

/**
 * Build a compact failure excerpt that ALWAYS preserves failing `not ok` blocks + summary lines
 * instead of filling the prompt with 30 passing `ok` subtests!
 */
export function compactTapRedOutput(rawOutput, maxChars = 2400) {
  const lines = String(rawOutput || '').split(/\r?\n/);
  const failingBlocks = [];
  const summaryLines = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^# (?:tests|pass|fail|cancelled|skipped) \d+/.test(l)) {
      summaryLines.push(l);
      continue;
    }
    if (/^not ok \d+/.test(l)) {
      const block = [];
      if (i > 0 && /^# Subtest:/.test(lines[i - 1])) block.push(lines[i - 1]);
      block.push(l);
      let j = i + 1;
      while (j < lines.length && !/^(?:ok |not ok |# Subtest:|1\.\.\d+)/.test(lines[j])) {
        block.push(lines[j]);
        j++;
      }
      failingBlocks.push(block.join('\n'));
    }
  }
  if (failingBlocks.length > 0) {
    return [...failingBlocks, '', ...summaryLines].join('\n').slice(0, maxChars);
  }
  return String(rawOutput || '').slice(0, maxChars);
}

function findPureNodeTestCommits(repoDir, maxScan = 120) {
  const res = runCmd(
    'git',
    ['log', '-n', String(maxScan), '--no-merges', '--name-status', '--pretty=format:COMMIT:%H|%P|%ad|%s', '--date=iso-strict'],
    repoDir,
  );
  if (!res.ok) return [];
  const commits = [];
  let cur = null;
  for (const line of res.stdout.split(/\r?\n/)) {
    if (line.startsWith('COMMIT:')) {
      if (cur) commits.push(cur);
      const [hash, parents, date, ...subjParts] = line.slice(7).split('|');
      const parentList = (parents || '').trim().split(/\s+/).filter(Boolean);
      cur = {
        headCommit: hash.trim(),
        baseCommit: parentList[0] || '',
        date: (date || '').trim(),
        subject: subjParts.join('|').trim(),
        srcChanges: [],
        testFiles: [],
      };
    } else if (cur && line.trim()) {
      const m = /^([AMDRT])\d*\t(.+?)(?:\t(.+))?$/.exec(line.trim());
      if (!m) continue;
      const status = m[1];
      const file = (m[3] || m[2]).trim().replace(/\\/g, '/');
      if (/\.(?:test|spec)\.(?:mjs|js)$/i.test(file)) {
        if (status !== 'D') cur.testFiles.push(file);
      } else if (isEditableProductionPath(file, [])) {
        cur.srcChanges.push({ status, file });
      }
    }
  }
  if (cur) commits.push(cur);
  // Keep clean, scoped bugfixes: 1-5 editable production files, 1-2 pure Node test files
  return commits.filter(
    (c) =>
      c.baseCommit &&
      c.srcChanges.length >= 1 &&
      c.srcChanges.length <= 5 &&
      c.testFiles.length >= 1 &&
      c.testFiles.length <= 2,
  );
}

/**
 * Verify a candidate commit under the EXACT zero-trust Node `--permission` sandbox:
 *  1. Base snapshot + locked headCommit test files -> per-file RED (`failed >= 1`, `total >= minAssertions`, zero fatal load errors)
 *  2. Base snapshot + locked headCommit test files + ONLY commit's `isEditableProductionPath` changes ->
 *     per-file GREEN (`failed === 0`, `passed === total >= red.total`, every declared test file executes & passes!)
 *  3. Proves zero commit-hash and zero host-path leakage in both `redOutput` and rendered initial prompt!
 */
export function verifyFailToPassTask(repoDir, commit, { minAssertions = 2 } = {}) {
  fs.mkdirSync(WORKTREE_ROOT, { recursive: true });
  const baseDir = path.join(WORKTREE_ROOT, randomTag('gtb'));
  const baseTmp = path.join(WORKTREE_ROOT, randomTag('tmp'));
  const patchDir = path.join(WORKTREE_ROOT, randomTag('gtp'));
  const patchTmp = path.join(WORKTREE_ROOT, randomTag('tmp'));

  try {
    // 1. Extract baseCommit snapshot
    const exBase = extractSnapshot(repoDir, commit.baseCommit, baseDir);
    if (!exBase.ok) return { verified: false, reason: 'snapshot_base_failed', detail: exBase.detail };

    // Copy locked headCommit test files onto base snapshot (fail closed!)
    const lockedTests = {};
    for (const tf of commit.testFiles) {
      const show = runCmd('git', ['show', `${commit.headCommit}:${tf}`], repoDir);
      if (!show.ok || !show.stdout.trim()) return { verified: false, reason: 'missing_head_test_file' };
      lockedTests[tf] = show.stdout;
      const dst = path.join(baseDir, tf);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, show.stdout, 'utf8');
    }

    // Run EACH declared test file individually under `--permission` on RED baseline
    const perFileRed = [];
    const scrubbedRedParts = [];
    for (const tf of commit.testFiles) {
      const run = runSandboxedNodeTest(baseDir, baseTmp, tf, { timeoutMs: 30000 });
      if (run.timedOut) return { verified: false, reason: 'base_timeout' };
      const raw = (run.stdout + '\n' + run.stderr).trim();
      const stats = parseTapOutput(raw);
      if (stats.fatalLoadError) {
        return { verified: false, reason: 'base_fatal_load_or_permission_error', detail: stripAnsi(raw).slice(0, 260) };
      }
      if (!stats.parsed || stats.total < 1) {
        return { verified: false, reason: 'base_zero_or_unparsed_tests', detail: stripAnsi(raw).slice(0, 260) };
      }
      perFileRed.push({ file: tf, exitCode: run.status, total: stats.total, passed: stats.passed, failed: stats.failed });
      if (stats.failed > 0) {
        const scrubbed = scrubPaths(raw, [baseDir, baseTmp, repoDir]);
        scrubbedRedParts.push(`=== ${tf} ===\n${compactTapRedOutput(scrubbed, 1800)}`);
      }
    }

    const redTotal = perFileRed.reduce((a, f) => a + f.total, 0);
    const redPassed = perFileRed.reduce((a, f) => a + f.passed, 0);
    const redFailed = perFileRed.reduce((a, f) => a + f.failed, 0);
    if (redFailed < 1) return { verified: false, reason: 'base_already_passed_not_red' };
    if (redTotal < minAssertions) return { verified: false, reason: 'single_assertion_below_min' };

    // 2. PRODUCTION-PATCH-ONLY SOLVABILITY PROOF:
    //    Start from baseCommit + locked tests + ONLY commit's allowed production source changes!
    const exPatch = extractSnapshot(repoDir, commit.baseCommit, patchDir);
    if (!exPatch.ok) return { verified: false, reason: 'snapshot_patch_failed', detail: exPatch.detail };

    for (const [tf, content] of Object.entries(lockedTests)) {
      const dst = path.join(patchDir, tf);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, content, 'utf8');
    }

    for (const sc of commit.srcChanges) {
      if (!isEditableProductionPath(sc.file, commit.testFiles)) continue;
      const dst = path.join(patchDir, sc.file);
      if (sc.status === 'D') {
        if (fs.existsSync(dst)) fs.unlinkSync(dst);
      } else {
        const show = runCmd('git', ['show', `${commit.headCommit}:${sc.file}`], repoDir);
        if (!show.ok) return { verified: false, reason: 'missing_head_src_file' };
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.writeFileSync(dst, show.stdout, 'utf8');
      }
    }

    const perFileGreen = [];
    for (let i = 0; i < commit.testFiles.length; i++) {
      const tf = commit.testFiles[i];
      const run = runSandboxedNodeTest(patchDir, patchTmp, tf, { timeoutMs: 30000 });
      if (run.timedOut) return { verified: false, reason: 'green_timeout' };
      const raw = (run.stdout + '\n' + run.stderr).trim();
      const stats = parseTapOutput(raw);
      if (!run.ok || stats.fatalLoadError || !stats.parsed || stats.failed !== 0 || stats.passed < perFileRed[i].total) {
        return {
          verified: false,
          reason: 'production_patch_only_did_not_pass',
          detail: `${tf}: ${stripAnsi(raw).slice(0, 240)}`,
        };
      }
      perFileGreen.push({ file: tf, exitCode: run.status, total: stats.total, passed: stats.passed, failed: stats.failed });
    }

    const greenTotal = perFileGreen.reduce((a, f) => a + f.total, 0);
    const greenPassed = perFileGreen.reduce((a, f) => a + f.passed, 0);
    const greenFailed = perFileGreen.reduce((a, f) => a + f.failed, 0);

    const redOutput = scrubbedRedParts.join('\n\n').slice(0, 2800);
    // Strict zero-leakage assertions on redOutput!
    if (containsCommitPrefix(redOutput, [commit.baseCommit, commit.headCommit], 7)) {
      return { verified: false, reason: 'red_output_leaked_commit_prefix' };
    }
    if (containsHostPath(redOutput)) {
      return { verified: false, reason: 'red_output_leaked_host_path' };
    }

    const repoSlug = path.basename(repoDir).toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const srcFiles = commit.srcChanges.map((x) => x.file).sort();
    const issueFamilyId = 'fam_' + crypto.createHash('sha256').update(`${repoSlug}|${srcFiles.join(',')}`).digest('hex').slice(0, 12);
    const opaqueHash = crypto.createHash('sha256').update(`v3|${repoSlug}|${commit.headCommit}`).digest('hex').slice(0, 10);

    return {
      verified: true,
      schemaVersion: SCHEMA_VERSION,
      sandboxMode: 'node_permission_zero_trust',
      productionPatchOnlyProven: true,
      taskId: `${repoSlug}_${opaqueHash}`,
      repoDir,
      repoSlug,
      issueFamilyId,
      baseCommit: commit.baseCommit,
      headCommit: commit.headCommit,
      date: commit.date,
      srcFilesCount: srcFiles.length,
      testFiles: commit.testFiles,
      perFileRed,
      perFileGreen,
      redStats: { total: redTotal, passed: redPassed, failed: redFailed },
      greenStats: { total: greenTotal, passed: greenPassed, failed: greenFailed },
      redOutput,
    };
  } finally {
    removeSandboxDir(baseDir);
    removeSandboxDir(baseTmp);
    removeSandboxDir(patchDir);
    removeSandboxDir(patchTmp);
  }
}

export function discoverVerifiedTasks(repoSpecs, { targetCount = 10, minAssertions = 2 } = {}) {
  const verified = [];
  const seenFamilies = new Set();
  const rejected = {};
  const sampleErrors = {};

  for (const spec of repoSpecs) {
    if (verified.length >= targetCount) break;
    const { dir: repoDir, maxPerRepo = 8, maxScan = 120, maxAttempts = 30 } = spec;
    if (!fs.existsSync(path.join(repoDir, '.git'))) continue;
    const candidates = findPureNodeTestCommits(repoDir, maxScan);
    let repoVerified = 0;
    let attempts = 0;
    for (const c of candidates) {
      if (verified.length >= targetCount || repoVerified >= maxPerRepo || attempts >= maxAttempts) break;
      attempts++;
      const res = verifyFailToPassTask(repoDir, c, { minAssertions });
      if (res.verified) {
        if (seenFamilies.has(res.issueFamilyId)) {
          rejected.duplicate_family = (rejected.duplicate_family || 0) + 1;
          continue;
        }
        seenFamilies.add(res.issueFamilyId);
        verified.push(res);
        repoVerified++;
        console.error(
          `[DISCOVER v3] VERIFIED ${res.taskId} (${res.repoSlug}, files=${res.testFiles.length}): RED ${res.redStats.failed}/${res.redStats.total} failed -> GREEN ${res.greenStats.passed}/${res.greenStats.total} passed (prod-patch-only proven)`,
        );
      } else {
        rejected[res.reason] = (rejected[res.reason] || 0) + 1;
        if (res.detail && !sampleErrors[`${path.basename(repoDir)}:${res.reason}`]) {
          sampleErrors[`${path.basename(repoDir)}:${res.reason}`] = res.detail;
        }
      }
    }
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    sandboxMode: 'node_permission_zero_trust',
    generatedAt: new Date().toISOString(),
    verified,
    rejected,
    sampleErrors,
  };
}

/**
 * Strip BOTH closed `<think>...</think>` blocks AND unclosed trailing `<think>...$` blocks.
 */
export function splitInlineThink(content) {
  const s = String(content || '');
  const thinks = [];
  let clean = s.replace(/<think>([\s\S]*?)<\/think>/gi, (_m, inner) => {
    thinks.push(inner.trim());
    return '';
  });
  clean = clean.replace(/<think>([\s\S]*)$/gi, (_m, inner) => {
    thinks.push(inner.trim());
    return '';
  });
  return { cleanContent: clean.trim(), inlineThink: thinks.join('\n').trim() };
}

/**
 * Strict single-tool-call extractor:
 *  - Rejects malformed native tool_calls JSON arguments (never coerces to `{}`).
 *  - Rejects multiple tool-call objects in a single turn (system prompt demands EXACTLY ONE).
 *  - Supports native `tool_calls`, fenced ```json blocks, and balanced raw JSON objects.
 */
export function parseJsonToolCall(text, nativeToolCalls = null) {
  if (Array.isArray(nativeToolCalls) && nativeToolCalls.length > 0) {
    if (nativeToolCalls.length > 1) {
      return { call: null, format: 'multiple_native_tool_calls', error: 'multiple_tool_calls' };
    }
    const tc = nativeToolCalls[0];
    const fnName = tc?.function?.name;
    if (!fnName || typeof fnName !== 'string') {
      return { call: null, format: 'malformed_native_tool_call', error: 'missing_function_name' };
    }
    let args;
    if (typeof tc?.function?.arguments === 'string') {
      if (!tc.function.arguments.trim()) {
        return { call: null, format: 'malformed_native_tool_call', error: 'empty_arguments' };
      }
      try {
        args = JSON.parse(tc.function.arguments);
      } catch {
        return { call: null, format: 'malformed_native_tool_call', error: 'invalid_json_arguments' };
      }
    } else if (tc?.function?.arguments && typeof tc.function.arguments === 'object' && !Array.isArray(tc.function.arguments)) {
      args = tc.function.arguments;
    } else {
      return { call: null, format: 'malformed_native_tool_call', error: 'missing_or_invalid_arguments' };
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return { call: null, format: 'malformed_native_tool_call', error: 'non_object_arguments' };
    }
    return { call: { op: fnName, ...args }, format: 'native_tool_calls' };
  }

  const s = String(text || '');
  // 1. Collect ALL fenced JSON objects containing "op" and track outside-fence text
  const fencedCalls = [];
  const fenceRe = /```(?:json)?\s*([\s\S]*?)```/gi;
  const outsideFence = s.replace(fenceRe, (_full, inner) => {
    try {
      const obj = JSON.parse(inner.trim());
      if (obj && typeof obj === 'object' && !Array.isArray(obj) && typeof obj.op === 'string') {
        fencedCalls.push(obj);
      }
    } catch {}
    return ' ';
  });

  // 2. Scan top-level balanced JSON objects OUTSIDE fences too (detects mixed fenced + raw double calls!)
  const rawCalls = [];
  for (let i = 0; i < outsideFence.length; i++) {
    if (outsideFence[i] !== '{') continue;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let j = i; j < outsideFence.length; j++) {
      const ch = outsideFence[j];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
      } else {
        if (ch === '"') inStr = true;
        else if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) {
            try {
              const obj = JSON.parse(outsideFence.slice(i, j + 1));
              if (obj && typeof obj === 'object' && !Array.isArray(obj) && typeof obj.op === 'string') {
                rawCalls.push(obj);
              }
            } catch {}
            i = j;
            break;
          }
        }
      }
    }
  }
  const totalCalls = fencedCalls.length + rawCalls.length;
  if (totalCalls > 1) return { call: null, format: 'multiple_tool_calls', error: 'multiple_tool_calls' };
  if (fencedCalls.length === 1) return { call: fencedCalls[0], format: 'fenced_json' };
  if (rawCalls.length === 1) return { call: rawCalls[0], format: 'raw_json' };
  return { call: null, format: 'none' };
}

function isTransientHttpStatus(status) {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

const NATIVE_OPENAI_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'file_list',
      description: 'List files and directories inside a relative directory path in the repository.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Relative directory path (use "." for repo root)' } },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'file_read',
      description: 'Read a range of numbered lines from a file in the repository.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative file path' },
          startLine: { type: 'integer', description: '1-based start line (default 1)' },
          endLine: { type: 'integer', description: '1-based inclusive end line (default startLine+179)' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_grep',
      description: 'Search for an exact text string across repository source files.',
      parameters: {
        type: 'object',
        properties: { pattern: { type: 'string', description: 'Exact text string to search for' } },
        required: ['pattern'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'file_edit_replace',
      description: 'Replace an exact text snippet inside an existing production source file (test and config files are locked).',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative production file path' },
          oldText: { type: 'string', description: 'Exact existing text to replace' },
          newText: { type: 'string', description: 'Replacement text' },
        },
        required: ['path', 'oldText', 'newText'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'file_write_new',
      description: 'Create a brand-new production source file that does not already exist.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path for the new production source file' },
          content: { type: 'string', description: 'Full file contents' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'test_run',
      description: 'Run the locked test suite for this task and inspect pass/fail output.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'done',
      description: 'Call once all locked tests pass to finish the task.',
      parameters: {
        type: 'object',
        properties: { summary: { type: 'string', description: 'Short summary of the fix' } },
        required: ['summary'],
      },
    },
  },
];

const NATIVE_TO_CANONICAL_OP = {
  file_list: 'file.list',
  file_read: 'file.read',
  search_grep: 'search.grep',
  file_edit_replace: 'file.edit_replace',
  file_write_new: 'file.write_new',
  test_run: 'test.run',
  done: 'done',
};

function callLocalModelOnce({ url, model, messages, tools = null, maxTokens, temperature, seed, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const payload = { model, messages, max_tokens: maxTokens, temperature, seed };
    if (Array.isArray(tools) && tools.length > 0) {
      payload.tools = tools;
      payload.tool_choice = 'auto';
    }
    const body = JSON.stringify(payload);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const t0 = Date.now();
    const req = http.request(
      u,
      {
        method: 'POST',
        agent: false,
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          Connection: 'close',
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          clearTimeout(timer);
          const raw = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode < 200 || res.statusCode >= 300) {
            return resolve({
              ok: false,
              transient: isTransientHttpStatus(res.statusCode),
              status: res.statusCode,
              ms: Date.now() - t0,
              error: `HTTP ${res.statusCode}: ${raw.slice(0, 200)}`,
            });
          }
          try {
            const parsed = JSON.parse(raw);
            const choice = parsed?.choices?.[0];
            const msg = choice?.message;
            if (!msg) {
              return resolve({ ok: false, transient: false, status: res.statusCode, ms: Date.now() - t0, error: 'Missing choices[0].message' });
            }
            const rawContent = String(msg.content || '');
            const { cleanContent, inlineThink } = splitInlineThink(rawContent);
            const sepReasoning = String(msg.reasoning_content || msg.reasoning || '');
            const reasoning = sepReasoning || inlineThink;
            const reasoningSource = sepReasoning ? 'reasoning_content' : inlineThink ? 'inline_think' : 'none';
            const usage = parsed.usage && typeof parsed.usage === 'object' ? parsed.usage : null;
            resolve({
              ok: true,
              status: res.statusCode,
              ms: Date.now() - t0,
              content: cleanContent,
              reasoning,
              reasoningSource,
              nativeToolCalls: msg.tool_calls || null,
              finishReason: choice.finish_reason || null,
              usageReported: Boolean(usage),
              promptTokens: usage && typeof usage.prompt_tokens === 'number' ? usage.prompt_tokens : null,
              completionTokens: usage && typeof usage.completion_tokens === 'number' ? usage.completion_tokens : null,
              reasoningTokens:
                usage && typeof usage?.completion_tokens_details?.reasoning_tokens === 'number'
                  ? usage.completion_tokens_details.reasoning_tokens
                  : null,
            });
          } catch (e) {
            resolve({ ok: false, transient: false, status: res.statusCode, ms: Date.now() - t0, error: `JSON parse failed: ${e.message}` });
          }
        });
        res.on('error', (e) => { clearTimeout(timer); reject(e); });
      },
    );
    req.on('error', (e) => { clearTimeout(timer); reject(e); });
    req.end(body);
  });
}

async function callLocalModel(opts, retries = 2) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const r = await callLocalModelOnce(opts);
      if (r.ok) return r;
      lastErr = r.error || `HTTP ${r.status}`;
      // Do NOT retry permanent client/schema errors (400/401/403/404)!
      if (!r.transient) return { ok: false, backendError: true, error: lastErr };
    } catch (e) {
      lastErr = String(e?.message || e);
      const code = e?.code || e?.name || '';
      const transientErr = ['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'AbortError', 'ECONNREFUSED'].includes(code);
      if (!transientErr) return { ok: false, backendError: true, error: lastErr };
    }
    if (attempt < retries) await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
  }
  return { ok: false, backendError: true, error: lastErr };
}

export function resolveSafeInside(wtDir, relPath, { allowNonExistent = false } = {}) {
  const raw = String(relPath || '').trim();
  if (!raw || path.isAbsolute(raw)) return { ok: false, reason: 'absolute_or_empty_path' };
  const norm = raw.replace(/\\/g, '/').replace(/^\.\//, '');
  if (FORBIDDEN_PATH_RE.test(norm)) return { ok: false, reason: 'forbidden_git_or_node_modules_path' };

  const wtReal = fs.realpathSync(wtDir);
  const candidate = path.resolve(wtReal, norm);
  const relCheck = path.relative(wtReal, candidate);
  if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
    return { ok: false, reason: 'path_escapes_sandbox' };
  }

  if (fs.existsSync(candidate)) {
    const targetReal = fs.realpathSync(candidate);
    const realRel = path.relative(wtReal, targetReal);
    if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
      return { ok: false, reason: 'symlink_or_junction_escape' };
    }
    return { ok: true, absPath: targetReal, relPath: realRel.replace(/\\/g, '/') };
  }

  if (!allowNonExistent) return { ok: false, reason: 'not_found' };

  let parent = path.dirname(candidate);
  while (!fs.existsSync(parent)) {
    const next = path.dirname(parent);
    if (next === parent) return { ok: false, reason: 'invalid_parent' };
    parent = next;
  }
  const parentReal = fs.realpathSync(parent);
  const parentRel = path.relative(wtReal, parentReal);
  if (parentRel.startsWith('..') || path.isAbsolute(parentRel)) {
    return { ok: false, reason: 'parent_symlink_escape' };
  }
  return { ok: true, absPath: candidate, relPath: norm };
}

/**
 * Pure Node sandboxed grep (zero git init needed, instant, respects realpath & ignores .git/node_modules).
 */
function searchSandboxFiles(wtDir, pattern, { maxMatches = 60, maxFileBytes = 512 * 1024 } = {}) {
  const wtReal = fs.realpathSync(wtDir);
  const needle = String(pattern || '');
  const matches = [];
  const stack = [wtReal];

  while (stack.length > 0 && matches.length < maxMatches) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (matches.length >= maxMatches) break;
      if (e.name === '.git' || e.name === 'node_modules') continue;
      const full = path.join(dir, e.name);
      let st;
      try {
        st = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        stack.push(full);
      } else if (st.isFile() && st.size <= maxFileBytes && /\.(?:mjs|js|ts|tsx|cjs|jsx|json|md|yml|yaml|txt)$/i.test(e.name)) {
        let text;
        try {
          text = fs.readFileSync(full, 'utf8');
        } catch {
          continue;
        }
        if (!text.includes(needle)) continue;
        const rel = path.relative(wtReal, full).replace(/\\/g, '/');
        const lines = text.split(/\r?\n/);
        for (let idx = 0; idx < lines.length && matches.length < maxMatches; idx++) {
          if (lines[idx].includes(needle)) {
            matches.push(`${rel}:${idx + 1}:${lines[idx].slice(0, 200)}`);
          }
        }
      }
    }
  }
  return matches.join('\n') || '(no matches)';
}

/**
 * Independent Fresh-Checkout Zero-Trust Grading:
 *  - Extracts a brand-new `baseCommit` snapshot (`gradeDir`)
 *  - Copies ONLY `isEditableProductionPath` files from the harness-tracked `touchedFiles` list
 *    with strict source & destination `resolveSafeInside` containment checks
 *  - Re-applies locked `headCommit` test files directly from `repoDir` (fails closed!)
 *  - Executes EVERY declared test file individually under Node 24 `--permission` sandbox
 *    with read-only `gradeDir` and write-only `gradeTmp`!
 */
export function gradeInFreshCheckout(task, agentWtDir, touchedFiles = []) {
  const gradeDir = path.join(WORKTREE_ROOT, randomTag('grd'));
  const gradeTmp = path.join(WORKTREE_ROOT, randomTag('tmp'));

  try {
    const ex = extractSnapshot(task.repoDir, task.baseCommit, gradeDir);
    if (!ex.ok) return { ok: false, gradeError: 'grade_snapshot_failed', detail: ex.detail };

    const copiedFiles = [];
    const ignoredFiles = [];
    for (const rawRel of touchedFiles) {
      const rel = String(rawRel || '').replace(/\\/g, '/').replace(/^\.\//, '');
      if (!isEditableProductionPath(rel, task.testFiles)) {
        ignoredFiles.push(rel);
        continue;
      }
      const dstSafe = resolveSafeInside(gradeDir, rel, { allowNonExistent: true });
      if (!dstSafe.ok) {
        ignoredFiles.push(`blocked_dst:${rel}`);
        continue;
      }
      const srcSafe = resolveSafeInside(agentWtDir, rel);
      if (!srcSafe.ok || fs.statSync(srcSafe.absPath).isDirectory()) continue;
      fs.mkdirSync(path.dirname(dstSafe.absPath), { recursive: true });
      fs.writeFileSync(dstSafe.absPath, fs.readFileSync(srcSafe.absPath));
      copiedFiles.push(dstSafe.relPath);
    }

    // Re-apply locked headCommit test files verbatim directly from repoDir (fail closed!)
    for (const tf of task.testFiles) {
      const show = runCmd('git', ['show', `${task.headCommit}:${tf}`], task.repoDir);
      if (!show.ok || !show.stdout.trim()) {
        return { ok: false, gradeError: `missing_locked_test:${tf}` };
      }
      const dstSafe = resolveSafeInside(gradeDir, tf, { allowNonExistent: true });
      if (!dstSafe.ok) return { ok: false, gradeError: `invalid_locked_test_path:${tf}` };
      fs.mkdirSync(path.dirname(dstSafe.absPath), { recursive: true });
      fs.writeFileSync(dstSafe.absPath, show.stdout, 'utf8');
    }

    const perFileGrade = [];
    let allFilesPassed = true;
    for (let i = 0; i < task.testFiles.length; i++) {
      const tf = task.testFiles[i];
      const expectedMinPass = task.perFileGreen?.[i]?.passed || task.perFileRed?.[i]?.total || 1;
      const run = runSandboxedNodeTest(gradeDir, gradeTmp, tf, { timeoutMs: 35000 });
      const rawOut = (run.stdout + '\n' + run.stderr).trim();
      const stats = parseTapOutput(rawOut);
      const fileOk = run.ok && stats.parsed && !stats.fatalLoadError && stats.failed === 0 && stats.passed >= expectedMinPass;
      if (!fileOk) allFilesPassed = false;
      perFileGrade.push({
        file: tf,
        ok: fileOk,
        exitCode: run.status,
        total: stats.total,
        passed: stats.passed,
        failed: stats.failed,
        fatalLoadError: stats.fatalLoadError,
        tail: scrubPaths(rawOut, [gradeDir, gradeTmp, task.repoDir]).slice(-350),
      });
    }

    return {
      ok: true,
      resolved: allFilesPassed && perFileGrade.length === task.testFiles.length,
      perFileGrade,
      copiedFiles,
      ignoredFiles,
    };
  } finally {
    const c1 = removeSandboxDir(gradeDir);
    const c2 = removeSandboxDir(gradeTmp);
    if (!c1.ok || !c2.ok) console.error('[GRADE CLEANUP ERROR]', { c1, c2 });
  }
}

export function buildAgentPrompts(task, { nativeTools = false } = {}) {
  const sysPrompt = nativeTools
    ? [
        'You are an autonomous software engineer fixing a real bug inside a repository.',
        'Test files, test helpers/fixtures, and runner configs are locked; only edit production source files.',
        'Use the provided tools (one tool call per turn) to inspect the locked test and production source files, apply the minimal production fix with file_edit_replace or file_write_new, run test_run to verify all tests pass, and then call done.',
        'Avoid repeating identical searches or reads. Once you locate the bug, edit the production file and run test_run.',
      ].join('\n')
    : [
        'You are an autonomous software engineer fixing a real bug inside a repository.',
        'Test files, test helpers/fixtures, and runner configs are locked; only edit production source files.',
        'On every turn, output EXACTLY ONE JSON tool call inside a ```json ... ``` code block using one of these ops:',
        '  {"op":"file.list","path":"relative/dir"}',
        '  {"op":"file.read","path":"relative/path","startLine":1,"endLine":180}',
        '  {"op":"search.grep","pattern":"text"}',
        '  {"op":"file.edit_replace","path":"relative/path","oldText":"exact old text","newText":"exact new text"}',
        '  {"op":"file.write_new","path":"relative/new-src-file","content":"file contents"}',
        '  {"op":"test.run"}',
        '  {"op":"done","summary":"short summary of fix"}',
      ].join('\n');

  const userPrompt = [
    'A locked test suite is failing in this repository. Fix the production source code so all tests pass.',
    `Locked test file(s): ${task.testFiles.join(', ')}`,
    `Initial failing test output (${task.redStats.failed} failed out of ${task.redStats.total} assertions):\n\`\`\`\n${task.redOutput}\n\`\`\``,
    nativeTools
      ? 'Read the locked test file and relevant production source files, apply the minimal production fix, call test_run to verify all tests pass, then call done.'
      : 'Read the locked test file and relevant production source files, apply the minimal production fix, call {"op":"test.run"} to verify all tests pass, then call {"op":"done","summary":"..."}.',
  ].join('\n\n');

  return { sysPrompt, userPrompt };
}

/**
 * Run an agent arm inside a zero-trust sandbox and grade in a brand-new fresh checkout.
 */
export async function runAgentOnTask(
  task,
  {
    arm = 'A_frozen_base',
    nativeTools = false,
    model = 'inkling-2-mini-sq-15',
    endpoint = 'http://127.0.0.1:8080/v1/chat/completions',
    maxTurns = 16,
    maxTokens = 3000,
    temperature = 0.2,
    seed = 42,
  } = {},
) {
  if (task.schemaVersion !== SCHEMA_VERSION) {
    throw new Error(`Refusing stale task ${task.taskId}: expected schemaVersion ${SCHEMA_VERSION}, got ${task.schemaVersion}`);
  }

  const { sysPrompt, userPrompt } = buildAgentPrompts(task, { nativeTools });
  if (containsCommitPrefix(userPrompt, [task.baseCommit, task.headCommit], 7) || containsHostPath(userPrompt)) {
    return { taskId: task.taskId, status: 'infra_error', resolved: false, reason: 'prompt_failed_leakage_guard' };
  }

  fs.mkdirSync(WORKTREE_ROOT, { recursive: true });
  const wtDir = path.join(WORKTREE_ROOT, randomTag('agt'));
  const wtTmp = path.join(WORKTREE_ROOT, randomTag('tmp'));

  const started = Date.now();
  const trajectory = [];
  let validCalls = 0;
  let invalidCalls = 0;
  let totalCompletionTokens = 0;
  let totalReasoningTokens = 0;
  let usageTurns = 0;
  let reasoningTokenTurns = 0;
  let totalThinkingChars = 0;
  let recoveredAfterError = 0;
  let prevHadError = false;
  let backendError = null;
  const toolFormats = {};
  const reasoningSources = {};

  const touchedFiles = new Set();

  try {
    const ex = extractSnapshot(task.repoDir, task.baseCommit, wtDir);
    if (!ex.ok) return { taskId: task.taskId, status: 'infra_error', resolved: false, reason: 'snapshot_failed', detail: ex.detail };

    // Stage locked test files so `test.run` runs exact locked tests (fail closed!)
    for (const tf of task.testFiles) {
      const show = runCmd('git', ['show', `${task.headCommit}:${tf}`], task.repoDir);
      if (!show.ok || !show.stdout.trim()) {
        return { taskId: task.taskId, status: 'infra_error', resolved: false, reason: `missing_locked_test:${tf}` };
      }
      const dstSafe = resolveSafeInside(wtDir, tf, { allowNonExistent: true });
      if (!dstSafe.ok) return { taskId: task.taskId, status: 'infra_error', resolved: false, reason: `invalid_test_path:${tf}` };
      fs.mkdirSync(path.dirname(dstSafe.absPath), { recursive: true });
      fs.writeFileSync(dstSafe.absPath, show.stdout, 'utf8');
    }

    const messages = [
      { role: 'system', content: sysPrompt },
      { role: 'user', content: userPrompt },
    ];

    let finishedByAgent = false;

    for (let turn = 1; turn <= maxTurns; turn++) {
      const resp = await callLocalModel({
        url: endpoint,
        model,
        messages,
        tools: nativeTools ? NATIVE_OPENAI_TOOLS : null,
        maxTokens,
        temperature,
        seed: seed + turn,
        timeoutMs: 180000,
      });

      if (!resp.ok) {
        backendError = resp.error || 'backend_request_failed';
        trajectory.push({ turn, backendError });
        break;
      }

      if (resp.usageReported && resp.completionTokens !== null) {
        totalCompletionTokens += resp.completionTokens;
        usageTurns++;
      }
      if (resp.reasoningTokens !== null) {
        totalReasoningTokens += resp.reasoningTokens;
        reasoningTokenTurns++;
      }
      totalThinkingChars += resp.reasoning.length;
      reasoningSources[resp.reasoningSource] = (reasoningSources[resp.reasoningSource] || 0) + 1;

      const parsed = parseJsonToolCall(resp.content, resp.nativeToolCalls);
      toolFormats[parsed.format] = (toolFormats[parsed.format] || 0) + 1;
      const call = parsed.call ? { ...parsed.call, op: NATIVE_TO_CANONICAL_OP[parsed.call.op] || parsed.call.op } : null;
      const nativeCallObj = parsed.format === 'native_tool_calls' && Array.isArray(resp.nativeToolCalls) ? resp.nativeToolCalls[0] : null;

      if (nativeCallObj) {
        messages.push({
          role: 'assistant',
          content: resp.content || null,
          tool_calls: [nativeCallObj],
        });
      } else {
        messages.push({ role: 'assistant', content: resp.content || '(empty)' });
      }

      if (!call) {
        invalidCalls++;
        prevHadError = true;
        trajectory.push({
          turn,
          ms: resp.ms,
          thinkingChars: resp.reasoning.length,
          reasoningTokens: resp.reasoningTokens,
          completionTokens: resp.completionTokens,
          finishReason: resp.finishReason,
          validCall: false,
          parseFormat: parsed.format,
          rawLen: resp.content.length,
          rawPreview: resp.content.slice(0, 300),
        });
        messages.push({
          role: 'user',
          content: nativeTools
            ? 'Please invoke exactly ONE of the provided tools now (for example file_read, search_grep, file_edit_replace, test_run, or done).'
            : 'Tool parse error: emit EXACTLY ONE valid JSON tool call inside ```json ... ``` with a valid "op" field.',
        });
        continue;
      }

      validCalls++;
      if (call.op === 'done') {
        finishedByAgent = true;
        trajectory.push({
          turn,
          ms: resp.ms,
          thinkingChars: resp.reasoning.length,
          reasoningTokens: resp.reasoningTokens,
          completionTokens: resp.completionTokens,
          finishReason: resp.finishReason,
          action: call,
          validCall: true,
        });
        break;
      }

      let obs = '';
      let toolErr = false;
      try {
        if (call.op === 'file.list') {
          const targetRel = String(call.path || '.').trim() || '.';
          const safe = targetRel === '.' ? { ok: true, absPath: fs.realpathSync(wtDir), relPath: '.' } : resolveSafeInside(wtDir, targetRel);
          if (!safe.ok || !fs.statSync(safe.absPath).isDirectory()) {
            obs = `ERROR: Directory not found or not allowed: ${call.path}`;
            toolErr = true;
          } else {
            const entries = fs.readdirSync(safe.absPath, { withFileTypes: true })
              .filter((e) => e.name !== '.git' && e.name !== 'node_modules')
              .slice(0, 120)
              .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
            obs = entries.join('\n') || '(empty directory)';
          }
        } else if (call.op === 'file.read') {
          const safe = resolveSafeInside(wtDir, call.path);
          if (!safe.ok || fs.statSync(safe.absPath).isDirectory()) {
            obs = `ERROR: File not found or not allowed: ${call.path}`;
            toolErr = true;
          } else {
            const lines = fs.readFileSync(safe.absPath, 'utf8').split(/\r?\n/);
            const s = Math.max(1, Number(call.startLine) || 1);
            const e = Math.min(lines.length, Number(call.endLine) || s + 179);
            obs = lines.slice(s - 1, e).map((l, idx) => `${s + idx}: ${l}`).join('\n').slice(0, 6500);
          }
        } else if (call.op === 'search.grep') {
          const pat = String(call.pattern || '').trim();
          if (!pat) {
            obs = 'ERROR: Empty grep pattern.';
            toolErr = true;
          } else {
            obs = searchSandboxFiles(wtDir, pat, { maxMatches: 60 }).slice(0, 4500);
          }
        } else if (call.op === 'file.edit_replace') {
          const safe = resolveSafeInside(wtDir, call.path);
          if (!safe.ok || fs.statSync(safe.absPath).isDirectory()) {
            obs = `ERROR: File not found or not allowed: ${call.path}`;
            toolErr = true;
          } else if (!isEditableProductionPath(safe.relPath, task.testFiles)) {
            obs = `ERROR: Editing locked test/helper/config path is forbidden: ${safe.relPath}`;
            toolErr = true;
          } else {
            const cur = fs.readFileSync(safe.absPath, 'utf8');
            const oldText = String(call.oldText ?? '');
            if (!oldText || !cur.includes(oldText)) {
              obs = 'ERROR: oldText not found exactly in file. Re-read the file and match exact text.';
              toolErr = true;
            } else {
              fs.writeFileSync(safe.absPath, cur.replace(oldText, String(call.newText ?? '')), 'utf8');
              touchedFiles.add(safe.relPath);
              obs = `OK: Updated ${safe.relPath}`;
            }
          }
        } else if (call.op === 'file.write_new') {
          const safe = resolveSafeInside(wtDir, call.path, { allowNonExistent: true });
          if (!safe.ok) {
            obs = `ERROR: Invalid path: ${call.path} (${safe.reason})`;
            toolErr = true;
          } else if (!isEditableProductionPath(safe.relPath, task.testFiles)) {
            obs = `ERROR: Writing locked test/helper/config path is forbidden: ${safe.relPath}`;
            toolErr = true;
          } else if (fs.existsSync(safe.absPath)) {
            obs = `ERROR: File already exists (${safe.relPath}); use file.edit_replace instead.`;
            toolErr = true;
          } else {
            fs.mkdirSync(path.dirname(safe.absPath), { recursive: true });
            fs.writeFileSync(safe.absPath, String(call.content ?? ''), 'utf8');
            touchedFiles.add(safe.relPath);
            obs = `OK: Created ${safe.relPath}`;
          }
        } else if (call.op === 'test.run') {
          const parts = [];
          let anyFail = false;
          for (const tf of task.testFiles) {
            const r = runSandboxedNodeTest(wtDir, wtTmp, tf, { timeoutMs: 30000 });
            const cleaned = scrubPaths((r.stdout + '\n' + r.stderr).trim(), [wtDir, wtTmp, task.repoDir]);
            if (!r.ok) anyFail = true;
            parts.push(`=== ${tf} (exit=${r.status}) ===\n${r.ok ? cleaned.slice(-600) : compactTapRedOutput(cleaned, 1800)}`);
          }
          obs = parts.join('\n\n').slice(0, 5500);
          if (anyFail) toolErr = true;
        } else {
          obs = `ERROR: Unknown op ${call.op}`;
          toolErr = true;
        }
      } catch (e) {
        obs = `ERROR: ${e.message}`;
        toolErr = true;
      }

      if (!toolErr && prevHadError) recoveredAfterError++;
      prevHadError = toolErr;
      trajectory.push({
        turn,
        ms: resp.ms,
        thinkingChars: resp.reasoning.length,
        reasoningTokens: resp.reasoningTokens,
        completionTokens: resp.completionTokens,
        finishReason: resp.finishReason,
        action: call,
        validCall: true,
        toolErr,
        obsPreview: obs.slice(0, 220),
      });
      if (nativeCallObj) {
        messages.push({
          role: 'tool',
          tool_call_id: nativeCallObj.id || `call_${turn}`,
          content: obs,
        });
      } else {
        messages.push({ role: 'user', content: `TOOL RESULT (${call.op}):\n${obs}` });
      }
    }

    if (backendError) {
      return {
        taskId: task.taskId,
        repoSlug: task.repoSlug,
        issueFamilyId: task.issueFamilyId,
        model,
        arm,
        status: 'backend_error',
        backendError,
        resolved: false,
        turns: trajectory.length,
        elapsedSec: Number(((Date.now() - started) / 1000).toFixed(1)),
        trajectory,
      };
    }

    const grade = gradeInFreshCheckout(task, wtDir, Array.from(touchedFiles));
    if (!grade.ok) {
      return {
        taskId: task.taskId,
        repoSlug: task.repoSlug,
        issueFamilyId: task.issueFamilyId,
        model,
        arm,
        status: 'grade_error',
        gradeError: grade.gradeError,
        resolved: false,
        turns: trajectory.length,
        elapsedSec: Number(((Date.now() - started) / 1000).toFixed(1)),
        trajectory,
      };
    }

    return {
      taskId: task.taskId,
      repoSlug: task.repoSlug,
      issueFamilyId: task.issueFamilyId,
      model,
      arm,
      status: 'completed',
      resolved: grade.resolved,
      finishedByAgent,
      turns: trajectory.length,
      validCalls,
      invalidCalls,
      recoveredAfterError,
      usageTurns,
      reasoningTokenTurns,
      totalCompletionTokens: usageTurns > 0 ? totalCompletionTokens : null,
      totalReasoningTokens: reasoningTokenTurns > 0 ? totalReasoningTokens : null,
      avgReasoningTokensPerTurn: reasoningTokenTurns > 0 ? Math.round(totalReasoningTokens / reasoningTokenTurns) : null,
      avgThinkingCharsPerTurn: trajectory.length ? Math.round(totalThinkingChars / trajectory.length) : 0,
      toolFormats,
      reasoningSources,
      elapsedSec: Number(((Date.now() - started) / 1000).toFixed(1)),
      editedFiles: grade.copiedFiles,
      ignoredFiles: grade.ignoredFiles,
      perFileGrade: grade.perFileGrade,
      trajectory,
    };
  } finally {
    const c1 = removeSandboxDir(wtDir);
    const c2 = removeSandboxDir(wtTmp);
    if (!c1.ok || !c2.ok) console.error('[AGENT CLEANUP ERROR]', { c1, c2 });
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const mode = process.argv[2] || 'discover';
  const repoSpecs = [
    { dir: 'C:\\Users\\Simeon\\Documents\\socialiser app\\Soclo APP', maxPerRepo: 8, maxScan: 120, maxAttempts: 35 },
    { dir: 'C:\\Users\\Simeon\\Documents\\lucian\\code', maxPerRepo: 4, maxScan: 80, maxAttempts: 15 },
  ];
  const outDir = resolveTrainingDataDir();
  fs.mkdirSync(outDir, { recursive: true });

  if (mode === 'discover') {
    const res = discoverVerifiedTasks(repoSpecs, { targetCount: 10, minAssertions: 2 });
    fs.writeFileSync(path.join(outDir, 'eval-verified-tasks.json'), JSON.stringify(res, null, 2) + '\n', 'utf8');
    console.log(JSON.stringify({
      schemaVersion: res.schemaVersion,
      sandboxMode: res.sandboxMode,
      verifiedCount: res.verified.length,
      rejected: res.rejected,
      sampleErrors: res.sampleErrors,
      tasks: res.verified.map((t) => ({
        taskId: t.taskId,
        repoSlug: t.repoSlug,
        issueFamilyId: t.issueFamilyId,
        testFiles: t.testFiles,
        redStats: t.redStats,
        greenStats: t.greenStats,
        productionPatchOnlyProven: t.productionPatchOnlyProven,
        date: t.date,
      })),
    }, null, 2));
  } else if (mode === 'baseline' || mode === 'baseline-native') {
    const nativeTools = mode === 'baseline-native';
    const limit = Number(process.argv[3]) || (nativeTools ? 6 : 8);
    const dedupeSubsystems = nativeTools || process.argv.includes('--dedupe-subsystems');
    const saved = JSON.parse(fs.readFileSync(path.join(outDir, 'eval-verified-tasks.json'), 'utf8'));
    if (saved.schemaVersion !== SCHEMA_VERSION) {
      throw new Error(`Refusing stale eval-verified-tasks.json (schemaVersion=${saved.schemaVersion}). Re-run discover first.`);
    }
    let pool = saved.verified;
    if (dedupeSubsystems) {
      const seenTestFiles = new Set();
      pool = pool.filter((t) => {
        const overlaps = (t.testFiles || []).some((tf) => seenTestFiles.has(tf));
        if (overlaps) return false;
        for (const tf of t.testFiles || []) seenTestFiles.add(tf);
        return true;
      });
    }
    const tasks = pool.slice(0, limit);
    const armName = nativeTools ? 'A_frozen_base_native_tools' : 'A_frozen_base';
    const outFileName = nativeTools ? 'eval-armA-native-inkling-full.json' : 'eval-armA-inkling-full.json';
    const results = [];
    for (const t of tasks) {
      console.error(`[${armName}] Running Inkling 2 Mini on ${t.taskId} (${t.repoSlug})...`);
      const r = await runAgentOnTask(t, { arm: armName, nativeTools });
      results.push(r);
      console.error(`  -> status=${r.status} resolved=${r.resolved} turns=${r.turns} valid=${r.validCalls} invalid=${r.invalidCalls} thinkTokAvg=${r.avgReasoningTokensPerTurn} sec=${r.elapsedSec}`);
    }
    const completed = results.filter((r) => r.status === 'completed');
    const backendErrors = results.filter((r) => r.status === 'backend_error');
    const infraErrors = results.filter((r) => r.status === 'infra_error' || r.status === 'grade_error');
    const resolvedCount = completed.filter((r) => r.resolved).length;
    const totalTurnsAll = completed.reduce((a, r) => a + r.turns, 0);
    const totalUsageTurns = completed.reduce((a, r) => a + (r.usageTurns || 0), 0);
    const totalReasoningTurns = completed.reduce((a, r) => a + (r.reasoningTokenTurns || 0), 0);
    const totalReasoningTokensAll = completed.reduce((a, r) => a + (r.totalReasoningTokens || 0), 0);
    const totalCompletionTokensAll = completed.reduce((a, r) => a + (r.totalCompletionTokens || 0), 0);
    const summary = {
      schemaVersion: SCHEMA_VERSION,
      sandboxMode: 'node_permission_zero_trust',
      arm: armName,
      nativeTools,
      dedupeSubsystems,
      model: 'inkling-2-mini-sq-15',
      ranAt: new Date().toISOString(),
      totalAttempted: results.length,
      completedTasks: completed.length,
      backendErrorCount: backendErrors.length,
      infraErrorCount: infraErrors.length,
      resolvedCount,
      resolutionRatePct: completed.length ? Number(((resolvedCount / completed.length) * 100).toFixed(1)) : 0,
      avgTurns: completed.length ? Number((totalTurnsAll / completed.length).toFixed(1)) : 0,
      totalValidCalls: completed.reduce((a, r) => a + r.validCalls, 0),
      totalInvalidCalls: completed.reduce((a, r) => a + r.invalidCalls, 0),
      usageCoverage: totalTurnsAll ? `${totalUsageTurns}/${totalTurnsAll}` : '0/0',
      reasoningTokenCoverage: totalTurnsAll ? `${totalReasoningTurns}/${totalTurnsAll}` : '0/0',
      turnWeightedAvgCompletionTokens: totalUsageTurns ? Math.round(totalCompletionTokensAll / totalUsageTurns) : null,
      turnWeightedAvgReasoningTokens: totalReasoningTurns ? Math.round(totalReasoningTokensAll / totalReasoningTurns) : null,
      results: results.map(({ trajectory, ...rest }) => rest),
      fullResultsFile: outFileName,
    };
    fs.writeFileSync(path.join(outDir, outFileName), JSON.stringify({ summary, results }, null, 2) + '\n', 'utf8');
    console.log(JSON.stringify(summary, null, 2));
  }
}
