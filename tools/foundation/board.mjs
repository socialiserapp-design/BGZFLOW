import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { ownedPath, withOwnedLock, writeOwnedFile } from '../../hooks/lib/owned-path.mjs';
import { captureLiveVerifiedFix } from './training-harvester.mjs';
import { readAdrIndex } from './adr.mjs';
import {
  lintOrchestratorBoard,
  runOrchestratorLinterCli,
  TRACKER_HTML_LIMIT,
  readGateEvidence,
  rootCauseRequired,
  validateEvidenceRecord,
} from './orchestrator-linter.mjs';

const BOARD_SOFT_LIMIT = 14000;
const BOARD_HARD_LIMIT = 15360;
const RECENT_DONE_LIMIT = 8;
const CLOSED_WATCH = new Set(['closed', 'done', 'complete', 'completed', 'watched']);
const IMAGE_EXT = /\.(?:png|jpe?g|webp|gif|svg)$/i;
const VIDEO_EXT = /\.(?:mp4|webm|mov)$/i;
const FENCE_START = '<!-- BGZFLOW-BOARD:START -->';
const FENCE_END = '<!-- BGZFLOW-BOARD:END -->';

export function escHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function safeHref(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('//')) return '';
  const colonIdx = trimmed.indexOf(':');
  if (colonIdx > 0) {
    const scheme = trimmed.slice(0, colonIdx).toLowerCase();
    if (scheme !== 'http' && scheme !== 'https' && scheme !== 'file') return '';
    try {
      new URL(trimmed);
      return trimmed;
    } catch {
      return '';
    }
  }
  if (/[\r\n\t"'<>`\\]/.test(trimmed)) return '';
  return trimmed;
}

const nonEmpty = value => typeof value === 'string' && value.trim().length > 0;

function realProject(projectRoot) {
  if (typeof projectRoot !== 'string' || !projectRoot) throw new Error('Project root is required.');
  const root = fs.realpathSync.native(projectRoot);
  if (!fs.statSync(root).isDirectory()) throw new Error('Project must be a directory.');
  return root;
}

function serialize(value) {
  return JSON.stringify(value, null, 2) + '\n';
}

function boardBytes(board) {
  return Buffer.byteLength(serialize(board), 'utf8');
}

function ownedProjectFile(root, relative) {
  const checked = ownedPath(root, relative);
  if (!checked) throw new Error('Refusing unsafe path: ' + relative);
  return checked;
}

function ensureFlowDir(root) {
  const dir = ownedPath(root, '.bgzflow', { directory: true, create: true });
  if (!dir) throw new Error('Refusing to create an unsafe .bgzflow directory.');
  return dir;
}

function boardPath(root) {
  ensureFlowDir(root);
  return ownedProjectFile(root, '.bgzflow/board.json');
}

function archivePath(root) {
  ensureFlowDir(root);
  return ownedProjectFile(root, '.bgzflow/board-archive.json');
}

function outputName(value) {
  const name = value || 'TRACKER.html';
  if (path.basename(name) !== name || !/\.html$/i.test(name)) {
    throw new Error('Tracker output must be an HTML file in the project root.');
  }
  return name;
}

const UNSAFE_TOP_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const KNOWN_BOARD_KEYS = new Set([
  'schema', 'project', 'updatedAt', 'headline', 'tiles', 'decisions',
  'readyToSwitchOn', 'liveAndWatch', 'workers', 'recentDone',
  'leadCodePolicy', 'primaryTracker', 'companionTrackers', 'markdownBridge',
  'lanes', 'platformHealth', 'blindSpots', 'hardSlices', 'steps',
]);

export const STEP_STAGES = ['none', 'work', 'built', 'live', 'proven'];
const STEP_LABELS = { none: 'Not started', work: 'In work', built: 'Built', live: 'Live', proven: 'Proven' };
const FLOW_STATES = ['ok', 'no', 'todo'];
const NATURAL_ID = /^(\d+)([a-z]*)$/i;

function stepText(value) {
  if (typeof value === 'string') return value.trim();
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
}

const stepStage = value => (STEP_STAGES.includes(value) ? value : 'none');

function normalizeStep(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = stepText(raw.id);
  if (!id) return null;
  return {
    id,
    name: stepText(raw.name),
    stage: stepStage(raw.stage),
    note: typeof raw.note === 'string' ? raw.note.trim() : '',
    parts: (Array.isArray(raw.parts) ? raw.parts : [])
      .filter(part => part && typeof part === 'object' && nonEmpty(part.name))
      .map(part => ({ name: part.name.trim(), stage: stepStage(part.stage) })),
    flow: (Array.isArray(raw.flow) ? raw.flow : [])
      .filter(item => item && typeof item === 'object' && nonEmpty(item.label))
      .map(item => ({ label: item.label.trim(), state: FLOW_STATES.includes(item.state) ? item.state : 'todo' })),
  };
}

function compareStepIds(a, b) {
  const x = NATURAL_ID.exec(a.id);
  const y = NATURAL_ID.exec(b.id);
  const suffixA = x[2].toLowerCase();
  const suffixB = y[2].toLowerCase();
  return Number(x[1]) - Number(y[1]) || (suffixA < suffixB ? -1 : suffixA > suffixB ? 1 : 0);
}

function normalizeSteps(list) {
  const steps = list.map(normalizeStep).filter(Boolean);
  return steps.every(step => NATURAL_ID.test(step.id)) ? steps.sort(compareStepIds) : steps;
}

function checkStage(value) {
  if (!STEP_STAGES.includes(value)) {
    throw new Error('Unknown stage: ' + value + '. Use one of: ' + STEP_STAGES.join(', ') + '.');
  }
  return value;
}

export function parsePart(raw) {
  const value = String(raw);
  const at = value.lastIndexOf('=');
  const name = at < 0 ? '' : value.slice(0, at).trim();
  if (!name) throw new Error('--part needs "name=stage", or "name=" to remove it.');
  return { name, stage: value.slice(at + 1).trim() };
}

export function parseFlow(raw) {
  return String(raw).split('>').map(piece => piece.trim()).filter(Boolean).map(piece => {
    const at = piece.lastIndexOf(':');
    const label = (at < 0 ? piece : piece.slice(0, at)).trim();
    const state = at < 0 ? 'todo' : piece.slice(at + 1).trim();
    if (!label) throw new Error('Each flow box needs a label, like "Pay on web:ok".');
    if (!FLOW_STATES.includes(state)) throw new Error('Unknown flow state: ' + state + '. Use one of: ' + FLOW_STATES.join(', ') + '.');
    return { label, state };
  });
}

function sanitizeJsonValue(value) {
  if (Array.isArray(value)) return value.map(sanitizeJsonValue);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) {
      if (UNSAFE_TOP_KEYS.has(key)) continue;
      if (value[key] !== undefined) out[key] = sanitizeJsonValue(value[key]);
    }
    return out;
  }
  return value;
}

function normalizeCompanionTracker(entry) {
  if (typeof entry === 'string') {
    const trimmed = entry.trim();
    return trimmed || null;
  }
  if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
    const out = {};
    if (nonEmpty(entry.file)) out.file = entry.file.trim();
    if (nonEmpty(entry.path)) out.path = entry.path.trim();
    if (nonEmpty(entry.label)) out.label = entry.label.trim();
    if (!out.file && !out.path) return null;
    return out;
  }
  return null;
}

export function normalizeBoard(input) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const board = {
    schema: 1,
    project: typeof source.project === 'string' ? source.project : '',
    updatedAt: nonEmpty(source.updatedAt) ? source.updatedAt : new Date().toISOString(),
    headline: typeof source.headline === 'string' ? source.headline : '',
    tiles: Array.isArray(source.tiles) ? source.tiles.slice() : [],
    decisions: Array.isArray(source.decisions) ? source.decisions.slice() : [],
    readyToSwitchOn: Array.isArray(source.readyToSwitchOn) ? source.readyToSwitchOn.slice() : [],
    liveAndWatch: Array.isArray(source.liveAndWatch) ? source.liveAndWatch.slice() : [],
    workers: Array.isArray(source.workers) ? source.workers.slice() : [],
    recentDone: Array.isArray(source.recentDone) ? source.recentDone.slice() : [],
  };

  if (nonEmpty(source.leadCodePolicy)) board.leadCodePolicy = source.leadCodePolicy;
  if (nonEmpty(source.primaryTracker)) board.primaryTracker = source.primaryTracker;
  if (Array.isArray(source.companionTrackers) && source.companionTrackers.length > 0) {
    const normalizedCompanions = source.companionTrackers.map(normalizeCompanionTracker).filter(Boolean);
    if (normalizedCompanions.length > 0) board.companionTrackers = normalizedCompanions;
  }
  if (source.markdownBridge != null && source.markdownBridge !== '') {
    board.markdownBridge = source.markdownBridge;
  }
  if (Array.isArray(source.lanes) && source.lanes.length > 0) {
    board.lanes = source.lanes.slice();
  }
  if (Array.isArray(source.platformHealth) && source.platformHealth.length > 0) {
    board.platformHealth = source.platformHealth.slice();
  }
  if (Array.isArray(source.blindSpots) && source.blindSpots.length > 0) {
    board.blindSpots = source.blindSpots.slice();
  }
  if (Array.isArray(source.hardSlices) && source.hardSlices.length > 0) {
    board.hardSlices = source.hardSlices.slice();
  }
  if (Array.isArray(source.steps)) {
    const steps = normalizeSteps(source.steps);
    if (steps.length > 0) board.steps = steps;
  }

  for (const key of Object.keys(source)) {
    if (UNSAFE_TOP_KEYS.has(key) || KNOWN_BOARD_KEYS.has(key)) continue;
    const val = source[key];
    if (val !== undefined) board[key] = sanitizeJsonValue(val);
  }

  return board;
}

export function applyStepUpdate(board, update) {
  const source = normalizeBoard(board);
  const change = update && typeof update === 'object' ? update : {};
  const id = stepText(change.id);
  if (!id) throw new Error('Step id is required.');
  const steps = (source.steps || []).map(step => ({ ...step, parts: step.parts.slice(), flow: step.flow.slice() }));
  const index = steps.findIndex(step => step.id === id);
  if (change.remove) {
    if (index < 0) throw new Error('No step ' + id + ' to remove.');
    steps.splice(index, 1);
    return normalizeBoard({ ...source, steps });
  }
  if (index < 0 && !nonEmpty(change.name)) throw new Error('New step ' + id + ' needs a name.');
  const step = index < 0 ? { id, name: '', stage: 'none', note: '', parts: [], flow: [] } : steps[index];
  if (nonEmpty(change.name)) step.name = change.name.trim();
  if (change.stage != null) step.stage = checkStage(change.stage);
  if (typeof change.note === 'string') step.note = change.note.trim();
  for (const part of Array.isArray(change.parts) ? change.parts : []) {
    const at = step.parts.findIndex(existing => existing.name === part.name);
    if (part.stage === '') {
      if (at >= 0) step.parts.splice(at, 1);
      continue;
    }
    const next = { name: part.name, stage: checkStage(part.stage) };
    if (at >= 0) step.parts[at] = next;
    else step.parts.push(next);
  }
  if (Array.isArray(change.flow)) step.flow = change.flow.slice();
  if (index < 0) steps.push(step);
  return normalizeBoard({ ...source, steps });
}

function emptyArchive(project) {
  return { schema: 1, project: project || '', updatedAt: '', recentDone: [], liveAndWatch: [] };
}

function readJsonFile(file) {
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Expected a JSON object.');
  return parsed;
}

export function readBoard(projectRoot) {
  const root = realProject(projectRoot);
  const absolute = path.join(root, '.bgzflow', 'board.json');
  if (!fs.existsSync(absolute)) return null;
  const file = ownedProjectFile(root, '.bgzflow/board.json');
  return readJsonFile(file);
}

export function readArchive(projectRoot) {
  const root = realProject(projectRoot);
  const absolute = path.join(root, '.bgzflow', 'board-archive.json');
  if (!fs.existsSync(absolute)) return emptyArchive('');
  const file = ownedProjectFile(root, '.bgzflow/board-archive.json');
  const parsed = readJsonFile(file);
  return {
    schema: 1,
    project: typeof parsed.project === 'string' ? parsed.project : '',
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
    recentDone: Array.isArray(parsed.recentDone) ? parsed.recentDone.slice() : [],
    liveAndWatch: Array.isArray(parsed.liveAndWatch) ? parsed.liveAndWatch.slice() : [],
  };
}

function itemStamp(item) {
  if (!item || typeof item !== 'object') return '';
  return nonEmpty(item.finishedAt) ? item.finishedAt : (nonEmpty(item.builtAt) ? item.builtAt : '');
}

function oldestIndex(items) {
  let best = 0;
  for (let index = 1; index < items.length; index++) {
    const current = itemStamp(items[best]);
    const next = itemStamp(items[index]);
    if (next && (!current || next < current)) best = index;
  }
  return best;
}

function pushUnique(list, item) {
  if (!item || typeof item !== 'object') return;
  if (nonEmpty(item.id) && list.some(existing => existing && existing.id === item.id)) return;
  list.push(item);
}

function isClosedWatch(item) {
  if (!item || typeof item !== 'object') return false;
  return CLOSED_WATCH.has(String(item.status || '').toLowerCase());
}

function enforceCap(board, archive) {
  const evictRecent = () => {
    if (!board.recentDone.length) return false;
    const index = oldestIndex(board.recentDone);
    const [item] = board.recentDone.splice(index, 1);
    pushUnique(archive.recentDone, item);
    return true;
  };
  while (board.recentDone.length > RECENT_DONE_LIMIT) evictRecent();
  while (boardBytes(board) > BOARD_SOFT_LIMIT && evictRecent()) { /* Keep shedding the oldest finished work. */ }
  while (boardBytes(board) > BOARD_SOFT_LIMIT) {
    const index = board.liveAndWatch.findIndex(isClosedWatch);
    if (index < 0) break;
    const [item] = board.liveAndWatch.splice(index, 1);
    pushUnique(archive.liveAndWatch, item);
  }
  while (boardBytes(board) > BOARD_HARD_LIMIT) {
    if (evictRecent()) continue;
    if (board.liveAndWatch.length) {
      const [item] = board.liveAndWatch.splice(0, 1);
      pushUnique(archive.liveAndWatch, item);
      continue;
    }
    break;
  }
  if (boardBytes(board) > BOARD_HARD_LIMIT) {
    throw new Error('Board stays above 15360 bytes after archiving recent and live entries.');
  }
}

export function renderBoardMarkdown(board) {
  const source = normalizeBoard(board);
  const lines = [];
  lines.push('# ' + (source.project || 'Project') + ': Live Operations Board');
  if (source.headline) lines.push('', source.headline);
  lines.push('', '*Updated: ' + source.updatedAt + '*');

  if (source.steps) {
    const cell = value => String(value).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
    lines.push('', '## Steps', '', '| Step | Name | Progress | Note |', '| --- | --- | --- | --- |');
    for (const step of source.steps) {
      const level = STEP_STAGES.indexOf(step.stage);
      const bar = '■'.repeat(level) + '□'.repeat(4 - level) + ' ' + STEP_LABELS[step.stage];
      lines.push('| ' + [step.id, step.name, bar, step.note].map(cell).join(' | ') + ' |');
    }
  }

  lines.push('', '## Summary');
  const runningCount = (source.workers || []).filter(w => w && (w.state === 'run' || w.state === 'running')).length;
  lines.push('- **Open Decisions:** ' + (source.decisions || []).length);
  lines.push('- **Waiting to Switch On:** ' + (source.readyToSwitchOn || []).length);
  lines.push('- **Live & Watch:** ' + (source.liveAndWatch || []).length);
  lines.push('- **Active Workers:** ' + runningCount);

  lines.push('', '## Needs You Now');
  if (!source.decisions || !source.decisions.length) {
    lines.push('No open decisions.');
  } else {
    for (const d of source.decisions) {
      lines.push('### ' + (d.title || d.ask || 'Open decision'));
      lines.push('- **Recommendation:** ' + (d.recommendation || ''));

      if (d.cannotUndo) lines.push('- **Cannot undo:** ' + d.cannotUndo);
      if (d.riskOfWaiting) lines.push('- **Risk of waiting:** ' + d.riskOfWaiting);
      if (Array.isArray(d.options) && d.options.length) {
        lines.push('- **Options:**');
        for (const opt of d.options) {
          const picked = opt.pick ? ' [PICKED]' : '';
          lines.push('  - ' + (opt.label || '') + picked + (opt.risk ? ' (Risk: ' + opt.risk + ')' : ''));
        }
      }
    }
  }

  lines.push('', '## Passed Review: Waiting to Switch On');
  if (!source.readyToSwitchOn || !source.readyToSwitchOn.length) {
    lines.push('Nothing is waiting to switch on.');
  } else {
    for (const r of source.readyToSwitchOn) {
      lines.push('### ' + (r.title || r.id || 'Ready'));
      if (r.whatItDoes) lines.push('- **What it does:** ' + r.whatItDoes);
      if (r.verifiedAt) lines.push('- **Verified:** ' + r.verifiedAt);
      lines.push('- **Blocked by:** ' + (r.blockedBy || 'None'));
    }
  }

  lines.push('', '## Live & 1-Hour Watch');
  if (!source.liveAndWatch || !source.liveAndWatch.length) {
    lines.push('Nothing is live.');
  } else {
    for (const l of source.liveAndWatch) {
      lines.push('### ' + (l.title || l.id || 'Live work'));
      lines.push('- **Status:** ' + (l.status || 'live'));
      lines.push('- **Built:** ' + (l.builtAt || l.built || 'missing'));
      lines.push('- **Reached:** ' + (l.reachedAt || l.reached || (l.status === 'built-only' ? 'built only' : 'missing')));
      lines.push('- **Used:** ' + (l.usedAt || (l.used ? 'yes' : 'not yet')));
      if (l.note) lines.push('- **Note:** ' + l.note);
    }
  }

  lines.push('', '## Active Workers');
  if (!source.workers || !source.workers.length) {
    lines.push('No active workers.');
  } else {
    for (const w of source.workers) {
      lines.push('### ' + (w.who || 'Worker') + ': ' + (w.job || w.id || 'job'));
      lines.push('- **Done means:** ' + (w.doneMeans || ''));
      lines.push('- **State:** ' + (w.state || 'unknown'));
      lines.push('- **Cleanup:** ' + (w.cleanupState || 'pending'));
    }
  }

  lines.push('', '## Recent Completed');
  if (!source.recentDone || !source.recentDone.length) {
    lines.push('Nothing completed recently.');
  } else {
    for (const c of source.recentDone) {
      lines.push('### ' + (c.title || c.id || 'Completed'));
      if (c.summary) lines.push('- **Summary:** ' + c.summary);
      if (c.finishedAt) lines.push('- **Finished:** ' + c.finishedAt);
    }
  }

  if (source.lanes && source.lanes.length) {
    lines.push('', '## Active Lanes');
    for (const lane of source.lanes) {
      lines.push('### ' + (lane.name || lane.id || 'Lane'));
      if (lane.owner) lines.push('- **Owner:** ' + lane.owner);
      if (lane.status) lines.push('- **Status:** ' + lane.status);
    }
  }

  if (source.platformHealth && source.platformHealth.length) {
    lines.push('', '## Platform Health');
    for (const ph of source.platformHealth) {
      lines.push('### ' + (ph.platform || ph.name || 'Platform'));
      if (ph.status) lines.push('- **Status:** ' + ph.status);
      if (ph.checks) lines.push('- **Checks:** ' + ph.checks);
    }
  }

  if (source.blindSpots && source.blindSpots.length) {
    lines.push('', '## Blind Spots & Risks');
    for (const bs of source.blindSpots) {
      lines.push('### ' + (bs.risk || bs.title || 'Risk'));
      if (bs.mitigation) lines.push('- **Mitigation:** ' + bs.mitigation);
      if (bs.severity) lines.push('- **Severity:** ' + bs.severity);
    }
  }

  return lines.join('\n') + '\n';
}

export function syncMarkdownBridge(projectRoot, board) {
  const root = realProject(projectRoot);
  const source = normalizeBoard(board);
  if (!source.markdownBridge) return [];
  const targets = [];
  if (typeof source.markdownBridge === 'string' && nonEmpty(source.markdownBridge)) {
    targets.push({ relPath: source.markdownBridge, content: renderBoardMarkdown(source) });
  } else if (typeof source.markdownBridge === 'object') {
    if (nonEmpty(source.markdownBridge.board)) {
      targets.push({ relPath: source.markdownBridge.board, content: renderBoardMarkdown(source) });
    }
  }
  const updated = [];
  for (const target of targets) {
    const file = ownedProjectFile(root, target.relPath);
    let nextContent = '';
    if (fs.existsSync(file)) {
      const current = fs.readFileSync(file, 'utf8');
      const startIdx = current.indexOf(FENCE_START);
      const endIdx = current.indexOf(FENCE_END);
      if (startIdx >= 0 && endIdx >= startIdx) {
        const preamble = current.slice(0, startIdx);
        const postamble = current.slice(endIdx + FENCE_END.length);
        nextContent = preamble + FENCE_START + '\n' + target.content.trim() + '\n' + FENCE_END + postamble;
      } else {
        nextContent = current.trimEnd() + '\n\n' + FENCE_START + '\n' + target.content.trim() + '\n' + FENCE_END + '\n';
      }
    } else {
      nextContent = FENCE_START + '\n' + target.content.trim() + '\n' + FENCE_END + '\n';
    }
    writeOwnedFile(file, nextContent);
    updated.push(target.relPath);
  }
  return updated;
}

export function writeBoard(projectRoot, input) {
  const root = realProject(projectRoot);
  const board = normalizeBoard(input);
  board.updatedAt = new Date().toISOString();
  const file = boardPath(root);
  return withOwnedLock(file, () => {
    const archive = readArchive(root);
    archive.project = board.project;
    archive.updatedAt = board.updatedAt;
    enforceCap(board, archive);
    const payload = serialize(board);
    const bytes = Buffer.byteLength(payload, 'utf8');
    if (bytes > BOARD_HARD_LIMIT) throw new Error('Board exceeds 15360 bytes.');
    writeOwnedFile(file, payload);
    const hasArchive = (archive.recentDone && archive.recentDone.length > 0) ||
                       (archive.liveAndWatch && archive.liveAndWatch.length > 0);
    if (hasArchive) {
      writeOwnedFile(archivePath(root), serialize(archive));
      writeOwnedFile(ownedProjectFile(root, 'TRACKER-ARCHIVE.html'), renderArchiveHtml(board, archive));
    }
    if (board.markdownBridge) {
      syncMarkdownBridge(root, board);
    }
    return { board, archive, bytes };
  });
}

export function updateStep(projectRoot, update) {
  const root = realProject(projectRoot);
  return writeBoard(root, applyStepUpdate(readBoard(root) || normalizeBoard({}), update)).board;
}

function readProjectGateConfig(root, board) {
  const fromBoard = board && typeof board.gatesConfig === 'object' && board.gatesConfig ? board.gatesConfig : {};
  let fromConfig = {};
  const cfgPath = ownedPath(root, '.bgzflow/config.json');
  if (cfgPath && fs.existsSync(cfgPath)) {
    try {
      const parsed = readJsonFile(cfgPath);
      if (parsed.gates && typeof parsed.gates === 'object' && !Array.isArray(parsed.gates)) {
        fromConfig = parsed.gates;
      }
    } catch { /* ignore invalid config here */ }
  }
  return { ...fromBoard, ...fromConfig };
}

function currentGitHead(root) {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    }).trim();
  } catch {
    return '';
  }
}

function findLinkedItem(board, itemId) {
  if (!nonEmpty(itemId)) return null;
  for (const key of ['liveAndWatch', 'readyToSwitchOn', 'recentDone']) {
    const list = board[key];
    if (!Array.isArray(list)) continue;
    const found = list.find(item => item && typeof item === 'object' && item.id === itemId);
    if (found) return found;
  }
  return null;
}

function assertWorkerGatesReady(root, board, worker, options) {
  const id = worker.id;
  const itemId = nonEmpty(worker.itemId) ? worker.itemId.trim() : id;
  const linkedItem = findLinkedItem(board, itemId);
  const kind = String(worker.kind || worker.gates?.kind || linkedItem?.kind || linkedItem?.gates?.kind || '').trim().toLowerCase();
  const hasGatesObj = Boolean((worker.gates && typeof worker.gates === 'object') || (linkedItem?.gates && typeof linkedItem.gates === 'object'));
  const cfg = readProjectGateConfig(root, board);
  const evidence = readGateEvidence(root, itemId);
  const codeDir = cfg.codeDir || evidence?.rootCauseCodeDir;
  const traceOptions = { base: cfg.baseRef || evidence?.rootCauseBase, codeRoot: codeDir ? path.resolve(root, codeDir) : root };
  const needsTrace = rootCauseRequired(root, kind, traceOptions) || evidence?.rootCauseRequired === true;
  const requiresGates = ['bugfix', 'contract', 'job'].includes(kind) || hasGatesObj || needsTrace;
  if (!requiresGates) return { evidence: null, linkedItem };

  if (!evidence || evidence.__invalid) {
    throw new Error('Cannot complete worker ' + id + ': missing or invalid gate evidence for ' + itemId + '. Run verify-gates first.');
  }

  const headSha = currentGitHead(root);
  const integrity = validateEvidenceRecord(evidence, { projectRoot: root, kind, headSha, checkHeadSha: Boolean(headSha), ...traceOptions });
  if (!integrity.ok) {
    throw new Error('Cannot complete worker ' + id + ': ' + integrity.problems.join('; '));
  }

  const evGates = evidence.gates && typeof evidence.gates === 'object' ? evidence.gates : {};
  if (needsTrace && evGates.rootCause !== 'pass') {
    throw new Error('Cannot complete worker ' + id + ': rootCause requires a verified trace.');
  }
  for (const [gateName, val] of Object.entries(evGates)) {
    const low = String(val || '').trim().toLowerCase();
    if (low === 'fail' || low === 'pending' || low === 'recorded-before') {
      throw new Error('Cannot complete worker ' + id + ': gate ' + gateName + ' is ' + low + '.');
    }
  }
  if (worker.gates && typeof worker.gates === 'object') {
    for (const [gateName, val] of Object.entries(worker.gates)) {
      if (String(val || '').trim().toLowerCase() === 'fail') {
        throw new Error('Cannot complete worker ' + id + ': worker gate ' + gateName + ' failed.');
      }
    }
  }

  if (kind === 'bugfix') {
    if (evGates.bugLock !== 'pass') {
      throw new Error('Cannot complete worker ' + id + ': bugfix requires passing bugLock evidence.');
    }
    const fb = evidence.failedBefore;
    const pa = evidence.passesAfter;
    if (!fb || fb.exitCode === 0 || !nonEmpty(fb.testId) || !pa || pa.exitCode !== 0 || fb.testId !== pa.testId) {
      throw new Error('Cannot complete worker ' + id + ': bugfix requires fail-before and pass-after receipts for the same testId.');
    }
  }

  if (kind === 'job') {
    if (evGates.failureAlarm !== 'pass' || !nonEmpty(evidence.alarmSink)) {
      throw new Error('Cannot complete worker ' + id + ': job requires passing failureAlarm with an alarm sink.');
    }
  }

  if (kind === 'contract') {
    if (evGates.sharedContract === 'n/a' || evGates.sharedContract === 'fail' || !evGates.sharedContract) {
      throw new Error('Cannot complete worker ' + id + ': contract work cannot skip or fail sharedContract.');
    }
  }

  const hasConfiguredScripts = Boolean(nonEmpty(cfg.lint) || nonEmpty(cfg.typecheck) || nonEmpty(cfg.test) || nonEmpty(cfg.contract));
  const hasReleaseRef = nonEmpty(cfg.releaseRef || board.releaseRef);

  if (hasReleaseRef && evGates.liveAndParity !== 'pass') {
    throw new Error('Cannot complete worker ' + id + ': releaseRef is configured so liveAndParity must pass.');
  }
  if (kind === 'contract' && nonEmpty(cfg.contract) && evGates.sharedContract !== 'pass') {
    throw new Error('Cannot complete worker ' + id + ': contract check command is configured so sharedContract must pass.');
  }

  const unconfiguredBlocking = evGates.cleanCode === 'unconfigured' ||
    evGates.bugLock === 'unconfigured' ||
    (kind === 'contract' && evGates.sharedContract === 'unconfigured');

  if (unconfiguredBlocking) {
    if (hasConfiguredScripts) {
      throw new Error('Cannot complete worker ' + id + ': project has lint/test/contract scripts configured; run verify-gates to verify them.');
    }
    if (!options.allowUnconfigured) {
      throw new Error('Cannot complete worker ' + id + ': required gates are unconfigured. Run verify-gates or pass --allow-unconfigured when no scripts are configured.');
    }
  }

  return { evidence, linkedItem };
}

export function completeWorker(projectRoot, options = {}) {
  const root = realProject(projectRoot);
  const board = readBoard(root);
  if (!board) throw new Error('No board to update.');
  const id = options.id;
  if (!nonEmpty(id)) throw new Error('Worker id is required.');
  const workers = Array.isArray(board.workers) ? board.workers.slice() : [];
  const index = workers.findIndex(worker => worker && worker.id === id);
  if (index < 0) throw new Error('Worker not found: ' + id);
  const worker = workers[index];
  const { evidence, linkedItem } = assertWorkerGatesReady(root, board, worker, options);
  workers.splice(index, 1);
  const recentDone = Array.isArray(board.recentDone) ? board.recentDone.slice() : [];
  const doneGates = evidence?.gates || worker.gates || linkedItem?.gates;
  const doneMentor = nonEmpty(options.mentor)
    ? options.mentor.trim()
    : (nonEmpty(worker.mentorLine) ? worker.mentorLine : (nonEmpty(evidence?.mentorLine) ? evidence.mentorLine : (nonEmpty(linkedItem?.mentorLine) ? linkedItem.mentorLine : '')));
  const doneItem = {
    id: worker.id,
    title: nonEmpty(worker.job) ? worker.job : (nonEmpty(worker.title) ? worker.title : worker.id),
    finishedAt: new Date().toISOString(),
    summary: typeof options.summary === 'string' ? options.summary : '',
    builtAt: nonEmpty(worker.builtAt) ? worker.builtAt : '',
    reachedAt: nonEmpty(worker.reachedAt) ? worker.reachedAt : '',
    usedAt: nonEmpty(worker.usedAt) ? worker.usedAt : '',
    who: nonEmpty(worker.who) ? worker.who : '',
    cleanupState: nonEmpty(options.cleanupState) ? options.cleanupState : (nonEmpty(worker.cleanupState) ? worker.cleanupState : 'pending'),
    proofLinks: Array.isArray(worker.proofLinks) ? worker.proofLinks.slice() : undefined,
    rollback: worker.rollback,
  };
  if (doneGates && typeof doneGates === 'object') doneItem.gates = doneGates;
  if (nonEmpty(doneMentor)) doneItem.mentorLine = doneMentor;
  recentDone.push(doneItem);
  return writeBoard(root, { ...board, workers, recentDone });
}

function tag(name, attrs, inner) {
  let open = '<' + name;
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value == null || value === false) continue;
      open += ' ' + key + '="' + escHtml(value) + '"';
    }
  }
  return open + '>' + inner + '</' + name + '>';
}

function text(name, attrs, value) {
  return tag(name, attrs, escHtml(value));
}

const JOB_STAGES = new Set(['build', 'review', 'passed']);
const JOB_LIMIT = 40;
const JOB_EVENT_LIMIT = 20;
const JOB_HIDE_AFTER_MS = 24 * 60 * 60 * 1000;
const JOBS_START = '<!-- BGZ-JOBS:START -->';
const JOBS_END = '<!-- BGZ-JOBS:END -->';

function normalizeProgress(raw) {
  if (raw == null) return undefined;
  const num = typeof raw === 'number' ? raw : (typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN);
  if (!Number.isFinite(num)) throw new Error('Job progress must be a number from 0 to 100.');
  return Math.max(0, Math.min(100, Math.round(num)));
}

export const MAX_BLIND_BUILD_ROUNDS = 2;
export const MAX_BLIND_REVIEWS = 2;
const MIN_RESET_SUMMARY_LEN = 20;

function checkBuildCircuitBreaker(job, nextRound, resetSummary) {
  if (nextRound <= MAX_BLIND_BUILD_ROUNDS) return;
  const trimmed = typeof resetSummary === 'string' ? resetSummary.trim() : '';
  const resets = Array.isArray(job.rootCauseResets) ? job.rootCauseResets : [];
  const lastSummary = resets.length ? String(resets[resets.length - 1]?.summary || '') : '';
  if (trimmed.length < MIN_RESET_SUMMARY_LEN) {
    throw new Error(
      'Round-2 circuit breaker tripped for job "' + job.id + '" (blocked entering round ' + nextRound + '). '
      + 'Blind build-review loops past round ' + MAX_BLIND_BUILD_ROUNDS + ' are blocked. Choose one exit: '
      + '(1) Drop non-blocking nitpicks and pass the job (--stage passed); '
      + '(2) Run one Elephant & Goldfish design reset (bg-egm-coarchitect) + Advisor check (advisor) on the root cause, then unlock with --root-cause-reset "<20+ char root-cause fix>"; or '
      + '(3) Escalate the verified hard blocker to the founder.'
    );
  }
  if (lastSummary && trimmed.toLowerCase() === lastSummary.toLowerCase()) {
    throw new Error(
      'Round-2 circuit breaker: --root-cause-reset for job "' + job.id + '" must describe a new root-cause diagnosis, not repeat the previous reset note.'
    );
  }
}

function checkReviewCircuitBreaker(job, nextReviews) {
  if (nextReviews <= MAX_BLIND_REVIEWS) return;
  const resets = Array.isArray(job.rootCauseResets) ? job.rootCauseResets : [];
  const hasResetForRound = resets.some(entry => Number(entry?.round) === Number(job.round));
  if (!hasResetForRound) {
    throw new Error(
      'Review circuit breaker tripped for job "' + job.id + '" (blocked starting full review #' + nextReviews + '). '
      + 'After round 2, verify targeted fixes by re-running the failed check instead of commissioning another full review. '
      + 'To unlock a fresh review after a real architectural reset, log --root-cause-reset on the build round first.'
    );
  }
}

export function applyJobUpdate(state, update, nowIso) {
  const source = state && typeof state === 'object' ? state : {};
  const change = update && typeof update === 'object' ? update : {};
  const at = nowIso || new Date().toISOString();
  const id = typeof change.id === 'string' ? change.id.trim() : '';
  if (!id) throw new Error('Job id is required.');
  const jobs = (Array.isArray(source.jobs) ? source.jobs : []).map(job => ({ ...job }));
  const events = (Array.isArray(source.events) ? source.events : []).slice();
  const index = jobs.findIndex(job => job && job.id === id);
  const isNew = index < 0;
  if (isNew && !nonEmpty(change.title)) throw new Error('New job ' + id + ' needs a title.');

  const previousStage = isNew ? 'build' : jobs[index].stage;
  const stage = change.stage == null ? previousStage : String(change.stage);
  if (!JOB_STAGES.has(stage)) throw new Error('Unknown job stage: ' + stage);
  const progress = normalizeProgress(change.progress);

  const job = isNew
    ? { id, title: String(change.title), stage: 'build', builder: '', reviewer: '', round: 1, reviewCount: 0, progress: undefined, progressNote: '', returnNote: '', updatedAt: at }
    : jobs[index];

  if (nonEmpty(change.builder)) job.builder = String(change.builder);
  if (nonEmpty(change.reviewer)) job.reviewer = String(change.reviewer);
  if (progress !== undefined) job.progress = progress;
  if (typeof change.progressNote === 'string') job.progressNote = change.progressNote;

  if (isNew) {
    events.push({ at, jobId: id, text: job.title + ': building started (' + job.builder + ')' });
    jobs.push(job);
  }

  if (stage !== previousStage) {
    if (stage === 'build') {
      if (!nonEmpty(change.returnNote)) throw new Error('Returning to build needs a note explaining the failed review.');
      const nextRound = (Number(job.round) || 1) + 1;
      checkBuildCircuitBreaker(job, nextRound, change.rootCauseReset);
      if (previousStage === 'review' && progress === undefined) delete job.progress;
      job.returnNote = String(change.returnNote).trim();
      job.round = nextRound;
      if (nonEmpty(change.rootCauseReset)) {
        const summary = String(change.rootCauseReset).trim();
        const resets = Array.isArray(job.rootCauseResets) ? job.rootCauseResets.slice() : [];
        resets.push({ round: nextRound, at, summary });
        job.rootCauseResets = resets;
        events.push({ at, jobId: id, text: job.title + ': circuit-breaker design reset (round ' + nextRound + '): ' + summary });
      }
      events.push({ at, jobId: id, text: job.title + ': review failed, back to build. ' + job.returnNote });
    } else if (stage === 'review') {
      const nextReviews = (Number(job.reviewCount) || 0) + 1;
      checkReviewCircuitBreaker(job, nextReviews);
      job.reviewCount = nextReviews;
      events.push({ at, jobId: id, text: job.title + ': sent to review (' + job.reviewer + ')' });
    } else {
      job.progress = 100;
      delete job.returnNote;
      events.push({ at, jobId: id, text: job.title + ': passed review' });
    }
    job.stage = stage;
  }

  job.updatedAt = at;

  while (jobs.length > JOB_LIMIT) {
    let oldest = -1;
    for (let i = 0; i < jobs.length; i++) {
      if (!jobs[i] || jobs[i].stage !== 'passed') continue;
      if (oldest < 0 || String(jobs[i].updatedAt || '') < String(jobs[oldest].updatedAt || '')) oldest = i;
    }
    if (oldest < 0) break;
    jobs.splice(oldest, 1);
  }

  return { ...source, schema: 1, jobs, events: events.slice(-JOB_EVENT_LIMIT) };
}

export function applyPriority(state, text, nowIso) {
  const source = state && typeof state === 'object' ? state : {};
  const at = nowIso || new Date().toISOString();
  const words = typeof text === 'string' ? text.trim() : '';
  if (!words) throw new Error('Priority text is required.');
  const events = (Array.isArray(source.events) ? source.events : []).slice();
  events.push({ at, jobId: '', text: 'Priority set: ' + words });
  return {
    ...source,
    schema: 1,
    priority: { text: words, setAt: at },
    events: events.slice(-JOB_EVENT_LIMIT),
  };
}

export function setPriority(projectRoot, text) {
  const root = realProject(projectRoot);
  ensureFlowDir(root);
  const file = ownedProjectFile(root, '.bgzflow/jobs.json');
  return withOwnedLock(file, () => {
    const next = applyPriority(readJobs(root), text, new Date().toISOString());
    writeOwnedFile(file, serialize(next));
    return next;
  });
}

export function readJobs(projectRoot) {
  const root = realProject(projectRoot);
  const absolute = path.join(root, '.bgzflow', 'jobs.json');
  if (!fs.existsSync(absolute)) return { schema: 1, jobs: [], events: [] };
  let parsed;
  try {
    parsed = readJsonFile(ownedProjectFile(root, '.bgzflow/jobs.json'));
  } catch (error) {
    throw new Error('Could not read jobs file: ' + (error && error.message ? error.message : 'invalid JSON'));
  }
  return {
    ...parsed,
    schema: 1,
    jobs: Array.isArray(parsed.jobs) ? parsed.jobs : [],
    events: Array.isArray(parsed.events) ? parsed.events : [],
  };
}
export function updateJob(projectRoot, update) {
  const root = realProject(projectRoot);
  ensureFlowDir(root);
  const file = ownedProjectFile(root, '.bgzflow/jobs.json');
  return withOwnedLock(file, () => {
    const next = applyJobUpdate(readJobs(root), update, new Date().toISOString());
    writeOwnedFile(file, serialize(next));
    return next;
  });
}

function agoLabel(iso, now) {
  const then = Date.parse(iso || '');
  if (!Number.isFinite(then)) return '';
  const mins = Math.max(0, Math.floor((now - then) / 60000));
  if (mins < 60) return mins + 'm ago';
  if (mins < 24 * 60) return Math.floor(mins / 60) + 'h ' + (mins % 60) + 'm ago';
  return Math.floor(mins / (24 * 60)) + 'd ago';
}

const STATE_MARK = { 'st-done': '&#10003;', 'st-now': '&#9679;', 'st-wait': '&ndash;' };

function jobRow(job) {
  const stage = job.stage === 'review' || job.stage === 'passed' ? job.stage : 'build';
  const numericProgress = job.progress == null ? undefined : Number(job.progress);
  const progress = Number.isFinite(numericProgress) ? Math.max(0, Math.min(100, Math.round(numericProgress))) : undefined;
  const width = progress === undefined ? (stage === 'passed' ? 100 : stage === 'review' ? 70 : 30) : progress;
  const states = stage === 'passed'
    ? ['st-done', 'st-done', 'st-done']
    : stage === 'review'
      ? ['st-done', 'st-now', 'st-wait']
      : ['st-now', 'st-wait', 'st-wait'];
  const cells = [['Building', escHtml(job.builder)], ['Review', escHtml(job.reviewer)], ['Passed', '']]
    .map(([label, inner], index) => '<td class="st ' + states[index] + '"><span class="lb">' + label + '</span>'
      + '<span class="mk">' + STATE_MARK[states[index]] + '</span>' + inner + '</td>')
    .join('');
  const back = stage === 'build' && Number(job.round) > 1 && nonEmpty(job.returnNote)
    ? '<p class="back">Back to build, round ' + escHtml(job.round) + ': ' + escHtml(job.returnNote) + '</p>'
    : '';
  const pct = '<span class="pct">' + width + '%</span> ';
  const note = nonEmpty(job.progressNote) ? '<span class="pnote">' + escHtml(job.progressNote) + '</span>' : '';
  return '<tr class="job stage-' + stage + '" data-job="' + escHtml(job.id) + '">'
    + '<td class="jobname"><strong>' + escHtml(job.title) + '</strong>'
    + '<div class="bar"><i style="width:' + width + '%"></i></div>'
    + pct + note + back + '</td>' + cells + '</tr>';
}

export function renderJobsStrip(state, { now, decisions, unreadable } = {}) {
  const source = state && typeof state === 'object' ? state : {};
  const jobs = (Array.isArray(source.jobs) ? source.jobs : []).filter(job => job && typeof job === 'object');
  const events = Array.isArray(source.events) ? source.events : [];
  const at = Number.isFinite(now) ? now : Date.now();
  const needs = Number.isFinite(decisions) && decisions > 0 ? decisions : 0;
  const visible = jobs.filter(job => {
    if (job.stage !== 'passed') return true;
    const passedAt = Date.parse(job.updatedAt || '');
    return !Number.isFinite(passedAt) || at - passedAt <= JOB_HIDE_AFTER_MS;
  });
  const ordered = visible.filter(job => job.stage !== 'passed').concat(visible.filter(job => job.stage === 'passed'));
  const counts = {
    building: visible.filter(job => job.stage === 'build').length,
    review: visible.filter(job => job.stage === 'review').length,
    passed: visible.filter(job => job.stage === 'passed').length,
  };
  const head = '<div class="pl-head"><h2>Jobs</h2><span class="pl-sum">'
    + counts.building + ' building · ' + counts.review + ' in review · ' + counts.passed + ' passed</span>'
    + (needs > 0 ? '<a href="#needs-you">Needs you: ' + needs + '</a>' : '')
    + '</div>';
  const priority = source.priority && nonEmpty(source.priority.text)
    ? '<p class="priority"><strong>Priority:</strong> ' + escHtml(source.priority.text)
      + ' <span class="muted">set ' + escHtml(agoLabel(source.priority.setAt, at)) + '</span></p>'
    : '';
  const body = unreadable
    ? '<p class="empty">Jobs file could not be read.</p>'
    : ordered.length
      ? '<table class="jobs"><thead><tr><th>Job</th><th>Building</th><th>Review</th><th>Passed</th></tr></thead><tbody>'
        + ordered.map(jobRow).join('') + '</tbody></table>'
      : '<p class="empty">No jobs yet.</p>';
  const changes = events.slice(-5).reverse()
    .map(event => '<li><time datetime="' + escHtml(event.at) + '">' + escHtml(agoLabel(event.at, at)) + '</time> '
      + escHtml(event.text) + '</li>')
    .join('');
  return '<section id="jobs" class="pipeline" aria-label="Jobs">'
    + head + priority + body + '<ul class="changes">' + changes + '</ul></section>';
}

// One-line summary that follows the strip. On a phone it is the part that stays pinned, and it links back to the strip.
function jobsPin(stripHtml) {
  const sum = /<span class="pl-sum">([^<]*)<\/span>/.exec(stripHtml);
  const needs = /<a href="#needs-you">([^<]*)<\/a>/.exec(stripHtml);
  return '<a class="pl-pin" href="#jobs">Jobs: ' + (sum ? sum[1] : '') + (needs ? ' · ' + needs[1] : '') + '</a>';
}

function placeJobsBlock(root, outName, jobs, board, writeErr) {
  const file = ownedProjectFile(root, outName);
  return withOwnedLock(file, () => {
    const current = fs.readFileSync(file, 'utf8');
    const bodyTag = /<body\b[^>]*>/i.exec(current);
    const strip = renderJobsStrip(jobs, { now: Date.now(), decisions: (board.decisions || []).length });
    const block = JOBS_START + '<style>' + withFallbacks(PIPELINE_CSS.join('\n')) + '</style>' + strip + jobsPin(strip) + JOBS_END;
    const start = current.indexOf(JOBS_START);
    const end = current.indexOf(JOBS_END);
    let next;
    if (start >= 0 && end > start) {
      next = current.slice(0, start) + block + current.slice(end + JOBS_END.length);
    } else if (bodyTag) {
      const at = bodyTag.index + bodyTag[0].length;
      next = current.slice(0, at) + block + current.slice(at);
    } else {
      writeErr('Custom tracker has no body tag; jobs strip was not placed.');
      return;
    }
    if (Buffer.byteLength(next, 'utf8') > TRACKER_HTML_LIMIT) {
      if (start >= 0 && end > start) {
        writeOwnedFile(file, current.slice(0, start) + current.slice(end + JOBS_END.length));
      }
      writeErr('Custom tracker would be too large with the jobs strip; file left unchanged.');
      return;
    }
    writeOwnedFile(file, next);
  });
}

function updatedLabel(iso, now) {
  const then = Date.parse(iso || '');
  if (!Number.isFinite(then)) return 'Updated time unknown';
  const mins = Math.max(0, Math.floor((now - then) / 60000));
  return 'Updated ' + mins + 'm ago';
}

function isOverdue(worker, now) {
  if (!worker || (worker.state !== 'run' && worker.state !== 'running')) return false;
  const due = Date.parse(worker.expectedAt || '');
  return Number.isFinite(due) && due < now;
}

function pickedLabel(decision) {
  const options = Array.isArray(decision.options) ? decision.options : [];
  const picked = options.find(option => option && option.pick === true && nonEmpty(option.label));
  return picked ? picked.label : '';
}

function renderProofLinks(proofLinks) {
  if (!Array.isArray(proofLinks) || !proofLinks.length) return '';
  const items = [];
  for (const raw of proofLinks) {
    if (!raw) continue;
    let href = '';
    let label = '';
    let kind = '';
    if (typeof raw === 'string') {
      href = raw;
      label = path.basename(raw) || raw;
    } else if (typeof raw === 'object') {
      href = raw.href || '';
      label = raw.label || path.basename(href) || href;
      kind = raw.kind || '';
    }
    const safe = safeHref(href);
    if (!safe) continue;
    const isImage = kind === 'image' || IMAGE_EXT.test(safe);
    const isVideo = kind === 'video' || VIDEO_EXT.test(safe);
    if (isImage) {
      items.push(tag('a', { class: 'proof-link proof-media-link', href: safe, target: '_blank', rel: 'noopener' }, [
        tag('img', { class: 'proof-thumb', src: safe, alt: label, loading: 'lazy' }, ''),
        tag('span', null, escHtml(label)),
      ].join('')));
    } else if (isVideo) {
      items.push(tag('div', { class: 'proof-media' }, [
        tag('video', { class: 'proof-video', controls: true, preload: 'metadata', src: safe }, ''),
        tag('a', { class: 'proof-link', href: safe, target: '_blank', rel: 'noopener' }, escHtml(label)),
      ].join('')));
    } else {
      items.push(tag('a', { class: 'proof-link', href: safe, target: '_blank', rel: 'noopener' }, escHtml(label)));
    }
  }
  if (!items.length) return '';
  return tag('div', { class: 'proof-links' }, items.join(''));
}

function renderRollback(rollback) {
  if (!rollback) return '';
  let content = '';
  if (typeof rollback === 'string' && nonEmpty(rollback)) {
    content = text('p', { class: 'rollback-summary' }, rollback);
  } else if (typeof rollback === 'object') {
    const parts = [];
    if (nonEmpty(rollback.summary)) {
      parts.push(tag('p', { class: 'rollback-summary' }, '<b>Summary:</b> ' + escHtml(rollback.summary)));
    }
    if (Array.isArray(rollback.steps) && rollback.steps.length) {
      const lis = rollback.steps.map(s => text('li', null, String(s))).join('');
      parts.push(tag('ol', { class: 'rollback-steps' }, lis));
    } else if (nonEmpty(rollback.steps)) {
      parts.push(text('p', { class: 'rollback-steps' }, rollback.steps));
    }
    if (nonEmpty(rollback.verifiedAt)) {
      parts.push(text('p', { class: 'rollback-verified muted' }, 'Verified: ' + rollback.verifiedAt));
    }
    content = parts.join('');
  }
  if (!content) return '';
  return tag('details', { class: 'rollback' }, tag('summary', null, 'Rollback plan') + content);
}

function decisionCard(decision) {
  const title = nonEmpty(decision.title) ? decision.title : (nonEmpty(decision.ask) ? decision.ask : 'Open decision');
  const picked = pickedLabel(decision);
  const parts = [
    text('h3', null, title),
    text('p', { class: 'rec' }, 'Recommendation: ' + (decision.recommendation || '')),
  ];
  if (picked) parts.push(text('p', { class: 'picked' }, 'Picked: ' + picked));
  if (nonEmpty(decision.cannotUndo)) parts.push(text('p', null, 'Cannot be undone: ' + decision.cannotUndo));
  if (nonEmpty(decision.riskOfWaiting)) parts.push(text('p', null, 'Risk of waiting: ' + decision.riskOfWaiting));
  if (decision.proofLinks) parts.push(renderProofLinks(decision.proofLinks));
  return tag('article', { class: 'card' }, parts.join(''));
}

function evidenceChips(item) {
  const used = nonEmpty(item.usedAt) ? item.usedAt : (item.used === true ? 'claimed' : 'not yet');
  return tag('p', { class: 'chips' }, [
    tag('span', { class: 'chip' }, '<b>Built</b> ' + escHtml(item.builtAt || item.built || 'missing')),
    tag('span', { class: 'chip' }, '<b>Reached</b> ' + escHtml(item.reachedAt || item.reached || (item.status === 'built-only' ? 'built only' : 'missing'))),
    tag('span', { class: 'chip' }, '<b>Used</b> ' + escHtml(used)),
  ].join(''));
}

const GATE_DISPLAY = [
  ['cleanCode', 'Clean Code'],
  ['sharedContract', 'Shared Contract'],
  ['bugLock', 'Bug Lock'],
  ['liveAndParity', 'Live Match'],
  ['failureAlarm', 'Failure Alarm'],
  ['rootCause', 'Root Cause'],
];

function gateStateClass(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'pass' || s.startsWith('pass@')) return 'gp';
  if (s === 'fail') return 'gf';
  if (s === 'n/a') return 'gn';
  return 'gw';
}

function gateStateLabel(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'pass' || s.startsWith('pass@')) return 'checked';
  if (s === 'fail') return 'failed';
  if (s === 'n/a') return 'not needed';
  return 'not set up yet';
}

function renderGateStrip(item) {
  if (!item || !item.gates || typeof item.gates !== 'object') return '';
  const dots = [];
  for (const [key, label] of GATE_DISPLAY) {
    const val = item.gates[key];
    if (key === 'rootCause' && val == null) continue;
    const cls = gateStateClass(val);
    const title = label + ': ' + gateStateLabel(val);
    dots.push('<span class="g ' + cls + '" title="' + escHtml(title) + '"><i></i>' + escHtml(label) + '</span>');
  }
  return '<p class="gates">' + dots.join('') + '</p>';
}

function renderMentorLine(item) {
  if (!item || !nonEmpty(item.mentorLine)) return '';
  const raw = item.mentorLine.trim().replace(/^what protected you here:\s*/i, '');
  return '<p class="mentor"><b>What protected you here:</b> ' + escHtml(raw) + '</p>';
}

function renderEngineeringGuide() {
  return '<details class="guide"><summary>Plain-English Safety Guide: How the 5 checks protect your app</summary>' +
    '<p class="muted guide-legend">Colors: <span class="g gp"><i></i>Green = checked</span> ' +
    '<span class="g gw"><i></i>Amber = not set up yet</span> ' +
    '<span class="g gf"><i></i>Red = failed</span> ' +
    '<span class="g gn"><i></i>Gray = not needed</span></p>' +
    '<ul class="guide-list">' +
    '<li><b>Clean Code Check (Linter):</b> Catches style mistakes and basic errors before changes ship.</li>' +
    '<li><b>Shared Contract:</b> Keeps phone, web, and server using the same data shape.</li>' +
    '<li><b>Permanent Bug Lock:</b> Runs a test that fails before the fix and passes after.</li>' +
    '<li><b>Live &amp; Branch Match:</b> Confirms the real flow works and sits on your release branch.</li>' +
    '<li><b>Failure Alarm:</b> Sends background task errors to a visible place instead of hiding them.</li>' +
    '</ul></details>';
}

const noTemplate = value => String(value == null ? '' : value).replace(/\$\{/g, '$ {');

function renderDesignRecords(adrs) {
  const records = Array.isArray(adrs) ? adrs.filter(item => item && typeof item === 'object') : [];
  if (!records.length) return '';
  const confirmed = records.filter(item => item.status === 'confirmed');
  const drafts = records.filter(item => item.status !== 'confirmed');
  const ordered = [...confirmed, ...drafts];
  const budget = 18000;
  let used = 0;
  const items = [];
  for (const item of ordered) {
    const isConfirmed = item.status === 'confirmed';
    const li = tag('li', null, [
      tag('span', { class: 'badge' }, escHtml(isConfirmed ? 'Confirmed' : 'AI draft, needs your sign-off')),
      ' ',
      text('b', null, noTemplate(item.title || item.id || 'Record')),
      nonEmpty(item.topic) ? text('span', { class: 'muted' }, ' (' + noTemplate(item.topic) + ')') : '',
      nonEmpty(item.chosen) ? tag('div', null, text('span', { class: 'muted' }, 'Chosen: ') + escHtml(noTemplate(item.chosen))) : '',
      nonEmpty(item.why) ? tag('div', null, text('span', { class: 'muted' }, 'Why: ') + escHtml(noTemplate(item.why))) : '',
    ].join(''));
    if (used + li.length > budget && items.length > 0) break;
    items.push(li);
    used += li.length;
  }
  const more = ordered.length - items.length;
  if (more > 0) items.push(tag('li', null, escHtml('and ' + more + ' more')));
  return '<details class="guide"><summary>' +
    escHtml('Design Records: ' + confirmed.length + ' confirmed by you, ' + drafts.length + ' AI drafts need your sign-off') +
    '</summary><ul class="guide-list">' + items.join('') + '</ul></details>';
}

function watchCard(item) {
  const parts = [
    text('h3', null, item.title || item.id || 'Live work'),
    text('p', { class: 'muted' }, item.status || 'live'),
    evidenceChips(item),
    renderGateStrip(item),
    renderMentorLine(item),
  ];
  if (nonEmpty(item.note)) parts.push(text('p', null, item.note));
  if (item.proofLinks) parts.push(renderProofLinks(item.proofLinks));
  if (item.rollback) parts.push(renderRollback(item.rollback));
  return tag('article', { class: 'card' }, parts.join(''));
}

function readyCard(item) {
  const parts = [
    text('h3', null, item.title || item.id || 'Ready'),
    nonEmpty(item.whatItDoes) ? text('p', null, item.whatItDoes) : '',
    nonEmpty(item.verifiedAt) ? text('p', { class: 'muted' }, 'Verified: ' + item.verifiedAt) : '',
    text('p', null, 'Blocked by: ' + (nonEmpty(item.blockedBy) ? item.blockedBy : 'No explanation yet')),
    renderGateStrip(item),
    renderMentorLine(item),
  ];
  if (item.proofLinks) parts.push(renderProofLinks(item.proofLinks));
  if (item.rollback) parts.push(renderRollback(item.rollback));
  return tag('article', { class: 'card' }, parts.join(''));
}

function workerCard(worker, now) {
  const overdue = isOverdue(worker, now);
  return tag('article', { class: overdue ? 'card worker overdue' : 'card worker' }, [
    text('h3', null, (worker.who || 'Worker') + ': ' + (worker.job || worker.id || 'job')),
    text('p', null, 'Done means: ' + (worker.doneMeans || '')),
    text('p', null, 'State: ' + (worker.state || 'unknown') + (overdue ? ' · Overdue' : '')),
    text('p', null, 'Cleanup: ' + (worker.cleanupState || 'pending')),
    nonEmpty(worker.expectedAt) ? text('p', { class: 'muted' }, 'Expected: ' + worker.expectedAt) : '',
    renderGateStrip(worker),
    renderMentorLine(worker),
  ].join(''));
}

function recentCard(item) {
  const parts = [
    text('h3', null, item.title || item.id || 'Completed'),
    text('p', null, item.summary || ''),
    text('p', { class: 'muted' }, item.finishedAt || ''),
    evidenceChips(item),
    renderGateStrip(item),
    renderMentorLine(item),
  ];
  if (item.proofLinks) parts.push(renderProofLinks(item.proofLinks));
  if (item.rollback) parts.push(renderRollback(item.rollback));
  return tag('article', { class: 'card' }, parts.join(''));
}

function section(id, className, heading, cards, empty) {
  const body = cards.length ? cards.join('') : (empty ? text('p', { class: 'empty' }, empty) : '');
  if (!body) return '';
  return tag('section', { id, class: className }, text('h2', null, heading) + body);
}

const CLIENT_SCRIPT = [
  '(function () {',
  '  var KEY = "bgzflow-tracker-scroll";',
  '  function save() {',
  '    try { sessionStorage.setItem(KEY, String(window.scrollY || 0)); } catch (err) {}',
  '  }',
  '  function restore() {',
  '    try {',
  '      var raw = sessionStorage.getItem(KEY);',
  '      if (raw) window.scrollTo(0, Number(raw));',
  '    } catch (err) {}',
  '  }',
  '  function isPaused() {',
  '    return Boolean(document.hidden || document.querySelector("details[open]"));',
  '  }',
  '  function syncPauseIndicator() {',
  '    var note = document.querySelector("[data-refresh-status]");',
  '    if (!note) return;',
  '    if (document.querySelector("details[open]")) {',
  '      note.textContent = "Auto-refresh paused while reading";',
  '      note.hidden = false;',
  '    } else if (document.hidden) {',
  '      note.textContent = "Auto-refresh paused";',
  '      note.hidden = false;',
  '    } else {',
  '      note.textContent = "";',
  '      note.hidden = true;',
  '    }',
  '  }',
  '  function stamp() {',
  '    var el = document.querySelector("[data-updated]");',
  '    if (!el) return;',
  '    var then = Date.parse(el.getAttribute("data-updated") || "");',
  '    if (!then) { el.textContent = "Updated time unknown"; return; }',
  '    var mins = Math.max(0, Math.floor((Date.now() - then) / 60000));',
  '    el.textContent = "Updated " + mins + "m ago";',
  '    var running = el.getAttribute("data-worker-running") === "1";',
  '    if (mins > 30 && running) el.classList.add("stale");',
  '    else el.classList.remove("stale");',
  '    syncPauseIndicator();',
  '  }',
  '  restore();',
  '  stamp();',
  '  window.addEventListener("scroll", save, { passive: true });',
  '  document.addEventListener("toggle", syncPauseIndicator, true);',
  '  document.addEventListener("visibilitychange", syncPauseIndicator);',
  '  setInterval(stamp, 15000);',
  '  setInterval(function () {',
  '    if (isPaused()) {',
  '      syncPauseIndicator();',
  '      return;',
  '    }',
  '    save();',
  '    if (location.protocol === "file:") {',
  '      location.reload();',
  '      return;',
  '    }',
  '    fetch(location.pathname, { cache: "no-store" }).then(function (res) {',
  '      if (!res.ok) throw new Error("refresh failed");',
  '      return res.text();',
  '    }).then(function (html) {',
  '      if (isPaused()) { syncPauseIndicator(); return; }',
  '      var doc = new DOMParser().parseFromString(html, "text/html");',
  '      var next = doc.querySelector("main");',
  '      var current = document.querySelector("main");',
  '      if (!next || !current) return;',
  '      current.replaceWith(next);',
  '      restore();',
  '      stamp();',
  '    }).catch(function () {});',
  '  }, 30000);',
  '})();',
].join('\n');

const PIPELINE_CSS = [
  '.pipeline { position: sticky; top: 0; z-index: 5; max-height: 60vh; overflow: auto; background: var(--bg); border: 1px solid var(--line); border-radius: 0.9rem; padding: 0.7rem 0.9rem; margin: 0 0 1rem; }',
  '.pipeline .pl-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.7rem; }',
  '.pipeline .pl-head h2 { margin: 0; font-size: 1.05rem; }',
  '.pipeline .pl-sum { color: var(--muted); font-size: 0.8rem; }',
  '.pipeline .priority { margin: 0.35rem 0 0; font-size: 0.85rem; }',
  '.pipeline .pl-head a { margin-left: auto; font-size: 0.8rem; font-weight: 700; color: var(--harm); }',
  '.pipeline table.jobs { width: 100%; border-collapse: collapse; font-size: 0.82rem; margin-top: 0.4rem; }',
  '.pipeline table.jobs th, .pipeline table.jobs td { text-align: left; padding: 0.28rem 0.4rem; border-top: 1px solid var(--line); vertical-align: top; }',
  '.pipeline table.jobs th { font-size: 0.7rem; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); }',
  '.pipeline .jobname strong { display: block; }',
  '.pipeline .bar { display: inline-block; width: 7rem; height: 0.45rem; border-radius: 999px; background: var(--line); overflow: hidden; vertical-align: middle; }',
  '.pipeline .bar i { display: block; height: 100%; background: var(--accent); }',
  '.pipeline .pct { font-size: 0.75rem; color: var(--muted); }',
  '.pipeline .pnote { display: block; font-size: 0.75rem; color: var(--muted); }',
  '.pipeline .back { margin: 0.25rem 0 0; font-size: 0.75rem; color: var(--harm); }',
  '.pipeline .st { white-space: nowrap; color: var(--muted); }',
  '.pipeline .st-now { color: var(--accent); font-weight: 700; }',
  '.pipeline .st-done { color: var(--muted); }',
  '.pipeline .lb { display: none; }',
  '.pipeline .mk { display: inline-block; width: 1.1em; }',
  '.pipeline .st-done .mk { color: var(--accent); }',
  '.pipeline .st-wait .mk { opacity: 0.6; }',
  '.pipeline + .pl-pin { display: none; }',
  '@media (max-width: 720px) {',
  '  .pipeline + .pl-pin { display: block; position: sticky; top: 0; z-index: 5; margin: -0.5rem 0 0.8rem; padding: 0.35rem 0.6rem; border: 1px solid var(--line); border-radius: 0.6rem; background: var(--bg); color: var(--ink); font-size: 0.78rem; font-weight: 700; text-decoration: none; }',
  '  .pipeline { position: static; max-height: none; overflow: visible; padding: 0.55rem 0.6rem; }',
  '  .pipeline .pl-head { position: sticky; top: 0; z-index: 5; background: var(--bg); }',
  '  .pipeline table.jobs, .pipeline table.jobs tbody { display: block; }',
  '  .pipeline table.jobs thead { display: none; }',
  '  .pipeline table.jobs tr.job { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); column-gap: 0.4rem; border-top: 1px solid var(--line); padding: 0.35rem 0; }',
  '  .pipeline table.jobs td { border-top: 0; padding: 0.08rem 0; }',
  '  .pipeline table.jobs td.jobname { grid-column: 1 / -1; }',
  '  .pipeline table.jobs td.st { white-space: normal; font-size: 0.74rem; overflow-wrap: anywhere; }',
  '  .pipeline .lb { display: block; font-size: 0.6rem; font-weight: 400; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); }',
  '  .pipeline .changes li:nth-child(n+4) { display: none; }',
  '}',
  '.pipeline .changes { list-style: none; margin: 0.5rem 0 0; padding: 0; font-size: 0.78rem; color: var(--muted); }',
  '.pipeline .changes li { margin: 0.15rem 0; }',
  '.pipeline .changes time { color: var(--paper); background: var(--muted); border-radius: 999px; padding: 0.05rem 0.45rem; margin-right: 0.35rem; }',
];
const CSS_FALLBACKS = { '--bg': '#f3f0e8', '--paper': '#fffdf8', '--ink': '#1b1914', '--muted': '#5e584e', '--line': '#e2d9cc', '--accent': '#1f4d3a', '--harm': '#8d1d18' };
function withFallbacks(css) {
  return css.replace(/var\((--[a-z-]+)\)/g, (all, name) => (CSS_FALLBACKS[name] ? 'var(' + name + ', ' + CSS_FALLBACKS[name] + ')' : all));
}
const CLIENT_CSS = [
  ':root {',
  '  color-scheme: light dark;',
  '  --bg: #f3f0e8; --paper: #fffdf8; --ink: #1b1914; --muted: #5e584e; --line: #e2d9cc;',
  '  --accent: #1f4d3a; --amber: #8a5a00; --amber-bg: #fff3d6;',
  '  --harm: #8d1d18; --harm-bg: #fde8e4; --often: #1d3e86; --often-bg: #e6eefc;',
  '  --live: #1f4d3a; --live-bg: #e7f4ec; --overdue-bg: #fde8e4;',
  '  font-family: "Segoe UI", "Helvetica Neue", sans-serif;',
  '}',
  '@media (prefers-color-scheme: dark) {',
  '  :root {',
  '    --bg: #12110f; --paper: #1c1a17; --ink: #f4efe6; --muted: #b7ad9f; --line: #3a342c;',
  '    --accent: #8dceb0; --amber: #f0c27a; --amber-bg: #3a2c12;',
  '    --harm: #ffb4ac; --harm-bg: #4a221e; --often: #c5d6ff; --often-bg: #1c2c4e;',
  '    --live: #8dceb0; --live-bg: #163028; --overdue-bg: #4a221e;',
  '  }',
  '}',
  '* { box-sizing: border-box; }',
  'body { margin: 0; background: var(--bg); color: var(--ink); line-height: 1.45; }',
  'main { max-width: 1080px; margin: 0 auto; padding: 1.5rem 1.25rem 3rem; }',
  'h1, h2, h3 { font-family: Georgia, "Iowan Old Style", Palatino, serif; font-weight: 600; letter-spacing: -0.02em; }',
  'h1 { font-size: 2rem; line-height: 1.15; margin: 0.2rem 0 0.4rem; }',
  'h2 { font-size: 1.25rem; margin: 0 0 0.75rem; }',
  'h3 { font-size: 1.05rem; margin: 0 0 0.35rem; }',
  'p { margin: 0.3rem 0; }',
  '.eyebrow { margin: 0; text-transform: uppercase; letter-spacing: 0.14em; font-size: 0.72rem; color: var(--muted); }',
  '.stamp-row { display: flex; flex-wrap: wrap; align-items: center; gap: 0.6rem; margin-top: 0.45rem; }',
  '.stamp { display: inline-block; margin: 0; padding: 0.2rem 0.55rem; border-radius: 999px; background: var(--paper); border: 1px solid var(--line); font-size: 0.8rem; }',
  '.stamp.stale { background: var(--amber-bg); color: var(--amber); border-color: var(--amber); font-weight: 700; }',
  '.refresh-status { font-size: 0.78rem; color: var(--muted); }',
  '.tiles { display: flex; flex-wrap: wrap; gap: 0.6rem; margin: 1rem 0 1.25rem; padding: 0; list-style: none; }',
  '.tiles li { background: var(--paper); border: 1px solid var(--line); border-radius: 0.8rem; min-width: 8.5rem; padding: 0.7rem 0.85rem; }',
  '.tiles strong { display: block; font-size: 1.35rem; font-variant-numeric: tabular-nums; }',
  '.tiles span { color: var(--muted); font-size: 0.78rem; }',
  '.strip { background: var(--paper); border: 1px solid var(--line); border-radius: 1rem; padding: 1rem; margin: 0 0 0.9rem; }',
  '.strip.needs { border-color: #1b1914; }',
  '.strip.wait { background: var(--amber-bg); border-color: var(--amber); }',
  '.strip.live { border-top: 4px solid var(--live); }',
  '.card { padding: 0.75rem 0; border-top: 1px solid var(--line); }',
  '.card:first-of-type { border-top: 0; padding-top: 0; }',
  '.worker.overdue { background: var(--overdue-bg); border-radius: 0.7rem; padding: 0.7rem; margin-top: 0.4rem; }',
  '.muted, .empty { color: var(--muted); }',
  '.pills, .chips, .gates { display: flex; flex-wrap: wrap; gap: 0.35rem; }',
  '.pill, .chip { display: inline-flex; gap: 0.35rem; align-items: baseline; border-radius: 999px; padding: 0.12rem 0.55rem; font-size: 0.78rem; background: var(--bg); }',
  '.g { display: inline-flex; gap: 0.28rem; align-items: center; border-radius: 999px; padding: 0.1rem 0.48rem; font-size: 0.74rem; background: var(--bg); border: 1px solid var(--line); }',
  '.g i { width: 0.5rem; height: 0.5rem; border-radius: 50%; display: inline-block; background: var(--muted); }',
  '.g.gp { color: var(--accent); border-color: var(--accent); } .g.gp i { background: var(--accent); }',
  '.g.gw { color: var(--amber); background: var(--amber-bg); border-color: var(--amber); } .g.gw i { background: var(--amber); }',
  '.g.gf { color: var(--harm); background: var(--harm-bg); border-color: var(--harm); } .g.gf i { background: var(--harm); }',
  '.g.gn { color: var(--muted); opacity: 0.78; }',
  '.mentor { font-size: 0.85rem; color: var(--accent); margin: 0.3rem 0; }',
  'details.guide { background: var(--paper); border: 1px solid var(--line); border-radius: 0.85rem; padding: 0.6rem 0.9rem; margin: 0 0 0.9rem; font-size: 0.86rem; }',
  'details.guide summary { cursor: pointer; font-weight: 600; }',
  '.guide-legend { display: flex; flex-wrap: wrap; gap: 0.4rem; align-items: center; margin: 0.5rem 0; }',
  '.guide-list { margin: 0.35rem 0 0.2rem; padding-left: 1.2rem; }',
  '.guide-list li { margin: 0.2rem 0; }',
  '.pill.harm { background: var(--harm-bg); color: var(--harm); font-weight: 700; }',
  '.pill.often { background: var(--often-bg); color: var(--often); font-weight: 700; }',
  '.proof-links { display: flex; flex-wrap: wrap; gap: 0.4rem; margin: 0.4rem 0; align-items: center; }',
  '.proof-link { display: inline-flex; align-items: center; gap: 0.3rem; padding: 0.18rem 0.6rem; border-radius: 999px; background: var(--bg); border: 1px solid var(--line); font-size: 0.78rem; text-decoration: none; color: var(--accent); }',
  '.proof-media-link { display: inline-flex; flex-direction: column; align-items: flex-start; }',
  '.proof-thumb { max-width: 140px; max-height: 80px; border-radius: 0.35rem; display: block; object-fit: cover; border: 1px solid var(--line); margin-bottom: 0.2rem; }',
  '.proof-media { display: inline-flex; flex-direction: column; gap: 0.2rem; }',
  '.proof-video { max-width: 240px; max-height: 140px; border-radius: 0.35rem; display: block; border: 1px solid var(--line); }',
  'details.rollback { margin: 0.45rem 0 0.2rem; padding: 0.35rem 0.65rem; border-radius: 0.5rem; background: var(--bg); border: 1px solid var(--line); font-size: 0.82rem; }',
  'details.rollback summary { cursor: pointer; font-weight: 600; color: var(--muted); }',
  'details.rollback[open] summary { margin-bottom: 0.35rem; }',
  '.rollback-summary, .rollback-steps, .rollback-verified { margin: 0.2rem 0; }',
  '.lanes { display: flex; flex-direction: column; gap: 0.6rem; }',
  '.platform-health, .blind-spots { margin: 0.5rem 0; }',
  '.badge { display: inline-block; padding: 0.1rem 0.45rem; border-radius: 999px; font-size: 0.75rem; background: var(--bg); border: 1px solid var(--line); }',
  'a { color: var(--accent); }',
  '@media (prefers-color-scheme: dark) { .strip.needs { border-color: #f4efe6; } }',
  '@media (max-width: 720px) {',
  '  main { padding: 1rem 0.85rem 2.5rem; }',
  '  h1 { font-size: 1.6rem; }',
  '  .tiles li { flex: 1 1 40%; }',
  '}',
  PIPELINE_CSS.join('\n'),
].join('\n');

function summaryTiles(board) {
  const running = (board.workers || []).filter(worker => worker && (worker.state === 'run' || worker.state === 'running')).length;
  const base = [
    { value: String((board.decisions || []).length), label: 'Open decisions' },
    { value: String((board.readyToSwitchOn || []).length), label: 'Waiting to switch on' },
    { value: String((board.liveAndWatch || []).length), label: 'Live and watch' },
    { value: String(running), label: 'Workers running' },
  ];
  const custom = (board.tiles || []).filter(tile => tile && typeof tile === 'object').map(tile => ({
    value: tile.value == null ? '' : String(tile.value),
    label: tile.label == null ? '' : String(tile.label),
  }));
  return base.concat(custom);
}

function pageShell(title, main) {
  return [
    '<!DOCTYPE html>',
    '<!-- bgzflow-board-managed -->',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    text('title', null, title),
    tag('style', null, CLIENT_CSS),
    '</head>',
    '<body>',
    main,
    tag('script', null, CLIENT_SCRIPT),
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

const STEPS_CSS = [
  '#steps { margin: 0.9rem 0 1.25rem; }',
  '#steps .overall { display: flex; height: 0.7rem; border-radius: 999px; overflow: hidden; background: var(--line); }',
  '#steps .overall i { display: block; height: 100%; }',
  '#steps .o-proven { background: var(--accent); }',
  '#steps .o-live { background: var(--accent); opacity: 0.6; }',
  '#steps .o-built { background: var(--amber); opacity: 0.75; }',
  '#steps .o-work { background: var(--amber); opacity: 0.4; }',
  '#steps .legend { display: flex; flex-wrap: wrap; gap: 0.3rem 0.9rem; margin: 0.4rem 0 1rem; padding: 0; list-style: none; font-size: 0.8rem; color: var(--muted); }',
  '#steps .legend b { color: var(--ink); font-variant-numeric: tabular-nums; }',
  '#steps .steps { background: var(--paper); border: 1px solid var(--line); border-radius: 0.9rem; padding: 0.2rem 0.9rem; }',
  '#steps .row, #steps .head { display: grid; grid-template-columns: 2.4rem minmax(0, 1fr) minmax(0, 22rem); column-gap: 0.8rem; align-items: center; }',
  '#steps .head { padding: 0.5rem 0 0.3rem; font-size: 0.66rem; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); }',
  '#steps .stages { display: grid; grid-template-columns: repeat(4, 1fr); gap: 3px; }',
  '#steps .head .stages span { text-align: center; }',
  '#steps .step { border-top: 1px solid var(--line); padding: 0.55rem 0; }',
  '#steps .num { font-variant-numeric: tabular-nums; color: var(--muted); font-size: 0.85rem; overflow-wrap: anywhere; }',
  '#steps .name { overflow-wrap: anywhere; }',
  '#steps .name strong { display: block; font-size: 0.95rem; }',
  '#steps .name span { display: block; font-size: 0.8rem; color: var(--muted); }',
  '#steps .track i { display: block; height: 0.6rem; background: var(--line); border-radius: 2px; }',
  '#steps .track i:first-child { border-radius: 999px 2px 2px 999px; }',
  '#steps .track i:last-child { border-radius: 2px 999px 999px 2px; }',
  '#steps .track i.on { background: var(--accent); }',
  '#steps .track.s-work i.on, #steps .track.s-built i.on { background: var(--amber); }',
  '#steps .now { display: none; }',
  '#steps .inside { margin: 0.45rem 0 0.1rem 3.2rem; padding: 0.5rem 0.7rem; background: var(--bg); border-radius: 0.6rem; }',
  '#steps .inside .row { grid-template-columns: minmax(0, 1fr) minmax(0, 22rem); padding: 0.2rem 0; }',
  '#steps .inside .name strong { font-size: 0.85rem; font-weight: 600; }',
  '#steps .flow { display: flex; flex-wrap: wrap; align-items: center; gap: 0.3rem; font-size: 0.78rem; margin-top: 0.4rem; }',
  '#steps .flow span { border: 1px solid var(--line); background: var(--paper); border-radius: 0.5rem; padding: 0.2rem 0.5rem; overflow-wrap: anywhere; }',
  '#steps .flow span.ok { border-color: var(--accent); color: var(--accent); }',
  '#steps .flow span.no { border-color: var(--harm); color: var(--harm); }',
  '#steps .flow b { color: var(--muted); font-weight: 400; }',
  '@media (max-width: 720px) {',
  '  #steps .head { display: none; }',
  '  #steps .row { grid-template-columns: 2rem minmax(0, 1fr); row-gap: 0.35rem; }',
  '  #steps .row .track { grid-column: 1 / -1; }',
  '  #steps .now { display: inline; font-size: 0.72rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: var(--accent); margin-left: 0.4rem; }',
  '  #steps .now.s-work, #steps .now.s-built { color: var(--amber); }',
  '  #steps .now.s-none { color: var(--muted); }',
  '  #steps .inside { margin-left: 0; }',
  '  #steps .inside .row { grid-template-columns: minmax(0, 1fr); }',
  '}',
].join('\n');

const OVERALL_ORDER = ['proven', 'live', 'built', 'work', 'none'];
const OVERALL_WORDS = { proven: 'proven', live: 'live', built: 'built', work: 'in work', none: 'not started' };

function stepTrack(stage) {
  const level = STEP_STAGES.indexOf(stage);
  let cells = '';
  for (let i = 1; i <= 4; i++) cells += i <= level ? '<i class="on"></i>' : '<i></i>';
  return '<div class="stages track s-' + stage + '">' + cells + '</div>';
}

function stepRow(step) {
  const note = step.note ? text('span', null, step.note) : '';
  const row = '<div class="row"><span class="num">' + escHtml(step.id) + '</span><div class="name"><strong>'
    + escHtml(step.name) + ' <em class="now s-' + step.stage + '">' + STEP_LABELS[step.stage] + '</em></strong>'
    + note + '</div>' + stepTrack(step.stage) + '</div>';
  const parts = step.parts.map(part => '<div class="row"><div class="name"><strong>' + escHtml(part.name)
    + '</strong></div>' + stepTrack(part.stage) + '</div>').join('');
  const flow = step.flow.length
    ? '<div class="flow">' + step.flow.map(item => '<span' + (item.state === 'todo' ? '' : ' class="' + item.state + '"') + '>'
      + escHtml(item.label) + '</span>').join('<b>&rarr;</b>') + '</div>'
    : '';
  return '<div class="step">' + row + (parts || flow ? '<div class="inside">' + parts + flow + '</div>' : '') + '</div>';
}

const FRAGMENT_FALLBACKS = { ...CSS_FALLBACKS, '--amber': '#8a5a00' };
export function renderStepsFragment(steps) {
  return renderSteps(steps).replace(/var\((--[a-z-]+)\)/g,
    (all, name) => (FRAGMENT_FALLBACKS[name] ? 'var(' + name + ', ' + FRAGMENT_FALLBACKS[name] + ')' : all));
}

function renderSteps(steps) {
  const counts = Object.fromEntries(OVERALL_ORDER.map(stage => [stage, steps.filter(step => step.stage === stage).length]));
  const summary = OVERALL_ORDER.map(stage => counts[stage] + ' ' + OVERALL_WORDS[stage]).join(', ');
  const bar = OVERALL_ORDER.filter(stage => stage !== 'none' && counts[stage] > 0)
    .map(stage => '<i class="o-' + stage + '" style="width:' + Math.round(counts[stage] / steps.length * 1000) / 10 + '%"></i>')
    .join('');
  const legend = OVERALL_ORDER.map(stage => '<li><b>' + counts[stage] + '</b> ' + OVERALL_WORDS[stage] + '</li>').join('');
  const head = '<div class="head"><span>Step</span><span></span><div class="stages"><span>In work</span><span>Built</span>'
    + '<span>Live</span><span>Proven</span></div></div>';
  return '<section id="steps" aria-label="Steps"><style>' + STEPS_CSS + '</style>'
    + '<div class="overall" role="img" aria-label="' + summary + '">' + bar + '</div>'
    + '<ul class="legend">' + legend + '</ul>'
    + '<div class="steps">' + head + steps.map(stepRow).join('') + '</div></section>';
}

export function renderBoardHtml(board, archive, options = {}) {
  const source = normalizeBoard(board);
  const stored = archive && typeof archive === 'object' ? archive : emptyArchive(source.project);
  const now = Date.now();
  const running = (source.workers || []).some(worker => worker && (worker.state === 'run' || worker.state === 'running'));
  const stale = running && Number.isFinite(Date.parse(source.updatedAt || '')) && (now - Date.parse(source.updatedAt)) > 30 * 60000;
  const archivedCount = (stored.recentDone || []).length + (stored.liveAndWatch || []).length;
  const tiles = summaryTiles(source).map(tile => tag('li', null, text('strong', null, tile.value) + text('span', null, tile.label))).join('');

  const laneCards = (source.lanes || []).map(lane => tag('article', { class: 'card lane' }, [
    text('h3', null, lane.name || lane.id || 'Lane'),
    nonEmpty(lane.owner) ? text('p', { class: 'muted' }, 'Owner: ' + lane.owner) : '',
    nonEmpty(lane.wipLimit) ? text('p', null, 'WIP Limit: ' + lane.wipLimit) : '',
    nonEmpty(lane.status) ? text('p', null, 'Status: ' + lane.status) : '',
  ].join('')));

  const healthCards = (source.platformHealth || []).map(ph => tag('article', { class: 'card health' }, [
    text('h3', null, ph.platform || ph.name || 'Platform'),
    nonEmpty(ph.status) ? tag('p', null, tag('span', { class: 'badge' }, escHtml(ph.status))) : '',
    nonEmpty(ph.checks) ? text('p', null, 'Checks: ' + ph.checks) : '',
    nonEmpty(ph.lastVerified) ? text('p', { class: 'muted' }, 'Last verified: ' + ph.lastVerified) : '',
  ].join('')));

  const blindSpotCards = (source.blindSpots || []).map(bs => tag('article', { class: 'card blind-spot' }, [
    text('h3', null, bs.risk || bs.title || 'Risk'),
    nonEmpty(bs.mitigation) ? text('p', null, 'Mitigation: ' + bs.mitigation) : '',
    nonEmpty(bs.severity) ? text('p', { class: 'muted' }, 'Severity: ' + bs.severity) : '',
  ].join('')));

  const jobState = options.jobs;
  const jobList = jobState && Array.isArray(jobState.jobs) ? jobState.jobs : [];
  const newestJob = jobList.map(job => job && job.updatedAt).filter(nonEmpty).sort().at(-1) || '';
  const boardStamp = source.updatedAt || '';
  const jobStamp = Date.parse(newestJob);
  const stampIso = nonEmpty(newestJob) && (!Number.isFinite(Date.parse(boardStamp)) || jobStamp > Date.parse(boardStamp)) ? newestJob : boardStamp;
  const strip = renderJobsStrip(jobState, { now, decisions: (source.decisions || []).length, unreadable: options.unreadable === true });
  const sections = [
    strip,
    jobsPin(strip),
    text('p', { class: 'eyebrow' }, source.project || 'Project'),
    text('h1', null, source.headline || (source.project ? source.project + ' tracker' : 'Tracker')),
    tag('div', { class: 'stamp-row' }, [
      tag('p', {
        class: stale ? 'stamp stale' : 'stamp',
        'data-updated': stampIso,
        'data-worker-running': running ? '1' : '0',
      }, escHtml(updatedLabel(source.updatedAt, now))),
      '<span class="refresh-status" data-refresh-status aria-live="polite" hidden></span>',
    ].join('')),
    ...(source.steps ? [renderSteps(source.steps)] : []),
    tag('ul', { class: 'tiles' }, tiles),
    renderEngineeringGuide(),
    renderDesignRecords(options.adrs),
    section('needs-you', 'strip needs', 'Needs You Now', (source.decisions || []).map(decisionCard), 'No open decisions.'),
    section('switch-on', 'strip wait', 'Passed Review: Waiting to Switch On', (source.readyToSwitchOn || []).map(readyCard), 'Nothing is waiting to switch on.'),
    section('live-watch', 'strip live', 'Live & 1-Hour Watch', (source.liveAndWatch || []).map(watchCard), 'Nothing is live.'),
    section('active-workers', 'strip workers', 'Active Workers', (source.workers || []).map(worker => workerCard(worker, now)), 'No active workers.'),
    section('recent-done', 'strip recent', 'Recent Completed', (source.recentDone || []).map(recentCard), 'Nothing completed recently.'),
  ];

  if (laneCards.length) sections.push(section('lanes', 'strip lanes', 'Active Lanes', laneCards, ''));
  if (healthCards.length) sections.push(section('platform-health', 'strip platform-health', 'Platform Health', healthCards, ''));
  if (blindSpotCards.length) sections.push(section('blind-spots', 'strip blind-spots', 'Blind Spots & Risks', blindSpotCards, ''));

  sections.push(tag('p', { class: 'archive-link' }, '<a href="TRACKER-ARCHIVE.html">Tracker archive</a>'
    + (archivedCount ? escHtml(' (' + archivedCount + ' older items)') : '')));

  const main = tag('main', null, sections.join('\n'));
  return pageShell((source.project || 'Project') + ' tracker', main);
}

export function renderArchiveHtml(board, archive) {
  const source = normalizeBoard(board);
  const stored = archive && typeof archive === 'object' ? archive : emptyArchive(source.project);
  const recent = (stored.recentDone || []).map(item => tag('article', { class: 'card' }, [
    text('h3', null, (item.title || 'Completed') + ' (' + (item.id || 'item') + ')'),
    text('p', null, item.summary || ''),
    text('p', { class: 'muted' }, item.finishedAt || ''),
    item.proofLinks ? renderProofLinks(item.proofLinks) : '',
    item.rollback ? renderRollback(item.rollback) : '',
  ].join('')));
  const live = (stored.liveAndWatch || []).map(item => tag('article', { class: 'card' }, [
    text('h3', null, (item.title || 'Watch') + ' (' + (item.id || 'item') + ')'),
    text('p', { class: 'muted' }, item.status || ''),
    evidenceChips(item),
    item.proofLinks ? renderProofLinks(item.proofLinks) : '',
    item.rollback ? renderRollback(item.rollback) : '',
  ].join('')));
  const main = tag('main', null, [
    text('p', { class: 'eyebrow' }, source.project || 'Project'),
    text('h1', null, 'Tracker archive'),
    tag('p', null, '<a href="TRACKER.html">Back to tracker</a>'),
    section('archived-done', 'strip', 'Archived completed', recent, 'No archived completed work.'),
    section('archived-live', 'strip', 'Archived live watch', live, 'No archived live watch.'),
  ].join('\n'));
  return pageShell((source.project || 'Project') + ' tracker archive', main);
}

function formatFinding(item) {
  return item.severity + ' ' + item.code + ' ' + item.message;
}

export function renderProject(projectRoot, options = {}) {
  const root = realProject(projectRoot);
  const board = options.board || readBoard(root);
  if (!board) throw new Error('No board to render.');
  const archive = options.archive || readArchive(root);
  let adrs = [];
  try { adrs = Array.isArray(options.adrs) ? options.adrs : readAdrIndex(root).records; } catch { adrs = []; }
  let jobs = options.jobs;
  let unreadable = false;
  if (!jobs) {
    try {
      jobs = readJobs(root);
    } catch {
      jobs = { schema: 1, jobs: [], events: [] };
      unreadable = true;
    }
  }
  const html = renderBoardHtml(board, archive, { adrs, jobs, unreadable });
  const outName = outputName(options.out);
  const writeErr = options.stderr || console.error;
  const htmlBytes = Buffer.byteLength(html, 'utf8');
  const lint = lintOrchestratorBoard(root, { candidateBoard: board, candidateHtml: html, out: outName });
  if (lint.errors.length > 0) {
    for (const item of lint.errors) writeErr(formatFinding(item));
    return { ok: false, exitCode: 1, lint, html };
  }
  if (htmlBytes > TRACKER_HTML_LIMIT) {
    writeErr('error TRACKER_HTML_OVERSIZED ' + outName + ' is ' + htmlBytes + ' bytes; limit is ' + TRACKER_HTML_LIMIT + '.');
    return { ok: false, exitCode: 1, lint, html };
  }

  if (board.markdownBridge) {
    syncMarkdownBridge(root, board);
  }

  const targetFile = path.join(root, outName);
  let isCustom = false;
  if (fs.existsSync(targetFile)) {
    const stat = fs.statSync(targetFile);
    if (stat.size > 16384) {
      const existingContent = fs.readFileSync(targetFile, 'utf8');
      if (!existingContent.includes('<!-- bgzflow-board-managed -->')) {
        isCustom = true;
      }
    }
  }

  if (isCustom && options.overwriteCustom !== true) {
    const generatedRel = '.bgzflow/' + path.basename(outName, path.extname(outName)) + '.generated.html';
    writeOwnedFile(ownedProjectFile(root, generatedRel), html);
    placeJobsBlock(root, outName, jobs, board, writeErr);
    let archiveHtml = '';
    const hasArchive = (archive.recentDone || []).length > 0 || (archive.liveAndWatch || []).length > 0;
    if (hasArchive) {
      archiveHtml = renderArchiveHtml(board, archive);
      writeOwnedFile(ownedProjectFile(root, 'TRACKER-ARCHIVE.html'), archiveHtml);
    }
    return {
      ok: true,
      exitCode: 0,
      preservedCustomHtml: true,
      generatedOut: generatedRel,
      out: outName,
      lint,
      html,
      archiveHtml,
    };
  }

  writeOwnedFile(ownedProjectFile(root, outName), html);
  let archiveHtml = '';
  const hasArchive = (archive.recentDone || []).length > 0 || (archive.liveAndWatch || []).length > 0;
  if (hasArchive) {
    archiveHtml = renderArchiveHtml(board, archive);
    writeOwnedFile(ownedProjectFile(root, 'TRACKER-ARCHIVE.html'), archiveHtml);
  }
  return { ok: true, exitCode: 0, lint, html, archiveHtml, out: outName };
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

function parseBoardArgs(args) {
  const list = normalizeCliArgs(args);
  if (list[0] === 'board') list.shift();
  const rawFirst = list[0] || '';
  const command = rawFirst && !rawFirst.startsWith('-') ? list.shift() : '';
  const opts = {
    command,
    cwd: '',
    project: '',
    headline: '',
    out: '',
    file: '',
    json: '',
    jsonFlag: false,
    stdin: false,
    render: false,
    id: '',
    summary: '',
    cleanupState: '',
    mentor: '',
    allowUnconfigured: false,
    strict: false,
    overwriteCustom: false,
    title: '',
    stage: '',
    builder: '',
    reviewer: '',
    progress: '',
    note: '',
    returnNote: '',
    rootCauseReset: '',
    text: '',
    name: '',
    noteGiven: false,
    parts: [],
    flow: null,
    remove: false,
  };
  const stepOnly = new Set(['--name', '--part', '--flow', '--remove', '--fragment']);
  for (let i = 0; i < list.length; i++) {
    const arg = list[i];
    const next = () => {
      const value = list[i + 1];
      if (value == null || value.startsWith('--')) throw new Error('Missing value for ' + arg);
      i += 1;
      return value;
    };
    if (stepOnly.has(arg) && command !== 'step') throw new Error('Unknown option: ' + arg);
    if (arg === '--cwd') opts.cwd = next();
    else if (arg === '--project') opts.project = next();
    else if (arg === '--headline') opts.headline = next();
    else if (arg === '--out') opts.out = next();
    else if (arg === '--id') opts.id = next();
    else if (arg === '--summary') opts.summary = next();
    else if (arg === '--cleanup-state') opts.cleanupState = next();
    else if (arg === '--mentor') opts.mentor = next();
    else if (arg === '--title') opts.title = next();
    else if (arg === '--stage') opts.stage = next();
    else if (arg === '--builder') opts.builder = next();
    else if (arg === '--reviewer') opts.reviewer = next();
    else if (arg === '--progress') opts.progress = next();
    else if (arg === '--note') { opts.note = next(); opts.noteGiven = true; }
    else if (arg === '--name') opts.name = next();
    else if (arg === '--part') opts.parts.push(next());
    else if (arg === '--flow') opts.flow = next();
    else if (arg === '--remove') opts.remove = true;
    else if (arg === '--fragment') opts.fragment = true;
    else if (arg === '--return-note') opts.returnNote = next();
    else if (arg === '--root-cause-reset') opts.rootCauseReset = next();
    else if (arg === '--text') opts.text = next();
    else if (arg === '--allow-unconfigured') opts.allowUnconfigured = true;
    else if (arg === '--file') opts.file = next();
    else if (arg === '--overwrite-custom') opts.overwriteCustom = true;
    else if (arg === '--json') {
      const value = list[i + 1];
      if (value != null && !value.startsWith('--')) { opts.json = value; i += 1; }
      else opts.jsonFlag = true;
    } else if (arg === '--stdin') opts.stdin = true;
    else if (arg === '--render') opts.render = true;
    else if (arg === '--strict') opts.strict = true;
    else if (arg === '--') continue;
    else if (arg.startsWith('--')) throw new Error('Unknown option: ' + arg);
    else throw new Error('Unexpected argument: ' + arg);
  }
  return opts;
}

function projectCwd(opts, deps) {
  return realProject(opts.cwd || deps.cwd || process.cwd());
}

const stripBom = text => String(text ?? '').replace(/^\uFEFF/, '');

function readPayload(opts, deps) {
  if (opts.file) {
    const filePath = path.isAbsolute(opts.file)
      ? opts.file
      : path.resolve(opts.cwd || deps.cwd || process.cwd(), opts.file);
    return stripBom(fs.readFileSync(filePath, 'utf8'));
  }
  if (opts.json) return stripBom(opts.json);
  if (opts.stdin || opts.jsonFlag) {
    if (typeof deps.input === 'string') return stripBom(deps.input);
    return stripBom(fs.readFileSync(0, 'utf8'));
  }
  throw new Error('board set needs --json, --file, or --stdin.');
}

function redrawAfterUpdate(root, opts, writeErr, label) {
  try {
    const rendered = renderProject(root, { out: opts.out, overwriteCustom: opts.overwriteCustom, stderr: writeErr });
    if (!rendered.ok) writeErr('Could not redraw the tracker after the ' + label + ' update.');
  } catch (error) {
    writeErr(error && error.message ? error.message : 'Could not redraw the tracker.');
  }
}

export function runBoardCli(args = [], deps = {}) {
  const write = deps.write || deps.stdout || console.log;
  const writeErr = deps.stderr || console.error;
  try {
    const list = [...args];
    if ((list[0] || '') === 'lint' || (list[0] === 'board' && list[1] === 'lint')) {
      const start = list[0] === 'board' ? 2 : 1;
      return runOrchestratorLinterCli(list.slice(start), deps);
    }
    const opts = parseBoardArgs(list);
    if (opts.command === 'init') {
      if (!nonEmpty(opts.project)) throw new Error('board init needs --project.');
      const root = projectCwd(opts, deps);
      if (fs.existsSync(path.join(root, '.bgzflow', 'board.json'))) throw new Error('Board already exists.');
      writeBoard(root, { project: opts.project, headline: opts.headline || '', updatedAt: new Date().toISOString() });
      const rendered = renderProject(root, { out: opts.out, overwriteCustom: opts.overwriteCustom, stderr: writeErr });
      if (!rendered.ok) return rendered.exitCode;
      write('initialized ' + opts.project);
      return 0;
    }
    if (opts.command === 'set') {
      const root = projectCwd(opts, deps);
      const patch = JSON.parse(readPayload(opts, deps));
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Board JSON must be an object.');
      const current = readBoard(root) || normalizeBoard({});
      const next = normalizeBoard({ ...current, ...patch, schema: 1 });
      writeBoard(root, next);
      if (opts.render) {
        const rendered = renderProject(root, { out: opts.out, overwriteCustom: opts.overwriteCustom, stderr: writeErr });
        if (!rendered.ok) return rendered.exitCode;
      }
      write('board updated');
      return 0;
    }
    if (opts.command === 'complete-worker') {
      if (!nonEmpty(opts.id)) throw new Error('complete-worker needs --id.');
      if (!nonEmpty(opts.summary)) throw new Error('complete-worker needs --summary.');
      const root = projectCwd(opts, deps);
      completeWorker(root, {
        id: opts.id,
        summary: opts.summary,
        cleanupState: opts.cleanupState,
        mentor: opts.mentor,
        allowUnconfigured: opts.allowUnconfigured,
      });
      if (opts.render) {
        const rendered = renderProject(root, { out: opts.out, overwriteCustom: opts.overwriteCustom, stderr: writeErr });
        if (!rendered.ok) return rendered.exitCode;
      }
      write('worker completed ' + opts.id);
      return 0;
    }
    if (opts.command === 'export-md') {
      const root = projectCwd(opts, deps);
      const board = readBoard(root) || normalizeBoard({});
      const md = renderBoardMarkdown(board);
      const outPath = opts.out || opts.file || 'BOARD.md';
      const file = ownedProjectFile(root, outPath);
      writeOwnedFile(file, md);
      write('exported markdown to ' + outPath);
      return 0;
    }
    if (opts.command === 'job') {
      if (!nonEmpty(opts.id)) throw new Error('board job needs --id.');
      const root = projectCwd(opts, deps);
      const update = { id: opts.id };
      if (opts.title !== '') update.title = opts.title;
      if (opts.stage !== '') update.stage = opts.stage;
      if (opts.builder !== '') update.builder = opts.builder;
      if (opts.reviewer !== '') update.reviewer = opts.reviewer;
      if (opts.progress !== '') update.progress = opts.progress;
      if (opts.note !== '') update.progressNote = opts.note;
      if (opts.returnNote !== '') update.returnNote = opts.returnNote;
      if (opts.rootCauseReset !== '') update.rootCauseReset = opts.rootCauseReset;
      const prevJob = readJobs(root).jobs.find(entry => entry && entry.id === opts.id);
      const prevStage = prevJob ? prevJob.stage : '';
      const prevReturnNote = prevJob?.returnNote || '';
      const state = updateJob(root, update);
      const job = state.jobs.find(entry => entry && entry.id === opts.id);
      if (job && opts.stage === 'passed' && prevStage !== 'passed' && (Number(job.round) >= 2 || (job.rootCauseResets && job.rootCauseResets.length))) {
        const lastReset = job.rootCauseResets?.length ? job.rootCauseResets[job.rootCauseResets.length - 1]?.summary : '';
        captureLiveVerifiedFix({
          projectRoot: root,
          cwd: root,
          jobId: job.id,
          title: job.title,
          round: job.round,
          returnNote: prevReturnNote || opts.returnNote || '',
          rootCauseReset: lastReset || '',
          source: 'live-board-pass',
        });
      }
      write('job ' + opts.id + ': ' + (job ? job.stage : ''));
      redrawAfterUpdate(root, opts, writeErr, 'job');
      return 0;
    }
    if (opts.command === 'step' && opts.fragment) {
      const board = readBoard(projectCwd(opts, deps));
      const steps = board ? normalizeBoard(board).steps || [] : [];
      if (!steps.length) throw new Error('This project has no steps yet.');
      write(renderStepsFragment(steps));
      return 0;
    }
    if (opts.command === 'step') {
      if (!nonEmpty(opts.id)) throw new Error('board step needs --id.');
      const root = projectCwd(opts, deps);
      const update = { id: opts.id };
      if (opts.remove) update.remove = true;
      if (opts.name !== '') update.name = opts.name;
      if (opts.stage !== '') update.stage = opts.stage;
      if (opts.noteGiven) update.note = opts.note;
      if (opts.parts.length) update.parts = opts.parts.map(parsePart);
      if (opts.flow !== null) update.flow = parseFlow(opts.flow);
      const board = updateStep(root, update);
      const id = opts.id.trim();
      const step = (board.steps || []).find(entry => entry.id === id);
      write(opts.remove ? 'step ' + id + ' removed' : 'step ' + id + ': ' + step.stage);
      redrawAfterUpdate(root, opts, writeErr, 'step');
      return 0;
    }
    if (opts.command === 'priority') {
      if (!nonEmpty(opts.text)) throw new Error('board priority needs --text.');
      const root = projectCwd(opts, deps);
      setPriority(root, opts.text);
      write('priority set');
      redrawAfterUpdate(root, opts, writeErr, 'priority');
      return 0;
    }
    if (opts.command === 'render' || !opts.command) {
      const root = projectCwd(opts, deps);
      if (!opts.command && !fs.existsSync(path.join(root, '.bgzflow', 'board.json'))) {
        writeErr('Usage: board init|set|complete-worker|job|step|priority|render|export-md|lint');
        return 2;
      }
      const rendered = renderProject(root, { out: opts.out, overwriteCustom: opts.overwriteCustom, stderr: writeErr });
      if (!rendered.ok) return rendered.exitCode;
      write('rendered ' + rendered.out);
      return 0;
    }
    writeErr('Usage: board init|set|complete-worker|job|step|priority|render|export-md|lint');
    return 2;
  } catch (error) {
    writeErr(error && error.message ? error.message : 'Board command failed.');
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
  process.exitCode = runBoardCli(process.argv.slice(2));
}
