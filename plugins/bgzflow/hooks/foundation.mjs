import { renderMethodDelivery, prepareMethodDelivery } from '../tools/foundation/method-delivery.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isCommandEntry } from './lib/command-entry.mjs';
import { captureEvent, readContinuity, renderContinuity, hasPendingCompaction, claimCompactRestore, claimStageSelection } from '../tools/foundation/continuity.mjs';
import { readProjectRecall, renderProjectRecall } from '../tools/foundation/project-recall.mjs';
import { createFoundationSession, renderFoundationBrief } from '../tools/foundation/session.mjs';
import { readProjectRecordViews, renderRecordView } from '../tools/foundation/record-view.mjs';
import { derivePlanStage, routingEnvironmentFingerprint, routingInputFingerprint, nativeRoutingContext, latestWorkRequest, isContinuationOnly, isConversationOnly } from '../tools/foundation/stage-selection.mjs';
import { resolveProjectRoot } from '../tools/foundation/project-root.mjs';
import { describeToolActivity } from '../tools/foundation/activity-selection.mjs';
import {isAppGeneratedSuggestion,isAutomatedPrompt} from '../tools/foundation/message-origin.mjs';
import {historyDelivery} from '../tools/foundation/history-delivery.mjs';
import {efficiencyBaseline} from '../tools/foundation/efficiency-baseline.mjs';
import {completionReviewGuidance} from '../tools/foundation/completion-review.mjs';
import {projectDecisionFiles} from '../tools/foundation/project-decisions.mjs';
import {renderStartupAdrSummary} from '../tools/foundation/adr.mjs';
import {analyzePromptFence} from '../tools/foundation/prompt-fence.mjs';
import {
  detectOrchestratorDirective,
  inferOrchestratorFromHistory,
  detectLeadCodePolicyDirective,
  inferLeadCodePolicyFromHistory,
  extractCompactedUserRequests,
  readOrchestratorState,
  writeOrchestratorState,
  updateSubagentLifecycle,
  isWorkerInvocation,
  renderOrchestratorContext,
  renderLeadPulse,
  renderFounderPlainEnglishTail,
  isVerifiedCompactionRow,
  computeDeterministicCompactId,
  orchestratorStatePath,
  replayTranscriptIntoState,
  readAntigravityTranscriptRows,
} from '../tools/foundation/orchestrator-mode.mjs';
import {
  inspectFounderOutput,
  isFounderCodeRequest,
  isFounderSymptomReport,
  isFounderLateHour,
  inspectFounderIntakeHints,
  FOUNDER_TRACE_CONTEXT,
  detectCaptureControl,
  loadPlainEnglishConfig,
  buildFounderCorrectionLine,
} from '../tools/foundation/plain-english-gate.mjs';
import {
  resolveCanonicalTracker,
  autoRefreshTrackerOnEvent,
  checkTrackerComplianceOnStop,
} from '../tools/foundation/tracker-guard.mjs';

const eventName = input => input.hook_event_name || input.hookEventName || input.event;
const needsCompactRestore = state => state.events.findLastIndex(item => item.event === 'PostCompact') > state.events.findLastIndex(item => item.event === 'ContextRestored');

function founderIntakeContext(prompt, state, options, restore = false) {
  const trace = isFounderSymptomReport(prompt) || (restore && !prompt && state.lastSymptomReported);
  const rested = new Date(options.now ?? Date.now()) - Date.parse(state.lastHumanAt) >= 2 * 3600000;
  const allowHints = Boolean(state?.enabled || options.localHour !== undefined || options.now !== undefined || options.timestamps !== undefined || options.founderIntake === true);
  const hints = allowHints ? inspectFounderIntakeHints(prompt, {
    now: options.now, localHour: options.localHour,
    activeSince: rested ? undefined : state.activeStretchStartedAt, timestamps: options.timestamps,
  }) : [];
  return [trace ? FOUNDER_TRACE_CONTEXT : '', ...hints].filter(Boolean).join('\n');
}

function projectHistory(input, state, options, { force = false } = {}) {
  if (options.recall !== true) return ''; // Cross-chat lookup is explicit and on demand.
  if (options.recall === false) return '';
  try {
    const recall = readProjectRecall({
      projectRoot: options.projectRoot || input.cwd,
      sessionId: input.session_id || input.sessionId || input.conversationId,
      query: force ? '' : input.prompt || input.user_prompt || input.userPrompt || '',
    }, { ...options, maxSessions: 12, maxFiles: 384, maxBytes: 2 * 1024 * 1024, maxRecords: 16 });
    const project=readProjectRecordViews({projectRoot:options.projectRoot||input.cwd,sessionId:input.session_id||input.sessionId||input.conversationId},options);
    const claim=historyDelivery(state,{ephemeral:Boolean(input.conversationId)});
    const structured=project.sessions.filter(view=>!view.isCurrentSession);
    const nativeBlocks=[];let nativeChars=0;
    for(const view of structured.slice(0,2)){
      const empty={...view,firstHuman:null,humanMessages:[],questions:[],assistantMessages:[],unlinkedAnswers:[],assignments:[],followups:[],operations:[],workers:[],plan:null,proposedPlan:null,planCoverage:null,wrapUp:null,application:null,methodContext:null,summary:null,assistantCoverage:null};
      const rows=['questions','assistantMessages','unlinkedAnswers','assignments','followups','workers'].flatMap(field=>(view[field]||[]).map(item=>({field,item,array:true})));
      rows.push(...view.operations.filter(item=>item.status==='unresolved-recorded-request'&&!recall.records.some(record=>record.eventId===item.request?.source?.eventId)).map(item=>({field:'operations',item,array:true})));
      rows.push(...['plan','proposedPlan','planCoverage','wrapUp','application'].filter(field=>view[field]).map(field=>({field,item:view[field]})));
      for(const {field,item,array} of rows){
        const current={...empty,[field]:array?[item]:item};
        const block=`Separate recorded session ${view.sessionId}; task identity is not automatically merged.\n${renderRecordView(current,{maxChars:2000,includeHuman:false})}`;
        if(nativeChars+block.length>2200)continue; // Unemitted items remain eligible.
        if(claim(`native:${view.sessionId}:${field}:${JSON.stringify(item)}`)){nativeBlocks.push(block);nativeChars+=block.length;}
      }
    }
    const nativeState=nativeBlocks.join('\n\n');
    // Missing history is not a new obligation or a reason to block a reply.
    // Do not repeatedly inject an unchanged view; compaction must restore it.
    let emittedRecords=0;
    const recalled=renderProjectRecall(recall,{maxChars:nativeState?3000:6000,includeRecord:(record,format)=>{
      if(format==='pointer'&&claim.has(`record:${record.kind}:${record.eventId}:body`))return false;
      const emitted=claim(`record:${record.kind}:${record.eventId}:${format}`);if(emitted)emittedRecords++;return emitted;
    }});
    if (!emittedRecords&&!nativeState) return '';
    const context = [emittedRecords?recalled:'',nativeState,project.partial?'Project view is partial; additional sessions may exist.':''].filter(Boolean).join('\n\n');
    const key = createHash('sha256').update(context).digest('hex');
    try{captureEvent({ ...input, hook_event_name: 'ProjectRecall', recall: { key } }, { ...options, internal: true });}catch{/* Prepared context is still returned if its diagnostic record fails. */}
    return context;
  } catch { return ''; }
}

// Selection is not the same thing as delivering every body at once. Keep all
// selected methods discoverable and defer complete bodies which do not fit the
// current context allowance; never truncate a body or drop a requested method.
export { renderMethodDelivery };

function startupGuidance(input, options) {
  const blocks=[];
  const rootContract=fileURLToPath(new URL('../AGENTS.md',import.meta.url));
  const contract=fs.existsSync(rootContract)?rootContract:fileURLToPath(new URL('../rules/AGENTS.md',import.meta.url));
  const projectRoot = options.projectRoot || input.cwd;
  for(const [label,file] of [['BGZFLOW working contract',contract],...projectDecisionFiles(projectRoot,options).map(file=>['Current project decisions',file])]) {
    if(!file)continue;
    try {
      const stat=fs.statSync(file);
      if(stat.size>20000){blocks.push(`${label} is available at ${file}; read its relevant current decisions before dependent work. It was not truncated into an incomplete authority summary.`);continue;}
      blocks.push(`${label}\n${fs.readFileSync(file,'utf8')}`);
    }catch{/* Optional project decisions may not exist. */}
  }
  try {
    const adrSummary=renderStartupAdrSummary(projectRoot);
    if(adrSummary)blocks.push(adrSummary);
  } catch {/* Design records are optional and never block startup. */}
  return blocks.join('\n\n');
}

const defaultAgyTranscriptRoots = () => [
  path.join(os.homedir(), '.gemini', 'antigravity', 'brain'),
  path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain'),
  path.join(os.homedir(), '.gemini', 'antigravity-ide', 'brain'),
];

const isInsideAnyRoot = (file, roots) => roots.some(root => {
  try {
    const resolvedRoot = fs.realpathSync(root);
    const rel = path.relative(resolvedRoot, file);
    return rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
  } catch {
    const rel = path.relative(path.resolve(root), file);
    return rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
  }
});

/**
 * Resolve an Antigravity transcript path inside allowed transcriptRoots,
 * preferring transcript_full.jsonl alongside transcript.jsonl when present.
 */
function resolveSafeAgyTranscript(transcriptPath, options = {}) {
  if (typeof transcriptPath !== 'string') return null;
  const base = path.basename(transcriptPath).toLowerCase();
  if (!['transcript.jsonl', 'transcript_full.jsonl'].includes(base)) return null;
  const roots = options.transcriptRoots || defaultAgyTranscriptRoots();
  try {
    const candidate = fs.existsSync(transcriptPath)
      ? fs.realpathSync(transcriptPath)
      : (base === 'transcript.jsonl'
        ? fs.realpathSync(path.join(path.dirname(transcriptPath), 'transcript_full.jsonl'))
        : '');
    if (!candidate || !isInsideAnyRoot(candidate, roots)) return null;
    let file = candidate;
    if (path.basename(file).toLowerCase() === 'transcript.jsonl') {
      const fullSibling = path.join(path.dirname(transcriptPath), 'transcript_full.jsonl');
      try {
        if (fs.existsSync(fullSibling)) {
          const fullReal = fs.realpathSync(fullSibling);
          if (isInsideAnyRoot(fullReal, roots) && fs.statSync(fullReal).isFile()) {
            file = fullReal;
          }
        }
      } catch { /* keep transcript.jsonl */ }
    }
    return file;
  } catch {
    return null;
  }
}

function extractGenericAssistantText(row) {
  if (!row || typeof row !== 'object') return '';
  if (row.type === 'assistant' || row.role === 'assistant' || row.message?.role === 'assistant') {
    const body = row.message?.content ?? row.content ?? row.text ?? row.output_text;
    if (typeof body === 'string') return body;
    if (Array.isArray(body)) {
      return body
        .map(b => (typeof b === 'string' ? b : (b?.type === 'thinking' || b?.type === 'tool_use' ? '' : (b?.text || b?.output_text || ''))))
        .filter(Boolean)
        .join('\n');
    }
  }
  if (row.type === 'response_item' && row.payload?.type === 'message' && row.payload?.role === 'assistant') {
    const content = row.payload.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content.map(b => b?.text || '').filter(Boolean).join('\n');
    }
  }
  return '';
}

function readTailAssistantMessage(transcriptPath, options = {}) {
  if (typeof transcriptPath !== 'string' || !transcriptPath.trim()) return '';
  let fd;
  try {
    const file = fs.realpathSync(transcriptPath);
    if (Array.isArray(options.transcriptRoots) && !isInsideAnyRoot(file, options.transcriptRoots)) return '';
    if (!fs.statSync(file).isFile()) return '';
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const length = Math.min(size, 2 * 1024 * 1024);
    const bytes = Buffer.alloc(length);
    fs.readSync(fd, bytes, 0, length, size - length);
    const lines = bytes.toString('utf8').split('\n');
    if (size > length) lines.shift();
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      if (!line || (!line.includes('assistant') && !line.includes('PLANNER_RESPONSE'))) continue;
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      const text = extractGenericAssistantText(row);
      if (text && text.trim()) return text;
    }
  } catch { /* unreadable transcript must never block Stop */ }
  finally { if (fd !== undefined) fs.closeSync(fd); }
  return '';
}

function prepareStopInput(input, options = {}) {
  if (eventName(input) !== 'Stop') return input;
  const next = { ...input };
  if (typeof next.transcriptPath === 'string') {
    const safeFile = resolveSafeAgyTranscript(next.transcriptPath, options);
    if (safeFile) {
      try {
        const projectRoot = resolveProjectRoot(next, options);
        const stateFile = orchestratorStatePath({ ...next, session_id: next.session_id || next.conversationId, cwd: projectRoot }, { ...options, projectRoot });
        if (stateFile && !fs.existsSync(stateFile) && options.replayOnMissing !== false) {
          replayTranscriptIntoState(safeFile, projectRoot, next.session_id || next.conversationId, { ...options, projectRoot, env: options.env || process.env });
        }
      } catch { /* fail-safe */ }
      if (!next.last_assistant_message || !next.lastUserInput) {
        const parsed = readAntigravityTranscriptRows(safeFile);
        if (!next.last_assistant_message && parsed.latestPlannerResponse?.text) {
          next.last_assistant_message = parsed.latestPlannerResponse.text;
        }
        if (!next.lastUserInput && parsed.latestUserInput?.text && !parsed.latestUserInput.unavailable) {
          next.lastUserInput = parsed.latestUserInput.text;
        }
      }
    }
  }
  if (!next.last_assistant_message && typeof next.transcript_path === 'string') {
    const text = readTailAssistantMessage(next.transcript_path, options);
    if (text) next.last_assistant_message = text;
  }
  return next;
}

// Antigravity PreInvocation contains no prompt. Only its explicit human rows
// may become user messages; SDK-injected context must never impersonate a user.
export function prepareNativeInput(input, options = {}) {
  if (eventName(input) !== 'PreInvocation') return input;
  const normalized = { ...input, hook_event_name: 'UserPromptSubmit', session_id: input.conversationId, cwd: options.projectRoot || input.workspacePaths?.[0] };
  const file = resolveSafeAgyTranscript(input.transcriptPath, options);
  if (!file) return normalized;
  let fd;
  try {
    const projectRoot = resolveProjectRoot(normalized, options);
    const stateFile = orchestratorStatePath(normalized, { ...options, projectRoot });
    if (stateFile && !fs.existsSync(stateFile) && options.replayOnMissing !== false) {
      replayTranscriptIntoState(file, projectRoot, normalized.session_id, { ...options, projectRoot, env: options.env || process.env });
    }
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const length = Math.min(size, 2 * 1024 * 1024);
    const bytes = Buffer.alloc(length); fs.readSync(fd, bytes, 0, length, size - length);
    const lines = bytes.toString('utf8').split('\n');
    if (size > length) lines.shift();
    let compactId = null;
    let compactedUserRequests = [];
    let latestPromptResult = null;
    for (let index = lines.length - 1; index >= 0; index--) {
      const line = lines[index];
      if (!line || (!line.includes('SYSTEM') && !line.includes('USER_INPUT'))) continue;
      let row; try { row = JSON.parse(line); } catch { continue; }
      if (!compactId && isVerifiedCompactionRow(row)) {
        compactId = computeDeterministicCompactId(row, index);
        compactedUserRequests = extractCompactedUserRequests(row.content);
      }
      if (!latestPromptResult && row.type === 'USER_INPUT' && row.source === 'USER_EXPLICIT' && typeof row.content === 'string') {
        // Current native CLI wraps the request and host-added settings in one row.
        // Only the actual request is a user decision; added host metadata is not.
        let prompt = row.content;
        if (prompt.startsWith('<USER_REQUEST>')) {
          // The final valid boundary preserves literal wrapper examples in the
          // user's own text. Unknown/malformed wrappers are not human authority.
          const boundaries = [...prompt.matchAll(/<\/USER_REQUEST>\s*(?=<(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>|$)/g)];
          const boundary = boundaries.at(-1);
          if (!boundary) {
            latestPromptResult = { native_prompt_unavailable: true };
            continue;
          }
          prompt = prompt.slice('<USER_REQUEST>'.length, boundary.index).replace(/^\r?\n/, '').replace(/\r?\n$/, '');
        }
        latestPromptResult = {
          prompt,
          source_message_id: String(row.step_index ?? row.created_at ?? index),
          message_truncated: Boolean(row.truncated_fields && Object.keys(row.truncated_fields).length),
        };
      }
      if (compactId && latestPromptResult) break;
    }
    const compactFields = {
      ...(compactId ? { native_compact_id: compactId } : {}),
      ...(compactedUserRequests.length ? { compacted_user_requests: compactedUserRequests } : {}),
    };
    if (latestPromptResult) {
      return { ...normalized, ...latestPromptResult, ...compactFields };
    }
    if (compactId || compactedUserRequests.length) return { ...normalized, ...compactFields };
  } catch { /* Unavailable transcript must not block a native invocation. */ }
  finally { if (fd !== undefined) fs.closeSync(fd); }
  return normalized;
}

function prepareMethods(selection,input,options,config={}) {
  const state=config.state||readContinuity(input,options);
  const reset=state.events.findLastIndex(event=>event.event==='PostCompact'||(event.event==='SessionStart'&&['compact','clear'].includes(event.source)));
  const observed=new Set(input.conversationId?[]:state.events.slice(reset+1).flatMap(event=>(event.delivery?.methods||[]).filter(item=>item.provided||item.procedureProvided).map(item=>item.version)));
  const claims=historyDelivery(state,{ephemeral:Boolean(input.conversationId)});
  const selected=(selection.selected||[]).filter(entry=>!entry.version||(!observed.has(entry.version)&&!claims.has(`method:${entry.version}`)));
  if(!selected.length)return '';
  const result=prepareMethodDelivery({...selection,selected},{loadSelectedSkills:config.loadSelectedSkills,bodyBudget:config.bodyBudget});
  for(const method of result.delivery.methods)if(method.version&&(method.provided||method.procedureProvided))claims(`method:${method.version}`);
  captureEvent({...input,hook_event_name:'MethodContextPrepared',delivery:result.delivery},{...options,internal:true});
  return result.text;
}

async function chooseMethods(input, state, options) {
  if (options.route === false) return '';
  // Native automatic routing honours the private owner switch before discovery
  // or model work. An injected decider is an explicit trusted embedding/test
  // implementation; the built-in provider independently checks before HTTP.
  if(!options.routing?.decide){
    let disabled=true;
    try{disabled=JSON.parse(fs.readFileSync(path.join(os.homedir(),'.bgzflow','auto-routing.json'),'utf8')).enabled!==true;}
    catch{/* No explicit owner opt-in: selection stays local. */}
    if(disabled)return historyDelivery(state,{ephemeral:Boolean(input.conversationId)})('automatic-paid-routing-off')?'Automatic paid Jev routing is disabled by the owner. Choose relevant methods with the current agent; do not call or retry Jev automatically. Explicit on-demand use remains available within the user’s authority.':'';
  }
  try {
    const [{ discoverCatalog }, { selectRoute, loadSelectedSkills }] = await Promise.all([
      import('../tools/foundation/catalog.mjs'), import('../tools/foundation/router.mjs'),
    ]);
    const config = options.routing || {};
    const pluginRoot = fileURLToPath(new URL('../', import.meta.url));
    const catalog = config.catalog || await discoverCatalog({ projectRoot: options.projectRoot || input.cwd, pluginRoot, cacheFile: path.join(os.homedir(), '.bgzflow', 'cache', 'catalog.json'), ...config.discovery });
    const incoming = input.prompt || input.user_prompt || input.userPrompt || '';
    const request = isContinuationOnly(incoming)?latestWorkRequest(state)?.message||incoming:incoming;
    const stage = config.stage || derivePlanStage(state)?.stage || 'current-request';
    const host=options.host||{capabilities:async()=>({models:config.availableModels||[],tools:config.policy?.availableTools})};
    let capabilities={};try{capabilities=await host.capabilities?.()||{};}catch{/* Unknown remains unknown. */}
    const session = createFoundationSession({ projectRoot: options.projectRoot || input.cwd, sessionId: input.session_id || input.sessionId || input.conversationId, storageRoot: options.storageRoot, host: {...host,capabilities:async()=>capabilities} });
    const privateCatalog=session.privateCatalogue();
    const environmentKey=routingEnvironmentFingerprint({catalog,privateCatalog,capabilities,policy:config.policy||{},explicitSkills:config.explicitSkills||[],budget:config.budget||{},stage});
    const taskContext = config.taskContext ?? nativeRoutingContext(state);
    const routingInputKey=routingInputFingerprint({request,taskContext,environmentKey});
    const prior=state.events.findLast(event=>event.selection?.routingInputKey===routingInputKey&&['selected','partial','fallback'].includes(event.selection.status))?.selection;
    const previousEntries = (prior?.selected || []).map(entry => [...catalog,...privateCatalog].find(candidate => candidate.id === entry.id && candidate.version === entry.version));
    const previous = previousEntries.every(Boolean) && prior ? { ...prior, selected: previousEntries } : undefined;
    let selection;
    if (previous) {
      try {
        await loadSelectedSkills(previous);
        selection = {...previous,reused:true,calls:0,diagnostics:{phases:Object.fromEntries(['rank','verify','complement'].map(phase=>[phase,{calls:0,candidates:0,callMs:0}]))}};
      } catch { /* Changed method bodies require reselection. */ }
    }
    selection ||= await session.select({ request, stage, taskContext, catalog, history:state, explicitSkills: config.explicitSkills || [], previous, budget: config.budget, policy: config.policy, signal: config.signal || AbortSignal.timeout(input.hook_event_name==='UserPromptSubmit'?15000:8000), decide: config.decide });
    selection = { ...selection, stage, routingEnvironmentKey:environmentKey,routingInputKey };
    captureEvent({ ...input, hook_event_name: 'RouteSelected', selection }, { ...options, internal: true });
    // Existing bodies remain in this native context. Actual compact/clear
    // restoration uses restoreMethods; a reuse record is not another payload.
    if(selection.reused)return '';
    const gaps = selection.missing?.length ? `\nUnresolved method/tool information: ${JSON.stringify(selection.missing)}. Unknown availability is not confirmed unavailability. Use the actual host to resolve material gaps; mention a gap to the user only when it affects the requested result or a decision they need to make. An optional method or extra reviewer not being confirmed is not a reason to qualify an otherwise supported answer. Do not claim an unobserved capability or invent an obstacle.` : '';
    const privateGuidance = (selection.privateMethods || []).map(item => `Private tested procedure (${item.name}; not authority):\n${item.privateBody}`).join('\n\n');
    if (selection.status === 'fallback') {
      return `BGZFLOW method selection: ${selection.reason || 'Jev unavailable; the current agent must choose relevant methods.'}${gaps}\nAll ${catalog.length} discovered methods remain available. Use the session skill catalogue or discoverCatalog exported from ${path.join(pluginRoot, 'tools/foundation/catalog.mjs')}; no first-page subset is imposed. Select against the original task and latest correction; do not invent a skill or treat method selection as permission.\n${prepareMethods(selection,input,options,{loadSelectedSkills,bodyBudget:config.bodyBudget})}\n${privateGuidance}${state.foundation ? '\n' + renderFoundationBrief(state.foundation) : ''}`;
    }
    return `BGZFLOW method selection: ${selection.status==='partial'?'incomplete comparison; checked recommendations follow':selection.strategy || 'single'}. These methods supply expertise, not authority to expand the user request.${gaps}\n${prepareMethods(selection,input,options,{loadSelectedSkills,bodyBudget:config.bodyBudget})}\n${privateGuidance}${state.foundation ? '\n' + renderFoundationBrief(state.foundation) : ''}`;
  } catch {
    try{captureEvent({...input,hook_event_name:'RouteSelected',selection:{status:'fallback',stage:options.routing?.stage||derivePlanStage(state)?.stage||'current-request',reason:'Automatic selection failed; current agent must select from actual available methods.',selected:[]}},{...options,internal:true});}catch{/* Storage failure must not block normal work. */}
    return 'BGZFLOW automatic method selection is unavailable. Use the available skill catalogue directly and select relevant methods with the current main agent; ordinary work and replies remain available.';
  }
}

async function refreshPlanMethods(input,state,options) {
  const plan=derivePlanStage(state);
  if(options.route===false||!plan||state.selection?.stage===plan.stage)return '';
  const human=latestWorkRequest(state);
  if(!human)return '';
  if(!claimStageSelection(state,plan.stage))return '';
  captureEvent({...input,hook_event_name:'RouteSelected',selection:{status:'attempted',stage:plan.stage,reason:'Acknowledged stage selection attempted; interrupted or incomplete attempts are not successful routes.',selected:[]}},{...options,internal:true});
  try{return await chooseMethods({...input,prompt:human.message},state,{...options,routing:{...options.routing,stage:plan.stage}});}
  catch{captureEvent({...input,hook_event_name:'RouteSelected',selection:{status:'fallback',stage:plan.stage,reason:'Stage selection unavailable; main agent fallback remains available.',selected:[]}},{...options,internal:true});return 'BGZFLOW stage selection is unavailable. Continue with relevant available methods using the current main agent.';}
}

async function refreshActivityMethods(input,state,options) {
  if(options.route===false)return '';
  const human=latestWorkRequest(state);
  const activity=describeToolActivity(input)||(input.conversationId?state.events.findLast(event=>event.activity&&event.at>=(human?.at||''))?.activity:null);
  // Editing a file or running a shell is not evidence that the task changed.
  if(!activity||['implementation','execution'].includes(activity.phase)||state.selection?.stage===activity.stage)return '';
  if(!human||!claimStageSelection(state,activity.stage))return '';
  return chooseMethods({...input,prompt:human.message},state,{...options,routing:{...options.routing,stage:activity.stage}});
}

async function restoreMethods(input, state, options) {
  if (options.route === false || !state.selection?.selected?.length) return '';
  try {
    const [{ discoverCatalog }, { loadSelectedSkills }] = await Promise.all([import('../tools/foundation/catalog.mjs'), import('../tools/foundation/router.mjs')]);
    const config = options.routing || {};
    const pluginRoot = fileURLToPath(new URL('../', import.meta.url));
    const catalog = config.catalog || discoverCatalog({ projectRoot: options.projectRoot || input.cwd, pluginRoot, cacheFile: path.join(os.homedir(), '.bgzflow', 'cache', 'catalog.json'), ...config.discovery });
    const privateEntries = createFoundationSession({projectRoot:options.projectRoot||input.cwd,sessionId:input.session_id||input.sessionId||input.conversationId,storageRoot:options.storageRoot}).privateCatalogue();
    const selected = state.selection.selected.map(entry => [...catalog,...privateEntries].find(candidate => candidate.id === entry.id && candidate.version === entry.version));
    if (!selected.every(Boolean)) return 'Previously selected method content has changed or is unavailable. Re-select from the current catalogue before relying on it; preserved task instructions still apply.';
    return `Previously selected methods restored without a new model call. They supply expertise, not authority.\n${prepareMethods({ ...state.selection, selected },input,options,{loadSelectedSkills,bodyBudget:config.bodyBudget})}`;
  } catch { return 'Previously selected methods could not be restored; select them from the current catalogue before relying on them.'; }
}

function resolveFounderPlainEnglish(input, orchState, projectRoot, options, { worker, codeRequested, captureState, orchOptions }) {
  const peCfg = loadPlainEnglishConfig({
    home: options.home,
    projectRoot,
    allowAliases: options.allowAliases,
    plainEnglishAlways: options.plainEnglishAlways,
    founderGateMode: options.founderGateMode,
  });
  let nextState = orchState;
  let pendingCorrection = null;
  if (!worker && !codeRequested && nextState.founderGate?.pending) {
    pendingCorrection = nextState.founderGate;
    nextState = writeOrchestratorState(input, { founderGate: null }, orchOptions) || { ...nextState, founderGate: null };
  }
  const activeCapture = captureState || nextState.captureMode;
  const enabled = typeof options.enabled === 'boolean' ? options.enabled : Boolean(nextState.enabled);
  const shouldInject = !worker && !codeRequested
    && Boolean(enabled || peCfg.plainEnglishAlways || pendingCorrection || activeCapture?.active);
  return {
    peCfg,
    orchState: nextState,
    tail: shouldInject
      ? renderFounderPlainEnglishTail({ correctionPending: pendingCorrection, captureState: activeCapture, orchestratorEnabled: enabled })
      : '',
  };
}

export async function handleFoundationEvent(input = {}, options = {}) {
  options = { sourceCache: true, ...options };
  const nativeAgy = Boolean(input.conversationId);
  const originalEvent = eventName(input);
  input = prepareNativeInput(input, options);
  input = prepareStopInput(input, options);
  const event = eventName(input);
  const contextOutput = context => nativeAgy ? { injectSteps: [{ ephemeralMessage: context }] } : { hookSpecificOutput: { hookEventName: event, additionalContext: context } };
  try {
    options = { ...options, projectRoot: resolveProjectRoot(input, options) };
    const projectRoot = options.projectRoot || input.cwd;
    const pluginRoot = fileURLToPath(new URL('../', import.meta.url));
    const orchOptions = { ...options, pluginRoot };
    const orchEnv = options.env || process.env;
    if (originalEvent === 'PreInvocation' && !input.prompt) {
      const state = readContinuity(input, options);
      let orchState = readOrchestratorState(input, orchOptions);
      const historyCandidates = [...(input.compacted_user_requests || []), ...(state.messages || [])];
      if (!orchState.enabled && historyCandidates.length && inferOrchestratorFromHistory(historyCandidates, { env: orchEnv })) {
        const policy = inferLeadCodePolicyFromHistory(historyCandidates, { env: orchEnv });
        orchState = writeOrchestratorState(input, { enabled: true, leadCodePolicy: policy, activatedAt: new Date().toISOString(), lastCompactId: input.native_compact_id || null, skillDelivered: true }, orchOptions) || { enabled: true, activeSubagents: [], leadCodePolicy: policy };
      } else if (orchState.enabled && historyCandidates.length) {
        const policy = inferLeadCodePolicyFromHistory(historyCandidates, { env: orchEnv });
        if (policy !== orchState.leadCodePolicy) {
          orchState = writeOrchestratorState(input, { leadCodePolicy: policy }, orchOptions) || { ...orchState, leadCodePolicy: policy };
        }
      }
      const worker = isWorkerInvocation(input, orchState, orchEnv);
      const founderIntake = !worker ? founderIntakeContext(input.prompt || '', orchState, options, true) : '';
      const pe = resolveFounderPlainEnglish(input, orchState, projectRoot, options, {
        worker,
        codeRequested: Boolean(orchState.lastCodeRequested),
        captureState: orchState.captureMode,
        orchOptions,
      });
      orchState = pe.orchState;
      if (orchState.enabled) {
        const compactedNow = Boolean(input.native_compact_id && input.native_compact_id !== orchState.lastCompactId);
        if (compactedNow || !orchState.skillDelivered) {
          writeOrchestratorState(input, { lastCompactId: input.native_compact_id ?? orchState.lastCompactId ?? null, skillDelivered: true }, orchOptions);
          const context = [input.native_prompt_unavailable?'BGZFLOW could not safely extract the current request from the host transcript. Use the actual current conversation; do not treat host-added transcript metadata as a user decision.':'',renderOrchestratorContext({ pluginRoot, projectRoot, full: true }),renderContinuity(state, options), projectHistory(input, state, options, { force: true }), pe.tail, founderIntake].filter(Boolean).join('\n\n');
          return context ? contextOutput(context) : {};
        }
        const compactCtx = [renderOrchestratorContext({ pluginRoot, projectRoot, full: false }), pe.tail, founderIntake].filter(Boolean).join('\n\n');
        return compactCtx ? contextOutput(compactCtx) : {};
      }
      const compactedNow = Boolean(input.native_compact_id && input.native_compact_id !== orchState.lastCompactId);
      const restore = nativeAgy || compactedNow || needsCompactRestore(state);
      const changedStage=await refreshPlanMethods(input,state,options)||await refreshActivityMethods(input,state,options);
      if (restore || input.native_prompt_unavailable) {
        if (compactedNow) {
          writeOrchestratorState(input, { lastCompactId: input.native_compact_id }, orchOptions);
        }
        const context = [input.native_prompt_unavailable?'BGZFLOW could not safely extract the current request from the host transcript. Use the actual current conversation; do not treat host-added transcript metadata as a user decision.':'',renderContinuity(state, options), projectHistory(input, state, options, { force: true }), changedStage||await restoreMethods(input, state, options),completionReviewGuidance(input,state), pe.tail, founderIntake].filter(Boolean).join('\n\n');
        if (needsCompactRestore(state) && context) captureEvent({ ...input, hook_event_name: 'ContextRestored' }, { ...options, internal: true });
        return context ? contextOutput(context) : {};
      }
      const fastContext = [changedStage, pe.tail, founderIntake].filter(Boolean).join('\n\n');
      return fastContext ? contextOutput(fastContext) : {};
    }
    if (event === 'UserPromptSubmit' && input.source_message_id !== undefined) {
      const previous = readContinuity(input, options);
      if (previous.messages.at(-1)?.sourceMessageId === String(input.source_message_id)) {
        let orchState = readOrchestratorState(input, orchOptions);
        const historyCandidates = [...(input.compacted_user_requests || []), ...(previous.messages || [])];
        if (!orchState.enabled && historyCandidates.length && inferOrchestratorFromHistory(historyCandidates, { env: orchEnv })) {
          const policy = inferLeadCodePolicyFromHistory(historyCandidates, { env: orchEnv });
          orchState = writeOrchestratorState(input, { enabled: true, leadCodePolicy: policy, activatedAt: new Date().toISOString(), lastCompactId: input.native_compact_id || null, skillDelivered: true }, orchOptions) || { enabled: true, activeSubagents: [], leadCodePolicy: policy };
        } else if (orchState.enabled && historyCandidates.length) {
          const policy = inferLeadCodePolicyFromHistory(historyCandidates, { env: orchEnv });
          if (policy !== orchState.leadCodePolicy) {
            orchState = writeOrchestratorState(input, { leadCodePolicy: policy }, orchOptions) || { ...orchState, leadCodePolicy: policy };
          }
        }
        const worker = isWorkerInvocation(input, orchState, orchEnv);
      const founderIntake = !worker ? founderIntakeContext(input.prompt || '', orchState, options, true) : '';
        const pe = resolveFounderPlainEnglish(input, orchState, projectRoot, options, {
          worker,
          codeRequested: Boolean(orchState.lastCodeRequested),
          captureState: orchState.captureMode,
          orchOptions,
        });
        orchState = pe.orchState;
        if (orchState.enabled) {
          const compactedNow = Boolean(input.native_compact_id && input.native_compact_id !== orchState.lastCompactId);
          if (compactedNow) {
            writeOrchestratorState(input, { lastCompactId: input.native_compact_id, skillDelivered: true }, orchOptions);
            const context = [renderOrchestratorContext({ pluginRoot, projectRoot, full: true }), renderContinuity(previous, options), pe.tail, founderIntake].filter(Boolean).join('\n\n');
            return context ? contextOutput(context) : {};
          }
          const srcPrompt = !worker ? (input.prompt || input.user_prompt || input.userPrompt || '') : '';
          const fenceHint = srcPrompt ? analyzePromptFence(srcPrompt).hint : '';
          const compactCtx = [renderOrchestratorContext({ pluginRoot, projectRoot, full: false }), fenceHint, pe.tail, founderIntake].filter(Boolean).join('\n\n');
          return compactCtx ? contextOutput(compactCtx) : {};
        }
        // Antigravity supplies invocation-scoped ephemeral context rather than
        // a documented PostCompact event. Restore bounded history only on compaction.
        const compactedNow = Boolean(input.native_compact_id && input.native_compact_id !== orchState.lastCompactId);
        const restore = nativeAgy || compactedNow || needsCompactRestore(previous);
        const changedStage=await refreshPlanMethods(input,previous,options)||await refreshActivityMethods(input,previous,options);
        if (restore) {
          if (compactedNow) {
            writeOrchestratorState(input, { lastCompactId: input.native_compact_id }, orchOptions);
          }
          const context = [renderContinuity(previous, options), projectHistory(input, previous, options, { force: nativeAgy }), changedStage||await restoreMethods(input, previous, options),completionReviewGuidance(input,previous), pe.tail, founderIntake].filter(Boolean).join('\n\n');
          if (needsCompactRestore(previous) && context) captureEvent({ ...input, hook_event_name: 'ContextRestored' }, { ...options, internal: true });
          return context ? contextOutput(context) : {};
        }
        const fastContext = [changedStage, pe.tail, founderIntake].filter(Boolean).join('\n\n');
        return fastContext ? contextOutput(fastContext) : {};
      }
    }
    const captured = captureEvent(input, options);
    if (!captured) return event === 'Stop' ? (nativeAgy ? { decision: 'stop' } : {}) : {};
    if ((event === 'SubagentStart' || event === 'SubagentStop') && readOrchestratorState(input, orchOptions).enabled) {
      updateSubagentLifecycle(input, orchOptions);
      writeOrchestratorState(input, { workObservedThisTurn: true, lastWorkAt: new Date().toISOString() }, orchOptions);
      try { autoRefreshTrackerOnEvent(projectRoot); } catch { /* fail-open */ }
    }
    // The host may request composer suggestions using the native user envelope.
    // Retain provenance, but never route or recall it as a human instruction.
    if (event === 'UserPromptSubmit' && isAppGeneratedSuggestion(input)) return {};
    // Codex's PostCompact contract accepts common diagnostic fields only. It
    // cannot inject model context. Preserve the event and restore once at the
    // next supported prompt, tool or session-start boundary instead.
    if (event === 'PostCompact') return {};
    let context = '';
    let orchState = readOrchestratorState(input, orchOptions);
    if (event === 'SessionStart') {
      const state = readContinuity(input, options);
      const historyCandidates = [...(input.compacted_user_requests || []), ...(state.messages || [])];
      if (!orchState.enabled && historyCandidates.length && inferOrchestratorFromHistory(historyCandidates, { env: orchEnv })) {
        const policy = inferLeadCodePolicyFromHistory(historyCandidates, { env: orchEnv });
        orchState = writeOrchestratorState(input, { enabled: true, leadCodePolicy: policy, activatedAt: new Date().toISOString(), lastCompactId: input.native_compact_id || null, skillDelivered: true }, orchOptions) || { enabled: true, activeSubagents: [], leadCodePolicy: policy };
      } else if (orchState.enabled && historyCandidates.length) {
        const policy = inferLeadCodePolicyFromHistory(historyCandidates, { env: orchEnv });
        if (policy !== orchState.leadCodePolicy) {
          orchState = writeOrchestratorState(input, { leadCodePolicy: policy }, orchOptions) || { ...orchState, leadCodePolicy: policy };
        }
      }
      if (orchState.enabled) {
        let trackerHint = '';
        try {
          const refreshed = autoRefreshTrackerOnEvent(projectRoot);
          const tr = refreshed?.tracker || resolveCanonicalTracker(projectRoot);
          if (tr.hasBoard || tr.exists) trackerHint = `Tracker link for founder replies: ${tr.markdownLink}`;
        } catch { /* fail-open */ }
        if (state.events.some(item=>item.event==='ContextRestored')&&!needsCompactRestore(state)&&!['compact','clear'].includes(input.source)) {
          return trackerHint ? contextOutput(trackerHint) : {};
        }
        context = [renderOrchestratorContext({ pluginRoot, projectRoot, full: true }), trackerHint, renderContinuity(state, options), projectHistory(input, state, options, { force: true })].filter(Boolean).join('\n\n');
        if (context) {
          writeOrchestratorState(input, { skillDelivered: true }, orchOptions);
          captureEvent({ ...input, hook_event_name: 'ContextRestored' }, { ...options, internal: true });
        }
        return context ? contextOutput(context) : {};
      }
      const baseline=efficiencyBaseline(state);
      if(state.events.some(item=>item.event==='ContextRestored')&&!needsCompactRestore(state)&&!['compact','clear'].includes(input.source))return baseline?contextOutput(baseline):{};
      context = [baseline,startupGuidance(input, options),renderContinuity(state, options), projectHistory(input, state, options, { force: true }), await restoreMethods(input, state, options),completionReviewGuidance(input,state)].filter(Boolean).join('\n\n');
      if (context) captureEvent({ ...input, hook_event_name: 'ContextRestored' }, { ...options, internal: true });
    } else if (event === 'UserPromptSubmit') {
      // Keep conversational turns immediate. The original message and any
      // linked answer have already been preserved above. Existing task methods
      // remain in the conversation; real stage changes still select on tools.
      const incomingPrompt = input.prompt || input.user_prompt || input.userPrompt || '';
      const peCfg = loadPlainEnglishConfig({
        home: options.home,
        projectRoot,
        allowAliases: options.allowAliases,
        plainEnglishAlways: options.plainEnglishAlways,
        founderGateMode: options.founderGateMode,
      });
      const worker = isWorkerInvocation(input, orchState, orchEnv);
      const captureControl = detectCaptureControl(incomingPrompt, orchState.captureMode);
      const effectivePrompt = captureControl.action === 'exit' && captureControl.combinedText
        ? captureControl.combinedText
        : incomingPrompt;
      const nextCodeRequested = (captureControl.action === 'enter' || captureControl.action === 'append')
        ? Boolean(orchState.lastCodeRequested)
        : isFounderCodeRequest(effectivePrompt, Boolean(orchState.lastCodeRequested));

      const symptomReport = !worker && isFounderSymptomReport(effectivePrompt);
      const founderIntake = !worker ? founderIntakeContext(effectivePrompt, orchState, options) : '';
      const directive = detectOrchestratorDirective(effectivePrompt, { env: orchEnv });
      const policyDirective = detectLeadCodePolicyDirective(effectivePrompt, { env: orchEnv });

      const pendingCorrection = (!worker && !nextCodeRequested && orchState.founderGate?.pending)
        ? orchState.founderGate
        : null;
      const previousHumanAt = orchState.lastHumanAt;
      const humanPrompt = Boolean(String(incomingPrompt ?? '').trim()) && !isAutomatedPrompt(incomingPrompt) && !isAppGeneratedSuggestion(incomingPrompt);
      const gateStatePatch = {
        captureMode: captureControl.nextState,
        lastCodeRequested: nextCodeRequested,
        lastSymptomReported: symptomReport,
        ...(humanPrompt ? { activeStretchStartedAt: !previousHumanAt || Date.now() - Date.parse(previousHumanAt) >= 2 * 3600000 ? new Date().toISOString() : (orchState.activeStretchStartedAt || previousHumanAt) } : {}),
        turnToolCount: 0,
        turnDelegated: false,
        workObservedThisTurn: false,
        ...(humanPrompt ? { lastHumanAt: new Date().toISOString() } : {}),
        ...(orchState.founderGate?.pending ? { founderGate: null } : {}),
      };

      if (directive === 'activate') {
        const policy = policyDirective !== 'none' ? policyDirective : (orchState.leadCodePolicy || 'delegate-only');
        orchState = writeOrchestratorState(input, { enabled: true, leadCodePolicy: policy, activatedAt: new Date().toISOString(), lastCompactId: input.native_compact_id || orchState.lastCompactId || null, ...gateStatePatch }, orchOptions) || { enabled: true, activeSubagents: [], leadCodePolicy: policy, ...gateStatePatch };
      } else if (directive === 'deactivate') {
        orchState = writeOrchestratorState(input, { enabled: false, deactivatedAt: new Date().toISOString(), ...gateStatePatch }, orchOptions) || { enabled: false, activeSubagents: [], ...gateStatePatch };
      } else if (!orchState.enabled) {
        const historyCandidates = [...(input.compacted_user_requests || []), ...(captured.nativeView?.humanMessages || [])];
        if (historyCandidates.length && inferOrchestratorFromHistory(historyCandidates, { env: orchEnv })) {
          const policy = policyDirective !== 'none' ? policyDirective : inferLeadCodePolicyFromHistory(historyCandidates, { env: orchEnv });
          orchState = writeOrchestratorState(input, { enabled: true, leadCodePolicy: policy, activatedAt: new Date().toISOString(), lastCompactId: input.native_compact_id || null, ...gateStatePatch }, orchOptions) || { enabled: true, activeSubagents: [], leadCodePolicy: policy, ...gateStatePatch };
        } else if (humanPrompt || peCfg.plainEnglishAlways || captureControl.action !== 'none' || captureControl.nextState.active || symptomReport !== Boolean(orchState.lastSymptomReported) || nextCodeRequested !== Boolean(orchState.lastCodeRequested) || orchState.founderGate?.pending || orchState.captureMode?.active) {
          orchState = writeOrchestratorState(input, gateStatePatch, orchOptions) || { ...orchState, ...gateStatePatch };
        }
      } else {
        const nextPolicy = policyDirective !== 'none' ? policyDirective : orchState.leadCodePolicy;
        orchState = writeOrchestratorState(input, { ...(policyDirective !== 'none' ? { leadCodePolicy: nextPolicy } : {}), ...gateStatePatch }, orchOptions) || { ...orchState, leadCodePolicy: nextPolicy, ...gateStatePatch };
      }

      const plainEnglishEnabled = typeof options.enabled === 'boolean' ? options.enabled : Boolean(orchState.enabled);
      const plainTail = !worker && !nextCodeRequested
        && Boolean(plainEnglishEnabled || peCfg.plainEnglishAlways || pendingCorrection || captureControl.nextState.active)
        ? renderFounderPlainEnglishTail({ correctionPending: pendingCorrection, captureState: captureControl.nextState, orchestratorEnabled: Boolean(orchState.enabled) })
        : '';

      if (orchState.enabled) {
        const state = readContinuity(input, options);
        const compactedNow = Boolean(input.native_compact_id && input.native_compact_id !== orchState.lastCompactId);
        const restore = needsCompactRestore(state) || compactedNow;
        const deliverFull = directive === 'activate' || restore || !orchState.skillDelivered || needsCompactRestore(state);
        let leadPulse = '';
        try { leadPulse = renderLeadPulse({ projectRoot, lastHumanAt: humanPrompt ? previousHumanAt : null }); } catch { leadPulse = ''; }
        const fenceHint = !worker && humanPrompt ? analyzePromptFence(effectivePrompt).hint : '';
        context = [restore ? renderContinuity(state, options) : '', projectHistory(input, state, options, { force: restore }), renderOrchestratorContext({ pluginRoot, projectRoot, full: deliverFull }), leadPulse, fenceHint, plainTail, founderIntake].filter(Boolean).join('\n\n');
        writeOrchestratorState(input, { lastCompactId: input.native_compact_id ?? orchState.lastCompactId ?? null, skillDelivered: true }, orchOptions);
        if (needsCompactRestore(state) && context) captureEvent({ ...input, hook_event_name: 'ContextRestored' }, { ...options, internal: true });
        return context ? contextOutput(context) : {};
      }
      const explicit=options.routing?.explicitSkills?.length||options.routing?.stage;
      const view=captured.nativeView,stage=derivePlanStage({nativeView:view});
      const compactPending=hasPendingCompaction(captured);
      // Enabling/reloading a plugin in an existing chat need not emit SessionStart.
      // The durable delivery hint handles this without rereading session history.
      const baseline=compactPending?'':efficiencyBaseline({...captured,events:[]});
      // A status question does not resolve an uncertain plan or authorise work.
      // Old/truncated plan metadata must not make every later greeting/status
      // pay for history and routing. A known changed stage still selects here;
      // substantive requests and tool-stage boundaries keep their normal path.
      // A bare overnight acknowledgement needs no selection. A stored request
      // released by "go" and an active plan still use the ordinary route.
      const nightConfirmation = !stage && captureControl.action === 'none' && isFounderLateHour(options)
        && /^(?:go|ok(?:ay)?|y|yes|no|done)[.!?\s]*$/i.test(incomingPrompt.trim());
      if (!nativeAgy && !explicit && !compactPending && (plainTail || !founderIntake)
        && (nightConfirmation || isConversationOnly(incomingPrompt))) {
        const convCtx=[baseline,plainTail,founderIntake].filter(Boolean).join('\n\n');
        return convCtx?contextOutput(convCtx):{};
      }
      const state = readContinuity(input, options);
      const restore = needsCompactRestore(state);
      context = [restore?efficiencyBaseline(state):baseline,restore ? renderContinuity(state, options) : '', projectHistory(input, state, options, { force: restore }), await chooseMethods(input, state, options),completionReviewGuidance(input,state),plainTail,founderIntake].filter(Boolean).join('\n\n');
      if (restore && context) captureEvent({ ...input, hook_event_name: 'ContextRestored' }, { ...options, internal: true });
    } else if (event === 'Stop') {
      if (input.stop_hook_active === true) {
        return nativeAgy ? { decision: 'stop' } : {};
      }
      if (nativeAgy) {
        if (input.fullyIdle === false) return { decision: 'stop' };
        if (input.terminationReason && input.terminationReason !== 'NO_TOOL_CALL') return { decision: 'stop' };
      }
      const peCfg = loadPlainEnglishConfig({
        home: options.home,
        projectRoot,
        allowAliases: options.allowAliases,
        plainEnglishAlways: options.plainEnglishAlways,
        founderGateMode: options.founderGateMode,
      });
      const worker = isWorkerInvocation(input, orchState, orchEnv);
      const assistantText = typeof input.last_assistant_message === 'string'
        ? input.last_assistant_message
        : (typeof input.assistant_message === 'string' ? input.assistant_message : '');
      const state = readContinuity(input, options);
      const lastHumanMsg = Array.isArray(state?.messages) ? state.messages.at(-1) : null;
      const latestPrompt = (typeof input.lastUserInput === 'string' && input.lastUserInput.trim())
        ? input.lastUserInput
        : (lastHumanMsg?.text || '');
      const enabled = typeof options.enabled === 'boolean' ? options.enabled : Boolean(orchState.enabled);

      const gateResult = inspectFounderOutput(assistantText, {
        latestPrompt,
        prevCodeRequested: Boolean(orchState.lastCodeRequested),
        isWorker: worker,
        enabled,
        plainEnglishAlways: peCfg.plainEnglishAlways,
        allowAliases: [...peCfg.allowAliases],
        founderGateMode: peCfg.founderGateMode,
        home: options.home,
        projectRoot,
        env: orchEnv,
      });

      const promptId = input.source_message_id ?? lastHumanMsg?.sourceMessageId ?? '';
      const turnKeySeed = promptId ? `id:${promptId}` : `p:${latestPrompt}`;
      const turnKey = createHash('sha256').update(turnKeySeed).digest('hex').slice(0, 16);

      if (!gateResult.bypassed && !gateResult.ok) {
        if (peCfg.founderGateMode === 'continue'
          && gateResult.severity === 'severe'
          && orchState.lastGateAttemptedTurnKey !== turnKey) {
          writeOrchestratorState(input, {
            lastGateAttemptedTurnKey: turnKey,
            founderGate: null,
          }, orchOptions);
          const reason = `In plain English: ${buildFounderCorrectionLine(gateResult)}`;
          return nativeAgy ? { decision: 'continue', reason } : { decision: 'block', reason };
        }
        writeOrchestratorState(input, {
          founderGate: {
            pending: true,
            codes: gateResult.codes,
            severity: gateResult.severity,
            turnKey,
            recordedAt: new Date().toISOString(),
          },
        }, orchOptions);
      }

      if (enabled && !worker) {
        const trackerCheck = checkTrackerComplianceOnStop({ projectRoot, orchState, assistantText, turnKey });
        if (!trackerCheck.ok) {
          writeOrchestratorState(input, { lastTrackerGateTurnKey: turnKey }, orchOptions);
          return nativeAgy ? { decision: 'continue', reason: trackerCheck.reason } : { decision: 'block', reason: trackerCheck.reason };
        }
      }
      return nativeAgy ? { decision: 'stop' } : {};
    } else if (event === 'PreToolUse' && hasPendingCompaction(captured)) {
      const state = readContinuity(input, options);
      if (needsCompactRestore(state)) {
        const claim = claimCompactRestore(state);
        if (!claim) return {};
        try {
          if (orchState.enabled) {
            context = [renderOrchestratorContext({ pluginRoot, projectRoot, full: true }), renderContinuity(state, options), projectHistory(input, state, options, { force: true })].filter(Boolean).join('\n\n');
          } else {
            const changedStage=nativeAgy?'':await refreshPlanMethods(input,state,options);
            context = [efficiencyBaseline(state),renderContinuity(state, options), projectHistory(input, state, options, { force: true }), changedStage||await restoreMethods(input, state, options),completionReviewGuidance(input,state)].filter(Boolean).join('\n\n');
          }
          if (context) {
            if (orchState.enabled) writeOrchestratorState(input, { skillDelivered: true }, orchOptions);
            captureEvent({ ...input, hook_event_name: 'ContextRestored' }, { ...options, internal: true });
          } else claim.release();
        } catch (error) { claim.release(); throw error; }
      }
    } else if(event==='SubagentStart'){
      context=efficiencyBaseline(readContinuity(input,options),{workerKey:captured.event.agent?.key||captured.event.agent?.id});
    } else if (event === 'PostToolUse' && orchState.enabled && !isWorkerInvocation(input, orchState, orchEnv)) {
      const toolName = String(input.tool_name || input.toolName || input.toolCall?.name || '');
      const shellCmd = String(input.tool_input?.cmd || input.tool_input?.command || input.tool_input?.CommandLine || input.toolCall?.args?.CommandLine || input.toolCall?.args?.command || '');
      const isDelegation = /^(?:invoke_subagent|swarm|Agent|Task)$/i.test(toolName)
        || /\bbgz\.mjs["']?\s+(?:order|dispatch)\b/i.test(shellCmd);
      const isWriteOrBoard = /^(?:Write|Edit|MultiEdit|write_file|write_to_file|edit_file|replace_file_content|multi_replace_file_content|apply_patch)$/i.test(toolName)
        || /\b(?:git\s+(?:commit|merge)|bgz\.mjs["']?\s+(?:board|verify-gates))\b/i.test(shellCmd);
      const statePatch = {};
      if (isDelegation || isWriteOrBoard) {
        statePatch.workObservedThisTurn = true;
        statePatch.lastWorkAt = new Date().toISOString();
        try { autoRefreshTrackerOnEvent(projectRoot); } catch { /* fail-open */ }
      }
      if (isDelegation) {
        statePatch.turnDelegated = true;
      } else {
        const nextCount = (orchState.turnToolCount || 0) + 1;
        statePatch.turnToolCount = nextCount;
        if ((nextCount === 8 || (nextCount > 8 && nextCount % 6 === 0)) && !orchState.turnDelegated) {
          context = `[Orchestrator responsiveness guard: You have run ${nextCount} tool calls this turn without delegating. Hand code inspection or building to a specialist worker and reply briefly to the founder now.]`;
        }
      }
      writeOrchestratorState(input, statePatch, orchOptions);
    } else if(!nativeAgy&&['PreToolUse','PostToolUse','PostToolUseFailure'].includes(event)){
      if (orchState.enabled) return {};
      const stage=derivePlanStage({nativeView:captured.nativeView});
      if(stage&&captured.nativeView.selection?.stage!==stage.stage)context=await refreshPlanMethods(input,readContinuity(input,options),options);
      else if(!stage&&describeToolActivity(input))context=await refreshActivityMethods(input,readContinuity(input,options),options);
      if(captured.event.activity?.completionReview)context=[context,completionReviewGuidance(input,readContinuity(input,options))].filter(Boolean).join('\n\n');
    }
    return context ? contextOutput(context) : {};
  } catch {
    if (event === 'Stop') return nativeAgy ? { decision: 'stop' } : {};
    // Storage and routing failures never block a reply, compaction, or normal tool use.
    return event === 'SessionStart' ? contextOutput('BGZFLOW continuity storage is unavailable for this session. Recover important decisions from the original conversation before relying on a summary.') : {};
  }
}

if (isCommandEntry(import.meta.url)) {
  try {
    const bytes = fs.readFileSync(0, 'utf8');
    const input = bytes.length <= 2 * 1024 * 1024 ? JSON.parse(bytes || '{}') : {};
    const eventAt = process.argv.indexOf('--event');
    if (eventAt >= 0 && process.argv[eventAt + 1] && !eventName(input)) input.hook_event_name = process.argv[eventAt + 1];
    process.stdout.write(JSON.stringify(await handleFoundationEvent(input, { nativeProjectRoot: process.env.CLAUDE_PROJECT_DIR })));
  } catch { process.stdout.write('{}'); }
}
