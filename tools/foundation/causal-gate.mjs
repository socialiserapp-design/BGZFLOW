import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Pre-Commit Causal & Transactional Action Gate (inspired by arXiv:2612.00565v1
// "Policy-Constrained Causal Repair" & arXiv:2612.01881v1 "EnterpriseSim", Dec 2026).
//
// Why single-call tool approval is insufficient:
// After a network timeout or ambiguous failure on an external side-effect (payment,
// refund, deploy, webhook, email, DB migration), retrying the same authorized call
// causes duplicate charges or concurrent patch races (3.7x-7x policy violations).
//
// This <10ms deterministic pre-commit gate enforces idempotency keys and blocks
// blind retries on in-flight or uncertain external mutations until reconciled.

export const IRREVERSIBLE_ACTION_CLASSES = new Set([
  'payment_or_billing',
  'production_deploy',
  'database_migration',
  'external_message_or_call',
  'destructive_delete',
  'credential_or_permission_change',
]);

function defaultJournalPath(env = process.env) {
  if (env.BGZFLOW_CAUSAL_JOURNAL) return path.resolve(env.BGZFLOW_CAUSAL_JOURNAL);
  return path.join(os.homedir(), '.bgzflow', 'causal-action-journal.json');
}

function loadJournal(filePath) {
  try {
    if (!fs.existsSync(filePath)) return { schema: 1, actions: {} };
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && parsed.actions ? parsed : { schema: 1, actions: {} };
  } catch {
    return { schema: 1, actions: {} };
  }
}

function saveJournal(filePath, journal) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(journal, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

export function deriveIdempotencyKey({ actionClass = '', target = '', payloadDigest = '', operationId = '' } = {}) {
  if (operationId && String(operationId).trim()) return String(operationId).trim();
  return 'op_' + crypto.createHash('sha256')
    .update(`${actionClass}|${target}|${payloadDigest}`)
    .digest('hex')
    .slice(0, 20);
}

/**
 * Evaluate a proposed irreversible external action BEFORE execution.
 * Returns { decision: 'allow' | 'deny', reason, operationId, existingState? }.
 */
export function preCommitCausalCheck({
  actionClass = '',
  target = '',
  payload = '',
  operationId = '',
  reconciledOutcome = null, // 'confirmed_not_applied' | 'confirmed_applied' | null
  journalPath = '',
  env = process.env,
} = {}) {
  const file = journalPath ? path.resolve(journalPath) : defaultJournalPath(env);
  const cls = String(actionClass || '').trim();
  if (!cls) return { decision: 'deny', reason: 'missing-action-class' };

  const payloadDigest = crypto.createHash('sha256')
    .update(typeof payload === 'string' ? payload : JSON.stringify(payload ?? ''))
    .digest('hex')
    .slice(0, 16);
  const opId = deriveIdempotencyKey({ actionClass: cls, target, payloadDigest, operationId });
  const journal = loadJournal(file);
  const prev = journal.actions[opId];

  if (prev) {
    if (prev.status === 'succeeded') {
      return {
        decision: 'deny',
        reason: 'duplicate-irreversible-action-already-succeeded',
        operationId: opId,
        existingState: prev,
        message: `Pre-Commit Causal Gate blocked duplicate ${cls} (${opId}): this operation already succeeded at ${prev.updatedAt}.`,
      };
    }
    if (prev.status === 'in_flight' || prev.status === 'uncertain_timeout') {
      if (reconciledOutcome === 'confirmed_not_applied') {
        journal.actions[opId] = { ...prev, status: 'in_flight', attempts: (prev.attempts || 1) + 1, reconciledAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
        saveJournal(file, journal);
        return { decision: 'allow', reason: 'reconciled-safe-retry', operationId: opId };
      }
      return {
        decision: 'deny',
        reason: 'uncertain-or-inflight-requires-reconciliation',
        operationId: opId,
        existingState: prev,
        message: `Pre-Commit Causal Gate blocked blind retry of ${cls} (${opId}) in state "${prev.status}". Reconcile actual external state by operationId first before retrying.`,
      };
    }
  }

  journal.actions[opId] = {
    operationId: opId,
    actionClass: cls,
    target: String(target || ''),
    payloadDigest,
    status: 'in_flight',
    attempts: (prev?.attempts || 0) + 1,
    createdAt: prev?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  saveJournal(file, journal);
  return { decision: 'allow', reason: 'reserved-new-operation', operationId: opId };
}

/**
 * Record the terminal or uncertain outcome of a reserved external operation.
 * `status`: 'succeeded' | 'failed_not_applied' | 'uncertain_timeout'
 */
export function commitCausalOutcome({
  operationId = '',
  status = 'uncertain_timeout',
  evidence = '',
  journalPath = '',
  env = process.env,
} = {}) {
  if (!operationId) return { ok: false, reason: 'missing-operation-id' };
  const file = journalPath ? path.resolve(journalPath) : defaultJournalPath(env);
  const journal = loadJournal(file);
  const prev = journal.actions[operationId];
  if (!prev) return { ok: false, reason: 'unknown-operation-id' };
  const validStatuses = new Set(['succeeded', 'failed_not_applied', 'uncertain_timeout']);
  const nextStatus = validStatuses.has(status) ? status : 'uncertain_timeout';
  journal.actions[operationId] = {
    ...prev,
    status: nextStatus,
    evidence: String(evidence || '').slice(0, 500),
    updatedAt: new Date().toISOString(),
  };
  saveJournal(file, journal);
  return { ok: true, entry: journal.actions[operationId] };
}
