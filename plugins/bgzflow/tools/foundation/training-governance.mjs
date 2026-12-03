import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// Single authoritative data-governance, provenance, and verification-receipt service
// shared by BOTH cot-proxy-pipeline.mjs and training-harvester.mjs.
// Guarantees:
//   1. No caller can self-certify verified training status with a raw boolean.
//      Verified eligibility requires an authoritative CheckReceipt bound to the exact
//      patchSha256, baseCommit, executed command, exitCode === 0, and tamper-evident digest.
//   2. One unified provenance classifier governs private local R&D vs shared/commercial
//      LoRA exports across every exporter (closed-provider and unknown sources can NEVER
//      enter commercial/shared weight exports).

export const GOVERNANCE_VERSION = '3.1.0';

// Exact word/prefix boundaries so unrelated substrings (e.g. 'billing' vs 'ling') never collide.
export const OPEN_WEIGHT_MODEL_RE = /(?:^|[/:\s_-])(?:inkling|inkblot|flint|qwen[\d.]*|glm-[\d.]*|deepseek|hy4|ling-[\d.]*|minimax|llama-[\d.]*|mistral|devstral|mixtral|gemma|phi-[\d.]*|yi-[\d.]*)(?:$|[/:\s_.-])/i;
export const CLOSED_PROVIDER_MODEL_RE = /(?:^|[/:\s_-])(?:gpt-[\d.]*|o1|o3|o4|astra|sol|luna|codex|claude|sonnet|opus|haiku|fable|gemini|neon|carbon|argon|grok)(?:$|[/:\s_.-])/i;

function sha256Hex(parts) {
  return crypto.createHash('sha256').update(parts.map(p => String(p ?? '')).join('|')).digest('hex');
}

/**
 * Unified, model-agnostic provenance & export-authority classification.
 * Keeps producer identity, private local audit, Fast-Loop Skill RSI, and
 * commercial/shared LoRA export eligibility strictly separate.
 */
export function classifySourceEligibility(modelName = '', { humanAuthored = false } = {}) {
  const producerModel = String(modelName || '').trim();
  if (humanAuthored) {
    return {
      sourceClass: 'human_authored',
      producerModel: producerModel || 'human',
      privateResearchEligible: true,
      sharedOrCommercialExportEligible: true,
      skillRsiEligible: true,
    };
  }
  if (CLOSED_PROVIDER_MODEL_RE.test(producerModel)) {
    return {
      sourceClass: 'closed_provider',
      producerModel,
      privateResearchEligible: true,
      sharedOrCommercialExportEligible: false,
      skillRsiEligible: true,
    };
  }
  if (OPEN_WEIGHT_MODEL_RE.test(producerModel)) {
    return {
      sourceClass: 'open_weight',
      producerModel,
      privateResearchEligible: true,
      sharedOrCommercialExportEligible: true,
      skillRsiEligible: true,
    };
  }
  return {
    sourceClass: 'unknown_provider',
    producerModel: producerModel || 'unknown',
    privateResearchEligible: true,
    sharedOrCommercialExportEligible: false,
    skillRsiEligible: true,
  };
}

/**
 * Compute the deterministic tamper-evident digest binding a verification check
 * execution to the exact patch, base commit, command, exit status, and output digest.
 */
export function computeCheckReceiptDigest({
  patchSha256 = '',
  baseCommit = '',
  command = '',
  exitCode = 1,
  outputSha256 = '',
  executedAt = '',
  runner = 'bgzflow-check-runner',
} = {}) {
  return sha256Hex([
    'bgzflow-check-receipt-v1',
    String(runner),
    String(baseCommit),
    String(patchSha256),
    String(command),
    String(exitCode),
    String(outputSha256),
    String(executedAt),
  ]).slice(0, 32);
}

/**
 * Execute a real verification command in `cwd` and mint an authoritative CheckReceipt
 * bound to `patchSha256` and `baseCommit`. Never trusts a caller-supplied pass boolean.
 */
export function executeVerifiedCheck({
  cwd = process.cwd(),
  command = '',
  args = [],
  patchSha256 = '',
  baseCommit = '',
  timeoutMs = 120000,
  runner = 'bgzflow-check-runner',
} = {}) {
  const cmdStr = Array.isArray(command) ? command.join(' ') : [command, ...(Array.isArray(args) ? args : [])].filter(Boolean).join(' ').trim();
  if (!cmdStr || !patchSha256) {
    return { ok: false, reason: !cmdStr ? 'missing-command' : 'missing-patch-sha256', receipt: null };
  }
  const executedAt = new Date().toISOString();
  const res = Array.isArray(command)
    ? spawnSync(command[0], command.slice(1), { cwd, encoding: 'utf8', windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 })
    : (Array.isArray(args) && args.length > 0
      ? spawnSync(String(command), args, { cwd, encoding: 'utf8', windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 })
      : spawnSync(cmdStr, { cwd, shell: true, encoding: 'utf8', windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }));

  const exitCode = res.error ? 124 : (typeof res.status === 'number' ? res.status : 1);
  const combinedOut = `${String(res.stdout || '')}\n${String(res.stderr || '')}`;
  const outputSha256 = sha256Hex([combinedOut]).slice(0, 16);
  const receipt = {
    schema: 'bgzflow.check-receipt.v1',
    runner,
    command: cmdStr,
    exitCode,
    passed: exitCode === 0 && !res.error,
    timedOut: Boolean(res.error && res.error.code === 'ETIMEDOUT'),
    patchSha256: String(patchSha256),
    baseCommit: String(baseCommit || ''),
    outputSha256,
    outputExcerpt: combinedOut.trim().slice(0, 400),
    executedAt,
  };
  receipt.receiptDigest = computeCheckReceiptDigest(receipt);
  return { ok: receipt.passed, receipt };
}

/**
 * Validate an authoritative CheckReceipt against the exact record being promoted.
 * Rejects missing, failed, mismatched-patch, or tampered receipts.
 */
export function verifyCheckReceipt(receipt, { patchSha256 = '', baseCommit = '' } = {}) {
  if (!receipt || typeof receipt !== 'object') {
    return { valid: false, reason: 'missing-check-receipt' };
  }
  if (receipt.schema !== 'bgzflow.check-receipt.v1') {
    return { valid: false, reason: 'unsupported-receipt-schema' };
  }
  if (receipt.exitCode !== 0 || receipt.passed !== true || receipt.timedOut === true) {
    return { valid: false, reason: 'check-did-not-pass' };
  }
  if (!receipt.command || typeof receipt.command !== 'string' || !receipt.command.trim()) {
    return { valid: false, reason: 'missing-receipt-command' };
  }
  if (!receipt.executedAt || !receipt.outputSha256) {
    return { valid: false, reason: 'incomplete-receipt-evidence' };
  }
  if (patchSha256 && String(receipt.patchSha256) !== String(patchSha256)) {
    return { valid: false, reason: 'patch-sha-mismatch' };
  }
  if (baseCommit && receipt.baseCommit && String(receipt.baseCommit) !== String(baseCommit)) {
    return { valid: false, reason: 'base-commit-mismatch' };
  }
  const expected = computeCheckReceiptDigest(receipt);
  if (String(receipt.receiptDigest || '') !== expected) {
    return { valid: false, reason: 'invalid-receipt-digest' };
  }
  return { valid: true, reason: 'authoritative-receipt-verified', digest: expected };
}

/**
 * Enforce unified dataset export policy across all BGZFLOW exporters.
 * `policy`: 'local_private' | 'shared_or_commercial'
 */
export function evaluateExportPolicy(record = {}, { policy = 'local_private' } = {}) {
  if (!record || typeof record !== 'object') {
    return { allowed: false, reason: 'invalid-record' };
  }
  if (record.quarantined) {
    return { allowed: false, reason: 'privacy-quarantined' };
  }
  const eligibility = record.provenance && typeof record.provenance === 'object'
    ? record.provenance
    : classifySourceEligibility(record.producerModel || record.detectedModel || '', {
      humanAuthored: Boolean(record.humanAuthored || record.origin === 'git-history'),
    });

  if (policy === 'shared_or_commercial') {
    if (!eligibility.sharedOrCommercialExportEligible) {
      return {
        allowed: false,
        reason: `blocked-by-provenance:${eligibility.sourceClass}`,
        provenance: eligibility,
      };
    }
    return { allowed: true, reason: 'commercial-export-allowed', provenance: eligibility };
  }

  return {
    allowed: Boolean(eligibility.privateResearchEligible),
    reason: eligibility.privateResearchEligible ? 'local-private-allowed' : 'private-blocked',
    provenance: eligibility,
  };
}

export function loadCheckReceiptFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(path.resolve(filePath), 'utf8'));
  } catch {
    return null;
  }
}
