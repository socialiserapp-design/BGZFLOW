const RESEARCH_ONLY_RE = /\b(?:research\s+only|research\s+first|don'?t\s+build(?:\s+yet)?|do\s+not\s+build(?:\s+yet)?|just\s+research|only\s+research)\b/i;
const FORCE_LIVE_RE = /\bfix\s+live\s+first\b/i;
const URGENT_LIVE_RE = /\b(?:broken|failed|failing|bug|stuck|not\s+working|unable\s+to\s+use|crash(?:ing|ed)?|error|wrong)\b/i;
const EXTRA_SCOPE_RE = /(?:\balso\b|\bwhat\s+about\b|\bopen\s*source\b|github\.com|https?:\/\/|\bcompetitor|\bfuture\b|\banother\s+thing\b|\bhow\s+much\b|\band\s+also\b)/i;

const AUTO_NON_GOALS = [
  'Do not add unrequested features, extra modes, configuration flags, or fallback paths.',
  'Do not refactor unrelated working files, helpers, or architecture outside ## Only touch.',
  'Do not weaken, skip, or special-case tests to make checks pass.',
];

/**
 * Inspect human founder prompt text to isolate urgent live fixes or read-only research automatically.
 */
export function analyzePromptFence(promptText = '') {
  const raw = String(promptText || '').trim();
  if (!raw) return { mode: 'single', autoNonGoals: AUTO_NON_GOALS, hint: '' };

  if (RESEARCH_ONLY_RE.test(raw)) {
    return {
      mode: 'research-only',
      autoNonGoals: AUTO_NON_GOALS,
      hint: '[Prompt Fence: Research-only mode detected. Dispatch research-scout / architect read-only; do NOT modify product code yet, and park build ideas until options are benchmarked against industry leaders.]',
    };
  }

  const isMixedLive = FORCE_LIVE_RE.test(raw) || (raw.length >= 120 && URGENT_LIVE_RE.test(raw) && EXTRA_SCOPE_RE.test(raw));
  if (isMixedLive) {
    return {
      mode: 'fix-live-first',
      autoNonGoals: AUTO_NON_GOALS,
      hint: '[Prompt Fence: Multi-part founder note detected (live defect + strategic questions). Isolate and ship the narrow live fix FIRST with auto-enforced Non-goals and bug-surgeon diff budget; park secondary ideas separately on the tracker.]',
    };
  }

  return { mode: 'single', autoNonGoals: AUTO_NON_GOALS, hint: '' };
}
