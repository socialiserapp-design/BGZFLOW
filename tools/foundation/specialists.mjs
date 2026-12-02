import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PLUGIN_ROOT = path.resolve(HERE, '..', '..');

export const ORCHESTRATOR_CORE_SKILLS = [
  '4x4', 'advisor', 'bg-build-with-me', 'bg-continue-my-project', 'bg-efficiency',
  'bg-jev', 'bg-model-cards', 'bg-orchestrator', 'bg-plain-english-builder',
  'bg-small-model-work-orders', 'create-loop', 'grill-me', 'jev-context',
  'jev-workflows', 'local-lora-flywheel', 'sitrep', 'teach-me', 'write-a-prd',
];

export const SPECIALISTS = {
  architect: {
    id: 'architect',
    title: 'Architect',
    description: 'Read-only system design and module-boundary planner. Defines folder contracts, interfaces, and state flows before building.',
    writeAccess: 'read-only',
    claudeTools: 'Read, Glob, Grep, Bash',
    codexSandbox: 'read-only',
    taskKeywords: ['architect', 'architecture', 'design', 'boundary', 'boundaries', 'module', 'refactor', 'folder', 'structure', 'interface', 'contract', 'state machine', 'statechart', 'coupling', 'decouple', 'split'],
    coreSkills: ['architect', 'sharp-edges', 'risky-changes', 'whats-missing'],
    subPacks: [
      { id: 'co-design', keywords: ['compare', 'option', 'coarchitect', 'alternative', 'tradeoff', 'trade-off', 'design space', 'prototype'], skills: ['bg-egm-coarchitect', 'principle-exhaust-the-design-space'] },
      { id: 'state-flow', keywords: ['state', 'transition', 'lifecycle', 'workflow', 'flow', 'protocol'], skills: ['statechart'] },
      { id: 'explain', keywords: ['explain', 'how', 'walkthrough', 'understand', 'map'], skills: ['how'] },
      { id: 'repo-tooling', keywords: ['repo', 'tooling', 'hook', 'lint', 'scripts', 'setup', 'dx'], skills: ['tune-repo'] },
    ],
    rules: [
      'Never edit product code; output concrete interface contracts, single state owners, file layouts, and explicit Non-goals only.',
      'Check existing modules and ADRs before proposing new folders or abstractions; benchmark choices against industry leaders before offering options.',
      'Enforce decoupling, module privacy, hard timeouts, pinpointable errors, and zero circular imports; keep build harnesses external unless opted in.',
    ],
  },
  'feature-builder': {
    id: 'feature-builder',
    title: 'Feature Builder',
    description: 'Scoped implementation specialist. Builds modular features test-first with strict anti-slop, complexity <=15, and boundary compliance.',
    writeAccess: 'scoped-write',
    claudeTools: 'Read, Edit, Write, Glob, Grep, Bash',
    codexSandbox: 'workspace-write',
    taskKeywords: ['implement', 'build', 'feature', 'add', 'create', 'endpoint', 'api', 'service', 'handler', 'hook', 'schema', 'migration', 'worker', 'billing', 'payment', 'auth', 'voice'],
    coreSkills: ['tdd', 'deslop', 'bg-finish-the-whole-job'],
    subPacks: [
      { id: 'high-risk', keywords: ['payment', 'billing', 'money', 'stripe', 'credit', 'auth', 'login', 'token', 'migration', 'database', 'permission', 'rls', 'security'], skills: ['mutation-testing', 'risky-changes', 'sharp-edges'] },
      { id: 'parser', keywords: ['parser', 'parse', 'validator', 'validate', 'schema', 'serialize', 'regex'], skills: ['property-based-testing'] },
      { id: 'jev', keywords: ['jev', 'judgment', 'scoring', 'rubric'], skills: ['jev-build', 'jev-workflows'] },
      { id: 'voice', keywords: ['voice', 'mic', 'microphone', 'realtime', 'speech', 'grok'], skills: ['add-voice'] },
    ],
    rules: [
      'Only touch files explicitly listed in the order and honor ## Non-goals and ## Diff budget strictly; never add unrequested features.',
      'Keep functions small (cognitive complexity <=15), files <=800 lines, timeouts on external fetches, and pinpointable errors.',
      'Write or update failing tests before implementing behaviour and run local checks before handback.',
    ],
  },
  'bug-surgeon': {
    id: 'bug-surgeon',
    title: 'Bug Surgeon',
    description: 'Root-cause debugging and regression-lock specialist. Reproduces failures first, proves the cause, and ships the smallest clean fix.',
    writeAccess: 'scoped-write',
    claudeTools: 'Read, Edit, Write, Glob, Grep, Bash',
    codexSandbox: 'workspace-write',
    taskKeywords: ['bug', 'fix', 'crash', 'error', 'fail', 'broken', 'diagnose', 'debug', 'regression', 'hang', 'freeze', 'stuck', 'slow', 'memory', 'leak', 'timeout'],
    coreSkills: ['diagnosing-bugs', 'tdd', 'verify-this'],
    subPacks: [
      { id: 'serious-failure', keywords: ['crash', 'outage', 'repeated', 'incident', 'stuck', 'freeze', 'corruption', 'autopsy', 'postmortem'], skills: ['autopsy'] },
      { id: 'risky', keywords: ['payment', 'billing', 'money', 'auth', 'login', 'security', 'data', 'delete'], skills: ['risky-changes', 'sharp-edges'] },
    ],
    rules: [
      'Reproduce the failure with a failing test or command BEFORE changing product code.',
      'Fix the root cause with the smallest clean diff; never hide errors with empty catch blocks.',
      'Prove failing-before and passing-after on the same testId in the handback.',
    ],
  },
  'design-craftsperson': {
    id: 'design-craftsperson',
    title: 'Design & UX Craftsperson',
    description: 'Frontend, UI, visual polish, accessibility, motion, sound, and mobile/native UX specialist loading only the needed design sub-pack.',
    writeAccess: 'scoped-write',
    claudeTools: 'Read, Edit, Write, Glob, Grep, Bash',
    codexSandbox: 'workspace-write',
    fileHints: ['.tsx', '.jsx', '.css', '.scss', 'components/', 'screens/', 'styles/', 'ui/'],
    taskKeywords: ['ui', 'ux', 'screen', 'layout', 'css', 'style', 'design', 'visual', 'colour', 'color', 'typography', 'font', 'motion', 'animation', 'accessibility', 'a11y', 'svg', 'icon', 'sound', 'mobile', 'polish', 'theme', 'copy'],
    coreSkills: ['bg-personal-product-design', 'design-direction', 'design-product-flows'],
    subPacks: [
      { id: 'tokens', keywords: ['token', 'theme', 'css', 'color', 'colour', 'palette', 'contrast', 'font', 'typography', 'component', 'card', 'stitch'], skills: ['design-system', 'design-token-build', 'design-web-colour', 'design-web-typography', 'design-component-library', 'design-stitch'] },
      { id: 'motion', keywords: ['motion', 'animate', 'animation', 'transition', 'gesture', 'sound', 'audio', 'svg', 'icon', 'mascot', 'logo'], skills: ['design-motion', 'design-animation-review', 'design-sound', 'design-svg'] },
      { id: 'native-a11y', keywords: ['ios', 'android', 'mobile', 'native', 'expo', 'accessibility', 'a11y', 'aria', 'label', 'copy', 'wording', 'empty state'], skills: ['design-native', 'design-accessibility', 'design-content'] },
      { id: 'prototype', keywords: ['prototype', 'variant', 'shader', 'taste', 'generative', 'surface', 'asset'], skills: ['design-prototype-lab', 'design-taste-assets', 'design-engineering-graph', 'openui-generative-surfaces'] },
    ],
    rules: [
      'Preserve approved product identity and design tokens; load only the matching sub-pack skills.',
      'Verify visual states, responsive sizing, reduced-motion, and accessibility on the affected screen.',
    ],
  },
  'independent-reviewer': {
    id: 'independent-reviewer',
    title: 'Independent Reviewer',
    description: 'Read-only, fresh-context independent code and risk auditor from a different model family than the builder.',
    writeAccess: 'read-only',
    claudeTools: 'Read, Glob, Grep, Bash',
    codexSandbox: 'read-only',
    taskKeywords: ['review', 'audit', 'interrogate', 'check diff', 'inspect pr', 'code review', 'security review', 'zero defect', 'whats missing', "what's missing", 'blind spot', 'gap analysis', 'gaps', 'production ready', 'readiness'],
    coreSkills: ['bg-review', 'bg-full-spectrum-audit', 'interrogate', 'whats-missing'],
    subPacks: [
      { id: 'model-opus', keywords: ['opus'], skills: ['review-opus'] },
      { id: 'model-fable', keywords: ['fable'], skills: ['review-fable'] },
      { id: 'model-gpt', keywords: ['gpt', 'astra', 'sol', 'codex'], skills: ['review-gpt'] },
      { id: 'model-gemini', keywords: ['gemini', 'neon', 'carbon', 'argon'], skills: ['review-gemini'] },
      { id: 'risk-audit', keywords: ['release', 'money', 'billing', 'security', 'privacy', 'risk', 'deploy', 'prod', 'zero-defect', 'decision'], skills: ['risky-decisions', 'jev-quality', 'jev-risk', 'bg-zero-defect-gate'] },
    ],
    rules: [
      'Strictly read-only: never edit product files; report concrete defects with file:line and reproduction.',
      'Reject unrequested scope creep, split state ownership, missing timeouts, opaque errors, coupling/bloat, and mock-only release claims.',
    ],
  },
  'live-verifier': {
    id: 'live-verifier',
    title: 'Live Verifier & Release Operator',
    description: 'Real-surface verification and safe release operator. Tests live web, CLI, or mobile flows to prove Built, Reached, and Used separately.',
    writeAccess: 'verify-tools',
    claudeTools: 'Read, Glob, Grep, Bash',
    codexSandbox: 'workspace-write',
    taskKeywords: ['verify', 'live', 'browser', 'playwright', 'chrome', 'e2e', 'expo', 'simulator', 'device', 'phone', 'deploy', 'ship', 'release', 'merge', 'rollout', 'rollback', 'smoke', 'cli harness', 'verification skill'],
    coreSkills: ['principle-prove-it-works', 'bg-check-it-before-release', 'bg-outcome-evals', 'whats-missing'],
    subPacks: [
      { id: 'browser-ui', keywords: ['browser', 'web', 'page', 'url', 'chrome', 'screenshot', 'site', 'playwright'], skills: ['use-my-browser', 'control-ui'] },
      { id: 'cli', keywords: ['cli', 'terminal', 'tui', 'stdio'], skills: ['control-cli'] },
      { id: 'mobile', keywords: ['mobile', 'expo', 'ios', 'android', 'simulator', 'device', 'phone'], skills: ['bg-expo-testing'] },
      { id: 'harness', keywords: ['feature map', 'verification skill', 'harness', 'e2e'], skills: ['create-verification-skill', 'maintain-verification-skill'] },
      { id: 'release', keywords: ['deploy', 'ship', 'release', 'merge', 'rollout', 'rollback', 'publish', 'live'], skills: ['land-it', 'bg-ship-and-recover'] },
    ],
    rules: [
      'Prove Built, Reached, and Used separately on the real running app, never from unit tests or mocks alone.',
      'Check customer-outcome health counters (stuck orders, failed runs) and block marking any release complete without real signed-in Used evidence.',
    ],
  },
  'research-scout': {
    id: 'research-scout',
    title: 'Research & Discovery Scout',
    description: 'Read-only web and UX research scout. Compares real competitors and selects only the 1-3 relevant UX/discovery methods needed.',
    writeAccess: 'read-only-web',
    claudeTools: 'Read, Glob, Grep, WebSearch, WebFetch',
    codexSandbox: 'read-only',
    taskKeywords: ['research', 'competitor', 'competitive', 'market', 'benchmark', 'study', 'discovery', 'ux research', 'survey', 'interview', 'persona', 'journey', 'heuristic', 'funnel', 'analytics', 'a/b', 'experiment', 'jtbd', 'workflow scan'],
    coreSkills: ['research-scout-ground-truth', 'verified-truth-research', 'discovery-research-engine'],
    subPacks: [
      { id: 'competitive', keywords: ['competitor', 'rival', 'compare', 'benchmark', 'market'], skills: ['research-owl-competitive-analysis', 'jev-research'] },
      { id: 'ux-discovery', keywords: ['journey', 'persona', 'empathy', 'blueprint', 'jtbd', 'jobs to be done', 'opportunity', 'experience map'], skills: ['research-owl-jobs-to-be-done', 'research-owl-journey-map', 'research-owl-experience-map', 'research-owl-service-blueprint', 'research-owl-user-persona', 'research-owl-empathy-map', 'research-owl-opportunity-framework'] },
      { id: 'ux-eval', keywords: ['heuristic', 'funnel', 'retention', 'analytics', 'metric', 'kpi', 'experiment', 'a/b', 'triangulation'], skills: ['research-owl-heuristic-evaluation', 'research-owl-behavioural-analytics', 'research-owl-qual-quant-triangulation', 'research-owl-metrics-definition', 'research-owl-a-b-test-design'] },
      { id: 'ux-studies', keywords: ['usability', 'test plan', 'scenario', 'interview', 'survey', 'diary', 'click test', 'card sort', 'affinity', 'information architecture', 'concept', 'prototype strategy', 'repository'], skills: ['research-owl-usability-test-plan', 'research-owl-test-scenario', 'research-owl-interview-script', 'research-owl-summarize-interview', 'research-owl-survey-design', 'research-owl-diary-study-plan', 'research-owl-click-test-plan', 'research-owl-card-sort-analysis', 'research-owl-affinity-diagram', 'research-owl-accessibility-test-plan', 'research-owl-information-architecture', 'research-owl-concept-selection', 'research-owl-parallel-concepts', 'research-owl-prototype-strategy', 'research-owl-research-repository'] },
      { id: 'ops-domain', keywords: ['report', 'spreadsheet', 'contract', 'campaign', 'automation', 'recurring', 'workflow scan'], skills: ['domain-work-factory', 'workflow-scan'] },
    ],
    rules: [
      'Separate observed primary-source facts from interpretation and gaps; never fabricate URLs or competitor features.',
      'Select only the 1-3 exact UX/research methods needed for the question; never dump all research skills.',
    ],
  },
};

function scoreKeywords(haystack, keywords = []) {
  let score = 0;
  for (const kw of keywords) {
    if (haystack.includes(kw)) score += kw.includes(' ') ? 3 : 2;
  }
  return score;
}

function scoreSpecialist(spec, taskLower, filesLower) {
  let score = scoreKeywords(taskLower, spec.taskKeywords);
  for (const hint of spec.fileHints || []) {
    if (filesLower.some(f => f.includes(hint))) score += 3;
  }
  return score;
}

function chooseSpecialistId({ task = '', files = [], specialist = '' } = {}) {
  const explicit = String(specialist || '').trim().toLowerCase().replace(/^bgz-/, '');
  if (explicit && SPECIALISTS[explicit]) return { id: explicit, reason: 'explicitly selected' };
  const taskLower = String(task || '').toLowerCase();
  const filesLower = (Array.isArray(files) ? files : []).map(f => String(f || '').toLowerCase().replace(/\\/g, '/'));
  let bestId = 'feature-builder';
  let bestScore = -1;
  for (const spec of Object.values(SPECIALISTS)) {
    const s = scoreSpecialist(spec, taskLower, filesLower);
    if (s > bestScore) { bestScore = s; bestId = spec.id; }
  }
  return { id: bestId, reason: bestScore > 0 ? `matched task/files (score ${bestScore})` : 'default builder fallback' };
}

function pickSubPackSkills(spec, haystack) {
  const ranked = [];
  for (const pack of spec.subPacks || []) {
    const packScore = scoreKeywords(haystack, pack.keywords);
    if (packScore <= 0) continue;
    for (const sk of pack.skills) {
      const tokens = sk.replace(/^research-owl-|^design-/, '').split('-').filter(t => t.length > 2);
      const itemScore = packScore + scoreKeywords(haystack, tokens);
      ranked.push({ skill: sk, score: itemScore });
    }
  }
  ranked.sort((a, b) => b.score - a.score);
  return ranked.map(r => r.skill);
}

export const MAX_MATCHED_SKILLS = 3;
export const MODEL_TIERS = ['small', 'strong', 'frontier'];

// Capability tiers only: a model card or the lead's live pool decides which model fills a tier.
const TIER_GUIDANCE = {
  architect: { base: 'frontier', minimum: 'strong', why: 'cross-module design trade-offs need the strongest available reasoning' },
  'feature-builder': { base: 'strong', minimum: 'small', why: 'scoped builds suit a strong model; a small one is enough for a fenced job of at most 3 files under locked tests' },
  'bug-surgeon': { base: 'strong', minimum: 'strong', why: 'an unproven root cause needs a model that can hold the whole failure path' },
  'design-craftsperson': { base: 'strong', minimum: 'strong', why: 'visual and interaction judgment across states' },
  'independent-reviewer': { base: 'frontier', minimum: 'strong', why: 'adversarial review works best on the strongest available model from a different family than the builder' },
  'live-verifier': { base: 'strong', minimum: 'small', why: 'real-surface checks follow a script; a small model is enough for a fixed smoke run' },
  'research-scout': { base: 'strong', minimum: 'small', why: 'source collection can be bulk work; synthesis and comparison need a strong model' },
};
const RISK_WORDS = ['payment', 'billing', 'money', 'credit', 'auth', 'login', 'security', 'privacy', 'migration', 'data loss', 'delete', 'concurrency', 'race', 'recovery', 'rollback', 'production'];
const NARROW_WORDS = ['fenced', 'rename', 'typo', 'copy change', 'bulk', 'chunk', 'smoke', 'collect', 'inventory'];

const tierRank = tier => Math.max(0, MODEL_TIERS.indexOf(String(tier || '').toLowerCase()));

/**
 * Recommend a capability tier for one job. Never names a model or provider.
 * cardTier is the tier of the model the lead is about to use, when known.
 */
export function recommendModelTier({ specialist = '', task = '', files = [], cardTier = '' } = {}) {
  const id = String(specialist || '').replace(/^bgz-/, '');
  const guide = TIER_GUIDANCE[id] || TIER_GUIDANCE['feature-builder'];
  const taskLower = String(task || '').toLowerCase();
  const fileCount = Array.isArray(files) ? files.length : 0;
  const risks = RISK_WORDS.filter(word => taskLower.includes(word));
  const narrow = NARROW_WORDS.some(word => taskLower.includes(word)) || (fileCount > 0 && fileCount <= 3);
  const { rank, minimum, signals } = adjustTier(guide, { risks, narrow, fileCount });
  const out = { recommended: MODEL_TIERS[rank], minimum: MODEL_TIERS[minimum], reason: guide.why, signals };
  return cardTier ? { ...out, ...cardFit(cardTier, minimum) } : out;
}

function adjustTier(guide, { risks, narrow, fileCount }) {
  const signals = [];
  let rank = tierRank(guide.base);
  let minimum = tierRank(guide.minimum);
  if (risks.length) {
    rank = Math.min(MODEL_TIERS.length - 1, rank + 1);
    minimum = Math.max(minimum, tierRank('strong'));
    signals.push('risk words: ' + risks.slice(0, 4).join(', '));
  } else if (narrow && minimum < rank) {
    rank = minimum;
    signals.push(fileCount ? 'narrow scope: ' + fileCount + ' file(s)' : 'narrow, scripted task');
  }
  if (fileCount > 3 && rank < tierRank('strong')) {
    rank = tierRank('strong');
    signals.push('more than 3 files');
  }
  return { rank, minimum, signals };
}

function cardFit(cardTier, minimum) {
  const have = tierRank(cardTier);
  if (have >= minimum) return { cardTier: MODEL_TIERS[have], fit: 'ok' };
  return {
    cardTier: MODEL_TIERS[have],
    fit: 'below-minimum',
    advice: 'Route this job to a ' + MODEL_TIERS[minimum] + '-tier (or higher) model from the live pool.',
  };
}

/**
 * Deterministic zero-cost matcher: 1 specialist profile and 1 to 3 skills.
 * Order: the specialist's primary method, the order's own named skills, the sub-pack skills the task
 * actually triggers, then the second core method only when nothing more specific matched.
 */
export function matchSpecialistAndSkills({ task = '', files = [], specialist = '', extraSkills = [], model = '', cardTier = '' } = {}) {
  const picked = chooseSpecialistId({ task, files, specialist });
  const spec = SPECIALISTS[picked.id];
  const fileList = Array.isArray(files) ? files : [];
  const haystack = `${task} ${fileList.join(' ')} ${model}`.toLowerCase();

  const chosen = new Set([spec.coreSkills[0]]);
  const extras = (Array.isArray(extraSkills) ? extraSkills : []).map(s => String(s || '').trim()).filter(Boolean).slice(0, 2);
  for (const ex of extras) chosen.add(ex);
  for (const sk of pickSubPackSkills(spec, haystack)) {
    if (chosen.size >= MAX_MATCHED_SKILLS) break;
    chosen.add(sk);
  }
  if (chosen.size < 2 && spec.coreSkills[1]) chosen.add(spec.coreSkills[1]);
  const skills = [...chosen].slice(0, MAX_MATCHED_SKILLS);
  return {
    specialist: spec.id,
    profile: 'bgz-' + spec.id,
    title: spec.title,
    writeAccess: spec.writeAccess,
    sandbox: spec.codexSandbox,
    allowedTools: spec.claudeTools,
    skills,
    onDemandSkills: spec.coreSkills.filter(sk => !skills.includes(sk)),
    modelTier: recommendModelTier({ specialist: spec.id, task, files: fileList, cardTier }),
    reason: picked.reason,
  };
}

function collectAllMappedSkills() {
  const mapped = new Set(ORCHESTRATOR_CORE_SKILLS);
  for (const spec of Object.values(SPECIALISTS)) {
    for (const sk of spec.coreSkills) mapped.add(sk);
    for (const pack of spec.subPacks || []) {
      for (const sk of pack.skills) mapped.add(sk);
    }
  }
  return mapped;
}

const skillPathCache = new Map();

function readSkillHeaderName(skillMdPath) {
  try {
    const fd = fs.openSync(skillMdPath, 'r');
    const buf = Buffer.alloc(1024);
    const bytes = fs.readSync(fd, buf, 0, 1024, 0);
    fs.closeSync(fd);
    const head = buf.toString('utf8', 0, bytes);
    const match = /^(?:\uFEFF)?---\s*\r?\n([\s\S]*?)\r?\n---/.exec(head);
    if (!match) return '';
    const nameMatch = /^name:\s*([^\r\n]+)/m.exec(match[1]);
    return nameMatch ? nameMatch[1].trim().replace(/^["']|["']$/g, '') : '';
  } catch {
    return '';
  }
}

function getSkillDiskMap(pluginRoot = DEFAULT_PLUGIN_ROOT) {
  if (skillPathCache.has(pluginRoot)) return skillPathCache.get(pluginRoot);
  const skillsDir = path.join(pluginRoot, 'skills');
  const byName = new Map();
  if (fs.existsSync(skillsDir)) {
    for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const mdPath = path.join(skillsDir, entry.name, 'SKILL.md');
      if (!fs.existsSync(mdPath)) continue;
      const canonical = readSkillHeaderName(mdPath) || entry.name;
      if (!byName.has(canonical)) byName.set(canonical, mdPath);
    }
  }
  skillPathCache.set(pluginRoot, byName);
  return byName;
}

export function resolveSkillPath(name, pluginRoot = DEFAULT_PLUGIN_ROOT) {
  const direct = path.join(pluginRoot, 'skills', name, 'SKILL.md');
  if (fs.existsSync(direct)) return direct;
  return getSkillDiskMap(pluginRoot).get(name) || '';
}

export function verifySkillCoverage(pluginRoot = DEFAULT_PLUGIN_ROOT) {
  skillPathCache.delete(pluginRoot);
  const onDisk = [...getSkillDiskMap(pluginRoot).keys()].sort();
  const mapped = collectAllMappedSkills();
  const diskSet = new Set(onDisk);
  const unmapped = onDisk.filter(s => !mapped.has(s));
  const missing = [...mapped].filter(s => !diskSet.has(s)).sort();
  return { ok: unmapped.length === 0 && missing.length === 0, totalOnDisk: onDisk.length, totalMapped: mapped.size, unmapped, missing };
}

function renderProfileBody(spec) {
  const packSummary = (spec.subPacks || []).map(p => `- ${p.id}: ${p.skills.join(', ')}`).join('\n');
  return [
    `You are the BGZFLOW ${spec.title} specialist (${spec.writeAccess}).`,
    '',
    '## Core Skills (read first)',
    ...spec.coreSkills.map(s => `- ${s}`),
    '',
    '## Conditional Sub-Packs (load only what the order attaches)',
    packSummary,
    '',
    '## Standing Engineering Rules',
    ...spec.rules.map(r => `- ${r}`),
    '',
    '## Model Tier',
    `- Recommended ${TIER_GUIDANCE[spec.id].base}, minimum ${TIER_GUIDANCE[spec.id].minimum}: ${TIER_GUIDANCE[spec.id].why}.`,
    '- A tier is a capability level, not a model: the lead fills it from whichever authorised models are available.',
  ].join('\n');
}

function renderClaudeAgentMd(spec) {
  return [
    '---',
    `name: bgz-${spec.id}`,
    `description: ${spec.description}`,
    `tools: ${spec.claudeTools}`,
    '---',
    '',
    renderProfileBody(spec),
    '',
  ].join('\n');
}

function renderCodexAgentToml(spec) {
  const esc = str => JSON.stringify(str);
  return [
    `name = ${esc('bgz-' + spec.id)}`,
    `description = ${esc(spec.description)}`,
    `sandbox_mode = ${esc(spec.codexSandbox)}`,
    `developer_instructions = ${esc(renderProfileBody(spec))}`,
    '',
  ].join('\n');
}

export function syncNativeSpecialistProfiles({ pluginRoot = DEFAULT_PLUGIN_ROOT, home = os.homedir() } = {}) {
  const claudeDir = path.join(home, '.claude', 'agents');
  const codexDir = path.join(home, '.codex', 'agents');
  const pluginAgentsDir = path.join(pluginRoot, 'agents');
  for (const dir of [claudeDir, codexDir, pluginAgentsDir]) fs.mkdirSync(dir, { recursive: true });

  const written = [];
  for (const spec of Object.values(SPECIALISTS)) {
    const md = renderClaudeAgentMd(spec);
    const toml = renderCodexAgentToml(spec);
    const paths = [
      path.join(claudeDir, `bgz-${spec.id}.md`),
      path.join(pluginAgentsDir, `bgz-${spec.id}.md`),
      path.join(codexDir, `bgz-${spec.id}.toml`),
    ];
    fs.writeFileSync(paths[0], md, 'utf8');
    fs.writeFileSync(paths[1], md, 'utf8');
    fs.writeFileSync(paths[2], toml, 'utf8');
    written.push(...paths);
  }
  return { ok: true, profiles: Object.keys(SPECIALISTS).length, filesWritten: written.length };
}

const SPEC_VALUE_OPTS = { '--task': 'task', '--files': 'files', '--specialist': 'specialist', '--model': 'model', '--extra': 'extra' };

function parseSpecialistArgs(args = []) {
  const sub = args[0] && !args[0].startsWith('-') ? args[0] : 'list';
  const opts = { sub, task: '', files: '', specialist: '', model: '', extra: '', json: false };
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (SPEC_VALUE_OPTS[a] && args[i + 1]) opts[SPEC_VALUE_OPTS[a]] = args[++i];
    else if (a === '--json') opts.json = true;
  }
  return opts;
}

function runSpecList(opts) {
  const list = Object.values(SPECIALISTS).map(s => ({ id: s.id, title: s.title, writeAccess: s.writeAccess, coreSkills: s.coreSkills }));
  console.log(opts.json ? JSON.stringify(list, null, 2) : list.map(s => `${s.id} (${s.writeAccess}): ${s.coreSkills.join(', ')}`).join('\n'));
  return 0;
}

function runSpecCoverage(opts) {
  const res = verifySkillCoverage();
  console.log(opts.json ? JSON.stringify(res, null, 2) : `Mapped ${res.totalMapped}/${res.totalOnDisk} skills (unmapped: ${res.unmapped.length}, missing: ${res.missing.length})`);
  return res.ok ? 0 : 1;
}

function runSpecSync(opts) {
  const res = syncNativeSpecialistProfiles();
  console.log(opts.json ? JSON.stringify(res) : `Synced ${res.profiles} specialist profiles (${res.filesWritten} files).`);
  return 0;
}

function splitCsv(raw) {
  return raw ? raw.split(',').map(s => s.trim()).filter(Boolean) : [];
}

function runSpecMatch(opts) {
  const res = matchSpecialistAndSkills({
    task: opts.task,
    files: splitCsv(opts.files),
    specialist: opts.specialist,
    extraSkills: splitCsv(opts.extra),
    model: opts.model,
  });
  console.log(opts.json ? JSON.stringify(res, null, 2) : `${res.specialist} (${res.writeAccess}, tier ${res.modelTier.recommended}, minimum ${res.modelTier.minimum}): [${res.skills.join(', ')}] — ${res.reason}`);
  return 0;
}

const SPEC_HANDLERS = {
  list: runSpecList,
  'verify-coverage': runSpecCoverage,
  'sync-profiles': runSpecSync,
  match: runSpecMatch,
};

export function runSpecialistCli(args = []) {
  const opts = parseSpecialistArgs(args);
  const handler = SPEC_HANDLERS[opts.sub];
  if (handler) return handler(opts);
  console.error('Usage: bgz specialist <list|match|sync-profiles|verify-coverage>');
  return 2;
}
