import { isEvidenceText } from './evidence.js';
import { isSafe } from './engine.js';

export const MEMORY_PRESET_ID='auto-memory-organizer';
export const name='auto-memory-organizer-tools';
export const inject=['tools'];
const active=new Map(), allowed=new Set(['read_around','search_session','submit_memory_proposal']);
// One activation may spend at most this many retrieval calls. Near the end, or when
// the activation deadline is close, the tool tells the model to submit instead.
export const RETRIEVAL_BUDGET=16, FINALIZE_MS=30000;
const FINALIZE='Submit your result now with submit_memory_proposal, using only rows you already opened (skip with reason no-evidence or submit empty operations if they are insufficient). Do not call read_around or search_session again.';
const integer=(v,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(v)&&v>=0&&v<=max;
const deny=()=>{throw Error('Memory session is unavailable.');};
export const registry=Object.freeze({bind(childId,task){
  if(typeof childId!=='string'||!childId||active.has(childId)||!task?.parent?.session?.id||!integer(task.triggerSeq)||!(task.opened instanceof Map)||typeof task.evidence?.around!=='function'||typeof task.evidence?.search!=='function'||typeof task.submit!=='function'||task.parameters?.type!=='object')throw Error('Invalid or duplicate memory binding.');
  const binding={task,calls:0,steps:0,bytes:0,cursors:new Map()};active.set(childId,binding);
  return ()=>{if(active.get(childId)===binding)active.delete(childId);};
}});
const params=(properties,required)=>({type:'object',additionalProperties:false,properties,required});
const num=(maximum)=>({type:'integer',minimum:0,...(maximum===undefined?{}:{maximum})});
const validArgs=(a,keys)=>a&&typeof a==='object'&&!Array.isArray(a)&&Object.keys(a).every(k=>keys.includes(k));
const output=(schema)=>({schema,render:(_,value)=>[{type:'text',text:JSON.stringify(value)}]});
const conversation=k=>['user','assistant','tool'].includes(k);
function live(child,b,signal){
  const t=b?.task,s=child?.session,h=s?.header;
  if(!t||b.final||active.get(s?.id)!==b||b.child!==child||h?.agentPreset!==MEMORY_PRESET_ID||h.origin!=='subagent'||h.parentSession!==t.parent.session.id||t.signal?.aborted||signal?.aborted||t.isCurrent?.()===false)deny();
}
function definitions(child,b){
  function check(exec){if(exec?.agent!==child)deny();live(child,b,exec.signal);}
  // Charge only well-formed calls; malformed arguments must not drain the budget.
  function charge(){const t=b.task;
    if(b.calls>=RETRIEVAL_BUDGET)throw Error(`Memory retrieval budget (${RETRIEVAL_BUDGET} calls) exhausted. ${FINALIZE}`);
    if(Number.isFinite(t.deadline)&&t.deadline-Date.now()<FINALIZE_MS)throw Error(`Memory task time is almost up. ${FINALIZE}`);
    b.calls++;if(t.stats)t.stats.calls=b.calls;}
  return [{name:'read_around',description:'Read eligible original messages around a parent session event. Only returned message ids and literal quotes can support a memory.',parameters:params({seq:num(),before:num(12),after:num(12)},['seq']),output:output({type:'array',items:{type:'object'}}),
    async execute(a,exec){check(exec);const t=b.task;if(!validArgs(a,['seq','before','after'])||!integer(a.seq,t.triggerSeq)||!integer(a.before??6,12)||!integer(a.after??0,12))throw Error(`Invalid read window: seq must be 0..${t.triggerSeq}, before/after 0..12.`);
      charge();const rows=await t.evidence.around(a.seq,a.before??6,a.after??0);live(child,b,exec.signal);const out=[];
      for(const row of rows.slice(0,25)){const seq=row?.source?.seq;
        if(!integer(seq,t.triggerSeq)||seq<a.seq-(a.before??6)||seq>a.seq+(a.after??0)||row.id!==`s${seq}`||row.source.sessionId!==t.parent.session.id||row.source.kind!==row.kind||!conversation(row.kind)||!isEvidenceText(row.kind,row.text))continue;
        const size=Buffer.byteLength(row.text);if(size>4096||size+b.bytes>24*1024)continue;b.bytes+=size;t.opened.set(row.id,row);out.push({id:row.id,seq,kind:row.kind,text:row.text});}
      return out;}
  },{name:'search_session',description:'Search earlier events in the same parent session. Results are navigation hints, not citation sources; open a hit with read_around.',parameters:params({query:{type:'string',minLength:1,maxLength:120},beforeSeq:num(),cursor:{anyOf:[num(),{type:'null'}]}},['query']),output:output({type:'object'}),
    async execute(a,exec){check(exec);const t=b.task;if(!validArgs(a,['query','beforeSeq','cursor'])||typeof a.query!=='string'||!a.query.trim()||a.query.length>120||!isSafe(a.query)||(a.beforeSeq!==undefined&&!integer(a.beforeSeq)))throw Error('Invalid search: query must be 1..120 safe characters, beforeSeq a non-negative integer.');
      // Searching "before" a point past the trigger means the whole visible log.
      const before=Math.min(a.beforeSeq??t.triggerSeq,t.triggerSeq),key=JSON.stringify([a.query,before]),cursor=a.cursor??null;if(cursor!==null&&(!integer(cursor)||b.cursors.get(key)!==cursor))throw Error('Invalid search cursor.');
      charge();const found=await t.evidence.search(a.query,before,cursor);live(child,b,exec.signal);
      const hits=found.hits.slice(0,8).filter(r=>integer(r?.seq,t.triggerSeq)&&r.seq<before&&conversation(r.kind)).map(r=>({seq:r.seq,kind:r.kind,...(isEvidenceText(r.kind,r.hint)?{hint:r.hint.slice(0,96)}:{})}));
      const nextCursor=integer(found.nextCursor)?found.nextCursor:null;b.cursors.set(key,nextCursor);return {hits,nextCursor};}
  },{name:'submit_memory_proposal',description:'Submit one proposal using opened evidence. Correct any tool error. On a final receipt, finish with a short reply; no more tools are available.',parameters:b.task.parameters,output:output({type:'object'}),
    async execute(a,exec){check(exec);const receipt=b.task.submit(a);b.final=true;return receipt;}
  }];
}
export function apply(ctx){
  // Preset-level contributions become ancestors of selecting agents. Mask all inherited
  // capabilities; install the three definitions on the exact child's own scoped context.
  ctx.get('tools').restrict({allow:[]});
  ctx.on('agent/created',({agent})=>{
    const tools=agent.ctx.get('tools');tools.restrict({allow:[]});
    const b=active.get(agent.session.id);if(b){if(b.child)deny();b.child=agent;live(agent,b);for(const def of definitions(agent,b))tools.register(def);}
    tools.guard(exec=>exec.agent!==agent||!allowed.has(exec.name)?'Tool is outside the memory organizer preset.':undefined);
    // Reject even unexpected own-scope tools (which DSH deliberately exempts from restrict).
    agent.ctx.on('agent/pre-step',async(payload,next)=>{const decision=await next();if(decision?.kind==='enter'&&tools.getAll(agent).some(d=>!allowed.has(d.name)))throw Error('Unexpected memory organizer tool.');
      if(decision?.kind==='enter'&&b){b.steps++;if(b.task.stats)b.task.stats.steps=b.steps;}return decision;});
  });
}
