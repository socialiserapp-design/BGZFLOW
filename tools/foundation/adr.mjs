import fs from 'node:fs';
import path from 'node:path';
import { ownedPath, writeOwnedFile } from '../../hooks/lib/owned-path.mjs';

// Architecture Decision Records: short, durable "why" cards that every lead and worker can see.
// Storage: <projectRoot>/.bgzflow/adrs/index.json (active records only), <id>.md (one card per
// active record) and archive/<timestamp>-<id>.md (replaced cards).

export const ADR_CARD_LIMIT = 1200;
export const ADR_BLOAT_WARN = 25;
const INDEX_REL = '.bgzflow/adrs/index.json';
const DIR_REL = '.bgzflow/adrs';
const ARCHIVE_REL = '.bgzflow/adrs/archive';
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const RESERVED_IDS = new Set(['__proto__', 'constructor', 'prototype', 'con', 'nul', 'aux', 'prn', 'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9', 'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9']);
const STATUSES = new Set(['confirmed', 'draft']);
const MAX_RECORDS_READ = 200;
const READ_CAP = 2000;

const CONFIRMED_LABEL = 'CONFIRMED by the founder (do not reverse without the founder\'s approval)';
const DRAFT_LABEL = 'DRAFT (an AI choice, not yet approved by the founder: do not treat as permanent, flag it)';

export function safeAdrId(id) {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(id) || id.includes('..') || id.endsWith('.')) return false;
  const lower = id.toLowerCase();
  return !RESERVED_IDS.has(lower) && !RESERVED_IDS.has(lower.split('.')[0]);
}

const clean = value => (typeof value === 'string' ? value : value == null ? '' : String(value)).replace(/\s+/g, ' ').trim();
const clip = (value, max) => (value.length > max ? value.slice(0, Math.max(0, max - 3)).trimEnd() + '...' : value);

function parseSafeJson(raw) {
  return JSON.parse(String(raw).replace(/^\uFEFF/, ''), (key, value) => (UNSAFE_KEYS.has(key) ? undefined : value));
}

function realRoot(projectRoot) {
  if (typeof projectRoot !== 'string' || !projectRoot) throw new Error('Project folder is required.');
  const root = fs.realpathSync.native(projectRoot);
  if (!fs.statSync(root).isDirectory()) throw new Error('Project must be a folder.');
  return root;
}

export function normalizeAdrPath(raw, root) {
  let value = clean(raw).replace(/\\/g, '/');
  if (!value) return '';
  if (value === '*') return '*';
  if (root && (path.isAbsolute(value) || /^[a-zA-Z]:\//.test(value))) {
    const rel = path.relative(root, value).replace(/\\/g, '/');
    if (!rel || rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) return '';
    value = rel;
  }
  value = value.replace(/^(\.\/)+/, '').replace(/\/\*{1,2}$/, '').replace(/\/+$/, '');
  if (!value || value.split('/').some(part => part === '..' || part === '')) return '';
  return value.slice(0, 160);
}

function normalizePaths(raw, root) {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
  const out = [];
  for (const item of list) {
    const value = normalizeAdrPath(item, root);
    if (value && !out.includes(value)) out.push(value);
  }
  return out.slice(0, 16);
}

function normalizeStored(entry, root) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  if (!safeAdrId(entry.id)) return null;
  const record = {
    id: entry.id,
    title: clip(clean(entry.title), READ_CAP) || entry.id,
    topic: clip(clean(entry.topic), 200),
    status: STATUSES.has(entry.status) ? entry.status : 'draft',
    paths: normalizePaths(entry.paths, root),
    chosen: clip(clean(entry.chosen), READ_CAP),
    rejected: clip(clean(entry.rejected), READ_CAP),
    why: clip(clean(entry.why), READ_CAP),
    sourceQuote: clip(clean(entry.sourceQuote), READ_CAP),
    decidedAt: clean(entry.decidedAt).slice(0, 40),
    updatedAt: clean(entry.updatedAt).slice(0, 40),
  };
  if (safeAdrId(entry.supersedes)) record.supersedes = entry.supersedes;
  return record;
}

function emptyIndex() {
  return { schema: 1, updatedAt: '', records: [] };
}

// Fail-open: any problem reading returns an empty index, never throws.
export function readAdrIndex(projectRoot) {
  try {
    const root = realRoot(projectRoot);
    const file = ownedPath(root, INDEX_REL);
    if (!file || !fs.existsSync(file) || !fs.lstatSync(file).isFile()) return emptyIndex();
    if (fs.statSync(file).size > 512 * 1024) return emptyIndex();
    const parsed = parseSafeJson(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.records)) return emptyIndex();
    const seen = new Set();
    const records = [];
    for (const entry of parsed.records.slice(0, MAX_RECORDS_READ)) {
      const record = normalizeStored(entry, root);
      if (!record || seen.has(record.id)) continue;
      seen.add(record.id);
      records.push(record);
    }
    return { schema: 1, updatedAt: clean(parsed.updatedAt).slice(0, 40), records };
  } catch {
    return emptyIndex();
  }
}

export function renderAdrCard(record) {
  const lines = [
    '# ' + record.title,
    'Status: ' + (record.status === 'confirmed' ? 'confirmed by the founder' : 'draft (AI choice, founder sign-off needed)'),
  ];
  if (record.topic) lines.push('Topic: ' + record.topic);
  if (record.paths.length) lines.push('Applies to: ' + record.paths.join(', '));
  lines.push('Chosen: ' + record.chosen);
  if (record.rejected) lines.push('Rejected: ' + record.rejected);
  lines.push('Why: ' + record.why);
  if (record.sourceQuote) lines.push('Founder said: "' + record.sourceQuote + '"');
  lines.push('Decided: ' + (record.decidedAt || '').slice(0, 10) + ' (id ' + record.id + ')');
  if (record.supersedes) lines.push('Replaces: ' + record.supersedes);
  return lines.join('\n') + '\n';
}

function cardBytes(record) {
  return Buffer.byteLength(renderAdrCard(record), 'utf8');
}

function validateRecord(record) {
  if (!safeAdrId(record.id)) throw new Error('Record id must be 1 to 64 characters: lowercase letters, digits, dot, dash or underscore, starting with a letter or digit.');
  if (!record.title) throw new Error('Record needs a title.');
  if (!STATUSES.has(record.status)) throw new Error('Status must be confirmed or draft.');
  if (record.status === 'confirmed') {
    const missing = ['chosen', 'why', 'sourceQuote'].filter(key => !record[key]);
    if (missing.length) {
      throw new Error('A confirmed record needs the founder\'s own words. Missing: ' + missing.join(', ') + '. Use status draft if the founder has not signed off.');
    }
  }
  const bytes = cardBytes(record);
  if (bytes > ADR_CARD_LIMIT) {
    throw new Error('Record "' + record.id + '" card is ' + bytes + ' bytes; the limit is ' + ADR_CARD_LIMIT + '. Shorten the chosen, rejected, why or quote text. Nothing was saved.');
  }
}

function stamp(now) {
  return (now instanceof Date ? now : new Date(now || Date.now())).toISOString();
}

function archiveStamp(iso) {
  return iso.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

function ensureDirs(root) {
  const dir = ownedPath(root, DIR_REL, { directory: true, create: true });
  const archive = ownedPath(root, ARCHIVE_REL, { directory: true, create: true });
  if (!dir || !archive) throw new Error('Refusing to use an unsafe .bgzflow/adrs folder.');
}

function cardFile(root, id) {
  const file = ownedPath(root, DIR_REL + '/' + id + '.md');
  if (!file) throw new Error('Refusing unsafe card path for ' + id + '.');
  return file;
}

function archiveCard(root, id, fallbackRecord, iso, removeOriginal) {
  const file = cardFile(root, id);
  let body = '';
  const exists = fs.existsSync(file) && fs.lstatSync(file).isFile();
  if (exists) body = fs.readFileSync(file, 'utf8');
  else if (fallbackRecord) body = renderAdrCard(fallbackRecord);
  else return '';
  let at = new Date(iso);
  let name;
  for (let i = 0; i < 600; i++) {
    name = archiveStamp(at.toISOString()) + '-' + id + '.md';
    const target = ownedPath(root, ARCHIVE_REL + '/' + name);
    if (!target) throw new Error('Refusing unsafe archive path.');
    if (!fs.existsSync(target)) break;
    at = new Date(at.getTime() + 1000);
  }
  writeOwnedFile(ownedPath(root, ARCHIVE_REL + '/' + name), body);
  if (removeOriginal && exists) {
    const checked = cardFile(root, id);
    fs.unlinkSync(checked);
  }
  return name;
}

function writeIndex(root, records, iso) {
  const payload = { schema: 1, updatedAt: iso, records };
  writeOwnedFile(ownedPath(root, INDEX_REL), JSON.stringify(payload, null, 2) + '\n');
}

function buildRecord(root, input, existing, iso) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Record must be an object.');
  const pick = key => (input[key] !== undefined ? clean(input[key]) : existing ? existing[key] || '' : '');
  const record = {
    id: clean(input.id),
    title: pick('title'),
    topic: pick('topic'),
    status: input.status !== undefined ? clean(input.status) : existing ? existing.status : 'draft',
    paths: input.paths !== undefined ? normalizePaths(input.paths, root) : existing ? existing.paths : [],
    chosen: pick('chosen'),
    rejected: pick('rejected'),
    why: pick('why'),
    sourceQuote: pick('sourceQuote'),
    decidedAt: existing ? existing.decidedAt : iso,
    updatedAt: iso,
  };
  if (input.paths !== undefined && !record.paths.length && clean(Array.isArray(input.paths) ? input.paths.join('') : input.paths)) {
    throw new Error('Paths must be repo-relative, for example src/billing, or *.');
  }
  if (existing && record.chosen !== existing.chosen) record.decidedAt = iso;
  const supersedes = input.supersedes !== undefined ? clean(input.supersedes) : existing ? existing.supersedes || '' : '';
  if (supersedes) {
    if (!safeAdrId(supersedes)) throw new Error('Replaced record id is not a safe id.');
    if (supersedes === record.id) throw new Error('A record cannot replace itself.');
    record.supersedes = supersedes;
  }
  validateRecord(record);
  return record;
}

function applyUpsert(root, records, record, existing, input, iso) {
  const changed = !existing || existing.chosen !== record.chosen || existing.status !== record.status;
  let archived = '';
  if (existing && (changed || (input.supersedes !== undefined && clean(input.supersedes)))) {
    archived = archiveCard(root, record.id, existing, iso, false);
  }
  writeOwnedFile(cardFile(root, record.id), renderAdrCard(record));
  const next = records.filter(item => item.id !== record.id);
  const position = existing ? records.findIndex(item => item.id === record.id) : next.length;
  next.splice(Math.min(position, next.length), 0, record);
  const archivedOld = [];
  const oldId = input.supersedes !== undefined ? clean(input.supersedes) : '';
  let result = next;
  if (oldId && oldId !== record.id) {
    const old = next.find(item => item.id === oldId);
    const name = archiveCard(root, oldId, old, iso, true);
    if (name) archivedOld.push(name);
    result = next.filter(item => item.id !== oldId);
  }
  return { records: result, archived: [archived, ...archivedOld].filter(Boolean) };
}

export function upsertAdr(projectRoot, input, options = {}) {
  const root = realRoot(projectRoot);
  const iso = stamp(options.now);
  const index = readAdrIndex(root);
  const id = clean(input && input.id);
  if (!safeAdrId(id)) validateRecord({ id, title: 'x', status: 'draft', paths: [], chosen: '', why: '', sourceQuote: '' });
  const existing = index.records.find(item => item.id === id);
  const record = buildRecord(root, input, existing, iso);
  ensureDirs(root);
  const applied = applyUpsert(root, index.records, record, existing, input, iso);
  writeIndex(root, applied.records, iso);
  return { record, archived: applied.archived, total: applied.records.length };
}

export function confirmAdr(projectRoot, id, details = {}, options = {}) {
  const root = realRoot(projectRoot);
  if (!safeAdrId(id)) throw new Error('Record id is not a safe id.');
  const existing = readAdrIndex(root).records.find(item => item.id === id);
  if (!existing) throw new Error('No record with id "' + id + '".');
  const quote = clean(details.sourceQuote);
  if (!quote) throw new Error('Confirming needs the founder\'s own words (--quote).');
  const input = { id, status: 'confirmed', sourceQuote: quote };
  if (clean(details.chosen)) input.chosen = details.chosen;
  if (clean(details.why)) input.why = details.why;
  return upsertAdr(root, input, options);
}

export function supersedeAdr(projectRoot, oldId, newId, options = {}) {
  const root = realRoot(projectRoot);
  if (!safeAdrId(oldId) || !safeAdrId(newId)) throw new Error('Record ids must be safe ids.');
  if (oldId === newId) throw new Error('A record cannot replace itself.');
  const iso = stamp(options.now);
  const index = readAdrIndex(root);
  const old = index.records.find(item => item.id === oldId);
  const fresh = index.records.find(item => item.id === newId);
  if (!fresh) throw new Error('No record with id "' + newId + '". Create the new record first.');
  if (!old) throw new Error('No active record with id "' + oldId + '".');
  const record = { ...fresh, supersedes: oldId, updatedAt: iso };
  validateRecord(record);
  ensureDirs(root);
  const archived = archiveCard(root, oldId, old, iso, true);
  writeOwnedFile(cardFile(root, newId), renderAdrCard(record));
  const records = index.records.filter(item => item.id !== oldId).map(item => (item.id === newId ? record : item));
  writeIndex(root, records, iso);
  return { record, archived: archived ? [archived] : [], total: records.length };
}

function prefixMatch(entry, target) {
  return target === entry || target.startsWith(entry + '/');
}

function rankRecords(records, paths) {
  const specific = [];
  const wild = [];
  for (const record of records) {
    if (record.paths.includes('*')) { wild.push(record); continue; }
    let best = -1;
    for (const entry of record.paths) {
      if (entry === '*') continue;
      if (paths.some(target => prefixMatch(entry, target))) best = Math.max(best, entry.length);
    }
    if (best >= 0) specific.push({ record, best });
  }
  specific.sort((a, b) => b.best - a.best || (a.record.status === b.record.status ? 0 : a.record.status === 'confirmed' ? -1 : 1));
  return { specific: specific.map(item => item.record), wild };
}

export function matchAdrsForPaths(projectRoot, paths = []) {
  try {
    const root = realRoot(projectRoot);
    const targets = (Array.isArray(paths) ? paths : [paths]).map(item => normalizeAdrPath(item, root)).filter(Boolean);
    const { specific, wild } = rankRecords(readAdrIndex(root).records, targets);
    return [...specific, ...wild];
  } catch {
    return [];
  }
}

const WORD_STOP = new Set(['src', 'lib', 'app', 'apps', 'test', 'tests', 'docs', 'index', 'main', 'packages', 'package', 'common', 'shared', 'utils', 'core']);

function pathWords(record) {
  const words = new Set();
  for (const entry of record.paths) {
    if (entry === '*') continue;
    for (const part of entry.split(/[/._-]+/)) {
      const word = part.toLowerCase();
      if (word.length >= 4 && !WORD_STOP.has(word)) words.add(word);
    }
  }
  for (const part of String(record.topic || '').toLowerCase().split(/[^a-z0-9]+/)) {
    if (part.length >= 4 && !WORD_STOP.has(part)) words.add(part);
  }
  return [...words];
}

function oneLine(record, { withPaths = false } = {}) {
  let line = '- [' + record.id + '] ' + record.title + ': ' + record.chosen;
  if (record.why) line += ' Why: ' + record.why;
  if (record.rejected) line += ' Rejected: ' + record.rejected;
  if (withPaths && record.paths.length) line += ' (' + record.paths.join(', ') + ')';
  return clip(line, 300);
}

function packGroups(confirmed, drafts, header, maxChars, lineFn, draftLabel) {
  const out = header ? [header] : [];
  let used = out.join('\n').length;
  let shown = 0;
  const total = confirmed.length + drafts.length;
  const groups = [
    [CONFIRMED_LABEL + ':', confirmed],
    [draftLabel || (DRAFT_LABEL + ':'), drafts],
  ];
  const reserve = 60;
  for (const [label, list] of groups) {
    if (!list.length) continue;
    if (used + label.length + 1 + reserve > maxChars && shown > 0) break;
    out.push(label);
    used += label.length + 1;
    for (const record of list) {
      const line = lineFn(record);
      if (used + line.length + 1 + (shown + 1 < total ? reserve : 0) > maxChars && shown > 0) break;
      out.push(line);
      used += line.length + 1;
      shown += 1;
    }
  }
  if (shown < total) out.push('...and ' + (total - shown) + ' more. Run bgz adr list to see all.');
  return out.join('\n');
}

export function selectAdrsForTask(projectRoot, options = {}) {
  try {
    const root = realRoot(projectRoot);
    const { task = '', doneMeans = '', targetPaths = [], maxRecords = 6, maxChars = 1800 } = options;
    const records = readAdrIndex(root).records;
    if (!records.length) return '';
    const body = (clean(task) + ' ' + clean(doneMeans)).toLowerCase();
    const targets = (Array.isArray(targetPaths) ? targetPaths : [targetPaths]).map(item => normalizeAdrPath(item, root)).filter(Boolean);
    for (const token of body.split(/[\s,;:()"'`]+/)) {
      const value = normalizeAdrPath(token, root);
      if (value && value.includes('/')) targets.push(value);
    }
    const { specific, wild } = rankRecords(records, targets);
    const picked = [...specific];
    const bodyWords = new Set(body.split(/[^a-z0-9]+/).filter(Boolean));
    for (const record of records) {
      if (picked.includes(record) || wild.includes(record)) continue;
      if (pathWords(record).some(word => bodyWords.has(word))) picked.push(record);
    }
    for (const record of wild) picked.push(record);
    const chosen = picked.slice(0, Math.max(1, Number(maxRecords) || 6));
    if (!chosen.length) return '';
    const confirmed = chosen.filter(record => record.status === 'confirmed');
    const drafts = chosen.filter(record => record.status !== 'confirmed');
    const dropped = picked.length - chosen.length;
    let block = packGroups(confirmed, drafts, '', Math.max(300, Number(maxChars) || 1800), record => oneLine(record));
    if (dropped > 0 && !/\.\.\.and \d+ more/.test(block)) block += '\n...and ' + dropped + ' more. Run bgz adr list to see all.';
    return block;
  } catch {
    return '';
  }
}

export function renderStartupAdrSummary(projectRoot, options = {}) {
  try {
    const maxChars = Math.max(200, Number(options.maxChars) || 1500);
    const records = readAdrIndex(realRoot(projectRoot)).records;
    if (!records.length) return '';
    const confirmed = records.filter(record => record.status === 'confirmed');
    const drafts = records.filter(record => record.status !== 'confirmed');
    const header = 'Design records: why past choices were made. Read them before changing a settled choice. Run bgz adr list for detail.';
    const draftLabel = 'DRAFT, needs the founder\'s sign-off (an AI choice, not permanent: ask the founder to confirm or change it):';
    return packGroups(confirmed, drafts, header, maxChars, record => {
      let line = '- [' + record.id + '] ' + record.title + ': ' + record.chosen;
      if (record.paths.length && !record.paths.includes('*')) line += ' (' + record.paths.slice(0, 3).join(', ') + ')';
      return clip(line, 220);
    }, draftLabel);
  } catch {
    return '';
  }
}

export function renderPathEditAdrReminder(projectRoot, editedPaths, options = {}) {
  const empty = { text: '', matchedIds: [] };
  try {
    const { seenIds = [], maxChars = 360 } = options;
    const seen = new Set(Array.isArray(seenIds) ? seenIds : []);
    const root = realRoot(projectRoot);
    const targets = (Array.isArray(editedPaths) ? editedPaths : [editedPaths]).map(item => normalizeAdrPath(item, root)).filter(Boolean);
    if (!targets.length) return empty;
    const { specific, wild } = rankRecords(readAdrIndex(root).records, targets);
    const fresh = specific.filter(record => !seen.has(record.id));
    const pool = fresh.length ? fresh : wild.filter(record => !seen.has(record.id));
    if (!pool.length) return empty;
    const parts = [];
    const ids = [];
    let used = 0;
    for (const record of pool) {
      const lead = record.status === 'confirmed'
        ? 'Design record [' + record.id + '] (confirmed by the founder): '
        : 'Design record [' + record.id + '] (AI draft, not yet approved by the founder): ';
      const tail = record.status === 'confirmed' ? ' Do not reverse without the founder\'s approval.' : ' Flag it; do not treat as permanent.';
      let piece = lead + record.chosen + (record.why ? ' Why: ' + record.why : '') + tail;
      const room = maxChars - used - (parts.length ? 1 : 0);
      if (piece.length > room) {
        if (parts.length) break;
        const keep = Math.max(0, room - lead.length - tail.length - 3);
        piece = lead + clip(record.chosen, keep + 3) + tail;
        if (piece.length > room) piece = clip(piece, room);
      }
      parts.push(piece);
      ids.push(record.id);
      used += piece.length + (parts.length > 1 ? 1 : 0);
    }
    return { text: parts.join(' '), matchedIds: ids };
  } catch {
    return empty;
  }
}

function parseAdrArgs(args) {
  const list = [];
  for (const arg of args) {
    if (typeof arg === 'string' && arg.startsWith('--') && arg.includes('=')) {
      const at = arg.indexOf('=');
      list.push(arg.slice(0, at), arg.slice(at + 1));
    } else list.push(arg);
  }
  const opts = { command: '', json: false, status: 'all' };
  const flags = {
    '--cwd': 'cwd', '--id': 'id', '--title': 'title', '--topic': 'topic', '--status': 'status', '--paths': 'paths',
    '--chosen': 'chosen', '--rejected': 'rejected', '--why': 'why', '--quote': 'quote', '--supersedes': 'supersedes',
    '--by': 'by', '--file': 'file', '--for-path': 'forPath',
  };
  for (let i = 0; i < list.length; i++) {
    const arg = list[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--') continue;
    else if (Object.prototype.hasOwnProperty.call(flags, arg)) {
      const value = list[i + 1];
      if (value == null || (value.startsWith('--') && value.length > 2)) throw new Error('Missing value for ' + arg);
      opts[flags[arg]] = value;
      i += 1;
    } else if (arg.startsWith('--')) throw new Error('Unknown option: ' + arg);
    else if (!opts.command) opts.command = arg;
    else throw new Error('Unexpected argument: ' + arg);
  }
  return opts;
}

const USAGE = 'Usage: bgz adr list [--status confirmed|draft|all] [--for-path <rel>] [--json] | set --id <id> --title <t> --status confirmed|draft --chosen <c> --why <w> [--paths "a,b"] [--topic] [--rejected] [--quote] [--supersedes <id>] | confirm --id <id> --quote <words> | supersede --id <old> --by <new> | import --file <json> [--cwd <dir>]';

export function runAdrCli(args = [], deps = {}) {
  const write = deps.write || deps.stdout || console.log;
  const writeErr = deps.stderr || console.error;
  try {
    const opts = parseAdrArgs(Array.isArray(args) ? args : []);
    const root = realRoot(opts.cwd || deps.cwd || process.cwd());
    const now = deps.now;
    if (opts.command === 'list') {
      if (!['all', 'confirmed', 'draft'].includes(opts.status)) throw new Error('--status must be confirmed, draft or all.');
      let records = opts.forPath ? matchAdrsForPaths(root, [opts.forPath]) : readAdrIndex(root).records;
      if (opts.status !== 'all') records = records.filter(record => record.status === opts.status);
      if (opts.json) { write(JSON.stringify({ schema: 1, records }, null, 2)); return 0; }
      if (!records.length) { write('No design records.'); return 0; }
      for (const record of records) {
        write('[' + record.status + '] ' + record.id + ': ' + record.title + '\n  chosen: ' + record.chosen + '\n  why: ' + record.why
          + (record.paths.length ? '\n  applies to: ' + record.paths.join(', ') : ''));
      }
      return 0;
    }
    if (opts.command === 'set') {
      const input = { id: opts.id, title: opts.title, status: opts.status === 'all' ? undefined : opts.status };
      for (const key of ['topic', 'paths', 'chosen', 'rejected', 'why', 'supersedes']) if (opts[key] !== undefined) input[key] = opts[key];
      if (opts.quote !== undefined) input.sourceQuote = opts.quote;
      if (input.status === undefined) delete input.status;
      if (!input.title && !readAdrIndex(root).records.some(item => item.id === input.id)) throw new Error('adr set needs --title.');
      const result = upsertAdr(root, input, { now });
      write('saved ' + result.record.id + ' (' + result.record.status + ')' + (result.archived.length ? '; archived ' + result.archived.length + ' old card(s)' : ''));
      return 0;
    }
    if (opts.command === 'confirm') {
      if (!opts.id) throw new Error('adr confirm needs --id.');
      const result = confirmAdr(root, opts.id, { sourceQuote: opts.quote, chosen: opts.chosen, why: opts.why }, { now });
      write('confirmed ' + result.record.id);
      return 0;
    }
    if (opts.command === 'supersede') {
      if (!opts.id || !opts.by) throw new Error('adr supersede needs --id <old> and --by <new>.');
      const result = supersedeAdr(root, opts.id, opts.by, { now });
      write(opts.id + ' replaced by ' + result.record.id);
      return 0;
    }
    if (opts.command === 'import') {
      if (!opts.file) throw new Error('adr import needs --file.');
      const file = path.isAbsolute(opts.file) ? opts.file : path.resolve(root, opts.file);
      if (fs.statSync(file).size > 512 * 1024) throw new Error('Import file is too large.');
      const parsed = parseSafeJson(fs.readFileSync(file, 'utf8'));
      if (!parsed || !Array.isArray(parsed.records)) throw new Error('Import file must be JSON with a records array.');
      const iso = stamp(now);
      let current = readAdrIndex(root).records;
      const staged = [];
      for (const entry of parsed.records) {
        const id = clean(entry && entry.id);
        const existing = current.find(item => item.id === id);
        const record = buildRecord(root, entry, existing, iso);
        staged.push({ entry, record });
        current = current.filter(item => item.id !== id).concat([record]);
      }
      let done = 0;
      for (const item of staged) { upsertAdr(root, item.entry, { now: iso }); done += 1; }
      write('imported ' + done + ' record(s)');
      return 0;
    }
    writeErr(USAGE);
    return 1;
  } catch (error) {
    writeErr(error && error.message ? error.message : 'ADR command failed.');
    return 1;
  }
}
