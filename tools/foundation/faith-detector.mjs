import fs from 'node:fs';
import path from 'node:path';
import { loadReadLedger } from '../../hooks/lib/read-ledger.mjs';

// Deterministic Claim & Anti-Skimming Verifier (inspired by arXiv:2611.25760v2
// "FaithDetector" — 37.24% of real SWE reports contain unfaithful claims;
// deterministic verification against session tool receipts catches fabricated
// test-pass and file:line claims with zero extra model cost).

const TEST_PASS_CLAIM_RE = /\b(?:all\s+\d+\s+tests?\s+pass(?:ed|ing)?|tests?\s+(?:are\s+)?(?:passing|passed|green)|ci\s+(?:is\s+)?green|verified\s+passing|zero\s+failures?)\b/i;
const FILE_LINE_CLAIM_RE = /\b([A-Za-z0-9_./-]+\.(?:[cm]?[jt]sx?|py|go|rs|md|json)):(\d+)\b/g;

/**
 * Audit an assistant completion claim against the session's observed Read-Ledger
 * and post-last-edit command execution receipts.
 */
export function auditAssistantCompletionClaim({
  assistantText = '',
  sessionKey = '',
  cwd = process.cwd(),
  env = process.env,
} = {}) {
  const text = String(assistantText || '');
  if (!text.trim()) return { ok: true, findings: [] };

  const ledger = sessionKey ? loadReadLedger(sessionKey, env) : { files: {}, commands: [] };
  const findings = [];

  // 1. Check post-last-edit test/command pass claim integrity
  if (TEST_PASS_CLAIM_RE.test(text)) {
    const cmds = Array.isArray(ledger.commands) ? ledger.commands : [];
    const lastEditIdx = cmds.findLastIndex(c => c && c.isEdit === true);
    const postEditPassing = cmds
      .slice(lastEditIdx + 1)
      .filter(c => c && !c.isEdit && c.exitCode === 0);
    if (lastEditIdx >= 0 && postEditPassing.length === 0) {
      findings.push({
        code: 'unverified_test_pass_after_edit',
        severity: 'high',
        message: 'Reply claims tests pass, but zero passing command executions were recorded AFTER the last file edit in this session. Re-run the test command on the final saved code before claiming pass.',
      });
    }
  }

  // 2. Check cited file:line references exist and are within real file line bounds
  const seenRefs = new Set();
  FILE_LINE_CLAIM_RE.lastIndex = 0;
  let m;
  while ((m = FILE_LINE_CLAIM_RE.exec(text)) !== null) {
    const relFile = m[1];
    const lineNum = Number(m[2]);
    const refKey = `${relFile}:${lineNum}`;
    if (seenRefs.has(refKey)) continue;
    seenRefs.add(refKey);
    const abs = path.resolve(cwd, relFile);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
    const totalLines = fs.readFileSync(abs, 'utf8').split(/\r?\n/).length;
    if (lineNum < 1 || lineNum > totalLines) {
      findings.push({
        code: 'fabricated_line_citation',
        severity: 'high',
        file: relFile,
        citedLine: lineNum,
        actualLines: totalLines,
        message: `Cited ${relFile}:${lineNum}, but file only has ${totalLines} lines.`,
      });
    } else if (sessionKey) {
      const canonKey = (() => {
        try { return fs.realpathSync.native(abs).toLowerCase(); } catch { return abs.toLowerCase(); }
      })();
      if (!ledger.files[canonKey]) {
        findings.push({
          code: 'cited_unread_file',
          severity: 'medium',
          file: relFile,
          citedLine: lineNum,
          message: `Cited ${relFile}:${lineNum}, which was never read in this session's Read-Ledger.`,
        });
      }
    }
  }

  return {
    ok: findings.filter(f => f.severity === 'high').length === 0,
    findings,
  };
}
