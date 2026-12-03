import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Deterministic per-session Read-Before-Edit ledger.
// Records exact canonical file paths, SHA-256 content digests, line ranges, and
// code-graph symbol queries observed via PostToolUse so PreToolUse can mechanically
// enforce "read actual code before editing" while the founder speaks plain English.
// All I/O fails open so storage issues can never lock out a live chat.

const MAX_ENTRIES_PER_SESSION = 512;

export function readLedgerRoot(env = process.env) {
  if (env.BGZFLOW_READ_LEDGER_DIR) return path.resolve(env.BGZFLOW_READ_LEDGER_DIR);
  return path.join(os.homedir(), '.bgzflow', 'read-ledger');
}

export function readLedgerSessionKey(input = {}) {
  const session = input.session_id ?? input.sessionId ?? input.conversationId ?? '';
  const agent = input.agent_id ?? input.agentId ?? '';
  if (!session) return null;
  const raw = agent ? `${session}::${agent}` : String(session);
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 24);
}

export function readLedgerPath(sessionKey, env = process.env) {
  return path.join(readLedgerRoot(env), `${sessionKey}.json`);
}

export function canonicalizeFilePath(filePath, cwd = process.cwd()) {
  const resolved = path.resolve(cwd || process.cwd(), String(filePath || ''));
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

export function computeFileSha256(absPath) {
  try {
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) return null;
    const buf = fs.readFileSync(absPath);
    return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 24);
  } catch {
    return null;
  }
}

export function loadReadLedger(sessionKey, env = process.env) {
  if (!sessionKey) return { schema: 1, files: {}, symbols: [], commands: [] };
  const file = readLedgerPath(sessionKey, env);
  try {
    if (!fs.existsSync(file)) return { schema: 1, files: {}, symbols: [], commands: [] };
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return { schema: 1, files: {}, symbols: [], commands: [] };
    return {
      schema: 1,
      files: parsed.files && typeof parsed.files === 'object' ? parsed.files : {},
      symbols: Array.isArray(parsed.symbols) ? parsed.symbols : [],
      commands: Array.isArray(parsed.commands) ? parsed.commands : [],
    };
  } catch {
    return { schema: 1, files: {}, symbols: [], commands: [] };
  }
}

export function saveReadLedger(sessionKey, ledger, env = process.env) {
  if (!sessionKey) return false;
  try {
    const file = readLedgerPath(sessionKey, env);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Cap file entries to prevent unbounded growth in marathon sessions
    const entries = Object.entries(ledger.files || {});
    if (entries.length > MAX_ENTRIES_PER_SESSION) {
      entries.sort((a, b) => String(b[1]?.readAt || '').localeCompare(String(a[1]?.readAt || '')));
      ledger.files = Object.fromEntries(entries.slice(0, MAX_ENTRIES_PER_SESSION));
    }
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(ledger, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

function mergeRanges(existing = [], start = 1, end = null) {
  const s = Number.isInteger(start) && start > 0 ? start : 1;
  const e = Number.isInteger(end) && end >= s ? end : Number.MAX_SAFE_INTEGER;
  const next = [...existing, [s, e]].sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [lo, hi] of next) {
    if (!merged.length || lo > merged[merged.length - 1][1] + 1) merged.push([lo, hi]);
    else merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], hi);
  }
  return merged.slice(0, 64);
}

/**
 * Record an observed file read or code-graph/symbol lookup into the session ledger.
 */
export function recordObservedRead(sessionKey, {
  filePath = '',
  cwd = process.cwd(),
  startLine = 1,
  endLine = null,
  symbol = '',
  toolName = 'read_file',
  env = process.env,
} = {}) {
  if (!sessionKey) return null;
  const ledger = loadReadLedger(sessionKey, env);
  const now = new Date().toISOString();

  if (filePath) {
    const canon = canonicalizeFilePath(filePath, cwd);
    const key = canon.toLowerCase();
    const sha256 = computeFileSha256(canon);
    const prev = ledger.files[key] || { path: canon, ranges: [], tools: [] };
    ledger.files[key] = {
      path: canon,
      sha256,
      ranges: mergeRanges(prev.ranges, startLine, endLine),
      tools: [...new Set([...(prev.tools || []), String(toolName)])].slice(-8),
      readAt: now,
    };
  }
  if (symbol) {
    ledger.symbols = [...ledger.symbols.slice(-127), { symbol: String(symbol), filePath: filePath || null, toolName, readAt: now }];
  }
  saveReadLedger(sessionKey, ledger, env);
  return ledger;
}

/**
 * Record an observed command execution result (used by FaithDetector Stop verification).
 */
export function recordObservedExecution(sessionKey, {
  command = '',
  exitCode = null,
  toolName = 'Bash',
  isEdit = false,
  filePath = '',
  env = process.env,
} = {}) {
  if (!sessionKey) return null;
  const ledger = loadReadLedger(sessionKey, env);
  ledger.commands = [
    ...(ledger.commands || []).slice(-127),
    {
      at: new Date().toISOString(),
      toolName: String(toolName),
      isEdit: Boolean(isEdit),
      filePath: filePath ? String(filePath) : null,
      command: String(command || '').slice(0, 240),
      exitCode: typeof exitCode === 'number' ? exitCode : null,
    },
  ];
  saveReadLedger(sessionKey, ledger, env);
  return ledger;
}

/**
 * Check whether an existing file was actually read in this session and has not drifted
 * on disk since the last read. New files that do not exist yet are always allowed.
 */
export function verifyReadBeforeEdit(sessionKey, filePath, { cwd = process.cwd(), env = process.env } = {}) {
  if (!filePath) return { ok: true, reason: 'no-file-target' };
  const canon = canonicalizeFilePath(filePath, cwd);
  if (!fs.existsSync(canon) || !fs.statSync(canon).isFile()) {
    return { ok: true, reason: 'new-file-allowed', canonicalPath: canon };
  }
  const ledger = loadReadLedger(sessionKey, env);
  const entry = ledger.files[canon.toLowerCase()];
  if (!entry) {
    return {
      ok: false,
      reason: 'file-not-read-in-session',
      canonicalPath: canon,
      message: `Read-Before-Edit gate blocked editing "${path.relative(cwd || process.cwd(), canon) || path.basename(canon)}" because it has not been read in this session. Read the real file (or inspect its AST/code-graph symbols) first before modifying it.`,
    };
  }
  const currentSha = computeFileSha256(canon);
  if (entry.sha256 && currentSha && entry.sha256 !== currentSha) {
    return {
      ok: false,
      reason: 'file-drifted-since-read',
      canonicalPath: canon,
      message: `Read-Before-Edit gate blocked editing "${path.relative(cwd || process.cwd(), canon) || path.basename(canon)}" because its contents changed on disk since your last read. Re-read the current file before applying edits.`,
    };
  }
  return { ok: true, reason: 'verified-read-fresh', canonicalPath: canon, entry };
}

/**
 * Extract read-tool targets across Claude Code, Codex, Antigravity, and MCP code-graph tools.
 */
export function extractReadTargets(toolName = '', args = {}) {
  const tool = String(toolName || '');
  const isFileRead = /(?:^|[.:]|__)(?:Read|read_file|view_file|view_file_outline|view_code_item|get_code_snippet|read_text_file|read_multiple_files)$/i.test(tool);
  const isCodeGraph = /(?:codebase[_-]?memory|ast[_-]?grep|graphicle|serena|solidlsp|trail[_-]?code|octocode)/i.test(tool);
  if (!isFileRead && !isCodeGraph) return null;
  if (!args || typeof args !== 'object') return [];

  const targets = [];
  const single = args.file_path ?? args.filePath ?? args.path ?? args.Path ?? args.AbsolutePath ?? args.target_file;
  const startLine = Number(args.StartLine ?? args.start_line ?? args.offset ?? 1) || 1;
  const endLine = Number(args.EndLine ?? args.end_line ?? (args.limit ? startLine + Number(args.limit) : 0)) || null;
  const symbol = args.symbol ?? args.symbol_name ?? args.NodePaths?.[0] ?? args.query ?? '';

  if (typeof single === 'string' && single.trim()) {
    targets.push({ filePath: single.trim(), startLine, endLine, symbol: String(symbol || '') });
  }
  if (Array.isArray(args.paths)) {
    for (const p of args.paths) {
      if (typeof p === 'string' && p.trim()) targets.push({ filePath: p.trim(), startLine: 1, endLine: null, symbol: '' });
    }
  }
  if (!targets.length && symbol) {
    targets.push({ filePath: '', startLine: 1, endLine: null, symbol: String(symbol) });
  }
  return targets;
}

/**
 * Self-check the plugin's own hooks manifest (Antigravity root hooks.json or
 * Claude/Codex hooks/hooks.json) to prove PostToolUse actually invokes hooks
 * on Read / read_file. Returns true if no manifest is present (unit-test checkout)
 * or if at least one PostToolUse matcher matches Read/read_file; returns false if
 * a manifest explicitly narrows PostToolUse and omits read tools (preventing the
 * "door lock without an ink pad" lockout).
 */
export function postToolUseCapturesReads(pluginRoot) {
  if (!pluginRoot) return true;
  const candidates = [
    path.join(pluginRoot, 'hooks.json'),
    path.join(pluginRoot, 'hooks', 'hooks.json'),
  ];
  const manifestPath = candidates.find(f => fs.existsSync(f));
  if (!manifestPath) return true;
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const buckets = [];
    if (parsed?.hooks?.PostToolUse) buckets.push(...parsed.hooks.PostToolUse);
    if (parsed?.['bgzflow-foundation']?.PostToolUse) buckets.push(...parsed['bgzflow-foundation'].PostToolUse);
    if (!buckets.length) return false;
    const probeTools = manifestPath.endsWith(path.join('hooks', 'hooks.json'))
      ? ['Read', 'read_file']
      : ['read_file', 'view_file'];
    return buckets.some(entry => {
      const m = entry?.matcher;
      if (!m || m === '.*' || m === '*') return true;
      try {
        const re = new RegExp(m);
        return probeTools.some(t => re.test(t));
      } catch {
        return false;
      }
    });
  } catch {
    return true;
  }
}

const SHELL_READ_CMD_RE = /(?:^|[;&|]\s*)(?:cat|head|tail|sed|nl|type|more|less|Get-Content|gc)\s+/i;

/**
 * Extract existing workspace file paths referenced by a read-style shell command
 * (e.g. 'cat src/app.mjs', 'Get-Content ./config.ts', 'sed -n 1,50p foo.js').
 */
export function extractShellReadFiles(command = '', cwd = process.cwd()) {
  const cmd = String(command || '');
  if (!cmd || !SHELL_READ_CMD_RE.test(cmd)) return [];
  const tokens = cmd.match(/"[^"]+"|'[^']+'|\S+/g) || [];
  const found = [];
  for (const rawTok of tokens) {
    const tok = rawTok.replace(/^["']|["']$/g, '').replace(/[;)|&]+$/, '');
    if (!tok || tok.startsWith('-') || tok.length > 260) continue;
    if (!/\.[A-Za-z0-9]{1,8}$/.test(tok)) continue;
    try {
      const abs = path.resolve(cwd || process.cwd(), tok);
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) found.push(abs);
    } catch { /* ignore invalid paths */ }
  }
  return [...new Set(found)];
}
