import fs from 'node:fs';
import path from 'node:path';

function safeField(field) {
  return String(field || '').replace(/[^A-Za-z0-9_.-]/g, '_');
}

export function baselinePath(field, { baselineDir } = {}) {
  const dir = path.resolve(baselineDir || path.join(process.cwd(), '.bgzflow', 'baselines'));
  return path.join(dir, safeField(field) + '.json');
}

function readBaseline(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeBaseline(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function uniqueSorted(values) {
  return [...new Set(values.filter(v => typeof v === 'string' && v.length > 0))].sort();
}

export function resetBaseline(field, { baselineDir, reason } = {}) {
  const clean = typeof reason === 'string' ? reason.trim() : '';
  if (!clean) throw new Error('baseline reset requires a non-empty reason');
  const file = baselinePath(field, { baselineDir });
  const prev = readBaseline(file) || {};
  const at = new Date().toISOString();
  const resets = Array.isArray(prev.resets) ? prev.resets.slice() : [];
  resets.push({ reason: clean, at });
  writeBaseline(file, {
    field,
    version: 1,
    keys: [],
    createdAt: prev.createdAt || at,
    updatedAt: at,
    resetAt: at,
    resets,
  });
  return { ok: true, field, baselinePath: file, reason: clean, at };
}

export function evaluateBaseline(field, findings, { baselineDir } = {}) {
  const file = baselinePath(field, { baselineDir });
  const prev = readBaseline(file);
  const keys = uniqueSorted(findings.map(f => f && f.key));
  const at = new Date().toISOString();
  const afterReset = Boolean(
    prev
    && Array.isArray(prev.keys)
    && prev.keys.length === 0
    && Array.isArray(prev.resets)
    && prev.resets.length > 0
  );
  if (!prev || afterReset) {
    const resets = prev && Array.isArray(prev.resets) ? prev.resets : [];
    writeBaseline(file, {
      field,
      version: 1,
      keys,
      createdAt: (prev && prev.createdAt) || at,
      updatedAt: at,
      resets,
    });
    return {
      status: 'pass',
      newCount: 0,
      knownCount: keys.length,
      baselineCreated: true,
      keys,
      newKeys: [],
    };
  }
  const known = new Set(Array.isArray(prev.keys) ? prev.keys : []);
  const current = new Set(keys);
  const newKeys = keys.filter(k => !known.has(k));
  const kept = [...known].filter(k => current.has(k)).sort();
  writeBaseline(file, {
    field,
    version: 1,
    keys: kept,
    createdAt: prev.createdAt || at,
    updatedAt: at,
    resets: Array.isArray(prev.resets) ? prev.resets : [],
  });
  return {
    status: newKeys.length > 0 ? 'fail' : 'pass',
    newCount: newKeys.length,
    knownCount: kept.length,
    baselineCreated: false,
    keys: kept,
    newKeys,
  };
}