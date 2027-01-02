// A held row is for local verification only. It is never an input to a new model call.
export const retentionSchema = `
  CREATE TABLE IF NOT EXISTS reflection_held (id INTEGER PRIMARY KEY, sid TEXT NOT NULL, seq INTEGER NOT NULL,
    observed INTEGER NOT NULL, text TEXT NOT NULL, digest TEXT NOT NULL, checked INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS reflection_outcome (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, token TEXT UNIQUE NOT NULL,
    kind TEXT NOT NULL, mode TEXT NOT NULL, result TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS reflection_evictions(day INTEGER PRIMARY KEY, processed INTEGER NOT NULL, unprocessed INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS reflection_adaptive(id INTEGER PRIMARY KEY CHECK(id=1));`;

const referenced = `SELECT first AS id FROM reflection_pending UNION SELECT second FROM reflection_pending
  UNION SELECT signal FROM reflection_support UNION SELECT signal FROM reflection_dependencies
  UNION SELECT j.value FROM reflection_summary s,json_each(s.ids) j`;
const available = `SELECT id FROM reflection_signal UNION ALL SELECT id FROM reflection_held`;
const day = 86400000;
export const signalTTL = 30 * day;
export const processed = (row,route) => route ? row.checked===2 : row.checked!==0;

export function outcome(db,at,item,result){
  db.prepare('INSERT OR IGNORE INTO reflection_outcome(at,token,kind,mode,result) VALUES(?,?,?,?,?)')
    .run(at,item.token,item.kind,item.ids || item.synthesized?'synthesis':'jev',result);
}
export function release(db){
  db.exec(`DELETE FROM reflection_support WHERE fingerprint NOT IN (SELECT fingerprint FROM reflection_pending)
      OR signal NOT IN (${available});
    DELETE FROM reflection_dependencies WHERE token NOT IN (SELECT token FROM reflection_summary);
    DELETE FROM reflection_held WHERE id NOT IN (${referenced});
    DELETE FROM reflection_reply WHERE signal NOT IN (${available})`);
}
export function invalidate(db,at,reason){
  for(const [table,where] of [
    ['reflection_pending',`first NOT IN (${available}) OR second NOT IN (${available})`],
    ['reflection_summary',`EXISTS (SELECT 1 FROM json_each(reflection_summary.ids) WHERE value NOT IN (${available}))
      OR token IN (SELECT token FROM reflection_dependencies WHERE signal NOT IN (${available}) OR signal NOT IN (SELECT signal FROM reflection_reply))`]
  ]){
    for(const item of db.prepare(`SELECT * FROM ${table} WHERE ${where}`).all()){
      outcome(db,at,item,reason);
      db.prepare(`DELETE FROM ${table} WHERE token=?`).run(item.token);
    }
  }
  release(db);
}
export function trimPool(db,at,capacity,route,inFlight){
  const today=Math.floor(at/day);
  db.prepare('DELETE FROM reflection_outcome WHERE at<=?').run(at-signalTTL);
  db.prepare('DELETE FROM reflection_evictions WHERE day<=?').run(today-30);
  for(const table of ['reflection_signal','reflection_held'])db.prepare(`DELETE FROM ${table} WHERE observed<=?`).run(at-signalTTL);
  invalidate(db,at,'expired');
  const excess=db.prepare('SELECT count(*) n FROM reflection_signal').get().n-capacity;
  if(excess<=0)return;
  const refs=new Set(db.prepare(referenced).all().map(r=>r.id));
  const buckets=[[],[],[],[]];
  for(const row of db.prepare('SELECT id,checked FROM reflection_signal ORDER BY id').all()){
    if(inFlight?.has(row.id))continue;
    buckets[(processed(row,route)?0:2)+Number(refs.has(row.id))].push(row);
  }
  const hold=db.prepare(`INSERT INTO reflection_held(id,sid,seq,observed,text,digest,checked)
    SELECT id,sid,seq,observed,text,digest,checked FROM reflection_signal WHERE id=?`);
  const remove=db.prepare('DELETE FROM reflection_signal WHERE id=?');
  let done=0;
  for(const row of buckets.flat().slice(0,excess)){
    if(refs.has(row.id))hold.run(row.id);
    if(processed(row,route))done++;
    remove.run(row.id);
  }
  db.prepare(`INSERT INTO reflection_evictions VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET
    processed=processed+excluded.processed,unprocessed=unprocessed+excluded.unprocessed`).run(today,done,excess-done);
  release(db);
}
