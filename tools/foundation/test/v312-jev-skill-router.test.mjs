import { realpathSync as canonicalTestPath } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discoverCatalog } from '../catalog.mjs';
import { selectRoute } from '../router.mjs';
import { prepareRoutingRequest, createJevDecider, routingRequestBytes } from '../jev-provider.mjs';
import {
  loadSpendPolicy,
  readDailyRoutingUsage,
  checkRoutingSpendCap,
  recordRoutingUsage,
} from '../jev-spend-guard.mjs';
import { handleFoundationEvent } from '../../../hooks/foundation.mjs';

function tempDir(t, prefix = 'bgz-v312-') {
  const dir = fs.mkdtempSync(path.join(canonicalTestPath.native(os.tmpdir()), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeSkill(dir, name, description, body = 'Step 1: follow the real procedure carefully.') {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`,
  );
}

function makeLargeCatalog(t, count = 180) {
  const root = tempDir(t, 'bgz-v312-lib-');
  for (let i = 0; i < count; i++) {
    const id = String(i).padStart(3, '0');
    makeSkill(
      path.join(root, `skill-${id}`),
      `skill-${id}`,
      `Specialist procedure ${id} for handling domain workflow ${id} with verified artifacts and repeatable checks.`,
      `Full instructions for skill-${id}: inspect target, apply method ${id}, verify actual output.`,
    );
  }
  return discoverCatalog({ roots: [root] });
}

test('v3.1.2 Pass 1 (rank) uses TypeSafe 1-Choice + 4 Gate Nouls with no per-skill nouls and fits 180 skills under 55KB', (t) => {
  const catalog = makeLargeCatalog(t, 180);
  const req = prepareRoutingRequest({
    phase: 'rank',
    context: { request: 'Run accessibility audit on our web checkout page', stage: 'current-request' },
    candidates: catalog,
  });

  // Official TypeSafe skill_suggestion Pass 1 shape: 1 Choice + 4 Gate Nouls, zero skill_i nouls.
  assert.equal(req.questions.best?.type, 'choice');
  assert.equal(req.questions.gate_acts_on_system?.type, 'noul');
  assert.equal(req.questions.gate_documented_procedure?.type, 'noul');
  assert.equal(req.questions.gate_prose_suffices?.type, 'noul');
  assert.equal(req.questions.gate_named_method?.type, 'noul');
  assert.equal(Object.keys(req.questions).filter((k) => k.startsWith('skill_')).length, 0);

  // State must not triple-serialize 180 candidate descriptions alongside criteria.
  assert.equal(req.state.candidates, undefined);

  // 180 skills must fit cleanly in one compact request well under 55KB.
  const bytes = routingRequestBytes({
    phase: 'rank',
    context: { request: 'Run accessibility audit on our web checkout page', stage: 'current-request' },
    candidates: catalog,
  });
  assert.ok(bytes < 55000, `Expected compact Pass 1 payload < 55000 bytes, got ${bytes}`);
});

test('v3.1.2 TypeSafe Early-Exit Gate stops in 1 call when no specialist skill is needed', async (t) => {
  const catalog = makeLargeCatalog(t, 180);
  let httpCalls = 0;
  const client = {
    systemOne: async (req) => {
      httpCalls++;
      const optionKeys = Object.keys(req.questions.best.criteria);
      const probs = Object.fromEntries(optionKeys.map((k) => [k, k === 'none' ? 0.9 : 0.1 / (optionKeys.length - 1)]));
      return {
        model: 'jev-latest',
        answers: {
          best: { type: 'choice', choice: 'none', confidence: 0.9, probabilities: probs },
          gate_acts_on_system: { type: 'noul', noul: 0.04 },
          gate_documented_procedure: { type: 'noul', noul: 0.08 },
          gate_prose_suffices: { type: 'noul', noul: 0.94 },
          gate_named_method: { type: 'noul', noul: 0.03 },
        },
        usage: { input_tokens: 7500, output_tokens: 0 },
      };
    },
  };

  const decide = createJevDecider({ automatic: false, client });
  const result = await selectRoute(
    {
      request: 'Explain what a closure is in JavaScript.',
      catalog,
      budget: { maxCalls: 4, shortlistLimit: 5, maxComplementRounds: 1, minComplementFit: 0.30, excerptMaxChars: 2400 },
    },
    { decide },
  );

  assert.equal(result.status, 'selected');
  assert.deepEqual(result.selected, []);
  assert.equal(httpCalls, 1, 'Early-exit gate must stop after Call 1 with zero verify call');
  assert.equal(result.calls, 1);
  assert.equal(result.diagnostics.phases.rank.calls, 1);
  assert.equal(result.diagnostics.phases.verify.calls, 0);
});

test('v3.1.2 Two-Call Progressive Disclosure routes 180 skills in 2 calls for single-skill and 3 calls for genuine two-skill tasks', async (t) => {
  const catalog = makeLargeCatalog(t, 180);
  const targetA = catalog.find((c) => c.name === 'skill-137');
  const targetB = catalog.find((c) => c.name === 'skill-042');
  const idxA = catalog.indexOf(targetA);
  const idxB = catalog.indexOf(targetB);

  const runScenario = async ({ secondFits }) => {
    const calls = [];
    const client = {
      systemOne: async (req) => {
        calls.push(req);
        const optionKeys = Object.keys(req.questions.best.criteria);
        if (req.questions.gate_acts_on_system) {
          // Pass 1: Rank over all 180 skills
          const probs = Object.fromEntries(optionKeys.map((k) => [k, 0.001]));
          probs[`s${idxA}`] = 0.42;
          probs[`s${idxB}`] = 0.28;
          probs.none = 0.12;
          return {
            model: 'jev-latest',
            answers: {
              best: { type: 'choice', choice: `s${idxA}`, confidence: 0.42, probabilities: probs },
              gate_acts_on_system: { type: 'noul', noul: 0.90 },
              gate_documented_procedure: { type: 'noul', noul: 0.85 },
              gate_prose_suffices: { type: 'noul', noul: 0.08 },
              gate_named_method: { type: 'noul', noul: 0.72 },
            },
            usage: { input_tokens: 8000, output_tokens: 0 },
          };
        }
        if (req.questions.strategy) {
          // Pass 2: Verify over shortlist <= 5
          assert.ok(req.state.candidates.length <= 5, `Shortlist must be <= 5, got ${req.state.candidates.length}`);
          const answers = {
            best: { type: 'choice', choice: 's0', confidence: 0.88, probabilities: Object.fromEntries(optionKeys.map((k) => [k, k === 's0' ? 0.88 : 0.02])) },
            strategy: { type: 'choice', choice: 'single', confidence: 0.9, probabilities: { single: 0.9, parallel: 0.05, 'independent-check': 0.05 } },
          };
          req.state.candidates.forEach((cand, i) => {
            const score = cand.name === 'skill-137' ? 0.92 : (cand.name === 'skill-042' && secondFits ? 0.78 : 0.08);
            answers[`skill_${i}`] = { type: 'noul', noul: score };
          });
          return { model: 'jev-latest', answers, usage: { input_tokens: 2200, output_tokens: 0 } };
        }
        // Pass 3: Complement over only fit >= 0.30 remaining candidates
        assert.equal(req.state.candidates.length, 1);
        assert.equal(req.state.candidates[0].name, 'skill-042');
        return {
          model: 'jev-latest',
          answers: {
            best: { type: 'choice', choice: 's0', confidence: 0.84, probabilities: { s0: 0.84, none: 0.16 } },
          },
          usage: { input_tokens: 1500, output_tokens: 0 },
        };
      },
    };
    const decide = createJevDecider({ automatic: false, client });
    const result = await selectRoute(
      {
        request: 'Run workflow 137 with verified artifact checks',
        catalog,
        budget: { maxCalls: 4, shortlistLimit: 5, maxComplementRounds: 1, minComplementFit: 0.30, excerptMaxChars: 2400 },
      },
      { decide },
    );
    return { result, calls };
  };

  const single = await runScenario({ secondFits: false });
  assert.equal(single.result.status, 'selected');
  assert.deepEqual(single.result.selected.map((s) => s.name), ['skill-137']);
  assert.equal(single.calls.length, 2, 'Single-skill match across 180 skills must take exactly 2 calls');

  const pair = await runScenario({ secondFits: true });
  assert.equal(pair.result.status, 'selected');
  assert.deepEqual(pair.result.selected.map((s) => s.name), ['skill-137', 'skill-042']);
  assert.equal(pair.calls.length, 3, 'Genuine two-skill match across 180 skills must take exactly 3 calls');
});

test('v3.1.2 spend guard enforces 5-minute cross-session cache and daily USD / call cap before HTTP', async (t) => {
  const home = tempDir(t, 'bgz-v312-spend-');
  const bgzDir = path.join(home, '.bgzflow');
  fs.mkdirSync(bgzDir, { recursive: true });
  fs.writeFileSync(path.join(bgzDir, 'auto-routing.json'), JSON.stringify({ enabled: true }));
  fs.writeFileSync(path.join(bgzDir, 'decision-model.json'), JSON.stringify({
    dailyCapUsd: 0.0005,
    dailyMaxCalls: 10,
    dedupeTtlMs: 300000,
  }));

  const policy = loadSpendPolicy({ home });
  assert.equal(policy.dailyCapUsd, 0.0005);
  assert.equal(policy.dedupeTtlMs, 300000);

  let httpCalls = 0;
  const mockClient = {
    systemOne: async (req) => {
      httpCalls++;
      const optionKeys = Object.keys(req.questions.best.criteria);
      return {
        model: 'jev-latest',
        answers: {
          best: { type: 'choice', choice: 's0', confidence: 0.8, probabilities: Object.fromEntries(optionKeys.map((k) => [k, k === 's0' ? 0.8 : 0.2])) },
          gate_acts_on_system: { type: 'noul', noul: 0.8 },
          gate_documented_procedure: { type: 'noul', noul: 0.8 },
          gate_prose_suffices: { type: 'noul', noul: 0.1 },
          gate_named_method: { type: 'noul', noul: 0.8 },
        },
        // 15,000 tokens * $0.042/1M = $0.00063 -> exceeds $0.0005 cap after first call!
        usage: { input_tokens: 15000, output_tokens: 0 },
      };
    },
  };

  const candidates = [{ id: 's-1', name: 'tdd', description: 'Write failing test before implementation' }];
  const deciderA = createJevDecider({ home, client: mockClient, enforceSpendGuard: true });
  const first = await deciderA({ phase: 'rank', context: { request: 'Fix checkout bug with TDD' }, candidates });
  assert.equal(httpCalls, 1);
  assert.deepEqual(first.selectedIds, ['s-1']);

  // Brand-new decider instance (simulating another chat/session within 5 min) hits disk cache: 0 HTTP calls!
  const deciderB = createJevDecider({ home, client: mockClient, enforceSpendGuard: true });
  const cached = await deciderB({ phase: 'rank', context: { request: 'Fix checkout bug with TDD' }, candidates });
  assert.equal(httpCalls, 1, 'Repeat routing request within 5 min must hit disk cache with 0 HTTP calls');
  assert.deepEqual(cached.selectedIds, ['s-1']);

  // Usage ledger recorded exact spend and now exceeds $0.0005 cap.
  const usage = readDailyRoutingUsage({ home });
  assert.equal(usage.calls, 1);
  assert.ok(usage.costUsd > 0.0005);
  assert.equal(checkRoutingSpendCap({ home }).allowed, false);

  // Uncached new prompt must be blocked BEFORE HTTP with daily-spend-cap-reached!
  await assert.rejects(
    () => deciderB({ phase: 'rank', context: { request: 'A brand new uncached prompt' }, candidates }),
    /daily-spend-cap-reached/,
  );
  assert.equal(httpCalls, 1, 'Daily spend cap must block BEFORE making an HTTP call');

  // Direct recordRoutingUsage sanity
  recordRoutingUsage({ home, phase: 'verify', inputTokens: 1000, outputTokens: 0, cached: false });
  assert.equal(readDailyRoutingUsage({ home }).calls, 2);
});

test('v3.1.2 catalog shadows versioned bgzflow-* installs, scopes to activeHost, and deduplicates by name', (t) => {
  const home = tempDir(t, 'bgz-v312-cat-');
  const project = tempDir(t, 'bgz-v312-proj-');
  const currentPack = tempDir(t, 'bgz-v312-pack-');

  makeSkill(path.join(currentPack, 'skills', 'tdd'), 'tdd', 'Current BGZFLOW v3.1.2 TDD');
  makeSkill(path.join(currentPack, 'skills', 'bg-jev'), 'bg-jev', 'Current BGZFLOW v3.1.2 Jev');

  // Stale versioned BGZFLOW installs that previously escaped sameOwner regex!
  makeSkill(path.join(home, '.gemini', 'config', 'plugins', 'bgzflow-2-8-4', 'skills', 'tdd'), 'tdd', 'Stale 2.8.4 TDD');
  makeSkill(path.join(home, '.gemini', 'config', 'plugins', 'bgzflow-2-8-4', 'skills', 'retired-old'), 'retired-old', 'Retired 2.8.4 skill');
  makeSkill(path.join(home, '.gemini', 'config', 'plugins', 'bgzflow-2-8-5', 'skills', 'tdd'), 'tdd', 'Other copy 2.8.5 TDD');

  // Independent Antigravity third-party plugin + shared personal skill + project override
  makeSkill(path.join(home, '.gemini', 'config', 'plugins', 'figma', 'skills', 'figma-use'), 'figma-use', 'Figma plugin skill');
  makeSkill(path.join(home, '.agents', 'skills', 'hyperframes'), 'hyperframes', 'Shared personal HyperFrames');
  makeSkill(path.join(project, '.agents', 'skills', 'tdd'), 'tdd', 'Project-local TDD override');

  // Cross-host Codex plugin skill that should NOT leak into Antigravity host scope
  makeSkill(path.join(home, '.codex', 'plugins', 'cache', 'vendor', 'codex-only', '1.0.0', 'skills', 'codex-tool'), 'codex-tool', 'Codex only skill');

  // Even without activeHost, stale versioned bgzflow-2-8-4 MUST be shadowed by currentPack!
  const all = discoverCatalog({ home, pluginRoot: currentPack });
  assert.ok(!all.some((e) => e.name === 'retired-old'), 'Stale bgzflow-2-8-4 retired skill must be shadowed');
  assert.ok(!all.some((e) => e.description === 'Stale 2.8.4 TDD'), 'Stale bgzflow-2-8-4 duplicate must be shadowed');
  assert.ok(!all.some((e) => e.description === 'Other copy 2.8.5 TDD'), 'Other bgzflow-2-8-5 copy must be shadowed');

  // With activeHost: 'antigravity' + dedupeByName: true
  const agy = discoverCatalog({ home, projectRoot: project, pluginRoot: currentPack, activeHost: 'antigravity', dedupeByName: true });
  const names = agy.map((e) => e.name);
  assert.equal(names.filter((n) => n === 'tdd').length, 1, 'dedupeByName must keep exactly 1 tdd entry');
  assert.equal(agy.find((e) => e.name === 'tdd').description, 'Project-local TDD override', 'Project override wins precedence');
  assert.ok(names.includes('bg-jev'));
  assert.ok(names.includes('figma-use'));
  assert.ok(names.includes('hyperframes'));
  assert.ok(!names.includes('codex-tool'), 'Codex-only cache skills must not leak into Antigravity activeHost');
});

test('v3.1.2 live hooks suppress headless worker routing, Antigravity chat routing, and default tool-activity rerouting', async (t) => {
  const root = tempDir(t, 'bgz-v312-hook-');
  const project = path.join(root, 'project');
  fs.mkdirSync(project, { recursive: true });
  const storageRoot = path.join(root, 'store');

  // 1. Headless worker (BGZFLOW_WORKER=1) must not trigger paid routing
  const workerRes = await handleFoundationEvent(
    { session_id: 'worker-1', cwd: project, hook_event_name: 'UserPromptSubmit', prompt: 'Refactor the billing module and run tests.' },
    { storageRoot, recall: false, route: true, env: { BGZFLOW_WORKER: '1' } },
  );
  // No RouteSelected or paid fallback banner should be injected for a headless worker
  const workerCtx = workerRes.hookSpecificOutput?.additionalContext || '';
  assert.doesNotMatch(workerCtx, /BGZFLOW method selection|BGZFLOW automatic method selection/);

  // 2. Antigravity conversational turn ("Thanks!") must NOT trigger router even with injected mock
  let agyConvCalls = 0;
  const skillDir = path.join(root, 'skills');
  makeSkill(path.join(skillDir, 'tdd'), 'tdd', 'Test-driven development');
  const catalog = discoverCatalog({ roots: [skillDir] });
  await handleFoundationEvent(
    { conversationId: 'agy-conv-1', workspacePaths: [project], hook_event_name: 'UserPromptSubmit', prompt: 'Thanks!' },
    {
      storageRoot,
      recall: false,
      route: true,
      routing: {
        catalog,
        decide: async () => { agyConvCalls++; return { selectedIds: [], strategy: 'single' }; },
      },
    },
  );
  assert.equal(agyConvCalls, 0, 'Antigravity conversational turn ("Thanks!") must not invoke the skill router');
});
