import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Loop guard: notice when an agent repeats itself and stop it before it burns the budget.
// Two independent signals:
//   1. the same call (tool + arguments) repeated inside a sliding window, with thresholds per tool class;
//   2. a "no progress" streak: consecutive attempts that fail in exactly the same way.
// A mutating or external action is cheaper to repeat by accident and costlier when it happens,
// so those classes trip sooner than read-only ones. Two strikes: the strike before the no-progress
// limit warns, the limit halts, and every block or halt carries the next rung of an escalation ladder
// (small -> strong -> frontier -> one bounded cross-family Advisor consult -> founder).

export const TOOL_CLASSES = ['read', 'execute', 'mutate', 'external'];
export const MODEL_TIERS = ['small', 'strong', 'frontier'];
export const DEFAULT_THRESHOLDS = {
  read: { warn: 4, block: 8, halt: 12, noProgress: 3 },
  execute: { warn: 3, block: 5, halt: 8, noProgress: 2 },
  mutate: { warn: 2, block: 3, halt: 5, noProgress: 2 },
  external: { warn: 2, block: 3, halt: 4, noProgress: 2 },
};
export const DEFAULT_WINDOW = 40;
export const EXIT_CODES = { allow: 0, warn: 0, block: 3, halt: 4 };
export const LOOP_GUARD_MARK = 'BGZFLOW loop guard: ';
export const BGZ_CLI = fileURLToPath(new URL('./bgz.mjs', import.meta.url));
const SEVERITY = { allow: 0, warn: 1, block: 2, halt: 3 };

const MUTATE_NAME = /(^|[_.:-])(write|edit|multiedit|notebookedit|apply_patch|patch|delete|remove|rename|move|create|update|insert|replace|save|set)([_.:-]|$)/i;
const EXTERNAL_NAME = /(deploy|publish|send|push|pay|charge|purchase|submit|transfer|merge|release|confirm|approve)/i;
const SHELL_NAME = /^(bash|powershell|pwsh|shell|sh|cmd|exec|execute|run|terminal|command)$/i;
const READ_NAME = /(read|glob|grep|search|list|get|fetch|view|status|page|head|tail|find|show|inspect|query|snapshot)/i;
const SHELL_EXTERNAL = /\b(git\s+push|npm\s+publish|pnpm\s+publish|deploy|wrangler\s+(deploy|publish)|railway\s+up|eas\s+(submit|build|update)|gh\s+pr\s+(create|merge)|curl\s+.*-X\s*(POST|PUT|DELETE|PATCH))\b/i;
const SHELL_MUTATE = /(^|[;&|]\s*)(rm|mv|cp|mkdir|rmdir|del|touch|chmod|chown|sed\s+-i|tee)\b|>>?\s*[^&|\s]|\bgit\s+(commit|add|reset|checkout|merge|rebase|stash|clean|restore|apply)\b|\b(npm|pnpm|yarn)\s+(install|add|remove|i)\b|\b(Remove-Item|Set-Content|Out-File|New-Item|Move-Item|Copy-Item)\b/i;
const SHELL_READ = /^\s*(ls|dir|cat|type|head|tail|grep|rg|find|wc|pwd|echo|which|where|git\s+(status|log|diff|show|rev-parse|ls-files|branch)|node\s+--version|Get-ChildItem|Get-Content|Select-String)\b/i;

function shellClass(command) {
  const text = String(command || '');
  if (SHELL_EXTERNAL.test(text)) return 'external';
  if (SHELL_MUTATE.test(text)) return 'mutate';
  if (SHELL_READ.test(text)) return 'read';
  return 'execute';
}

/** Classify one tool call. An explicit valid `toolClass` on the call wins. */
export function classifyTool(tool, args = {}, toolClass = '') {
  if (TOOL_CLASSES.includes(toolClass)) return toolClass;
  const name = String(tool || '').split(/__/).pop();
  if (SHELL_NAME.test(name)) return shellClass(args && (args.command || args.cmd || args.script));
  if (EXTERNAL_NAME.test(name)) return 'external';
  if (MUTATE_NAME.test(name)) return 'mutate';
  if (READ_NAME.test(name)) return 'read';
  return 'execute';
}

// Family-neutral capability hints: cheap/local/distilled names are small, flagship names are frontier,
// everything else (including unknown names) is a strong general model.
// Tokens must start a name part, so "gemini" is not read as "mini".
const SMALL_MODEL = /(?:^|[^a-z])(?:haiku|mini|nano|lite|flash|small|tiny|local|ollama|lm-?studio|llama|gemma|phi-?\d|deepseek|cheap)|(?:^|[^\d.])(?:[1-9]|[12]\d|3[0-2])b\b/i;
const FRONTIER_MODEL = /(opus|fable|ultra|frontier|heavy|\bpro\b|gpt-?5|grok-?[4-9])/i;

/** Map a model name to small | strong | frontier. Unknown or empty names are `strong`. */
export function inferTierFromModel(model) {
  const name = String(model || '').trim().toLowerCase();
  if (!name) return 'strong';
  if (MODEL_TIERS.includes(name)) return name;
  if (SMALL_MODEL.test(name)) return 'small';
  if (FRONTIER_MODEL.test(name)) return 'frontier';
  return 'strong';
}

const normalTier = (tier, model) => (MODEL_TIERS.includes(tier) ? tier : inferTierFromModel(model));

/** The next rung of the ladder for a model tier; any escalation already spent on this blocker goes to the founder. */
export function escalationFor({ tier = 'strong', escalations = 0, afterEscalation = false } = {}) {
  if (afterEscalation || escalations >= 1) {
    return { kind: 'founder-escalation', nextAction: 'Still blocked after escalation/Advisor consult. Stop and escalate the verified blocker to the founder.' };
  }
  if (tier === 'small') {
    return { kind: 'upgrade-tier', fromTier: 'small', toTier: 'strong', nextAction: 'Hand this slice and exact failure evidence up one tier to a strong model in the live pool.' };
  }
  if (tier === 'frontier') {
    return { kind: 'advisor-consult', fromTier: 'frontier', skill: 'advisor', nextAction: 'Run one bounded read-only Advisor consult from a different model family (or Elephant & Goldfish reset). If still blocked after that, escalate the verified blocker to the founder.' };
  }
  return { kind: 'upgrade-tier', fromTier: 'strong', toTier: 'frontier', skill: 'advisor', nextAction: 'Escalate this slice to a frontier model or run one bounded cross-family Advisor consult before another attempt.' };
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = canonical(value[key]);
    return out;
  }
  return value;
}

const digest = text => crypto.createHash('sha256').update(text).digest('hex').slice(0, 24);

/** Identity of a call: same tool and same arguments, whatever the key order. */
export function callSignature(tool, args = {}) {
  return digest(String(tool || '') + '\n' + JSON.stringify(canonical(args ?? {})));
}

/** Identity of a failure with the volatile parts (numbers, ids, timestamps, temp paths) removed. */
export function failureSignature(error) {
  const text = String(error == null ? '' : (error.message || error))
    .toLowerCase()
    .replace(/\b[0-9a-f]{8,}\b/g, '#')
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 400);
  return text ? digest(text) : '';
}

function freshState() {
  return { version: 1, calls: [], streak: { failure: '', count: 0 }, halted: null, escalation: { key: '', count: 0 } };
}

function mergeThresholds(overrides = {}) {
  const out = {};
  for (const name of TOOL_CLASSES) out[name] = { ...DEFAULT_THRESHOLDS[name], ...(overrides[name] || {}) };
  return out;
}

function repeatAction(count, limits) {
  if (count >= limits.halt) return 'halt';
  if (count >= limits.block) return 'block';
  if (count >= limits.warn) return 'warn';
  return 'allow';
}

function repeatReason(action, toolClass, count, limits) {
  if (action === 'allow') return '';
  const limit = limits[action];
  return 'The same ' + toolClass + ' call has run ' + count + ' times (' + action + ' at ' + limit + '). '
    + (action === 'warn' ? 'Change the arguments or the approach before trying again.' : 'Stop repeating it: read the last result, find why it did not help, and try a different step.');
}

function noProgressReason(count, limit) {
  return 'No progress: ' + count + ' consecutive attempts failed in exactly the same way (halt at ' + limit + '). '
    + 'Stop and re-diagnose the cause before any further attempt.';
}

function strikeReason(count, limit) {
  return 'Strike ' + count + ' of ' + limit + ': the last attempt failed. Change approach before trying again; '
    + 'one more identical failure halts this slice and escalates it.';
}

/**
 * Create a guard. `state` may be a previously saved state object so separate processes share one history.
 * `tier` (or `model`, inferred) chooses the escalation rung; a call may carry its own tier/model.
 */
export function createLoopGuard({ thresholds, window = DEFAULT_WINDOW, state, tier, model, afterEscalation = false } = {}) {
  const limitsByClass = mergeThresholds(thresholds);
  const current = state && state.version === 1 ? state : freshState();
  if (!current.escalation) current.escalation = { key: '', count: 0 };

  const countOf = signature => current.calls.filter(call => call.sig === signature).length;

  function escalate(decision, key, call) {
    const callTier = normalTier(call.tier || tier, call.model || model);
    const escalations = current.escalation.key === key ? current.escalation.count : 0;
    const escalation = escalationFor({ tier: callTier, escalations, afterEscalation: Boolean(call.afterEscalation || afterEscalation) });
    return { ...decision, tier: callTier, escalation, key, reason: decision.reason + ' Escalation (' + escalation.kind + '): ' + escalation.nextAction };
  }

  function decide(toolClass, signature, count, streakCount, call) {
    const limits = limitsByClass[toolClass];
    if (current.halted) return { action: 'halt', reason: current.halted.reason, escalation: current.halted.escalation || null, key: current.halted.key || '' };
    if (streakCount >= limits.noProgress) {
      return escalate({ action: 'halt', reason: noProgressReason(streakCount, limits.noProgress), noProgress: true }, 'failure:' + current.streak.failure, call);
    }
    const action = repeatAction(count, limits);
    if (action === 'block' || action === 'halt') return escalate({ action, reason: repeatReason(action, toolClass, count, limits) }, 'call:' + signature, call);
    if (streakCount >= 1 && streakCount === limits.noProgress - 1 && SEVERITY[action] < SEVERITY.warn) {
      return { action: 'warn', reason: strikeReason(streakCount, limits.noProgress), strike: streakCount };
    }
    return { action, reason: repeatReason(action, toolClass, count, limits) };
  }

  function describe(call) {
    const toolClass = classifyTool(call.tool, call.args, call.toolClass);
    return { toolClass, signature: callSignature(call.tool, call.args) };
  }

  /** Would this call be allowed if it ran now? Records nothing. */
  function check(call = {}) {
    const { toolClass, signature } = describe(call);
    const count = countOf(signature) + 1;
    const decision = decide(toolClass, signature, count, current.streak.count, call);
    return { ...decision, toolClass, count, streak: current.streak.count };
  }

  function updateStreak(ok, error) {
    if (ok) { current.streak = { failure: '', count: 0 }; return; }
    const failure = failureSignature(error);
    const same = failure && failure === current.streak.failure;
    current.streak = { failure, count: same ? current.streak.count + 1 : 1 };
  }

  /** Record a finished call and return the decision for what happens next. */
  function record(call = {}, outcome = {}) {
    const { toolClass, signature } = describe(call);
    const ok = outcome.ok !== false && !outcome.error;
    current.calls.push({ sig: signature, toolClass, ok });
    if (current.calls.length > window) current.calls.splice(0, current.calls.length - window);
    updateStreak(ok, outcome.error);
    const count = countOf(signature);
    // A successful change moves the world on: earlier reads, and runs of a changed thing, are no longer
    // evidence of a loop (re-running a test after a successful edit is progress, not repetition).
    if (ok && toolClass !== 'read') {
      const stale = toolClass === 'execute' ? ['read'] : ['read', 'execute'];
      current.calls = current.calls.filter(entry => !stale.includes(entry.toolClass));
    }
    const decision = decide(toolClass, signature, count, current.streak.count, call);
    if (decision.action === 'halt' && !current.halted) {
      current.halted = { reason: decision.reason, noProgress: Boolean(decision.noProgress), key: decision.key || '', escalation: decision.escalation || null };
    }
    return { ...decision, toolClass, count, streak: current.streak.count };
  }

  /** Clear a halt once the cause has been re-diagnosed. A reason is required so the reset is deliberate. */
  function reset(reason = '') {
    if (!String(reason).trim()) throw new Error('loop-guard reset needs a reason: say what changed in the diagnosis.');
    // The ladder remembers that this blocker already had its escalation, so a repeat goes to the founder.
    if (current.halted && current.halted.key) {
      const same = current.escalation.key === current.halted.key;
      current.escalation = { key: current.halted.key, count: same ? current.escalation.count + 1 : 1 };
    }
    const fresh = freshState();
    current.calls = fresh.calls;
    current.streak = fresh.streak;
    current.halted = null;
    return { action: 'allow', reason: 'reset: ' + String(reason).trim(), escalations: current.escalation.count };
  }

  return { check, record, reset, state: current, thresholds: limitsByClass };
}

/** Load saved state. A missing file is a fresh start; an unreadable one is reported, never silently trusted. */
export function loadGuardState(file) {
  if (!fs.existsSync(file)) return { state: freshState(), diagnostic: '' };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && parsed.version === 1 && Array.isArray(parsed.calls)) return { state: parsed, diagnostic: '' };
    return { state: freshState(), diagnostic: 'loop-guard state at ' + file + ' has an unknown shape; started fresh.' };
  } catch (error) {
    return { state: freshState(), diagnostic: 'loop-guard state at ' + file + ' could not be read (' + error.message + '); started fresh.' };
  }
}

/** Save through a temporary file so a concurrent reader never sees half-written JSON. */
export function saveGuardState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.' + process.pid + '.tmp';
  try {
    fs.writeFileSync(temp, JSON.stringify(state), 'utf8');
    fs.renameSync(temp, file);
  } finally {
    if (fs.existsSync(temp)) fs.rmSync(temp, { force: true });
  }
}

const OFF_VALUES = new Set(['0', 'false', 'off', 'disabled']);
const isOff = value => value === false || (typeof value === 'string' && OFF_VALUES.has(value.trim().toLowerCase()));

export const defaultConfigPath = () => path.join(os.homedir(), '.bgzflow', 'config.json');
export const defaultStateDir = () => path.join(os.homedir(), '.bgzflow', 'loop-guard');

/** On by default. Off when BGZFLOW_LOOP_GUARD is 0/false/off/disabled or ~/.bgzflow/config.json says loopGuard: false/'off'. */
export function isLoopGuardEnabled({ env = process.env, configPath = defaultConfigPath() } = {}) {
  if (isOff(String(env.BGZFLOW_LOOP_GUARD ?? ''))) return false;
  try {
    if (configPath && fs.existsSync(configPath) && isOff(JSON.parse(fs.readFileSync(configPath, 'utf8'))?.loopGuard)) return false;
  } catch { /* an unreadable config leaves the default (on) in place */ }
  return true;
}

/** Per-session state file outside every project repo. The key is reduced to a safe file name. */
export function loopGuardStatePath(key, { dir } = {}) {
  const safe = String(key || '').replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[._]+/, '').slice(0, 120) || 'unknown-session';
  return path.join(dir || defaultStateDir(), safe + '.json');
}

/** How to clear a halt, shown wherever the guard stops something. */
export function loopGuardClearHint(file) {
  return 'To clear it after changing approach: node "' + BGZ_CLI + '" loop-guard reset --state "' + file + '" --reason "<what changed>". '
    + 'To switch the guard off: set BGZFLOW_LOOP_GUARD=off for the host, or "loopGuard": false in ~/.bgzflow/config.json.';
}

const RECOVERY_SEGMENT = /(?:^|[\s"'\\/])bgz(?:\.mjs)?["']?\s+(?:loop-guard|audit)(?=\s|$)/i;
const HARMLESS_SEGMENT = /^\s*(?:cd|Set-Location|pushd|popd|echo|Write-Output)\b|^\s*$/i;
const STATE_PATH = /\.bgzflow[\\/]+loop-guard/i;

/** Recovery and inspection commands the guard must never block or count: bgz loop-guard, bgz audit, reading guard state. */
export function isGuardRecoveryCommand(command) {
  const text = String(command || '');
  if (!text.trim()) return false;
  // Separators inside quotes (a --reason "a; b") do not split the command.
  const separator = /&&|\|\||[;|\r\n]/g;
  const segments = text.replace(/"[^"]*"|'[^']*'/g, quoted => quoted.replace(separator, ' ')).split(separator);
  let found = false;
  for (const segment of segments) {
    if (RECOVERY_SEGMENT.test(segment) || (STATE_PATH.test(segment) && shellClass(segment) === 'read')) { found = true; continue; }
    if (!HARMLESS_SEGMENT.test(segment)) return false;
  }
  return found;
}

const USAGE = [
  'Usage: bgz loop-guard <check|record|status|reset> --state <file> [options]',
  '',
  '  check   --tool <name> [--args <json>] [--class read|execute|mutate|external]',
  '  record  --tool <name> [--args <json>] [--class <c>] [--ok | --error <text>]',
  '          check/record also take [--tier small|strong|frontier] [--model <name>] [--after-escalation]',
  '  status',
  '  reset   --reason <what changed in the diagnosis>',
  '',
  'A block or halt names the next escalation step: small -> strong -> frontier -> Advisor consult -> founder.',
  'Exit code: 0 allow or warn, 3 block, 4 halt, 2 usage error.',
].join('\n');

function parseGuardArgs(args) {
  const opts = { sub: args[0] || '', state: '', tool: '', args: '{}', toolClass: '', ok: true, error: '', reason: '', tier: '', model: '', afterEscalation: false };
  const valueFlags = { '--state': 'state', '--tool': 'tool', '--args': 'args', '--class': 'toolClass', '--error': 'error', '--reason': 'reason', '--tier': 'tier', '--model': 'model' };
  for (let index = 1; index < args.length; index += 1) {
    const flag = args[index];
    if (valueFlags[flag]) {
      if (args[index + 1] === undefined) throw new Error('Missing value for ' + flag);
      index += 1;
      opts[valueFlags[flag]] = args[index];
    } else if (flag === '--after-escalation') {
      opts.afterEscalation = true;
    } else if (flag !== '--ok') {
      throw new Error('Unknown option: ' + flag);
    }
  }
  if (opts.tier && !MODEL_TIERS.includes(opts.tier)) throw new Error('--tier must be one of ' + MODEL_TIERS.join(', '));
  if (opts.error) opts.ok = false;
  return opts;
}

function parseCallArgs(raw) {
  try { return JSON.parse(raw); }
  catch (error) { throw new Error('--args is not valid JSON: ' + error.message); }
}

function runGuardCommand(opts, write) {
  const { state, diagnostic } = loadGuardState(path.resolve(opts.state));
  const guard = createLoopGuard({ state });
  if (diagnostic) write(JSON.stringify({ diagnostic }));
  if (opts.sub === 'status') {
    write(JSON.stringify({ halted: guard.state.halted, calls: guard.state.calls.length, streak: guard.state.streak.count, escalations: guard.state.escalation.count }));
    return 0;
  }
  if (opts.sub === 'reset') {
    const result = guard.reset(opts.reason);
    saveGuardState(path.resolve(opts.state), guard.state);
    write(JSON.stringify(result));
    return 0;
  }
  if (!opts.tool) throw new Error('Missing --tool.');
  const call = { tool: opts.tool, args: parseCallArgs(opts.args), toolClass: opts.toolClass, tier: opts.tier, model: opts.model, afterEscalation: opts.afterEscalation };
  const result = opts.sub === 'check' ? guard.check(call) : guard.record(call, { ok: opts.ok, error: opts.error });
  if (opts.sub === 'record') saveGuardState(path.resolve(opts.state), guard.state);
  write(JSON.stringify(result));
  return EXIT_CODES[result.action];
}

export function runLoopGuardCli(args = [], { write = console.log, writeErr = console.error } = {}) {
  if (!args.length || ['help', '--help', '-h'].includes(args[0])) { write(USAGE); return 0; }
  try {
    const opts = parseGuardArgs(args);
    if (!['check', 'record', 'status', 'reset'].includes(opts.sub)) throw new Error('Unknown loop-guard command: ' + opts.sub);
    if (!opts.state) throw new Error('Missing --state <file>.');
    return runGuardCommand(opts, write);
  } catch (error) {
    writeErr('loop-guard: ' + error.message);
    return 2;
  }
}
