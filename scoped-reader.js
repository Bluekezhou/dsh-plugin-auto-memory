import {scopeKeys} from './scopes.js';
import {isSafe} from './engine.js';

const tiers=['session','project','system'];
const repeatKey = r=>r.text.normalize('NFKC').toLowerCase().trim();
function readRows(db,scope,exclude,pinned){
  const statement='SELECT note_key,message_id,text,tags FROM notes '+(pinned?"WHERE note_key LIKE 'curated:%' ":'')+'ORDER BY id DESC LIMIT 512';
  const rows=[];
  for(const r of db.prepare(statement).all()){
    if(exclude.has(r.message_id)||!isSafe(r.text))continue;
    let tags;try{tags=JSON.parse(r.tags)}catch{continue;}
    if(!Array.isArray(tags)||tags.length>16||!tags.every(t=>isSafe(t)&&!/^(private|secret|sensitive|私密|隐私|敏感)$/iu.test(t.trim())))continue;
    rows.push({text:r.text,tags,scope,kind:r.note_key.startsWith('curated:')?'模型总结':'用户原话'});
  }
  return rows;
}
export function createScopedReader({store,ranker,optionsFor,signal}){
  function readPinned(session){const key=scopeKeys(session)?.session;
    return key?(store(key,false,db=>readRows(db,'session',new Set(),true))??[]):[];
  }
  async function recall(session,query,{signal:callerSignal,excludeIds=[]}={}){
    if(signal.aborted||callerSignal?.aborted||!isSafe(query))return [];
    const keys=scopeKeys(session);if(!keys?.project)return [];
    const exclude=new Set(excludeIds),buckets=tiers.map(t=>keys[t]?store(keys[t],false,db=>readRows(db,t,exclude,false))??[]:[]);
    // Filter to eligible DBs BEFORE ranking. Round robin prevents a busy project
    // from consuming the whole egress budget. Same text uses the narrowest source.
    const owner=new Map();for(const batch of buckets)for(const r of batch)if(!owner.has(repeatKey(r)))owner.set(repeatKey(r),r);
    const rows=[];for(let i=0;rows.length<360&&buckets.some(b=>b.length>i);i++)for(const b of buckets){const r=b[i];if(r&&owner.get(repeatKey(r))===r&&rows.length<360)rows.push(r)}
    if(!rows.length)return [];
    const bounded=callerSignal?AbortSignal.any([signal,callerSignal]):signal;
    const hits=await ranker(rows,query,{...await optionsFor('JEV'),signal:bounded});
    if(bounded.aborted||!Array.isArray(hits))return [];
    let bytes=0;const unique=new Set(),accepted=[];
    for(const hit of hits){const r=owner.get(repeatKey(hit));if(!r||unique.has(r.text))continue;
      if(bytes+Buffer.byteLength(r.text)>4096)continue;
      unique.add(r.text);bytes+=Buffer.byteLength(r.text);accepted.push(r);if(accepted.length===3)break;
    }
    return accepted;
  }
  function local(session,query,tier){
    if(tier!==undefined && !tiers.includes(tier))return [];
    const keys=scopeKeys(session);if(!keys?.project||signal.aborted)return [];
    const needle=query.normalize('NFKC').trim().toLowerCase();
    if(needle&&!isSafe(needle))return [];
    return (tier?[tier]:tiers).flatMap(scope=>keys[scope]?store(keys[scope],false,db=>readRows(db,scope,new Set(),false))??[]:[])
      .filter(r=>!needle||[r.text,...r.tags].some(value=>value.normalize('NFKC').toLowerCase().includes(needle)));
  }
  async function lookup(session,query,opts){opts?.signal?.throwIfAborted();const hits=local(session,query);return hits.length?hits.slice(0,3):recall(session,query,opts);}
  function listScope(session,scope,{contains='',offset=0}={}){const rows=local(session,contains,scope);return {rows:rows.slice(offset,offset+20),total:rows.length,nextOffset:offset+20<rows.length?offset+20:null};}
  const listProject=(s,args)=>listScope(s,'project',args);
  return {readPinned,recall,lookup,listProject,listScope};
}
