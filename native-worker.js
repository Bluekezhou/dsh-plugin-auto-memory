import {randomUUID} from 'node:crypto';
import {isSafe} from './engine.js';
import {isEvidenceText} from './evidence.js';
import {MEMORY_PRESET_ID} from './memory-tools.js';

const string={type:'string'}, seqOK=n=>Number.isSafeInteger(n)&&n>=0;
const obj=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const schema=obj({action:{type:'string',enum:['save','update','clarify','skip']},text:string,tags:{type:'array',items:string},sources:{type:'array',items:obj({id:string,quote:string})},id:string,expectedVersion:{type:'integer'},question:string,reason:{type:'string',enum:['no-evidence','non-durable','duplicate']}},['action']);
const skip=reason=>({action:'skip',reason});
// Slow models doing many retrieval rounds need minutes, not seconds.
export const WORKER_TIMEOUT_MS=300000;
const fields=(o,keys)=>o && typeof o==='object' && !Array.isArray(o) && Object.keys(o).length===keys.length && keys.every(k=>Object.hasOwn(o,k));
const note=s=>isSafe(s)&&s===s.trim()&&s.length>=4&&s.length<=480;
const tags=a=>Array.isArray(a)&&a.length>=1&&a.length<=6&&a.every(s=>isSafe(s)&&/^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} _+#.-]{0,31}$/u.test(s));
const key=s=>s.normalize('NFKC').toLowerCase().replace(/[.!。！]+$/u,'').trim();
const memory=n=>n&&typeof n.id==='string'&&/^[\w-]{1,64}$/u.test(n.id)&&Number.isSafeInteger(n.version)&&n.version>0&&note(n.text)&&tags(n.tags);

// Schema validation at the host is structural. This final gate ties every citation
// to the exact content returned by a read tool in this particular activation.
function validate(a,opened,known,shown,alias,invalid){
  if(!a || typeof a!=='object' || Array.isArray(a))return invalid('response-shape');
  if('scope' in a || 'scopeSource' in a)return invalid('scope-forbidden');
  // The output schema is flat, so models often echo text/tags/sources on a skip or
  // clarify. Those extras commit nothing and are dropped; only the decisive fields count.
  if(a.action==='skip'){
    if(a.reason==='duplicate')return shown.some(n=>n.id===a.id)?skip('duplicate'):invalid('duplicate-not-known');
    return ['no-evidence','non-durable'].includes(a.reason)?skip(a.reason):invalid('skip-reason');
  }
  if(a.action==='clarify')return typeof a.question==='string'&&isSafe(a.question)&&a.question.trim()&&a.question.length<=240?{action:'clarify',question:a.question.trim()}:invalid('clarify-question');
  const update=a.action==='update';
  if(!update && a.action!=='save')return invalid('response-shape');
  if(!fields(a,['action','text','tags','sources',...(update?['id','expectedVersion']:[])]))return invalid('response-shape');
  if(!note(a.text)||!isEvidenceText('assistant',a.text))return invalid('note-text');
  if(!tags(a.tags))return invalid('note-tags');
  if(!Array.isArray(a.sources)||a.sources.length<1||a.sources.length>4)return invalid('sources-count');
  if(update&&!shown.some(n=>n.id===a.id&&n.version===a.expectedVersion))return invalid('update-target-mismatch');
  const ids=new Set(),sources=[];
  for(const ref of a.sources){
    if(!fields(ref,['id','quote']) || !opened.has(ref.id))return invalid('source-not-read');
    if(ids.has(ref.id))return invalid('source-repeated');
    if(!isSafe(ref.quote))return invalid('quote-unsafe');
    if(ref.quote.trim().length<4||ref.quote.length>240)return invalid('quote-length');
    if(!opened.get(ref.id).text.includes(ref.quote))return invalid('quote-not-found');
    ids.add(ref.id);sources.push({id:alias.get(ref.id)??ref.id,quote:ref.quote});
  }
  if(known.some(n=>memory(n)&&key(n.text)===key(a.text)))return skip('duplicate');
  return {action:a.action,text:a.text,tags:[...new Set(a.tags)],sources,sourceIds:sources.map(r=>r.id),...(update?{id:a.id,expectedVersion:a.expectedVersion}:{})};
}

// A user-selected clarification is a single-item capability, not permission to
// reopen the parent log. Expose it via exactly the same native read tool.
async function selection(evidence,triggerSeq,alias){
  const items=await evidence.list(); if(items.length!==1)return null;
  const r=await evidence.read(items[0].id),seq=r?.source?.seq;
  if(r?.id!==items[0].id||!seqOK(seq)||seq>triggerSeq||!['user','assistant','tool'].includes(r.kind)||!isEvidenceText(r.kind,r.text)||Buffer.byteLength(r.text)>4096)return null;
  const row={...r,id:`s${seq}`};alias.set(row.id,r.id);
  return {seq,evidence:{read:id=>id===row.id?row:null,around:(anchor,before=6,after=0)=>seq>=anchor-before&&seq<=anchor+after?[row]:[],search:()=>({hits:[],nextCursor:null})}};
}

export function createNativeWorker(ctx,registry){
  return async function nativeWorker({text,evidence,known=[],options={}}){
    const {parent,triggerSeq,provider,model,isCurrent}=options,opened=new Map(),alias=new Map(),childId=randomUUID();
    const started=Date.now(),deadline=started+WORKER_TIMEOUT_MS,stats={steps:0,calls:0};
    const timeout=AbortSignal.timeout(WORKER_TIMEOUT_MS),signal=options.signal?AbortSignal.any([options.signal,timeout]):timeout;
    // A timeout is only ours when our own timer fired, not when the caller cancelled.
    const failure=fallback=>timeout.aborted?'timeout':signal.aborted?'unavailable':fallback;
    const live=()=>!signal.aborted&&(!isCurrent||isCurrent());
    if(!parent||!seqOK(triggerSeq)||!live()||!provider||!model)return skip('unavailable');
    if(!isSafe(text))return skip('no-evidence');
    if(!Array.isArray(known))return skip('invalid');
    const shown=known.slice(0,64).filter(memory).map(({id,version,text,tags})=>({id,version,text,tags}));
    let activation,unbind,closing;
    const dispose=()=>{if(activation && !closing)closing=Promise.resolve().then(()=>activation.dispose());return closing;};
    const abort=()=>{dispose()?.catch(()=>{});};
    try{
      const subagents=ctx.get?.('subagents')??ctx.subagents;
      if(!subagents?.startActivation)return skip('unavailable');
      const linked=typeof evidence?.path==='string'&&!!evidence.path;
      let anchor=triggerSeq;
      if(!linked){const selected=await selection(evidence,triggerSeq,alias);if(!selected)return skip('no-evidence');anchor=selected.seq;evidence=selected.evidence;}
      if(!live())return skip('unavailable');
      unbind=registry.bind(childId,{parent,signal,triggerSeq,isCurrent:live,evidence,opened,deadline,stats});
      signal.addEventListener('abort',abort,{once:true});
      const task={request:text,triggerSeq,known:shown,...(linked?{sessionPath:evidence.path}:{selectedSeq:anchor})};
      activation=await subagents.startActivation({parent,childId,provider:'spawn',delivery:'caller',agentPreset:MEMORY_PRESET_ID,label:'整理会话记忆',signal,agentOptions:{provider,model},maxDepth:(parent.session?.header?.delegationDepth??0)+1,outputSchema:structuredClone(schema),prompt:[{type:'text',text:JSON.stringify(task)}]});
      // Cancellation can arrive during publication, before we have its handle.
      if(!live()||activation.childId!==childId){activation.result.catch(()=>{});return skip('unavailable');}
      const result=await activation.result;
      if(!live())return skip(failure('unavailable'));
      if(result.stopReason!=='completed')return skip(({aborted:'unavailable','max-tokens':'truncated',error:'transport'})[result.stopReason]??'worker-error');
      const invalid=check=>{const value=result.structured?.action;try{Promise.resolve(options.onInvalid?.({round:0,action:['save','update','clarify','skip'].includes(value)?value:'unknown',check})).catch(()=>{});}catch{}return skip('invalid');};
      return validate(result.structured,opened,known,shown,alias,invalid);
    }catch{return skip(failure('worker-error'));}
    finally{signal.removeEventListener('abort',abort);try{options.onStats?.({elapsedMs:Date.now()-started,steps:stats.steps,calls:stats.calls});}catch{/* observational */}try{unbind?.();}finally{try{await dispose();}catch{return skip('worker-error');}}}
  };
}
