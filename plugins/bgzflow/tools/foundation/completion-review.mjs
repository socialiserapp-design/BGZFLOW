import {fileURLToPath} from 'node:url';
import {historyDelivery} from './history-delivery.mjs';
import {latestWorkRequest} from './stage-selection.mjs';

/** Recognised host edit results justify a reminder, never a completion verdict. */
export function completionReviewContext(input={}) {
  if((input.hook_event_name||input.hookEventName||input.event)!=='PostToolUse')return null;
  const name=String(input.tool_name||input.toolName||input.toolCall?.name||'').split(/__|[.:]/).at(-1).toLowerCase();
  if(!/^(?:write|edit|multiedit|write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content|apply_patch)$/.test(name))return null;
  const result=input.tool_response??input.toolResponse??input.tool_result??{};
  const exit=result?.exit_code??result?.exitCode??input.exit_code??input.exitCode;
  if(result?.is_error||result?.isError||result?.error||input.error||result?.success===false
    ||(Number.isInteger(exit)&&exit!==0)||/^(?:denied|failed|cancelled|canceled|error)$/i.test(result?.status||''))return null;
  if(result?.changed===false||result?.changes===0||result?.files_changed===0)return null;
  const message=typeof result==='string'?result:String(result?.output??result?.message??'');
  if(/^(?:no (?:files? |file )?changes?(?: made| needed| to apply)?|nothing (?:changed|to (?:change|do))|already up[ -]to[ -]date)[.!\s]*$/i.test(message.trim()))return null;
  let args=input.tool_input??input.toolInput??input.toolCall?.args??{};
  if(typeof args==='string')try{args=JSON.parse(args);}catch{args={};}
  if(!args||typeof args!=='object')args={};
  if(typeof args.old_string==='string'&&args.old_string===args.new_string)return null;
  return 'Recognised edit returned without a reported error; review guidance only, not proof of a change or result.';
}

/** Deliver this short reminder once per context after an edit. */
export function completionReviewText() {
  const audit=fileURLToPath(new URL('../../skills/bg-full-spectrum-audit/SKILL.md',import.meta.url));
  return `BGZFLOW completion review: before you report this work complete, check the real result on the surface the user will use, and keep built, delivered and used apart. For a software feature or repair read ${audit} and apply the scope that fits. This reminder is not proof that a review happened.`;
}

/** Deliver once per context and native context generation. AGY context is ephemeral. */
export function completionReviewGuidance(input,state) {
  const request=latestWorkRequest(state);
  if(!request)return '';
  const start=state.events.findIndex(event=>event.id===request.id);
  const relevant=state.events.slice(start<0?0:start+1).some(event=>event.activity?.completionReview);
  if(!relevant)return '';
  const claim=historyDelivery(state,{ephemeral:Boolean(input.conversationId)});
  if(!claim('completion-review'))return '';
  return completionReviewText();
}
