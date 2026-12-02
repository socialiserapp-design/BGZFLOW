// Swarm batch plan checks for the audit report: waves run one after another, the batches inside one wave
// run in parallel, so two batches in the same wave may never be allowed to touch the same file.

const GLOB_CHARS = /[*?{[]/;
const WAVE_HEADING = /^###\s+Wave\s+(\d+)\b(.*)$/i;
const BATCH_HEADING = /^####\s+(.+?)\s*$/;
const FINAL_HEADING = /^###\s+Final\s+end[- ]to[- ]end\s+verification\b/i;
const ALLOWED_LABEL = /^\s*(?:[-*]\s*)?\**\s*Allowed Files\s*\**\s*:\s*\**\s*(.*)$/i;
const DEPENDS_LINE = /^\s*depends?\s+on\s*:/i;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/;

export function normaliseScope(raw) {
  return String(raw || '').replace(/`/g, '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

function staticPrefix(pattern) {
  const at = pattern.search(GLOB_CHARS);
  return at < 0 ? pattern : pattern.slice(0, at);
}

function globToRegex(pattern) {
  const translate = token => {
    if (token === '**/') return '(?:.*/)?';
    if (token === '**') return '.*';
    if (token === '*') return '[^/]*';
    if (token === '?') return '[^/]';
    return '\\' + token;
  };
  return new RegExp('^' + pattern.replace(/\*\*\/|\*\*|\*|\?|[.+^${}()|[\]\\]/g, translate) + '$');
}

function fixedSuffix(pattern) {
  const tail = pattern.slice(pattern.lastIndexOf('*') + 1);
  return GLOB_CHARS.test(tail) ? '' : tail;
}

function globsOverlap(a, b) {
  const prefixA = staticPrefix(a);
  const prefixB = staticPrefix(b);
  if (!prefixA.startsWith(prefixB) && !prefixB.startsWith(prefixA)) return false;
  const suffixA = fixedSuffix(a);
  const suffixB = fixedSuffix(b);
  const suffixesDisagree = suffixA && suffixB && !suffixA.endsWith(suffixB) && !suffixB.endsWith(suffixA);
  return !suffixesDisagree;
}

function dirOverlaps(dir, other) {
  if (other.startsWith(dir)) return true;
  const scoped = other.endsWith('/') || GLOB_CHARS.test(other);
  if (!scoped) return false;
  const prefix = other.endsWith('/') ? other : staticPrefix(other);
  return prefix.startsWith(dir) || dir.startsWith(prefix);
}

/** True when two Allowed Files entries can name the same file. Conservative for glob-against-glob. */
export function scopesOverlap(rawA, rawB) {
  const a = normaliseScope(rawA);
  const b = normaliseScope(rawB);
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.endsWith('/')) return dirOverlaps(a, b);
  if (b.endsWith('/')) return dirOverlaps(b, a);
  const globA = GLOB_CHARS.test(a);
  const globB = GLOB_CHARS.test(b);
  if (globA && globB) return globsOverlap(a, b);
  if (globA) return globToRegex(a).test(b);
  return globB ? globToRegex(b).test(a) : false;
}

/** Entries after an "Allowed Files:" label: anything written on the label line, then the list beneath it. */
function readAllowedBlock(lines, start, inline) {
  const allowed = inline.split(',').map(normaliseScope).filter(Boolean).map(pattern => ({ pattern, at: start }));
  let index = start + 1;
  while (!allowed.length && index < lines.length && lines[index].trim() === '') index += 1;
  for (; index < lines.length; index += 1) {
    const item = LIST_ITEM.exec(lines[index]);
    if (!item) break;
    const pattern = normaliseScope(item[1]);
    if (pattern) allowed.push({ pattern, at: index });
  }
  return { allowed, next: index };
}

function parseDependsOn(text) {
  const match = /depends?\s+on\s*:?\s*([^)\n]*)/i.exec(text);
  return match ? [...match[1].matchAll(/\d+/g)].map(found => Number(found[0])) : [];
}

function parseWaveLine(state, lines, index, offset) {
  const line = lines[index];
  const lineNumber = offset + index + 1;
  const batchMatch = BATCH_HEADING.exec(line);
  if (batchMatch) {
    state.batch = { id: batchMatch[1], line: lineNumber, allowed: [] };
    state.wave.batches.push(state.batch);
    return index + 1;
  }
  if (DEPENDS_LINE.test(line)) { state.wave.dependsOn.push(...parseDependsOn(line)); return index + 1; }
  const allowedMatch = ALLOWED_LABEL.exec(line);
  if (!allowedMatch) return index + 1;
  const block = readAllowedBlock(lines, index, allowedMatch[1]);
  for (let at = index; at < block.next; at += 1) state.allowedLines.add(offset + at + 1);
  if (!state.batch) {
    state.batch = { id: 'whole wave', line: lineNumber, allowed: [] };
    state.wave.batches.push(state.batch);
  }
  state.batch.allowed.push(...block.allowed.map(item => ({ pattern: item.pattern, line: offset + item.at + 1 })));
  return block.next;
}

function parseLine(state, lines, index, offset) {
  const line = lines[index];
  if (FINAL_HEADING.test(line)) {
    state.finalVerification += 1;
    state.wave = null;
    state.batch = null;
    return index + 1;
  }
  const waveMatch = WAVE_HEADING.exec(line);
  if (waveMatch) {
    state.wave = { number: Number(waveMatch[1]), line: offset + index + 1, dependsOn: parseDependsOn(waveMatch[2]), batches: [] };
    state.waves.push(state.wave);
    state.batch = null;
    return index + 1;
  }
  return state.wave ? parseWaveLine(state, lines, index, offset) : index + 1;
}

/**
 * Parse the swarm section. `lines` are the section's lines and `offset` the number of report lines before it,
 * so every problem can point at the real report line.
 */
export function parseSwarm(lines, offset = 0) {
  const state = { waves: [], allowedLines: new Set(), finalVerification: 0, wave: null, batch: null };
  let index = 0;
  while (index < lines.length) index = parseLine(state, lines, index, offset);
  return { waves: state.waves, finalVerification: state.finalVerification, allowedLines: state.allowedLines };
}

function batchPairOverlaps(wave, first, second) {
  const out = [];
  for (const left of first.allowed) {
    for (const right of second.allowed) {
      if (scopesOverlap(left.pattern, right.pattern)) {
        out.push({ wave: wave.number, batchA: first.id, batchB: second.id, pathA: left.pattern, pathB: right.pattern, line: right.line });
      }
    }
  }
  return out;
}

/** Every pair of entries, in different batches of the same wave, that can touch the same file. */
export function findOverlaps(wave) {
  const overlaps = [];
  wave.batches.forEach((first, a) => {
    for (const second of wave.batches.slice(a + 1)) overlaps.push(...batchPairOverlaps(wave, first, second));
  });
  return overlaps;
}

function checkWave(wave, previous, add) {
  if (wave.number <= previous) add('swarm-wave-order', 'Wave ' + wave.number + ' is not numbered after wave ' + previous + '; waves must be listed in dependency order.', wave.line);
  for (const dep of wave.dependsOn.filter(number => number >= wave.number)) {
    add('swarm-wave-order', 'Wave ' + wave.number + ' depends on wave ' + dep + ', which does not come before it.', wave.line);
  }
  if (!wave.batches.length) add('swarm-batch-without-scope', 'Wave ' + wave.number + ' has no batch with an "Allowed Files:" list.', wave.line);
  for (const batch of wave.batches.filter(item => !item.allowed.length)) {
    add('swarm-batch-without-scope', 'Wave ' + wave.number + ' batch "' + batch.id + '" has no "Allowed Files:" entries.', batch.line);
  }
  for (const overlap of findOverlaps(wave)) {
    const both = overlap.pathA === overlap.pathB ? overlap.pathA : overlap.pathA + ' / ' + overlap.pathB;
    add('swarm-overlap', 'Wave ' + overlap.wave + ': batches "' + overlap.batchA + '" and "' + overlap.batchB + '" both allow ' + both + '. Parallel batches need non-overlapping files.', overlap.line);
  }
}

/** Mechanical checks on the whole plan. Returns problems as { code, message, line }. */
export function checkSwarm(parsed) {
  const problems = [];
  const add = (code, message, line) => problems.push({ code, message, line });
  if (!parsed.waves.length) add('swarm-no-waves', 'The swarm section has no "### Wave N" heading.', 0);
  if (parsed.finalVerification !== 1) add('swarm-final-verification', 'Expected exactly one "### Final end-to-end verification" pass, found ' + parsed.finalVerification + '.', 0);
  let previous = 0;
  for (const wave of parsed.waves) {
    checkWave(wave, previous, add);
    previous = wave.number;
  }
  return problems;
}
