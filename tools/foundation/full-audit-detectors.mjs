import path from 'node:path';
import { redact } from './full-audit-store.mjs';

// Per-file deterministic detectors for the full audit. Each one finds a candidate with file:line evidence;
// none of them decides whether it is a defect. That judgment belongs to the reader who traces it.

export const TEST_FILE_RE = /(?:^|\/)(?:__tests__|tests?|__mocks__|fixtures|mocks|e2e)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const JS_LIKE = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.vue', '.svelte']);
const MAX_LINE_CHARS = 2000;
const MAX_BLOCK_CHARS = 20000;

export const isJsLike = rel => JS_LIKE.has(path.extname(rel).toLowerCase());

/** Index of the brace closing the one at openIndex, skipping strings and comments. -1 when unbalanced or too far. */
export function matchBrace(text, openIndex, limit = MAX_BLOCK_CHARS) {
  const end = Math.min(text.length, openIndex + limit);
  let depth = 0;
  for (let index = openIndex; index < end; index += 1) {
    const skipped = skipNonCode(text, index, end);
    if (skipped >= 0) { index = skipped; continue; }
    if (text[index] === '{') depth += 1;
    else if (text[index] === '}') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/** End index of the string or comment starting at index, or -1 when index is ordinary code. */
function skipNonCode(text, index, end) {
  const char = text[index];
  if (char === '"' || char === "'" || char === '`') return skipString(text, index, end);
  if (char !== '/') return -1;
  if (text[index + 1] === '/') return skipTo(text, '\n', index, end);
  if (text[index + 1] === '*') return skipTo(text, '*/', index, end) + 1;
  return -1;
}

function skipString(text, start, end) {
  const quote = text[start];
  let index = start + 1;
  while (index < end && text[index] !== quote) {
    if (text[index] === '\\') index += 1;
    else if (quote !== '`' && text[index] === '\n') return index;
    index += 1;
  }
  return index;
}

function skipTo(text, marker, start, end) {
  const at = text.indexOf(marker, start + 1);
  return at < 0 || at > end ? end : at;
}

function lineStartsOf(text) {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) if (text.charCodeAt(index) === 10) starts.push(index + 1);
  return starts;
}

function lineAt(starts, offset) {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (starts[mid] <= offset) low = mid; else high = mid - 1;
  }
  return low + 1;
}

const isCommentLine = line => /^\s*(\/\/|\*|\/\*|#)/.test(line);

// --- line detectors -------------------------------------------------------------------------

const FLAG_NAME = /(enabl|authoring|feature|flag|allow|support|active|beta|experimental|rollout|launch)/i;
const FLAG_NEGATIVE = /^(disable|isdisabled|no[A-Z_]|skip|hide)/i;
const PROP_FALSE = /(?:^|[\s,{(])([A-Za-z_$][\w$]*)\s*:\s*false\b(?!\s*[|&?])/g;
const CONST_FALSE = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::\s*boolean\s*)?=\s*false\b/g;

function detectDisabledFlags(line, add, out) {
  for (const regex of [PROP_FALSE, CONST_FALSE]) {
    for (const match of line.matchAll(regex)) {
      const name = match[1];
      if (!FLAG_NAME.test(name) || FLAG_NEGATIVE.test(name)) continue;
      out.flagDefs.push({ name, line: add.line });
      add('hardcoded-disabled-flag', 'literal-false', 'Flag "' + name + '" is hardcoded to false here; check whether any caller can turn it on.', { name });
    }
  }
}

const GATE = /\bif\s*\(\s*([\w$.?]+)\s*(!==?)\s*(['"])([\w-]{1,24})\3\s*\)\s*(.*)$/;
const GATE_NAME = /(lane|mode|tier|plan|provider|platform|stage|variant|kind|channel|engine|role|region|flag|env)$/i;
const EARLY_EXIT = /\b(return|continue|break|throw)\b|\bskip/i;

function detectBranchGate(line, add, lines, index) {
  const match = GATE.exec(line);
  if (!match || !GATE_NAME.test(match[1])) return;
  const after = [match[5], lines[index + 1] || '', lines[index + 2] || ''].join(' ');
  if (!EARLY_EXIT.test(after)) return;
  add('hardcoded-branch-gate', 'skip-unless-literal', 'Everything after this line is skipped unless ' + match[1] + " is '" + match[4] + "'; confirm every entry point can supply that value.", { subject: match[1], literal: match[4] });
}

const ENV_PATTERNS = [
  /process\.env\.([A-Z][A-Z0-9_]*)/g,
  /process\.env\[\s*['"`]([A-Z][A-Z0-9_]*)['"`]\s*\]/g,
  /import\.meta\.env\.([A-Z][A-Z0-9_]*)/g,
  /Deno\.env\.get\(\s*['"`]([A-Z][A-Z0-9_]*)['"`]/g,
  /os\.environ(?:\.get)?[[(]\s*['"]([A-Z][A-Z0-9_]*)['"]/g,
  /os\.getenv\(\s*['"]([A-Z][A-Z0-9_]*)['"]/g,
  /\benv\.([A-Z][A-Z0-9_]{2,})\b/g,
];
const ENV_DESTRUCTURE = /\{([^{}]+)\}\s*=\s*process\.env\b/;
const UPPER_TOKEN = /\b[A-Z][A-Z0-9_]{3,}\b/g;

function detectEnv(line, lineNumber, out, declared) {
  const names = new Set();
  for (const regex of ENV_PATTERNS) for (const match of line.matchAll(regex)) names.add(match[1]);
  const destructured = ENV_DESTRUCTURE.exec(line);
  if (destructured) for (const part of destructured[1].split(',')) names.add(part.split(':')[0].trim());
  for (const name of names) if (/^[A-Z][A-Z0-9_]*$/.test(name)) out.envRefs.push({ name, line: lineNumber });
  if (!declared.size) return;
  for (const match of line.matchAll(UPPER_TOKEN)) {
    if (declared.has(match[0]) && !names.has(match[0])) out.envMentions.push({ name: match[0], line: lineNumber });
  }
}

const LAUNCH_CONTEXT = /\b(spawn|spawnSync|exec|execFile|execFileSync|execSync|launch|import|require|from)\b|\[\s*['"`]/;
const ENGINES = [
  { engine: 'chromium', re: /\b(puppeteer(?:-core)?|playwright(?:-core)?|chrome-launcher|chrome-aws-lambda)\b|@sparticuz\/chromium|['"`](?:chromium|chromium-browser|google-chrome(?:-stable)?|chrome|msedge)['"`]|chromium\.launch/ },
  { engine: 'ffmpeg', re: /['"`](?:ffmpeg|ffprobe)['"`]|['"`]ffmpeg\s|fluent-ffmpeg|ffmpeg-static|@ffmpeg\// },
  { engine: 'queue', re: /['"`](?:bullmq|bull|bee-queue|pg-boss|inngest|@upstash\/qstash|p-queue|@google-cloud\/tasks|@aws-sdk\/client-sqs)['"`]/ },
  { engine: 'unshare', re: /['"`]unshare['"`]|['"`]unshare\s/ },
  { engine: 'video-renderer', re: /['"`](?:@remotion\/renderer|remotion|hyperframes|@hyperframes\/[\w-]+)['"`]/ },
];

function detectEngines(line, lineNumber, out) {
  if (!LAUNCH_CONTEXT.test(line)) return;
  for (const { engine, re } of ENGINES) {
    if (re.test(line)) out.engineSites.push({ engine, line: lineNumber, evidence: redact(line) });
  }
}

const RUNTIME_RULES = [
  { dep: 'chromium-sandbox', kind: 'os-feature', platform: 'linux-only', re: /--no-sandbox|--disable-setuid-sandbox|CHROME_DEVEL_SANDBOX/ },
  { dep: 'fonts', kind: 'fonts', platform: 'any', re: /\b(registerFont|fc-list|fc-cache|fontconfig|GlobalFonts)\b/ },
  { dep: 'procfs', kind: 'os-feature', platform: 'linux-only', re: /['"`]\/proc\// },
  { dep: 'linux-platform-branch', kind: 'os-feature', platform: 'linux-only', re: /process\.platform\s*[!=]==?\s*['"]linux['"]/ },
  { dep: 'content-security-policy', kind: 'policy', platform: 'any', re: /Content-Security-Policy|contentSecurityPolicy|\bhelmet\(/ },
  { dep: 'network-allowlist', kind: 'policy', platform: 'any', re: /connect-src|ALLOWED_ORIGINS|allowedHosts/ },
];
const NATIVE_MODULE = /(?:from\s+|require\(\s*|import\(\s*)['"`](sharp|canvas|skia-canvas|@napi-rs\/[\w-]+|better-sqlite3|sqlite3|bcrypt|argon2|onnxruntime-node|node-pty|@resvg\/resvg-js)['"`]/;
const SPAWNED_BINARY = /\b(?:spawn|spawnSync|execFile|execFileSync)\(\s*['"`]([\w./-]+)['"`]/g;
const NOT_A_HOST_BINARY = new Set(['node', 'npm', 'npx', 'pnpm', 'yarn', 'bun', 'deno', 'cmd', 'sh', 'bash', 'powershell', 'pwsh']);
const LINUX_ONLY_BINARIES = new Set(['unshare', 'nsenter', 'bwrap', 'firejail', 'setpriv']);

function detectRuntime(line, lineNumber, out) {
  const site = (dep, kind, platform) => out.runtimeSites.push({ dep, kind, platform, line: lineNumber, evidence: redact(line) });
  for (const rule of RUNTIME_RULES) if (rule.re.test(line)) site(rule.dep, rule.kind, rule.platform);
  const native = NATIVE_MODULE.exec(line);
  if (native) site(native[1], 'native-binding', 'any');
  for (const match of line.matchAll(SPAWNED_BINARY)) {
    const binary = match[1].split('/').pop().replace(/\.exe$/i, '').toLowerCase();
    if (binary && !NOT_A_HOST_BINARY.has(binary)) site(binary, 'binary', LINUX_ONLY_BINARIES.has(binary) ? 'linux-only' : 'any');
  }
}

const HTTP_ROUTE = /\b(?:app|router|server|api|routes?|fastify|hono)\.(get|post|put|patch|delete|all)\(\s*(['"`])(\/[^'"`]*)\2/;
const HANDLER_EXPORT = /export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b|export\s+const\s+(GET|POST|PUT|PATCH|DELETE)\s*=/;
const SERVE_ENTRY = /\bDeno\.serve\(|addEventListener\(\s*['"]fetch['"]|export\s+default\s*\{\s*(?:async\s+)?fetch\b/;
const UI_HANDLER = /\bon(?:Press|Click|Submit|Tap)\s*=\s*\{/;

function detectEntries(line, lineNumber, out) {
  const route = HTTP_ROUTE.exec(line);
  if (route) out.entries.push({ kind: 'http', name: route[1].toUpperCase() + ' ' + route[3], line: lineNumber });
  const handler = HANDLER_EXPORT.exec(line);
  if (handler) out.entries.push({ kind: 'http-file', name: handler[1] || handler[2], line: lineNumber });
  if (SERVE_ENTRY.test(line)) out.entries.push({ kind: 'serve', name: 'fetch handler', line: lineNumber });
  if (UI_HANDLER.test(line)) out.uiHandlers += 1;
}

const PAID_AI = /['"`](@anthropic-ai\/sdk|openai|@google\/generative-ai|@google\/genai|replicate|@fal-ai\/[\w-]+|elevenlabs|@elevenlabs\/[\w-]+|@ai-sdk\/[\w-]+|groq-sdk|@mistralai\/[\w-]+)['"`]|https:\/\/(?:api\.anthropic\.com|api\.openai\.com|generativelanguage\.googleapis\.com|api\.x\.ai|openrouter\.ai|api\.deepseek\.com|api\.elevenlabs\.io|api\.replicate\.com|(?:queue\.)?fal\.run)/;
const IMPORT_SPEC = /(?:from\s+|require\(\s*|import\(\s*|import\s+)(['"`])(\.{1,2}\/[^'"`\n]+)\1/g;
const EXPORTED_NAME = /^export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)|^export\s+const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\(|function)/;
const PROMISE_SWALLOW = /\.catch\(\s*(?:\(\s*\w*\s*\)|\w+)\s*=>\s*(?:null|undefined|false|\{\s*\}|\[\s*\]|''|""|void 0)\s*\)/;

function detectWiring(line, lineNumber, out, add) {
  if (PAID_AI.test(line)) out.paidAi.push({ line: lineNumber, evidence: redact(line) });
  for (const match of line.matchAll(IMPORT_SPEC)) out.imports.push({ spec: match[2], line: lineNumber });
  const exported = EXPORTED_NAME.exec(line);
  if (exported) out.exports.push({ name: exported[1] || exported[2], line: lineNumber });
  if (PROMISE_SWALLOW.test(line)) add('silent-fallback', 'promise-swallow', 'A rejected promise is replaced with an empty value here; the failure never reaches a caller or a log.');
}

const MOCK_RULES = [
  { kind: 'mocks-process-runner', re: /\b(?:vi|jest)\.(?:mock|doMock)\(\s*['"`]((?:node:)?child_process|puppeteer(?:-core)?|playwright(?:-core)?|fluent-ffmpeg|execa)['"`]/ },
  { kind: 'mocks-first-party-module', re: /\b(?:vi|jest)\.(?:mock|doMock)\(\s*['"`](\.{1,2}\/[^'"`]+)['"`]/ },
  { kind: 'mocks-first-party-module', re: /\bmock\.module\(\s*['"`](\.{1,2}\/[^'"`]+)['"`]/ },
  { kind: 'stubs-method', re: /\b(?:mock\.method|sinon\.stub)\(|\b(?:jest|vi)\.spyOn\([^)]*\)\s*\.mock(?:Implementation|ResolvedValue|ReturnValue)/ },
];

function detectMocks(line, add) {
  for (const rule of MOCK_RULES) {
    const match = rule.re.exec(line);
    if (!match) continue;
    add('mock-mirage', rule.kind, 'This test replaces ' + (match[1] ? '"' + match[1] + '"' : 'a real method') + ' with a mock; a green result does not show the real engine ran.');
    return;
  }
}

// --- block detectors ------------------------------------------------------------------------

const CATCH_OPEN = /\bcatch\s*(?:\([^)]*\))?\s*\{/g;
const RETHROWS = /\bthrow\b|\breject\(|process\.exit|\bnext\(\s*\w+\s*\)/;
const FALLBACK_WORDS = /unavailable|fall(?:ing)?\s*back|fallback|skipp|not available|disabled|ignor|degrad|best[- ]effort/i;

function catchKind(body) {
  const code = body.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '').trim();
  if (!code) return 'empty-catch';
  if (FALLBACK_WORDS.test(body)) return 'fallback-logged';
  if (/\breturn\s+(?:null|undefined|false|\[\s*\]|\{\s*\}|''|"")?\s*;?/.test(code)) return 'returns-default';
  return 'swallowed';
}

function detectCatches(text, starts, addAt) {
  for (const match of text.matchAll(CATCH_OPEN)) {
    const open = match.index + match[0].length - 1;
    const close = matchBrace(text, open, 2500);
    if (close < 0) continue;
    const body = text.slice(open + 1, close);
    if (RETHROWS.test(body)) continue;
    const kind = catchKind(body);
    addAt(lineAt(starts, match.index), 'silent-fallback', kind, 'This catch does not rethrow (' + kind + '): the caller sees success or an empty result when the real work failed.');
  }
}

const DESTRUCTURED_PARAMS = /\(\s*\{([^{}()]*)\}\s*(?::\s*[\w<>[\]., |]+?)?\s*(?:=\s*\{\s*\}\s*)?\)\s*(?::\s*[^={;]+?)?\s*(?:=>\s*)?\{/g;

function paramNames(list) {
  const names = [];
  for (const part of list.split(',')) {
    const cleaned = part.split('=')[0].trim();
    if (!cleaned || cleaned.startsWith('...')) continue;
    const local = cleaned.includes(':') ? cleaned.split(':').pop().trim() : cleaned;
    if (/^[A-Za-z$][\w$]*$/.test(local)) names.push(local);
  }
  return names;
}

function detectDroppedParams(text, starts, addAt) {
  for (const match of text.matchAll(DESTRUCTURED_PARAMS)) {
    const open = match.index + match[0].length - 1;
    const close = matchBrace(text, open);
    if (close < 0) continue;
    const body = text.slice(open + 1, close);
    for (const name of paramNames(match[1])) {
      if (new RegExp('(?<![\\w$.])' + name.replace(/\$/g, '\\$') + '(?![\\w$])').test(body)) continue;
      addAt(lineAt(starts, match.index), 'dropped-parameter', 'accepted-never-used', 'Parameter "' + name + '" is accepted here but never read in the function body, so a caller\'s value is dropped.', { name });
    }
  }
}

const SCHEMA_OPEN = /\b(inputSchema|input_schema|parameters)['"]?\s*[:=]\s*\{/g;
const TOOL_NAME_BEFORE = /(?:name['"]?\s*:\s*|\.(?:tool|registerTool)\(\s*)['"`]([\w.:-]+)['"`]/g;
const ARG_ACCESS = /\b(?:args|input|params|arguments|payload|body|parsed)\??\.([A-Za-z_]\w*)/g;
const ARG_DESTRUCTURE = /\{([^{}]+)\}\s*=\s*(?:args|input|params|arguments|payload|body|parsed)\b/g;
const NOT_A_FIELD = new Set(['length', 'map', 'filter', 'then', 'catch', 'toString', 'hasOwnProperty', 'keys', 'forEach', 'includes', 'slice', 'trim', 'json', 'text', 'get', 'set', 'push', 'find', 'some', 'every', 'reduce', 'join']);

function topLevelKeys(block) {
  const keys = [];
  let depth = 0;
  let index = 0;
  while (index < block.length) {
    const char = block[index];
    if (char === '{' || char === '[') depth += 1;
    else if (char === '}' || char === ']') depth -= 1;
    else if (depth === 0) {
      const match = /^(['"]?)([A-Za-z_][\w-]*)\1\s*:/.exec(block.slice(index, index + 80));
      if (match && (index === 0 || /[\s,{]/.test(block[index - 1]))) { keys.push(match[2]); index += match[0].length; continue; }
    }
    index += 1;
  }
  return keys;
}

function schemaProperties(schema) {
  const at = /properties['"]?\s*:\s*\{/.exec(schema);
  if (!at) return [];
  const open = at.index + at[0].length - 1;
  const close = matchBrace(schema, open);
  return close < 0 ? [] : topLevelKeys(schema.slice(open + 1, close));
}

function toolNameNear(text, schemaStart) {
  const before = text.slice(Math.max(0, schemaStart - 500), schemaStart);
  const names = [...before.matchAll(TOOL_NAME_BEFORE)];
  return names.length ? names[names.length - 1][1] : '';
}

function backendFields(region) {
  const fields = new Set();
  for (const match of region.matchAll(ARG_ACCESS)) if (!NOT_A_FIELD.has(match[1])) fields.add(match[1]);
  for (const match of region.matchAll(ARG_DESTRUCTURE)) for (const name of paramNames(match[1])) fields.add(name);
  return fields;
}

/** One tool schema and the fields its handler (the code up to the next schema) actually reads. */
function describeTool(text, starts, match, nextStart) {
  const open = match.index + match[0].length - 1;
  const close = matchBrace(text, open);
  if (close < 0) return null;
  const schema = text.slice(open, close + 1);
  if (!/properties['"]?\s*:/.test(schema)) return null;
  const line = lineAt(starts, match.index);
  const properties = schemaProperties(schema);
  const regionEnd = nextStart >= 0 ? nextStart : Math.min(text.length, close + 6000);
  const fields = backendFields(text.slice(close, regionEnd));
  return {
    name: toolNameNear(text, match.index) || 'anonymous@' + line,
    line,
    strict: /additionalProperties['"]?\s*:\s*false/.test(schema),
    properties,
    backendFields: [...fields].sort(),
    omitted: [...fields].filter(field => !properties.includes(field)).sort(),
    neverRead: fields.size ? properties.filter(prop => !fields.has(prop)) : [],
  };
}

function reportTool(tool, addAt) {
  const kind = tool.strict ? 'strict-schema-omits-backend-field' : 'schema-omits-backend-field';
  const tail = tool.strict ? ' and additionalProperties:false rejects it, so no caller can ever send it.' : '.';
  for (const field of tool.omitted) {
    addAt(tool.line, 'mcp-schema-drops-field', kind, 'Tool "' + tool.name + '" reads "' + field + '" in its handler but the schema does not declare it' + tail, { tool: tool.name, field });
  }
  for (const prop of tool.neverRead) {
    addAt(tool.line, 'dropped-parameter', 'schema-field-never-read', 'Tool "' + tool.name + '" advertises "' + prop + '" but its handler never reads it.', { tool: tool.name, name: prop });
  }
}

function detectMcpTools(text, starts, out, addAt) {
  const matches = [...text.matchAll(SCHEMA_OPEN)];
  matches.forEach((match, index) => {
    const tool = describeTool(text, starts, match, index + 1 < matches.length ? matches[index + 1].index : -1);
    if (!tool) return;
    out.mcpTools.push(tool);
    reportTool(tool, addAt);
  });
}

// --- 10x structural detectors (god functions, shared DB writers, build-time patching) ---------

const GOD_FN_MIN_LINES = 120;
const FN_OPEN = /(?:^|\n)[ \t]*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)(?:\s*:\s*[^={;\n]+)?\s*\{|(?:^|\n)[ \t]*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\([^)]*\)(?:\s*:\s*[^={;\n]+)?\s*=>\s*\{/g;

function detectGodFunctions(text, starts, out, addAt) {
  for (const match of text.matchAll(FN_OPEN)) {
    const name = match[1] || match[2] || 'anonymous';
    const open = match.index + match[0].length - 1;
    const close = matchBrace(text, open, 120000);
    if (close < 0) continue;
    const startLine = lineAt(starts, match.index);
    const endLine = lineAt(starts, close);
    const span = endLine - startLine + 1;
    if (span >= GOD_FN_MIN_LINES) {
      out.godFunctions.push({ name, line: startLine, lines: span });
      addAt(startLine, 'god-function', 'oversized-function', 'Function "' + name + '" spans ' + span + ' lines (limit ' + GOD_FN_MIN_LINES + '): split mixed responsibilities into focused units.', { name, lines: span });
    }
  }
}

const SUPABASE_WRITE = /\.from\(\s*['"`]([a-zA-Z_][\w-]*)['"`]\s*\)[\s\S]{0,160}?\.(insert|update|upsert|delete)\s*\(/g;
const SUPABASE_REST_WRITE = /\/rest\/v1\/([a-z][a-z0-9_]{2,})\b(?=['"`?/#&])[\s\S]{0,220}?\b(?:POST|PATCH|DELETE)\b/g;
const SQL_INSERT_WRITE = /\bINSERT\s+INTO\s+["'`]?(?:public\.)?([a-z_][a-z0-9_]{1,})["'`]?\s*(?:\(|VALUES\b|SELECT\b|DEFAULT\b)/gi;
const SQL_UPDATE_WRITE = /\bUPDATE\s+["'`]?(?:public\.)?([a-z_][a-z0-9_]{1,})["'`]?\s+SET\b/gi;
const SQL_DELETE_WRITE = /\bDELETE\s+FROM\s+["'`]?(?:public\.)?([a-z_][a-z0-9_]{1,})["'`]?\b(?=\s+(?:WHERE|USING|RETURNING)\b|\s*[;'"`])/gi;
const PRISMA_WRITE = /\bprisma\.([a-zA-Z_][\w]*)\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\s*\(/g;
const SQL_STOPWORDS = new Set(['set', 'values', 'where', 'select', 'from', 'into', 'table', 'index', 'view', 'trigger', 'function', 'policy', 'if', 'not', 'exists', 'only', 'the', 'your', 'our', 'this', 'that']);

function detectTableWrites(text, starts, out) {
  const seen = new Set();
  const record = (table, op, index) => {
    const clean = String(table || '').toLowerCase();
    if (!clean || clean.length < 3 || SQL_STOPWORDS.has(clean)) return;
    const line = lineAt(starts, index);
    const key = clean + '@' + line;
    if (seen.has(key)) return;
    seen.add(key);
    out.tableWrites.push({ table: clean, op: String(op || 'write').toLowerCase(), line });
  };
  for (const m of text.matchAll(SUPABASE_WRITE)) record(m[1], m[2], m.index);
  for (const m of text.matchAll(SUPABASE_REST_WRITE)) record(m[1], 'rest-write', m.index);
  for (const m of text.matchAll(SQL_INSERT_WRITE)) record(m[1], 'insert', m.index);
  for (const m of text.matchAll(SQL_UPDATE_WRITE)) record(m[1], 'update', m.index);
  for (const m of text.matchAll(SQL_DELETE_WRITE)) record(m[1], 'delete', m.index);
  for (const m of text.matchAll(PRISMA_WRITE)) record(m[1], m[2], m.index);
}

const BUILD_SCRIPT_PATH = /(?:^|\/)(?:release|scripts?|build|deploy|tools|ci)\/|package\.json$/i;
const BUILD_PATCH_CODE = /\bwriteFileSync\b|\bfs\.promises\.writeFile\b|\bwriteFile\s*\(/;
const BUILD_READ_REPLACE = /\breadFileSync\b|\breadFile\s*\(/;
const BUILD_MUTATE = /\.replace(?:All)?\s*\(|\bsed\s+-i\b/;

function detectBuildTimePatch(rel, text, starts, out, addAt) {
  if (!BUILD_SCRIPT_PATH.test(rel)) return;
  const mutatesViaNode = BUILD_PATCH_CODE.test(text) && BUILD_READ_REPLACE.test(text) && BUILD_MUTATE.test(text);
  const mutatesViaSed = /\bsed\s+-i\b/.test(text);
  if (!mutatesViaNode && !mutatesViaSed) return;
  const hit = text.search(mutatesViaSed ? /\bsed\s+-i\b/ : BUILD_PATCH_CODE);
  const line = hit >= 0 ? lineAt(starts, hit) : 1;
  out.buildPatches.push({ line, kind: mutatesViaSed ? 'sed-in-place' : 'build-script-rewrite' });
  addAt(line, 'build-time-patch', mutatesViaSed ? 'sed-in-place' : 'build-script-rewrite', 'Build/release script rewrites files on the way to deploy: verify whether shipped code silently differs from the repo source.');
}

// --- per-file driver ------------------------------------------------------------------------

function emptyResult() {
  return { findings: [], entries: [], uiHandlers: 0, envRefs: [], envMentions: [], flagDefs: [], flagTokens: new Map(), engineSites: [], runtimeSites: [], mcpTools: [], imports: [], exports: [], paidAi: [], godFunctions: [], tableWrites: [], buildPatches: [] };
}

function countFlagTokens(line, out) {
  if (!FLAG_NAME.test(line)) return;
  for (const match of line.matchAll(/[A-Za-z_$][\w$]{4,}/g)) {
    if (FLAG_NAME.test(match[0])) out.flagTokens.set(match[0], (out.flagTokens.get(match[0]) || 0) + 1);
  }
}

function scanLines(rel, lines, out, { isTest, declaredEnv }) {
  lines.forEach((line, index) => {
    if (line.length > MAX_LINE_CHARS || isCommentLine(line)) return;
    const lineNumber = index + 1;
    const add = (cls, kind, detail, extra = {}) => out.findings.push({ class: cls, kind, file: rel, line: lineNumber, evidence: redact(line), detail, ...extra });
    add.line = lineNumber;
    detectEnv(line, lineNumber, out, declaredEnv);
    detectEngines(line, lineNumber, out);
    detectRuntime(line, lineNumber, out);
    countFlagTokens(line, out);
    if (isTest) { detectMocks(line, add); return; }
    detectDisabledFlags(line, add, out);
    detectBranchGate(line, add, lines, index);
    detectEntries(line, lineNumber, out);
    detectWiring(line, lineNumber, out, add);
  });
}

/** Run every detector over one source file. `declaredEnv` is the set of env names declared in config files. */
export function scanFile(rel, text, { declaredEnv = new Set() } = {}) {
  const out = emptyResult();
  if (!isJsLike(rel) && !/\.(py|sh|ps1|go|rb|php)$/i.test(rel)) return out;
  const isTest = TEST_FILE_RE.test(rel);
  const lines = text.split(/\r?\n/);
  scanLines(rel, lines, out, { isTest, declaredEnv });
  if (isTest || !isJsLike(rel) || rel.endsWith('.d.ts')) return out;
  const starts = lineStartsOf(text);
  const addAt = (line, cls, kind, detail, extra = {}) => out.findings.push({ class: cls, kind, file: rel, line, evidence: redact(lines[line - 1] || ''), detail, ...extra });
  detectCatches(text, starts, addAt);
  detectDroppedParams(text, starts, addAt);
  detectMcpTools(text, starts, out, addAt);
  detectGodFunctions(text, starts, out, addAt);
  detectTableWrites(text, starts, out);
  detectBuildTimePatch(rel, text, starts, out, addAt);
  return out;
}
