import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

// Live TypeSafe System One pricing (verified Nov/Dec 2026):
// $0.042 per 1M input tokens; output tokens are free.
export const DEFAULT_INPUT_USD_PER_MILLION = 0.042;
export const DEFAULT_DAILY_CAP_USD = 5;
export const DEFAULT_DAILY_MAX_CALLS = 600;
export const DEFAULT_DEDUPE_TTL_MS = 300_000; // 5 minutes
const MAX_CACHE_ENTRIES = 256;

const bgzRoot = (home) => path.join(home || os.homedir(), '.bgzflow');
const utcDay = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

export function estimateTokens(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  return Math.max(0, Math.ceil(Buffer.byteLength(text, 'utf8') / 4));
}

export function loadSpendPolicy({ home } = {}) {
  const file = path.join(bgzRoot(home), 'decision-model.json');
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8')) || {};
  } catch {
    raw = {};
  }
  const dailyCapUsd = typeof raw.dailyCapUsd === 'number' && Number.isFinite(raw.dailyCapUsd) && raw.dailyCapUsd >= 0
    ? raw.dailyCapUsd
    : DEFAULT_DAILY_CAP_USD;
  const dailyMaxCalls = Number.isInteger(raw.dailyMaxCalls) && raw.dailyMaxCalls >= 0
    ? raw.dailyMaxCalls
    : DEFAULT_DAILY_MAX_CALLS;
  const dedupeTtlMs = Number.isInteger(raw.dedupeTtlMs) && raw.dedupeTtlMs >= 0
    ? raw.dedupeTtlMs
    : DEFAULT_DEDUPE_TTL_MS;
  const inputUsdPerMillion = typeof raw.inputUsdPerMillion === 'number' && Number.isFinite(raw.inputUsdPerMillion) && raw.inputUsdPerMillion > 0
    ? raw.inputUsdPerMillion
    : DEFAULT_INPUT_USD_PER_MILLION;
  return { dailyCapUsd, dailyMaxCalls, dedupeTtlMs, inputUsdPerMillion };
}

export function ledgerPath({ home } = {}) {
  return path.join(bgzRoot(home), 'jev-routing-ledger.jsonl');
}

export function routeCachePath({ home } = {}) {
  return path.join(bgzRoot(home), 'cache', 'jev-route-cache.json');
}

export function readDailyRoutingUsage({ home, now = Date.now() } = {}) {
  const day = utcDay(now);
  const file = ledgerPath({ home });
  let calls = 0;
  let cachedCalls = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let costUsd = 0;
  try {
    const stat = fs.statSync(file);
    const maxTail = 2 * 1024 * 1024;
    let text;
    if (stat.size <= maxTail) {
      text = fs.readFileSync(file, 'utf8');
    } else {
      const fd = fs.openSync(file, 'r');
      try {
        const buf = Buffer.alloc(maxTail);
        fs.readSync(fd, buf, 0, maxTail, stat.size - maxTail);
        text = buf.toString('utf8');
      } finally {
        fs.closeSync(fd);
      }
    }
    for (const line of text.split('\n')) {
      if (!line || !line.includes(day)) continue;
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      if (row?.day !== day) continue;
      if (row.cached) {
        cachedCalls++;
        continue;
      }
      calls++;
      inputTokens += Number.isFinite(row.inputTokens) ? row.inputTokens : 0;
      outputTokens += Number.isFinite(row.outputTokens) ? row.outputTokens : 0;
      costUsd += Number.isFinite(row.costUsd) ? row.costUsd : 0;
    }
  } catch {
    /* Absent or unreadable ledger starts at zero usage. */
  }
  return {
    day,
    calls,
    cachedCalls,
    inputTokens,
    outputTokens,
    costUsd: Math.round(costUsd * 1e9) / 1e9,
  };
}

export function checkRoutingSpendCap({ home, estimatedInputTokens = 0, now = Date.now() } = {}) {
  const policy = loadSpendPolicy({ home });
  const usage = readDailyRoutingUsage({ home, now });
  const projectedUsd = usage.costUsd + (Math.max(0, estimatedInputTokens) / 1_000_000) * policy.inputUsdPerMillion;
  if (policy.dailyCapUsd === 0 || usage.costUsd >= policy.dailyCapUsd || projectedUsd > policy.dailyCapUsd) {
    return {
      allowed: false,
      reason: 'daily-spend-cap-reached',
      spentUsd: usage.costUsd,
      capUsd: policy.dailyCapUsd,
      callsToday: usage.calls,
      maxCallsToday: policy.dailyMaxCalls,
    };
  }
  if (policy.dailyMaxCalls === 0 || usage.calls >= policy.dailyMaxCalls) {
    return {
      allowed: false,
      reason: 'daily-call-cap-reached',
      spentUsd: usage.costUsd,
      capUsd: policy.dailyCapUsd,
      callsToday: usage.calls,
      maxCallsToday: policy.dailyMaxCalls,
    };
  }
  return {
    allowed: true,
    spentUsd: usage.costUsd,
    capUsd: policy.dailyCapUsd,
    callsToday: usage.calls,
    maxCallsToday: policy.dailyMaxCalls,
  };
}

export function recordRoutingUsage({
  home,
  phase = 'rank',
  inputTokens,
  outputTokens = 0,
  estimatedInputTokens = 0,
  cached = false,
  now = Date.now(),
} = {}) {
  const policy = loadSpendPolicy({ home });
  const resolvedInput = Number.isFinite(inputTokens) && inputTokens >= 0
    ? Math.trunc(inputTokens)
    : Math.max(0, Math.trunc(estimatedInputTokens || 0));
  const resolvedOutput = Number.isFinite(outputTokens) && outputTokens >= 0 ? Math.trunc(outputTokens) : 0;
  const costUsd = cached ? 0 : Math.round(((resolvedInput / 1_000_000) * policy.inputUsdPerMillion) * 1e9) / 1e9;
  const record = {
    at: new Date(now).toISOString(),
    day: utcDay(now),
    phase,
    inputTokens: resolvedInput,
    outputTokens: resolvedOutput,
    costUsd,
    cached: Boolean(cached),
  };
  try {
    const file = ledgerPath({ home });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(record) + '\n', 'utf8');
  } catch {
    /* Ledger write failure must never block routing. */
  }
  return record;
}

export function routeCacheKey({ phase, request, candidateIds = [] }) {
  return createHash('sha256')
    .update(JSON.stringify({ phase, request, candidateIds }))
    .digest('hex');
}

export function readRouteCache({ home, key, now = Date.now() } = {}) {
  if (!key) return null;
  const file = routeCachePath({ home });
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data?.schema !== 1 || !data.entries || typeof data.entries !== 'object') return null;
    const hit = data.entries[key];
    if (!hit || typeof hit.expiresAt !== 'number' || hit.expiresAt <= now) return null;
    return hit.value ?? null;
  } catch {
    return null;
  }
}

export function writeRouteCache({ home, key, value, ttlMs, now = Date.now() } = {}) {
  const effectiveTtl = Number.isInteger(ttlMs) ? ttlMs : loadSpendPolicy({ home }).dedupeTtlMs;
  if (!key || effectiveTtl <= 0) return;
  const file = routeCachePath({ home });
  let entries = {};
  try {
    const existing = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (existing?.schema === 1 && existing.entries && typeof existing.entries === 'object') {
      for (const [k, v] of Object.entries(existing.entries)) {
        if (v && typeof v.expiresAt === 'number' && v.expiresAt > now) entries[k] = v;
      }
    }
  } catch {
    entries = {};
  }
  entries[key] = { expiresAt: now + effectiveTtl, value };
  const keys = Object.keys(entries);
  if (keys.length > MAX_CACHE_ENTRIES) {
    keys
      .sort((a, b) => (entries[a].expiresAt || 0) - (entries[b].expiresAt || 0))
      .slice(0, keys.length - MAX_CACHE_ENTRIES)
      .forEach((oldKey) => { delete entries[oldKey]; });
  }
  const tmp = `${file}.${process.pid}.${now}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({ schema: 1, entries }), 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    try { fs.unlinkSync(tmp); } catch { /* Cache failure never blocks routing. */ }
  }
}
