import { isEvidenceText } from './evidence.js';
import { isSafe } from './engine.js';

export const MEMORY_PRESET_ID='auto-memory-organizer';
export const name='auto-memory-organizer-tools';
export const inject=['tools'];
const active=new Map(), allowed=new Set(['read_around','search_session','structured_output']);
const integer=(v,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(v)&&v>=0&&v<=max;
const deny=()=>{throw Error('Memory session is unavailable.');};
export const registry=Object.freeze({bind(childId,task){
  if(typeof childId!=='string'||!childId||active.has(childId)||!task?.parent?.session?.id||!integer(task.triggerSeq)||!(task.opened instanceof Map)||typeof task.evidence?.around!=='function'||typeof task.evidence?.search!=='function')throw Error('Invalid or duplicate memory binding.');
  const binding={task,calls:0,bytes:0,cursors:new Map()};active.set(childId,binding);
  return ()=>{if(active.get(childId)===binding)active.delete(childId);};
}});
const params=(properties,required)=>({type:'object',additionalProperties:false,properties,required});
const num=(maximum)=>({type:'integer',minimum:0,...(maximum===undefined?{}:{maximum})});
const validArgs=(a,keys)=>a&&typeof a==='object'&&!Array.isArray(a)&&Object.keys(a).every(k=>keys.includes(k));
const output=(schema)=>({schema,render:(_,value)=>[{type:'text',text:JSON.stringify(value)}]});
const conversation=k=>['user','assistant','tool'].includes(k);
function live(child,b,signal){
  const t=b?.task,s=child?.session,h=s?.header;
  if(!t||active.get(s?.id)!==b||b.child!==child||h?.agentPreset!==MEMORY_PRESET_ID||h.origin!=='subagent'||h.parentSession!==t.parent.session.id||t.signal?.aborted||signal?.aborted||t.isCurrent?.()===false)deny();
}
function definitions(child,b){
  function enter(exec){if(exec?.agent!==child)deny();live(child,b,exec.signal);if(++b.calls>24)throw Error('Memory retrieval budget exhausted.');}
  return [{name:'read_around',description:'Read eligible original messages around a parent session event. Only returned message ids and literal quotes can support a memory.',parameters:params({seq:num(),before:num(12),after:num(12)},['seq']),output:output({type:'array',items:{type:'object'}}),
    async execute(a,exec){enter(exec);const t=b.task;if(!validArgs(a,['seq','before','after'])||!integer(a.seq,t.triggerSeq)||!integer(a.before??6,12)||!integer(a.after??0,12))throw Error('Invalid read window.');
      const rows=await t.evidence.around(a.seq,a.before??6,a.after??0);live(child,b,exec.signal);const out=[];
      for(const row of rows.slice(0,25)){const seq=row?.source?.seq;
        if(!integer(seq,t.triggerSeq)||seq<a.seq-(a.before??6)||seq>a.seq+(a.after??0)||row.id!==`s${seq}`||row.source.sessionId!==t.parent.session.id||row.source.kind!==row.kind||!conversation(row.kind)||!isEvidenceText(row.kind,row.text))continue;
        const size=Buffer.byteLength(row.text);if(size>4096||size+b.bytes>24*1024)continue;b.bytes+=size;t.opened.set(row.id,row);out.push({id:row.id,seq,kind:row.kind,text:row.text});}
      return out;}
  },{name:'search_session',description:'Search earlier events in the same parent session. Results are navigation hints, not citation sources; open a hit with read_around.',parameters:params({query:{type:'string',minLength:1,maxLength:120},beforeSeq:num(),cursor:{anyOf:[num(),{type:'null'}]}},['query']),output:output({type:'object'}),
    async execute(a,exec){enter(exec);const t=b.task;if(!validArgs(a,['query','beforeSeq','cursor'])||typeof a.query!=='string'||!a.query.trim()||a.query.length>120||!isSafe(a.query)||!integer(a.beforeSeq??t.triggerSeq,t.triggerSeq))throw Error('Invalid search.');
      const before=a.beforeSeq??t.triggerSeq,key=JSON.stringify([a.query,before]),cursor=a.cursor??null;if(cursor!==null&&(!integer(cursor)||b.cursors.get(key)!==cursor))throw Error('Invalid search cursor.');
      const found=await t.evidence.search(a.query,before,cursor);live(child,b,exec.signal);
      const hits=found.hits.slice(0,8).filter(r=>integer(r?.seq,t.triggerSeq)&&r.seq<before&&conversation(r.kind)).map(r=>({seq:r.seq,kind:r.kind,...(isEvidenceText(r.kind,r.hint)?{hint:r.hint.slice(0,96)}:{})}));
      const nextCursor=integer(found.nextCursor)?found.nextCursor:null;b.cursors.set(key,nextCursor);return {hits,nextCursor};}
  }];
}
export function apply(ctx){
  // Preset-level contributions become ancestors of selecting agents. Mask all inherited
  // capabilities; install the two definitions on the exact child's own scoped context.
  ctx.get('tools').restrict({allow:[]});
  ctx.on('agent/created',({agent})=>{
    const tools=agent.ctx.get('tools');tools.restrict({allow:[]});
    const b=active.get(agent.session.id);if(b){if(b.child)deny();b.child=agent;live(agent,b);for(const def of definitions(agent,b))tools.register(def);}
    tools.guard(exec=>exec.agent!==agent||!allowed.has(exec.name)?'Tool is outside the memory organizer preset.':undefined);
    // Reject even unexpected own-scope tools (which DSH deliberately exempts from restrict).
    agent.ctx.on('agent/pre-step',async(payload,next)=>{const decision=await next();if(decision?.kind==='enter'&&tools.definitions(agent).some(d=>!allowed.has(d.name)))throw Error('Unexpected memory organizer tool.');return decision;});
  });
}
