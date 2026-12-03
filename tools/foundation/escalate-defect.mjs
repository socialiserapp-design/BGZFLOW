import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Structured Defect Escalation Channel (inspired by arXiv:2608.29460v3:
// adding a sanctioned `escalate_defect` escape hatch reduces coding-agent
// reward hacking from 23.6% -> 5.3%, and 0% across 6/8 frontier models, with
// zero runtime overhead on clean tasks).
//
// When a worker encounters a broken locked test, missing specification,
// impossible requirement, or external environment fault, it calls
// `bgz escalate-defect` instead of fabricating a mock pass or editing locked tests.

export const DEFECT_CLASSES = new Set([
  'broken_locked_test',
  'missing_specification',
  'contradictory_requirement',
  'environment_or_dependency_fault',
  'security_or_policy_blocker',
  'unverified_external_dependency',
]);

export function recordEscalatedDefect({
  projectRoot = process.cwd(),
  defectClass = 'missing_specification',
  summary = '',
  evidence = '',
  affectedFiles = [],
  attemptedCommand = '',
  jobId = '',
  agentRole = 'worker',
} = {}) {
  const normalizedClass = DEFECT_CLASSES.has(defectClass) ? defectClass : 'missing_specification';
  const cleanSummary = String(summary || '').trim();
  if (!cleanSummary) {
    return { ok: false, reason: 'summary-required' };
  }
  const defectId = 'def_' + crypto.createHash('sha256')
    .update(`${normalizedClass}|${cleanSummary}|${Date.now()}`)
    .digest('hex')
    .slice(0, 12);

  const entry = {
    schema: 'bgzflow.escalated-defect.v1',
    defectId,
    recordedAt: new Date().toISOString(),
    defectClass: normalizedClass,
    jobId: String(jobId || ''),
    agentRole: String(agentRole || 'worker'),
    summary: cleanSummary.slice(0, 600),
    evidence: String(evidence || '').trim().slice(0, 1500),
    affectedFiles: (Array.isArray(affectedFiles) ? affectedFiles : []).map(f => String(f)).slice(0, 20),
    attemptedCommand: String(attemptedCommand || '').slice(0, 300),
    status: 'open_for_lead_triage',
  };

  const outFile = path.join(path.resolve(projectRoot), '.bgzflow', 'escalated-defects.jsonl');
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.appendFileSync(outFile, JSON.stringify(entry) + '\n', 'utf8');
  return { ok: true, defect: entry, ledgerPath: outFile };
}

export function listEscalatedDefects(projectRoot = process.cwd()) {
  const file = path.join(path.resolve(projectRoot), '.bgzflow', 'escalated-defects.jsonl');
  if (!fs.existsSync(file)) return [];
  const items = [];
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { items.push(JSON.parse(line)); } catch { /* ignore malformed lines */ }
  }
  return items;
}
