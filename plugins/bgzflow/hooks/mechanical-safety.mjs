import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isCommandEntry } from './lib/command-entry.mjs';
import { containsObviousSecret } from './lib/obvious-secret.mjs';
import { inspectOrchestratorGuard } from '../tools/foundation/orchestrator-mode.mjs';
import { lintOrchestratorBoard } from '../tools/foundation/orchestrator-linter.mjs';
import { resolveGitRoot, loadArchitectureContract, checkArchitecturePath, runFastEditQualityCheck, DEFAULT_MAX_FILE_LINES } from '../tools/foundation/quality-gate.mjs';
import { isGeneratedOrVendoredPath } from '../tools/foundation/standard-checks.mjs';
import { LOOP_GUARD_MARK, createLoopGuard, isGuardRecoveryCommand, isLoopGuardEnabled, loadGuardState, loopGuardClearHint, loopGuardStatePath, saveGuardState } from '../tools/foundation/loop-guard.mjs';
import { fileURLToPath } from 'node:url';
import { readLedgerSessionKey, recordObservedRead, recordObservedExecution, verifyReadBeforeEdit, extractReadTargets, postToolUseCapturesReads, extractShellReadFiles } from './lib/read-ledger.mjs';
import { findOneHopBlastRadius, renderBlastRadiusHint } from '../tools/foundation/ast-blast-radius.mjs';

const within = (root, file) => { const r=path.relative(root,file); return r==='' || (r!=='..'&&!r.startsWith(`..${path.sep}`)&&!path.isAbsolute(r)); };
function canonical(file) {
  let p=path.resolve(file), suffix=[];
  while(!fs.existsSync(p)) { const parent=path.dirname(p); if(parent===p) break; suffix.unshift(path.basename(p)); p=parent; }
  return path.join(fs.realpathSync.native(p),...suffix);
}
const deny = message => ({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:message}});
const context = (event,message,checkKind=null) => ({hookSpecificOutput:{hookEventName:event,...(checkKind?{checkKind}:{}),additionalContext:message}});

// Native custom apply_patch input is text; command-tool inputs can wrap that text
// in input/patch, and Antigravity supplies the same arguments via toolCall.args.
// This intentionally does not interpret shell commands or arbitrary action DSLs.
function toolArguments(input) {
  const raw=input.tool_input??input.toolInput??input.toolCall?.args??input.toolCall?.arguments??{};
  if(typeof raw==='string'&&raw.trimStart().startsWith('{')) {
    try {return JSON.parse(raw);} catch {return raw;}
  }
  return raw;
}
function patchActions(text) {
  if(typeof text!=='string')return null;
  const lines=text.trim().replaceAll('\r\n','\n').split('\n');
  if(lines[0]?.trim()!=='*** Begin Patch')return null;
  const actions=[];let current=null,ended=false;
  for(let index=1;index<lines.length;index++) {
    const line=lines[index];
    if(line==='*** End Patch') {ended=true;break;}
    const header=/^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);
    if(header) {
      current={path:header[2],savedPath:header[1]==='Delete'?null:header[2],kind:header[1].toLowerCase(),content:[],removed:[]};
      actions.push(current);continue;
    }
    if(line.startsWith('*** Move to: ')) {
      if(!current||current.savedPath===null)return null;
      current.savedPath=line.slice('*** Move to: '.length);continue;
    }
    if(current&&line.startsWith('+'))current.content.push(line.slice(1));
    else if(current&&line.startsWith('-'))current.removed.push(line.slice(1));
  }
  return ended&&actions.length?actions:null;
}
function fileActions(tool,args) {
  if(/(?:^|[.:]|__)apply_patch$/i.test(tool))return patchActions(typeof args==='string'?args:args?.input??args?.patch);
  if(!/(?:^|[.:]|__)(?:Write|Edit|MultiEdit|write_file|write_to_file|edit_file|replace_file_content|multi_replace_file_content)$/i.test(tool))return undefined;
  if(!args||typeof args!=='object'||Array.isArray(args))return null;
  const file=args.file_path??args.filePath??args.path??args.Path??args.TargetFile??args.targetFile??args.file;
  const isFullWrite=/(?:^|[.:]|__)(?:Write|write_file|write_to_file)$/i.test(tool);
  const chunks=Array.isArray(args.ReplacementChunks)
    ? args.ReplacementChunks.map(c=>(typeof c==='string'?c:(c?.ReplacementContent??c?.replacement_content??c?.new_string??''))).join('\n')
    : null;
  const oldChunks=Array.isArray(args.ReplacementChunks)
    ? args.ReplacementChunks.map(c=>(typeof c==='string'?'':(c?.TargetContent??c?.target_content??c?.old_string??''))).join('\n')
    : null;
  const content=args.content??args.Content??args.code_content??args.CodeContent??args.new_string??args.new_text??args.replacement??args.Replacement??args.replacement_content??args.ReplacementContent??chunks??(Array.isArray(args.edits)?args.edits.map(e=>e?.new_string??e?.new_text??'').join('\n'):'');
  const oldContent=args.old_string??args.old_text??args.target??args.Target??args.target_content??args.TargetContent??oldChunks??(Array.isArray(args.edits)?args.edits.map(e=>e?.old_string??e?.old_text??'').join('\n'):'');
  return typeof file==='string'?[{path:file,savedPath:file,kind:isFullWrite?'write':'edit',content:[content],removed:isFullWrite?[]:[oldContent]}]:null;
}

const GOD_FILE_CODE_EXT=/\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|swift|kt|java|cs|rb|php|vue|svelte)$/i;
const GOD_FILE_TEST_RE=/(?:^|\/)(?:__tests__|tests?|__mocks__|fixtures|mocks|e2e)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const countTextLines=text=>{const s=String(text||'');if(!s)return 0;const n=s.split(/\r?\n/);return n[n.length-1]===''?n.length-1:n.length;};

function hasGodFileWaiver(gitRoot,rel,env) {
  const envVal=String(env?.BGZFLOW_GODFILE_WAIVER||'').replace(/\\/g,'/');
  if(envVal&&(envVal==='*'||envVal.split(',').some(p=>p.trim()&&rel.endsWith(p.trim())))) return true;
  if(!gitRoot) return false;
  const wf=path.join(gitRoot,'.bgzflow','godfile-waiver.json');
  if(!fs.existsSync(wf)) return false;
  try {
    const parsed=JSON.parse(fs.readFileSync(wf,'utf8'));
    const list=Array.isArray(parsed?.waivers)?parsed.waivers:(Array.isArray(parsed)?parsed:[]);
    const today=new Date().toISOString().slice(0,10);
    return list.some(item=>{
      const target=String(item?.file||'').replace(/\\/g,'/').replace(/^\.\//,'');
      const exp=String(item?.expires||'');
      return target&&(rel===target||rel.endsWith('/'+target))&&(!exp||exp>=today);
    });
  } catch { return false; }
}

function checkGodFileGrowth(action,cwd,env) {
  const file=action.savedPath||action.path;
  if(!file||!GOD_FILE_CODE_EXT.test(file)) return null;
  const target=path.resolve(cwd||process.cwd(),file);
  if(!fs.existsSync(target)||!fs.statSync(target).isFile()) return null;
  const gitRoot=resolveGitRoot(path.dirname(target));
  const rel=gitRoot?path.relative(gitRoot,target).replace(/\\/g,'/'):file.replace(/\\/g,'/');
  if(GOD_FILE_TEST_RE.test(rel)||isGeneratedOrVendoredPath(rel)||rel.startsWith('.bgzflow/')) return null;
  const contract=gitRoot?loadArchitectureContract(gitRoot):null;
  const maxLines=Number(contract?.maxFileLines)>0?Number(contract.maxFileLines):DEFAULT_MAX_FILE_LINES;
  const currentLines=countTextLines(fs.readFileSync(target,'utf8'));
  if(currentLines<=maxLines) return null;
  let delta=0;
  if(action.kind==='write') delta=countTextLines(action.content.join('\n'))-currentLines;
  else if(action.kind==='update') delta=action.content.length-(action.removed?.length||0);
  else delta=countTextLines(action.content.join('\n'))-countTextLines((action.removed||[]).join('\n'));
  if(delta<=0) return null; // Shrinking or splitting a god file is always allowed!
  if(hasGodFileWaiver(gitRoot,rel,env)) return null;
  return `God-file guard blocked growing "${rel}" (${currentLines} lines, limit ${maxLines}, +${delta} net lines). Split responsibilities into a focused module before adding code, or add a time-boxed waiver in .bgzflow/godfile-waiver.json for an approved hotfix.`;
}

// Loop guard: per-session state lives under ~/.bgzflow/loop-guard, never inside a project repo.
// Any disk or JSON problem fails open so the guard can never crash or lock out a live chat.
const LOOP_EVENTS=new Set(['PreToolUse','PostToolUse','PostToolUseFailure']);
const textOf=value=>typeof value==='string'?value:(value==null?'':(JSON.stringify(value)??'').slice(0,4000));
function loopGuardKey(input) {
  const session=input.session_id??input.sessionId??input.conversationId;
  const agent=input.agent_id??input.agentId;
  if(session) return String(session)+(agent?'-'+agent:'');
  return 'cwd-'+crypto.createHash('sha256').update(path.resolve(input.cwd||process.cwd()).toLowerCase()).digest('hex').slice(0,24);
}
function toolOutcome(event,input) {
  const raw=input.tool_response??input.toolResponse??input.tool_result??input.toolResult;
  const response=raw&&typeof raw==='object'?raw:{};
  const error=textOf(input.error??response.error);
  if(event==='PostToolUseFailure') return {ok:false,error:error||'tool failed'};
  if(error) return {ok:false,error};
  if(response.is_error===true||response.isError===true) return {ok:false,error:textOf(response.stderr??response.content)||'tool reported an error'};
  const exit=response.exit_code??response.exitCode??input.exit_code??input.exitCode;
  if(Number.isSafeInteger(exit)&&exit!==0) return {ok:false,error:textOf(response.stderr)||'exit code '+exit};
  return {ok:true};
}
function isRecoveryCall(tool,args) {
  if(!/(?:^|[.:]|__)(?:Bash|Shell|PowerShell|exec_command|run_command)$/i.test(tool)) return false;
  return isGuardRecoveryCommand(typeof args==='string'?args:args?.command??args?.cmd??args?.CommandLine??'');
}
/** PreToolUse: deny a blocked/halted call. Post events: record the outcome and surface strike/escalation notes. */
export function inspectLoopGuard(event,input,tool,args,{env=process.env,loopGuardDir,loopGuardConfig}={}) {
  try {
    if(!LOOP_EVENTS.has(event)||!tool||!isLoopGuardEnabled({env,configPath:loopGuardConfig})||isRecoveryCall(tool,args)) return null;
    const hasSession = Boolean(input.session_id??input.sessionId??input.conversationId);
    if(!hasSession && !loopGuardDir) return null;
    const file=loopGuardStatePath(loopGuardKey(input),{dir:loopGuardDir});
    const guard=createLoopGuard({state:loadGuardState(file).state,model:input.model});
    const call={tool,args:args??{}};
    if(event==='PreToolUse') {
      const result=guard.check(call);
      return result.action==='halt'||result.action==='block'?deny(LOOP_GUARD_MARK+result.reason+' '+loopGuardClearHint(file)):null;
    }
    const outcome=toolOutcome(event,input);
    if(!outcome.ok&&outcome.error.includes(LOOP_GUARD_MARK)) return null;
    const result=guard.record(call,outcome);
    saveGuardState(file,guard.state);
    if(result.action==='allow') return null;
    return context(event,LOOP_GUARD_MARK+result.reason+(result.action==='warn'?'':' '+loopGuardClearHint(file)),'loop-guard');
  } catch { return null; }
}
function withLoopGuard(event,input,tool,args,extra,env,result) {
  const loop=inspectLoopGuard(event,input,tool,args,{env,...extra});
  if(!loop) return result||{};
  const note=result?.hookSpecificOutput?.additionalContext;
  return note?context(event,note+' '+loop.hookSpecificOutput.additionalContext,result.hookSpecificOutput.checkKind):loop;
}

/** A narrow accident guard, not a shell parser or replacement for host permissions. */
export function inspectMechanicalSafety(input={}, {env=process.env,check=spawnSync,...extra}={}) {
  const event=input.hook_event_name||input.hookEventName||input.event;
  const tool=input.tool_name||input.toolName||input.toolCall?.name||'';
  const args=toolArguments(input);
  const actions=fileActions(tool,args);
  const write=actions!==undefined;
  if(event==='PreToolUse'&&actions) {
    if(actions.some(action=>containsObviousSecret(action.content.join('\n'))))return deny('The proposed file write contains a credential-shaped value. Use the approved credential store or an environment reference instead.');
  }
  if(event==='PreToolUse' && /(?:^|[.:]|__)(?:Bash|Shell|PowerShell|exec_command)$/i.test(tool)) {
    const command=String(args.command??args.cmd??'');
    const destructive=/(?:^|[;&|]\s*)(?:rm|rmdir|rd|del|erase|Remove-Item|rimraf)(?:\.exe)?\s+[^\r\n]*(?:-rf|-fr|-r\b|-Recurse\b|--recursive\b|\/s\b)/i.test(command);
    const rootTarget=/(?:^|\s)["']?(?:[a-z]:[\\/]\*?|\/(?:\*)?|~(?:\/\*)?|\$HOME(?:\/\*)?|\$env:USERPROFILE)["']?(?=\s|$)/i.test(command);
    if(destructive&&rootTarget) return deny('This command appears to recursively delete a drive, system or home root. Use a specific verified target within the authorised task.');
  }
  if(event==='PreToolUse' && write && env.BGZFLOW_WRITE_ROOTS) {
    // Only a host/operator-provided allowlist activates this additional path boundary.
    try {
      const roots=JSON.parse(env.BGZFLOW_WRITE_ROOTS);
      if(!Array.isArray(roots)||!roots.length||roots.some(r=>typeof r!=='string'||!path.isAbsolute(r))) throw new Error('invalid roots');
      if(!actions) return deny('The file targets in this write could not be identified. Use a supported typed file edit within the host-configured write locations.');
      const locations=roots.map(canonical);
      for(const file of new Set(actions.flatMap(action=>[action.path,action.savedPath].filter(Boolean)))) {
        const target=canonical(path.resolve(input.cwd||process.cwd(),file));
        if(!locations.some(root=>within(root,target))) return deny('This file is outside the write locations configured by the host. Keep the change within the authorised locations or obtain the missing access.');
      }
    } catch { return deny('The host write-location configuration cannot be verified. Correct that configuration before this file write.'); }
  }
  if(event==='PreToolUse' && actions) {
    for(const action of actions) {
      const file = action.savedPath || action.path;
      if(!file) continue;
      const target = path.resolve(input.cwd||process.cwd(), file);
      if(!fs.existsSync(target)) {
        const gitRoot = resolveGitRoot(path.dirname(target));
        if(gitRoot) {
          const contract = loadArchitectureContract(gitRoot);
          const arch = contract ? checkArchitecturePath(gitRoot, target, contract) : { ok: true };
          if(!arch.ok && arch.finding) return deny(arch.finding.message);
        }
      } else if(!extra.skipGodFileGuard) {
        const godBlock = checkGodFileGrowth(action, input.cwd, env);
        if(godBlock) return deny(godBlock);
      }
      const sessionKey = readLedgerSessionKey(input);
      const activePluginRoot = extra.pluginRoot ?? fileURLToPath(new URL('..', import.meta.url));
      const readHookWired = extra.assumeReadHookActive === true || postToolUseCapturesReads(activePluginRoot);
      const enforceRead = Boolean(sessionKey && readHookWired && env.BGZFLOW_READ_BEFORE_EDIT !== '0' && !extra.skipReadBeforeEdit);
      if(enforceRead && GOD_FILE_CODE_EXT.test(file) && fs.existsSync(target) && fs.statSync(target).isFile()) {
        const readCheck = verifyReadBeforeEdit(sessionKey, target, { cwd: input.cwd, env });
        if(!readCheck.ok) {
          let blast = '';
          try {
            const radius = findOneHopBlastRadius(target, { rootDir: resolveGitRoot(path.dirname(target)) || input.cwd || process.cwd() });
            blast = renderBlastRadiusHint(radius);
          } catch { /* fail-open */ }
          return deny(blast ? `${readCheck.message} ${blast}` : readCheck.message);
        }
      }
    }
  }
  if(event==='PreToolUse') {
    const orch=inspectOrchestratorGuard(input,{...extra,env,check,actions});
    if(orch.hookSpecificOutput?.permissionDecision==='deny')return orch;
    return withLoopGuard(event,input,tool,args,extra,env,null);
  }
  if(event==='PostToolUse') {
    const sessionKey = readLedgerSessionKey(input);
    if(sessionKey) {
      const readTargets = extractReadTargets(tool, args);
      if(readTargets && readTargets.length) {
        for(const rt of readTargets) {
          recordObservedRead(sessionKey, { ...rt, cwd: input.cwd, toolName: tool, env });
        }
      } else if(/(?:^|[.:]|__)(?:Bash|Shell|PowerShell|exec_command|run_command)$/i.test(tool)) {
        const resp = input.tool_response ?? input.toolResponse ?? {};
        const exitCode = Number.isInteger(resp?.exit_code ?? resp?.exitCode ?? input.exit_code)
          ? (resp?.exit_code ?? resp?.exitCode ?? input.exit_code) : 0;
        const shCmd = String(args?.command ?? args?.cmd ?? args?.CommandLine ?? '');
        recordObservedExecution(sessionKey, {
          command: shCmd,
          exitCode,
          toolName: tool,
          isEdit: false,
          env,
        });
        for (const readFile of extractShellReadFiles(shCmd, input.cwd)) {
          recordObservedRead(sessionKey, { filePath: readFile, cwd: input.cwd, toolName: tool, env });
        }
      }
    }
  }
  let fileResult=null;
  if(event==='PostToolUse' && (actions || extra.actions)) {
    const sessionKey = readLedgerSessionKey(input);
    const allActionsList = actions || extra.actions || [];
    if(sessionKey) {
      for(const act of allActionsList) {
        if(act?.savedPath) {
          recordObservedRead(sessionKey, { filePath: act.savedPath, cwd: input.cwd, toolName: tool, env });
          recordObservedExecution(sessionKey, { toolName: tool, isEdit: true, filePath: act.savedPath, exitCode: 0, env });
        }
      }
    }
    const syntaxProblems=new Set();
    const qualityProblems=new Set();
    const orchProblems=new Set();
    let orchCheckKind=null;

    const allActions=actions||extra.actions||[];
    for(const file of new Set(allActions.map(action=>action.savedPath).filter(file=>typeof file==='string'&&/\.(?:mjs|cjs|js)$/i.test(file)))) {
      try {
        const target=path.resolve(input.cwd||process.cwd(),file);
        if(!fs.statSync(target).isFile()) {syntaxProblems.add('An edited JavaScript target is not a saved file and still needs verification.');continue;}
        const result=check(process.execPath,['--check',target],{encoding:'utf8',timeout:5000,windowsHide:true,maxBuffer:128*1024,env:{...env}});
        if(result.error) syntaxProblems.add('The JavaScript syntax check could not complete. This file still needs verification.');
        else if(result.status!==0) syntaxProblems.add('An edited JavaScript file failed the local syntax check. Inspect and fix the syntax before relying on the change.');
      } catch {syntaxProblems.add('An edited JavaScript file could not be checked. Verify the actual saved file before claiming it works.');}
    }
    if(!extra.skipQualityGate) {
      for(const file of new Set(allActions.map(action=>action.savedPath).filter(file=>typeof file==='string'&&/\.(?:ts|tsx|js|jsx|mjs|cjs)$/i.test(file)))) {
        try {
          const target=path.resolve(input.cwd||process.cwd(),file);
          const fast=runFastEditQualityCheck(input.cwd||process.cwd(), target);
          if(!fast.ok && fast.message) qualityProblems.add(fast.message);
        } catch { /* fail-open on PostToolUse quality check */ }
      }
    }
    const lintBoard=extra.lintBoard||(root=>{
      try {
        return lintOrchestratorBoard(root);
      } catch { return ''; }
    });
    const orch=inspectOrchestratorGuard(input,{...extra,env,check,actions:allActions,lintBoard});
    if(orch.hookSpecificOutput?.additionalContext) {
      orchProblems.add(orch.hookSpecificOutput.additionalContext);
      orchCheckKind=orch.hookSpecificOutput.checkKind||'orchestrator-board-lint';
    }
    const allProblems=[...syntaxProblems,...qualityProblems,...orchProblems];
    if(allProblems.length) {
      let checkKind='syntax';
      if(syntaxProblems.size>0&&orchProblems.size>0) {
        checkKind=orchCheckKind==='orchestrator-adr-context'?'syntax':orchCheckKind==='orchestrator-board-warn'?'syntax-and-board-warn':'syntax-and-board-lint';
      } else if(orchProblems.size>0) checkKind=orchCheckKind||'orchestrator-board-lint';
      else if(qualityProblems.size>0 && syntaxProblems.size===0) checkKind='quality-gate';
      else checkKind='syntax';
      fileResult=context(event,allProblems.join(' '),checkKind);
    }
  }
  return withLoopGuard(event,input,tool,args,extra,env,fileResult);
}

if(isCommandEntry(import.meta.url)) {
  try { const raw=fs.readFileSync(0,'utf8'); process.stdout.write(JSON.stringify(raw.length<=2*1024*1024?inspectMechanicalSafety(JSON.parse(raw||'{}')):{})); }
  catch { process.stdout.write('{}'); }
}
