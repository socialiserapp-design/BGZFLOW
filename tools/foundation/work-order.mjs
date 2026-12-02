import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { updateJob, readJobs, renderProject } from './board.mjs';
import { captureLiveAttempt } from './training-harvester.mjs';
import { matchSpecialistAndSkills, recommendModelTier, resolveSkillPath, MAX_MATCHED_SKILLS } from './specialists.mjs';
import { SHIPPED_CARDS, resolveModelCard, renderPacket, insertPlaceholders, launcherPlaceholders } from './work-order-packet.mjs';
import { judgeOrder, renderVerdict, gitStatus, isSkipped, fileHash, runWorker } from './work-order-judge.mjs';

export { resolveModelCard, judgeOrder, renderVerdict };

const dir = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(dir, '..', '..');
const GIT_TIMEOUT_MS = 120000;

// Headings a lead may reasonably write for the same section. A trailing "(...)" or ":" note is ignored.
const HEADING_ALIASES = {
  'done when': 'done means', 'definition of done': 'done means', constraints: 'rules', context: 'what exists',
  'only edit': 'only touch', 'allowed files': 'only touch', 'report back': 'handback',
  'non goals': 'non-goals', 'do not add': 'non-goals',
  'should this exist': 'should this exist?', 'design verdict': 'should this exist?',
  'reference code': 'reference', 'working reference': 'reference',
};

function sections(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const header = [];
  const map = new Map();
  let current = null;
  for (const line of lines) {
    const match = /^##\s+(.+?)\s*$/.exec(line);
    if (match) {
      const key = match[1].toLowerCase().replace(/\s*[(:].*$/, '').trim();
      current = { title: match[1], body: [] };
      map.set(HEADING_ALIASES[key] || key, current);
    } else if (current) {
      current.body.push(line);
    } else {
      header.push(line);
    }
  }
  for (const section of map.values()) section.text = section.body.join('\n');
  return { header: header.join('\n'), map };
}

function stripCode(text) {
  return String(text).replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]*`/g, ' ');
}

function pathLines(text) {
  return String(text).split('\n').map(line => line.trim()).filter(Boolean)
    .map(line => line.replace(/^[-*+]\s+/, '').replace(/^\d+[.)]\s+/, '').replace(/`/g, '').trim())
    .filter(Boolean);
}

function isPathLine(line) {
  return /\S/.test(line) && (!/\s/.test(line) || line.includes('/'));
}

const ORDER_CITATION = /(?:^|[\s`(])(?:[\w@.-]+[\\/])*[\w@.-]+\.[a-zA-Z\d]+:[1-9]\d*(?:-[1-9]\d*)?(?=$|[\s`,).;])/m;

function validReference(text) {
  return ORDER_CITATION.test(text) || /https?:\/\/[^\s<>]+/i.test(text)
    || /\bnone found:\s*\S[^\n]*/i.test(text);
}

function hasCurrentCode(text) {
  const snippets = [...text.matchAll(/```[^\n]*\n([\s\S]*?)```|~~~[^\n]*\n([\s\S]*?)~~~|^ {4}(.+)$|`([^`\n]+)`/gm)];
  return snippets.some(match => {
    const code = match.slice(1).find(value => value !== undefined) || '';
    return code.replace(/(?:[\w@.-]+[\\/])*[\w@.-]+\.[a-zA-Z\d]+:\d+(?:-\d+)?/g, '').trim().length > 0;
  });
}

function hasNewDebtCheck(text) {
  const ownership = /\b(?:existing|OSS|open[- ]source|packages?)\b/i.test(text)
    && /\bno[^\n.!?;]{0,100}(?:duplicate|owner|implementation|package|solution|module|component)\b|\b(?:nothing|none|no implementation|no package)[^\n.!?;]{0,40}(?:handles|owns|serves|meets|satisfies|provides|duplicates)\b/i.test(text);
  const isolation = /\b(?:isolated|isolation|own (?:isolated )?(?:module|box)|separate module)\b/i.test(text)
    && !/\b(?:not|never|no)[^\n.!?;,]{0,25}\b(?:isolated|isolation|own module|separate module)\b/i.test(text);
  const goal = /\bgoal[- ]aligned\b|\buser(?:'s)? goal\b|\b(?:enables?|allows?|helps?) (?:the )?user\b/i.test(text)
    && !/\b(?:not|never|no)[^\n.!?;,]{0,25}\b(?:goal[- ]aligned|user(?:'s)? goal|enables?|allows?|helps?)\b/i.test(text);
  return ownership && isolation && goal;
}

function lintFoundation(map, header, role, specialist, cwd) {
  const body = name => map.get(name)?.text || '';
  const errors = [];
  const context = body('root cause') || body('what exists');
  const intent = [header, body('goal'), body('role'), role].join('\n');
  const bugfix = /\b(?:bgz-)?bug-surgeon\b/i.test(specialist || body('specialist'))
    || /\b(?:fix(?:ing|es)?|bug[- ]?fix|bug|repair|regression)\b/i.test(intent);
  const design = body('should this exist?').trim();
  // new: may skip the trace only for explicitly scoped paths that do not exist yet.
  const scope = [body('goal'), context, body('only touch')].join('\n');
  const files = pathLines(body('only touch'));
  const greenfield = !bugfix && /^new:\s*\S/i.test(design)
    && files.length > 0
    && !/\b(?:modify|modifying|edit|editing|change|changing|update|updating|replace|replacing|extend|extending|refactor|refactoring)\s+(?:the\s+)?(?:existing\b|\S+\.[a-z\d]+\b)/i.test(scope)
    && !files.some(file => /[*?{}[\]]/.test(file) || fs.existsSync(path.resolve(cwd, file)));
  if (bugfix && !map.has('root cause')) errors.push('Bugfix orders require ## Root cause; ## What exists cannot substitute.');
  const traced = bugfix ? body('root cause') : context;
  if (!greenfield && !ORDER_CITATION.test(traced)) errors.push('## Root cause (or ## What exists for builds) needs a current path:line citation.');
  if (bugfix && !hasCurrentCode(traced)) {
    errors.push('## Root cause needs pasted current code in a fenced, indented or backticked snippet.');
  }
  if (!map.has('should this exist?')) errors.push('Missing section: ## Should this exist?.');
  else if (!/^[ \t]*(?:[-*][ \t]+)?(?:verdict:[ \t]*)?(?:keep|untangle|replace)\b[ \t]*[:.\-–—]?[ \t]+\S[^\n]*/im.test(design.replace(/\*\*/g, ''))) {
    const debtChecked = greenfield && hasNewDebtCheck(design);
    if (!debtChecked) errors.push('## Should this exist? needs keep, untangle or replace with a reason; pure greenfield new: needs the existing/OSS duplicate, isolated module and user-goal debt checks.');
  }
  if (!map.has('reference')) errors.push('Missing section: ## Reference.');
  else if (!validReference(body('reference'))) errors.push('## Reference needs working code at path:line, a URL, or none found: <where searched>.');
  // God-file work-order gate: refuse patching a >600-line source file under verdict "keep" without an untangle/split/waiver plan.
  const isKeepVerdict = /^[ \t]*(?:[-*][ \t]+)?(?:verdict:[ \t]*)?keep\b/im.test(design.replace(/\*\*/g, ''));
  const hasSplitOrWaiver = /\b(?:split|extract|untangle|shrink|delete|waiver)\b/i.test(design + '\n' + body('goal'));
  if (isKeepVerdict && !hasSplitOrWaiver && files.length) {
    const codeExt = /\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|swift|kt|java|cs|rb|php|vue|svelte)$/i;
    const testPath = /(?:^|\/)(?:__tests__|tests?|fixtures|mocks|e2e)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
    for (const rel of files) {
      if (!codeExt.test(rel) || testPath.test(rel)) continue;
      const abs = path.resolve(cwd, rel);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
      const lineCount = fs.readFileSync(abs, 'utf8').split(/\r?\n/).length;
      if (lineCount > 600) {
        errors.push(`## Only touch targets god file "${rel}" (${lineCount} lines > 600) under verdict "keep". Use "untangle"/"replace" to split it first, or record an explicit waiver for a tiny hotfix.`);
      }
    }
  }
  return errors;
}

export function lintOrder(text, { role = 'build', specialist = '', cwd = process.cwd() } = {}) {
  const { map, header } = sections(text);
  const body = name => (map.get(name) ? map.get(name).text : '');
  const errors = [];
  const warnings = [];

  for (const name of ['goal', 'done means', 'rules', 'handback']) {
    if (!map.has(name)) errors.push('Missing section: ## ' + name.replace(/\b\w/g, c => c.toUpperCase()) + '.');
  }
  if (!map.has('root cause') && !map.has('what exists')) {
    errors.push('Missing section: ## Root cause (or ## What exists).');
  }
  if (role !== 'review') {
    errors.push(...lintFoundation(map, header, role, specialist, cwd));
    const only = map.get('only touch');
    if (!only) errors.push('Missing section: ## Only touch.');
    else if (!pathLines(only.text).length) errors.push('## Only touch lists no path.');
  }
  const doneBody = body('done means');
  if (!/```[\s\S]*?```/.test(doneBody) && !/`[^`]*`/.test(doneBody)) {
    errors.push('## Done means needs a command in a fenced block or backticks.');
  }
  const rulesBody = body('rules');
  const numbered = rulesBody.split('\n').filter(line => /^\s*\d+[.)]\s+/.test(line)).length;
  if (numbered > 7) errors.push('## Rules has more than 7 rules (' + numbered + ').');

  if (!/stop/i.test(rulesBody)) warnings.push('## Rules never say "stop".');
  if (role !== 'review' && !map.has('non-goals')) {
    warnings.push('## Non-goals is missing; list what must not be added to prevent scope bloat.');
  }
  if (/\bgo read\b|\bread the file\b|\bsee file\b|\brefer to\b/i.test(stripCode(text))) {
    warnings.push('The order points at files instead of pasting them; paste what the worker needs.');
  }
  const handback = body('handback').toLowerCase();
  if (/(verdict|rating|score)/.test(handback) && !/no verdict/.test(handback)) {
    warnings.push('## Handback asks for a verdict; say "no verdict".');
  }
  if (String(text).length > 9000) warnings.push('The order is longer than one page (over 9,000 characters).');

  return { ok: errors.length === 0, errors, warnings };
}

export function allowedFromOrder(text) {
  const { map } = sections(text);
  const only = map.get('only touch');
  return only ? pathLines(only.text) : [];
}

export function protectedFromOrder(text) {
  const { map } = sections(text);
  const block = map.get('do not touch');
  return block ? pathLines(block.text).filter(isPathLine) : [];
}

export function capMinutesFromOrder(text) {
  const { header } = sections(text);
  const match = /Time cap:\s*([0-9]+(?:\.[0-9]+)?)\s*min/i.exec(header);
  const value = match ? Number(match[1]) : NaN;
  return Number.isFinite(value) && value > 0 ? value : 45;
}

export function checksFromOrder(text) {
  const { map } = sections(text);
  const done = map.get('done means');
  if (!done) return [];
  const match = /```[^\n]*\n([\s\S]*?)```/.exec(done.text);
  if (match) return match[1].split('\n').map(line => line.trim()).filter(Boolean);
  const commands = [];
  for (const span of done.text.matchAll(/`([^`\n]+)`/g)) {
    const command = span[1].trim();
    if (command) commands.push(command);
  }
  return commands;
}

export function skillsFromOrder(text) {
  const { map } = sections(text);
  const skills = map.get('skills');
  if (!skills) return [];
  const names = pathLines(skills.text);
  if (names.length === 1 && names[0].toLowerCase() === 'none') return [];
  return names;
}

export function specialistFromOrder(text) {
  const { map } = sections(text);
  const spec = map.get('specialist');
  if (!spec) return '';
  const first = pathLines(spec.text)[0];
  return first || '';
}

export function nonGoalsFromOrder(text) {
  const { map } = sections(text);
  const sec = map.get('non-goals');
  return sec ? pathLines(sec.text) : [];
}

export function diffBudgetFromOrder(text) {
  const { header, map } = sections(text);
  const sec = map.get('diff budget');
  let source = sec ? sec.text : '';
  if (!source) {
    const hdr = /^Diff budget:\s*(.+)$/im.exec(header);
    if (hdr) source = hdr[1];
  }
  if (!source) return null;
  const filesMatch = /(?:maxFiles|max[_ -]?files)\s*:\s*(\d+)|(\d+)\s+files?/i.exec(source);
  const linesMatch = /(?:maxAddedLines|max[_ -]?added[_ -]?lines|maxLines|max[_ -]?lines)\s*:\s*(\d+)|(\d+)\s+(?:added\s+)?lines?/i.exec(source);
  const maxFiles = filesMatch ? Number(filesMatch[1] || filesMatch[2]) : 0;
  const maxAddedLines = linesMatch ? Number(linesMatch[1] || linesMatch[2]) : 0;
  return maxFiles > 0 || maxAddedLines > 0 ? { maxFiles, maxAddedLines } : null;
}

export function jobFromOrder(text) {
  const { header, map } = sections(text);
  const idMatch = /^JOB:\s*([^|\n]+)/mi.exec(header);
  const goal = map.get('goal');
  const title = goal ? goal.text.split('\n').map(line => line.trim()).find(Boolean) || '' : '';
  return { id: idMatch ? idMatch[1].trim() : '', title };
}
export function ensureNonGoalsInOrder(orderText) {
  const raw = String(orderText || '');
  if (nonGoalsFromOrder(raw).length > 0) return raw;
  const tail = '\n\n## Non-goals (auto-enforced)\n- Do not add unrequested features, extra flags, or fallback paths.\n- Do not refactor unrelated working code or duplicate existing helpers.\n';
  return (raw.endsWith('\n') ? raw.slice(0, -1) : raw) + tail;
}

export function resolveOrderDiffBudget(orderText, matched = null, flags = {}) {
  const explicit = diffBudgetFromOrder(orderText);
  if (explicit) return explicit;
  if (!flags['allow-large-diff'] && matched?.specialist === 'bug-surgeon') {
    return { maxFiles: 6, maxAddedLines: 250 };
  }
  return null;
}

/** The packet a worker receives: specialist role and rules, the order, model notes, then lean skills. */
export function buildPacket({ orderText, card, skills = [], specialist = null }) {
  return renderPacket({ orderText: ensureNonGoalsInOrder(orderText), card, skills, specialist });
}

function parseFlags(args) {
  const flags = {};
  for (let index = 1; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = args[index + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next;
      index += 1;
    } else {
      flags[key] = true;
    }
  }
  return flags;
}

function resolveOrderSkills(orderText, { explicitSpec = '', model = '', title = '', warnMissing = false } = {}) {
  const { map } = sections(orderText);
  const goalText = map.get('goal') ? map.get('goal').text : '';
  const explicitSkills = skillsFromOrder(orderText);
  const task = (title + ' ' + goalText).trim();
  const files = allowedFromOrder(orderText);
  const matched = matchSpecialistAndSkills({
    task,
    files,
    specialist: explicitSpec,
    extraSkills: explicitSkills,
    model,
  });
  // The order author's own named skills come first; the total stays lean for every provider.
  const orderedNames = [...new Set([...explicitSkills, ...matched.skills])].slice(0, MAX_MATCHED_SKILLS);
  const skills = [];
  for (const name of orderedNames) {
    const filePath = resolveSkillPath(name, PLUGIN_ROOT);
    if (filePath) skills.push({ name, path: filePath });
    else if (warnMissing) console.log('Skill not found: ' + name);
  }
  return { matched, skills, task, files };
}

/** Compare the job's tier needs with the model about to run it; a mismatch is a warning the lead can act on. */
function applyTierFit(matched, { task, files, card }) {
  matched.modelTier = recommendModelTier({ specialist: matched.specialist, task, files, cardTier: card.tier });
  if (matched.modelTier.fit === 'below-minimum') console.log('Warning: ' + matched.modelTier.advice);
}

function resolveEffectiveRole(flagRole, matched) {
  if (flagRole === 'review') return 'review';
  if (matched && (matched.writeAccess === 'read-only' || matched.writeAccess === 'read-only-web')) return 'review';
  return 'build';
}

export async function runOrderCli(args) {
  const sub = args[0];
  const flags = parseFlags(args);
  const requestedRole = flags.role === 'review' ? 'review' : (flags.role === 'bugfix' ? 'bugfix' : 'build');
  if (!flags.order) {
    console.error('Missing --order.');
    return 1;
  }
  const orderPath = path.resolve(String(flags.order));
  const orderText = fs.readFileSync(orderPath, 'utf8');
  const model = flags.model ? String(flags.model) : '';
  const runner = flags.runner ? String(flags.runner) : '';
  const explicitSpec = flags.specialist ? String(flags.specialist) : specialistFromOrder(orderText);
  const job = jobFromOrder(orderText);
  const id = flags.job ? String(flags.job) : (job.id || path.basename(orderPath).replace(/\.md$/i, ''));
  const title = flags.title ? String(flags.title) : job.title;
  const { matched, skills, task, files } = resolveOrderSkills(orderText, { explicitSpec, model, title, warnMissing: sub === 'run' });
  const role = resolveEffectiveRole(requestedRole, matched);
  const cwd = path.resolve(String(flags.cwd || process.cwd()));

  if (sub === 'check') {
    const lint = lintOrder(orderText, { role: role === 'review' ? role : requestedRole, specialist: matched.specialist, cwd });
    for (const warning of lint.warnings) console.log('warning: ' + warning);
    for (const error of lint.errors) console.log('error: ' + error);
    if (!lint.ok) return 1;
    console.log('order ok');
    return 0;
  }
  if (sub !== 'run') {
    console.error('Unknown order subcommand: ' + (sub || '(none)') + '.');
    return 1;
  }

  const lint = lintOrder(orderText, { role: role === 'review' ? role : requestedRole, specialist: matched.specialist, cwd });
  if (!lint.ok) {
    for (const error of lint.errors) console.log('error: ' + error);
    return 1;
  }

  const workTree = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd, encoding: 'utf8', windowsHide: true, timeout: GIT_TIMEOUT_MS });
  if (workTree.status !== 0 || String(workTree.stdout || '').trim() !== 'true') {
    console.log('The --cwd folder is not inside a git work copy; point --cwd at a git work tree.');
    return 1;
  }
  const projectRoot = path.resolve(String(flags.project || cwd));

  const cardDirs = flags.cards ? [path.resolve(String(flags.cards)), SHIPPED_CARDS] : [SHIPPED_CARDS];
  const card = resolveModelCard({ model, runner, cardDirs });
  applyTierFit(matched, { task, files, card });

  const ordersDir = path.join(projectRoot, '.bgzflow', 'orders');
  const packetPath = path.join(ordersDir, id + '.packet.md');
  const logPath = path.join(ordersDir, id + '.worker.log');

  const special = /["&|<>^%]/;
  for (const candidate of [orderPath, packetPath]) {
    if (special.test(candidate)) {
      console.log('Refusing to run: this path contains a character the shell treats specially: ' + candidate);
      return 1;
    }
  }

  const existing = readJobs(projectRoot).jobs.find(entry => entry && entry.id === id);
  const returning = role === 'build' && existing && (existing.stage === 'review' || existing.stage === 'passed');
  const returnNote = flags['return-note'];
  if (returning && (!returnNote || returnNote === true)) {
    console.log('Re-running a build after review needs --return-note "<why>".');
    return 1;
  }

  const dirty = gitStatus(cwd).filter(entry => !isSkipped(entry.file));
  const baseline = new Map();
  if (dirty.length) {
    if (!flags['allow-dirty']) {
      console.log('Refusing to start: the work copy is not a clean work copy; commit or stash these files first: ' + dirty.map(entry => entry.file).join(', '));
      return 1;
    }
    for (const entry of dirty) baseline.set(entry.file, fileHash(path.join(cwd, entry.file)));
  }

  const actor = model || runner || card.name;
  const update = { id, title, stage: role, progressNote: '' };
  if (role === 'review') update.reviewer = actor;
  else update.builder = actor;
  if (returning) update.returnNote = String(returnNote);
  if (flags['root-cause-reset'] && flags['root-cause-reset'] !== true) {
    update.rootCauseReset = String(flags['root-cause-reset']);
  }
  const baseHead = spawnSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', windowsHide: true, timeout: GIT_TIMEOUT_MS });
  const baseCommit = baseHead.status === 0 ? String(baseHead.stdout || '').trim() : '';

  let committedState = null;
  try {
    committedState = updateJob(projectRoot, update);
  } catch (error) {
    console.log(error && error.message ? error.message : 'Blocked by board circuit breaker.');
    return 1;
  }
  const committedJob = committedState?.jobs?.find(entry => entry && entry.id === id);
  const committedRound = Number(committedJob?.round) || 1;
  try { renderProject(projectRoot); } catch { /* redraw is optional */ }

  const jobSnapshotBefore = JSON.stringify(committedJob || null);
  fs.mkdirSync(ordersDir, { recursive: true });
  fs.writeFileSync(packetPath, buildPacket({ orderText, card, skills, specialist: matched }), 'utf8');

  const rawCap = flags['cap-minutes'] != null ? Number(flags['cap-minutes']) : NaN;
  const capMinutes = Number.isFinite(rawCap) && rawCap > 0 ? rawCap : capMinutesFromOrder(orderText);
  const launcher = launcherPlaceholders(matched, role);
  const command = insertPlaceholders(String(flags.exec || ''), { packet: packetPath, order: orderPath, ...launcher }, Object.keys(launcher));
  const run = await runWorker(command, { cwd, capMs: Math.round(capMinutes * 60 * 1000) });
  fs.mkdirSync(ordersDir, { recursive: true });
  const workerOutput = String(run.stdout || '') + String(run.stderr || '');
  const attemptLogPath = path.join(ordersDir, `${id}.round-${committedRound}.${Date.now()}.worker.log`);
  fs.writeFileSync(attemptLogPath, workerOutput, 'utf8');
  fs.writeFileSync(logPath, workerOutput, 'utf8');

  const extra = [];
  const jobAfter = readJobs(projectRoot).jobs.find(entry => entry && entry.id === id) || null;
  if (JSON.stringify(jobAfter) !== jobSnapshotBefore) {
    extra.push('the worker changed its own tracker record.');
  }

  const protectFlags = String(flags.protect || '').split(',').map(value => value.trim()).filter(Boolean).map(value => value.replace(/\\/g, '/'));
  const protectedPaths = [...new Set([...protectedFromOrder(orderText), ...protectFlags])];
  const verdict = judgeOrder({
    cwd,
    allowed: allowedFromOrder(orderText),
    protectedPaths,
    checks: checksFromOrder(orderText),
    role,
    diffBudget: resolveOrderDiffBudget(orderText, matched, flags),
    baseline,
    workerExit: run.code,
  });
  if (run.timedOut) verdict.problems.push('worker hit the time cap.');
  for (const problem of extra) verdict.problems.push(problem);
  verdict.accepted = verdict.problems.length === 0;

  if (role === 'build') {
    const note = verdict.accepted ? 'Checks pass. Ready for review.' : 'Check failed: ' + (verdict.problems[0] || 'unknown');
    const final = { id, title, stage: 'build', progressNote: note };
    if (verdict.accepted) final.progress = 60;
    try { updateJob(projectRoot, final); } catch { /* the verdict still prints */ }
    try { renderProject(projectRoot); } catch { /* redraw is optional */ }
    captureLiveAttempt({
      projectRoot,
      cwd,
      baseCommit,
      jobId: id,
      title,
      round: committedRound,
      returnNote: returning ? String(returnNote) : '',
      failureSummary: verdict.accepted ? '' : verdict.problems.join('; '),
      rootCauseReset: flags['root-cause-reset'] && flags['root-cause-reset'] !== true ? String(flags['root-cause-reset']) : '',
      checks: Array.isArray(verdict.checks) ? verdict.checks : [],
      verdict: verdict.accepted ? 'passed' : 'failed',
      verifiedByChecks: Boolean(verdict.accepted && Array.isArray(verdict.checks) && verdict.checks.length > 0),
      source: 'live-work-order',
    });
  }

  const lines = [];
  let warned = 0;
  for (const warning of lint.warnings) {
    if (warned >= 2) break;
    lines.push('Warning: ' + warning);
    warned += 1;
  }
  if (card.stale) lines.push('Warning: the model card "' + card.name + '" is stale; recheck it.');
  const verdictLines = renderVerdict(verdict, { title }).split('\n');
  let output = [...lines, ...verdictLines];
  if (output.length > 15) output = output.slice(output.length - 15);
  for (const line of output) console.log(line);
  return verdict.accepted ? 0 : 1;
}
