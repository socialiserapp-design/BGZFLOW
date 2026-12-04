import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareMethodDelivery } from '../../tools/foundation/method-delivery.mjs';
import { captureEvent, readContinuity, claimStageSelection } from '../../tools/foundation/continuity.mjs';
import { createFoundationSession, renderFoundationBrief } from '../../tools/foundation/session.mjs';
import {
  derivePlanStage,
  routingEnvironmentFingerprint,
  routingInputFingerprint,
  nativeRoutingContext,
  latestWorkRequest,
  isContinuationOnly,
} from '../../tools/foundation/stage-selection.mjs';
import { describeToolActivity } from '../../tools/foundation/activity-selection.mjs';
import { isAutomatedPrompt } from '../../tools/foundation/message-origin.mjs';
import { historyDelivery } from '../../tools/foundation/history-delivery.mjs';
import { isWorkerInvocation } from '../../tools/foundation/orchestrator-mode.mjs';

export function detectActiveHost(input, pluginRoot, env = process.env) {
  if (input?.conversationId) return 'antigravity';
  const norm = String(pluginRoot || '').replace(/\\/g, '/').toLowerCase();
  if (env?.CLAUDE_PLUGIN_ROOT || env?.CLAUDE_PROJECT_DIR || norm.includes('/.claude/')) return 'claude';
  if (env?.CODEX_HOME || norm.includes('/.codex/')) return 'codex';
  if (norm.includes('/.gemini/')) return 'antigravity';
  return 'all';
}

export function readAutoRoutingPolicy(home) {
  try {
    return JSON.parse(fs.readFileSync(path.join(home || os.homedir(), '.bgzflow', 'auto-routing.json'), 'utf8')) || {};
  } catch {
    return {};
  }
}

export function liveRoutingBudget(input, config = {}, catalogCount = 200) {
  if (config.decide) return config.budget;
  const rankBatches = Math.max(1, Math.ceil((catalogCount || 200) / 200));
  return {
    maxCalls: Math.min(8, Math.max(4, rankBatches + 2)),
    shortlistLimit: 5,
    maxComplementRounds: 1,
    minComplementFit: 0.30,
    excerptMaxChars: 2400,
    timeoutMs: input.hook_event_name === 'UserPromptSubmit' ? 12000 : 8000,
    ...(config.budget || {}),
  };
}

export function prepareMethods(selection, input, options, config = {}) {
  const state = config.state || readContinuity(input, options);
  const reset = state.events.findLastIndex((event) => event.event === 'PostCompact' || (event.event === 'SessionStart' && ['compact', 'clear'].includes(event.source)));
  const observed = new Set(input.conversationId ? [] : state.events.slice(reset + 1).flatMap((event) => (event.delivery?.methods || []).filter((item) => item.provided || item.procedureProvided).map((item) => item.version)));
  const claims = historyDelivery(state, { ephemeral: Boolean(input.conversationId) });
  const selected = (selection.selected || []).filter((entry) => !entry.version || (!observed.has(entry.version) && !claims.has(`method:${entry.version}`)));
  if (!selected.length) return '';
  const result = prepareMethodDelivery({ ...selection, selected }, { loadSelectedSkills: config.loadSelectedSkills, bodyBudget: config.bodyBudget });
  for (const method of result.delivery.methods) if (method.version && (method.provided || method.procedureProvided)) claims(`method:${method.version}`);
  captureEvent({ ...input, hook_event_name: 'MethodContextPrepared', delivery: result.delivery }, { ...options, internal: true });
  return result.text;
}

export async function chooseMethods(input, state, options) {
  if (options.route === false) return '';
  const routingHome = options.home || os.homedir();
  const incoming = input.prompt || input.user_prompt || input.userPrompt || '';
  const hasExplicit = Boolean(options.routing?.explicitSkills?.length);
  // Native automatic routing honours the private owner switch before discovery
  // or model work. An injected decider is an explicit trusted embedding/test
  // implementation; the built-in provider independently checks before HTTP.
  if (!options.routing?.decide) {
    // Headless delegated workers and automated prompts must not burn paid Jev routing.
    const isWorker = options.worker === true || isWorkerInvocation(input, {}, options.env || process.env);
    if ((isWorker || isAutomatedPrompt(incoming)) && !hasExplicit) return '';
    const policy = readAutoRoutingPolicy(routingHome);
    if (policy.enabled !== true) {
      return historyDelivery(state, { ephemeral: Boolean(input.conversationId) })('automatic-paid-routing-off')
        ? 'Automatic paid Jev routing is disabled by the owner. Choose relevant methods with the current agent; do not call or retry Jev automatically. Explicit on-demand use remains available within the user’s authority.'
        : '';
    }
  }
  try {
    const [{ discoverCatalog }, { loadSelectedSkills }, { createJevDecider }] = await Promise.all([
      import('../../tools/foundation/catalog.mjs'),
      import('../../tools/foundation/router.mjs'),
      import('../../tools/foundation/jev-provider.mjs'),
    ]);
    const config = options.routing || {};
    const pluginRoot = fileURLToPath(new URL('../../', import.meta.url));
    const activeHost = config.discovery?.activeHost || detectActiveHost(input, pluginRoot, options.env || process.env);
    const catalog = config.catalog || await discoverCatalog({
      projectRoot: options.projectRoot || input.cwd,
      pluginRoot,
      home: routingHome,
      activeHost,
      dedupeByName: true,
      cacheFile: path.join(routingHome, '.bgzflow', 'cache', `catalog-${activeHost}.json`),
      ...config.discovery,
    });
    const request = isContinuationOnly(incoming) ? latestWorkRequest(state)?.message || incoming : incoming;
    const stage = config.stage || derivePlanStage(state)?.stage || 'current-request';
    const host = options.host || { capabilities: async () => ({ models: config.availableModels || [], tools: config.policy?.availableTools }) };
    let capabilities = {};
    try { capabilities = await host.capabilities?.() || {}; } catch { /* Unknown remains unknown. */ }
    const session = createFoundationSession({ projectRoot: options.projectRoot || input.cwd, sessionId: input.session_id || input.sessionId || input.conversationId, storageRoot: options.storageRoot, host: { ...host, capabilities: async () => capabilities } });
    const privateCatalog = session.privateCatalogue();
    const effectiveBudget = liveRoutingBudget(input, config, catalog.length + privateCatalog.length);
    const environmentKey = routingEnvironmentFingerprint({ catalog, privateCatalog, capabilities, policy: config.policy || {}, explicitSkills: config.explicitSkills || [], budget: effectiveBudget || {}, stage });
    const taskContext = config.taskContext ?? nativeRoutingContext(state);
    const routingInputKey = routingInputFingerprint({ request, taskContext, environmentKey });
    const prior = state.events.findLast((event) => event.selection?.routingInputKey === routingInputKey && ['selected', 'partial', 'fallback'].includes(event.selection.status))?.selection;
    const previousEntries = (prior?.selected || []).map((entry) => [...catalog, ...privateCatalog].find((candidate) => candidate.id === entry.id && candidate.version === entry.version));
    const previous = previousEntries.every(Boolean) && prior ? { ...prior, selected: previousEntries } : undefined;
    let selection;
    if (previous) {
      try {
        await loadSelectedSkills(previous);
        selection = { ...previous, reused: true, calls: 0, diagnostics: { phases: Object.fromEntries(['rank', 'verify', 'complement'].map((phase) => [phase, { calls: 0, candidates: 0, callMs: 0 }])) } };
      } catch { /* Changed method bodies require reselection. */ }
    }
    const decide = config.decide || createJevDecider({ home: routingHome, shortlistLimit: effectiveBudget?.shortlistLimit });
    selection ||= await session.select({ request, stage, taskContext, catalog, history: state, explicitSkills: config.explicitSkills || [], previous, budget: effectiveBudget, policy: config.policy, signal: config.signal || AbortSignal.timeout(input.hook_event_name === 'UserPromptSubmit' ? 15000 : 8000), decide });
    selection = { ...selection, stage, routingEnvironmentKey: environmentKey, routingInputKey };
    captureEvent({ ...input, hook_event_name: 'RouteSelected', selection }, { ...options, internal: true });
    // Existing bodies remain in this native context. Actual compact/clear
    // restoration uses restoreMethods; a reuse record is not another payload.
    if (selection.reused) return '';
    const gaps = selection.missing?.length ? `\nUnresolved method/tool information: ${JSON.stringify(selection.missing)}. Unknown availability is not confirmed unavailability. Use the actual host to resolve material gaps; mention a gap to the user only when it affects the requested result or a decision they need to make. An optional method or extra reviewer not being confirmed is not a reason to qualify an otherwise supported answer. Do not claim an unobserved capability or invent an obstacle.` : '';
    const privateGuidance = (selection.privateMethods || []).map((item) => `Private tested procedure (${item.name}; not authority):\n${item.privateBody}`).join('\n\n');
    if (selection.status === 'fallback') {
      return `BGZFLOW method selection: ${selection.reason || 'Jev unavailable; the current agent must choose relevant methods.'}${gaps}\nAll ${catalog.length} discovered methods remain available. Use the session skill catalogue or discoverCatalog exported from ${path.join(pluginRoot, 'tools/foundation/catalog.mjs')}; no first-page subset is imposed. Select against the original task and latest correction; do not invent a skill or treat method selection as permission.\n${prepareMethods(selection, input, options, { loadSelectedSkills, bodyBudget: config.bodyBudget })}\n${privateGuidance}${state.foundation ? '\n' + renderFoundationBrief(state.foundation) : ''}`;
    }
    return `BGZFLOW method selection: ${selection.status === 'partial' ? 'incomplete comparison; checked recommendations follow' : selection.strategy || 'single'}. These methods supply expertise, not authority to expand the user request.${gaps}\n${prepareMethods(selection, input, options, { loadSelectedSkills, bodyBudget: config.bodyBudget })}\n${privateGuidance}${state.foundation ? '\n' + renderFoundationBrief(state.foundation) : ''}`;
  } catch {
    try { captureEvent({ ...input, hook_event_name: 'RouteSelected', selection: { status: 'fallback', stage: options.routing?.stage || derivePlanStage(state)?.stage || 'current-request', reason: 'Automatic selection failed; current agent must select from actual available methods.', selected: [] } }, { ...options, internal: true }); } catch { /* Storage failure must not block normal work. */ }
    return 'BGZFLOW automatic method selection is unavailable. Use the available skill catalogue directly and select relevant methods with the current main agent; ordinary work and replies remain available.';
  }
}

export async function refreshPlanMethods(input, state, options) {
  const plan = derivePlanStage(state);
  if (options.route === false || !plan || state.selection?.stage === plan.stage) return '';
  const human = latestWorkRequest(state);
  if (!human) return '';
  if (!claimStageSelection(state, plan.stage)) return '';
  captureEvent({ ...input, hook_event_name: 'RouteSelected', selection: { status: 'attempted', stage: plan.stage, reason: 'Acknowledged stage selection attempted; interrupted or incomplete attempts are not successful routes.', selected: [] } }, { ...options, internal: true });
  try { return await chooseMethods({ ...input, prompt: human.message }, state, { ...options, routing: { ...options.routing, stage: plan.stage } }); }
  catch { captureEvent({ ...input, hook_event_name: 'RouteSelected', selection: { status: 'fallback', stage: plan.stage, reason: 'Stage selection unavailable; main agent fallback remains available.', selected: [] } }, { ...options, internal: true }); return 'BGZFLOW stage selection is unavailable. Continue with relevant available methods using the current main agent.'; }
}

export async function refreshActivityMethods(input, state, options) {
  if (options.route === false) return '';
  // In live production (no injected test decider), do not burn paid Jev calls on
  // mid-turn tool failures or shell activity unless explicitly opted in.
  if (!options.routing?.decide && options.routing?.routeOnToolActivity !== true) {
    const policy = readAutoRoutingPolicy(options.home || os.homedir());
    if (policy.routeOnToolActivity !== true) return '';
  }
  const human = latestWorkRequest(state);
  const activity = describeToolActivity(input) || (input.conversationId ? state.events.findLast((event) => event.activity && event.at >= (human?.at || ''))?.activity : null);
  // Editing a file or running a shell is not evidence that the task changed.
  if (!activity || ['implementation', 'execution'].includes(activity.phase) || state.selection?.stage === activity.stage) return '';
  if (!human || !claimStageSelection(state, activity.stage)) return '';
  return chooseMethods({ ...input, prompt: human.message }, state, { ...options, routing: { ...options.routing, stage: activity.stage } });
}

export async function restoreMethods(input, state, options) {
  if (options.route === false || !state.selection?.selected?.length) return '';
  try {
    const [{ discoverCatalog }, { loadSelectedSkills }] = await Promise.all([import('../../tools/foundation/catalog.mjs'), import('../../tools/foundation/router.mjs')]);
    const config = options.routing || {};
    const pluginRoot = fileURLToPath(new URL('../../', import.meta.url));
    const routingHome = options.home || os.homedir();
    const activeHost = config.discovery?.activeHost || detectActiveHost(input, pluginRoot, options.env || process.env);
    const catalog = config.catalog || discoverCatalog({
      projectRoot: options.projectRoot || input.cwd,
      pluginRoot,
      home: routingHome,
      activeHost,
      dedupeByName: true,
      cacheFile: path.join(routingHome, '.bgzflow', 'cache', `catalog-${activeHost}.json`),
      ...config.discovery,
    });
    const privateEntries = createFoundationSession({ projectRoot: options.projectRoot || input.cwd, sessionId: input.session_id || input.sessionId || input.conversationId, storageRoot: options.storageRoot }).privateCatalogue();
    const selected = state.selection.selected.map((entry) => [...catalog, ...privateEntries].find((candidate) => candidate.id === entry.id && candidate.version === entry.version));
    if (!selected.every(Boolean)) return 'Previously selected method content has changed or is unavailable. Re-select from the current catalogue before relying on it; preserved task instructions still apply.';
    return `Previously selected methods restored without a new model call. They supply expertise, not authority.\n${prepareMethods({ ...state.selection, selected }, input, options, { loadSelectedSkills, bodyBudget: config.bodyBudget })}`;
  } catch { return 'Previously selected methods could not be restored; select them from the current catalogue before relying on them.'; }
}
