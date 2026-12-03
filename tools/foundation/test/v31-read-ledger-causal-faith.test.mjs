import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspectMechanicalSafety } from '../../../hooks/mechanical-safety.mjs';
import { readLedgerSessionKey, recordObservedRead, recordObservedExecution } from '../../../hooks/lib/read-ledger.mjs';
import { findOneHopBlastRadius, renderBlastRadiusHint } from '../ast-blast-radius.mjs';
import { recordEscalatedDefect, listEscalatedDefects } from '../escalate-defect.mjs';
import { classifyHarnessTier, resolveHarnessProfile } from '../tier-harness.mjs';
import { preCommitCausalCheck, commitCausalOutcome } from '../causal-gate.mjs';
import { auditAssistantCompletionClaim } from '../faith-detector.mjs';
import { handleAgyFoundation, mapAgyInput } from '../../../hooks/foundation-agy.mjs';
import { postToolUseCapturesReads } from '../../../hooks/lib/read-ledger.mjs';

test('Read-Before-Edit hook blocks blind edits in a live session and allows editing after observed read', t => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'bgz-rbe-'));
  const ledgerDir = path.join(dir, '.ledger');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const target = path.join(dir, 'service.mjs');
  const caller = path.join(dir, 'caller.mjs');
  fs.writeFileSync(target, 'export function charge(cents) { return cents; }\n');
  fs.writeFileSync(caller, "import { charge } from './service.mjs';\nexport const run = () => charge(100);\n");

  const env = { ...process.env, BGZFLOW_READ_LEDGER_DIR: ledgerDir, BGZFLOW_LOOP_GUARD: 'off' };
  const baseSession = { session_id: 'live-sess-1', cwd: dir };

  // 1. Blind edit without prior read MUST be denied AND surface unread 1-hop caller
  const blocked = inspectMechanicalSafety({
    ...baseSession,
    hook_event_name: 'PreToolUse',
    tool_name: 'Edit',
    tool_input: { file_path: target, old_string: 'return cents;', new_string: 'return cents * 2;' },
  }, { env, skipGodFileGuard: true });
  assert.equal(blocked.hookSpecificOutput?.permissionDecision, 'deny');
  assert.match(blocked.hookSpecificOutput.permissionDecisionReason, /Read-Before-Edit gate blocked/);
  assert.match(blocked.hookSpecificOutput.permissionDecisionReason, /caller\.mjs/);

  // 2. Record observed PostToolUse Read
  inspectMechanicalSafety({
    ...baseSession,
    hook_event_name: 'PostToolUse',
    tool_name: 'Read',
    tool_input: { file_path: target },
  }, { env });

  // 3. Same edit now passes cleanly
  const allowed = inspectMechanicalSafety({
    ...baseSession,
    hook_event_name: 'PreToolUse',
    tool_name: 'Edit',
    tool_input: { file_path: target, old_string: 'return cents;', new_string: 'return cents * 2;' },
  }, { env, skipGodFileGuard: true });
  assert.equal(allowed.hookSpecificOutput?.permissionDecision, undefined);

  // 4. If file drifts on disk externally, edit is blocked again until re-read
  fs.writeFileSync(target, 'export function charge(cents) { return cents + 1; }\n');
  const drifted = inspectMechanicalSafety({
    ...baseSession,
    hook_event_name: 'PreToolUse',
    tool_name: 'Edit',
    tool_input: { file_path: target, old_string: 'return cents + 1;', new_string: 'return cents * 2;' },
  }, { env, skipGodFileGuard: true });
  assert.equal(drifted.hookSpecificOutput?.permissionDecision, 'deny');
  assert.match(drifted.hookSpecificOutput.permissionDecisionReason, /changed on disk/);
});

test('ast-blast-radius finds 1-hop callers and exported symbols deterministically', t => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'bgz-ast-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'auth.mjs'), 'export function verifyJwtToken(tok) { return Boolean(tok); }\n');
  fs.writeFileSync(path.join(dir, 'api.mjs'), "import { verifyJwtToken } from './auth.mjs';\nverifyJwtToken('x');\n");
  const radius = findOneHopBlastRadius('auth.mjs', { rootDir: dir });
  assert.ok(radius.symbols.some(s => s.name === 'verifyJwtToken'));
  assert.ok(radius.callers.some(c => c.file === 'api.mjs'));
  const hint = renderBlastRadiusHint(radius);
  assert.match(hint, /api\.mjs/);
  assert.match(hint, /verifyJwtToken/);
});

test('escalate-defect records structured defect reports without faking passes', t => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'bgz-def-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const res = recordEscalatedDefect({
    projectRoot: dir,
    defectClass: 'broken_locked_test',
    summary: 'Locked test asserts deprecated port 3000 while config binds 4000.',
    affectedFiles: ['tests/server.test.mjs'],
  });
  assert.equal(res.ok, true);
  const all = listEscalatedDefects(dir);
  assert.equal(all.length, 1);
  assert.equal(all[0].defectClass, 'broken_locked_test');
});

test('tier-harness adapts between FreeHand frontier mode and scaffolded local worker mode', () => {
  assert.equal(classifyHarnessTier('claude-opus-5.5'), 'frontier');
  assert.equal(classifyHarnessTier('gpt-6.2-astra'), 'frontier');
  assert.equal(classifyHarnessTier('qwen3.8-flash-next'), 'scaffolded');
  assert.equal(classifyHarnessTier('deepseek-v4.1-flash'), 'scaffolded');

  const frontier = resolveHarnessProfile({ modelName: 'claude-opus-5.5', contextUsedPct: 42, timeBudgetSec: 300 });
  assert.equal(frontier.mode, 'freehand_minimal');
  assert.equal(frontier.injectVerboseWorkflowSteps, false);
  assert.equal(frontier.enforceMechanicalReadBeforeEdit, true);
  assert.match(frontier.systemPreamble, /ctx=42%/);

  const local = resolveHarnessProfile({ modelName: 'inkling-2-mini' });
  assert.equal(local.mode, 'structured_work_order');
  assert.equal(local.injectVerboseWorkflowSteps, true);
});

test('preCommitCausalCheck blocks duplicate charges and un-reconciled timeout retries', t => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'bgz-causal-'));
  const journal = path.join(dir, 'journal.json');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const first = preCommitCausalCheck({
    actionClass: 'payment_or_billing',
    target: 'stripe:charge:ord_42',
    payload: { cents: 2900 },
    journalPath: journal,
  });
  assert.equal(first.decision, 'allow');

  // Simulate ambiguous network timeout
  commitCausalOutcome({ operationId: first.operationId, status: 'uncertain_timeout', journalPath: journal });

  // Blind retry MUST be denied!
  const blindRetry = preCommitCausalCheck({
    actionClass: 'payment_or_billing',
    target: 'stripe:charge:ord_42',
    payload: { cents: 2900 },
    journalPath: journal,
  });
  assert.equal(blindRetry.decision, 'deny');
  assert.equal(blindRetry.reason, 'uncertain-or-inflight-requires-reconciliation');

  // Reconciled retry (confirmed_not_applied) is allowed, then marked succeeded
  const safeRetry = preCommitCausalCheck({
    actionClass: 'payment_or_billing',
    target: 'stripe:charge:ord_42',
    payload: { cents: 2900 },
    reconciledOutcome: 'confirmed_not_applied',
    journalPath: journal,
  });
  assert.equal(safeRetry.decision, 'allow');
  commitCausalOutcome({ operationId: safeRetry.operationId, status: 'succeeded', journalPath: journal });

  // Subsequent duplicate charge MUST be denied
  const dup = preCommitCausalCheck({
    actionClass: 'payment_or_billing',
    target: 'stripe:charge:ord_42',
    payload: { cents: 2900 },
    journalPath: journal,
  });
  assert.equal(dup.decision, 'deny');
  assert.equal(dup.reason, 'duplicate-irreversible-action-already-succeeded');
});

test('faith-detector catches unverified post-edit test-pass claims and fabricated file:line citations', t => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'bgz-faith-'));
  const ledgerDir = path.join(dir, '.ledger');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'app.mjs');
  fs.writeFileSync(file, 'export const a = 1;\nexport const b = 2;\n');

  const env = { ...process.env, BGZFLOW_READ_LEDGER_DIR: ledgerDir };
  const sk = readLedgerSessionKey({ session_id: 'faith-sess' });
  recordObservedRead(sk, { filePath: file, cwd: dir, env });
  recordObservedExecution(sk, { isEdit: true, filePath: file, exitCode: 0, env });

  // Claiming tests pass right after an edit with NO post-edit test run + fake line 999
  const bad = auditAssistantCompletionClaim({
    assistantText: 'All 12 tests pass after fixing app.mjs:999.',
    sessionKey: sk,
    cwd: dir,
    env,
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.findings.some(f => f.code === 'unverified_test_pass_after_edit'));
  assert.ok(bad.findings.some(f => f.code === 'fabricated_line_citation'));

  // After a real post-edit passing test run and valid line citation -> passes cleanly
  recordObservedExecution(sk, { isEdit: false, command: 'node --test', exitCode: 0, env });
  const good = auditAssistantCompletionClaim({
    assistantText: 'All 12 tests pass after fixing app.mjs:2.',
    sessionKey: sk,
    cwd: dir,
    env,
  });
  assert.equal(good.ok, true);
});

test('Antigravity PostToolUse read_file unlocks PreToolUse edit_file end-to-end and supports stringified args', async t => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'bgz-agy-rbe-'));
  const ledgerDir = path.join(dir, '.ledger');
  const storeDir = path.join(dir, '.store');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const target = path.join(dir, 'picker.mjs');
  fs.writeFileSync(target, 'export const pick = () => "old";\n');
  const env = { ...process.env, BGZFLOW_READ_LEDGER_DIR: ledgerDir, BGZFLOW_LOOP_GUARD: 'off' };
  const opts = { env, storageRoot: storeDir, route: false, skipGodFileGuard: true };
  const conv = { conversationId: 'agy-skill-picker', workspacePaths: [dir] };

  const blind = await handleAgyFoundation({
    ...conv,
    toolCall: { name: 'edit_file', args: { Path: target, Target: '"old"', Replacement: '"new"' } },
  }, 'PreToolUse', opts);
  assert.equal(blind.decision, 'deny');

  // Real Antigravity wire format can pass stringified JSON args
  await handleAgyFoundation({
    ...conv,
    toolCall: { name: 'read_file', args: JSON.stringify({ Path: target }) },
  }, 'PostToolUse', opts);

  const allowed = await handleAgyFoundation({
    ...conv,
    toolCall: { name: 'edit_file', args: { Path: target, Target: '"old"', Replacement: '"new"' } },
  }, 'PreToolUse', opts);
  assert.equal(allowed.decision, 'allow');

  const mapped = mapAgyInput({ ...conv, toolCall: { name: 'read_text_file', args: JSON.stringify({ path: target }) } }, 'PostToolUse');
  assert.equal(mapped.tool_name, 'Read');
  assert.equal(mapped.tool_input.file_path, target);

  const nsMapped = mapAgyInput({ ...conv, toolCall: { name: 'default_api:read_file', args: { Path: target } } }, 'PostToolUse');
  assert.equal(nsMapped.tool_name, 'Read');
  assert.equal(nsMapped.tool_input.file_path, target);
});

test('Read-Before-Edit self-checks hooks.json and fails open when PostToolUse omits Read/read_file (no ink-pad lockout)', t => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'bgz-inkpad-'));
  const fakePlugin = path.join(dir, 'plugin');
  fs.mkdirSync(path.join(fakePlugin, 'hooks'), { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Stale Claude/Codex hooks.json missing Read & read_file
  fs.writeFileSync(path.join(fakePlugin, 'hooks', 'hooks.json'), JSON.stringify({
    hooks: { PostToolUse: [{ matcher: '^(?:Bash|Write|Edit)$', hooks: [] }] },
  }));
  assert.equal(postToolUseCapturesReads(fakePlugin), false);

  // Fixed Claude/Codex hooks.json matching Read & read_file
  fs.writeFileSync(path.join(fakePlugin, 'hooks', 'hooks.json'), JSON.stringify({
    hooks: { PostToolUse: [{ matcher: '^(?:Read|read_file|view_file|Bash|Write|Edit)$', hooks: [] }] },
  }));
  assert.equal(postToolUseCapturesReads(fakePlugin), true);

  // Antigravity root hooks.json missing read_file
  const fakeAgy = path.join(dir, 'agy');
  fs.mkdirSync(fakeAgy, { recursive: true });
  fs.writeFileSync(path.join(fakeAgy, 'hooks.json'), JSON.stringify({
    'bgzflow-foundation': { PostToolUse: [{ matcher: '^(?:run_command|edit_file)$', hooks: [] }] },
  }));
  assert.equal(postToolUseCapturesReads(fakeAgy), false);

  // When pointed at stale plugin root, PreToolUse Edit fails open instead of locking out workers
  const target = path.join(dir, 'app.mjs');
  fs.writeFileSync(target, 'export const a = 1;\n');
  const res = inspectMechanicalSafety({
    session_id: 'inkpad-sess',
    cwd: dir,
    hook_event_name: 'PreToolUse',
    tool_name: 'Edit',
    tool_input: { file_path: target, old_string: '1', new_string: '2' },
  }, { env: { ...process.env, BGZFLOW_READ_LEDGER_DIR: path.join(dir, '.ledger'), BGZFLOW_LOOP_GUARD: 'off' }, pluginRoot: fakeAgy, skipGodFileGuard: true });
  assert.equal(res.hookSpecificOutput?.permissionDecision, undefined);
});

test('shell read command (cat/Get-Content) records target file in Read-Ledger for subsequent Edit', t => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'bgz-shell-read-'));
  const ledgerDir = path.join(dir, '.ledger');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const target = path.join(dir, 'config.mjs');
  fs.writeFileSync(target, 'export const mode = "a";\n');
  const env = { ...process.env, BGZFLOW_READ_LEDGER_DIR: ledgerDir, BGZFLOW_LOOP_GUARD: 'off' };
  const base = { session_id: 'shell-read-sess', cwd: dir };

  inspectMechanicalSafety({
    ...base,
    hook_event_name: 'PostToolUse',
    tool_name: 'Bash',
    tool_input: { command: 'cat config.mjs' },
    tool_response: { exit_code: 0 },
  }, { env });

  const res = inspectMechanicalSafety({
    ...base,
    hook_event_name: 'PreToolUse',
    tool_name: 'Edit',
    tool_input: { file_path: target, old_string: '"a"', new_string: '"b"' },
  }, { env, skipGodFileGuard: true });
  assert.equal(res.hookSpecificOutput?.permissionDecision, undefined);
});
