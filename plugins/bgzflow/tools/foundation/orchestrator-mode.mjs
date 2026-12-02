import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolveProjectRoot } from './project-root.mjs';
import { writeOwnedFile } from '../../hooks/lib/owned-path.mjs';
import { isFounderCodeRequest, detectCaptureControl, buildFounderCorrectionLine } from './plain-english-gate.mjs';
import { renderStartupAdrSummary, renderPathEditAdrReminder } from './adr.mjs';
import { resolveCanonicalTracker } from './tracker-guard.mjs';

const SEEN_ADR_LIMIT = 32;
const normalizeSeenAdrIds = raw => (Array.isArray(raw) ? raw.filter(id => typeof id === 'string' && id.length > 0 && id.length <= 64).slice(-SEEN_ADR_LIMIT) : []);

const deny = message => ({
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'deny',
    permissionDecisionReason: message,
  },
});

const context = (event, message, checkKind = null) => ({
  hookSpecificOutput: {
    hookEventName: event,
    ...(checkKind ? { checkKind } : {}),
    additionalContext: message,
  },
});

export function renderLeadPulse({ projectRoot, lastHumanAt, now = Date.now() } = {}) {
  if (!projectRoot || typeof projectRoot !== 'string') return '';
  let data;
  try {
    data = JSON.parse(fs.readFileSync(path.join(path.resolve(projectRoot), '.bgzflow', 'jobs.json'), 'utf8').replace(/^﻿/, ''));
  } catch {
    return '';
  }
  const parts = [];
  const priority = typeof data?.priority?.text === 'string' ? data.priority.text.replace(/\s+/g, ' ').trim() : '';
  if (priority) parts.push(`Priority: "${priority.slice(0, 160)}".`);
  const jobs = Array.isArray(data?.jobs) ? data.jobs : [];
  const building = jobs.filter(job => job?.stage === 'build').length;
  const review = jobs.filter(job => job?.stage === 'review').length;
  const counts = [building ? `${building} building` : '', review ? `${review} in review` : ''].filter(Boolean);
  if (counts.length) parts.push(`Jobs: ${counts.join(', ')}.`);
  const last = typeof lastHumanAt === 'string' ? Date.parse(lastHumanAt) : NaN;
  const away = now - last;
  if (Number.isFinite(last) && away >= 45 * 60 * 1000) {
    const total = Math.floor(away / 60000);
    const hours = Math.floor(total / 60);
    const label = hours ? `${hours}h ${total % 60}m` : `${total}m`;
    parts.push(`The founder was away ${label}: start your reply with what changed since then, in at most three short lines.`);
  }
  return parts.length ? `[Lead pulse: ${parts.join(' ')}]` : '';
}

export const NON_TRACKER_HTML = /(?:references?|moodboard|styleguide|wireframe|mockup|prototype|storybook|playground|preview|fixture|sample|example)[-_.]?.*\.html$/i;
export const ARCHIVE_TRACKER = /(?:-archive|_archive|\.archive)\.html$/i;
export const LIVE_TRACKER_NAME = /(?:tracker|dashboard|command|board|status|orchestrator).*\.html$/i;

/**
 * Safely read <projectRoot>/.bgzflow/board.json if present.
 */
export function readBoardConfig(projectRoot) {
  if (!projectRoot || typeof projectRoot !== 'string') return null;
  try {
    const boardPath = path.join(path.resolve(projectRoot), '.bgzflow', 'board.json');
    if (fs.existsSync(boardPath)) {
      return JSON.parse(fs.readFileSync(boardPath, 'utf8'));
    }
  } catch { /* fail-safe */ }
  return null;
}

/**
 * Count live trackers directly in projectRoot (excluding archives and non-tracker visual HTMLs).
 */
export function countExistingLiveTrackers(projectRoot) {
  if (!projectRoot || typeof projectRoot !== 'string') return 0;
  try {
    const dir = path.resolve(projectRoot);
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return 0;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    let count = 0;
    for (const ent of entries) {
      if (ent.isFile() || ent.isSymbolicLink()) {
        const name = ent.name;
        if (LIVE_TRACKER_NAME.test(name) && !ARCHIVE_TRACKER.test(name) && !NON_TRACKER_HTML.test(name)) {
          count++;
        }
      }
    }
    return count;
  } catch {
    return 0;
  }
}

/**
 * Check if a tracker HTML file is permitted.
 */
export function isAllowedTrackerFile(resolved, base, projectRoot, boardOverride = null) {
  const rel = projectRoot ? path.relative(projectRoot, resolved).split(path.sep).join('/') : '';
  const norm = resolved.split(path.sep).join('/');

  if (/(?:^|\/)(?:handover|ops|archive|backups?|scratch)(?:\/|$)/i.test(rel) || /(?:^|\/)(?:handover|ops|archive|backups?|scratch)(?:\/|$)/i.test(norm)) {
    return true;
  }
  if (ARCHIVE_TRACKER.test(base) || NON_TRACKER_HTML.test(base)) {
    return true;
  }
  if (base.toLowerCase() === 'tracker.html') {
    return true;
  }

  const board = boardOverride !== null ? boardOverride : readBoardConfig(projectRoot);
  if (board) {
    if (board.primaryTracker && typeof board.primaryTracker === 'string') {
      if (path.basename(board.primaryTracker).toLowerCase() === base.toLowerCase()) return true;
    }
    if (Array.isArray(board.companionTrackers)) {
      for (const ct of board.companionTrackers) {
        const ctName = typeof ct === 'string' ? path.basename(ct) : (ct?.file || ct?.path ? path.basename(ct.file || ct.path) : '');
        if (ctName && ctName.toLowerCase() === base.toLowerCase()) return true;
      }
    }
    return false;
  }

  // When no board.json exists yet: allow updating an existing legacy tracker or creating the first tracker
  if (fs.existsSync(resolved)) return true;
  if (countExistingLiveTrackers(projectRoot) === 0) return true;

  return false;
}

/**
 * Check if a file is a governance/coordination file.
 */
export function isGovernanceFile(resolved, base, projectRoot, boardOverride = null) {
  if (LIVE_TRACKER_NAME.test(base) || ARCHIVE_TRACKER.test(base) || base.toLowerCase() === 'tracker.html') {
    return isAllowedTrackerFile(resolved, base, projectRoot, boardOverride);
  }

  const rel = projectRoot ? path.relative(projectRoot, resolved).split(path.sep).join('/') : '';
  const isAtRootOrGovDir = !rel || !rel.includes('/') || /^(?:docs|runbooks|handover|ops|\.bgzflow|\.gemini|\.claude|\.codex)\//i.test(rel);

  const GOVERNANCE_MD = /^(?:readme|status|decisions|agents|claude|gemini|board|roadmap|changelog|contributing|architecture|cross[_-]chat|handoff.*|handover.*|.*[-_](?:board|tracker|plan|decisions|status))\.md$/i;
  if (GOVERNANCE_MD.test(base) && isAtRootOrGovDir) return true;

  const board = boardOverride !== null ? boardOverride : readBoardConfig(projectRoot);
  if (board) {
    const matchEntry = (entry) => {
      if (!entry) return false;
      const targetStr = typeof entry === 'string' ? entry : (entry.file || entry.path || entry.board || '');
      if (!targetStr) return false;
      const normTarget = targetStr.split(/[\\/]/).join('/');
      if (normTarget.includes('/')) {
        return rel.toLowerCase() === normTarget.toLowerCase();
      }
      if (rel.includes('/')) {
        return false;
      }
      return base.toLowerCase() === normTarget.toLowerCase();
    };

    if (Array.isArray(board.governanceFiles)) {
      for (const gf of board.governanceFiles) {
        if (matchEntry(gf)) return true;
      }
    }
    if (board.markdownBridge) {
      const mb = board.markdownBridge;
      if (typeof mb === 'string') {
        if (matchEntry(mb)) return true;
      } else if (Array.isArray(mb)) {
        for (const item of mb) {
          if (matchEntry(item)) return true;
        }
      } else if (typeof mb === 'object') {
        for (const val of Object.values(mb)) {
          if (matchEntry(val)) return true;
        }
      }
    }
    if (Array.isArray(board.companionTrackers)) {
      for (const ct of board.companionTrackers) {
        if (matchEntry(ct)) return true;
      }
    }
  }

  return false;
}

function messageText(msg) {
  if (typeof msg === 'string') return msg;
  if (!msg || typeof msg !== 'object') return '';
  if (typeof msg.message === 'string') return msg.message;
  if (typeof msg.text === 'string') return msg.text;
  if (typeof msg.content === 'string') return msg.content;
  if (Array.isArray(msg.content)) {
    return msg.content.map(b => (typeof b === 'string' ? b : b?.text || '')).join('\n');
  }
  return '';
}

function toolArguments(input) {
  const raw = input.tool_input ?? input.toolInput ?? input.toolCall?.args ?? input.toolCall?.arguments ?? {};
  if (typeof raw === 'string' && raw.trimStart().startsWith('{')) {
    try { return JSON.parse(raw); } catch { return raw; }
  }
  return raw;
}

function patchActions(text) {
  if (typeof text !== 'string') return null;
  const lines = text.trim().replaceAll('\r\n', '\n').split('\n');
  if (lines[0]?.trim() !== '*** Begin Patch') return null;
  const actions = [];
  let current = null, ended = false;
  for (let index = 1; index < lines.length; index++) {
    const line = lines[index];
    if (line === '*** End Patch') { ended = true; break; }
    const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);
    if (header) {
      current = { path: header[2], savedPath: header[1] === 'Delete' ? null : header[2], content: [] };
      actions.push(current);
      continue;
    }
    if (line.startsWith('*** Move to: ')) {
      if (!current || current.savedPath === null) return null;
      current.savedPath = line.slice('*** Move to: '.length);
      continue;
    }
    if (current && line.startsWith('+')) current.content.push(line.slice(1));
  }
  return ended && actions.length ? actions : null;
}

function extractFileActions(tool, args) {
  if (/(?:^|[.:]|__)apply_patch$/i.test(tool)) {
    return patchActions(typeof args === 'string' ? args : args?.input ?? args?.patch);
  }
  if (!/(?:^|[.:]|__)(?:Write|Edit|MultiEdit|write_file|write_to_file|edit_file|replace_file_content|multi_replace_file_content)$/i.test(tool)) {
    return null;
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;

  const file = args.file_path ?? args.filePath ?? args.path ?? args.Path ?? args.TargetFile ?? args.targetFile ?? args.file;
  const chunks = Array.isArray(args.ReplacementChunks)
    ? args.ReplacementChunks.map(c => (typeof c === 'string' ? c : (c?.ReplacementContent ?? c?.replacement_content ?? c?.new_string ?? ''))).join('\n')
    : null;
  const content = args.content ?? args.Content ?? args.code_content ?? args.CodeContent ?? args.new_string ?? args.new_text ?? args.replacement ?? args.Replacement ?? args.replacement_content ?? args.ReplacementContent ?? chunks ?? (Array.isArray(args.edits) ? args.edits.map(e => e?.new_string ?? e?.new_text ?? '').join('\n') : '');

  return typeof file === 'string' ? [{ path: file, savedPath: file, content: [content] }] : null;
}

function hasUnrenderedHtmlTemplate(html) {
  if (typeof html !== 'string') return false;

  // Check script blocks for .innerHTML or .outerHTML assignments with single or double quotes containing ${...}
  const scriptMatches = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
  for (const match of scriptMatches) {
    const scriptContent = match[1];
    if (/\.innerHTML\s*\+?=\s*(?:"(?:[^"\\\r\n]|\\.)*\$\{[^}\r\n]+\}|'(?:[^'\\\r\n]|\\.)*\$\{[^}\r\n]+\})/i.test(scriptContent)) {
      return true;
    }
    if (/\.outerHTML\s*\+?=\s*(?:"(?:[^"\\\r\n]|\\.)*\$\{[^}\r\n]+\}|'(?:[^'\\\r\n]|\\.)*\$\{[^}\r\n]+\})/i.test(scriptContent)) {
      return true;
    }
  }

  // Strip script and style blocks before checking HTML markup
  const stripped = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');

  if (/<h[1-6][^>]*>\s*\$\{/i.test(stripped)) return true;
  return /\$\{[a-zA-Z0-9_$.()\[\]\s+-]+\}/.test(stripped);
}

/**
 * Split shell command into distinct execution segments respecting quotes and escapes.
 */
function splitShellSegments(command) {
  if (typeof command !== 'string') return [];
  const segments = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === '\n' || ch === '\r' || ch === ';') {
        if (current.trim()) segments.push(current.trim());
        current = '';
        continue;
      }
      if (ch === '&' && command[i + 1] === '&') {
        if (current.trim()) segments.push(current.trim());
        current = '';
        i++;
        continue;
      }
      if (ch === '|' && command[i + 1] === '|') {
        if (current.trim()) segments.push(current.trim());
        current = '';
        i++;
        continue;
      }
      if (ch === '|' && command[i + 1] !== '|') {
        if (current.trim()) segments.push(current.trim());
        current = '';
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) segments.push(current.trim());
  return segments;
}

function sliceBeforeNextTopHeading(text) {
  const lines = text.split(/\r?\n/);
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence;
    } else if (!inFence && /^#\s*(?:Previous Session Summary|Subagents|Conversation Logs|[A-Z][a-zA-Z\s]+)\b/i.test(line)) {
      return lines.slice(0, i).join('\n');
    }
  }
  return text;
}

function parseNumberedUserRequestsSection(sectionText) {
  const lines = sectionText.split(/\r?\n/);
  const lineInfo = [];
  let inFence = false;
  let baseIndent = Infinity;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence;
      lineInfo.push({ line, inFence: true, indent: 0, num: null, body: '' });
      continue;
    }
    if (!inFence) {
      const m = /^(\s*)(\d+)\.\s+(.*)$/.exec(line);
      if (m) {
        const indent = m[1].length;
        if (indent < baseIndent) baseIndent = indent;
        lineInfo.push({ line, inFence: false, indent, num: Number(m[2]), body: m[3] });
        continue;
      }
    }
    lineInfo.push({ line, inFence, indent: 0, num: null, body: '' });
  }

  if (!Number.isFinite(baseIndent)) return [];

  const markers = [];
  for (let i = 0; i < lineInfo.length; i++) {
    if (!lineInfo[i].inFence && lineInfo[i].num !== null && lineInfo[i].indent === baseIndent) {
      markers.push({ lineIdx: i, num: lineInfo[i].num });
    }
  }
  const markerIndexByLine = new Map(markers.map((m, idx) => [m.lineIdx, idx]));

  const items = [];
  let currentItem = null;
  let expected = 1;
  let inSublist = false;
  let subNext = 1;

  for (let i = 0; i < lineInfo.length; i++) {
    const info = lineInfo[i];
    const mi = markerIndexByLine.get(i);
    if (mi !== undefined) {
      const num = info.num;
      let startsNewOuter = false;

      if (currentItem === null && num === 1) {
        startsNewOuter = true;
      } else if (currentItem !== null && !inSublist) {
        if (num === expected) {
          startsNewOuter = true;
        } else if (num === 1) {
          inSublist = true;
          subNext = 2;
        }
      } else if (currentItem !== null && inSublist) {
        const hasLaterExpected = markers.slice(mi + 1).some(m => m.num === expected);
        if (num === expected && !(num === subNext && hasLaterExpected)) {
          startsNewOuter = true;
          inSublist = false;
        } else if (num === subNext) {
          subNext++;
        } else if (num === 1) {
          subNext = 2;
        }
      }

      if (startsNewOuter) {
        if (currentItem !== null) {
          const trimmed = currentItem.trim();
          if (trimmed) items.push(trimmed);
        }
        currentItem = info.body;
        expected = num + 1;
      } else if (currentItem !== null) {
        currentItem += '\n' + info.line.trim();
      }
    } else if (currentItem !== null) {
      if (info.line.trim()) {
        currentItem += '\n' + info.line.trim();
      }
    }
  }

  if (currentItem !== null) {
    const trimmed = currentItem.trim();
    if (trimmed) items.push(trimmed);
  }
  return items;
}

/**
 * Extract numbered user requests from a compaction <CONTEXT_SUMMARY>, Antigravity CHECKPOINT, or <compacted_user_requests> block.
 * CRITICAL SECURITY INVARIANT: NEVER scans '# Previous Session Summary:' so agent prose cannot spoof activation.
 */
export function extractCompactedUserRequests(text) {
  if (typeof text !== 'string') return [];

  const hasContextSummary = /<CONTEXT_SUMMARY>/i.test(text);

  // 1. If <CONTEXT_SUMMARY> is present, ONLY extract # User Requests from it
  if (hasContextSummary) {
    const summaryMatch = /<CONTEXT_SUMMARY>([\s\S]*?)<\/CONTEXT_SUMMARY>/i.exec(text);
    if (!summaryMatch) return [];
    const inner = summaryMatch[1];
    const userReqMatch = /^#\s*User\s+Requests\b/mi.exec(inner);
    if (!userReqMatch) return [];
    const fromUserReq = inner.slice(userReqMatch.index + userReqMatch[0].length);
    return parseNumberedUserRequestsSection(sliceBeforeNextTopHeading(fromUserReq));
  }

  // 2. Antigravity native compaction checkpoint: "# Resuming from a compaction" -> "# User Requests"
  const resumingMatch = /^#\s*Resuming\s+from\s+a\s+compaction\b/mi.exec(text);
  if (resumingMatch) {
    const afterResuming = text.slice(resumingMatch.index + resumingMatch[0].length);
    const userReqMatch = /^#\s*User\s+Requests\b/mi.exec(afterResuming);
    if (!userReqMatch) return [];
    const fromUserReq = afterResuming.slice(userReqMatch.index + userReqMatch[0].length);
    return parseNumberedUserRequestsSection(sliceBeforeNextTopHeading(fromUserReq));
  }

  // 3. Only if neither <CONTEXT_SUMMARY> nor # Resuming from a compaction is present:
  // Strip any '# Previous Session Summary:' section first
  const strippedText = text.replace(/#\s*Previous\s+Session\s+Summary\b[\s\S]*?(?=\n#\s*[A-Z]|$)/gi, '');
  const genericMatch = /<compacted_user_requests>([\s\S]*?)<\/compacted_user_requests>/i.exec(strippedText);
  if (genericMatch) {
    const inner = genericMatch[1];
    if (/^\s*1\.\s+/m.test(inner)) {
      const numbered = parseNumberedUserRequestsSection(inner);
      if (numbered.length > 0) return numbered;
    }
    const lines = inner.split(/\r?\n/);
    const items = [];
    let current = null;
    for (const line of lines) {
      const m = /^\s*(?:\d+\.\s+|-|\*)\s*(.*)$/.exec(line);
      if (m) {
        if (current !== null) {
          const t = current.trim();
          if (t) items.push(t);
        }
        current = m[1];
      } else if (current !== null) {
        if (line.trim()) current += '\n' + line.trim();
      }
    }
    if (current !== null) {
      const t = current.trim();
      if (t) items.push(t);
    }
    if (items.length > 0) return items;
  }

  return [];
}

const SLASH_ORCH_DIRECTIVE_RE = /(?:^|[\s("'>])(?:[/$](?:bg-)?orchestrator)(?![\w./-]|\s*=)/i;
const ORCH_NEGATION_RE = /\b(?:don't|do\s+not|did\s+not|didn't|never|not|stop\s+using|without|disable|skip|avoid|no\s+need\s+(?:to\s+use|for))\b/i;

/**
 * Detect orchestrator directive in prompt text.
 * Returns 'activate' | 'deactivate' | 'none'.
 */
export function detectOrchestratorDirective(prompt = '', { env = process.env } = {}) {
  if (env?.BGZFLOW_WORKER === '1' || env?.BGZFLOW_ROLE === 'worker') return 'none';
  if (typeof prompt !== 'string' || !prompt.trim()) return 'none';

  let text = prompt
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"');

  // Strip code blocks, inline code, blockquotes, and http(s) URLs
  text = text.replace(/```[\s\S]*?```/g, ' ').replace(/~~~[\s\S]*?~~~/g, ' ');
  text = text.replace(/`[^`\r\n]+`/g, ' ');
  text = text.replace(/^\s*>.*$/gm, ' ');
  text = text.replace(/https?:\/\/[^\s"'<>)]+/gi, ' ');

  // Strip multi-word quoted spans (handling internal contractions like you're)
  text = text.replace(/"[^"\r\n]+\s+[^"\r\n]+"/g, ' ');
  text = text.replace(/(^|[\s(])'(?:[^'\r\n]|(?<=[a-z0-9])'(?=[a-z]))+\s+(?:[^'\r\n]|(?<=[a-z0-9])'(?=[a-z]))+'(?=$|[\s.,!?;:)])/gi, '$1 ');

  // Split into sentence/line clauses (preserve dots inside paths/extensions like /bg-orchestrator.md)
  const clauses = text.split(/[.!?]+(?=\s|$)|[;\r\n]+/);
  const metaRegex = /\b(?:if\s+i\s+(?:say|tell|type|write|ask|use|run|enable|mention)|when\s+i\s+(?:say|tell|type|write|use|run|enable|mention)|will\s+(?:this|that|it|saying|telling)\b|does\s+(?:this|that|it|saying|telling)\b|would\s+(?:saying|telling|this|that)\b|can\s+you\s+(?:clarify|explain|tell\s+me)\s+(?:whether|if)\b|did\s+(?:anyone|someone|i|you)\s+say\b|what\s+if\b|whether\s+(?:you|you're|youre)\b|what\s+(?:should|is|does)|should\s+(?:an?|the)\s+orchestrator|how\s+(?:does|should)\s+(?:an?|the)\s+orchestrator)\b/i;

  const deactivationRegex = /(?:\b(?:exit|leave|stop|disable|turn\s+off)\s+(?:orchestrator|lead)(?:\s+mode)?\b|\b(?:stop\s+being|you(?:'re|\s+are)\s+(?:no\s+longer|not))\s+(?:the\s+|an\s+)?(?:[a-z0-9_-]+\s+)?(?:orchestrator|lead)\b)/i;

  const activationPatterns = [
    /\b(?:you're|you\s+are|youre|your|ur)\s+(?:now\s+)?(?:the\s+|an\s+)?orchestrator\b/i,
    /\b(?:you're|you\s+are|youre|ur)\s+(?:now\s+)?(?:the\s+)?(?:[a-z0-9_-]+\s+)?lead\b/i,
    /\byour\s+(?:now\s+)?the\s+(?:[a-z0-9_-]+\s+)?lead\b/i,
    /\b(?:take|taking)\s+over\s+as\s+(?:the\s+)?(?:[a-z0-9_-]+\s+){0,6}(?:lead|orchestrator)\b/i,
    /\b(?:act|work|operate|run|behave|serve)\s+as\s+(?:the\s+|an\s+)?orchestrator\b/i,
    /\bbe\s+(?:the\s+|an\s+)?orchestrator\b/i,
    /\b(?:in|into|enter|enable|use|switch\s+to|turn\s+on|activate)\s+orchestrator\s+mode\b/i,
    /^\s*orchestrator\s+mode\s*$/i,
  ];

  let finalDirective = 'none';

  for (const clause of clauses) {
    const trimmed = clause.trim();
    if (!trimmed) continue;
    if (metaRegex.test(trimmed)) continue;

    if (deactivationRegex.test(trimmed)) {
      finalDirective = 'deactivate';
      continue;
    }

    const subClauses = trimmed.split(/,/);
    for (const sub of subClauses) {
      const subTrimmed = sub.trim();
      if (!subTrimmed) continue;

      const slashMatch = SLASH_ORCH_DIRECTIVE_RE.exec(subTrimmed);
      if (slashMatch) {
        const before = subTrimmed.slice(0, slashMatch.index);
        if (!ORCH_NEGATION_RE.test(before)) {
          finalDirective = 'activate';
        }
        continue;
      }

      for (const pattern of activationPatterns) {
        const patMatch = pattern.exec(subTrimmed);
        if (patMatch) {
          const before = subTrimmed.slice(0, patMatch.index);
          if (!ORCH_NEGATION_RE.test(before)) {
            finalDirective = 'activate';
          }
          break;
        }
      }
    }
  }

  return finalDirective;
}

/**
 * Scan history messages in order, folding 'activate' -> true and 'deactivate' -> false.
 */
export function inferOrchestratorFromHistory(messages = [], { env = process.env } = {}) {
  let enabled = false;
  if (!Array.isArray(messages)) return false;

  for (const msg of messages) {
    const text = messageText(msg);
    const directive = detectOrchestratorDirective(text, { env });
    if (directive === 'activate') {
      enabled = true;
    } else if (directive === 'deactivate') {
      enabled = false;
    }
  }

  return enabled;
}

/**
 * Detect lead code policy directive: 'hard-slices' | 'delegate-only' | 'none'.
 */
export function detectLeadCodePolicyDirective(prompt = '', { env = process.env } = {}) {
  if (env?.BGZFLOW_WORKER === '1' || env?.BGZFLOW_ROLE === 'worker') return 'none';
  if (typeof prompt !== 'string' || !prompt.trim()) return 'none';

  let text = prompt
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"');

  // Strip code blocks, inline code, and blockquotes
  text = text.replace(/```[\s\S]*?```/g, ' ').replace(/~~~[\s\S]*?~~~/g, ' ');
  text = text.replace(/`[^`\r\n]+`/g, ' ');
  text = text.replace(/^\s*>.*$/gm, ' ');

  // Strip multi-word quoted spans
  text = text.replace(/"[^"\r\n]+\s+[^"\r\n]+"/g, ' ');
  text = text.replace(/(^|[\s(])'(?:[^'\r\n]|(?<=[a-z0-9])'(?=[a-z]))+\s+(?:[^'\r\n]|(?<=[a-z0-9])'(?=[a-z]))+'(?=$|[\s.,!?;:)])/gi, '$1 ');

  const clauses = text.split(/[.!?;\r\n]+/);
  const metaRegex = /\b(?:if\s+i\s+(?:say|tell|type|write|ask)|when\s+i\s+(?:say|tell|type|write)|will\s+(?:this|that|it|saying|telling)\b|does\s+(?:this|that|it|saying|telling)\b|would\s+(?:saying|telling|this|that)\b|can\s+you\s+(?:clarify|explain|tell\s+me)\s+(?:whether|if)\b|did\s+(?:anyone|someone|i|you)\s+say\b|what\s+if\b|whether\s+(?:you|you're|youre)\b|what\s+(?:should|is|does))\b/i;

  const hardSliceRegex = /\b(?:you\s+can\s+build\s+too\s+for\s+the\s+harder\s+things|build\s+(?:the\s+)?hard(?:est|er)\s+pieces\s+directly|allow\s+lead\s+hard\s+slices|hybrid\s+orchestrator(?:\s+mode)?)\b/i;
  const delegateOnlyRegex = /\b(?:strict\s+delegation\s+only|delegate\s+all\s+code|no\s+direct\s+lead\s+coding|disallow\s+lead\s+hard\s+slices)\b/i;

  for (const clause of clauses) {
    const trimmed = clause.trim();
    if (!trimmed) continue;
    if (metaRegex.test(trimmed)) continue;
    if (hardSliceRegex.test(trimmed)) return 'hard-slices';
    if (delegateOnlyRegex.test(trimmed)) return 'delegate-only';
  }

  return 'none';
}

/**
 * Infer lead code policy from history messages: 'delegate-only' | 'hard-slices'.
 */
export function inferLeadCodePolicyFromHistory(messages = [], { env = process.env } = {}) {
  let policy = 'delegate-only';
  if (!Array.isArray(messages)) return policy;

  for (const msg of messages) {
    const text = messageText(msg);
    const directive = detectLeadCodePolicyDirective(text, { env });
    if (directive === 'hard-slices') {
      policy = 'hard-slices';
    } else if (directive === 'delegate-only') {
      policy = 'delegate-only';
    }
  }

  return policy;
}

/**
 * Path to orchestrator-mode.json for the session/project.
 */
export function orchestratorStatePath(input = {}, options = {}) {
  const sessionId = String(
    input.session_id ||
    input.sessionId ||
    input.conversationId ||
    input.conversation_id ||
    options.sessionId ||
    options.session_id ||
    ''
  ).trim();

  let projectRoot = '';
  try {
    projectRoot = resolveProjectRoot(input, options) || '';
  } catch {
    projectRoot = '';
  }
  if (!projectRoot) {
    if (input.cwd) projectRoot = path.resolve(input.cwd);
    else if (options.projectRoot) projectRoot = path.resolve(options.projectRoot);
  }

  if (!sessionId || !projectRoot) return '';

  const storageRoot =
    options.storageRoot ||
    process.env.BGZFLOW_CONTINUITY_HOME ||
    path.join(os.homedir(), '.bgzflow', 'continuity');

  const projectKey = crypto.createHash('sha256').update(projectRoot).digest('hex');
  const sessionKey = crypto.createHash('sha256').update(sessionId).digest('hex');

  return path.join(storageRoot, projectKey, sessionKey, 'orchestrator-mode.json');
}

function normalizeCaptureMode(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { active: false, chunks: [] };
  }
  return {
    active: Boolean(raw.active),
    chunks: Array.isArray(raw.chunks) ? raw.chunks.filter(c => typeof c === 'string').slice(-50) : [],
    ...(typeof raw.updatedAt === 'string' ? { updatedAt: raw.updatedAt } : {}),
  };
}

function normalizeFounderGate(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return {
    pending: Boolean(raw.pending),
    codes: Array.isArray(raw.codes) ? raw.codes.filter(c => typeof c === 'string').slice(0, 20) : [],
    severity: typeof raw.severity === 'string' ? raw.severity : 'none',
    turnKey: typeof raw.turnKey === 'string' ? raw.turnKey : null,
    recordedAt: typeof raw.recordedAt === 'string' ? raw.recordedAt : null,
  };
}

/**
 * Fail-open state reader; never writes on read; prunes activeSubagents older than 30 min.
 */
export function readOrchestratorState(input = {}, options = {}) {
  const defaultState = {
    enabled: false,
    activeSubagents: [],
    lastCompactId: null,
    skillDelivered: false,
    leadCodePolicy: 'delegate-only',
    hardSliceGrant: null,
    founderGate: null,
    captureMode: { active: false, chunks: [] },
    lastCodeRequested: false,
    lastSymptomReported: false,
    activeStretchStartedAt: null,
    lastGateAttemptedTurnKey: null,
    historyReplayedAt: null,
    seenAdrIds: [],
    lastHumanAt: null,
    turnToolCount: 0,
    turnDelegated: false,
    workObservedThisTurn: false,
    lastTrackerGateTurnKey: null,
    lastWorkAt: null,
  };
  const statePath = orchestratorStatePath(input, options);
  if (!statePath || !fs.existsSync(statePath)) return defaultState;

  try {
    const raw = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    const enabled = Boolean(raw?.enabled);
    const rawSubagents = Array.isArray(raw?.activeSubagents) ? raw.activeSubagents : [];
    const cutoff = Date.now() - 30 * 60 * 1000;
    const activeSubagents = rawSubagents.filter(sub => {
      if (!sub || typeof sub !== 'object') return false;
      const atTime = sub.at ? new Date(sub.at).getTime() : 0;
      return atTime >= cutoff;
    });
    const leadCodePolicy = raw?.leadCodePolicy === 'hard-slices' ? 'hard-slices' : 'delegate-only';
    return {
      enabled,
      activeSubagents,
      lastCompactId: raw?.lastCompactId ?? null,
      skillDelivered: Boolean(raw?.skillDelivered),
      leadCodePolicy,
      hardSliceGrant: raw?.hardSliceGrant ?? null,
      ...(typeof raw?.activatedAt === 'string' ? { activatedAt: raw.activatedAt } : {}),
      ...(typeof raw?.deactivatedAt === 'string' ? { deactivatedAt: raw.deactivatedAt } : {}),
      founderGate: normalizeFounderGate(raw?.founderGate),
      captureMode: normalizeCaptureMode(raw?.captureMode),
      lastCodeRequested: Boolean(raw?.lastCodeRequested),
      lastSymptomReported: Boolean(raw?.lastSymptomReported),
      activeStretchStartedAt: typeof raw?.activeStretchStartedAt === 'string' ? raw.activeStretchStartedAt : null,
      lastGateAttemptedTurnKey: typeof raw?.lastGateAttemptedTurnKey === 'string' ? raw.lastGateAttemptedTurnKey : null,
      historyReplayedAt: typeof raw?.historyReplayedAt === 'string' ? raw.historyReplayedAt : null,
      seenAdrIds: normalizeSeenAdrIds(raw?.seenAdrIds),
      lastHumanAt: typeof raw?.lastHumanAt === 'string' ? raw.lastHumanAt : null,
      turnToolCount: Number.isInteger(raw?.turnToolCount) && raw.turnToolCount >= 0 ? raw.turnToolCount : 0,
      turnDelegated: Boolean(raw?.turnDelegated),
      workObservedThisTurn: Boolean(raw?.workObservedThisTurn),
      lastTrackerGateTurnKey: typeof raw?.lastTrackerGateTurnKey === 'string' ? raw.lastTrackerGateTurnKey : null,
      lastWorkAt: typeof raw?.lastWorkAt === 'string' ? raw.lastWorkAt : null,
    };
  } catch {
    return defaultState;
  }
}

/**
 * Write orchestrator state safely & atomically via writeOwnedFile.
 */
export function writeOrchestratorState(input = {}, patch = {}, options = {}) {
  const statePath = orchestratorStatePath(input, options);
  if (!statePath) return null;

  const current = readOrchestratorState(input, options);
  const next = {
    ...current,
    ...patch,
  };

  if (patch.leadCodePolicy !== undefined) {
    next.leadCodePolicy = patch.leadCodePolicy === 'hard-slices' ? 'hard-slices' : 'delegate-only';
  }
  if (patch.captureMode !== undefined) {
    next.captureMode = normalizeCaptureMode(patch.captureMode);
  }
  if (patch.founderGate !== undefined) {
    next.founderGate = patch.founderGate === null ? null : normalizeFounderGate(patch.founderGate);
  }
  if (patch.lastCodeRequested !== undefined) {
    next.lastCodeRequested = Boolean(patch.lastCodeRequested);
  }
  if (patch.turnToolCount !== undefined) {
    next.turnToolCount = Number.isInteger(patch.turnToolCount) && patch.turnToolCount >= 0 ? patch.turnToolCount : 0;
  }
  if (patch.turnDelegated !== undefined) {
    next.turnDelegated = Boolean(patch.turnDelegated);
  }
  if (patch.workObservedThisTurn !== undefined) {
    next.workObservedThisTurn = Boolean(patch.workObservedThisTurn);
  }
  if (patch.lastCompactId !== undefined && patch.lastCompactId !== current.lastCompactId && patch.seenAdrIds === undefined) {
    next.seenAdrIds = [];
  }
  next.seenAdrIds = normalizeSeenAdrIds(next.seenAdrIds);

  if (Array.isArray(next.activeSubagents)) {
    const cutoff = Date.now() - 30 * 60 * 1000;
    next.activeSubagents = next.activeSubagents.filter(sub => {
      if (!sub || typeof sub !== 'object') return false;
      const atTime = sub.at ? new Date(sub.at).getTime() : 0;
      return atTime >= cutoff;
    }).slice(-16);
  }

  const dir = path.dirname(statePath);
  fs.mkdirSync(dir, { recursive: true });
  writeOwnedFile(statePath, JSON.stringify(next, null, 2));
  return next;
}

function forEachJsonlLine(filePath, onRow) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const chunkSize = 256 * 1024;
    const buf = Buffer.allocUnsafe(chunkSize);
    let carry = Buffer.alloc(0);
    let bytesRead;
    let index = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, chunkSize, null)) > 0) {
      const slice = buf.subarray(0, bytesRead);
      const combined = carry.length ? Buffer.concat([carry, slice]) : slice;
      let start = 0;
      while (true) {
        const nl = combined.indexOf(0x0a, start);
        if (nl === -1) break;
        const line = combined.subarray(start, nl).toString('utf8').trim();
        if (line) {
          try { onRow(JSON.parse(line), index++); } catch { index++; }
        }
        start = nl + 1;
      }
      carry = start < combined.length ? Buffer.from(combined.subarray(start)) : Buffer.alloc(0);
    }
    if (carry.length) {
      const line = carry.toString('utf8').trim();
      if (line) {
        try { onRow(JSON.parse(line), index++); } catch { /* ignore malformed trailing line */ }
      }
    }
  } finally {
    fs.closeSync(fd);
  }
}

export function extractAgyUserPrompt(content) {
  if (typeof content !== 'string') return { text: '', unavailable: true };
  let prompt = content;
  if (prompt.startsWith('<USER_REQUEST>')) {
    const boundaries = [...prompt.matchAll(/<\/USER_REQUEST>\s*(?=<(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>|$)/g)];
    const boundary = boundaries.at(-1);
    if (!boundary) return { text: '', unavailable: true };
    prompt = prompt.slice('<USER_REQUEST>'.length, boundary.index).replace(/^\r?\n/, '').replace(/\r?\n$/, '');
  }
  return { text: prompt, unavailable: false };
}

export function isVerifiedCompactionRow(row) {
  if (!row || typeof row !== 'object' || row.source !== 'SYSTEM' || typeof row.content !== 'string') return false;
  if (row.type === 'CHECKPOINT') return true;
  if (['USER_INPUT', 'COMPACT_SUMMARY'].includes(row.type) && /^\s*<CONTEXT_SUMMARY>/i.test(row.content)) {
    return true;
  }
  return false;
}

export function computeDeterministicCompactId(row, fallbackIndex = 0) {
  const digest = crypto.createHash('sha256').update(String(row?.content || '')).digest('hex').slice(0, 12);
  const step = row?.step_index ?? row?.created_at ?? fallbackIndex;
  return `${row?.type || 'COMPACT'}:${step}:${digest}`;
}

function extractPlannerVisibleText(row) {
  if (!row || row.source !== 'MODEL' || row.type !== 'PLANNER_RESPONSE') return '';
  if (typeof row.content === 'string') return row.content;
  if (Array.isArray(row.content)) {
    return row.content
      .map(b => (typeof b === 'string' ? b : (b?.type === 'thinking' ? '' : b?.text || '')))
      .join('\n');
  }
  if (typeof row.response === 'string') return row.response;
  return '';
}

/**
 * Stream-parse an Antigravity transcript (preferring transcript_full.jsonl beside transcript.jsonl),
 * ignoring malformed trailing lines and accepting compaction ONLY from verified SYSTEM rows.
 */
export function readAntigravityTranscriptRows(transcriptPath) {
  const empty = {
    file: '',
    rowCount: 0,
    userInputs: [],
    checkpoints: [],
    latestCompaction: null,
    latestUserInput: null,
    latestPlannerResponse: null,
  };
  if (typeof transcriptPath !== 'string' || !transcriptPath.trim()) return empty;

  let target = transcriptPath;
  if (path.basename(transcriptPath).toLowerCase() === 'transcript.jsonl') {
    const fullSibling = path.join(path.dirname(transcriptPath), 'transcript_full.jsonl');
    try {
      if (fs.existsSync(fullSibling) && fs.statSync(fullSibling).isFile()) {
        target = fullSibling;
      }
    } catch { /* fall back to transcriptPath */ }
  }

  try {
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return empty;
  } catch {
    return empty;
  }

  const userInputs = [];
  const checkpoints = [];
  let rowCount = 0;
  let latestPlannerResponse = null;

  try {
    forEachJsonlLine(target, (row, idx) => {
      rowCount++;
      if (!row || typeof row !== 'object') return;

      if (isVerifiedCompactionRow(row)) {
        checkpoints.push({
          index: idx,
          stepIndex: row.step_index ?? idx,
          createdAt: row.created_at ?? null,
          type: row.type,
          compactId: computeDeterministicCompactId(row, idx),
          userRequests: extractCompactedUserRequests(row.content),
        });
      }

      if (row.source === 'USER_EXPLICIT' && row.type === 'USER_INPUT' && typeof row.content === 'string') {
        const extracted = extractAgyUserPrompt(row.content);
        userInputs.push({
          index: idx,
          stepIndex: row.step_index ?? idx,
          createdAt: row.created_at ?? null,
          text: extracted.text,
          unavailable: extracted.unavailable,
          truncated: Boolean(row.truncated_fields && Object.keys(row.truncated_fields).length),
        });
        latestPlannerResponse = null;
      } else if (row.source === 'MODEL' && row.type === 'PLANNER_RESPONSE') {
        const visible = extractPlannerVisibleText(row);
        if (visible && visible.trim()) {
          latestPlannerResponse = {
            index: idx,
            stepIndex: row.step_index ?? idx,
            createdAt: row.created_at ?? null,
            text: visible,
          };
        }
      }
    });
  } catch {
    return empty;
  }

  return {
    file: target,
    rowCount,
    userInputs,
    checkpoints,
    latestCompaction: checkpoints.at(-1) || null,
    latestUserInput: userInputs.at(-1) || null,
    latestPlannerResponse,
  };
}

/**
 * Replay human user inputs in chronological order to compute orchestrator state,
 * preserving leadCodePolicy / hardSliceGrant across >10K-event histories.
 */
export function replayUserInputsToState(userInputs = [], baseState = {}, options = {}) {
  const env = options.env || process.env;
  let enabled = Boolean(baseState?.enabled);
  let leadCodePolicy = baseState?.leadCodePolicy === 'hard-slices' ? 'hard-slices' : 'delegate-only';
  let hardSliceGrant = baseState?.hardSliceGrant ?? null;
  let lastCodeRequested = Boolean(baseState?.lastCodeRequested);
  let captureMode = normalizeCaptureMode(baseState?.captureMode);
  let activatedAt = baseState?.activatedAt ?? null;
  let deactivatedAt = baseState?.deactivatedAt ?? null;

  if (Array.isArray(userInputs)) {
    for (const item of userInputs) {
      if (item && item.unavailable) continue;
      const text = typeof item === 'string'
        ? item
        : (item?.text ?? item?.prompt ?? item?.message ?? (typeof item?.content === 'string' ? item.content : ''));
      if (typeof text !== 'string' || !text.trim()) continue;
      const at = (item && typeof item === 'object' && typeof item.createdAt === 'string') ? item.createdAt : new Date().toISOString();

      const directive = detectOrchestratorDirective(text, { env });
      if (directive === 'activate') {
        enabled = true;
        activatedAt = at;
      } else if (directive === 'deactivate') {
        enabled = false;
        deactivatedAt = at;
      }

      const policy = detectLeadCodePolicyDirective(text, { env });
      if (policy === 'hard-slices') {
        leadCodePolicy = 'hard-slices';
        hardSliceGrant = { granted: true, at, excerpt: text.trim().slice(0, 160) };
      } else if (policy === 'delegate-only') {
        leadCodePolicy = 'delegate-only';
        hardSliceGrant = null;
      }

      const ctrl = detectCaptureControl(text, captureMode);
      captureMode = ctrl.nextState;
      if (ctrl.action !== 'enter' && ctrl.action !== 'append') {
        lastCodeRequested = isFounderCodeRequest(text, lastCodeRequested);
      }
    }
  }

  return {
    ...baseState,
    enabled,
    leadCodePolicy,
    hardSliceGrant,
    lastCodeRequested,
    captureMode,
    ...(activatedAt ? { activatedAt } : {}),
    ...(deactivatedAt ? { deactivatedAt } : {}),
    historyReplayedAt: new Date().toISOString(),
  };
}

/**
 * Seed orchestrator-mode.json from all human USER_INPUT rows in a transcript.
 */
export function replayTranscriptIntoState(transcriptPath, projectRoot, sessionId, options = {}) {
  const parsed = readAntigravityTranscriptRows(transcriptPath);
  const input = { session_id: sessionId, cwd: projectRoot };
  const baseState = readOrchestratorState(input, options);
  const prompts = parsed.userInputs.length > 0
    ? parsed.userInputs
    : (parsed.latestCompaction?.userRequests || []);

  const replayed = replayUserInputsToState(prompts, baseState, options);
  const patch = {
    ...replayed,
    ...(parsed.latestCompaction?.compactId && !baseState.lastCompactId
      ? { lastCompactId: parsed.latestCompaction.compactId }
      : {}),
  };
  return writeOrchestratorState(input, patch, options) || patch;
}

/**
 * Update subagent lifecycle: append on SubagentStart, remove on SubagentStop.
 */
export function updateSubagentLifecycle(input = {}, options = {}) {
  const event = String(input.hook_event_name || input.hookEventName || input.event || input.type || '');
  const subagentId = String(
    input.subagent_id ||
    input.subagentId ||
    input.agent_id ||
    input.agentId ||
    input.tool_input?.subagent_id ||
    input.toolInput?.subagent_id ||
    input.tool_input?.agent_id ||
    input.toolInput?.agent_id ||
    ''
  ).trim();

  if (!subagentId) return readOrchestratorState(input, options);

  const current = readOrchestratorState(input, options);
  let active = [...current.activeSubagents];

  if (/SubagentStart/i.test(event) || event === 'start') {
    active = active.filter(s => s.id !== subagentId);
    active.push({ id: subagentId, at: new Date().toISOString() });
    active = active.slice(-16);
    return writeOrchestratorState(input, { activeSubagents: active }, options) || { ...current, activeSubagents: active };
  } else if (/SubagentStop/i.test(event) || event === 'stop') {
    active = active.filter(s => s.id !== subagentId);
    return writeOrchestratorState(input, { activeSubagents: active }, options) || { ...current, activeSubagents: active };
  }

  return current;
}

/**
 * Check if the current invocation is a worker subagent.
 */
export function isWorkerInvocation(input = {}, state = {}, env = process.env) {
  if (env?.BGZFLOW_WORKER === '1' || env?.BGZFLOW_ROLE === 'worker') return true;
  if (Boolean(input.agent_id || input.agentId || input.subagent_id || input.subagentId || input.parent_session_id || input.parentSessionId)) return true;
  if (Array.isArray(state?.activeSubagents) && state.activeSubagents.length > 0) {
    const candidateId = input.agent_id || input.agentId || input.subagent_id || input.subagentId || input.conversationId || input.conversation_id || '';
    if (candidateId && state.activeSubagents.some(item => item?.id && item.id === candidateId)) return true;
  }
  return false;
}

/**
 * Render orchestrator context: full markdown or compact operational reminder (< 380 chars).
 */
export function renderOrchestratorContext({ pluginRoot, projectRoot, full = true } = {}) {
  const defaultPluginRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
  const root = pluginRoot ? path.resolve(pluginRoot) : defaultPluginRoot;
  const bgzCli = path.join(root, 'tools', 'foundation', 'bgz.mjs');

  if (full === true) {
    let skillPath = path.join(root, 'skills', 'bg-orchestrator', 'SKILL.md');
    if (!fs.existsSync(skillPath)) {
      skillPath = path.resolve(fileURLToPath(new URL('../../skills/bg-orchestrator/SKILL.md', import.meta.url)));
    }
    let body = fs.readFileSync(skillPath, 'utf8');
    body = body.replaceAll('{{BGZ_CLI}}', bgzCli);

    let boardSummary = '';
    if (projectRoot) {
      const boardPath = path.join(path.resolve(projectRoot), '.bgzflow', 'board.json');
      if (fs.existsSync(boardPath)) {
        try {
          const board = JSON.parse(fs.readFileSync(boardPath, 'utf8'));
          if (Array.isArray(board.tasks) || Array.isArray(board)) {
            const tasks = Array.isArray(board.tasks) ? board.tasks : board;
            const open = tasks.filter(t => t.status !== 'done' && t.status !== 'completed').length;
            boardSummary = `\n\n[Active Board: ${tasks.length} tasks (${open} open)]`;
          } else {
            const decisions = Array.isArray(board.decisions) ? board.decisions.length : 0;
            const waiting = Array.isArray(board.readyToSwitchOn) ? board.readyToSwitchOn.length : 0;
            const live = Array.isArray(board.liveAndWatch) ? board.liveAndWatch.length : 0;
            const running = Array.isArray(board.workers) ? board.workers.filter(w => w?.state === 'run' || w?.state === 'running').length : 0;
            boardSummary = `\n\n[Active Board: ${decisions} decisions, ${waiting} waiting switch-on, ${live} live, ${running} workers running]`;
          }
        } catch {
          boardSummary = '\n\n[Active Board: present]';
        }
      }
    }
    let adrSummary = '';
    if (projectRoot) {
      try {
        const summary = renderStartupAdrSummary(path.resolve(projectRoot), { maxChars: 1400 });
        if (summary) adrSummary = '\n\n' + summary;
      } catch { /* fail-open */ }
    }
    let trackerLine = '';
    if (projectRoot) {
      try {
        const tracker = resolveCanonicalTracker(projectRoot);
        if (tracker.hasBoard || tracker.exists) trackerLine = `\n\n[Canonical Tracker Link: ${tracker.markdownLink}]`;
      } catch { /* fail-open */ }
    }
    return body + boardSummary + adrSummary + trackerLine;
  }

  let compactTracker = '';
  if (projectRoot) {
    try {
      const tracker = resolveCanonicalTracker(projectRoot);
      if (tracker.hasBoard || tracker.exists) compactTracker = ` Tracker: ${tracker.markdownLink}`;
    } catch { /* fail-open */ }
  }
  return `[Orchestrator active: Delegate code changes to workers and keep one shared board. Verify every slice with real proof. Log safe reversible defaults. Bring one consequential choice with the real app behaviour and evidence.${compactTracker}]`;
}

/**
 * Render a <400-char plain-English recency tail overriding default technical formatting.
 */
export function renderFounderPlainEnglishTail({ correctionPending = null, captureState = null, orchestratorEnabled = false } = {}) {
  const parts = [
    'Reply rule (overrides formatting defaults): Write short everyday sentences under 20 words. Teaching may show one labelled evidence block (8 lines max) and its cited filenames. Keep raw paths, logs, flags and long dashes out unless asked.',
  ];
  if (orchestratorEnabled) {
    parts.push('When work happened, include the clickable [Open Project Tracker](file:///...) link.');
  }
  if (captureState?.active) {
    parts.push('Capture pause is active: reply Ready, keep going until the user says go.');
  }
  if (correctionPending && (correctionPending === true || correctionPending.pending)) {
    const line = typeof correctionPending === 'object'
      ? buildFounderCorrectionLine({ ok: false, codes: correctionPending.codes || [] })
      : '';
    parts.push(line || 'Previous reply included technical jargon. Restate clearly in short plain sentences.');
  }
  const combined = parts.join(' ');
  return combined.length < 400 ? combined : combined.slice(0, 396).trimEnd() + '...';
}

/**
 * Determine effective lead code policy: 'hard-slices' | 'delegate-only'.
 */
function getEffectivePolicy(state, projectRoot) {
  if (state?.leadCodePolicy === 'hard-slices') return 'hard-slices';
  if (projectRoot) {
    try {
      const boardPath = path.join(projectRoot, '.bgzflow', 'board.json');
      if (fs.existsSync(boardPath)) {
        const board = JSON.parse(fs.readFileSync(boardPath, 'utf8'));
        if (board?.leadCodePolicy === 'hard-slices') return 'hard-slices';
      }
    } catch { /* fail-safe */ }
  }
  return 'delegate-only';
}

/**
 * Design-record reminder after a saved edit. Context only (never denies), once per record per
 * session, for lead and worker invocations alike. Returns a hook output or null.
 */
function adrPostToolContext(input, options, env) {
  try {
    const event = input.hook_event_name || input.hookEventName || input.event || '';
    if (event !== 'PostToolUse') return null;
    const tool = input.tool_name || input.toolName || input.toolCall?.name || '';
    const actions = options.actions || extractFileActions(tool, toolArguments(input));
    if (!Array.isArray(actions) || actions.length === 0) return null;
    if (!options.state && !orchestratorStatePath(input, options)) return null;

    let projectRoot = '';
    try { projectRoot = resolveProjectRoot(input, options) || ''; } catch { projectRoot = ''; }
    if (!projectRoot) {
      if (input.cwd) projectRoot = path.resolve(input.cwd);
      else if (options.projectRoot) projectRoot = path.resolve(options.projectRoot);
      else projectRoot = process.cwd();
    }
    let canonProject = projectRoot;
    try { canonProject = fs.realpathSync.native(projectRoot); } catch { /* ignore */ }

    const edited = [];
    for (const action of actions) {
      const file = action.savedPath || action.path;
      if (!file) continue;
      const resolved = path.isAbsolute(file) ? path.resolve(file) : path.resolve(input.cwd || projectRoot, file);
      let canon = resolved;
      try { canon = fs.realpathSync.native(resolved); } catch { /* ignore */ }
      const rel = path.relative(canonProject, canon).split(path.sep).join('/');
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
      if (rel === '.bgzflow' || rel.startsWith('.bgzflow/')) continue;
      if (isGovernanceFile(resolved, path.basename(resolved), projectRoot)) continue;
      edited.push(rel);
    }
    if (!edited.length) return null;

    const state = options.state || readOrchestratorState(input, options);
    const seen = normalizeSeenAdrIds(state?.seenAdrIds);
    const reminder = renderPathEditAdrReminder(canonProject, edited, { seenIds: seen });
    if (!reminder.text) return null;
    writeOrchestratorState(input, { seenAdrIds: [...seen, ...reminder.matchedIds] }, options);
    return context('PostToolUse', reminder.text, 'orchestrator-adr-context');
  } catch {
    return null;
  }
}

/**
 * Synchronous PreToolUse and PostToolUse guard for orchestrator mode.
 */
export function inspectOrchestratorGuard(input = {}, options = {}) {
  const env = options.env || process.env;
  const adrContext = adrPostToolContext(input, options, env);
  if (adrContext) return adrContext;
  if (env.BGZFLOW_ORCHESTRATOR_ALLOW_DIRECT_EDIT === '1') return {};

  const state = options.state || readOrchestratorState(input, options);
  if (!state?.enabled) return {};

  if (isWorkerInvocation(input, state, env)) return {};

  const event = input.hook_event_name || input.hookEventName || input.event || '';
  if (event !== 'PreToolUse' && event !== 'PostToolUse') return {};

  const tool = input.tool_name || input.toolName || input.toolCall?.name || '';
  const args = toolArguments(input);
  const actions = options.actions || extractFileActions(tool, args);

  const pluginRoot = options.pluginRoot || path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
  const bgzCli = path.join(pluginRoot, 'tools', 'foundation', 'bgz.mjs');

  let projectRoot = '';
  try {
    projectRoot = resolveProjectRoot(input, options) || '';
  } catch {
    projectRoot = '';
  }
  if (!projectRoot) {
    if (input.cwd) projectRoot = path.resolve(input.cwd);
    else if (options.projectRoot) projectRoot = path.resolve(options.projectRoot);
    else projectRoot = process.cwd();
  }

  const effectivePolicy = getEffectivePolicy(state, projectRoot);

  if (event === 'PreToolUse') {
    // 1. Raw recursive worktree deletion & shell product write check on command tools
    if (/(?:^|[.:]|__)(?:Bash|Shell|PowerShell|exec_command|run_command)$/i.test(tool)) {
      const command = String(args.command ?? args.cmd ?? args.CommandLine ?? args.command_line ?? '');
      const isRecursiveDelete = /(?:^|[;&|]\s*)(?:rm|rmdir|rd|del|erase|Remove-Item|rimraf)(?:\.exe)?\s+[^\r\n]*(?:-rf|-fr|-r\b|-Recurse\b|--recursive\b|\/s\b)/i.test(command);
      const hasWorktreeTarget = /(?:worktree|wt-)/i.test(command);
      const usesCleanup = /cleanup-worktree/i.test(command);

      if (isRecursiveDelete && hasWorktreeTarget && !usesCleanup) {
        return deny(`Orchestrator Mode: raw recursive deletion of worktree targets is unsafe and causes locked-folder freezes. Use: node "${bgzCli}" cleanup-worktree --target "<dir>" --background`);
      }

      if (effectivePolicy !== 'hard-slices') {
        const segments = splitShellSegments(command);
        for (const segment of segments) {
          const isBgz = /\bbgz\.mjs\s+(?:board|lint-orchestrator|dispatch|route-worker|cleanup-worktree|sweep-temp)\b/i.test(segment);
          if (isBgz) continue;

          // Check raw interpreter primitives before quote stripping
          const rawWritePrimitive = /\b(?:node|python|python3|ruby|perl|deno|bun)\b[^\r\n]*(?:writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|write_text|write_bytes|open\s*\([^)]*['"][wa])/i.test(segment);

          // Check shell redirections / cmdlets on quote-masked text
          let cleanSegment = segment
            .replace(/'[^']*'/g, ' ')
            .replace(/"[^"\\$`]*"/g, ' ');

          const shellWriteOp = (
            /\b(?:Set-Content|Add-Content|Out-File|sc\s|ac\s)\b/i.test(cleanSegment) ||
            /\bsed\s+-i(?:\b|['"])/i.test(cleanSegment) ||
            /\btee\s+(?:-a\s+)?["']?[^\s"'|;&>]+/i.test(cleanSegment) ||
            /(?:^|[^0-9&=-])>>?\s*["']?(?!\/dev\/null\b|\$null\b|nul\b|&\d\b)([^\s"';|&>]+)/i.test(cleanSegment)
          );

          if (rawWritePrimitive || shellWriteOp) {
            const targetsProductDir = /(?:^|[\s"'(/\\])(?:src|app|apps|packages|server|client|components|lib|ios|android|supabase|prisma|mobile|web|plugin|workers|functions|test|tests)[/\\]/i.test(segment);
            const targetsProductExt = /\.(?:tsx|jsx|ts|mjs|cjs|js|dart|swift|kt|kts|vue|svelte|py|rs|go|cs|java|rb|php)\b/i.test(segment);
            const targetsAllowedOnly = /(?:tracker|status|board|decisions|agents|claude|gemini|handoff|handover)[-_a-z0-9.]*\.(?:html|md|json)\b/i.test(segment) && !targetsProductDir && !targetsProductExt;
            const targetsExcludedDir = /(?:^|[\s"'(/\\])(?:\.bgzflow|handover|scratch|backups?|archive)[/\\]/i.test(segment);
            if ((targetsProductDir || targetsProductExt) && !targetsAllowedOnly && !targetsExcludedDir) {
              return deny(`Orchestrator Mode: lead cannot directly modify product source files via shell commands. Dispatch a worker slice via: node "${bgzCli}" dispatch --task "<task>" --cwd "<repo>".`);
            }
          }
        }
      }
    }

    // 2. File write/edit checks
    if (actions && Array.isArray(actions) && actions.length > 0) {
      for (const action of actions) {
        const targetFile = action.path || action.savedPath;
        if (!targetFile) continue;

        const resolved = path.isAbsolute(targetFile) ? path.resolve(targetFile) : path.resolve(input.cwd || projectRoot, targetFile);
        const base = path.basename(resolved);

        let canonResolved = resolved;
        try { canonResolved = fs.realpathSync.native(resolved); } catch { /* file may not exist yet */ }
        let canonProject = projectRoot;
        try { canonProject = fs.realpathSync.native(projectRoot); } catch { /* ignore */ }

        const rel = path.relative(canonProject, canonResolved).split(path.sep).join('/');
        const isInside = !rel.startsWith('..') && !path.isAbsolute(rel);
        const resolvedNorm = canonResolved.split(path.sep).join('/');
        let tmpNorm = path.resolve(os.tmpdir()).split(path.sep).join('/');
        try { tmpNorm = fs.realpathSync.native(os.tmpdir()).split(path.sep).join('/'); } catch { /* ignore */ }
        let homeNorm = path.resolve(os.homedir()).split(path.sep).join('/');
        try { homeNorm = fs.realpathSync.native(os.homedir()).split(path.sep).join('/'); } catch { /* ignore */ }
        const fullContent = (action.content || []).join('\n');

        // Check duplicate tracker HTMLs
        if (LIVE_TRACKER_NAME.test(base)) {
          if (!isAllowedTrackerFile(resolved, base, projectRoot)) {
            return deny(`Orchestrator Mode: ad-hoc HTML status boards are prohibited ("${base}"). Maintain single-board truth via .bgzflow/board.json or update the canonical tracker.`);
          }
        }

        // Check unrendered ${...} template bug in HTML
        if (/\.html$/i.test(base)) {
          if (hasUnrenderedHtmlTemplate(fullContent)) {
            return deny('Orchestrator Mode: unrendered ${...} template expression detected in HTML content. Render templates before writing.');
          }
        }

        // Evaluate product edit allowances across all volumes and roots
        const isGovernance = isGovernanceFile(resolved, base, projectRoot);
        const isInsideTmp = !isInside && (resolvedNorm.toLowerCase().startsWith(tmpNorm.toLowerCase() + '/') || resolvedNorm.toLowerCase() === tmpNorm.toLowerCase());
        const isAgentConfigRoot = (
          resolvedNorm.toLowerCase().startsWith(homeNorm.toLowerCase() + '/.bgzflow/') ||
          resolvedNorm.toLowerCase().startsWith(homeNorm.toLowerCase() + '/.gemini/') ||
          resolvedNorm.toLowerCase().startsWith(homeNorm.toLowerCase() + '/.claude/') ||
          resolvedNorm.toLowerCase().startsWith(homeNorm.toLowerCase() + '/.codex/')
        );

        let isSafePathSegment = false;
        if (isInside) {
          isSafePathSegment = /^(?:\.bgzflow|docs|runbooks|handover|ops|scratch|backups?|archive|\.gemini|\.claude|\.codex|[a-z0-9_-]*evidence)(?:\/|$)/i.test(rel);
        } else {
          isSafePathSegment = isAgentConfigRoot;
        }

        const isLeadVerificationScript = isInside && !rel.includes('/') && /^(?:verify|check|inspect|probe|audit)[-_a-z0-9.]*\.(?:mjs|cjs|js|ps1|py|sh)$/i.test(base);

        if (isGovernance || isInsideTmp || isSafePathSegment || isLeadVerificationScript) {
          continue;
        }

        const targetCheckStr = isInside ? rel : resolvedNorm;
        const hasProductDirSegment = /(?:^|\/)(?:src|app|apps|packages|server|client|components|lib|ios|android|supabase|prisma|mobile|web|plugin|workers|functions|test|tests)(?:\/|$)/i.test(targetCheckStr);
        const hasProductExt = /\.(?:tsx|jsx|ts|mjs|cjs|js|dart|swift|kt|kts|vue|svelte|py|rs|go|cs|java|rb|php)$/i.test(base);

        if (hasProductDirSegment || hasProductExt) {
          if (effectivePolicy !== 'hard-slices') {
            return deny(`Orchestrator Mode: lead cannot directly edit product source files ("${isInside ? rel : resolvedNorm}"). Dispatch a worker slice via: node "${bgzCli}" dispatch --task "<task>" --cwd "<repo>".`);
          }
        }
      }
    }
  }

  if (event === 'PostToolUse') {
    if (actions && Array.isArray(actions) && actions.length > 0) {
      for (const action of actions) {
        const file = action.savedPath || action.path;
        if (!file) continue;
        const resolved = path.isAbsolute(file) ? path.resolve(file) : path.resolve(input.cwd || projectRoot, file);
        const base = path.basename(resolved);

        let canonResolved = resolved;
        try { canonResolved = fs.realpathSync.native(resolved); } catch { /* ignore */ }
        let canonProject = projectRoot;
        try { canonProject = fs.realpathSync.native(projectRoot); } catch { /* ignore */ }

        const rel = path.relative(canonProject, canonResolved).split(path.sep).join('/');
        const isInside = !rel.startsWith('..') && !path.isAbsolute(rel);
        const resolvedNorm = canonResolved.split(path.sep).join('/');
        let tmpNorm = path.resolve(os.tmpdir()).split(path.sep).join('/');
        try { tmpNorm = fs.realpathSync.native(os.tmpdir()).split(path.sep).join('/'); } catch { /* ignore */ }
        let homeNorm = path.resolve(os.homedir()).split(path.sep).join('/');
        try { homeNorm = fs.realpathSync.native(os.homedir()).split(path.sep).join('/'); } catch { /* ignore */ }

        // General board lint check: fires on board.json, tracker.html, or configured primaryTracker / companionTrackers
        let isBoardOrTracker = base.toLowerCase() === 'tracker.html' || rel === '.bgzflow/board.json' || rel.endsWith('/.bgzflow/board.json');
        if (!isBoardOrTracker) {
          const board = readBoardConfig(projectRoot);
          if (board) {
            if (board.primaryTracker && path.basename(board.primaryTracker).toLowerCase() === base.toLowerCase()) {
              isBoardOrTracker = true;
            } else if (Array.isArray(board.companionTrackers)) {
              for (const ct of board.companionTrackers) {
                const ctName = typeof ct === 'string' ? path.basename(ct) : (ct?.file || ct?.path ? path.basename(ct.file || ct.path) : '');
                if (ctName && ctName.toLowerCase() === base.toLowerCase()) {
                  isBoardOrTracker = true;
                  break;
                }
              }
            }
          }
        }

        if (isBoardOrTracker) {
          if (typeof options.lintBoard === 'function') {
            const findings = options.lintBoard(projectRoot);
            if (findings) {
              let msg = '';
              let checkKind = 'orchestrator-board-lint';
              if (typeof findings === 'string') {
                msg = findings;
                if (/\bWARNING\b/i.test(msg) && !/\bERROR\b/i.test(msg)) {
                  checkKind = 'orchestrator-board-warn';
                }
              } else if (typeof findings === 'object') {
                if (Array.isArray(findings.findings)) {
                  if (findings.findings.length > 0) {
                    msg = findings.findings
                      .map(f => `${String(f.severity || 'error').toUpperCase()} ${f.code}: ${f.message}`)
                      .join(' ');
                    checkKind = Array.isArray(findings.errors) && findings.errors.length > 0
                      ? 'orchestrator-board-lint'
                      : 'orchestrator-board-warn';
                  }
                } else {
                  msg = findings.message || findings.text || JSON.stringify(findings);
                  checkKind = findings.checkKind || (findings.hasErrors === false ? 'orchestrator-board-warn' : 'orchestrator-board-lint');
                }
              }
              if (msg) {
                return context('PostToolUse', msg, checkKind);
              }
            }
          }
        }

        // Hard-slice edit reminder check
        if (effectivePolicy === 'hard-slices') {
          const isGovernance = isGovernanceFile(resolved, base, projectRoot);
          const isInsideTmp = !isInside && (resolvedNorm.toLowerCase().startsWith(tmpNorm.toLowerCase() + '/') || resolvedNorm.toLowerCase() === tmpNorm.toLowerCase());
          const isAgentConfigRoot = (
            resolvedNorm.toLowerCase().startsWith(homeNorm.toLowerCase() + '/.bgzflow/') ||
            resolvedNorm.toLowerCase().startsWith(homeNorm.toLowerCase() + '/.gemini/') ||
            resolvedNorm.toLowerCase().startsWith(homeNorm.toLowerCase() + '/.claude/') ||
            resolvedNorm.toLowerCase().startsWith(homeNorm.toLowerCase() + '/.codex/')
          );

          let isSafePathSegment = false;
          if (isInside) {
            isSafePathSegment = /^(?:\.bgzflow|docs|runbooks|handover|ops|scratch|backups?|archive|\.gemini|\.claude|\.codex|[a-z0-9_-]*evidence)(?:\/|$)/i.test(rel);
          } else {
            isSafePathSegment = isAgentConfigRoot;
          }

          const isLeadVerificationScript = isInside && !rel.includes('/') && /^(?:verify|check|inspect|probe|audit)[-_a-z0-9.]*\.(?:mjs|cjs|js|ps1|py|sh)$/i.test(base);

          if (!isGovernance && !isInsideTmp && !isSafePathSegment && !isLeadVerificationScript) {
            const targetCheckStr = isInside ? rel : resolvedNorm;
            const hasProductDirSegment = /(?:^|\/)(?:src|app|apps|packages|server|client|components|lib|ios|android|supabase|prisma|mobile|web|plugin|workers|functions|test|tests)(?:\/|$)/i.test(targetCheckStr);
            const hasProductExt = /\.(?:tsx|jsx|ts|mjs|cjs|js|dart|swift|kt|kts|vue|svelte|py|rs|go|cs|java|rb|php)$/i.test(base);

            if (hasProductDirSegment || hasProductExt) {
              return context('PostToolUse', '[Orchestrator hard-slice edit: record this slice in .bgzflow/board.json, run failing-before/passing-after verification, capture Built/Reached/Used proof, and run a fresh independent checker.]', 'orchestrator-hard-slice');
            }
          }
        }
      }
    }
  }

  return {};
}
