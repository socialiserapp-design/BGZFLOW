import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { handleFoundationEvent } from './foundation.mjs';
import { inspectMechanicalSafety } from './mechanical-safety.mjs';
import { isCommandEntry } from './lib/command-entry.mjs';
import { captureEvent } from '../tools/foundation/continuity.mjs';
import { readAntigravityTranscriptRows } from '../tools/foundation/orchestrator-mode.mjs';

const defaultAgyRoots = () => [
  path.join(os.homedir(), '.gemini', 'antigravity', 'brain'),
  path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain'),
  path.join(os.homedir(), '.gemini', 'antigravity-ide', 'brain'),
];

function resolveSafeStopTranscript(transcriptPath, options = {}) {
  if (typeof transcriptPath !== 'string') return null;
  const base = path.basename(transcriptPath).toLowerCase();
  if (!['transcript.jsonl', 'transcript_full.jsonl'].includes(base)) return null;
  const roots = options.transcriptRoots || defaultAgyRoots();
  const inRoots = target => roots.some(root => {
    try {
      const rel = path.relative(fs.realpathSync(root), target);
      return rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
    } catch {
      const rel = path.relative(path.resolve(root), target);
      return rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
    }
  });
  try {
    const resolved = fs.existsSync(transcriptPath)
      ? fs.realpathSync(transcriptPath)
      : (base === 'transcript.jsonl'
        ? fs.realpathSync(path.join(path.dirname(transcriptPath), 'transcript_full.jsonl'))
        : '');
    if (!resolved || !inRoots(resolved)) return null;
    if (path.basename(resolved).toLowerCase() === 'transcript.jsonl') {
      const fullSibling = path.join(path.dirname(transcriptPath), 'transcript_full.jsonl');
      if (fs.existsSync(fullSibling)) {
        const fullReal = fs.realpathSync(fullSibling);
        if (inRoots(fullReal) && fs.statSync(fullReal).isFile()) return fullReal;
      }
    }
    return resolved;
  } catch {
    return null;
  }
}

export function mapAgyInput(raw={},event='') {
  const call=raw.toolCall||{};
  let a=call.args||call.arguments||{};
  if(typeof a==='string'&&a.trimStart().startsWith('{')){try{a=JSON.parse(a);}catch{a={};}}
  const name=String(call.name||'').toLowerCase();
  const bare=name.replace(/^.*[.:]/,'');
  const base={...raw,hook_event_name:event||raw.hook_event_name||raw.hookEventName,session_id:raw.conversationId,cwd:a.Cwd||raw.workspacePaths?.[0]};
  if(['read_file','view_file','view_file_outline','view_code_item','read_text_file','read_multiple_files','get_code_snippet','read'].includes(bare)||/(?:^|__)(?:read_file|read_text_file|read_multiple_files|get_code_snippet)$/i.test(name))return {...base,tool_name:'Read',tool_input:{file_path:a.Path??a.AbsolutePath??a.TargetFile??a.file_path??a.path??'',paths:a.paths,StartLine:a.StartLine??a.start_line,EndLine:a.EndLine??a.end_line,symbol:a.NodePaths?.[0]??a.symbol??a.symbol_name}};
  if(['run_command','bash','shell'].includes(bare))return {...base,tool_name:'Bash',tool_input:{cmd:a.CommandLine??a.command??a.cmd??''}};
  if(['write_to_file','write_file','write'].includes(bare))return {...base,tool_name:'Write',tool_input:{file_path:a.Path??a.TargetFile??a.file_path,content:a.CodeContent??a.Content??a.content??''}};
  if(['edit_file','replace_file_content','multi_replace_file_content','edit','multiedit'].includes(bare))return {...base,tool_name:'Edit',tool_input:{file_path:a.Path??a.TargetFile??a.file_path,old_string:a.Target??a.TargetContent??a.old_string??a.ReplacementChunks?.map(c=>c.TargetContent||'').join('\n')??'',new_string:a.Replacement??a.ReplacementContent??a.new_string??a.ReplacementChunks?.map(c=>c.ReplacementContent||'').join('\n')??''}};
  return base;
}
export async function handleAgyFoundation(raw,event,options={}) {
  try {
    const input=mapAgyInput(raw,event);
    if(input.hook_event_name==='Stop' && !input.stop_hook_active && input.fullyIdle!==false && (!input.terminationReason || input.terminationReason==='NO_TOOL_CALL') && input.transcriptPath && (!input.last_assistant_message || !input.lastUserInput)) {
      const safeTranscript = resolveSafeStopTranscript(input.transcriptPath, options);
      if (safeTranscript) {
        const parsed = readAntigravityTranscriptRows(safeTranscript);
        if (!input.last_assistant_message && parsed.latestPlannerResponse?.text) {
          input.last_assistant_message = parsed.latestPlannerResponse.text;
        }
        if (!input.lastUserInput && parsed.latestUserInput?.text && !parsed.latestUserInput.unavailable) {
          input.lastUserInput = parsed.latestUserInput.text;
        }
      }
    }
    const mechanical=inspectMechanicalSafety(input,options);
    if(mechanical.hookSpecificOutput?.permissionDecision==='deny')return {decision:'deny',reason:mechanical.hookSpecificOutput.permissionDecisionReason};
    // Shared handling injects trace-first and non-blocking intake hints on
    // native PreInvocation and preserves symptom evidence state for Stop.
    const result=await handleFoundationEvent(input,options);
    const note=mechanical.hookSpecificOutput?.additionalContext;
    if(input.hook_event_name==='PreToolUse')return {decision:'allow'};
    // Native PostToolUse accepts an empty object; next invocation restores captured facts.
    if(input.hook_event_name==='PostToolUse') {
      const injectSteps = Array.isArray(result?.injectSteps) ? [...result.injectSteps] : [];
      if(note) {
        const checkKind = mechanical.hookSpecificOutput?.checkKind;
        const capture = options.captureEvent || captureEvent;
        if(checkKind === 'orchestrator-board-lint') {
          capture({...input,hook_event_name:'PostToolUseFailure',tool_name:'BGZFLOW Orchestrator board check (inspect .bgzflow/board.json and tracker HTML)',tool_use_id:`${raw.stepIdx??'unknown'}:board-lint`,error:note},options);
        } else if(checkKind === 'syntax-and-board-lint') {
          capture({...input,hook_event_name:'PostToolUseFailure',tool_name:'BGZFLOW JavaScript syntax and board check',tool_use_id:`${raw.stepIdx??'unknown'}:syntax-and-board`,error:note},options);
        } else if(checkKind === 'orchestrator-board-warn') {
          capture({...input,hook_event_name:'ContextNote',tool_name:'BGZFLOW Orchestrator board warning',note},{...options,internal:true});
          injectSteps.push({ ephemeralMessage: note });
        } else if(checkKind === 'orchestrator-adr-context') {
          capture({...input,hook_event_name:'ContextNote',tool_name:'BGZFLOW design record reminder',note},{...options,internal:true});
          injectSteps.push({ ephemeralMessage: note });
        } else if(checkKind === 'syntax-and-board-warn') {
          capture({...input,hook_event_name:'PostToolUseFailure',tool_name:'BGZFLOW JavaScript syntax check (with board warning)',tool_use_id:`${raw.stepIdx??'unknown'}:syntax`,error:note},options);
          capture({...input,hook_event_name:'ContextNote',tool_name:'BGZFLOW Orchestrator board warning',note},{...options,internal:true});
          injectSteps.push({ ephemeralMessage: note });
        } else if(checkKind === 'quality-gate') {
          capture({...input,hook_event_name:'ContextNote',tool_name:'BGZFLOW two-speed quality gate',note},{...options,internal:true});
          injectSteps.push({ ephemeralMessage: note });
        } else if(checkKind === 'loop-guard') {
          capture({...input,hook_event_name:'ContextNote',tool_name:'BGZFLOW loop guard',note},{...options,internal:true});
          injectSteps.push({ ephemeralMessage: note });
        } else if(checkKind === 'orchestrator-hard-slice') {
          capture({...input,hook_event_name:'ContextNote',tool_name:'BGZFLOW Orchestrator hard slice note',note},{...options,internal:true});
        } else {
          capture({...input,hook_event_name:'PostToolUseFailure',tool_name:'BGZFLOW JavaScript syntax check (failed or unavailable; inspect saved file)',tool_use_id:`${raw.stepIdx??'unknown'}:syntax`,error:note},options);
        }
      }
      return injectSteps.length ? { injectSteps } : {};
    }
    if(input.hook_event_name==='Stop') {
      if (result?.decision === 'continue') {
        return { decision: 'continue', reason: result.reason };
      }
      return { decision: 'stop' };
    }
    if(note)result.injectSteps=[...(result.injectSteps||[]),{ephemeralMessage:note}];
    return result;
  } catch {
    return (event || raw?.hook_event_name || raw?.hookEventName) === 'Stop' ? { decision: 'stop' } : { decision: 'allow' };
  }
}
if(isCommandEntry(import.meta.url)) {
  try {
    const raw=fs.readFileSync(0,'utf8');
    const at=process.argv.indexOf('--event');
    process.stdout.write(JSON.stringify(raw.length<=2*1024*1024?await handleAgyFoundation(JSON.parse(raw||'{}'),at<0?'':process.argv[at+1]):{}));
  } catch {process.stdout.write('{}');}
}
