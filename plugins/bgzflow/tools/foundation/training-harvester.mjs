import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { withOwnedLock } from '../../hooks/lib/owned-path.mjs';
import { classifySourceEligibility, executeVerifiedCheck, verifyCheckReceipt, evaluateExportPolicy } from './training-governance.mjs';

const PRIVACY_SCAN_VERSION = '2.0.0';
const MAX_PATCH_BYTES = 20000;
const MIN_PATCH_BYTES = 24;
const MAX_FILES_PER_TASK = 12;
const MAX_PREIMAGE_CHARS = 12000;
const CONTEXT_PAD_LINES = 18;
const DEFAULT_MAX_COMMITS = 600;

const FIX_COMMIT_RE = /\b(fix|fixed|fixes|bug|bugfix|repair|repaired|regression|hotfix|patch|hardening|blocker|p0|p1|crash|race|leak|timeout|rollback)\b/i;
const ALLOWED_EXT_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs|py|dart|swift|kt|rs|go|css|scss|sh|ps1)$/i;
const EXCLUDED_PATH_RE = /(?:^|\/)(?:\.env(?:\.[^/]+)?|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|node_modules|dist|build|\.next|\.bgzflow|coverage|__snapshots__|k8s|kubernetes|helm|secrets?|credentials?|fixtures?|dumps?)(?:\/|$)|(?:service[-_]?account|credential|secret|keystore|id_rsa|id_ed25519)[^/]*\.(?:json|ya?ml|txt|xml|sql)$|\.(?:pem|key|p12|pfx|jks|sql|min\.js|map|png|jpe?g|webp|gif|mp4|webm|pdf|zip|woff2?)$|tracker[^/]*\.html$/i;

const SECRET_RULES = [
  { name: 'private-key', re: /-----BEGIN [A-Z0-9 ]*(?:PRIVATE KEY|OPENSSH PRIVATE KEY|RSA PRIVATE KEY|EC PRIVATE KEY)-----/ },
  { name: 'private-key-body', re: /MIIE[A-Za-z0-9+/]{24,}|MIIJ[A-Za-z0-9+/]{24,}/ },
  { name: 'openai-anthropic-key', re: /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{18,}\b/ },
  { name: 'stripe-key', re: /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b|\bwhsec_[A-Za-z0-9]{16,}\b/ },
  { name: 'github-token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { name: 'gitlab-token', re: /\bglpat-[A-Za-z0-9_-]{16,}\b/ },
  { name: 'aws-key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { name: 'slack-token', re: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/ },
  { name: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  { name: 'auth-header', re: /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}\b/i },
  { name: 'cookie-session', re: /\b(?:Cookie|Set-Cookie)\s*[:=][^\r\n]*(?:session|sid|token|auth|jwt)=[A-Za-z0-9._-]{12,}/i },
  { name: 'db-uri-creds', re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss|amqp|mssql):\/\/[^/\s:@]+:[^/\s@]{4,}@/i },
  { name: 'signed-url', re: /[?&](?:X-Amz-Signature|X-Goog-Signature|sig|signature|access_token|api_key|apikey|token)=[A-Za-z0-9%._~+/=-]{14,}/i },
  { name: 'json-yaml-secret', re: /["']?(?:api[_-]?key|client[_-]?secret|access[_-]?token|refresh[_-]?token|auth[_-]?token|private[_-]?key|secret[_-]?key|password|passwd|db_pass|webhook[_-]?secret|signing[_-]?secret|service[_-]?role[_-]?key)["']?\s*[:=]\s*["']?([A-Za-z0-9._~+/=-]{10,})["']?(?:\s|$|,|;|})/i },
];

const PLACEHOLDER_RE = /(?:your[_-]?|example|dummy|placeholder|changeme|redacted|fake|test[_-]?key|xxx+|000000)/i;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@(?!example\.(?:com|org|net)\b|test\.local\b|localhost\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const LOCAL_USER_PATH_RE = /(?:[A-Za-z]:\\Users\\[^\\\s"'`]+|\/Users\/[^/\s"'`]+|\/home\/[^/\s"'`]+)/g;

export function resolveTrainingDataDir(customDir = '') {
  if (typeof customDir === 'string' && customDir.trim()) return path.resolve(customDir.trim());
  return path.join(os.homedir(), '.bgzflow', 'training-data');
}

export function isEligibleTrainingFile(rawFile = '') {
  const normalized = String(rawFile || '').replace(/\\/g, '/').trim();
  if (!normalized || EXCLUDED_PATH_RE.test(normalized)) return false;
  return ALLOWED_EXT_RE.test(normalized);
}

export function scanSecretsAndPii(rawText = '') {
  const text = String(rawText || '');
  const hits = [];
  for (const rule of SECRET_RULES) {
    const match = rule.re.exec(text);
    if (!match) continue;
    const candidate = match[1] || match[0];
    if (rule.name === 'json-yaml-secret' && PLACEHOLDER_RE.test(candidate)) continue;
    hits.push(rule.name);
  }
  const hasEmail = EMAIL_RE.test(text);
  EMAIL_RE.lastIndex = 0;
  if (hasEmail) hits.push('email-pii');
  const hasLocalPath = LOCAL_USER_PATH_RE.test(text);
  LOCAL_USER_PATH_RE.lastIndex = 0;
  if (hasLocalPath) hits.push('local-user-path');
  return { clean: hits.length === 0, hits };
}

export function sanitizeMetadataText(rawText = '') {
  return String(rawText || '')
    .replace(LOCAL_USER_PATH_RE, '<local-home>')
    .replace(EMAIL_RE, '<redacted-email>')
    .trim();
}

function sha256(parts) {
  return crypto.createHash('sha256').update(parts.join('|')).digest('hex');
}

function deriveRepoId(repoDir) {
  const resolved = path.resolve(repoDir);
  const remoteRes = runGit(resolved, ['config', '--get', 'remote.origin.url']);
  const anchor = (remoteRes.ok && remoteRes.stdout.trim())
    ? remoteRes.stdout.trim().replace(/https?:\/\/[^@]+@/i, 'https://')
    : resolved.toLowerCase();
  return 'repo_' + sha256([anchor]).slice(0, 12);
}

function runGit(repoDir, args, maxBuffer = 6 * 1024 * 1024) {
  const res = spawnSync('git', args, { cwd: repoDir, encoding: 'utf8', windowsHide: true, maxBuffer });
  return { ok: res.status === 0, status: res.status ?? 1, stdout: String(res.stdout || ''), stderr: String(res.stderr || '') };
}

function resolveGitRepo(dir) {
  if (fs.existsSync(path.join(dir, '.git'))) return dir;
  const subCode = path.join(dir, 'code');
  if (fs.existsSync(path.join(subCode, '.git'))) return subCode;
  return dir;
}

function parseHunkSpans(patchText) {
  const spansByFile = new Map();
  let currentFile = '';
  for (const line of String(patchText || '').split('\n')) {
    if (line.startsWith('--- a/')) {
      currentFile = line.slice(6).trim();
    } else if (line.startsWith('+++ b/') && !currentFile) {
      currentFile = line.slice(6).trim();
    } else if (line.startsWith('@@ ') && currentFile) {
      const m = /^@@ -(\d+)(?:,(\d+))?/.exec(line);
      if (!m) continue;
      const start = Math.max(1, Number(m[1]) - CONTEXT_PAD_LINES);
      const count = m[2] == null ? 1 : Math.max(1, Number(m[2]));
      const end = Number(m[1]) + count + CONTEXT_PAD_LINES;
      if (!spansByFile.has(currentFile)) spansByFile.set(currentFile, []);
      spansByFile.get(currentFile).push([start, end]);
    }
  }
  return spansByFile;
}

function mergeRanges(ranges) {
  const sorted = ranges.slice().sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [s, e] of sorted) {
    if (!merged.length || s > merged[merged.length - 1][1] + 2) merged.push([s, e]);
    else merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], e);
  }
  return merged;
}

function extractPreimages(repoDir, baseRef, patchText, eligibleFiles) {
  const spansByFile = parseHunkSpans(patchText);
  const preimages = [];
  let totalChars = 0;

  for (const relFile of eligibleFiles) {
    const blobRes = runGit(repoDir, ['show', `${baseRef}:${relFile}`]);
    if (!blobRes.ok) {
      preimages.push({ path: relFile, existedBefore: false, startLine: 1, endLine: 0, snippet: '' });
      continue;
    }
    const blobLines = blobRes.stdout.replace(/\r\n/g, '\n').split('\n');
    const ranges = mergeRanges(spansByFile.get(relFile) || [[1, Math.min(blobLines.length, 60)]]);
    for (const [rawStart, rawEnd] of ranges) {
      const startLine = Math.max(1, rawStart);
      const endLine = Math.min(blobLines.length, rawEnd);
      const numbered = blobLines.slice(startLine - 1, endLine)
        .map((ln, idx) => `${startLine + idx}: ${ln}`)
        .join('\n');
      if (totalChars + numbered.length > MAX_PREIMAGE_CHARS) break;
      totalChars += numbered.length;
      preimages.push({
        path: relFile,
        existedBefore: true,
        blobDigest: sha256([blobRes.stdout]).slice(0, 16),
        startLine,
        endLine,
        snippet: numbered,
      });
    }
  }
  return preimages;
}

function renderGroundedPrompt(task) {
  const header = [
    `Repository: ${task.repoId}`,
    `Goal: ${task.goal}`,
    task.initialFailure ? `Observed failure / review finding:\n${task.initialFailure}` : '',
    task.rootCauseReset ? `Root-cause reset diagnosis:\n${task.rootCauseReset}` : '',
    `Relevant files: ${task.files.join(', ')}`,
  ].filter(Boolean);

  const codeBlocks = (task.preimages || []).map(p => (
    p.existedBefore
      ? `--- PRE-FIX ${p.path} (lines ${p.startLine}-${p.endLine}) ---\n${p.snippet}`
      : `--- PRE-FIX ${p.path} (new file; did not exist before) ---`
  ));

  return [
    ...header,
    '',
    'Pre-fix source code context:',
    ...codeBlocks,
    '',
    'Produce the minimal verified unified diff patch that resolves this issue against the pre-fix code above.',
  ].join('\n');
}

function atomicWriteFile(targetPath, content) {
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, targetPath);
}

function readJsonlRecords(filePath) {
  const records = [];
  let malformed = 0;
  if (!fs.existsSync(filePath)) return { records, malformed };
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch {
      malformed += 1;
    }
  }
  return { records, malformed };
}

function buildSftChatRow(rec) {
  const system = 'You are a disciplined software engineer. Inspect the provided pre-fix code and failure details, then output only the minimal verified unified diff that fixes the root cause without unrelated changes.';
  return JSON.stringify({
    task_id: rec.taskId,
    attempt_id: rec.attemptId,
    issue_family_id: rec.issueFamilyId,
    repo_id: rec.repoId,
    eligibility: rec.trainingEligibility,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: renderGroundedPrompt(rec) },
      { role: 'assistant', content: '```diff\n' + rec.patch + (rec.patch.endsWith('\n') ? '' : '\n') + '```' },
    ],
  });
}

function deriveDpoPairs(attempts) {
  const byPrompt = new Map();
  for (const rec of attempts) {
    if (!rec.visiblePromptDigest || rec.quarantined) continue;
    if (!byPrompt.has(rec.visiblePromptDigest)) byPrompt.set(rec.visiblePromptDigest, []);
    byPrompt.get(rec.visiblePromptDigest).push(rec);
  }
  const pairs = [];
  for (const group of byPrompt.values()) {
    const passed = group.find(r => r.verdict === 'passed' && r.trainingEligibility === 'verified');
    const failed = group.find(r => r.verdict === 'failed' && r.patch && r.attemptId !== passed?.attemptId);
    if (!passed || !failed) continue;
    pairs.push(JSON.stringify({
      task_id: passed.taskId,
      issue_family_id: passed.issueFamilyId,
      repo_id: passed.repoId,
      prompt: renderGroundedPrompt(passed),
      chosen: '```diff\n' + passed.patch + (passed.patch.endsWith('\n') ? '' : '\n') + '```',
      rejected: '```diff\n' + failed.patch + (failed.patch.endsWith('\n') ? '' : '\n') + '```',
      chosen_attempt_id: passed.attemptId,
      rejected_attempt_id: failed.attemptId,
      preference_reason: 'Verified passing checks vs failed attempt on the same visible prompt and base tree.',
    }));
  }
  return pairs;
}

function exportSnapshotLocked(outDir, statsDelta = {}) {
  const storePath = path.join(outDir, 'records.jsonl');
  const sftVerifiedPath = path.join(outDir, 'sft-verified.jsonl');
  const sftCommercialPath = path.join(outDir, 'sft-commercial-eligible.jsonl');
  const sftCandidatesPath = path.join(outDir, 'sft-candidates.jsonl');
  const dpoPairsPath = path.join(outDir, 'dpo-pairs.jsonl');
  const manifestPath = path.join(outDir, 'manifest.json');

  const { records, malformed } = readJsonlRecords(storePath);
  const prevManifest = fs.existsSync(manifestPath)
    ? (() => { try { return JSON.parse(fs.readFileSync(manifestPath, 'utf8')); } catch { return {}; } })()
    : {};

  const sftVerified = [];
  const sftCommercial = [];
  const sftCandidates = [];
  let blockedByProvenance = 0;
  const byRepo = {};
  const byEligibility = {};
  let quarantinedCount = 0;

  for (const rec of records) {
    byRepo[rec.repoId] = (byRepo[rec.repoId] || 0) + 1;
    byEligibility[rec.trainingEligibility] = (byEligibility[rec.trainingEligibility] || 0) + 1;
    if (rec.quarantined) {
      quarantinedCount += 1;
      continue;
    }
    if (rec.verdict === 'passed' && rec.trainingEligibility === 'verified') {
      const rendered = buildSftChatRow(rec);
      if (scanSecretsAndPii(rendered).clean) {
        sftVerified.push(rendered);
        const comm = evaluateExportPolicy(rec, { policy: 'shared_or_commercial' });
        if (comm.allowed) sftCommercial.push(rendered);
        else blockedByProvenance += 1;
      } else quarantinedCount += 1;
    } else if (rec.trainingEligibility === 'candidate') {
      const rendered = buildSftChatRow(rec);
      if (scanSecretsAndPii(rendered).clean) sftCandidates.push(rendered);
      else quarantinedCount += 1;
    }
  }

  const dpoPairs = deriveDpoPairs(records).filter(row => scanSecretsAndPii(row).clean);
  const verifiedBody = sftVerified.join('\n') + (sftVerified.length ? '\n' : '');
  const commercialBody = sftCommercial.join('\n') + (sftCommercial.length ? '\n' : '');
  const candidateBody = sftCandidates.join('\n') + (sftCandidates.length ? '\n' : '');
  const dpoBody = dpoPairs.join('\n') + (dpoPairs.length ? '\n' : '');

  atomicWriteFile(sftVerifiedPath, verifiedBody);
  atomicWriteFile(sftCommercialPath, commercialBody);
  atomicWriteFile(sftCandidatesPath, candidateBody);
  atomicWriteFile(dpoPairsPath, dpoBody);

  const prevAcc = prevManifest.accounting || {};
  const manifest = {
    schema: 2,
    privacyScanVersion: PRIVACY_SCAN_VERSION,
    updatedAt: new Date().toISOString(),
    generation: (Number(prevManifest.generation) || 0) + 1,
    counts: {
      totalStoredRecords: records.length,
      verifiedSftExported: sftVerified.length,
      commercialEligibleSftExported: sftCommercial.length,
      blockedByProvenance,
      candidateSftExported: sftCandidates.length,
      dpoPairsExported: dpoPairs.length,
      quarantinedPrivacy: quarantinedCount,
      malformedSkipped: malformed,
    },
    accounting: {
      discovered: (Number(prevAcc.discovered) || 0) + (Number(statsDelta.discovered) || 0),
      rejectedBySizeOrFilter: (Number(prevAcc.rejectedBySizeOrFilter) || 0) + (Number(statsDelta.rejectedBySizeOrFilter) || 0),
      skippedDuplicates: (Number(prevAcc.skippedDuplicates) || 0) + (Number(statsDelta.skippedDuplicates) || 0),
      gitErrors: (Number(prevAcc.gitErrors) || 0) + (Number(statsDelta.gitErrors) || 0),
    },
    byRepo,
    byEligibility,
    checksums: {
      sftVerifiedSha256: sha256([verifiedBody]).slice(0, 16),
      sftCandidatesSha256: sha256([candidateBody]).slice(0, 16),
      dpoPairsSha256: sha256([dpoBody]).slice(0, 16),
    },
    relativeExports: {
      store: 'records.jsonl',
      sftVerified: 'sft-verified.jsonl',
      sftCommercialEligible: 'sft-commercial-eligible.jsonl',
      sftCandidates: 'sft-candidates.jsonl',
      dpoPairs: 'dpo-pairs.jsonl',
    },
  };
  atomicWriteFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

function commitRecordsTransaction(outDir, newRecords, statsDelta = {}) {
  fs.mkdirSync(outDir, { recursive: true });
  const lockFile = path.join(outDir, 'records.jsonl');
  return withOwnedLock(lockFile, () => {
    const { records: existing } = readJsonlRecords(lockFile);
    const seen = new Set(existing.map(r => r.attemptId));
    const fresh = newRecords.filter(r => r?.attemptId && !seen.has(r.attemptId));
    if (fresh.length) {
      fs.appendFileSync(lockFile, fresh.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
    }
    const manifest = exportSnapshotLocked(outDir, {
      ...statsDelta,
      skippedDuplicates: (Number(statsDelta.skippedDuplicates) || 0) + (newRecords.length - fresh.length),
    });
    return { added: fresh.length, skippedDuplicates: newRecords.length - fresh.length, manifest };
  });
}

function buildGitCandidateRecord(repoDir, repoId, sha, parentSha, subject, commitDate) {
  const filesRes = runGit(repoDir, ['diff-tree', '--no-commit-id', '--name-only', '-z', '-r', sha]);
  if (!filesRes.ok) return { error: 'git-diff-tree-failed' };
  const allFiles = filesRes.stdout.split('\0').filter(Boolean);
  if (!allFiles.length || allFiles.length > MAX_FILES_PER_TASK) return { skipped: 'file-count' };
  if (!allFiles.every(isEligibleTrainingFile)) return { skipped: 'ineligible-file' };

  const patchRes = runGit(repoDir, ['diff', '--no-ext-diff', '--unified=3', parentSha, sha, '--', ...allFiles]);
  if (!patchRes.ok) return { error: 'git-diff-failed' };
  const patch = patchRes.stdout;
  const patchBytes = Buffer.byteLength(patch, 'utf8');
  if (patchBytes < MIN_PATCH_BYTES || patchBytes > MAX_PATCH_BYTES) return { skipped: 'patch-size' };

  const preimages = extractPreimages(repoDir, parentSha, patch, allFiles);
  if (!preimages.length) return { skipped: 'no-preimages' };

  const cleanGoal = sanitizeMetadataText(subject);
  const scanTarget = [cleanGoal, patch, ...preimages.map(p => p.snippet)].join('\n');
  const privacy = scanSecretsAndPii(scanTarget);
  const baseTree = runGit(repoDir, ['rev-parse', `${parentSha}^{tree}`]).stdout.trim();
  const candTree = runGit(repoDir, ['rev-parse', `${sha}^{tree}`]).stdout.trim();
  const taskId = 'task_' + sha256(['git', repoId, parentSha, allFiles.slice().sort().join(',')]).slice(0, 16);
  const attemptId = 'att_' + sha256(['git', repoId, sha, candTree]).slice(0, 20);
  const issueFamilyId = 'fam_' + sha256([repoId, allFiles.slice().sort().join(','), cleanGoal.toLowerCase().slice(0, 48)]).slice(0, 12);

  const record = {
    schema: 2,
    taskId,
    attemptId,
    parentAttemptId: null,
    issueFamilyId,
    repoId,
    origin: 'git-history',
    allowedUse: 'local-only',
    capturedAt: commitDate || new Date().toISOString(),
    goal: cleanGoal,
    initialFailure: '',
    rootCauseReset: '',
    baseCommit: parentSha,
    headCommit: sha,
    baseTree,
    candidateTree: candTree,
    files: allFiles,
    preimages,
    patch: privacy.clean ? patch : '',
    patchSha256: sha256([patch]).slice(0, 16),
    verdict: 'unverified-history',
    trainingEligibility: privacy.clean ? 'candidate' : 'quarantined',
    quarantined: !privacy.clean,
    privacyHits: privacy.hits,
    privacyScanVersion: PRIVACY_SCAN_VERSION,
  };
  record.visiblePromptDigest = sha256([renderGroundedPrompt(record)]).slice(0, 16);
  return { record };
}

export function harvestGitRepo(repoDir, { maxCommits = DEFAULT_MAX_COMMITS, outDir = resolveTrainingDataDir() } = {}) {
  const absRepo = resolveGitRepo(path.resolve(repoDir));
  if (!fs.existsSync(path.join(absRepo, '.git'))) {
    return { ok: false, repoId: '', added: 0, scanned: 0, error: 'Not a git repository.' };
  }
  const repoId = deriveRepoId(absRepo);
  const logRes = runGit(absRepo, ['log', '--no-merges', '-n', String(maxCommits), '--format=%H\t%P\t%aI\t%s']);
  if (!logRes.ok) return { ok: false, repoId, added: 0, scanned: 0, error: 'git log failed' };

  const rows = logRes.stdout.split(/\r?\n/).filter(Boolean);
  const records = [];
  let rejectedBySizeOrFilter = 0;
  let gitErrors = 0;

  for (const row of rows) {
    const [sha = '', parents = '', commitDate = '', ...rest] = row.split('\t');
    const parentSha = parents.split(' ')[0] || '';
    const subject = rest.join('\t');
    if (!sha || !parentSha || !FIX_COMMIT_RE.test(subject)) continue;
    const built = buildGitCandidateRecord(absRepo, repoId, sha, parentSha, subject, commitDate);
    if (built.record) records.push(built.record);
    else if (built.error) gitErrors += 1;
    else rejectedBySizeOrFilter += 1;
  }

  const saved = commitRecordsTransaction(outDir, records, {
    discovered: rows.length,
    rejectedBySizeOrFilter,
    gitErrors,
  });
  return { ok: true, repoId, scanned: rows.length, matched: records.length, ...saved };
}

function parseNulStatus(porcelainZ) {
  const tokens = String(porcelainZ || '').split('\0').filter(Boolean);
  const tracked = [];
  const untracked = [];
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i];
    const code = entry.slice(0, 2);
    const filePath = entry.slice(3);
    if (code === '??') {
      untracked.push(filePath);
    } else {
      if (code.includes('R') || code.includes('C')) i += 1;
      tracked.push(filePath);
    }
  }
  return { tracked, untracked };
}

function buildUntrackedFilePatch(cwd, relFile) {
  const fullPath = path.join(cwd, relFile);
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) return '';
  const body = fs.readFileSync(fullPath, 'utf8').replace(/\r\n/g, '\n');
  const lines = body.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const bodyLines = lines.map(l => '+' + l).join('\n');
  return `diff --git a/${relFile} b/${relFile}\nnew file mode 100644\n--- /dev/null\n+++ b/${relFile}\n@@ -0,0 +1,${lines.length} @@\n${bodyLines}\n`;
}

function captureWorktreeDelta(cwd, baseRef = 'HEAD') {
  const statusRes = runGit(cwd, ['status', '--porcelain', '-z', '--untracked-files=all']);
  if (!statusRes.ok) return { ok: false, reason: 'git-status-failed' };
  const { tracked, untracked } = parseNulStatus(statusRes.stdout);
  const allChanged = [...tracked, ...untracked];
  if (!allChanged.length) return { ok: false, reason: 'empty-worktree-delta' };
  if (allChanged.length > MAX_FILES_PER_TASK) return { ok: false, reason: 'too-many-files' };
  if (!allChanged.every(isEligibleTrainingFile)) return { ok: false, reason: 'ineligible-file-present' };

  const parts = [];
  if (tracked.length) {
    const diffRes = runGit(cwd, ['diff', '--no-ext-diff', '--unified=3', baseRef, '--', ...tracked]);
    if (!diffRes.ok) return { ok: false, reason: 'git-diff-failed' };
    if (diffRes.stdout) parts.push(diffRes.stdout);
  }
  for (const uf of untracked) {
    parts.push(buildUntrackedFilePatch(cwd, uf));
  }
  const patch = parts.join('');
  const patchBytes = Buffer.byteLength(patch, 'utf8');
  if (patchBytes < MIN_PATCH_BYTES || patchBytes > MAX_PATCH_BYTES) {
    return { ok: false, reason: 'patch-size-out-of-bounds' };
  }
  return { ok: true, files: allChanged, patch };
}

export function captureLiveAttempt(opts = {}) {
  try {
    const cwd = resolveGitRepo(path.resolve(opts.cwd || opts.projectRoot || process.cwd()));
    const outDir = resolveTrainingDataDir(opts.outDir);
    if (!fs.existsSync(path.join(cwd, '.git'))) {
      return { captured: false, reason: 'not-a-git-worktree' };
    }
    const baseCommit = opts.baseCommit || runGit(cwd, ['rev-parse', 'HEAD']).stdout.trim();
    const delta = captureWorktreeDelta(cwd, baseCommit || 'HEAD');
    if (!delta.ok) {
      return { captured: false, reason: delta.reason };
    }

    const repoId = deriveRepoId(cwd);
    const preimages = extractPreimages(cwd, baseCommit || 'HEAD', delta.patch, delta.files);
    const goal = sanitizeMetadataText(opts.title || opts.jobId || 'Scoped work-order fix');
    const initialFailure = sanitizeMetadataText(opts.returnNote || opts.failureSummary || '');
    const rootCauseReset = sanitizeMetadataText(opts.rootCauseReset || '');
    const patchHash16 = sha256([delta.patch]).slice(0, 16);
    let activeReceipt = opts.checkReceipt || null;
    if (!activeReceipt && opts.verifyCommand) {
      const run = executeVerifiedCheck({ cwd, command: opts.verifyCommand, args: opts.verifyArgs, patchSha256: patchHash16, baseCommit });
      activeReceipt = run.receipt;
    }
    const receiptCheck = verifyCheckReceipt(activeReceipt, { patchSha256: patchHash16, baseCommit });
    const verdict = activeReceipt ? (activeReceipt.passed ? 'passed' : 'failed') : (opts.verdict === 'passed' ? 'passed' : 'failed');
    const verifiedChecks = Array.isArray(opts.checks) ? opts.checks : (activeReceipt ? [{ command: activeReceipt.command, exitCode: activeReceipt.exitCode, receiptDigest: activeReceipt.receiptDigest }] : []);
    const provenance = classifySourceEligibility(opts.producerModel || opts.model || '', { humanAuthored: Boolean(opts.humanAuthored) });
    const scanText = [goal, initialFailure, rootCauseReset, delta.patch, ...preimages.map(p => p.snippet)].join('\n');
    const privacy = scanSecretsAndPii(scanText);

    const taskId = 'task_' + sha256(['live', repoId, String(opts.jobId || ''), baseCommit]).slice(0, 16);
    const attemptId = 'att_' + sha256(['live', taskId, String(opts.round || 1), verdict, sha256([delta.patch])]).slice(0, 20);
    const issueFamilyId = 'fam_' + sha256([repoId, String(opts.jobId || ''), delta.files.slice().sort().join(',')]).slice(0, 12);

    const record = {
      schema: 2,
      taskId,
      attemptId,
      parentAttemptId: opts.parentAttemptId || null,
      issueFamilyId,
      repoId,
      origin: opts.source || 'live-work-order',
      allowedUse: 'local-only',
      round: Number(opts.round) || 1,
      capturedAt: new Date().toISOString(),
      goal,
      initialFailure,
      rootCauseReset,
      baseCommit,
      files: delta.files,
      preimages,
      patch: privacy.clean ? delta.patch : '',
      patchSha256: patchHash16,
      provenance,
      checkReceipt: activeReceipt || null,
      verificationReason: !privacy.clean ? 'privacy-quarantined' : receiptCheck.reason,
      checks: verifiedChecks,
      verdict,
      trainingEligibility: !privacy.clean ? 'quarantined' : (verdict === 'passed' && receiptCheck.valid ? 'verified' : 'attempt-only'),
      quarantined: !privacy.clean,
      privacyHits: privacy.hits,
      privacyScanVersion: PRIVACY_SCAN_VERSION,
    };
    record.visiblePromptDigest = sha256([renderGroundedPrompt(record)]).slice(0, 16);
    const saved = commitRecordsTransaction(outDir, [record], { discovered: 1 });
    return { captured: saved.added > 0, attemptId, quarantined: record.quarantined, ...saved };
  } catch (error) {
    return { captured: false, reason: error && error.message ? error.message : 'capture-error' };
  }
}

export function captureLiveVerifiedFix(opts = {}) {
  // Never self-certify verified status: caller must supply a valid authoritative checkReceipt or verifyCommand.
  return captureLiveAttempt({ ...opts, verdict: 'passed' });
}

export function readTrainingStatus(outDir = resolveTrainingDataDir()) {
  const manifestPath = path.join(outDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return { exists: false, outDir, counts: { totalStoredRecords: 0, verifiedSftExported: 0, candidateSftExported: 0, dpoPairsExported: 0 } };
  }
  return { exists: true, outDir, ...JSON.parse(fs.readFileSync(manifestPath, 'utf8')) };
}

function parseHarvesterArgs(args = []) {
  const opts = { repos: [], maxCommits: DEFAULT_MAX_COMMITS, outDir: '', statusOnly: false, json: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--repos' && args[i + 1]) opts.repos.push(...String(args[++i]).split(',').map(s => s.trim()).filter(Boolean));
    else if (a === '--repo' && args[i + 1]) opts.repos.push(String(args[++i]).trim());
    else if (a === '--max-commits' && args[i + 1]) opts.maxCommits = Number(args[++i]) || DEFAULT_MAX_COMMITS;
    else if (a === '--out-dir' && args[i + 1]) opts.outDir = String(args[++i]);
    else if (a === '--status') opts.statusOnly = true;
    else if (a === '--json') opts.json = true;
  }
  return opts;
}

export function runHarvestTrainingCli(args = []) {
  const opts = parseHarvesterArgs(args);
  const outDir = resolveTrainingDataDir(opts.outDir);
  if (opts.statusOnly) {
    const status = readTrainingStatus(outDir);
    console.log(opts.json ? JSON.stringify(status) : JSON.stringify(status.counts || {}));
    return 0;
  }
  const repos = opts.repos.length ? opts.repos : [process.cwd()];
  const results = repos.map(r => harvestGitRepo(r, { maxCommits: opts.maxCommits, outDir }));
  const status = readTrainingStatus(outDir);
  if (opts.json) {
    console.log(JSON.stringify({ results, manifest: status }));
  } else {
    for (const r of results) {
      console.log(`${r.repoId || 'unknown'}: scanned=${r.scanned || 0} added=${r.added || 0}${r.error ? ' error=' + r.error : ''}`);
    }
    const c = status.counts || {};
    console.log(`Stored=${c.totalStoredRecords || 0} verifiedSft=${c.verifiedSftExported || 0} candidateSft=${c.candidateSftExported || 0} dpoPairs=${c.dpoPairsExported || 0} quarantinedPrivacy=${c.quarantinedPrivacy || 0}`);
  }
  return 0;
}
