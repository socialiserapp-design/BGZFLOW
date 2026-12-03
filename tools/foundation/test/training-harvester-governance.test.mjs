import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  classifySourceEligibility,
  executeVerifiedCheck,
  verifyCheckReceipt,
  evaluateExportPolicy,
} from '../training-governance.mjs';
import {
  captureLiveVerifiedFix,
  scanSecretsAndPii,
  readTrainingStatus,
} from '../training-harvester.mjs';

function makeTempGitRepo(t) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'bgz-gov-repo-'));
  const outDir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'bgz-gov-out-'));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outDir, { recursive: true, force: true });
  });
  spawnSync('git', ['init'], { cwd: dir, windowsHide: true });
  spawnSync('git', ['config', 'user.email', ['test', 'example.com'].join('@')], { cwd: dir, windowsHide: true });
  spawnSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, windowsHide: true });
  fs.writeFileSync(path.join(dir, 'calc.mjs'), 'export function add(a, b) {\n  return a - b;\n}\n');
  spawnSync('git', ['add', '.'], { cwd: dir, windowsHide: true });
  spawnSync('git', ['commit', '-m', 'initial commit'], { cwd: dir, windowsHide: true });
  // Make a working-tree fix
  fs.writeFileSync(path.join(dir, 'calc.mjs'), 'export function add(a, b) {\n  return a + b;\n}\n');
  return { dir, outDir };
}

test('captureLiveVerifiedFix NEVER self-certifies verified without an authoritative CheckReceipt', t => {
  const { dir, outDir } = makeTempGitRepo(t);
  const res = captureLiveVerifiedFix({
    cwd: dir,
    outDir,
    jobId: 'job-self-cert',
    title: 'Fix subtraction typo in calc.mjs',
    producerModel: 'qwen3.8-flash-next',
    verifiedByChecks: true, // malicious/careless caller boolean must be IGNORED
  });
  assert.equal(res.captured, true);
  const status = readTrainingStatus(outDir);
  assert.equal(status.counts.verifiedSftExported, 0);
  assert.equal(status.counts.commercialEligibleSftExported, 0);

  const stored = JSON.parse(fs.readFileSync(path.join(outDir, 'records.jsonl'), 'utf8').trim());
  assert.equal(stored.trainingEligibility, 'attempt-only');
  assert.equal(stored.verificationReason, 'missing-check-receipt');
});

test('authoritative executeVerifiedCheck promotes open-weight fixes and blocks closed-provider from commercial export', t => {
  const { dir, outDir } = makeTempGitRepo(t);

  // 1. Open-weight fix verified by real executed Node check -> promoted to BOTH local verified AND commercial-eligible
  const openRes = captureLiveVerifiedFix({
    cwd: dir,
    outDir,
    jobId: 'job-open-verified',
    title: 'Fix add() operator',
    producerModel: 'qwen3.8-flash-next',
    verifyCommand: [process.execPath, '-e', 'import("./calc.mjs").then(m => { if (m.add(2,3) !== 5) process.exit(1); })'],
  });
  assert.equal(openRes.captured, true);
  const st1 = readTrainingStatus(outDir);
  assert.equal(st1.counts.verifiedSftExported, 1);
  assert.equal(st1.counts.commercialEligibleSftExported, 1);
  assert.equal(st1.counts.blockedByProvenance, 0);

  // 2. Closed-provider verified fix -> allowed in local-private verified, BLOCKED from commercial-eligible export
  fs.writeFileSync(path.join(dir, 'calc.mjs'), 'export function add(a, b) {\n  return Number(a) + Number(b);\n}\n');
  const closedRes = captureLiveVerifiedFix({
    cwd: dir,
    outDir,
    jobId: 'job-closed-verified',
    title: 'Coerce inputs in add()',
    producerModel: 'claude-opus-5.5',
    verifyCommand: [process.execPath, '-e', 'import("./calc.mjs").then(m => { if (m.add(2,3) !== 5) process.exit(1); })'],
  });
  assert.equal(closedRes.captured, true);
  const st2 = readTrainingStatus(outDir);
  assert.equal(st2.counts.verifiedSftExported, 2);
  assert.equal(st2.counts.commercialEligibleSftExported, 1);
  assert.equal(st2.counts.blockedByProvenance, 1);
});

test('verifyCheckReceipt rejects tampered digests, failed checks, and patch SHA mismatches', () => {
  const run = executeVerifiedCheck({
    command: [process.execPath, '-e', 'process.exit(0)'],
    patchSha256: 'abc123def4560000',
    baseCommit: '1111111',
  });
  assert.equal(run.ok, true);
  assert.equal(verifyCheckReceipt(run.receipt, { patchSha256: 'abc123def4560000', baseCommit: '1111111' }).valid, true);
  assert.equal(verifyCheckReceipt(run.receipt, { patchSha256: 'different_patch_sha' }).valid, false);
  assert.equal(verifyCheckReceipt({ ...run.receipt, receiptDigest: 'tampered' }, { patchSha256: 'abc123def4560000' }).valid, false);
});

test('scanSecretsAndPii quarantines tokens and evaluateExportPolicy blocks quarantined records', () => {
  const fakeKey = ['sk', 'proj', '1234567890abcdefghijklmno'].join('-');
  const hit = scanSecretsAndPii(`const key = "${fakeKey}";`);
  assert.equal(hit.clean, false);
  assert.ok(hit.hits.includes('openai-anthropic-key'));

  const commBlocked = evaluateExportPolicy(
    { quarantined: false, provenance: classifySourceEligibility('gpt-6.2-astra') },
    { policy: 'shared_or_commercial' }
  );
  assert.equal(commBlocked.allowed, false);
  assert.match(commBlocked.reason, /blocked-by-provenance:closed_provider/);
});
