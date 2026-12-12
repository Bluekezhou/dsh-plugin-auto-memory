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
// Scope isolation and privacy filtering always precede selection. These features
// allocate outbound slots only; a local match is never a relevance verdict.
function terms(text) {
  const result = new Set();
  for (const token of text.normalize('NFKC').toLowerCase().match(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}_])+/gu) ?? []) {
    if (!/^\p{Script=Han}/u.test(token)) { result.add(token); continue; }
    const chars = Array.from(token);
    for (let i = 1; i < chars.length; i++) result.add(chars[i - 1] + chars[i]);
  }
  return result;
}

export function recallCandidates(buckets, query, { reserve = false } = {}) {
  const seen = new Set();
  const queues = buckets.map(bucket => bucket.filter(row => {
    const key = repeatKey(row);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }));
  const rows = [];
  for (let i = 0; rows.length < seen.size; i++) {
    for (const queue of queues) if (i < queue.length) rows.push(queue[i]);
  }
  const limit = 60;
  if (rows.length <= limit) return rows;
  const wanted = terms(query.slice(0, 2000));
  const overlap = text => {
    let n = 0;
    for (const term of terms(text)) if (wanted.has(term)) n++;
    return n;
  };
  const older = rows.slice(24);
  const ranked = older.map(row => ({ row, score: 2 * overlap(row.tags.join(' ')) + overlap(row.text) }))
    .filter(item => item.score > 0).sort((a, b) => b.score - a.score);
  const selected = new Set(rows.slice(0, 24));
  for (const { row } of ranked.slice(0, 24)) selected.add(row);
  // Spread the remaining slots across history, including old notes without
  // matching words. Sample each tier separately so a fixed stride cannot skip a tier.
  const rest = queues.map(queue => queue.filter(row => !selected.has(row)));
  const counts = rest.map(() => 0);
  let slots = limit - selected.size;
  while (slots > 0) {
    for (const [i, queue] of rest.entries()) {
      if (slots && counts[i] < queue.length) { counts[i]++; slots--; }
    }
  }
  for (const [i, queue] of rest.entries()) {
    for (let j = 1; j <= counts[i]; j++) selected.add(queue[Math.ceil(j * queue.length / counts[i]) - 1]);
  }
  const first = rows.filter(row => selected.has(row));
  if (!reserve) return first;
  // Backfill only if JEV found nothing in the shortlist. Favor recency but
  // sample across the tail as well, even when query and note share no words.
  const unused = rows.filter(row => !selected.has(row));
  if (unused.length <= 300) return first.concat(unused);
  const recent = unused.slice(0, 150);
  // Avoid filling the entire reserve with a single frequently repeated topic.
  // Unseen tags represent other topics even when they share no words with the query.
  const tagKey = tag => tag.normalize('NFKC').toLowerCase().trim();
  const represented = new Set([...first, ...recent].flatMap(row => row.tags.map(tagKey)));
  const diverse = [], tail = [];
  for (const row of unused.slice(150)) {
    const tags = row.tags.map(tagKey);
    if (diverse.length < 75 && tags.some(tag => tag && !represented.has(tag))) {
      diverse.push(row);
      for (const tag of tags) represented.add(tag);
    } else tail.push(row);
  }
  const samples = 150 - diverse.length;
  for (let j = 0; j < samples; j++) diverse.push(tail[Math.floor((j + .5) * tail.length / samples)]);
  return first.concat(recent, diverse);
}

export function createScopedReader({store,ranker,optionsFor,signal}){
  function readPinned(session){const key=scopeKeys(session)?.session;
    return key?(store(key,false,db=>readRows(db,'session',new Set(),true))??[]):[];
  }
  async function recall(session,query,{signal:callerSignal,excludeIds=[]}={}){
    if(signal.aborted||callerSignal?.aborted||!isSafe(query))return [];
    const keys=scopeKeys(session);if(!keys?.project)return [];
    const exclude=new Set(excludeIds),buckets=tiers.map(t=>keys[t]?store(keys[t],false,db=>readRows(db,t,exclude,false))??[]:[]);
    const rows=recallCandidates(buckets,query,{reserve:true});
    const owner=new Map(rows.map(r=>[repeatKey(r),r]));
    if(!rows.length)return [];
    const bounded=callerSignal?AbortSignal.any([signal,callerSignal]):signal;
    const hits=await ranker(rows.slice(0,60),query,{...await optionsFor('JEV'),signal:bounded,adaptive:true,reserve:rows.slice(60)});
    if(bounded.aborted||!Array.isArray(hits))return [];
    let bytes=0;const unique=new Set(),accepted=[];
    for(const hit of hits){const r=owner.get(repeatKey(hit));if(!r||unique.has(r.text))continue;
      if(bytes+Buffer.byteLength(r.text)>4096)continue;
      unique.add(r.text);bytes+=Buffer.byteLength(r.text);accepted.push(r);if(accepted.length===6)break;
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
