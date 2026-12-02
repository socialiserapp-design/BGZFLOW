import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { runProcess } from './toolchain.mjs';

// Shared storage for the full-audit engine: where an audit keeps its records, how large output is
// spilled to disk, and how a worker pages a slice back instead of loading the whole file.

export const ENGINE_VERSION = 2;
export const GIT_TIMEOUT_MS = 120000;
const PAGE_LINE_CHARS = 400;
const PAGE_DEFAULT_MAX = 80;

export function auditPaths(auditDir) {
  const root = path.resolve(String(auditDir || ''));
  return {
    root,
    manifest: path.join(root, 'audit.json'),
    ledger: path.join(root, 'ledger.json'),
    chunks: path.join(root, 'chunks.json'),
    slices: path.join(root, 'slices.json'),
    capabilities: path.join(root, 'capabilities.json'),
    prompt: path.join(root, 'startup-prompt.md'),
    logs: path.join(root, 'logs'),
    artifacts: path.join(root, 'artifacts'),
  };
}

export const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');

/** Stable JSON: same content gives the same text whatever the key order. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  }
  return JSON.stringify(value === undefined ? null : value);
}

export function countLines(text) {
  if (!text) return 0;
  let count = 0;
  for (let index = 0; index < text.length; index += 1) if (text.charCodeAt(index) === 10) count += 1;
  return text.charCodeAt(text.length - 1) === 10 ? count : count + 1;
}

/** Keep evidence readable without ever carrying a long token or key into a record. */
export function redact(text, limit = 220) {
  return String(text || '')
    .replace(/[A-Za-z0-9_+=/-]{32,}/g, '[redacted]')
    .replace(/((?:key|secret|token|password)\w*\s*[:=]\s*['"`])[^'"`]{6,}(['"`])/gi, '$1[redacted]$2')
    .trim()
    .slice(0, limit);
}

export function readJsonFile(file, label) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); }
  catch (error) { throw new Error(label + ' is missing or unreadable at ' + file + ' (' + error.code + '). Run the earlier audit step first.'); }
  try { return JSON.parse(text); }
  catch (error) { throw new Error(label + ' at ' + file + ' is not valid JSON: ' + error.message); }
}

export function writeJsonFile(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

/** Resolve a name inside the audit folder and refuse anything that escapes it. */
export function resolveInside(auditDir, name) {
  const root = path.resolve(auditDir);
  const candidates = [path.resolve(root, name), path.resolve(root, 'artifacts', name)];
  for (const candidate of candidates) {
    const rel = path.relative(root, candidate);
    if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  throw new Error('No file named "' + name + '" inside the audit folder ' + root + '. Run bgz audit page --list to see what exists.');
}

/** Write a large result to <audit-dir>/artifacts and return only its address and size. */
export function spillArtifact(auditDir, name, content) {
  const file = path.join(auditPaths(auditDir).artifacts, name);
  const text = typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
  return { name: 'artifacts/' + name.replace(/\\/g, '/'), bytes: Buffer.byteLength(text), lines: countLines(text) };
}

/**
 * Write one JSON value per line, a batch at a time. A very large result is never joined into one string,
 * so a scan with hundreds of thousands of rows cannot exceed the engine's string size limit.
 */
export function spillLines(auditDir, name, rows) {
  const file = path.join(auditPaths(auditDir).artifacts, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const handle = fs.openSync(file, 'w');
  let bytes = 0;
  let lines = 0;
  try {
    for (let start = 0; start < rows.length; start += 2000) {
      const batch = rows.slice(start, start + 2000).map(row => JSON.stringify(row)).join('\n') + '\n';
      bytes += fs.writeSync(handle, batch, null, 'utf8');
      lines += Math.min(2000, rows.length - start);
    }
  } finally { fs.closeSync(handle); }
  return { name: 'artifacts/' + name, bytes, lines };
}

/** Read a one-JSON-per-line artifact back. Meant for tools and tests; a model should page it instead. */
export function readLines(auditDir, name) {
  const file = path.join(auditPaths(auditDir).artifacts, name);
  let text;
  try { text = fs.readFileSync(file, 'utf8'); }
  catch (error) { throw new Error('Artifact ' + name + ' is missing or unreadable at ' + file + ' (' + error.code + ').'); }
  return text.split('\n').filter(Boolean).map(line => JSON.parse(line));
}

export function listArtifacts(auditDir) {
  const { root } = auditPaths(auditDir);
  const out = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push({ name: path.relative(root, full).replace(/\\/g, '/'), bytes: fs.statSync(full).size });
    }
  };
  if (fs.existsSync(root)) walk(root);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function parseRange(spec, total) {
  const match = /^(\d+)(?:-(\d+))?$/.exec(String(spec));
  if (!match) throw new Error('--lines expects START-END (for example 120-180), got "' + spec + '".');
  const start = Math.max(1, Number(match[1]));
  const end = Math.min(total, match[2] ? Number(match[2]) : start);
  return { start, end };
}

function grepLines(lines, pattern, context) {
  let regex;
  try { regex = new RegExp(pattern, 'i'); }
  catch (error) { throw new Error('--grep pattern is not a valid regular expression: ' + error.message); }
  const keep = new Set();
  lines.forEach((line, index) => {
    if (!regex.test(line)) return;
    for (let at = Math.max(0, index - context); at <= Math.min(lines.length - 1, index + context); at += 1) keep.add(at);
  });
  return [...keep].sort((a, b) => a - b);
}

function selectIndexes(lines, { head, tail, range, grep, context = 0 }) {
  if (grep) return grepLines(lines, grep, Number(context) || 0);
  const all = lines.map((_, index) => index);
  if (range) {
    const { start, end } = parseRange(range, lines.length);
    return all.slice(start - 1, end);
  }
  if (tail) return all.slice(-Number(tail));
  return all.slice(0, Number(head) || PAGE_DEFAULT_MAX);
}

/**
 * Page a slice of one audit file: head, tail, a line range or a grep.
 * Output is capped so a careless request cannot flood the reader's context.
 */
export function pageArtifact(auditDir, name, options = {}) {
  const file = resolveInside(auditDir, name);
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  const max = Math.max(1, Number(options.max) || PAGE_DEFAULT_MAX);
  const indexes = selectIndexes(lines, options);
  const shown = indexes.slice(0, max).map(index => ({
    n: index + 1,
    text: lines[index].length > PAGE_LINE_CHARS ? lines[index].slice(0, PAGE_LINE_CHARS) + ' …[+' + (lines[index].length - PAGE_LINE_CHARS) + ' chars]' : lines[index],
  }));
  return {
    file: path.relative(path.resolve(auditDir), file).replace(/\\/g, '/'),
    totalLines: lines.length,
    matched: indexes.length,
    shown,
    truncated: indexes.length > shown.length,
  };
}

export function renderPage(page) {
  const body = page.shown.map(line => String(line.n).padStart(6) + '  ' + line.text);
  const note = page.truncated
    ? '[showing ' + page.shown.length + ' of ' + page.matched + ' matching lines; narrow the request or raise --max]'
    : '[' + page.shown.length + ' line(s) of ' + page.totalLines + ' in ' + page.file + ']';
  return [...body, note].join('\n');
}

/** Run git with a timeout and return a reason instead of throwing, so callers can fail open with a diagnostic. */
export function runGit(cwd, args, { timeoutMs = GIT_TIMEOUT_MS } = {}) {
  // --no-optional-locks: an audit never refreshes or locks the target's git index.
  const res = runProcess('git', ['--no-optional-locks', '-c', 'core.quotepath=false', ...args], { cwd, timeoutMs });
  if (res.ok) return { ok: true, stdout: res.stdout, reason: '' };
  let reason = 'git ' + args[0] + ' exited with code ' + res.code;
  if (res.timedOut) reason = 'git ' + args[0] + ' timed out after ' + timeoutMs + 'ms';
  else if (res.error) reason = 'git ' + args[0] + ' could not start: ' + res.error.message;
  else if (res.stderr.trim()) reason = 'git ' + args[0] + ': ' + res.stderr.trim().split(/\r?\n/)[0].slice(0, 200);
  return { ok: false, stdout: '', reason };
}
