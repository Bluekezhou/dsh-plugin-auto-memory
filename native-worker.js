import {memoSchema,memoInstructions,validateMemos} from './session-memo.js';
import {randomUUID} from 'node:crypto';
import {isSafe} from './engine.js';
import {isEvidenceText} from './evidence.js';
import {MEMORY_PRESET_ID, FINALIZE_MS} from './memory-tools.js';
import {validate, memory, limitsText, hint, MAX_REJECTIONS} from './proposal.js';

const string={type:'string'}, seqOK=n=>Number.isSafeInteger(n)&&n>=0;
const obj=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const schema=obj({action:{type:'string',enum:['save','update','clarify','skip']},text:string,tags:{type:'array',items:string},sources:{type:'array',items:obj({id:string,quote:string})},id:string,expectedVersion:{type:'integer'},question:string,reason:{type:'string',enum:['no-evidence','non-durable','duplicate']}},['action']);
const skip=reason=>({action:'skip',reason});
// Slow models doing many retrieval rounds need minutes, not seconds.
export const WORKER_TIMEOUT_MS=300000;

// A user-selected clarification is a single-item capability, not permission to
// reopen the parent log. Expose it via exactly the same native read tool.
async function selection(evidence,triggerSeq,alias){
  const items=await evidence.list(); if(items.length!==1)return null;
  const r=await evidence.read(items[0].id),seq=r?.source?.seq;
  if(r?.id!==items[0].id||!seqOK(seq)||seq>triggerSeq||!['user','assistant','tool'].includes(r.kind)||!isEvidenceText(r.kind,r.text)||Buffer.byteLength(r.text)>4096)return null;
  const row={...r,id:`s${seq}`};alias.set(row.id,r.id);
  return {seq,evidence:{read:id=>id===row.id?row:null,around:(anchor,before=6,after=0)=>seq>=anchor-before&&seq<=anchor+after?[row]:[],search:()=>({hits:[],nextCursor:null})}};
}

// The gate at the agent's own structured_output call: a rejection is an ordinary tool
// error, so the same agent corrects and calls again with every opened row still citable.
// A guard only reaches an agent from its own scope or an ancestor's, never from this
// plugin entry's sibling scope, so the worker stages the gate under the child id and
// installGate() attaches it on the child's own tools when the child is created. The
// code lives here, host side, so the host's HMR can replace it with the plugin.
export const gates=new Map();
export function createGate({childId,opened,shown,alias,stats,deadline,isCurrent,memo}){
  let rejections=0;
  const gate=exec=>{
    if(exec.name!=='structured_output'||exec.agent?.session?.id!==childId||!isCurrent())return undefined;
    // Once the attempt budget is spent or the deadline is close, let the call through:
    // the settled verdict reports the failure instead of a loop that cannot finish.
    if(rejections>=MAX_REJECTIONS||deadline-Date.now()<FINALIZE_MS)return undefined;
    const verdict=memo?validateMemos(exec.arguments,{opened,shown,...memo}):validate(exec.arguments,{opened,shown,alias});
    if(verdict.ok)return undefined;
    stats.rejections=++rejections;
    if(memo)return `Invalid memo batch (${verdict.check}). Follow the operations schema; cite opened trigger and relevant conversation with exact quotes. If uncertain submit {"operations":[]}.`;
    return `Rejected (${verdict.check}): ${hint(verdict.check,verdict.detail)}. Call structured_output again with the corrected arguments; rows you already opened remain citable.`;
  };
  gate.attach=tools=>{if(typeof tools?.guard!=='function')return;gate.detach=tools.guard(gate);};
  gate.detach=undefined;
  return gate;
}
export function installGate(ctx){
  ctx.on('agent/created',({agent})=>{const gate=gates.get(agent.session?.id);if(gate)gate.attach(agent.ctx.get('tools'));},{global:true});
}

export function createNativeWorker(ctx,registry){
  return async function nativeWorker({text,evidence,known=[],options={}}){
    const {parent,triggerSeq,provider,model,isCurrent}=options,opened=new Map(),alias=new Map(),childId=randomUUID();
    const started=Date.now(),deadline=started+WORKER_TIMEOUT_MS,stats={steps:0,calls:0,rejections:0};
    const timeout=AbortSignal.timeout(WORKER_TIMEOUT_MS),signal=options.signal?AbortSignal.any([options.signal,timeout]):timeout;
    // A timeout is only ours when our own timer fired, not when the caller cancelled.
    const failure=fallback=>timeout.aborted?'timeout':signal.aborted?'unavailable':fallback;
    const live=()=>!signal.aborted&&(!isCurrent||isCurrent());
    if(!parent||!seqOK(triggerSeq)||!live()||!provider||!model)return skip('unavailable');
    if(!isSafe(text))return skip('no-evidence');
    if(!Array.isArray(known))return skip('invalid');
    const shown=known.slice(0,64).filter(memory).map(({id,version,text,tags})=>({id,version,text,tags}));
    let activation,unbind,gate,closing,starting=false;
    const dispose=()=>{const a=activation;if(a && !closing)closing=Promise.resolve().then(()=>a.dispose());return closing;};
    const abort=()=>{dispose()?.catch(()=>{});};
    try{
      const subagents=ctx.get?.('subagents')??ctx.subagents;
      if(!subagents?.startActivation)return skip('unavailable');
      const linked=typeof evidence?.path==='string'&&!!evidence.path;
      let anchor=triggerSeq;
      if(!linked){const selected=await selection(evidence,triggerSeq,alias);if(!selected)return skip('no-evidence');anchor=selected.seq;evidence=selected.evidence;}
      if(!live())return skip('unavailable');
      // The gate below runs at the child's structured_output calls as a global guard:
      // a rejection goes back to the same agent as a tool error, with every row it
      // already opened still citable, so no second activation is ever needed.
      unbind=registry.bind(childId,{parent,signal,triggerSeq,isCurrent:live,evidence,opened,deadline,stats});
      // Staged before startActivation: the child is created inside it, and the
      // gate must be on the child's tools before its first step.
      const memo=options.autoMemo?{triggerSeq,latestAssistantSeq:options.latestAssistantSeq}:null;
      gate=createGate({childId,opened,shown,alias,stats,deadline,isCurrent:live,memo});gates.set(childId,gate);
      signal.addEventListener('abort',abort,{once:true});
      const task={request:text,triggerSeq,known:shown,...(linked?{sessionPath:evidence.path}:{selectedSeq:anchor}),limits:memo?memoInstructions:options.autoProject?`${limitsText} Only save a durable project convention or a stable cross-project preference explicitly established by this human. Cite the current user wording including any global scope. Never infer permission or store a one-off task, approval, credential, assistant suggestion or progress. Skip if uncertain; never ask.`:limitsText};
      starting=true;
      activation=await subagents.startActivation({parent,childId,provider:'spawn',delivery:'caller',agentPreset:MEMORY_PRESET_ID,label:'整理会话记忆',signal,agentOptions:{provider,model},maxDepth:(parent.session?.header?.delegationDepth??0)+1,outputSchema:structuredClone(memo?memoSchema:schema),prompt:[{type:'text',text:JSON.stringify(task)}]});
      starting=false;
      // Cancellation can arrive during publication, before we have its handle.
      if(!live()||activation.childId!==childId){activation.result.catch(()=>{});return skip('unavailable');}
      const result=await activation.result;
      if(!live())return skip(failure('unavailable'));
      if(result.stopReason!=='completed')return skip(({aborted:'unavailable','max-tokens':'truncated',error:'transport'})[result.stopReason]??'worker-error');
      // The settled verdict: the guard lets a call through once the attempt budget
      // or the deadline is spent, so the same gate decides here and reports why.
      const verdict=memo?validateMemos(result.structured,{opened,shown,...memo}):validate(result.structured,{opened,known,shown,alias});
      if(verdict.ok)return verdict.value;
      const value=result.structured?.action;
      try{Promise.resolve(options.onInvalid?.({round:stats.rejections,action:['save','update','clarify','skip'].includes(value)?value:'unknown',check:verdict.check})).catch(()=>{});}catch{/* observational */}
      return skip('invalid');
    }catch{return skip(failure(starting?'activation-error':'worker-error'));}
    finally{signal.removeEventListener('abort',abort);gates.delete(childId);try{gate?.detach?.();}catch{/* observational */}try{options.onStats?.({elapsedMs:Date.now()-started,steps:stats.steps,calls:stats.calls,rejections:stats.rejections});}catch{/* observational */}try{unbind?.();}finally{try{await dispose();}catch{return skip('worker-error');}}}
  };
}
