import {createHash} from 'node:crypto';
import {isAbsolute} from 'node:path';
import {createPersistedEvidenceProjector,directEvidenceText,isMainEvidenceSession} from './evidence.js';

// The Host decodes the physical format (including zstd). Never take a path from
// messages, enumerate directories, acquire a write handle, or use the live log.
const MAX_FILE=32*1024*1024, MAX_EVENTS=32768, MAX_BODY=8*1024*1024, PAGE=8;
const uint=n=>Number.isSafeInteger(n)&&n>=0;
export async function createSessionReader({ctx,session,event,minSeq=0,signal}={}) {
  let h;
  try {
    const end=event?.seq, input=directEvidenceText(event), id=session?.id;
    if(signal?.aborted || !isMainEvidenceSession(session)||session.header.id!==id||!uint(end)||!uint(minSeq)||minSeq>end||!input||session.isOwnSeq?.(end)!==true)return null;
    const store=ctx.get('sessionPersistence'); if(!store)return null;
    await ctx.get('sessions')?.flush(session); signal?.throwIfAborted();
    const stat=await store.stat(id,{signal});
    const same=header=>header?.id===id && header.cwd===session.header.cwd && header.origin===undefined && (header.delegationDepth??0)===0;
    if(!same(stat?.header)||stat.location?.kind!=='jsonl'||typeof stat.location.path!=='string'||!isAbsolute(stat.location.path)||!uint(stat.sizeBytes)||stat.sizeBytes>MAX_FILE)return null;
    h=await store.open(id,'read',{signal});
    if(h.id!==id||!same(h.header)||!uint(h.inheritedEventCount))return null;
    const start=Math.max(minSeq,h.inheritedEventCount), count=end-start+1;
    if(count<1||count>MAX_EVENTS)return null;
    const {events}=await h.read(start,count,{signal});
    if(!Array.isArray(events)||events.length!==count || events.at(-1)?.data?.id!==event.data.id || directEvidenceText(events.at(-1))!==input)return null;
    const bySeq=new Map(); let project=createPersistedEvidenceProjector(session), latest=null,bytes=0, gated=minSeq>0;
    for(let i=0;i<count;i++){
      const e=events[i],seq=start+i; signal?.throwIfAborted();
      if(e?.seq!==seq || session.isOwnSeq?.(seq)!==true)return null;
      if(e.surfaceOp && e.surfaceOp!=='append'){bySeq.clear();latest=null;bytes=0;project=createPersistedEvidenceProjector(session);continue;}
      if(gated){if(!directEvidenceText(e))continue;gated=false;}
      const row=project(e);
      if(row?.kind==='assistant'||row?.assistantBoundary)latest=seq;
      if(!row?.text)continue;
      bytes+=Buffer.byteLength(row.text);if(bytes>MAX_BODY)return null;
      const {kind,text}=row;
      const source=Object.freeze({sessionId:id,seq,kind,sha256:createHash('sha256').update(text).digest('hex')});
      bySeq.set(seq,Object.freeze({id:`s${seq}`,kind,text,source}));
    }
    if(!bySeq.has(end))return null;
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
  } catch {return null;} finally {if(h)await h.close().catch(()=>{});}
}
