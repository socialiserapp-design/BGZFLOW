import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Precompiled module-level regexes and allowlists for <5ms execution.
const MAX_CONFIG_BYTES = 131072;
const SHORT_CONFIRM_RE = /^(?:[abcd]|y|yes|no|ok|okay|go|done|continue|proceed|approve)[.!?\s]*$/i;
const CODE_FENCE_RE = /```|~~~/;
const CODE_FENCE_BLOCK_RE = /```[\s\S]*?```|~~~[\s\S]*?~~~/g;
const INLINE_BACKTICK_RE = /`([^`\r\n]+)`/g;
const STACK_ERROR_RE = /(?:^|\n)\s*(?:Error|TypeError|ReferenceError|SyntaxError|RangeError|EvalError|URIError|AggregateError|UnhandledPromiseRejection|AssertionError)\s*:/;
const STACK_FRAME_RE = /(?:^|\n)\s*at\s+(?:[^\s()]+\s+\()?[^\s():]+:\d+:\d+\)?|(?:^|\n)\s*File\s+"[^"]+",\s+line\s+\d+|\bTraceback\s+\(most recent call last\):|\b(?:ENOENT|EACCES|ECONNREFUSED|ERR_[A-Z0-9_]+)\b/;
const LOG_LEVEL_RE = /^\s*(?:\[(?:INFO|DEBUG|WARN|ERROR|TRACE)\]|(?:INFO|DEBUG|WARN|ERROR|TRACE)\s*[:[])/m;
const EXPLICIT_CODE_REQ_RE = /\b(?:show|give|send|paste|print|share|output|return|display|include|write|explain|inspect|check)\s+(?:me\s+)?(?:the\s+)?(?:raw\s+|exact\s+|full\s+)?(?:code|source(?:\s+code)?|snippet|snippets|command|commands|cli|terminal\s+command|shell\s+command|file\s*paths?|paths?|file\s*names?|filenames?|diffs?|patch(?:es)?|stack\s*traces?|(?:error\s+)?logs?|sql|quer(?:y|ies)|schema|json|yaml|script|regex)\b/i;
const WHICH_CODE_REQ_RE = /\b(?:what|which)\s+(?:command|commands|cli|script|files?|paths?|sql|query)\s+(?:should\s+i|do\s+i|can\s+i|to)\s+(?:run|execute|edit|open|use|check|inspect)\b/i;
const DIRECT_CODE_PHRASE_RE = /\b(?:what\s+do\s+i\s+run|how\s+do\s+i\s+run|which\s+file|what\s+files|in\s+code|code\s+only|raw\s+(?:logs?|output|json|sql|diff|trace)|paste\s+(?:the\s+)?(?:sql|diff|patch|command|logs?)|run\s+this\s+command)\b/i;
const USER_SQL_PASTE_RE = /\b(?:select\s+(?:\*|[a-z_][a-z0-9_.,\s*]{0,40})\s+from\s+|insert\s+into\s+|create\s+table\s+|alter\s+table\s+|drop\s+table\s+|delete\s+from\s+)/i;
const USER_PATH_PASTE_RE = /[A-Za-z]:\\[^\s]+|\/(?:src|app|Users|home|etc|var)\/[^\s]+/;

const CAPTURE_ENTER_RE = /^(?:hold(?:\s+on)?|wait(?:\s+(?:a\s+sec|till\s+i'm\s+done|until\s+i'm\s+done|for\s+more))?|don't\s+start(?:\s+yet)?|more\s+coming|let\s+me\s+finish)[.!…]*$/i;
const CAPTURE_EXIT_RE = /^(?:go|done|start(?:\s+now)?|that's\s+(?:all|it)|ready\s+now|go\s+ahead)[.!…]*$/i;
const CAPTURE_INTERRUPT_RE = /^\s*(?:hold\s+on\s*,|actually\b|(?:cancel|stop)(?:$|[\s,!.;]))/i;

const CHOICE_ONLY_RE = /^\s*(?:option\s+)?([abcd])\s*[.)]?\s*$/i;
const CHOICE_PUNCT_TRAILING_RE = /^\s*(?:option\s+)?([abcd])\s*(?:[.):,-]|\r?\n)\s*(.+)$/is;
const CHOICE_OPTION_TRAILING_RE = /^\s*option\s+([abcd])\s+(.+)$/is;

const QUOTED_LINE_RE = /^\s*>/;
const MD_LINK_RE = /\[([^\[\]\r\n]{1,200})\]\(\s*(?:https?:\/\/|file:\/\/\/)[^)\r\n]{1,1000}\)/gi;
const HTTP_URL_RE = /https?:\/\/[^\s<>)\]]+/gi;

const WIN_PATH_RE = /\b[A-Za-z]:\\[^\s"'`<>|*?]+/g;
const UNC_PATH_RE = /\\\\[A-Za-z0-9._-]+\\[^\s"'`<>]+/g;
const FILE_URI_RE = /\bfile:\/\/\/[^\s"'`<>)]+/gi;
const POSIX_OR_WORK_PATH_RE = /(?:^|[\s("'])(\/(?:src|app|apps|lib|packages|server|client|components|hooks|tools|skills|tests?|dist|build|Users|home|var|etc|tmp|opt|usr|mnt|Volumes)\/[^\s"'`<>)]{1,200}|(?:\.\.?|[A-Za-z0-9_-]{1,60})\/(?:[A-Za-z0-9._-]{1,60}\/){1,8}[A-Za-z0-9._-]{1,60}|\.?(?:src|app|apps|lib|packages|server|client|components|hooks|tools|skills|tests?)\/[A-Za-z0-9._-]{1,60}|(?:\.?\.work|~)\/[^\s"'`<>)]{1,200}|(?:\.?[A-Za-z0-9_-]{1,60}\\){1,8}[A-Za-z0-9._-]{1,60})/g;

const FILENAME_EXT_RE = /(?<![A-Za-z0-9_./\\-])(?:[A-Za-z0-9_./\\-]{0,160}[A-Za-z0-9_-])\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|swift|rb|php|sh|ps1|bat|cmd|sql|json|yaml|yml|toml|html|css|scss|env|md)(?![a-zA-Z0-9_-])/gi;
const ENV_DOTFILE_RE = /(?:^|[\s("'/\\])(\.env(?:\.[A-Za-z0-9_-]+)?)(?![a-zA-Z0-9_-])/gi;
const DOMAIN_TAIL_RE = /^\.(?:com|org|net|io|dev|app|ai|co|uk|us|edu|gov)\b/i;

const BACKTICK_TECH_CHARS_RE = /[./\\_();=$<>[\]{}]|--/;
const BACKTICK_CAMEL_RE = /[a-z][a-z0-9]*[A-Z]|[A-Z][a-z]+[A-Z]/;
const BACKTICK_KEBAB_ID_RE = /^(?:[a-z0-9]+(?:-[a-z0-9]+){2,}|[a-z][a-z0-9]*-[a-z0-9-]+)$/;
const BACKTICK_SQL_RE = /\b(?:SELECT|INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|TRUNCATE|FROM|WHERE)\b/;

const CLI_FLAG_RE = /(?:^|[\s(`"'])(--[a-zA-Z][a-zA-Z0-9_-]*(?:=[^\s`'"]+)?)/g;
const LANE_SLUG_RE = /\b(?:r\d+-lane-[a-z0-9-]{1,60}|wt-[a-z0-9-]{1,60}|lane-[a-z0-9]{0,30}\d[a-z0-9-]{0,60}|(?:feat|fix|chore|hotfix|release|refactor)\/[a-z0-9._-]{1,60})\b/gi;
const GIT_SHA_RE = /\b([0-9a-f]{7,40})\b/g;
const HAS_DIGIT_RE = /[0-9]/;
const HAS_HEX_LETTER_RE = /[a-f]/;

const SQL_UPPER_SELECT_RE = /\bSELECT\s+(?:\*|[a-z_][a-z0-9_.,\s*]{0,60})\s+FROM\s+[a-z_][a-z0-9_]*/g;
const SQL_STAR_SELECT_RE = /\bselect\s+\*\s+from\s+[a-z_][a-z0-9_]*/gi;
const SQL_DDL_DML_RE = /\b(?:INSERT\s+INTO|DELETE\s+FROM|ALTER\s+TABLE|DROP\s+TABLE|CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?|TRUNCATE\s+TABLE)\s+[a-zA-Z_][a-zA-Z0-9_.]*/gi;
const SQL_UPDATE_RE = /\bUPDATE\s+[a-z_][a-z0-9_]*\s+(?:SET\b|\([a-z_][a-z0-9_,\s]*\))/gi;
const SQL_POLICY_ACTION_RE = /\b[a-z_][a-z0-9_]*\s+(?:SELECT|INSERT|UPDATE|DELETE)\s*\([a-z0-9_,\s*]+\)/gi;
const SQL_CLAUSE_DOT_RE = /\b(?:WHERE|INNER\s+JOIN|LEFT\s+JOIN|RIGHT\s+JOIN|GROUP\s+BY|ORDER\s+BY)\s+[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*/gi;
const SQL_CREATE_OBJ_RE = /\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:POLICY|FUNCTION|TRIGGER|INDEX|VIEW)\b/gi;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const PID_RE = /\b(?:pid|process(?:\s+id)?)\s*[:=#]\s*\d+\b|\bpid\s+\d{3,}\b/gi;
const SYMBOL_RE = /\b(?:[a-z][a-z0-9]{1,29}[A-Z][a-zA-Z0-9]{0,40}|[a-z][A-Z][a-zA-Z0-9]{1,40}|[a-zA-Z][a-zA-Z0-9]{0,30}(?:_[a-zA-Z0-9]{1,30}){1,6})\b/g;
const CALL_EXPR_RE = /\b[A-Z][a-zA-Z0-9]{1,40}\((?:[a-zA-Z0-9_*]{2,30}(?:,\s*[a-zA-Z0-9_*]{1,30}){0,5})?\)/g;

const EM_DASH_RE = /\u2014|\s\u2013\s/g;

const HEADING_LINE_RE = /^\s*#{1,6}\s+/;
const TABLE_LINE_RE = /^\s*\|/;
const HR_LINE_RE = /^\s*[-*_]{3,}\s*$/;
const LIST_BULLET_RE = /^\s*(?:[-*+]|\d+[.)])\s+/;
const ABBREV_DOT_RE = /\b(?:e\.g|i\.e|etc|vs|Mr|Mrs|Ms|Dr|U\.S|U\.K)\./gi;
const VERSION_DOT_RE = /\b(v?\d+(?:\.\d+)+)\b/gi;
const SENTENCE_SPLIT_RE = /[.!?]+(?:\s+|$)/;
const HAS_ALNUM_RE = /[A-Za-z0-9]/;

const PROTECTED_JS_BRANDS = new Set([
  'node.js', 'next.js', 'vue.js', 'react.js', 'three.js',
  'express.js', 'd3.js', 'nuxt.js', 'nest.js',
]);

const PROTECTED_PROPER_NOUNS = new Set([
  'youtube', 'tiktok', 'icloud', 'iphone', 'ipad', 'macbook', 'macos',
  'ios', 'watchos', 'tvos', 'whatsapp', 'paypal', 'github', 'gitlab',
  'bitbucket', 'powershell', 'javascript', 'typescript', 'openai',
  'antigravity', 'postgresql', 'graphql', 'appstore', 'playstore',
  'testflight', 'linkedin', 'onedrive', 'wordpress', 'cloudflare',
  'posthog', 'sendgrid', 'airbnb', 'ebay', 'imessage', 'facetime',
  'airdrop', 'wifi', 'oauth', 'devops', 'urltoken',
]);

const SEVERE_CODES = new Set([
  'FILE_PATH_LEAK',
  'FILENAME_EXT_LEAK',
  'BACKTICK_TECH_LEAK',
  'GIT_OR_CLI_FLAG_LEAK',
  'SQL_OR_SYMBOL_LEAK',
]);

function readJsonBounded(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > MAX_CONFIG_BYTES) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Safely load plain-English gate config and project aliases from ~/.bgzflow/config.json,
 * <projectRoot>/.bgzflow/config.json, and <projectRoot>/.bgzflow/board.json.
 */
export function loadPlainEnglishConfig(options = {}) {
  const home = options.home || os.homedir();
  const projectRoot = options.projectRoot || options.cwd || '';
  const aliases = new Set();
  let plainEnglishAlways = false;
  let founderGateMode = 'pending';

  const applyConfig = (obj) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    if (typeof obj.plainEnglishAlways === 'boolean') plainEnglishAlways = obj.plainEnglishAlways;
    if (typeof obj.founderGateMode === 'string' && obj.founderGateMode.trim()) {
      founderGateMode = obj.founderGateMode.trim().toLowerCase();
    }
    for (const list of [obj.projectAliases, obj.allowAliases]) {
      if (Array.isArray(list)) {
        for (const item of list) {
          if (typeof item === 'string' && item.trim()) aliases.add(item.trim().toLowerCase());
        }
      }
    }
  };

  if (home) applyConfig(readJsonBounded(path.join(home, '.bgzflow', 'config.json')));
  if (projectRoot) {
    applyConfig(readJsonBounded(path.join(projectRoot, '.bgzflow', 'board.json')));
    applyConfig(readJsonBounded(path.join(projectRoot, '.bgzflow', 'config.json')));
  }

  if (Array.isArray(options.allowAliases)) {
    for (const item of options.allowAliases) {
      if (typeof item === 'string' && item.trim()) aliases.add(item.trim().toLowerCase());
    }
  }
  if (typeof options.plainEnglishAlways === 'boolean') plainEnglishAlways = options.plainEnglishAlways;
  if (typeof options.founderGateMode === 'string' && options.founderGateMode.trim()) {
    founderGateMode = options.founderGateMode.trim().toLowerCase();
  }

  return { plainEnglishAlways, founderGateMode, allowAliases: aliases };
}

/**
 * Determine whether the founder's prompt explicitly asks for code, commands, paths, diffs, logs, or SQL.
 * Preserves prevCodeRequested across short confirmation replies (a/b/c/d/y/yes/ok/go/done/...).
 */
export function isFounderCodeRequest(prompt, prevCodeRequested = false) {
  if (typeof prompt !== 'string' || !prompt.trim()) return Boolean(prevCodeRequested);
  const text = prompt.trim();
  if (SHORT_CONFIRM_RE.test(text)) return Boolean(prevCodeRequested);
  if (CODE_FENCE_RE.test(text)) return true;
  if (STACK_ERROR_RE.test(text) || STACK_FRAME_RE.test(text)) return true;
  if (EXPLICIT_CODE_REQ_RE.test(text) || WHICH_CODE_REQ_RE.test(text) || DIRECT_CODE_PHRASE_RE.test(text)) return true;
  if (USER_SQL_PASTE_RE.test(text) || USER_PATH_PASTE_RE.test(text)) return true;
  return false;
}

// Symptoms allow small teaching evidence without enabling the full code bypass.
export function isFounderSymptomReport(prompt) {
  return typeof prompt === 'string' && /\b(?:slow|broken|jumped|jumping|not\s+showing|blank|wrong|stuck|fails?|failing|used\s+to\s+work|why\s+does\s+it\s+need|should\s+this\s+exist|trace\s+it)\b/i.test(prompt);
}

export const FOUNDER_TRACE_CONTEXT = 'Trace first: dispatch a read-only trace worker; reply in B+C style (short verdict, everyday picture + pattern name, file:line, broken lines 8 max, keep/untangle/replace verdict, one real reference compared). No fix before the verdict.';

export function isFounderLateHour(options) {
  const hour = options.localHour ?? new Date(options.now ?? Date.now()).getHours();
  return hour >= 0 && hour < 6;
}

/** Advisory only. A known two-hour break ends an active stretch. */
export function inspectFounderIntakeHints(prompt, options = {}) {
  const text = typeof prompt === 'string' ? prompt.trim() : '';
  const topics = new Set(text.split(/(?:[?!;]\s*|\n+|,\s+|\s+and\s+(?=(?:why|what|how|can|could|show|check|fix|make|update|test|review|trace|compare|open|deliver|release|rebuild|the|my)\b))/i)
    .map(part => part.trim().toLowerCase()).filter(part => part.split(/\s+/).length >= 2
      && (/\b(?:what|why|how|where|can|could|show|check|fix|make|update|test|review|trace|compare|open|deliver|release|rebuild|ensure|need|needs|want|progress|won't|wont|will not|doesn't|isn't)\b/i.test(part) || isFounderSymptomReport(part))));
  const now = new Date(options.now ?? Date.now());
  const history = (options.timestamps || []).map(value => new Date(value).getTime())
    .filter(value => Number.isFinite(value) && value <= now.getTime()).sort((a, b) => a - b);
  let stretchStart = new Date(options.activeSince ?? NaN).getTime();
  for (let index = 0; index < history.length; index++) {
    if (index === 0 || history[index] - history[index - 1] >= 2 * 3600000) stretchStart = history[index];
  }
  const longStretch = Number.isFinite(stretchStart) && now - stretchStart >= 12 * 3600000
    && (!history.length || now - history.at(-1) < 2 * 3600000);
  const shortReply = SHORT_CONFIRM_RE.test(text) || (text.length <= 15
    && !/\?|^(?:who|what|when|where|why|how|which|is|are|do|does|did|can|could|will|would|should)\b/i.test(text)
    && !isFounderSymptomReport(text));
  const fatigueHint = isFounderLateHour(options) ? !shortReply : longStretch;
  const hints = [];
  if (topics.size >= 3) hints.push('Split numbered tracker tracks; Jev first for sorting/checks; parallel read-only traces; check file boundaries before parallel edits; return one finished track at a time.');
  if (fatigueHint) hints.push('Keep replies extra short and avoid overwhelm. When background work needs no input, say "Nothing needs you right now." Never block the user.');
  return hints;
}

/**
 * Detect whole-message capture-buffer commands ("hold", "go", interrupts while paused, or chunk append).
 */
export function detectCaptureControl(prompt, currentState = {}) {
  const active = Boolean(currentState?.active);
  const chunks = Array.isArray(currentState?.chunks)
    ? currentState.chunks.filter(c => typeof c === 'string')
    : [];
  const rawTrimmed = typeof prompt === 'string' ? prompt.trim() : '';
  const norm = rawTrimmed.replace(/[\u2018\u2019]/g, "'");
  const now = new Date().toISOString();

  if (norm && CAPTURE_ENTER_RE.test(norm)) {
    return {
      action: 'enter',
      active: true,
      chunks,
      combinedText: '',
      nextState: { active: true, chunks, updatedAt: now },
      reply: 'Ready, keep going.',
    };
  }

  if (active && norm && CAPTURE_EXIT_RE.test(norm)) {
    return {
      action: 'exit',
      active: false,
      chunks,
      combinedText: chunks.join('\n\n'),
      nextState: { active: false, chunks: [], updatedAt: now },
      reply: '',
    };
  }

  if (active && norm && CAPTURE_INTERRUPT_RE.test(norm)) {
    return {
      action: 'interrupt',
      active: false,
      chunks,
      combinedText: '',
      nextState: { active: false, chunks: [], updatedAt: now },
      reply: '',
    };
  }

  if (active && rawTrimmed) {
    const nextChunks = [...chunks, rawTrimmed];
    return {
      action: 'append',
      active: true,
      chunks: nextChunks,
      combinedText: '',
      nextState: { active: true, chunks: nextChunks, updatedAt: now },
      reply: `Got ${nextChunks.length} ${nextChunks.length === 1 ? 'part' : 'parts'}. Say go.`,
    };
  }

  return {
    action: 'none',
    active: false,
    chunks,
    combinedText: '',
    nextState: { active: false, chunks: [], updatedAt: now },
    reply: '',
  };
}

/**
 * Parse a choice letter (A-D) with optional trailing instruction (e.g. "A. And you can build too...").
 */
export function parseChoiceWithTrailingText(prompt) {
  if (typeof prompt !== 'string' || !prompt.trim()) return null;
  let m = CHOICE_ONLY_RE.exec(prompt);
  if (m) return { choice: m[1].toUpperCase(), trailing: '' };
  m = CHOICE_PUNCT_TRAILING_RE.exec(prompt);
  if (m) return { choice: m[1].toUpperCase(), trailing: m[2].trim() };
  m = CHOICE_OPTION_TRAILING_RE.exec(prompt);
  if (m) return { choice: m[1].toUpperCase(), trailing: m[2].trim() };
  return null;
}

function isTechnicalBacktick(inner) {
  if (BACKTICK_TECH_CHARS_RE.test(inner)) return true;
  if (BACKTICK_CAMEL_RE.test(inner)) return true;
  if (BACKTICK_KEBAB_ID_RE.test(inner)) return true;
  if (BACKTICK_SQL_RE.test(inner) && /\s/.test(inner) && /[A-Za-z0-9_()]/.test(inner.replace(BACKTICK_SQL_RE, ''))) {
    return true;
  }
  const words = inner.trim().split(/\s+/).filter(Boolean);
  return words.length > 3 || inner.length > 25;
}

function isRawDiagnostic(text) {
  return STACK_ERROR_RE.test(text) || STACK_FRAME_RE.test(text) || LOG_LEVEL_RE.test(text);
}

function unsafeEvidence(fenceText) {
  const text = fenceText.replace(MD_LINK_RE, '$1').replace(HTTP_URL_RE, 'URLTOKEN');
  return isRawDiagnostic(text)
    || /\b[A-Za-z]:[\\/]|\bfile:\/\/\/|\\\\[A-Za-z0-9._-]+\\|(?:^|[\s("'`])\/[A-Za-z0-9_.-]+\//m.test(text)
    || /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.test(text)
    || /(?:^|[\s(`"'])--[A-Za-z][A-Za-z0-9_-]*/m.test(text)
    || /^\s*\d{4}-\d\d-\d\d[T ]\d\d:\d\d/m.test(text)
    || (text.toLowerCase().match(GIT_SHA_RE) || []).some(sha => HAS_DIGIT_RE.test(sha) && HAS_HEX_LETTER_RE.test(sha));
}

function addMatches(re, str, cb) {
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(str)) !== null) {
    cb(m);
    if (m[0].length === 0) re.lastIndex++;
  }
}

function scanLongSentences(proseText, violations) {
  const lines = proseText.split('\n');
  const paragraphs = [];
  let buf = [];

  for (const line of lines) {
    const t = line.trim();
    if (!t || HEADING_LINE_RE.test(t) || TABLE_LINE_RE.test(t) || HR_LINE_RE.test(t) || LIST_BULLET_RE.test(t)) {
      if (buf.length) {
        paragraphs.push(buf.join(' '));
        buf = [];
      }
      continue;
    }
    buf.push(t);
  }
  if (buf.length) paragraphs.push(buf.join(' '));

  for (const para of paragraphs) {
    const masked = para
      .replace(ABBREV_DOT_RE, m => m.replaceAll('.', ''))
      .replace(VERSION_DOT_RE, m => m.replaceAll('.', '_'));
    const sentences = masked.split(SENTENCE_SPLIT_RE);
    for (const sentence of sentences) {
      const trimmed = sentence.trim();
      if (!trimmed) continue;
      const tokens = trimmed.split(/\s+/);
      let count = 0;
      for (const tok of tokens) {
        if (tok === 'URLTOKEN') continue;
        if (HAS_ALNUM_RE.test(tok)) count++;
      }
      if (count > 28) {
        violations.push({
          code: 'LONG_SENTENCE_LEAK',
          message: `Sentence has ${count} words (max 28).`,
          match: trimmed.slice(0, 80),
        });
      }
    }
  }
}

/**
 * Inspect founder-facing assistant output for code, paths, technical backticks, flags, SQL, em-dashes, or >28w sentences.
 */
export function inspectFounderOutput(text, options = {}) {
  const env = options.env || process.env;
  if (options.isWorker === true || env?.BGZFLOW_WORKER === '1' || env?.BGZFLOW_ROLE === 'worker') {
    return { ok: true, bypassed: true, severity: 'none', violations: [], codes: [] };
  }
  if (options.explicitCodeRequested === true || options.isCodeRequested === true || isFounderCodeRequest(options.latestPrompt, Boolean(options.prevCodeRequested))) {
    return { ok: true, bypassed: true, severity: 'none', violations: [], codes: [] };
  }

  const needCfg = options.allowAliases === undefined || options.plainEnglishAlways === undefined || options.founderGateMode === undefined;
  const cfg = needCfg
    ? loadPlainEnglishConfig(options)
    : {
        plainEnglishAlways: Boolean(options.plainEnglishAlways),
        founderGateMode: options.founderGateMode || 'pending',
        allowAliases: new Set((options.allowAliases || []).map(a => String(a).trim().toLowerCase()).filter(Boolean)),
      };

  const enabled = Boolean(options.enabled);
  const plainEnglishAlways = options.plainEnglishAlways !== undefined ? Boolean(options.plainEnglishAlways) : cfg.plainEnglishAlways;
  if (!enabled && !plainEnglishAlways) {
    return { ok: true, bypassed: true, severity: 'none', violations: [], codes: [] };
  }

  if (typeof text !== 'string' || !text.trim()) {
    return { ok: true, bypassed: false, severity: 'none', violations: [], codes: [] };
  }

  // Bound scan cost: only the tail of a very long reply is inspected.
  if (text.length > 16384) text = text.slice(0, 8192) + '\n' + text.slice(-8192);

  const aliasSet = cfg.allowAliases;
  const strictBackticks = Boolean(options.strictBackticks);
  const violations = [];

  // 1. Normalize line endings and skip quoted user lines
  const unquoted = text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter(line => !QUOTED_LINE_RE.test(line))
    .join('\n');

  // Permit one small labelled block and only citations immediately beside it.
  const fences = [...unquoted.matchAll(/^ {0,3}(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)^ {0,3}(`{3,}|~{3,})[ \t]*(?=\n|$)/gm)];
  const fence = fences[0];
  const outsideFence = fence ? unquoted.slice(0, fence.index) + unquoted.slice(fence.index + fence[0].length) : unquoted;
  const precedingBreak = fence ? unquoted.slice(0, fence.index).trimEnd().lastIndexOf('\n\n') : -1;
  const adjacentStart = precedingBreak < 0 ? 0 : precedingBreak + 2;
  const adjacentEnd = fence ? unquoted.indexOf('\n\n', fence.index + fence[0].length) : -1;
  const adjacent = fence ? unquoted.slice(adjacentStart, adjacentEnd < 0 ? unquoted.length : adjacentEnd) : '';
  const externalEvidence = fence ? adjacent.replace(fence[0], ' ') : '';
  const evidenceAllowed = fences.length === 1 && !CODE_FENCE_RE.test(outsideFence)
    && fence[1][0] === fence[4][0] && fence[4].length >= fence[1].length
    && (fence[1][0] !== '`' || !fence[2].includes('`'))
    && /\b(?:Broken lines|Ours|Reference|Fixed):/i.test(externalEvidence)
    && fence[3].split('\n').filter(line => line.trim()).length <= 8
    && !unsafeEvidence(fence[2] + '\n' + fence[3]);
  let withoutFences = unquoted;
  if (CODE_FENCE_RE.test(unquoted)) {
    if (!evidenceAllowed) violations.push({
      code: 'BACKTICK_TECH_LEAK',
      message: 'Use one labelled evidence block of at most eight non-empty lines.',
      match: '```...```',
    });
    withoutFences = unquoted.replace(CODE_FENCE_BLOCK_RE, ' ');
    if (evidenceAllowed) {
      const before = unquoted.slice(0, adjacentStart);
      const after = adjacentEnd < 0 ? '' : unquoted.slice(adjacentEnd);
      const cited = externalEvidence.split('\n').map(line => {
        if (!/\b(?:Broken lines|Ours|Reference|Fixed):/i.test(line)
          && !/^\s*`?(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.[a-z]+:\d+(?:-\d+)?`?\s*$/i.test(line)) return line;
        return line.replace(
          /`?(?<![A-Za-z0-9_./\\-])(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:tsx?|jsx?|mjs|cjs|py|go|rs|java|kt|swift|rb|php|sh|ps1|sql|json|yaml|yml|html|css|md)(?::\d+(?:-\d+)?)?`?/gi,
          'evidence location');
      }).join('\n');
      withoutFences = before + cited + after;
    }
  }

  // 3. Strip markdown link URL targets while preserving visible labels
  const linkStripped = withoutFences.includes('](') ? withoutFences.replace(MD_LINK_RE, '$1') : withoutFences;

  // 4. Inspect inline backticks BEFORE masking URLs
  let plainTickCount = 0;
  const backtickStripped = linkStripped.replace(INLINE_BACKTICK_RE, (_, inner) => {
    const trimmedInner = inner.trim();
    if (strictBackticks) {
      violations.push({ code: 'BACKTICK_TECH_LEAK', message: 'Backticks are disallowed in strict mode.', match: inner });
    } else if (isTechnicalBacktick(trimmedInner)) {
      violations.push({ code: 'BACKTICK_TECH_LEAK', message: 'Technical inline backtick span.', match: inner });
    } else {
      plainTickCount++;
      if (plainTickCount > 2) {
        violations.push({ code: 'BACKTICK_TECH_LEAK', message: 'Too many inline backtick labels.', match: inner });
      }
    }
    return inner;
  });

  // 5. Mask safe http(s):// preview/localhost URLs so path/symbol/word-count scanners ignore them
  const urlMasked = backtickStripped.replace(HTTP_URL_RE, 'URLTOKEN');
  if (isRawDiagnostic(urlMasked)) {
    violations.push({ code: 'BACKTICK_TECH_LEAK', message: 'Raw stack trace or log output.', match: 'diagnostic output' });
  }

  // 6. FILE_PATH_LEAK
  addMatches(WIN_PATH_RE, urlMasked, m => {
    violations.push({ code: 'FILE_PATH_LEAK', message: 'Raw Windows path.', match: m[0] });
  });
  addMatches(UNC_PATH_RE, urlMasked, m => {
    violations.push({ code: 'FILE_PATH_LEAK', message: 'Raw UNC path.', match: m[0] });
  });
  addMatches(FILE_URI_RE, urlMasked, m => {
    violations.push({ code: 'FILE_PATH_LEAK', message: 'Raw file URI.', match: m[0] });
  });
  addMatches(POSIX_OR_WORK_PATH_RE, urlMasked, m => {
    violations.push({ code: 'FILE_PATH_LEAK', message: 'Raw POSIX or worktree path.', match: m[1] });
  });

  // 7. FILENAME_EXT_LEAK
  addMatches(FILENAME_EXT_RE, urlMasked, m => {
    const token = m[0];
    const lower = token.toLowerCase();
    const after = urlMasked.slice(m.index + token.length);
    if (DOMAIN_TAIL_RE.test(after)) return;
    if (aliasSet.has(lower)) return;
    const prevCh = m.index > 0 ? urlMasked[m.index - 1] : '';
    const hasPathPrefix = token.includes('/') || token.includes('\\') || prevCh === '/' || prevCh === '\\';
    if (!hasPathPrefix && PROTECTED_JS_BRANDS.has(lower)) return;
    violations.push({ code: 'FILENAME_EXT_LEAK', message: 'Raw code or config filename.', match: token });
  });
  addMatches(ENV_DOTFILE_RE, urlMasked, m => {
    const token = m[1];
    if (!aliasSet.has(token.toLowerCase())) {
      violations.push({ code: 'FILENAME_EXT_LEAK', message: 'Environment file name.', match: token });
    }
  });

  // 8. GIT_OR_CLI_FLAG_LEAK
  addMatches(CLI_FLAG_RE, urlMasked, m => {
    violations.push({ code: 'GIT_OR_CLI_FLAG_LEAK', message: 'CLI flag.', match: m[1] });
  });
  addMatches(LANE_SLUG_RE, urlMasked, m => {
    if (!aliasSet.has(m[0].toLowerCase())) {
      violations.push({ code: 'GIT_OR_CLI_FLAG_LEAK', message: 'Worktree, lane, or branch slug.', match: m[0] });
    }
  });
  addMatches(GIT_SHA_RE, urlMasked, m => {
    const sha = m[1];
    if (HAS_DIGIT_RE.test(sha) && HAS_HEX_LETTER_RE.test(sha) && !aliasSet.has(sha.toLowerCase())) {
      violations.push({ code: 'GIT_OR_CLI_FLAG_LEAK', message: 'Git commit SHA.', match: sha });
    }
  });

  // 9. SQL_OR_SYMBOL_LEAK
  for (const re of [
    SQL_UPPER_SELECT_RE,
    SQL_STAR_SELECT_RE,
    SQL_DDL_DML_RE,
    SQL_UPDATE_RE,
    SQL_POLICY_ACTION_RE,
    SQL_CLAUSE_DOT_RE,
    SQL_CREATE_OBJ_RE,
  ]) {
    addMatches(re, urlMasked, m => {
      violations.push({ code: 'SQL_OR_SYMBOL_LEAK', message: 'SQL statement or clause.', match: m[0] });
    });
  }
  addMatches(UUID_RE, urlMasked, m => {
    violations.push({ code: 'SQL_OR_SYMBOL_LEAK', message: 'Internal UUID.', match: m[0] });
  });
  addMatches(PID_RE, urlMasked, m => {
    violations.push({ code: 'SQL_OR_SYMBOL_LEAK', message: 'Internal PID.', match: m[0] });
  });
  addMatches(SYMBOL_RE, urlMasked, m => {
    const sym = m[0];
    const lower = sym.toLowerCase();
    if (PROTECTED_PROPER_NOUNS.has(lower) || PROTECTED_PROPER_NOUNS.has(lower.replace(/s$/, '')) || aliasSet.has(lower) || aliasSet.has(lower.replace(/s$/, ''))) return;
    violations.push({ code: 'SQL_OR_SYMBOL_LEAK', message: 'Code symbol identifier.', match: sym });
  });
  addMatches(CALL_EXPR_RE, urlMasked, m => {
    violations.push({ code: 'SQL_OR_SYMBOL_LEAK', message: 'Code call expression.', match: m[0] });
  });

  // 10. EM_DASH_LEAK
  const punctuationText = evidenceAllowed ? urlMasked + '\n' + fence[3] : urlMasked;
  addMatches(EM_DASH_RE, punctuationText, m => {
    violations.push({ code: 'EM_DASH_LEAK', message: 'Em-dash or spaced en-dash.', match: m[0] });
  });

  // 11. LONG_SENTENCE_LEAK
  scanLongSentences(urlMasked, violations);

  const codes = [...new Set(violations.map(v => v.code))];
  let severity = 'none';
  if (violations.length > 0) {
    severity = codes.some(c => SEVERE_CODES.has(c)) ? 'severe' : 'minor';
  }

  return {
    ok: violations.length === 0,
    bypassed: false,
    severity,
    violations,
    codes,
  };
}

/**
 * Build a single <=20-word plain-English correction instruction for a failed gate result.
 */
export function buildFounderCorrectionLine(gateResult) {
  if (!gateResult || gateResult.ok) return '';
  const codes = new Set(gateResult.codes || (gateResult.violations || []).map(v => v.code));
  if (codes.has('FILE_PATH_LEAK') || codes.has('FILENAME_EXT_LEAK')) {
    return 'Your previous reply included file names or paths, so restate the outcome in plain words.';
  }
  if (codes.has('BACKTICK_TECH_LEAK')) {
    return 'Your previous reply used code formatting, so restate the outcome in plain words without backticks.';
  }
  if (codes.has('GIT_OR_CLI_FLAG_LEAK')) {
    return 'Your previous reply showed command flags or internal codes, so state the outcome in plain words.';
  }
  if (codes.has('SQL_OR_SYMBOL_LEAK')) {
    return 'Your previous reply included code or database terms, so explain what changed in everyday words.';
  }
  if (codes.has('EM_DASH_LEAK')) {
    return 'Your previous reply used long dashes, so rewrite using short plain sentences and normal periods.';
  }
  if (codes.has('LONG_SENTENCE_LEAK')) {
    return 'Your previous reply had very long sentences, so break ideas into short sentences under twenty words.';
  }
  return 'Your previous reply included technical jargon, so restate the outcome in short plain sentences.';
}
