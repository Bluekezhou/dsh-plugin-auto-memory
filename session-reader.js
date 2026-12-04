import {createHash} from 'node:crypto';
import {isAbsolute} from 'node:path';
import {createPersistedEvidenceProjector,directEvidenceText,isMainEvidenceSession} from './evidence.js';

// The Host decodes the physical format (including zstd). Never take a path from
// messages, enumerate directories, acquire a write handle, or use the live log.
const MAX_FILE=32*1024*1024, MAX_EVENTS=32768, MAX_BODY=8*1024*1024, PAGE=8;
const uint=n=>Number.isSafeInteger(n)&&n>=0;
const failureCodes=new Map(Object.entries({
  validate:['session','range','trigger','ownership'], persistence:['unavailable'], flush:[],
  stat:['missing','identity','location','size','file-limit'], open:['identity','inherited-count'],
  range:['empty','event-limit'], read:['invalid-page','count-mismatch','trigger-mismatch'],
  project:['sequence','ownership','body-limit','trigger-filtered'],
}).map(([step,codes])=>[step,new Set([...codes,'exception','aborted'])]));
const errnos=new Set(['ENOENT','EACCES','EPERM','EIO','EBADF','ENOTDIR','EISDIR','EBUSY','EMFILE','ENFILE','ETIMEDOUT','ENOSPC','ESTALE']);
const countKeys=new Set(['requested','received','retained']);
// Copy only own, enumerable data fields; never coerce or read getters.
export function safeReaderFailure(input){
  try {
    if(!input||typeof input!=='object'||![null,Object.prototype].includes(Object.getPrototypeOf(input)))return null;
    const out={};
    for(const key of Reflect.ownKeys(input)){
      if(key!=='step'&&key!=='code'&&key!=='errno'&&!countKeys.has(key))return null;
      const d=Object.getOwnPropertyDescriptor(input,key);
      if(!d?.enumerable||!Object.hasOwn(d,'value'))return null;
      if(countKeys.has(key)&&!uint(d.value)||key==='errno'&&!errnos.has(d.value))return null;
      out[key]=d.value;
    }
    return Object.hasOwn(out,'step')&&Object.hasOwn(out,'code')&&failureCodes.get(out.step)?.has(out.code)?out:null;
  } catch {return null;}
}
export async function createSessionReader({ctx,session,event,minSeq=0,signal,onFailure}={}) {
  let h,step='validate'; const counts={};
  const fail=(code,errno)=>{
    const diagnostic=safeReaderFailure({step,code,...counts,...(errnos.has(errno)?{errno}:{})});
    // Observability must never change the result (including a rejecting sink).
    try {if(diagnostic&&onFailure)Promise.resolve(onFailure(diagnostic)).catch(()=>{});}catch{}
    return null;
  };
  try {
    if(signal?.aborted)return fail('aborted');
    const end=event?.seq, input=directEvidenceText(event), id=session?.id;
    if(!isMainEvidenceSession(session)||session.header.id!==id)return fail('session');
    if(!uint(end)||!uint(minSeq)||minSeq>end)return fail('range');
    if(!input)return fail('trigger');
    if(session.isOwnSeq?.(end)!==true)return fail('ownership');
    step='persistence';const store=ctx.get('sessionPersistence'); if(!store)return fail('unavailable');
    step='flush';await ctx.get('sessions')?.flush(session); signal?.throwIfAborted();
    step='stat';const stat=await store.stat(id,{signal});
    const same=header=>header?.id===id && header.cwd===session.header.cwd && header.origin===undefined && (header.delegationDepth??0)===0;
    if(!stat)return fail('missing');
    if(!same(stat.header))return fail('identity');
    if(stat.location?.kind!=='jsonl'||typeof stat.location.path!=='string'||!isAbsolute(stat.location.path))return fail('location');
    if(!uint(stat.sizeBytes))return fail('size');
    if(stat.sizeBytes>MAX_FILE)return fail('file-limit');
    step='open';h=await store.open(id,'read',{signal});
    if(h?.id!==id||!same(h.header))return fail('identity');
    if(!uint(h.inheritedEventCount))return fail('inherited-count');
    step='range';const start=Math.max(minSeq,h.inheritedEventCount), count=end-start+1;
    if(count<1)return fail('empty');
    if(uint(count))counts.requested=count;
    if(count>MAX_EVENTS)return fail('event-limit');
    step='read';const events=(await h.read(start,count,{signal}))?.events;
    if(!Array.isArray(events))return fail('invalid-page');
    counts.received=events.length;
    if(events.length!==count)return fail('count-mismatch');
    if(events.at(-1)?.data?.id!==event.data.id || directEvidenceText(events.at(-1))!==input)return fail('trigger-mismatch');
    step='project';counts.retained=0;
    const bySeq=new Map(); let project=createPersistedEvidenceProjector(session), latest=null,bytes=0, gated=minSeq>0;
    for(let i=0;i<count;i++){
      const e=events[i],seq=start+i; signal?.throwIfAborted();
      if(e?.seq!==seq)return fail('sequence');
      if(session.isOwnSeq?.(seq)!==true)return fail('ownership');
      if(e.surfaceOp && e.surfaceOp!=='append'){bySeq.clear();counts.retained=0;latest=null;bytes=0;project=createPersistedEvidenceProjector(session);continue;}
      if(gated){if(!directEvidenceText(e))continue;gated=false;}
      const row=project(e);
      if(row?.kind==='assistant'||row?.assistantBoundary)latest=seq;
      if(!row?.text)continue;
      bytes+=Buffer.byteLength(row.text);if(bytes>MAX_BODY)return fail('body-limit');
      const {kind,text}=row;
      const source=Object.freeze({sessionId:id,seq,kind,sha256:createHash('sha256').update(text).digest('hex')});
      bySeq.set(seq,Object.freeze({id:`s${seq}`,kind,text,source}));counts.retained=bySeq.size;
    }
    if(!bySeq.has(end))return fail('trigger-filtered');
    const rows=[...bySeq.values()].reverse();
    const empty=()=>({hits:[],nextCursor:null});
    return Object.freeze({path:stat.location.path,latestAssistantSeq:latest,
      read(id){if(signal?.aborted)return null;if(id==='e1')return {...bySeq.get(end),id};if(typeof id!=='string'||!/^s(?:0|[1-9]\d{0,15})$/u.test(id))return null;return bySeq.get(Number(id.slice(1)))??null;},
      list(){return signal?.aborted?[]:rows.filter(r=>r.kind==='assistant').slice(0,24).map(({id,kind})=>({id,kind}));},
      around(seq,before=4,after=4){if(signal?.aborted||!uint(seq)||seq<start||seq>end||!uint(before)||!uint(after))return [];const out=[];for(let i=Math.max(start,seq-Math.min(12,before));i<=Math.min(end,seq+Math.min(12,after));i++){const row=bySeq.get(i);if(row)out.push(row);}return out;},
      search(query,beforeSeq=end+1,cursor=0){if(cursor===null)cursor=0;if(signal?.aborted||typeof query!=='string'||!query.trim()||query.length>128||!uint(beforeSeq)||beforeSeq>end+1||!uint(cursor)||cursor>=rows.length)return empty();
        const needle=query.trim().toLowerCase(),hits=[];let i=cursor;
        for(;i<rows.length;i++){const {source:{seq},kind,text}=rows[i];if(seq>=beforeSeq)continue;const pos=text.toLowerCase().indexOf(needle);if(pos<0)continue;
          hits.push({seq,kind,hint:text.slice(Math.max(0,pos-24),pos+72)});if(hits.length===PAGE){i++;break;}}
        return {hits,nextCursor:i<rows.length?i:null};},
    });
  } catch(error){
    let errno;try {errno=Object.getOwnPropertyDescriptor(error,'code')?.value;}catch{}
    return fail(signal?.aborted?'aborted':'exception',errno);
  } finally {if(h)try{await h.close();}catch{}}
}
