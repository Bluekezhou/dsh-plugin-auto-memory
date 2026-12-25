// Session and message numbers are local to one batch. The sole persistent
// reference is a pending suggestion's local signal number, never its text.
export const historySchema=`CREATE TABLE IF NOT EXISTS reflection_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT, started INTEGER NOT NULL, automatic INTEGER NOT NULL,
  finished INTEGER, status TEXT NOT NULL, failure TEXT, pairs TEXT NOT NULL);`;
const keep=30;
export function pruneHistory(db,cutoff) {
  db.prepare(`DELETE FROM reflection_history WHERE started<=? OR id NOT IN
    (SELECT id FROM reflection_history ORDER BY id DESC LIMIT ?)`).run(cutoff,keep);
}
export function beginReview(db,started,automatic,pairs,id,synthesis=false) {
  const sessions=new Map(),messages=new Map();
  function number(map,key) {
    if(!map.has(key))map.set(key,map.size+1);
    return map.get(key);
  }
  const layout=JSON.stringify(pairs.map(pair=>({synthesis,refs:pair.map(r=>[number(sessions,r.sid),number(messages,r.id)])})));
  if(id){
    db.prepare('UPDATE reflection_history SET pairs=? WHERE id=?').run(layout,id);
    return id;
  }
  const result=db.prepare("INSERT INTO reflection_history(started,automatic,status,pairs) VALUES(?,?,'running',?)")
    .run(started,Number(automatic),layout);
  db.prepare('DELETE FROM reflection_history WHERE id<=?').run(result.lastInsertRowid-keep);
  return result.lastInsertRowid;
}
export function endReview(db,id,finished,status,failure,details) {
  const row=db.prepare('SELECT pairs FROM reflection_history WHERE id=?').get(id);
  if(!row)return;
  const pairs=JSON.parse(row.pairs).map(({refs,synthesis},i)=>({refs,synthesis,...details?.[i]}));
  db.prepare('UPDATE reflection_history SET finished=?,status=?,failure=?,pairs=? WHERE id=?')
    .run(finished,status,status==='failed'?failure:null,JSON.stringify(pairs),id);
}
export function resolveSuggestion(db,second,status) {
  const update=db.prepare('UPDATE reflection_history SET pairs=? WHERE id=?');
  for(const row of db.prepare('SELECT id,pairs FROM reflection_history').all()){
    const pairs=JSON.parse(row.pairs);
    if(!pairs.some(p=>p.second===second))continue;
    for(const p of pairs)if(p.second===second){delete p.second;p.resolution=status;}
    update.run(JSON.stringify(pairs),row.id);
  }
}
export function reviewHistory(db,now,pending) {
  const visible=new Map(pending.map((p,i)=>[p.second,i]));
  return db.prepare('SELECT * FROM reflection_history ORDER BY id DESC LIMIT ?').all(keep).map(row=>{
    const layout=JSON.parse(row.pairs);
    const pairs=layout.map(({refs,values,kind,reason,second,resolution})=>({
      refs,values,kind,reason,resolution,candidate:visible.get(second)
    }));
    const refs=pairs.flatMap(p=>p.refs);
    return {batchId:row.id,started:row.started,automatic:!!row.automatic,elapsed:row.finished===null?null:Math.max(0,row.finished-row.started),
      status:row.status==='running' && now-row.started>120000?'unknown':row.status,failure:row.failure,
      messages:new Set(refs.map(r=>r[1])).size,sessions:new Set(refs.map(r=>r[0])).size,
      ...(layout[0]?.synthesis ? {synthesis:true,added:layout[0].added??0,pairs:[]} :
        {added:pairs.filter(p=>p.reason==='added').length,pairs})};
  });
}
