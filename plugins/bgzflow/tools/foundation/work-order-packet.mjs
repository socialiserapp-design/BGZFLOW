import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SPECIALISTS } from './specialists.mjs';

// Packet half of the work-order runner: model cards, the specialist header, lean skill delivery and launcher placeholders.
const dir = path.dirname(fileURLToPath(import.meta.url));
export const SHIPPED_CARDS = path.resolve(dir, '..', '..', 'skills', 'bg-model-cards', 'cards');
function parseCard(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const header = [];
  const blocks = new Map();
  let current = null;
  for (const line of lines) {
    const match = /^##\s+(.+?)\s*$/.exec(line);
    if (match) {
      current = match[1].toLowerCase();
      blocks.set(current, []);
    } else if (current) {
      blocks.get(current).push(line);
    } else {
      header.push(line);
    }
  }
  const field = key => {
    for (const line of header) {
      const match = new RegExp('^\\s*' + key + ':\\s*(.*)$', 'i').exec(line);
      if (match) return match[1].trim();
    }
    return '';
  };
  const workerLines = (blocks.get('worker lines') || [])
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => line.replace(/^[-*+]\s+/, ''));
  return {
    match: field('match').split(',').map(word => word.trim().toLowerCase()).filter(Boolean),
    tier: field('tier').toLowerCase() || 'strong',
    recheck: field('recheck'),
    workerLines,
  };
}

function cardFilesIn(cardDir) {
  // A lead's own card folder is optional: a folder that is absent simply contributes no cards.
  try { return fs.readdirSync(cardDir).filter(file => file.endsWith('.md')); }
  catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
    throw new Error('Model card folder could not be read at ' + cardDir + ' (' + error.code + ').');
  }
}

/** Every card by name; an earlier folder wins over a later one, so a lead's cards override the shipped ones. */
function loadCards(dirs) {
  const cards = new Map();
  for (const cardDir of dirs) {
    for (const file of cardFilesIn(cardDir)) {
      const name = file.replace(/\.md$/, '');
      if (cards.has(name)) continue;
      const filePath = path.join(cardDir, file);
      cards.set(name, { name, file: filePath, ...parseCard(fs.readFileSync(filePath, 'utf8')) });
    }
  }
  return cards;
}

/** The card whose longest match word appears in the model or runner name. */
function bestCard(cards, needle) {
  let best = null;
  for (const card of cards.values()) {
    for (const word of card.match) {
      if (needle.includes(word) && (!best || word.length > best.length)) best = { card, length: word.length };
    }
  }
  return best ? best.card : null;
}

export function resolveModelCard({ model = '', runner = '', cardDirs, today } = {}) {
  const dirs = Array.isArray(cardDirs) && cardDirs.length ? cardDirs : [SHIPPED_CARDS];
  const cards = loadCards(dirs);
  const card = bestCard(cards, (String(model) + ' ' + String(runner)).toLowerCase()) || cards.get('_unknown');
  if (!card) throw new Error('No model card found in: ' + dirs.join(', ') + '. Expected at least _unknown.md.');
  const date = today || new Date().toISOString().slice(0, 10);
  return { ...card, stale: Boolean(card.recheck && card.recheck < date) };
}

function skillBody(filePath) {
  let text = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  text = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  return text;
}

// Small models lose the thread when flooded: at most this much inlined skill text per packet.
export const SMALL_TIER_SKILL_CHARS = 2400;
export const SMALL_TIER_TOTAL_CHARS = 6000;

const WRITE_BOUNDARIES = {
  'read-only': 'Read-only. Do not create, edit or delete any file. Report findings with file:line.',
  'read-only-web': 'Read-only, plus web research. Do not create, edit or delete any file.',
  'scoped-write': 'Edit only the files this order lists under "Only touch". Everything else is read-only.',
  'verify-tools': 'Run verification tools only. Do not edit product code; evidence files are the only writes.',
};

/** Cut text at a line boundary and say where the rest lives, so a truncated method never ends mid-sentence. */
export function capSkillBody(text, limit, sourcePath = '') {
  const body = String(text || '').trim();
  if (body.length <= limit) return body;
  const head = body.slice(0, limit);
  const lastBreak = head.lastIndexOf('\n');
  const clean = (lastBreak > limit * 0.5 ? head.slice(0, lastBreak) : head).trimEnd();
  const pointer = sourcePath ? ' Full method: ' + sourcePath : '';
  return clean + '\n[Shortened for this model.' + pointer + ']';
}

/** The role header every worker sees first, whatever provider runs it. */
export function specialistHeader(matched) {
  const spec = matched && SPECIALISTS[String(matched.specialist || '').replace(/^bgz-/, '')];
  if (!spec) return '';
  const lines = [
    '## Specialist role',
    'You are the BGZFLOW ' + spec.title + ' specialist (bgz-' + spec.id + ').',
    'Write access: ' + (WRITE_BOUNDARIES[spec.writeAccess] || spec.writeAccess),
    '',
    '## Standing rules',
    ...(['bug-surgeon', 'architect', 'feature-builder'].includes(spec.id) ? [
      '- Delete or simplify first: before adding code, check if dead code, duplicate logic, or an unasked rule can be removed instead.',
      '- Trace first: read the real entry point through its state owner to server/storage at file:line and show the actual lines before a fix.',
      '- God-file & module boundary rule: never grow a source file past 600 lines; keep one job, one front door, and one authoritative writer per DB table/state.',
      '- Judge keep|untangle|replace with a reason. For new features first check existing/OSS ownership, an isolated module and the user goal.',
      '- Compare one real working reference code example side by side with ours at file:line or URL; if none exists, state none found: <where searched>.',
      '- Handback must name the exact folder/file(s) touched with line counts and the real proof command output (never mock-only claims).',
    ] : []),
    ...spec.rules.map(rule => '- ' + rule),
  ];
  const tier = matched.modelTier;
  if (tier && tier.fit === 'below-minimum') lines.push('', 'Model tier warning: ' + tier.advice);
  return lines.join('\n') + '\n';
}

function inlineSkillBodies(list) {
  let out = '';
  let budget = SMALL_TIER_TOTAL_CHARS;
  for (const skill of list) {
    if (budget <= 200) {
      out += '\n## Skill: ' + skill.name + '\nRead on demand: ' + skill.path + '\n';
      continue;
    }
    const body = capSkillBody(skillBody(skill.path), Math.min(SMALL_TIER_SKILL_CHARS, budget), skill.path);
    budget -= body.length;
    out += '\n## Skill: ' + skill.name + '\n' + body + '\n';
  }
  return out;
}

/** Assemble the worker packet: role header, the order, model notes, then lean skills. */
export function renderPacket({ orderText, card, skills = [], specialist = null }) {
  const order = String(orderText || '');
  const workerLines = card && Array.isArray(card.workerLines) ? card.workerLines : [];
  const list = Array.isArray(skills) ? skills : [];
  const header = specialistHeader(specialist);
  if (!workerLines.length && !list.length && !header) return order;
  let out = (header ? header + '\n' : '') + (order.endsWith('\n') ? order : order + '\n');
  if (workerLines.length) {
    out += '\n## Notes for this model\n' + workerLines.map(line => '- ' + line).join('\n') + '\n';
  }
  if (!list.length) return out;
  if (card && card.tier === 'small') return out + inlineSkillBodies(list);
  return out + '\n## Skills to read first\n' + list.map(skill => '- ' + skill.path).join('\n') + '\n';
}

const SAFE_TOKEN = /^[a-z0-9-][a-z0-9 -]*$/;

/** Values a launcher command can use to enforce the real specialist profile and sandbox. */
export function launcherPlaceholders(matched, role = 'build') {
  const id = matched && SPECIALISTS[String(matched.specialist || '').replace(/^bgz-/, '')] ? String(matched.specialist).replace(/^bgz-/, '') : '';
  if (!id) return { specialist: '', sandbox: 'read-only', claude_agent_flag: '' };
  const readOnly = role === 'review' || SPECIALISTS[id].codexSandbox === 'read-only';
  return {
    specialist: 'bgz-' + id,
    sandbox: readOnly ? 'read-only' : 'workspace-write',
    claude_agent_flag: '--agent bgz-' + id,
  };
}

function nextPlaceholder(command, names, from) {
  let at = -1;
  let name = '';
  for (const candidate of names) {
    const found = command.indexOf('{' + candidate + '}', from);
    if (found >= 0 && (at < 0 || found < at)) { at = found; name = candidate; }
  }
  return { at, name };
}

/**
 * Fill {name} placeholders. Path values are quoted unless already inside quotes.
 * Names listed in rawNames are generated tokens (profile, sandbox, flag) and go in unquoted so a flag stays a flag.
 */
export function insertPlaceholders(command, values, rawNames = []) {
  const names = Object.keys(values);
  const raw = new Set(rawNames);
  let out = '';
  let index = 0;
  for (;;) {
    const { at, name } = nextPlaceholder(command, names, index);
    if (at < 0) { out += command.slice(index); break; }
    out += command.slice(index, at);
    const value = String(values[name]);
    const inside = ((command.slice(0, at).match(/"/g) || []).length % 2) === 1;
    if (raw.has(name)) {
      if (value && !SAFE_TOKEN.test(value)) throw new Error('Placeholder {' + name + '} has an unsafe value: ' + value);
      out += value;
    } else {
      out += inside ? value : '"' + value + '"';
    }
    index = at + name.length + 2;
  }
  return out;
}
