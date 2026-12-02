// CoT-Proxy Multi-Turn Trajectory Pipeline v2.0.0 (Model-Agnostic, Peer-Reviewed by Astra 6.2 & Gemini 4 Neon)
// Strictly Gemini + Codex maintained. Zero npm dependencies.
//
// Fixes all 12 peer-review defects from Round 1:
//  1. Exact call_id (Codex) & tool_use_id (Claude) joins + strict cardinality-verified joins (Antigravity).
//  2. Full Antigravity transcript_full.jsonl / transcript.jsonl parser (skipping EPHEMERAL_MESSAGE).
//  3. Complete multi-turn episode reconstruction (all user messages + corrections + grouped parallel calls + terminal state).
//  4. Explicit outcomeStatus ('unverified_session' | 'independently_verified_resolved' | 'failed' | 'incomplete') — never fakes resolved.
//  5. Unified executable tool vocabulary (shell.run, file.read, file.edit, file.write, search.grep, search.glob, agent.dispatch, etc.)
//     with explicit rejection counting for untranslatable composite JS wrappers (e.g. Codex multi-tool functions.exec).
//  6. Exact arXiv:2611.33148 Appendix A summary handling: preserves closed API summary chunks verbatim in order; strict relative
//     word+char acceptance filter for open-teacher summaries; explicit summarySource provenance; zero prose accepted as actions.
//  7. 100% Model-Agnostic training contract (runtime checkpoint/template/vocab/module discovery; Equation 1 token-normalized CE + chunked-head forward KL).
//  8. Strict word-boundary provenance classification (fixes 'billing' matching 'ling') + explicit private-vs-export authority separation.
//  9. Full-surface 15-rule secret/PII screening across goals, corrections, summaries, args, observations, and error excerpts.
// 10. Atomic locked writes via withOwnedLock + Windows concurrent-write stability check + no silent 1,500-line / 60-turn clipping.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withOwnedLock } from '../../hooks/lib/owned-path.mjs';
import {
  resolveTrainingDataDir,
  sanitizeMetadataText,
  scanSecretsAndPii,
} from './training-harvester.mjs';

export const COT_PROXY_SCHEMA_VERSION = '2.0.0';
export const MAX_SUMMARY_WORDS = 60;
export const MAX_SUMMARY_CHARS = 400;

const PLACEHOLDER_SUMMARY_RE = /^(?:n\/a|none|null|empty|no summary|not available|\.+|-+)$/i;
const LIST_MARKER_RE = /(?:^|\n)\s*(?:[-*•]|\d+\.)\s+/;
const CODE_FENCE_RE = /```/;
const CONTROL_TAG_RE = /<\/?(?:think|summary|thought|im_start|im_end|tool_call|tool_response|channel)\b[^>]*>|<\|[^|]+\|>/i;

// Exact word/prefix boundaries so 'closed-billing-model' NEVER matches 'ling'!
const OPEN_WEIGHT_MODEL_RE = /(?:^|[/:\s_-])(?:inkling|inkblot|flint|qwen[\d.]*|glm-[\d.]*|deepseek|hy4|ling-[\d.]*|minimax|llama-[\d.]*|mistral|devstral|mixtral|gemma|phi-[\d.]*|yi-[\d.]*)(?:$|[/:\s_.-])/i;
const CLOSED_PROVIDER_MODEL_RE = /(?:^|[/:\s_-])(?:gpt-[\d.]*|o1|o3|o4|astra|sol|luna|codex|claude|sonnet|opus|haiku|fable|gemini|neon|carbon|argon|grok)(?:$|[/:\s_.-])/i;

/**
 * Strict, model-agnostic provenance & authority classification.
 * Keeps producer identity, private R&D archive visibility, and commercial/shared export eligibility distinct.
 */
export function classifySourceEligibility(modelName = '', { humanAuthored = false } = {}) {
  const m = String(modelName || '').trim();
  if (humanAuthored) {
    return {
      sourceClass: 'human_authored',
      producerModel: m || 'human',
      privateResearchEligible: true,
      sharedOrCommercialExportEligible: true,
      skillRsiEligible: true,
    };
  }
  if (CLOSED_PROVIDER_MODEL_RE.test(m)) {
    return {
      sourceClass: 'closed_provider',
      producerModel: m,
      privateResearchEligible: true, // private eval/task extraction & user-governed local R&D audit
      sharedOrCommercialExportEligible: false, // NEVER auto-exported into commercial Lucian or public weights
      skillRsiEligible: true,
    };
  }
  if (OPEN_WEIGHT_MODEL_RE.test(m)) {
    return {
      sourceClass: 'open_weight',
      producerModel: m,
      privateResearchEligible: true,
      sharedOrCommercialExportEligible: true,
      skillRsiEligible: true,
    };
  }
  return {
    sourceClass: 'unknown_provider',
    producerModel: m || 'unknown',
    privateResearchEligible: true,
    sharedOrCommercialExportEligible: false,
    skillRsiEligible: true,
  };
}

/**
 * Exact arXiv:2611.33148 Appendix A acceptance filter for open-teacher summaries.
 * Checks <=2 sentences, <=60 words, <=400 chars, <=thought words AND <=thought chars, no fences/lists/control tokens.
 */
export function validateOpenCotProxySummary(rawSummary, rawThought = '') {
  const s = String(rawSummary || '').replace(/\s+/g, ' ').trim();
  if (!s) return { ok: false, reason: 'empty' };
  if (PLACEHOLDER_SUMMARY_RE.test(s)) return { ok: false, reason: 'placeholder' };
  if (CODE_FENCE_RE.test(s)) return { ok: false, reason: 'code-fence' };
  if (LIST_MARKER_RE.test(String(rawSummary || ''))) return { ok: false, reason: 'list-marker' };
  if (CONTROL_TAG_RE.test(s)) return { ok: false, reason: 'control-token' };

  const words = s.split(/\s+/).filter(Boolean);
  if (words.length > MAX_SUMMARY_WORDS) return { ok: false, reason: 'too-many-words' };
  if (s.length > MAX_SUMMARY_CHARS) return { ok: false, reason: 'too-many-chars' };

  // Handle multi-period abbreviations (e.g., i.e., U.S., etc.) and decimals (1.14) cleanly
  const masked = s
    .replace(/\b(?:[a-z]\.){2,}/gi, (m) => m.replace(/\./g, '_'))
    .replace(/\b(?:vs|etc|dr|mr|ms|no|fig|sec|ch)\./gi, (m) => m.replace(/\./g, '_'))
    .replace(/(\d)\.(\d)/g, '$1_$2');
  const sentences = masked.split(/[.!?]+(?:\s+|$)/).map((x) => x.trim()).filter(Boolean);
  if (sentences.length > 2) return { ok: false, reason: 'more-than-2-sentences' };

  const thought = String(rawThought || '').trim();
  if (thought.length > 0) {
    const thoughtWords = thought.split(/\s+/).filter(Boolean).length;
    if (words.length > thoughtWords) return { ok: false, reason: 'more-words-than-thought' };
    if (s.length > thought.length) return { ok: false, reason: 'more-chars-than-thought' };
  }
  return { ok: true, summary: s, words: words.length, chars: s.length };
}

/**
 * Preserves closed-API reasoning summary chunks verbatim in order (per arXiv:2611.33148 Appendix A p.15-16),
 * only rejecting control tokens or secret/PII hits.
 */
export function preserveApiSummaryChunks(chunks = []) {
  const joined = (Array.isArray(chunks) ? chunks : [chunks])
    .map((c) => (typeof c === 'string' ? c : (c && typeof c.text === 'string' ? c.text : '')))
    .map((s) => s.trim())
    .filter(Boolean)
    .join('\n');
  if (!joined) return { ok: false, reason: 'empty', summary: '' };
  if (CONTROL_TAG_RE.test(joined)) return { ok: false, reason: 'control-token', summary: '' };
  const scan = scanSecretsAndPii(joined);
  if (!scan.clean) return { ok: false, reason: 'privacy-quarantined', hits: scan.hits, summary: '' };
  return { ok: true, summary: joined, source: 'provider_api_summary' };
}

function safeJsonParse(raw) {
  if (raw && typeof raw === 'object') return { ok: true, value: raw };
  if (typeof raw !== 'string') return { ok: false, value: null };
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false, value: null };
  }
}

function unquoteAgyArgs(argsObj = {}) {
  const out = {};
  for (const [k, v] of Object.entries(argsObj || {})) {
    if (typeof v === 'string') {
      const p = safeJsonParse(v);
      out[k] = p.ok ? p.value : v;
    } else {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Normalize provider-specific tool calls into ONE executable, student-renderable canonical action vocabulary.
 * Rejects arbitrary prose or untranslatable composite JS scripts explicitly with a counted reason.
 */
export function normalizeExecutableAction({ provider, rawName, rawInput }) {
  const name = String(rawName || '').trim();
  if (!name) return { ok: false, reason: 'missing_tool_name' };

  let inputObj = null;
  if (rawInput && typeof rawInput === 'object') {
    inputObj = provider === 'antigravity' ? unquoteAgyArgs(rawInput) : rawInput;
  } else if (typeof rawInput === 'string') {
    const parsed = safeJsonParse(rawInput);
    if (parsed.ok && parsed.value && typeof parsed.value === 'object') {
      inputObj = parsed.value;
    } else if (name === 'apply_patch') {
      inputObj = { patch: rawInput };
    } else {
      return { ok: false, reason: 'unparseable_tool_arguments' };
    }
  } else {
    inputObj = {};
  }

  const lower = name.toLowerCase();

  // Explicitly classify Codex 0.172 JS orchestrator scripts vs shell commands!
  if (lower === 'exec') {
    const rawStr = typeof rawInput === 'string' ? rawInput : (typeof inputObj?.code === 'string' ? inputObj.code : '');
    if (rawStr && !inputObj?.cmd && !inputObj?.command && /(?:tools\.|await |const |let |function\s*\(|=>)/.test(rawStr)) {
      return { ok: false, reason: 'composite_js_orchestrator_excluded' };
    }
  }

  // Shell execution (preserve shell dialect explicitly!)
  if (['bash', 'shell', 'exec_command', 'run_command', 'powershell', 'exec'].includes(lower)) {
    const cmd = inputObj.command ?? inputObj.CommandLine ?? inputObj.cmd ?? '';
    const cmdStr = Array.isArray(cmd) ? cmd.join(' ') : String(cmd);
    if (!cmdStr.trim()) return { ok: false, reason: 'empty_shell_command' };
    const shell = lower === 'powershell' || lower === 'run_command' ? 'powershell' : (inputObj.shell || 'bash');
    return {
      ok: true,
      action: {
        op: 'shell.run',
        shell,
        command: cmdStr,
        ...(inputObj.workdir || inputObj.cwd ? { cwd: String(inputObj.workdir || inputObj.cwd) } : {}),
        ...(inputObj.timeout_ms || inputObj.timeout ? { timeoutMs: Number(inputObj.timeout_ms || inputObj.timeout) } : {}),
      },
    };
  }

  // Exact file read
  if (['read', 'read_file', 'view_file'].includes(lower)) {
    const filePath = String(inputObj.file_path ?? inputObj.Path ?? inputObj.path ?? '').trim();
    if (!filePath) return { ok: false, reason: 'missing_file_path' };
    return {
      ok: true,
      action: {
        op: 'file.read',
        path: filePath,
        ...(inputObj.StartLine || inputObj.offset ? { startLine: Number(inputObj.StartLine || inputObj.offset) } : {}),
        ...(inputObj.EndLine || inputObj.limit ? { endLine: Number(inputObj.EndLine || inputObj.limit) } : {}),
      },
    };
  }

  // Exact text replacement edit (distinct from unified patch!)
  if (['edit', 'edit_file', 'replace_file_content'].includes(lower)) {
    const filePath = String(inputObj.file_path ?? inputObj.Path ?? inputObj.TargetFile ?? '').trim();
    const oldText = inputObj.old_string ?? inputObj.Target ?? inputObj.TargetContent;
    const newText = inputObj.new_string ?? inputObj.Replacement ?? inputObj.ReplacementContent;
    if (!filePath || typeof oldText !== 'string' || typeof newText !== 'string') {
      return { ok: false, reason: 'incomplete_edit_arguments' };
    }
    return {
      ok: true,
      action: {
        op: 'file.edit_replace',
        path: filePath,
        oldText,
        newText,
        replaceAll: Boolean(inputObj.replace_all ?? (provider === 'antigravity')),
      },
    };
  }

  // Unified patch application (distinct op from exact string replace)
  if (lower === 'apply_patch') {
    const patch = String(inputObj.patch ?? inputObj.input ?? '');
    if (!patch.trim()) return { ok: false, reason: 'empty_patch' };
    return { ok: true, action: { op: 'file.apply_patch', patch } };
  }

  // File write
  if (['write', 'write_file'].includes(lower)) {
    const filePath = String(inputObj.file_path ?? inputObj.Path ?? '').trim();
    const content = inputObj.content ?? inputObj.Content;
    if (!filePath || typeof content !== 'string') return { ok: false, reason: 'incomplete_write_arguments' };
    return {
      ok: true,
      action: {
        op: 'file.write',
        path: filePath,
        content,
        overwrite: Boolean(inputObj.Overwrite ?? true),
      },
    };
  }

  // Search tools
  if (['grep', 'grep_search', 'ripgrep'].includes(lower)) {
    const pattern = String(inputObj.pattern ?? inputObj.Query ?? '').trim();
    if (!pattern) return { ok: false, reason: 'empty_grep_pattern' };
    return { ok: true, action: { op: 'search.grep', pattern, ...(inputObj.path || inputObj.SearchPath ? { path: String(inputObj.path || inputObj.SearchPath) } : {}) } };
  }
  if (['glob', 'find_by_name'].includes(lower)) {
    const pattern = String(inputObj.pattern ?? inputObj.Pattern ?? '').trim();
    if (!pattern) return { ok: false, reason: 'empty_glob_pattern' };
    return { ok: true, action: { op: 'search.glob', pattern, ...(inputObj.path || inputObj.SearchDirectory ? { path: String(inputObj.path || inputObj.SearchDirectory) } : {}) } };
  }

  // Agent / coordination / non-code UI helpers (preserved explicitly for audit, filterable for coding-only exports)
  if (['update_focus', 'update_steps', 'todowrite'].includes(lower)) {
    return { ok: false, reason: 'ui_status_tool_excluded' };
  }
  if (['send_message', 'spawn_agent', 'invoke_subagent', 'agent', 'task'].includes(lower)) {
    return { ok: true, action: { op: 'agent.coordinate', rawTool: name, args: inputObj } };
  }
  if (lower.includes('sql') || lower === 'search_web' || lower === 'websearch') {
    return { ok: true, action: { op: 'external.query', rawTool: name, args: inputObj } };
  }

  return { ok: false, reason: `unsupported_tool:${name}` };
}

/**
 * Model-agnostic CoT-Proxy training contract builder.
 * Never hardcodes 4 fixed model prose cards or `<think></think>` strings — runtime trainer discovers
 * exact chat template, thinking markers, vocabulary size, and trainable linear modules from the checkpoint!
 */
export function buildModelAgnosticTrainingContract({
  studentCheckpoint,
  studentVocabSize = null,
  maxSeqTokens = 20480,
  loraRank = 16,
  loraAlpha = 32,
  learningRate = 3e-5,
  epochs = 8,
  trajectoriesPerUpdate = 17,
  replayPerUpdate = 3,
} = {}) {
  if (!studentCheckpoint || typeof studentCheckpoint !== 'string') {
    throw new Error('studentCheckpoint (HF model ID or local path) is required');
  }
  return {
    schema: COT_PROXY_SCHEMA_VERSION,
    paperRef: 'arXiv:2611.33148',
    studentCheckpoint,
    discoveryRequiredAtRuntime: [
      'tokenizer + exact chat template + native empty-reasoning prefill token IDs (never hardcode <think></think>)',
      'exact tool-call grammar & round-trip parser validation against student native format',
      'exact trainable linear module names from model.named_modules() (verify MoE/fused expert coverage)',
      'exact vocab_size from config.json for chunked output-head forward KL (avoid dense [T, V] logit OOM)',
    ],
    lossContract: {
      equation: 'L(theta) = (1 / N_t) * sum_{i in T} CE(y_i | h_i) + (1 / N_r) * sum_{i in R} KL_forward(p_init(. | h_i) || p_theta(. | h_i))',
      ceNormalization: 'token_mean_over_supervised_assistant_summary_and_action_tokens_only',
      klNormalization: 'token_mean_over_replay_continuation_tokens_added_unweighted_to_ce_mean',
      klImplementation: 'chunked_by_token_position_at_output_head_full_vocab_exact',
      referenceLogits: 'adapter_disable_on_same_base_model_verified_parity_after_step_1',
      zeroLossSpans: ['system', 'user', 'tool_observations', 'padding', 'empty_reasoning_prefill'],
      supervisedSpans: ['external_cot_proxy_summary_block', 'canonical_rendered_action_and_native_eos'],
    },
    optimizer: {
      type: 'AdamW',
      learningRate,
      warmupUpdates: 2,
      gradClipNorm: 1.0,
      lora: { rank: loraRank, alpha: loraAlpha, dropout: 0 },
      batchMix: { trajectoriesPerUpdate, replayPerUpdate, replayShare: replayPerUpdate / (trajectoriesPerUpdate + replayPerUpdate) },
      epochs,
      maxSeqTokens,
      ...(studentVocabSize ? { estimatedDenseLogitPairGiBAtMaxSeq: Number(((4 * maxSeqTokens * studentVocabSize) / (1024 ** 3)).toFixed(2)) } : {}),
    },
    servingAndExportGate: {
      ollama040Note: 'Ollama 0.40.18 rejects ADAPTER in Modelfile; merge LoRA into base + convert to GGUF and apply identical quantization to Base, Action-Only, and CoT-Proxy arms.',
      reloadIntegrityTest: 'Assert deliberately perturbed nonzero adapter alters target logits/actions after merge+reload (catches silent zero-merge bugs).',
    },
  };
}

/**
 * Check file snapshot stability on Windows before reading (guards against concurrently appended logs).
 */
function readStableFileText(filePath, maxBytes = 60 * 1024 * 1024) {
  try {
    const st1 = fs.statSync(filePath);
    if (st1.size < 64) return { ok: false, reason: 'too_small' };
    if (st1.size > maxBytes) return { ok: false, reason: 'exceeds_max_bytes', bytes: st1.size };
    const text = fs.readFileSync(filePath, 'utf8');
    const st2 = fs.statSync(filePath);
    if (st1.size !== st2.size || st1.mtimeMs !== st2.mtimeMs) {
      return { ok: false, reason: 'concurrently_modified_retry_later' };
    }
    return { ok: true, text, bytes: st1.size };
  } catch (err) {
    return { ok: false, reason: err?.code || 'read_error' };
  }
}

/**
 * Reconstruct a COMPLETE multi-turn episode from Codex, Claude, or Antigravity JSONL lines.
 * - Joins tool calls & outputs strictly by call_id / tool_use_id (Codex/Claude) or verified 1-to-1 cardinality (Antigravity).
 * - Preserves all user messages + later corrections, grouped parallel calls, results, status, and terminal assistant text.
 * - Full-surface 15-rule secret/PII screening across every field.
 */
export function parseEpisodeFromLines(lines, { source, sessionId = 'unknown' } = {}) {
  if (!['codex', 'claude', 'antigravity'].includes(source)) {
    return { ok: false, reason: `unsupported_source:${source}` };
  }

  const userMessages = [];
  const assistantGroups = []; // each group: { turnIndex, model, summary, summarySource, rawThoughtChars, calls: [...] }
  const callById = new Map();
  const excludedTools = {};
  const failureSignals = [];
  let unmatchedResults = 0;
  let malformedLines = 0;
  let privacyHits = 0;
  let detectedModel = '';
  let terminalAssistantText = '';

  const noteExcluded = (reason) => { excludedTools[reason] = (excludedTools[reason] || 0) + 1; };

  const screenText = (txt) => {
    const scan = scanSecretsAndPii(String(txt || ''));
    if (!scan.clean) {
      privacyHits++;
      return { clean: false, hits: scan.hits };
    }
    return { clean: true, hits: [] };
  };

  if (source === 'codex') {
    let pendingApiSummary = null;
    let currentGroup = null;
    const flushGroup = () => {
      if (currentGroup && currentGroup.calls.length > 0) assistantGroups.push(currentGroup);
      currentGroup = null;
    };

    for (const rawLine of lines) {
      if (!rawLine || rawLine[0] !== '{') continue;
      const parsed = safeJsonParse(rawLine);
      if (!parsed.ok) { malformedLines++; continue; }
      const obj = parsed.value;
      const p = obj.payload || {};

      if (obj.type === 'turn_context' && p.model) detectedModel = String(p.model);

      if (obj.type === 'event_msg' && p.type === 'user_message' && p.message) {
        flushGroup();
        const txt = String(p.message);
        const sc = screenText(txt);
        userMessages.push({ text: sc.clean ? txt : '[quarantined-user-message]', quarantined: !sc.clean });
        pendingApiSummary = null;
        continue;
      }

      if (obj.type === 'response_item') {
        if (p.type === 'message' && p.role === 'user') {
          flushGroup();
          const txt = Array.isArray(p.content)
            ? p.content.map((c) => (typeof c === 'string' ? c : (c?.text || ''))).join('\n').trim()
            : String(p.content || '').trim();
          if (txt) {
            const sc = screenText(txt);
            userMessages.push({ text: sc.clean ? txt : '[quarantined-user-message]', quarantined: !sc.clean });
          }
          pendingApiSummary = null;
        } else if (p.type === 'reasoning') {
          if (Array.isArray(p.summary) && p.summary.length > 0) {
            const kept = preserveApiSummaryChunks(p.summary);
            if (kept.ok) pendingApiSummary = { text: kept.summary, source: 'provider_api_summary' };
            else if (kept.reason === 'privacy-quarantined') privacyHits++;
          }
        } else if (p.type === 'function_call' || p.type === 'custom_tool_call') {
          const callId = String(p.call_id || p.id || '');
          if (!callId) { noteExcluded('missing_call_id'); continue; }
          const rawArgs = p.arguments ?? p.input ?? '';
          const norm = normalizeExecutableAction({ provider: 'codex', rawName: p.name, rawInput: rawArgs });
          if (!norm.ok) { noteExcluded(norm.reason); continue; }
          const sc = screenText(JSON.stringify(norm.action));
          if (!sc.clean) { noteExcluded('privacy_quarantined_call'); continue; }

          if (!currentGroup) {
            currentGroup = {
              turnIndex: assistantGroups.length,
              model: detectedModel || 'codex',
              summary: pendingApiSummary ? pendingApiSummary.text : '',
              summarySource: pendingApiSummary ? pendingApiSummary.source : 'none',
              calls: [],
            };
            pendingApiSummary = null; // consumed strictly by this turn group, never leaks across turns
          }
          const callRec = { callId, rawTool: String(p.name), action: norm.action, result: null, isError: false };
          currentGroup.calls.push(callRec);
          callById.set(callId, callRec);
        } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
          flushGroup();
          const callId = String(p.call_id || '');
          const target = callById.get(callId);
          if (!target) { unmatchedResults++; continue; }
          const out = Array.isArray(p.output)
            ? p.output.map((c) => (typeof c === 'string' ? c : (c?.text || JSON.stringify(c)))).join('\n')
            : (typeof p.output === 'string' ? p.output : JSON.stringify(p.output || ''));
          const sc = screenText(out);
          target.result = sc.clean ? out : '[quarantined-observation]';
          if (target.action.op === 'shell.run' && /(?:Process exited with code [1-9]|Exit code:\s*[1-9]|"timed_out":true|SyntaxError:|TypeError:|Access is denied)/i.test(out)) {
            target.isError = true;
            if (sc.clean) {
              const firstErr = out.split('\n').find((l) => /(?:exited with code|Exit code|timed_out|SyntaxError|TypeError|Access is denied)/i.test(l)) || out.slice(0, 160);
              failureSignals.push(sanitizeMetadataText(firstErr).slice(0, 160));
            }
          }
        } else if (p.type === 'message' && p.role === 'assistant') {
          flushGroup();
          pendingApiSummary = null;
          const parts = Array.isArray(p.content) ? p.content.map((c) => c?.text || '').join('\n') : String(p.content || '');
          if (parts.trim()) {
            const sc = screenText(parts);
            terminalAssistantText = sc.clean ? parts.slice(0, 2000) : '[quarantined-terminal-text]';
          }
        }
      }
    }
    flushGroup();
  }

  if (source === 'claude') {
    for (const rawLine of lines) {
      if (!rawLine || rawLine[0] !== '{') continue;
      const parsed = safeJsonParse(rawLine);
      if (!parsed.ok) { malformedLines++; continue; }
      const obj = parsed.value;
      const msg = obj.message || {};
      if (msg.model) detectedModel = String(msg.model);

      // User messages (handles BOTH string and content-array blocks!)
      if (obj.type === 'user' && msg.content !== undefined) {
        if (typeof msg.content === 'string') {
          const sc = screenText(msg.content);
          userMessages.push({ text: sc.clean ? msg.content : '[quarantined-user-message]', quarantined: !sc.clean });
        } else if (Array.isArray(msg.content)) {
          const textBlocks = [];
          for (const block of msg.content) {
            if (!block || typeof block !== 'object') continue;
            if (block.type === 'text' && block.text) textBlocks.push(String(block.text));
            else if (block.type === 'tool_result') {
              const useId = String(block.tool_use_id || '');
              const target = callById.get(useId);
              if (!target) { unmatchedResults++; continue; }
              const out = typeof block.content === 'string' ? block.content : JSON.stringify(block.content || '');
              const sc = screenText(out);
              target.result = sc.clean ? out : '[quarantined-observation]';
              if (block.is_error || (target.action.op === 'shell.run' && /(?:Exit code [1-9]|Process exited with code [1-9]|SyntaxError:|TypeError:|Access is denied)/i.test(out))) {
                target.isError = true;
                if (sc.clean) {
                  const firstErr = out.split('\n').find((l) => /(?:Exit code|exited with code|Error:|SyntaxError|TypeError|denied|failed)/i.test(l)) || out.slice(0, 160);
                  failureSignals.push(sanitizeMetadataText(firstErr).slice(0, 160));
                }
              }
            }
          }
          if (textBlocks.length) {
            const joined = textBlocks.join('\n').trim();
            if (joined) {
              const sc = screenText(joined);
              userMessages.push({ text: sc.clean ? joined : '[quarantined-user-message]', quarantined: !sc.clean });
            }
          }
        }
      }

      // Assistant turns (parallel tool_use blocks grouped together inside ONE message!)
      if (obj.type === 'assistant' && Array.isArray(msg.content)) {
        let thoughtChars = 0;
        let hasThought = false;
        const groupCalls = [];
        const visibleTexts = [];
        for (const block of msg.content) {
          if (!block || typeof block !== 'object') continue;
          if (block.type === 'thinking' && block.thinking) {
            hasThought = true;
            thoughtChars += String(block.thinking).length;
          } else if (block.type === 'text' && block.text) {
            visibleTexts.push(String(block.text));
          } else if (block.type === 'tool_use') {
            const useId = String(block.id || '');
            if (!useId) { noteExcluded('missing_tool_use_id'); continue; }
            const norm = normalizeExecutableAction({ provider: 'claude', rawName: block.name, rawInput: block.input });
            if (!norm.ok) { noteExcluded(norm.reason); continue; }
            const sc = screenText(JSON.stringify(norm.action));
            if (!sc.clean) { noteExcluded('privacy_quarantined_call'); continue; }
            const callRec = { callId: useId, rawTool: String(block.name), action: norm.action, result: null, isError: false };
            groupCalls.push(callRec);
            callById.set(useId, callRec);
          }
        }
        if (groupCalls.length > 0) {
          assistantGroups.push({
            turnIndex: assistantGroups.length,
            model: detectedModel || 'claude',
            summary: '', // never fake a summary with naive first-2-sentences; mark for offline annotator if open/permitted
            summarySource: hasThought ? 'thought_present_needs_annotator' : 'none',
            rawThoughtChars: thoughtChars,
            calls: groupCalls,
          });
        } else if (visibleTexts.length > 0) {
          const joined = visibleTexts.join('\n').trim();
          const sc = screenText(joined);
          terminalAssistantText = sc.clean ? joined.slice(0, 2000) : '[quarantined-terminal-text]';
        }
      }
    }
  }

  if (source === 'antigravity') {
    const steps = [];
    for (const rawLine of lines) {
      if (!rawLine || rawLine[0] !== '{') continue;
      const parsed = safeJsonParse(rawLine);
      if (!parsed.ok) { malformedLines++; continue; }
      steps.push(parsed.value);
    }

    let i = 0;
    while (i < steps.length) {
      const st = steps[i];
      if (st.type === 'EPHEMERAL_MESSAGE') { i++; continue; }
      if (st.type === 'USER_INPUT' && st.content) {
        const txt = String(st.content);
        const sc = screenText(txt);
        userMessages.push({ text: sc.clean ? txt : '[quarantined-user-message]', quarantined: !sc.clean });
        i++;
        continue;
      }
      if (st.type === 'PLANNER_RESPONSE') {
        if (st.model) detectedModel = String(st.model);
        const rawCalls = Array.isArray(st.tool_calls) ? st.tool_calls : [];
        if (rawCalls.length === 0) {
          if (st.content) {
            const sc = screenText(String(st.content));
            terminalAssistantText = sc.clean ? String(st.content).slice(0, 2000) : '[quarantined-terminal-text]';
          }
          i++;
          continue;
        }

        // Collect immediate non-ephemeral tool result steps until next USER_INPUT or PLANNER_RESPONSE
        const resultSteps = [];
        let j = i + 1;
        while (j < steps.length && steps[j].type !== 'USER_INPUT' && steps[j].type !== 'PLANNER_RESPONSE') {
          if (steps[j].type !== 'EPHEMERAL_MESSAGE') resultSteps.push(steps[j]);
          j++;
        }

        // Strict cardinality verification (per Astra Rule #2): only join positionally when 1-to-1 unambiguous!
        const cardinalityMatch = resultSteps.length === rawCalls.length;
        const groupCalls = [];
        for (let k = 0; k < rawCalls.length; k++) {
          const rc = rawCalls[k];
          const norm = normalizeExecutableAction({ provider: 'antigravity', rawName: rc?.name, rawInput: rc?.args });
          if (!norm.ok) { noteExcluded(norm.reason); continue; }
          const sc = screenText(JSON.stringify(norm.action));
          if (!sc.clean) { noteExcluded('privacy_quarantined_call'); continue; }

          const resStep = cardinalityMatch ? resultSteps[k] : null;
          let resText = null;
          let isErr = false;
          if (resStep && resStep.content !== undefined) {
            const rawOut = typeof resStep.content === 'string' ? resStep.content : JSON.stringify(resStep.content);
            const rsc = screenText(rawOut);
            resText = rsc.clean ? rawOut : '[quarantined-observation]';
            if (resStep.status === 'ERROR' || (norm.action.op === 'shell.run' && /Command exited with code [1-9]/i.test(rawOut))) {
              isErr = true;
              if (rsc.clean) {
                const firstErr = rawOut.split('\n').find((l) => /exited with code [1-9]|Error:|Exception/i.test(l)) || rawOut.slice(0, 160);
                failureSignals.push(sanitizeMetadataText(firstErr).slice(0, 160));
              }
            }
          }
          const syntheticId = `agy_${st.step_index ?? i}_${k}`;
          const callRec = { callId: syntheticId, rawTool: String(rc?.name), action: norm.action, result: resText, isError: isErr, cardinalityVerified: cardinalityMatch };
          groupCalls.push(callRec);
          callById.set(syntheticId, callRec);
        }
        if (!cardinalityMatch) unmatchedResults += Math.abs(resultSteps.length - rawCalls.length);

        if (groupCalls.length > 0) {
          assistantGroups.push({
            turnIndex: assistantGroups.length,
            model: detectedModel || 'antigravity',
            summary: '',
            summarySource: st.thinking ? 'thought_present_needs_annotator' : 'none',
            rawThoughtChars: st.thinking ? String(st.thinking).length : 0,
            calls: groupCalls,
          });
        }
        i = j;
        continue;
      }
      i++;
    }
  }

  let totalCalls = 0;
  let joinedCalls = 0;
  let danglingCalls = 0;
  for (const g of assistantGroups) {
    for (const c of g.calls) {
      totalCalls++;
      if (c.result !== null) joinedCalls++;
      else danglingCalls++;
    }
  }

  const eligibility = classifySourceEligibility(detectedModel || source);
  const hasGoal = userMessages.length > 0;
  const completeAccounting = totalCalls > 0 && danglingCalls === 0 && unmatchedResults === 0;

  return {
    ok: hasGoal && totalCalls > 0,
    ...(hasGoal && totalCalls > 0 ? {} : { reason: !hasGoal ? 'no_user_goal' : 'no_executable_calls' }),
    schema: COT_PROXY_SCHEMA_VERSION,
    sessionId,
    source,
    detectedModel: detectedModel || source,
    eligibility,
    // NEVER falsely mark an ungraded session as resolved! Independent checkout grader must upgrade this later.
    outcomeStatus: 'unverified_session',
    userMessageCount: userMessages.length,
    userMessages,
    assistantTurnCount: assistantGroups.length,
    totalCalls,
    joinedCalls,
    danglingCalls,
    unmatchedResults,
    completeAccounting,
    malformedLines,
    privacyHits,
    excludedTools,
    failureSignals: failureSignals.slice(0, 50),
    terminalAssistantText,
    assistantGroups,
  };
}

export function inspectSessionFile(filePath, { source } = {}) {
  const snap = readStableFileText(filePath);
  if (!snap.ok) return { ok: false, reason: snap.reason };
  const lines = snap.text.split('\n');
  const sessionId = crypto.createHash('sha256').update(filePath).digest('hex').slice(0, 12);
  return parseEpisodeFromLines(lines, { source, sessionId });
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

/**
 * Reconstruct one complete real episode from each of Codex, Claude, and Antigravity
 * and verify 100% call/result accounting (Joint Action Plan Step 1 confirmation gate).
 */
export function runThreeProviderSmokeReconstruction({ outDir = resolveTrainingDataDir() } = {}) {
  const home = os.homedir();
  const findNewest = (root, filterFn, maxDepth = 4) => {
    if (!fs.existsSync(root)) return [];
    const hits = [];
    const walk = (d, depth = 0) => {
      if (depth > maxDepth) return;
      let entries = [];
      try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const full = path.join(d, e.name);
        if (e.isDirectory()) walk(full, depth + 1);
        else if (e.isFile() && filterFn(e.name, full)) {
          try {
            const st = fs.statSync(full);
            if (st.size >= 4096 && st.size <= 20 * 1024 * 1024) hits.push({ full, mtime: st.mtimeMs, size: st.size });
          } catch {}
        }
      }
    };
    walk(root);
    return hits.sort((a, b) => b.mtime - a.mtime);
  };

  const candidates = {
    codex: findNewest(path.join(home, '.codex', 'sessions'), (n) => n.endsWith('.jsonl'), 4),
    claude: findNewest(path.join(home, '.claude', 'projects'), (n) => n.endsWith('.jsonl'), 4),
    antigravity: findNewest(path.join(home, '.gemini', 'antigravity', 'brain'), (n) => n === 'transcript_full.jsonl' || n === 'transcript.jsonl', 4),
  };

  const results = {};
  for (const [provider, list] of Object.entries(candidates)) {
    let best = null;
    for (const item of list.slice(0, 15)) {
      const ep = inspectSessionFile(item.full, { source: provider });
      if (!ep.ok) continue;
      if (!best || (ep.completeAccounting && !best.completeAccounting) || (ep.completeAccounting === best.completeAccounting && ep.joinedCalls > best.joinedCalls)) {
        best = {
          provider,
          sessionId: ep.sessionId,
          detectedModel: ep.detectedModel,
          sourceClass: ep.eligibility.sourceClass,
          outcomeStatus: ep.outcomeStatus,
          userMessageCount: ep.userMessageCount,
          assistantTurnCount: ep.assistantTurnCount,
          totalCalls: ep.totalCalls,
          joinedCalls: ep.joinedCalls,
          danglingCalls: ep.danglingCalls,
          unmatchedResults: ep.unmatchedResults,
          completeAccounting: ep.completeAccounting,
          privacyHits: ep.privacyHits,
          excludedTools: ep.excludedTools,
          apiSummaryTurns: ep.assistantGroups.filter((g) => g.summarySource === 'provider_api_summary').length,
        };
        if (ep.completeAccounting && ep.joinedCalls >= 5) break;
      }
    }
    results[provider] = best || { ok: false, reason: 'no_reconstructed_episode_found' };
  }

  return withOwnedLock(path.join(outDir, 'cot-proxy.lock'), () => {
    const out = {
      schema: COT_PROXY_SCHEMA_VERSION,
      generatedAt: new Date().toISOString(),
      threeProviderReconstruction: results,
    };
    writeJsonAtomic(path.join(outDir, 'cot-proxy-v2-reconstruction.json'), out);
    return out;
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  console.log(JSON.stringify(runThreeProviderSmokeReconstruction(), null, 2));
}
