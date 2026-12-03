// Tier-Adaptive Harness Stripping (inspired by arXiv:2612.02442v1, FreeHand, Dec 2026).
// Empirical finding: rigid step-by-step prompt scaffolds help local/small/cheap workers
// (+accuracy, lower drift) but CAGE frontier reasoning models (FreeHand beats fixed
// harnesses by +5.1 pts at -49% cost and 17-62% faster when giving frontier models
// minimal goal + shell + resource meter + hard mechanical verification gates).
//
// BGZFLOW selects harness density dynamically by worker capability tier — never
// hardcoding one vendor or one fixed prompt weight for every model.

const FRONTIER_TIER_RE = /\b(?:opus|fable|gpt-6|gpt-5|astra|sol|o3|o4|gemini-4|neon|grok-4\.7|frontier)\b/i;
const LOCAL_OR_SMALL_TIER_RE = /\b(?:inkling|flint|qwen[\d.]*|glm[\d.-]*|deepseek|llama[\d.]*|mistral|devstral|gemma[\d.]*|phi[\d.]*|mini|nano|haiku|flash-lite|local|small)\b/i;

export function classifyHarnessTier(modelName = '', { explicitTier = '' } = {}) {
  const forced = String(explicitTier || '').trim().toLowerCase();
  if (forced === 'frontier' || forced === 'freehand') return 'frontier';
  if (forced === 'local' || forced === 'scaffolded' || forced === 'small') return 'scaffolded';
  const m = String(modelName || '').trim();
  if (!m) return 'balanced';
  if (FRONTIER_TIER_RE.test(m) && !/mini|nano|flash-lite/i.test(m)) return 'frontier';
  if (LOCAL_OR_SMALL_TIER_RE.test(m)) return 'scaffolded';
  return 'balanced';
}

/**
 * Resolve the active harness profile for a given model/worker tier.
 * Mechanical safety & verification hooks ALWAYS stay ON across every tier;
 * only verbose procedural prompt scaffolding is stripped for frontier models.
 */
export function resolveHarnessProfile({
  modelName = '',
  explicitTier = '',
  tokenBudget = null,
  timeBudgetSec = null,
  contextUsedPct = null,
} = {}) {
  const tier = classifyHarnessTier(modelName, { explicitTier });

  if (tier === 'frontier') {
    const meterParts = [];
    if (Number.isFinite(contextUsedPct)) meterParts.push(`ctx=${Math.round(contextUsedPct)}%`);
    if (Number.isFinite(timeBudgetSec)) meterParts.push(`time_cap=${timeBudgetSec}s`);
    if (Number.isFinite(tokenBudget)) meterParts.push(`tok_budget=${tokenBudget}`);
    const meter = meterParts.length ? ` [Meter: ${meterParts.join(' | ')}]` : '';
    return {
      tier: 'frontier',
      mode: 'freehand_minimal',
      injectVerboseWorkflowSteps: false,
      enforceMechanicalReadBeforeEdit: true,
      enforceMechanicalVerification: true,
      enforceEscalationChannel: true,
      maxPromptSkillsInlined: 2,
      systemPreamble: `BGZFLOW Frontier FreeHand Mode:${meter} Own the goal end-to-end with direct shell/code inspection. Mechanical Read-Before-Edit, causal pre-commit safety, and real-surface verification hooks remain enforced. Call escalate_defect rather than faking a pass if a locked test or spec is broken.`,
    };
  }

  if (tier === 'scaffolded') {
    return {
      tier: 'scaffolded',
      mode: 'structured_work_order',
      injectVerboseWorkflowSteps: true,
      enforceMechanicalReadBeforeEdit: true,
      enforceMechanicalVerification: true,
      enforceEscalationChannel: true,
      maxPromptSkillsInlined: 6,
      systemPreamble: 'BGZFLOW Scaffolded Worker Mode: Follow the locked work-order file fence, read target files and 1-hop callers before editing, run the declared check command, and call escalate_defect immediately if a locked test or spec blocks clean completion.',
    };
  }

  return {
    tier: 'balanced',
    mode: 'adaptive_standard',
    injectVerboseWorkflowSteps: false,
    enforceMechanicalReadBeforeEdit: true,
    enforceMechanicalVerification: true,
    enforceEscalationChannel: true,
    maxPromptSkillsInlined: 4,
    systemPreamble: 'BGZFLOW Adaptive Mode: Read actual source lines before editing, verify the real outcome on the target surface, and escalate blockers via escalate_defect.',
  };
}
