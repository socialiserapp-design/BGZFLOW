import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifySourceEligibility,
  validateOpenCotProxySummary,
  preserveApiSummaryChunks,
  normalizeExecutableAction,
  parseEpisodeFromLines,
} from '../cot-proxy-pipeline.mjs';

test('classifySourceEligibility enforces strict word-boundary open vs closed vs human provenance', () => {
  const closedBilling = classifySourceEligibility('closed-billing-model-v1');
  assert.equal(closedBilling.sourceClass, 'unknown_provider');
  assert.equal(closedBilling.sharedOrCommercialExportEligible, false);

  const openQwen = classifySourceEligibility('qwen3.8-flash-next');
  assert.equal(openQwen.sourceClass, 'open_weight');
  assert.equal(openQwen.sharedOrCommercialExportEligible, true);

  const closedClaude = classifySourceEligibility('claude-opus-5.5');
  assert.equal(closedClaude.sourceClass, 'closed_provider');
  assert.equal(closedClaude.sharedOrCommercialExportEligible, false);
  assert.equal(closedClaude.skillRsiEligible, true);

  const human = classifySourceEligibility('founder', { humanAuthored: true });
  assert.equal(human.sourceClass, 'human_authored');
  assert.equal(human.sharedOrCommercialExportEligible, true);
});

test('validateOpenCotProxySummary enforces exact arXiv:2611.33148 Appendix A bounds', () => {
  const ok = validateOpenCotProxySummary(
    'Inspected the timeout guard in api.mjs. Updated retry backoff to fail fast.',
    'Let me inspect api.mjs to check why timeout retries hang indefinitely and then adjust the retry backoff so failures return cleanly without spinning.'
  );
  assert.equal(ok.ok, true);
  assert.equal(validateOpenCotProxySummary('n/a').ok, false);
  assert.equal(validateOpenCotProxySummary('```js\nconst x = 1;\n```').ok, false);
  assert.equal(validateOpenCotProxySummary('- item 1\n- item 2').ok, false);
  assert.equal(validateOpenCotProxySummary('<think>leaked</think>').ok, false);
  assert.equal(validateOpenCotProxySummary('Sentence one. Sentence two. Sentence three.').ok, false);
  assert.equal(validateOpenCotProxySummary('Longer summary than original thought text here.', 'Short thought.').ok, false);
});

test('preserveApiSummaryChunks rejects control tokens and secrets while preserving clean chunks', () => {
  const clean = preserveApiSummaryChunks(['Checked parser edge cases.', 'Prepared targeted test update.']);
  assert.equal(clean.ok, true);
  assert.match(clean.summary, /Checked parser edge cases/);

  const fakeKey = ['sk', 'proj', 'abcdefghijklmnopqrstuvwxyz123456'].join('-');
  const leaked = preserveApiSummaryChunks([`Used key ${fakeKey} to test`]);
  assert.equal(leaked.ok, false);
  assert.equal(leaked.reason, 'privacy-quarantined');

  const ctrl = preserveApiSummaryChunks(['<think>hidden</think>']);
  assert.equal(ctrl.ok, false);
  assert.equal(ctrl.reason, 'control-token');
});

test('normalizeExecutableAction maps provider tool calls into canonical vocabulary', () => {
  const readAct = normalizeExecutableAction({ provider: 'claude', rawName: 'Read', rawInput: { file_path: 'src/a.js' } });
  assert.equal(readAct.ok, true);
  assert.equal(readAct.action.op, 'file.read');

  const bad = normalizeExecutableAction({ provider: 'codex', rawName: 'exec', rawInput: 'not-json-prose' });
  assert.equal(bad.ok, false);
});

test('parseEpisodeFromLines joins Codex call_id pairs and defaults outcomeStatus to unverified_session', () => {
  const lines = [
    JSON.stringify({ type: 'turn_context', payload: { model: 'qwen3.8-flash-next' } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Fix off-by-one bug in parser.mjs' }] } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'function_call', call_id: 'c1', name: 'read_file', arguments: JSON.stringify({ file_path: 'parser.mjs' }) } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: 'export const n = 1;' } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Inspected parser.mjs.' }] } }),
  ];
  const ep = parseEpisodeFromLines(lines, { source: 'codex', sessionId: 'sess_1' });
  assert.equal(ep.ok, true);
  assert.equal(ep.outcomeStatus, 'unverified_session');
  assert.equal(ep.completeAccounting, true);
  assert.equal(ep.joinedCalls, 1);
  assert.equal(ep.eligibility.sourceClass, 'open_weight');
});
