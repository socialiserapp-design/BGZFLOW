import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { ownedPath } from '../../hooks/lib/owned-path.mjs';
import { safeAdrId, ADR_CARD_LIMIT, ADR_BLOAT_WARN } from './adr.mjs';
import { toolchainStatus } from './toolchain.mjs';
import { spawnSync } from 'node:child_process';
import { citationsIn } from './full-audit-validate.mjs';
import { collectChangeSet, isSourcePath, isGeneratedOrVendoredPath } from './standard-checks.mjs';

function rootCauseScope(root, kind, options = {}) {
  if (kind !== 'feature') return { required: kind === 'bugfix', base: options.base || '' };
  const codeRoot = options.codeRoot || root;
  const changes = options.sha
    ? { base: options.base || options.sha, files: [], hard: false }
    : collectChangeSet(codeRoot, { base: options.base || '' });
  if (changes.hard && !changes.tooLarge) return { required: true, base: changes.base };
  if (!options.base && !options.sha && !changes.tooLarge && changes.files.length === 0) {
    // A clean main-branch checkout may already contain the release commit.
    // Inspect that commit instead of comparing HEAD to itself.
    const previous = spawnSync('git', ['rev-parse', '--verify', 'HEAD^'], {
      cwd: codeRoot, encoding: 'utf8', windowsHide: true, timeout: 5000,
    });
    if (previous.status === 0) changes.base = previous.stdout.trim();
  }
  if (!changes.base) return { required: false, base: '' };
  const flags = ['--relative', '--no-renames', '--diff-filter=MDT', '--name-only', '-z'];
  // A legacy receipt still identifies its commit. Compare its tree to its
  // first parent, independent of later edits. An initial commit is all new.
  const diffArgs = options.sha && !options.base
    ? ['diff-tree', '--root', '--first-parent', '-m', '-r', '--no-commit-id', ...flags, options.sha, '--', '.']
    : ['diff', ...flags, changes.base, ...(options.sha ? [options.sha] : []), '--', '.'];
  const changed = spawnSync('git', diffArgs, {
    cwd: codeRoot, encoding: 'utf8', windowsHide: true, timeout: 5000,
  });
  if (changed.status !== 0) return { required: true, base: changes.base };
  const required = changed.stdout.split('\0').filter(Boolean).some(file => {
    const source = isSourcePath(file) || /\.(?:sql|c|h|cpp|hpp|cc|cs|java|rb|php|dart|ex|exs|scala|vue|svelte|html|css|scss|sass|less|sh|ps1|m|r)$/i.test(file);
    return source && !isGeneratedOrVendoredPath(file);
  });
  return { required, base: changes.base };
}

export function rootCauseRequired(root, kind, options = {}) {
  return rootCauseScope(root, kind, options).required;
}

export function validateRootCause(root, evidence, options = {}) {
  const problems = [];
  const kind = options.kind || evidence.kind;
  const codeRoot = options.codeRoot || (nonEmpty(evidence.rootCauseCodeDir) ? path.resolve(root, evidence.rootCauseCodeDir) : root);
  const current = options.current === true;
  const sha = !current && evidence.sha !== 'no-git' ? evidence.sha : '';
  const scope = rootCauseScope(root, kind, { base: options.base || evidence.rootCauseBase, codeRoot, sha });
  const required = scope.required || evidence.rootCauseRequired === true;
  const status = String(evidence.gates?.rootCause || '').toLowerCase();
  if (status === 'n/a') {
    if (required) problems.push('rootCause cannot be n/a for bugfixes or changes to existing code');
    if (!nonEmpty(evidence.naReasons?.rootCause)) problems.push('rootCause n/a needs an explicit reason');
    return { ok: problems.length === 0, problems, required, base: scope.base };
  }
  if (required && status !== 'pass') problems.push('rootCause requires a declared passing trace');
  const trace = evidence.rootCause;
  if (!trace && !required && !status) return { ok: true, problems, required, base: scope.base };
  if (!trace || typeof trace !== 'object' || Array.isArray(trace)) {
    return { ok: false, problems: ['rootCause requires structured wire-trace evidence'], required, base: scope.base };
  }
  if (!['keep', 'untangle', 'replace'].includes(trace.designVerdict)) problems.push('rootCause designVerdict must be keep, untangle or replace');
  if (!['order-writer', 'reviewer', 'lead'].includes(trace.author)) problems.push('rootCause author must be order-writer, reviewer or lead; builder cannot self-attest');
  const entries = trace.trace || trace.citations || '';
  const traceEntries = Array.isArray(entries) ? entries : [entries];
  const traceText = traceEntries.filter(entry => typeof entry === 'string').join('\n');
  const reference = typeof trace.reference === 'string' ? trace.reference.trim() : '';
  const emptyLedger = new Map();
  const codeExts = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.swift', '.kt', '.go', '.rs', '.sql']);
  for (const entry of traceEntries) {
    if (typeof entry !== 'string' || !citationsIn(entry, emptyLedger, codeExts, { skipArtifacts: false }).citations.length) {
      problems.push('rootCause each trace entry must contain a file:line citation');
    }
  }
  const extracted = citationsIn(traceText, emptyLedger, codeExts, { skipArtifacts: false });
  if (!extracted.citations.length) problems.push('rootCause trace needs at least one real file:line citation');
  const refCitations = citationsIn(reference, emptyLedger, codeExts, { skipArtifacts: false });
  if (!/^https?:\/\/\S+$/i.test(reference) && !/^none found:\s*\S.*/i.test(reference) && !refCitations.citations.length) {
    problems.push('rootCause reference must be file:line, URL, or none found: <where searched>');
  }
  const ledger = new Map();
  for (const { file } of [...extracted.citations, ...refCitations.citations]) codeExts.add(path.extname(file).toLowerCase());
  for (const { file } of [...extracted.citations, ...refCitations.citations]) {
    if (ledger.has(file)) continue;
    const target = ownedPath(codeRoot, file);
    if (!target || !fs.existsSync(target) || !fs.statSync(target).isFile()) continue;
    let text;
    if (nonEmpty(evidence.sha) && evidence.sha !== 'no-git') {
      const committed = spawnSync('git', ['show', evidence.sha + ':./' + file], {
        cwd: codeRoot, encoding: 'utf8', windowsHide: true, timeout: 5000, maxBuffer: 16 * 1024 * 1024,
      });
      if (committed.status !== 0) continue;
      text = committed.stdout;
    } else {
      text = fs.readFileSync(target, 'utf8');
    }
    const lines = text === '' ? 0 : text.split(/\r?\n/).length - (text.endsWith('\n') ? 1 : 0);
    ledger.set(file, lines);
  }
  const citations = citationsIn(traceText + '\n' + reference, ledger, codeExts, { skipArtifacts: false });
  problems.push(...citations.bad.map(message => 'rootCause citation: ' + message));
  return { ok: problems.length === 0, problems, required, base: scope.base };
}


export const BOARD_JSON_LIMIT = 15360;
export const TRACKER_HTML_LIMIT = 65536;
export const CUSTOM_TRACKER_HTML_LIMIT = 262144;
export const GATE_NAMES = ['cleanCode', 'sharedContract', 'bugLock', 'liveAndParity', 'failureAlarm', 'rootCause'];

const LIVE_TRACKER = /(?:tracker|dashboard|command|board|status|orchestrator).*\.html$/i;
const ARCHIVE_TRACKER = /(?:-archive|_archive|\.archive)\.html$/i;
const NON_TRACKER_HTML = /(?:references?|moodboard|styleguide|wireframe|mockup|prototype|storybook|playground|preview|fixture|sample|example)[-_.]?.*\.html$/i;
const TITLE_NON_TRACKER = /<title[^>]*>[\s\S]*?(?:reference|moodboard|style\s*guide|wireframe|mockup|prototype|design\s+board|storybook)[\s\S]*?<\/title>/i;

const HEADING_PLACEHOLDER = /<h[1-6][^>]*>\s*\$\{/i;
const MARKUP_PLACEHOLDER = /\$\{[^}]+\}/;
const QUOTED_INNER_HTML = /\.innerHTML\s*\+?=\s*(?:"(?:[^"\\\r\n]|\\.)*\$\{[^}\r\n]+\}|'(?:[^'\\\r\n]|\\.)*\$\{[^}\r\n]+\})/;
const SCRIPT_BLOCK = /<script\b[^>]*>[\s\S]*?<\/script>/gi;
const STYLE_BLOCK = /<style\b[^>]*>[\s\S]*?<\/style>/gi;

const finding = (code, severity, message, extra = {}) => ({ code, severity, message, ...extra });

const nonEmpty = value => typeof value === 'string' && value.trim().length > 0;


function realProject(projectRoot) {
  if (typeof projectRoot !== 'string' || !projectRoot) throw new Error('Project root is required.');
  const root = fs.realpathSync.native(projectRoot);
  if (!fs.statSync(root).isDirectory()) throw new Error('Project must be a directory.');
  return root;
}

function isLiveTrackerFile(name, root, options) {
  if (!LIVE_TRACKER.test(name)) return false;
  if (ARCHIVE_TRACKER.test(name)) return false;
  if (NON_TRACKER_HTML.test(name)) return false;
  try {
    let content = '';
    const candidateName = path.basename(options?.out || 'TRACKER.html');
    if (options?.candidateHtml != null && name.toLowerCase() === candidateName.toLowerCase()) {
      content = String(options.candidateHtml);
    } else {
      const filePath = path.join(root, name);
      const fd = fs.openSync(filePath, 'r');
      const buf = Buffer.alloc(8192);
      const bytesRead = fs.readSync(fd, buf, 0, 8192, 0);
      fs.closeSync(fd);
      content = buf.toString('utf8', 0, bytesRead);
    }
    if (!content.includes('<!-- bgzflow-board-managed -->')) {
      if (TITLE_NON_TRACKER.test(content)) return false;
    }
  } catch {
    // If reading content fails, trust filename rule
  }
  return true;
}

function liveTrackerNames(root, options) {
  const map = new Map();
  if (fs.existsSync(root)) {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isFile() || !isLiveTrackerFile(entry.name, root, options)) continue;
      map.set(entry.name.toLowerCase(), entry.name);
    }
  }
  if (options.candidateHtml != null) {
    const candidateName = path.basename(options.out || 'TRACKER.html');
    if (isLiveTrackerFile(candidateName, root, options)) {
      map.set(candidateName.toLowerCase(), candidateName);
    }
  }
  return [...map.values()].sort((a, b) => a.localeCompare(b));
}

function trackerHtml(root, name, options) {
  const candidateName = path.basename(options.out || 'TRACKER.html');
  if (options.candidateHtml != null && name.toLowerCase() === candidateName.toLowerCase()) {
    return String(options.candidateHtml);
  }
  return fs.readFileSync(path.join(root, name), 'utf8');
}

function trackerBytes(root, name, options) {
  const candidateName = path.basename(options.out || 'TRACKER.html');
  if (options.candidateHtml != null && name.toLowerCase() === candidateName.toLowerCase()) {
    return Buffer.byteLength(String(options.candidateHtml), 'utf8');
  }
  return fs.statSync(path.join(root, name)).size;
}

function placeholderReasons(html) {
  const reasons = [];
  const visible = html.replace(SCRIPT_BLOCK, '').replace(STYLE_BLOCK, '');
  if (HEADING_PLACEHOLDER.test(visible)) reasons.push('a heading still contains an unrendered ${...} placeholder');
  if (MARKUP_PLACEHOLDER.test(visible)) reasons.push('rendered markup still contains an unrendered ${...} placeholder');
  const scripts = html.match(SCRIPT_BLOCK) || [];
  if (scripts.some(block => QUOTED_INNER_HTML.test(block))) {
    reasons.push('a script assigns innerHTML from a quoted string that still contains ${...}');
  }
  return reasons;
}

function boardFile(root) {
  const relative = '.bgzflow/board.json';
  const absolute = path.join(root, '.bgzflow', 'board.json');
  if (!fs.existsSync(absolute)) return null;
  const checked = ownedPath(root, relative);
  if (!checked) throw new Error('Refusing to read an unsafe board.json path.');
  return checked;
}

function loadBoard(root, options, errors) {
  if (options.candidateBoard && typeof options.candidateBoard === 'object' && !Array.isArray(options.candidateBoard)) {
    return { board: options.candidateBoard, present: true, bytes: null };
  }
  let file;
  try { file = boardFile(root); }
  catch (error) {
    errors.push(finding('BOARD_JSON_INVALID', 'error', error.message));
    return { board: null, present: true, bytes: null };
  }
  if (!file) return { board: null, present: false, bytes: null };
  const bytes = fs.statSync(file).size;
  try {
    const board = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (!board || typeof board !== 'object' || Array.isArray(board)) {
      errors.push(finding('BOARD_JSON_INVALID', 'error', 'board.json must contain an object.'));
      return { board: null, present: true, bytes };
    }
    return { board, present: true, bytes };
  } catch (error) {
    errors.push(finding('BOARD_JSON_INVALID', 'error', 'board.json is not valid JSON.'));
    return { board: null, present: true, bytes };
  }
}

function checkDecisions(board, errors) {
  if (!Object.prototype.hasOwnProperty.call(board, 'decisions')) return;
  if (!Array.isArray(board.decisions)) {
    errors.push(finding('DECISION_MISSING_RISK_SCORES', 'error', 'decisions must be a list of open owner decisions.'));
    return;
  }
  board.decisions.forEach((item, index) => {
    const id = item && typeof item === 'object' && nonEmpty(item.id) ? item.id : 'decisions[' + index + ']';
    const problems = [];
    if (!item || typeof item !== 'object') problems.push('must be an object');
    else {
      if (!nonEmpty(item.title) && !nonEmpty(item.ask)) problems.push('title (or ask) must be a non-empty string');
      if (!nonEmpty(item.recommendation)) problems.push('recommendation must be a non-empty string');
    }
    if (problems.length) {
      errors.push(finding('DECISION_MISSING_RISK_SCORES', 'error', id + ': ' + problems.join('; ') + '.', { id }));
    }
  });
}

const MOCK_ONLY_EVIDENCE = /\b(?:unit tests? only|mocked? only|all mocks? pass|not yet used)\b/i;

function checkLiveUsedFlags(item, problems) {
  const usedAt = nonEmpty(item.usedAt);
  const evidence = nonEmpty(item.evidence);
  if (item.used === true && !usedAt && !evidence) problems.push('used: true requires a non-empty usedAt or evidence');
  if (item.used === false && (usedAt || evidence)) problems.push('used: false cannot also carry usedAt or evidence');
  const needsUsed = item.status === 'complete' || item.status === 'verified';
  if (needsUsed && item.used !== true) {
    problems.push('status "' + item.status + '" requires used: true with real-use proof (Built and Reached alone are not complete)');
  }
  if (item.used === true && MOCK_ONLY_EVIDENCE.test(String(item.evidence || ''))) {
    problems.push('used: true cannot rely on unit tests or mocks alone; record real-environment use');
  }
}

function validateLiveItem(item, index) {
  const id = item && typeof item === 'object' && nonEmpty(item.id) ? item.id : 'liveAndWatch[' + index + ']';
  const problems = [];
  if (!item || typeof item !== 'object') {
    problems.push('must be an object');
    return { id, problems };
  }
  if (!nonEmpty(item.builtAt) && !nonEmpty(item.built)) problems.push('builtAt (or built) must be a non-empty string');
  const needReached = item.status !== 'built-only';
  if (needReached && !nonEmpty(item.reachedAt) && !nonEmpty(item.reached)) {
    problems.push('reachedAt (or reached) is required unless status is built-only');
  }
  checkLiveUsedFlags(item, problems);
  return { id, problems };
}

function checkLive(board, errors) {
  if (!Object.prototype.hasOwnProperty.call(board, 'liveAndWatch')) return;
  if (!Array.isArray(board.liveAndWatch)) {
    errors.push(finding('MISSING_BUILT_REACHED_USED', 'error', 'liveAndWatch must be a list.'));
    return;
  }
  board.liveAndWatch.forEach((item, index) => {
    const { id, problems } = validateLiveItem(item, index);
    if (problems.length) {
      errors.push(finding('MISSING_BUILT_REACHED_USED', 'error', id + ': ' + problems.join('; ') + '.', { id }));
    }
  });
}

function checkReady(board, warnings) {
  if (!Object.prototype.hasOwnProperty.call(board, 'readyToSwitchOn')) return;
  if (!Array.isArray(board.readyToSwitchOn)) {
    warnings.push(finding('PASSED_REVIEW_WAITING_SWITCH_ON', 'warning', 'readyToSwitchOn must be a list.'));
    return;
  }
  board.readyToSwitchOn.forEach((item, index) => {
    const id = item && typeof item === 'object' && nonEmpty(item.id) ? item.id : 'readyToSwitchOn[' + index + ']';
    if (!item || typeof item !== 'object' || !nonEmpty(item.blockedBy)) {
      warnings.push(finding(
        'PASSED_REVIEW_WAITING_SWITCH_ON',
        'warning',
        id + ': passed review and is waiting to switch on without a blocked-by explanation.',
        { id },
      ));
    }
  });
}

function trackerBasename(raw) {
  if (!nonEmpty(raw)) return '';
  return path.basename(String(raw).trim().replace(/\\/g, '/'));
}

function companionTrackerName(comp) {
  if (!comp) return '';
  if (typeof comp === 'string') return trackerBasename(comp);
  if (typeof comp === 'object' && !Array.isArray(comp)) {
    const raw = nonEmpty(comp.file) ? comp.file : (nonEmpty(comp.path) ? comp.path : '');
    return trackerBasename(raw);
  }
  return '';
}

export function safeItemId(id) {
  if (!nonEmpty(id)) return '';
  const trimmed = String(id).trim();
  if (trimmed.length > 128 || !/^[A-Za-z0-9._-]+$/.test(trimmed)) return '';
  if (trimmed === '.' || trimmed === '..' || trimmed.includes('..')) return '';
  return trimmed;
}

export function sha256Text(text) {
  return crypto.createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

export function shaMatches(a, b) {
  const left = typeof a === 'string' ? a.trim().toLowerCase() : '';
  const right = typeof b === 'string' ? b.trim().toLowerCase() : '';
  if (!left || !right) return false;
  if (left === right) return true;
  if (right.length >= 7 && left.startsWith(right)) return true;
  if (left.length >= 7 && right.startsWith(left)) return true;
  return false;
}

export function readGateEvidence(projectRoot, itemId) {
  const safe = safeItemId(itemId);
  if (!safe) return null;
  const rel = '.bgzflow/evidence/' + safe + '.json';
  const absolute = path.join(projectRoot, '.bgzflow', 'evidence', safe + '.json');
  if (!fs.existsSync(absolute)) return null;
  const checked = ownedPath(projectRoot, rel);
  if (!checked) return { __invalid: true, error: 'unsafe evidence path for ' + safe };
  try {
    const parsed = JSON.parse(fs.readFileSync(checked, 'utf8').replace(/^\uFEFF/, ''));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { __invalid: true, error: 'evidence must be a JSON object' };
    }
    return parsed;
  } catch {
    return { __invalid: true, error: 'evidence is not valid JSON' };
  }
}

export function validateEvidenceRecord(evidence, options = {}) {
  const problems = [];
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence) || evidence.__invalid) {
    return { ok: false, problems: ['missing or invalid evidence object'] };
  }
  const checks = Array.isArray(evidence.checks) ? evidence.checks : [];
  for (const check of checks) {
    if (!check || typeof check !== 'object') {
      problems.push('malformed check receipt');
      continue;
    }
    if (check.outputTailHash !== undefined) {
      const expectedHash = sha256Text(check.outputTail || '');
      if (check.outputTailHash !== expectedHash) {
        problems.push('outputTailHash mismatch on check ' + (check.gate || 'unknown'));
      }
    }
    if (check.status === 'pass') {
      if (check.exitCode !== 0) problems.push('check ' + (check.gate || 'unknown') + ' claimed pass with non-zero exitCode');
      if (!nonEmpty(check.command)) problems.push('check ' + (check.gate || 'unknown') + ' claimed pass without command');
      if (!nonEmpty(check.recordedAt)) problems.push('check ' + (check.gate || 'unknown') + ' claimed pass without recordedAt');
    }
  }
  if (evidence.failedBefore && typeof evidence.failedBefore === 'object') {
    if (evidence.failedBefore.outputTailHash !== undefined) {
      if (evidence.failedBefore.outputTailHash !== sha256Text(evidence.failedBefore.outputTail || '')) {
        problems.push('outputTailHash mismatch on failedBefore receipt');
      }
    }
  }
  if (evidence.passesAfter && typeof evidence.passesAfter === 'object') {
    if (evidence.passesAfter.outputTailHash !== undefined) {
      if (evidence.passesAfter.outputTailHash !== sha256Text(evidence.passesAfter.outputTail || '')) {
        problems.push('outputTailHash mismatch on passesAfter receipt');
      }
    }
  }
  if (options.checkHeadSha && nonEmpty(options.headSha)) {
    if (!nonEmpty(evidence.sha) || evidence.sha === 'no-git' || !shaMatches(evidence.sha, options.headSha)) {
      problems.push('evidence sha (' + (evidence.sha || 'none') + ') does not match HEAD (' + options.headSha + ')');
    }
  }
  if (options.projectRoot) {
    const rootCause = validateRootCause(options.projectRoot, evidence, options);
    problems.push(...rootCause.problems);
    if (rootCause.required && evidence.gates?.rootCause !== 'pass') problems.push('rootCause requires a declared passing trace');
  }
  return { ok: problems.length === 0, problems };
}

function normalizeGateMap(rawGates) {
  if (!rawGates || typeof rawGates !== 'object' || Array.isArray(rawGates)) return null;
  const aliasMap = {
    cleanCode: rawGates.cleanCode ?? rawGates.lintPass ?? rawGates.lint,
    sharedContract: rawGates.sharedContract ?? rawGates.contractCheck ?? rawGates.contract,
    bugLock: rawGates.bugLock ?? rawGates.regressionTest ?? rawGates.test,
    liveAndParity: rawGates.liveAndParity ?? rawGates.deployParity,
    failureAlarm: rawGates.failureAlarm ?? rawGates.alarm,
    rootCause: rawGates.rootCause ?? rawGates.rootcause ?? rawGates.trace ?? rawGates.wiretrace,
  };
  return aliasMap;
}


function checkGates(root, board, errors) {
  const sections = ['readyToSwitchOn', 'liveAndWatch', 'recentDone', 'workers'];
  for (const sectionName of sections) {
    const list = board[sectionName];
    if (!Array.isArray(list)) continue;
    for (let index = 0; index < list.length; index++) {
      const item = list[index];
      if (!item || typeof item !== 'object') continue;
      const closing = sectionName !== 'workers' || ['done', 'complete', 'verified', 'passed'].includes(String(item.status || '').trim().toLowerCase());
      if (!item.gates || typeof item.gates !== 'object') {
        const id = item.itemId || item.id;
        const receipt = closing && item.kind === 'feature' && id ? readGateEvidence(root, id) : null;
        const sha = receipt?.sha || item.sha;
        const scope = { base: receipt?.rootCauseBase, sha: sha === 'no-git' ? undefined : sha };
        if (closing && rootCauseRequired(root, item.kind, scope)) {
          errors.push(finding('UNVERIFIED_GATE_CLAIM', 'error', (id || sectionName) + ': ' + item.kind + ' requires rootCause evidence and a passing gate.'));
        }
        continue;
      }
      const itemId = nonEmpty(item.itemId) ? item.itemId.trim() : (nonEmpty(item.id) ? item.id.trim() : '');
      const label = itemId || (sectionName + '[' + index + ']');
      const gateMap = normalizeGateMap(item.gates);
      const kind = String(item.gates.kind || item.kind || 'feature').trim().toLowerCase();
      const boardSha = typeof item.gates.sha === 'string' ? item.gates.sha.trim() : '';
      const evidence = itemId ? readGateEvidence(root, itemId) : null;
      const integrity = evidence && !evidence.__invalid ? validateEvidenceRecord(evidence) : null;

      let naCount = 0;
      const itemProblems = [];
      if (closing || (gateMap.rootCause != null && gateMap.rootCause !== '')) {
        const rootCause = validateRootCause(root, evidence && !evidence.__invalid ? evidence : { kind, gates: item.gates, naReasons: item.gates.naReasons }, { kind });
        if (!rootCause.ok) itemProblems.push(...rootCause.problems);
        if (rootCause.required && !/^pass(?:@.+)?$/i.test(String(gateMap.rootCause || ''))) itemProblems.push('rootCause requires a declared passing trace');
      }

      if (kind === 'bugfix' && String(gateMap.bugLock || '').trim().toLowerCase() === 'n/a') {
        itemProblems.push('bugfix items cannot mark bugLock as n/a');
      }

      for (const gateName of GATE_NAMES) {
        const rawVal = gateMap[gateName];
        if (rawVal == null || rawVal === '') continue;
        const val = String(rawVal).trim();

        if (val.toLowerCase() === 'n/a') {
          if (gateName !== 'rootCause') naCount += 1;
          const reason = item.gates.naReasons?.[gateName] || item.gates.naReason || item.naReason || evidence?.naReasons?.[gateName];
          if (!nonEmpty(reason)) {
            itemProblems.push(gateName + ' marked n/a without a non-empty naReason');
          }
          continue;
        }

        const passMatch = /^pass(?:@(.+))?$/i.exec(val);
        if (!passMatch) continue;

        if (!itemId || !evidence || evidence.__invalid) {
          itemProblems.push(gateName + ' claims ' + val + ' without valid .bgzflow/evidence/' + (itemId || '<id>') + '.json');
          continue;
        }
        if (!integrity.ok) {
          itemProblems.push(gateName + ' evidence integrity failed (' + integrity.problems.join('; ') + ')');
          continue;
        }

        const claimSha = passMatch[1] ? passMatch[1].trim() : boardSha;
        if (nonEmpty(evidence.sha) && evidence.sha !== 'no-git') {
          if (!nonEmpty(claimSha) || !shaMatches(evidence.sha, claimSha)) {
            itemProblems.push(gateName + ' sha claim (' + (claimSha || 'missing') + ') does not match evidence sha (' + evidence.sha + ')');
          }
        }

        if (String(evidence.gates?.[gateName] || '').trim().toLowerCase() !== 'pass') {
          itemProblems.push(gateName + ' claims ' + val + ' but evidence records ' + (evidence.gates?.[gateName] || 'missing'));
          continue;
        }

        if (gateName === 'bugLock' && kind === 'bugfix') {
          const fb = evidence.failedBefore;
          const pa = evidence.passesAfter;
          if (!fb || fb.exitCode === 0 || !nonEmpty(fb.testId) || !pa || pa.exitCode !== 0 || !nonEmpty(pa.testId) || fb.testId !== pa.testId) {
            itemProblems.push('bugLock requires matching failedBefore (non-zero) and passesAfter (exit 0) for same testId');
          } else if (nonEmpty(evidence.sha) && evidence.sha !== 'no-git' && (!nonEmpty(pa.sha) || !shaMatches(evidence.sha, pa.sha))) {
            itemProblems.push('bugLock passesAfter sha does not match evidence sha');
          }
        } else {
          const checks = Array.isArray(evidence.checks) ? evidence.checks : [];
          const matching = checks.filter(c => c && (c.gate === gateName || String(c.gate || '').startsWith(gateName + ':')));
          const hasPassingCheck = matching.some(c => c.status === 'pass' && c.exitCode === 0);
          if (!hasPassingCheck) {
            itemProblems.push(gateName + ' lacks a passing command/verification receipt in evidence');
          }
        }
      }

      if (naCount / (GATE_NAMES.length - 1) > 0.6) {
        itemProblems.push('more than 60% of gates (' + naCount + '/' + (GATE_NAMES.length - 1) + ') are marked n/a');
      }

      if (itemProblems.length) {
        errors.push(finding(
          'UNVERIFIED_GATE_CLAIM',
          'error',
          label + ': ' + [...new Set(itemProblems)].join('; ') + '.',
          { id: label },
        ));
      }
    }
  }
}

function checkDuplicateTrackers(names, loaded, errors, warnings, root, options) {
  if (names.length <= 1) return;

  if (!loaded.present) {
    let candidateIsNew = false;
    if (options.candidateHtml != null) {
      const candidateName = path.basename(options.out || 'TRACKER.html');
      candidateIsNew = !fs.existsSync(path.join(root, candidateName));
    }
    if (candidateIsNew) {
      errors.push(finding(
        'DUPLICATE_TRACKER_HTML',
        'error',
        'More than one live tracker page: ' + names.join(', ') + '.',
        { files: names },
      ));
      return;
    }
    warnings.push(finding(
      'MIGRATE_COMPANION_TRACKER',
      'warning',
      'Multiple legacy trackers found (' + names.join(', ') + '). Consolidate into .bgzflow/board.json or configure primaryTracker/companionTrackers.',
      { files: names },
    ));
    return;
  }

  const primaryTracker = (trackerBasename(loaded.board?.primaryTracker) || 'TRACKER.html').toLowerCase();
  const allowedSet = new Set([primaryTracker]);
  if (Array.isArray(loaded.board?.companionTrackers)) {
    for (const comp of loaded.board.companionTrackers) {
      const compName = companionTrackerName(comp);
      if (compName) allowedSet.add(compName.toLowerCase());
    }
  }

  const unapproved = names.filter(n => !allowedSet.has(n.toLowerCase()));
  if (unapproved.length === 0) return;

  errors.push(finding(
    'DUPLICATE_TRACKER_HTML',
    'error',
    'More than one live tracker page: ' + unapproved.join(', ') + '.',
    { files: unapproved },
  ));
}

function checkAdrs(root, errors, warnings) {
  let file;
  try { file = ownedPath(root, '.bgzflow/adrs/index.json'); }
  catch { file = undefined; }
  if (!file || !fs.existsSync(file)) return;
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch {
    errors.push(finding('ADR_INVALID', 'error', 'Design record index is not valid JSON.'));
    return;
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.records)) {
    errors.push(finding('ADR_INVALID', 'error', 'Design record index must contain a records list.'));
    return;
  }
  for (const record of parsed.records) {
    if (!record || typeof record !== 'object' || !safeAdrId(record.id)) {
      errors.push(finding('ADR_INVALID', 'error', 'A design record has a missing or unsafe id.'));
      continue;
    }
    const card = ownedPath(root, '.bgzflow/adrs/' + record.id + '.md');
    try {
      if (card && fs.existsSync(card)) {
        const bytes = fs.statSync(card).size;
        if (bytes > ADR_CARD_LIMIT) {
          errors.push(finding('ADR_CARD_OVERSIZED', 'error', 'Design record card ' + record.id + ' is ' + bytes + ' bytes; the limit is ' + ADR_CARD_LIMIT + '.', { id: record.id, bytes, limit: ADR_CARD_LIMIT }));
        }
      }
    } catch { /* An unreadable card is reported by the first use. */ }
    if (record.status === 'confirmed') {
      const missing = ['chosen', 'why', 'sourceQuote'].filter(key => !nonEmpty(record[key]));
      if (missing.length) {
        errors.push(finding('ADR_UNVERIFIED_CONFIRMATION', 'error', 'Confirmed design record ' + record.id + ' lacks the founder\'s own words. Missing: ' + missing.join(', ') + '.', { id: record.id }));
      }
    }
  }
  if (parsed.records.length > ADR_BLOAT_WARN) {
    warnings.push(finding('ADR_INDEX_BLOATED', 'warning', 'There are ' + parsed.records.length + ' active design records; keep at most ' + ADR_BLOAT_WARN + '. Replace or merge old ones.', { count: parsed.records.length }));
  }
}

function checkTrackerHtmlSize(root, name, options, loaded, errors, warnings) {
  let bytes = 0;
  let html = '';
  try {
    bytes = trackerBytes(root, name, options);
    html = trackerHtml(root, name, options);
  } catch { return; }
  const isManaged = html.includes('<!-- bgzflow-board-managed -->');
  const errorLimit = isManaged ? TRACKER_HTML_LIMIT : CUSTOM_TRACKER_HTML_LIMIT;
  if (bytes > errorLimit) {
    if (loaded.present) {
      errors.push(finding(
        'TRACKER_HTML_OVERSIZED',
        'error',
        name + ' is ' + bytes + ' bytes; tracker HTML must stay within ' + errorLimit + '.',
        { file: name, bytes, limit: errorLimit },
      ));
    } else {
      warnings.push(finding(
        'STANDALONE_TRACKER_OVERSIZED',
        'warning',
        name + ' is ' + bytes + ' bytes; standalone trackers should stay within ' + errorLimit + '.',
        { file: name, bytes, limit: errorLimit },
      ));
    }
  } else if (!isManaged && bytes > TRACKER_HTML_LIMIT) {
    warnings.push(finding(
      'CUSTOM_TRACKER_HTML_LARGE',
      'warning',
      name + ' is ' + bytes + ' bytes (custom tracker); archive older entries when convenient.',
      { file: name, bytes, limit: TRACKER_HTML_LIMIT },
    ));
  }
}

export function lintOrchestratorBoard(projectRoot, options = {}) {
  const root = realProject(projectRoot);
  const errors = [];
  const warnings = [];
  const notes = [];
  const names = liveTrackerNames(root, options);

  const loaded = loadBoard(root, options, errors);

  checkDuplicateTrackers(names, loaded, errors, warnings, root, options);

  if (!toolchainStatus().installed) {
    notes.push(finding('CLEAN_CODE_UNCONFIGURED', 'note', 'standard toolchain is not installed; verify-gates will fail code items until bgz toolchain install is run'));
  }

  for (const name of names) {
    let html = '';
    try { html = trackerHtml(root, name, options); }
    catch (error) {
      errors.push(finding('UNRENDERED_TEMPLATE_PLACEHOLDER', 'error', name + ' could not be read: ' + error.message, { file: name }));
      continue;
    }
    const reasons = placeholderReasons(html);
    if (reasons.length) {
      errors.push(finding('UNRENDERED_TEMPLATE_PLACEHOLDER', 'error', name + ': ' + reasons.join('; ') + '.', { file: name }));
    }
  }

  let boardBytes = loaded.bytes || 0;
  if (options.candidateBoard && typeof options.candidateBoard === 'object') {
    boardBytes = Buffer.byteLength(JSON.stringify(options.candidateBoard, null, 2) + '\n', 'utf8');
  }
  const oversizedBoard = loaded.present && boardBytes > BOARD_JSON_LIMIT;
  if (oversizedBoard) {
    errors.push(finding(
      'BOARD_JSON_OVERSIZED',
      'error',
      'board.json is ' + boardBytes + ' bytes; the limit is ' + BOARD_JSON_LIMIT + '.',
      { bytes: boardBytes, limit: BOARD_JSON_LIMIT },
    ));
  }

  // Always enforce TRACKER_HTML_LIMIT unconditionally on any live tracker, primaryTracker, or candidateHtml
  const htmlSizeTargets = new Map();
  for (const name of names) htmlSizeTargets.set(name.toLowerCase(), name);
  const primaryName = trackerBasename(loaded.board?.primaryTracker);
  if (primaryName && (fs.existsSync(path.join(root, primaryName)) || (options.candidateHtml != null && primaryName.toLowerCase() === trackerBasename(options.out || 'TRACKER.html').toLowerCase()))) {
    htmlSizeTargets.set(primaryName.toLowerCase(), primaryName);
  }
  if (options.candidateHtml != null) {
    const candName = trackerBasename(options.out || 'TRACKER.html');
    if (candName) htmlSizeTargets.set(candName.toLowerCase(), candName);
  }
  for (const name of htmlSizeTargets.values()) {
    checkTrackerHtmlSize(root, name, options, loaded, errors, warnings);
  }

  if (loaded.board) {
    checkDecisions(loaded.board, errors);
    checkLive(loaded.board, errors);
    checkReady(loaded.board, warnings);
    checkGates(root, loaded.board, errors);
  }

  try { checkAdrs(root, errors, warnings); } catch { /* Design record checks never block a board check. */ }

  return {
    ok: errors.length === 0,
    projectRoot: root,
    errors,
    warnings,
    notes,
    findings: errors.concat(warnings),
  };
}

function normalizeCliArgs(args = []) {
  const out = [];
  for (const arg of args) {
    if (typeof arg === 'string' && arg.startsWith('--') && arg.includes('=') && arg !== '--') {
      const idx = arg.indexOf('=');
      out.push(arg.slice(0, idx), arg.slice(idx + 1));
    } else {
      out.push(arg);
    }
  }
  return out;
}

function parseLintArgs(args) {
  const parsed = { cwd: '', json: false, strict: false };
  const list = normalizeCliArgs(args);
  if (list[0] === 'lint-orchestrator') list.shift();
  for (let i = 0; i < list.length; i++) {
    const arg = list[i];
    if (arg === '--cwd') {
      const value = list[++i];
      if (!value || value.startsWith('--')) throw new Error('Missing value for --cwd');
      parsed.cwd = value;
    } else if (arg === '--json') parsed.json = true;
    else if (arg === '--strict') parsed.strict = true;
    else if (arg === '--') continue;
    else if (arg.startsWith('--')) throw new Error('Unknown option: ' + arg);
    else throw new Error('Unexpected argument: ' + arg);
  }
  return parsed;
}

function formatFinding(item) {
  return item.severity + ' ' + item.code + ' ' + item.message;
}

export function runOrchestratorLinterCli(args = [], deps = {}) {
  const write = deps.write || deps.stdout || console.log;
  const writeErr = deps.stderr || console.error;
  try {
    const parsed = parseLintArgs(args);
    const cwd = parsed.cwd || deps.cwd || process.cwd();
    const result = (deps.lint || lintOrchestratorBoard)(cwd, deps.lintOptions || {});
    if (parsed.json) write(JSON.stringify(result, null, 2));
    else if (!result.findings.length && !(result.notes || []).length) write('ok 0 errors, 0 warnings');
    else {
      for (const item of result.findings) write(formatFinding(item));
      for (const item of result.notes || []) write(formatFinding(item));
    }
    if (result.errors.length > 0) return 1;
    if (parsed.strict && result.warnings.length > 0) return 1;
    return 0;
  } catch (error) {
    writeErr(error && error.message ? error.message : 'Orchestrator lint failed.');
    return 1;
  }
}

function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) return false;
  try { return pathToFileURL(path.resolve(entry)).href === import.meta.url; }
  catch { return false; }
}

if (isDirectRun()) {
  process.exitCode = runOrchestratorLinterCli(process.argv.slice(2));
}
