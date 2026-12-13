import { createHash } from 'node:crypto';
import { dreamSnapshot, readState, suppressed, fingerprint } from './dream-store.js';
import { isEvidenceText } from './evidence.js';

// Project records are read-only inputs. Versioned host metadata, never a model
// tag or a quotation copied into a summary, grants the single-project exception.
const has = (db, table) => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const human = s => s?.kind==='user' && !!s.sessionId && Number.isSafeInteger(s.seq) && s.seq>=0 &&
  /^[0-9a-f]{64}$/.test(s.sha256) && isEvidenceText('user',s.quote);
export const permission = /(?:自动|默认|直接|允许|无需|不必|跳过|绕过|免除|免|关闭|取消|永久|自动化).{0,12}(?:审批|授权|确认|权限|沙箱)|(?:授权|审批|权限).{0,10}(?:永久|不限|放开|已通过)|\b(?:sudo|permission[s]?|approvals?|authori[sz]\w*|sandbox|bypass|unrestricted|full.access)\b/iu;

function projectRows(db,key,now) {
  const candidates = has(db,'system_candidates') && db.prepare('PRAGMA table_info(system_candidates)').all().some(c=>c.name==='source_seq')
    ? db.prepare('SELECT source_seq FROM system_candidates WHERE id=? AND version=? AND explicit_global=1') : null;
  const declined=suppressed(db,now);
  const rows=[];
  for(const n of dreamSnapshot(db,{write:false,now})) {
    if(n.kind!=='curated' || !isEvidenceText('assistant',n.text) || permission.test(n.text))continue;
    const sources=n.sources.filter(s=>human(s)&&!permission.test(s.quote));
    if(!sources.length || declined.has(fingerprint({op:'promote',targets:[n]})))continue;
    const seq=candidates?.get(n.id,n.version)?.source_seq;
    const explicit=sources.findIndex(s=>s.seq===seq);
    rows.push({...n,key,ref:n.id,writable:false,sources,explicit});
  }
  return rows;
}

// One bounded snapshot feeds both the scheduler and the model. A settled
// system run acknowledges only that snapshot, never edits arriving mid-run.
export function projectEvidence(store,listKeys,now) {
  const groups=[];
  for(const key of [...new Set(listKeys?.()??[])].sort()) {
    if(!/^[a-f0-9]{64}$/.test(key))continue;
    const rows=store(key,false,db=>projectRows(db,key,now))??[];
    if(rows.length)groups.push(rows);
  }
  const refs=groups.flatMap((rows,i)=>rows.map(n=>({...n,project:i+1,id:`p${i+1}:${n.id}`})))
    .sort((a,b)=>Number(b.explicit>=0)-Number(a.explicit>=0)||(b.recordedAt??0)-(a.recordedAt??0)).slice(0,200);
  return {refs,eligible:refs.some(r=>r.explicit>=0)||new Set(refs.map(n=>n.key)).size>=3,
    revision:digest(refs.map(n=>[n.key,n.ref,n.version,n.explicit]))};
}
export function systemGateState(store,listKeys,now) {
  const {eligible,revision}=projectEvidence(store,listKeys,now);
  const {state,previous}=store('system',false,db=>({state:readState(db),previous:has(db,'dream_evidence') && db.prepare('SELECT revision FROM dream_evidence WHERE id=1').get()?.revision}))??{};
  if(!eligible && !previous)return state;
  const base=state??{active:0,changesSince:0,lastDreamAt:null,retryAfter:null};
  return {...base,active:Math.max(base.active,eligible||previous!==revision?2:0),changesSince:base.changesSince+Number(previous!==revision)};
}
export function acknowledgeEvidence(db,revision) {
  db.exec('CREATE TABLE IF NOT EXISTS dream_evidence(id INTEGER PRIMARY KEY,revision TEXT NOT NULL)');
  db.prepare('INSERT OR REPLACE INTO dream_evidence VALUES(1,?)').run(revision);
}

// All targets must contribute a verified quote. Three independent projects and
// sessions, or the exact quote marked global by the ordinary capture path.
export function support(targets,quotes) {
  const rows=quotes.map(q=>({note:targets.find(n=>n.id===q.note),index:q.index}));
  if(!rows.length || rows.some(({note,index})=>!note || !human(note.sources[index]) || permission.test(note.sources[index].quote)) ||
    targets.some(t=>!rows.some(r=>r.note===t)))return null;
  const unique=new Map(rows.map(({note,index})=>{const s=note.sources[index];return [JSON.stringify([s.sessionId,s.seq]),s];}));
  if(unique.size!==rows.length)return null;
  if(!rows.some(({note,index})=>note.explicit===index)) {
    // Match distinct sessions to distinct project partitions, not two separate
    // counts which can both be inflated by reusing one session across stores.
    const independent=(at,keys,sessions)=>{
      if(keys.size>=3)return true;
      for(let i=at;i<rows.length;i++){
        const {note,index}=rows[i], sid=note.sources[index].sessionId;
        if(keys.has(note.key)||sessions.has(sid))continue;
        if(independent(i+1,new Set([...keys,note.key]),new Set([...sessions,sid])))return true;
      }
      return false;
    };
    if(!independent(0,new Set(),new Set()))return null;
  }
  return [...unique.values()];
}

export function currentSupport(store,op,run,now) {
  const rows=[];
  for(const t of op.targets){
    const current=store(t.key,false,db=>projectRows(db,t.key,now).find(n=>n.id===t.ref && n.version===t.version));
    const before=run.notes.get(t.id);
    if(!current || current.text!==before.text || digest(current.sources)!==digest(before.sources) || current.explicit!==before.explicit)return null;
    rows.push({...current,id:t.id});
  }
  return support(rows,op.quotes);
}
