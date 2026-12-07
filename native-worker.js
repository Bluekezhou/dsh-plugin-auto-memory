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
// The gate below applies these numbers, so the task states them to the model and
// a rejected proposal is told which one it missed. One note is one durable rule.
export const LIMITS=Object.freeze({textMin:4,textMax:480,tagsMin:1,tagsMax:6,tagMax:32,sourcesMin:1,sourcesMax:4,quoteMin:4,quoteMax:240});
const note=s=>isSafe(s)&&s===s.trim()&&s.length>=LIMITS.textMin&&s.length<=LIMITS.textMax;
const tagPattern=new RegExp(`^[\\p{L}\\p{M}\\p{N}][\\p{L}\\p{M}\\p{N} _+#.-]{0,${LIMITS.tagMax-1}}$`,'u');
const tags=a=>Array.isArray(a)&&a.length>=LIMITS.tagsMin&&a.length<=LIMITS.tagsMax&&a.every(s=>isSafe(s)&&tagPattern.test(s));
const limits=`text: one note of ${LIMITS.textMin}-${LIMITS.textMax} characters, trimmed; tags: ${LIMITS.tagsMin}-${LIMITS.tagsMax}, each 1-${LIMITS.tagMax} characters; sources: ${LIMITS.sourcesMin}-${LIMITS.sourcesMax}, each a literal quote of ${LIMITS.quoteMin}-${LIMITS.quoteMax} characters copied from a row opened in this activation; never include scope or scopeSource.`;
// A correction round must still have time to read and submit.
export const RETRY_MS=60000;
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
  // Structured output fills the flat schema's other fields with null; only the
  // decisive fields count, so null extras are dropped like echoes on a skip.
  a={...a};for(const k of ['reason','question',...(update?[]:['id','expectedVersion'])])if(a[k]===null||a[k]===undefined)delete a[k];
  if(!fields(a,['action','text','tags','sources',...(update?['id','expectedVersion']:[])]))return invalid('response-shape');
  if(!note(a.text)||!isEvidenceText('assistant',a.text))return invalid('note-text');
  if(!tags(a.tags))return invalid('note-tags');
  // Extra citations are trimmed, not rejected: the first ones still face every check.
  if(!Array.isArray(a.sources)||a.sources.length<LIMITS.sourcesMin)return invalid('sources-count');
  if(update&&!shown.some(n=>n.id===a.id&&n.version===a.expectedVersion))return invalid('update-target-mismatch');
  const ids=new Set(),sources=[];
  for(const ref of a.sources.slice(0,LIMITS.sourcesMax)){
    if(!fields(ref,['id','quote']) || !opened.has(ref.id))return invalid('source-not-read');
    if(!isSafe(ref.quote))return invalid('quote-unsafe');
    if(ref.quote.trim().length<LIMITS.quoteMin||ref.quote.length>LIMITS.quoteMax)return invalid('quote-length');
    if(!opened.get(ref.id).text.includes(ref.quote))return invalid('quote-not-found');
    // Every citation is checked, but a row is cited once: a second quote from an
    // already-cited row adds a pointer, not evidence (the store keys rows, not quotes).
    if(ids.has(ref.id))continue;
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
    const {parent,triggerSeq,provider,model,isCurrent}=options,alias=new Map();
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
    const dispose=()=>{const a=activation;if(a && !closing)closing=Promise.resolve().then(()=>a.dispose());return closing;};
    const abort=()=>{dispose()?.catch(()=>{});};
    // Retire one round's child before the next starts; citations never cross rounds.
    const retire=async()=>{try{unbind?.();}catch{/* observational */}unbind=null;const d=dispose();closing=null;activation=null;if(d)await d.catch(()=>{});};
    try{
      const subagents=ctx.get?.('subagents')??ctx.subagents;
      if(!subagents?.startActivation)return skip('unavailable');
      const linked=typeof evidence?.path==='string'&&!!evidence.path;
      let anchor=triggerSeq;
      if(!linked){const selected=await selection(evidence,triggerSeq,alias);if(!selected)return skip('no-evidence');anchor=selected.seq;evidence=selected.evidence;}
      if(!live())return skip('unavailable');
      signal.addEventListener('abort',abort,{once:true});
      const task={request:text,triggerSeq,known:shown,...(linked?{sessionPath:evidence.path}:{selectedSeq:anchor}),limits};
      let rejected;
      for(let round=0;;round++){
        if(round&&!live())return skip(failure('unavailable'));
        // Each round opens its own rows: the gate only trusts what this child read.
        const opened=new Map(),childId=randomUUID();
        unbind=registry.bind(childId,{parent,signal,triggerSeq,isCurrent:live,evidence,opened,deadline,stats});
        activation=await subagents.startActivation({parent,childId,provider:'spawn',delivery:'caller',agentPreset:MEMORY_PRESET_ID,label:'整理会话记忆',signal,agentOptions:{provider,model},maxDepth:(parent.session?.header?.delegationDepth??0)+1,outputSchema:structuredClone(schema),prompt:[{type:'text',text:JSON.stringify(rejected?{...task,rejected}:task)}]});
        // Cancellation can arrive during publication, before we have its handle.
        if(!live()||activation.childId!==childId){activation.result.catch(()=>{});return skip('unavailable');}
        const result=await activation.result;
        if(!live())return skip(failure('unavailable'));
        if(result.stopReason!=='completed')return skip(({aborted:'unavailable','max-tokens':'truncated',error:'transport'})[result.stopReason]??'worker-error');
        let check;
        const invalid=name=>{check=name;const value=result.structured?.action;try{Promise.resolve(options.onInvalid?.({round,action:['save','update','clarify','skip'].includes(value)?value:'unknown',check})).catch(()=>{});}catch{}return skip('invalid');};
        const outcome=validate(result.structured,opened,known,shown,alias,invalid);
        // The model never sees the gate's verdict unless it is handed back once.
        if(outcome.reason!=='invalid'||round>=1||!live()||deadline-Date.now()<RETRY_MS)return outcome;
        // Hand back what the model wrote so a format fix needs a few re-reads, not a new investigation.
        const p=result.structured??{};
        rejected={check,action:p.action??'unknown',
          ...(typeof p.text==='string'&&isSafe(p.text)&&p.text.length<=2000?{text:p.text}:{}),
          ...(Array.isArray(p.tags)&&p.tags.length<=6&&p.tags.every(t=>typeof t==='string'&&isSafe(t)&&t.length<=64)?{tags:[...p.tags]}:{}),
          ...(Array.isArray(p.sources)?{sources:p.sources.slice(0,LIMITS.sourcesMax).filter(r=>r&&typeof r.id==='string'&&typeof r.quote==='string'&&isSafe(r.quote)).map(({id,quote})=>({id,quote:quote.slice(0,LIMITS.quoteMax)}))}:{}),
          advice:'Fix only this point and submit again. Re-open the cited rows with read_around (citations must come from this round), then resubmit the corrected proposal without searching again.'};
        await retire();
      }
    }catch{return skip(failure('worker-error'));}
    finally{signal.removeEventListener('abort',abort);try{options.onStats?.({elapsedMs:Date.now()-started,steps:stats.steps,calls:stats.calls});}catch{/* observational */}try{unbind?.();}finally{try{await dispose();}catch{return skip('worker-error');}}}
  };
}
