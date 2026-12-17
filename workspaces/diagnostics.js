import {createHash} from 'node:crypto';
import {listRuns, readState} from '../dream-store.js';
import {HttpError} from '../task-web.js';

const dayMs = 86400000;
const metrics = new Set(['classified','filtered','maintain','review','confirm','unavailable','insufficient_signal',
  'dependent_assent','below_threshold','saved','updated','skipped','failed','no-evidence','duplicate','recall','hit']);
const token = (key,id) => createHash('sha256').update(`${key}:${id}`).digest('hex');
const has = (db,name) => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);

// Whitelist the projection: audit records can contain earlier versions of forgotten
// text, evidence, model output and session ids. None belong in a diagnostic response.
function history(run) {
  const operations = Array.isArray(run.operations) ? run.operations : [];
  const applied = operations.filter(o=>o?.state==='applied'||o?.state==='accepted' && run.status==='confirmed').length;
  const unresolved=Array.isArray(run.unresolved)?run.unresolved:[];
  const guards={};
  for(const item of unresolved){
    const guard=['constraint','literal','unread'].includes(item?.guard)?item.guard:'unknown';
    guards[guard]=(guards[guard]??0)+1;
  }
  const omitted=unresolved.filter(item=>!operations.some(o=>o?.targets?.[0]?.id===item.targets?.[0]?.id)).length;
  const statuses = ['committed','confirmed','partially-applied','suppressed','failed','incomplete','all-dropped','no-change','pending','declined','undone','expired'];
  return {startedAt:run.startedAt, finishedAt:run.finishedAt, status:statuses.includes(run.status)?run.status:'other',
    trigger:['manual','event'].includes(run.trigger)?run.trigger:'schedule', total:operations.length+omitted, applied, guards,
    unresolved:unresolved.length, retries:Number.isInteger(run.resubmissions)?run.resubmissions:0, undone:!!run.undoneAt};
}

export function createFeature({store,now}) {
  let scheduler;
  const day = () => Math.floor(now()/dayMs);
  // One local counter per day and metric. No message ids, prompts, paths or scores.
  function record(key,names,sessionId) {
    const valid=names.filter(name=>metrics.has(name));
    if(!valid.length || !/^[a-f0-9]{64}$/u.test(key))return;
    try {
      store(key,true,db=>{
        const today=day();
        db.exec(`CREATE TABLE IF NOT EXISTS project_metrics(day INTEGER, name TEXT, n INTEGER, PRIMARY KEY(day,name));
          CREATE TABLE IF NOT EXISTS project_activity(token TEXT PRIMARY KEY, day INTEGER)`);
        db.prepare('DELETE FROM project_metrics WHERE day < ?').run(today-29);
        db.prepare('DELETE FROM project_activity WHERE day < ?').run(today-29);
        const add=db.prepare('INSERT INTO project_metrics VALUES(?,?,1) ON CONFLICT(day,name) DO UPDATE SET n=n+1');
        for(const name of valid)add.run(today,name);
        if(sessionId)db.prepare('INSERT OR REPLACE INTO project_activity VALUES(?,?)').run(token(key,sessionId),today);
      });
    } catch { /* Diagnostics must not prevent a user operation. */ }
  }
  function activity(key) {
    try {
      const seen=store(key,false,db=>has(db,'project_activity') && new Set(db.prepare('SELECT token FROM project_activity WHERE day>=?').all(day()-29).map(r=>r.token)));
      return id=>!!seen?.has(token(key,id));
    } catch { return ()=>false; }
  }
  async function handle(action,input,{key,scope,session}) {
    if(scope!=='project'||action!=='get'||Object.keys(input).length)throw new HttpError(400);
    const report=store(key,false,db=>{
      const counts={};
      if(has(db,'project_metrics'))for(const {name,n} of db.prepare('SELECT name,SUM(n) n FROM project_metrics WHERE day BETWEEN ? AND ? GROUP BY name').all(day()-6,day())){
        if(metrics.has(name))counts[name]=n;
      }
      return {state:readState(db),counts,runs:listRuns(db,10).map(history)};
    }) ?? {state:{active:0,changesSince:0,lastDreamAt:null},counts:{},runs:[]};
    const {state,counts,runs}=report;
    let gate=null;
    try { gate=await scheduler?.diagnose(key,state,session) ?? null; } catch { /* history still available */ }
    return {active:state.active,changes:state.changesSince,lastAttempt:runs[0]?.startedAt??state.lastDreamAt,lastApplied:state.lastAppliedAt??null,counts,runs,gate};
  }
  return {handle,record,activity,attach:value=>{scheduler=value;},source:(key,mid)=>scheduler?.source(key,mid)};
}
