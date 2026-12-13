import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { createFeature } from './index.js';
import { applyCurated, listCurated, pruneNotes, schema } from '../curated-store.js';
import { installForgetTracking } from '../forget-store.js';
import { applyOperations, canDream, dreamSnapshot, installDreamTracking, retireProduct, retirePromotedOrigins, snapshot, sourcesFor, undoOperations, readState, setDates, undated } from '../dream-store.js';

const cmd = (text, extra={}) => ({ action:'save', requestId:randomUUID(), messageId:'source', text, tags:['Docs'], sources:[{
  sessionId:'private-session', kind:'file', path:'private/file', seq:3, sha256:'a'.repeat(64), quote:'Always use examples',
}], ...extra });
function fixture(t) {
  const db = new DatabaseSync(':memory:'); t.after(()=>db.close()); db.exec(schema);
  let now = Date.now()-10000;
  const store = (key,write,fn) => {
    assert.equal(key,'local');
    if (!write) return fn(db);
    db.exec('BEGIN IMMEDIATE');
    try { installForgetTracking(db); installDreamTracking(db); const r = fn(db); db.exec('COMMIT'); return r; }
    catch(e) { db.exec('ROLLBACK'); throw e; }
  };
  const f = createFeature({ store, now:()=>now });
  const call = (action,input,scope='project') => f.handle(action,input,{key:'local',scope});
  const get = async id => (await call('detail',{id})).note;
  const original = (key='key', text='Original text', message='orig') => db.prepare('INSERT OR IGNORE INTO notes(note_key,message_id,text,tags) VALUES(?,?,?,?)').run(key,message,text,'["docs"]');
  return { db, f, call, get, original, tick:()=>++now, now:()=>now, save:text=>applyCurated(db,cmd(text)) };
}

test('read-only search, pagination, lazy original tracking and safe version evidence',async t=>{
  const {db,f,call,save,original} = fixture(t);
  const {id} = save('Documentation style');
  assert.equal(f.visibleRows(db).size,0);
  assert.equal((await call('list',{query:'ＤＯＣＳ',key:'foreign'})).total,1);
  const detail = await call('detail',{id});
  assert.equal(detail.versions[0].sources[0].quote,'Always use examples');
  assert.doesNotMatch(JSON.stringify(detail),/private-session|private\/file|aaaaaaa/);
  assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE name='library_meta'").get().n,0);
  for(let i=0;i<25;i++) original('k'+i,'Original number '+i);
  original('unsafe','token=unacceptable');
  const page = await call('list',{page:1});
  assert.equal(page.total,26); assert.equal(page.rows.length,6);
  assert.equal((await call('list',{query:'ORIGINAL NUMBER 24'})).rows[0].kind,'original');
  assert.ok((await call('constructor',{})).error);
});

test('edit an original without claiming a new quote, revert and explicitly withdraw',async t=>{
  const {db,call,get,original,f} = fixture(t);
  original(); const n = (await call('list')).rows[0];
  await call('importance',{...n,importance:4});
  assert.ok((await call('lock',{...n,locked:true})).error);
  const current = await get(n.id);
  for(const text of ['token=abc','a','x'.repeat(481)]) assert.ok((await call('edit',{...current,text})).error);
  const edit = await call('edit',{...current,text:'Owner correction',sources:[{quote:'fake'}]});
  assert.notEqual(edit.id,n.id); assert.equal(edit.version,2);
  assert.ok((await call('detail',n)).error);
  const d = await call('detail',edit);
  assert.equal(d.note.importance,4); assert.equal(d.note.kind,'curated');
  assert.deepEqual(d.versions.map(v=>[v.author,v.text,v.sources]),[['owner','Owner correction',[]],['original','Original text',[]]]);
  assert.equal(f.visibleRows(db).size,1);
  assert.equal(original().changes,0);
  const r = await call('revert',{...d.note,toVersion:1,text:'forged'});
  assert.equal(r.version,3); assert.equal((await get(r.id)).text,'Original text');
  assert.ok((await call('withdraw',{...d.note,confirm:true})).error);
  assert.ok((await call('withdraw',await get(r.id))).error);
  assert.deepEqual(await call('withdraw',{...await get(r.id),confirm:true}),{withdrawn:true});
  assert.equal((await call('list')).total,0); assert.equal(f.visibleRows(db).size,0);
});

test('owner edits retain old evidence but never claim it or exceed session quota',async t=>{
  const {db,call,save,original,get} = fixture(t);
  const a = save('Initial rule'); const first = await get(a.id);
  const next = await call('edit',{...first,text:'Edited rule',sources:[{quote:'untrusted'}]});
  const d = await call('detail',next);
  assert.deepEqual(d.versions[0].sources,[]); assert.equal(d.versions[1].sources[0].quote,'Always use examples');
  assert.ok((await call('edit',{...first,text:'Stale overwrite'})).error);
  for(let i=1;i<24;i++) save('Other rule '+i);
  original(); const n = (await call('list',{query:'Original text'})).rows[0];
  assert.ok((await call('edit',{...n,text:'Would exceed quota'},'session')).error);
  assert.equal((await get(n.id)).kind,'original');
  db.exec(`CREATE TRIGGER fail_owner BEFORE INSERT ON notes WHEN NEW.message_id LIKE 'library:%' BEGIN SELECT RAISE(ABORT,'reject'); END`);
  await assert.rejects(call('edit',{...n,text:'Cannot persist'}));
  assert.equal((await get(n.id)).text,n.text); assert.equal(db.prepare('SELECT count(*) n FROM forget_history').get().n,0);
});

test('archive/restore, review expiry, lock and incarnation-specific metadata',async t=>{
  const {db,f,call,get,original,now,tick} = fixture(t); original();
  const n = (await call('list')).rows[0];
  assert.ok((await call('review',{...n,validUntil:now()})).error);
  await call('review',{...n,validUntil:now()+1});
  assert.equal(f.visible(db,n),true); tick(); assert.equal(f.visible(db,n),false);
  assert.equal((await call('list',{status:'expired'})).total,1);
  await call('archive',await get(n.id)); await call('restore',await get(n.id));
  assert.equal(f.visible(db,n),false);
  await call('review',{...await get(n.id),validUntil:null});
  await call('lock',{...await get(n.id),locked:true});
  assert.equal(f.visible(db,n),true); assert.equal(f.visibleRows(db).get('key').locked,true);
  assert.ok((await call('withdraw',{...await get(n.id),confirm:true})).error);
  assert.ok((await call('archive',await get(n.id))).error);
  await call('lock',{...await get(n.id),locked:false});
  db.exec('DELETE FROM notes'); original(); assert.equal(f.visibleRows(db).size,0);
  assert.notEqual((await call('list')).rows[0].id,n.id);
});

for (const action of ['lock','archive','review']) test(`${action} blocks worker, Dream apply, promotion, undo and capacity eviction`, async t=>{
  const {db,call,get,save,original,now,tick} = fixture(t);
  const a = save('Keep examples simple'), b = save('Keep samples small');
  const rewrite = { op:'rewrite', targets:[a], text:'Keep examples concise', tags:['Docs'] };
  const [applied] = applyOperations(db,'r',[rewrite]); assert.equal(applied.state,'applied');
  const note = await get(a.id);
  await call(action,{...note,locked:true,validUntil:now()+1}); tick();
  assert.equal(canDream(db,note),false); assert.deepEqual(sourcesFor(db,note),[]);
  assert.deepEqual(dreamSnapshot(db).map(n=>n.id),[b.id]);
  assert.equal(readState(db).active,1);
  db.prepare('UPDATE curated_versions SET created_at=NULL WHERE id=?').run(a.id);
  assert.deepEqual(undated(db),[]);
  setDates(db,[{...note,time:100}]); assert.equal((await get(a.id)).recordedAt,null);
  assert.equal(listCurated(db).length,1); assert.equal(listCurated(db,25,{includeProtected:true}).length,2);
  assert.throws(()=>applyCurated(db,cmd('New examples rule',{id:a.id,action:'update',expectedVersion:2})),{code:'version_conflict'});
  assert.equal(undoOperations(db,'r',[applied])[0].state,'kept');
  for(const op of ['rewrite','merge','retire']) assert.equal(applyOperations(db,'later',[{...rewrite,op,targets:op==='merge'?[b,note]:[note]}])[0].reason,'changed');
  assert.equal(retirePromotedOrigins(db,'promote',[note])[0].state,'dropped');
  assert.equal(retireProduct(db,'promote',note),false);
  for(let i=0;i<520;i++) original('key'+i,'Other note '+i);
  pruneNotes(db); assert.equal((await get(a.id)).version,2); assert.equal(await get(b.id),undefined);
});

test('undo of a keep-one merge cannot restore duplicates after the retained item is locked',async t=>{
  const {db,call,get,save} = fixture(t);
  const a=save('First memory'), b=save('Second memory');
  const [merged] = applyOperations(db,'r',[{op:'merge',targets:[a,b],quotes:[{note:a.id,index:0}],text:'First memory',tags:['Docs']}]);
  assert.equal(merged.state,'applied'); await call('lock',{...await get(a.id),locked:true});
  assert.equal(undoOperations(db,'r',[merged])[0].state,'kept'); assert.equal(snapshot(db).length,1);
});

test('protected original survives session deduplication; importance breaks FIFO ties',async t=>{
  const {db,call,get,original} = fixture(t); original(); original('priority','Important rule');
  const rows = (await call('list')).rows;
  const n = rows.find(r=>r.text==='Original text'), p = rows.find(r=>r.text==='Important rule');
  await call('lock',{...n,locked:true}); await call('importance',{...p,importance:5});
  applyCurated(db,cmd(n.text),{sessionScoped:true});
  for(let i=0;i<540;i++) original('other'+i,'Other note '+i);
  pruneNotes(db,true); assert.equal((await get(n.id)).locked,true); assert.equal((await get(p.id)).importance,5);
});
