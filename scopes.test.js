import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { scopeKeys } from './scopes.js';
import { createSidecar } from './sidecar.js';
import { applyCurated, listCurated, pruneNotes } from './curated-store.js';
import { createScopedReader } from './scoped-reader.js';
import { retireCurated } from './retire.js';

const cwd=process.cwd(), session=(id,c=cwd)=>({id,header:{cwd:c}});

test('physical domains: exact id, legacy canonical project, profile-local system, no fallback',()=>{
  const a=scopeKeys(session('../../parent')), b=scopeKeys(session('../../parent ')), c=scopeKeys(session('../../parent',dirname(cwd)));
  assert.match(a.session,/^session-[0-9a-f]{64}$/u);
  assert.notEqual(a.session,b.session);assert.equal(a.session,c.session);
  assert.equal(a.project,createHash('sha256').update(realpathSync(cwd)).digest('hex'));
  assert.equal(a.project,b.project);assert.notEqual(a.project,c.project);assert.equal(a.system,c.system);
  assert.equal(new Set(Object.values(a)).size,3);
  assert.deepEqual(scopeKeys(session(undefined)),{project:a.project,session:undefined,system:undefined});
  for (const header of [{cwd:'relative'},{cwd,origin:'subagent'},{cwd,delegationDepth:1}])assert.equal(scopeKeys({header}),undefined);
});

function fixture(t){
  const s={...session('current'),isOwnSeq:()=>true},keys=scopeKeys(s),dbs=new Map(),messages=[],answers=[],known=[],agents=new Map([[s.id,{session:s,model:{current:()=>({provider:'x',model:'y'})}}]]);
  t.after(()=>{for(const db of dbs.values())db.close()});
  const store=(key,write,fn)=>{let db=dbs.get(key);if(!db && !write)return;
    if(!db){db=new DatabaseSync(':memory:');dbs.set(key,db)}if(!write)return fn(db);
    db.exec('BEGIN IMMEDIATE');try{const result=fn(db);db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}};
  const handle=createSidecar({ctx:{get:k=>k==='agents'?agents:undefined},signal:new AbortController().signal,store,
    deliver:async(_s,_id,m)=>messages.push(m),worker:async args=>{known.push(args.known);return answers.shift()},
    evidenceFor:async({trigger})=>{const text=trigger.data.content[0].text;return {list:()=>[],read:()=>({id:'e1',kind:'user',text,source:{kind:'user',sessionId:s.id,seq:trigger.seq,sha256:createHash('sha256').update(text).digest('hex')}})}}});
  let seq=0;
  return {keys,dbs,answers,messages,known,store,send:(text,scope='session')=>{const input=text+'：支持这条关于测试的事实';const event={type:'user/message',surfaceOp:'append',seq:++seq,data:{id:'msg-'+seq,role:'user',source:{kind:'user'},content:[{type:'text',text:input}]}};return handle(s,event,input,keys.project,{classified:true,action:'maintain',scope,scopeSource:'explicit'})},
    save(text){answers.push({action:'save',text,tags:['test'],sources:[{id:'e1',quote:'支持这条'}]})}};
}

test('replaying a historical unqualified save leaves its session note in place',async t=>{
  const h=fixture(t),text='菜单使用推送事件。',messageId='msg-1';
  const requestId=createHash('sha256').update(JSON.stringify(['current',messageId])).digest('hex');
  h.store(h.keys.session,true,db=>applyCurated(db,{action:'save',text,tags:['菜单'],messageId,requestId,
    sources:[{kind:'user',sessionId:'current',seq:1,quote:text,sha256:'a'.repeat(64)}]},{sessionScoped:true}));
  await h.send('记住：'+text,'project');assert.deepEqual([...h.dbs.keys()],[h.keys.session]);
  assert.deepEqual(h.known,[]);assert.equal(listCurated(h.dbs.get(h.keys.session))[0].version,1);
});

test('session promotion retains original evidence, persists past FIFO churn and does not revive after retirement',t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  const s=session('promote'),key=scopeKeys(s).session;
  const reader=createScopedReader({store:(k,_,fn)=>k===key?fn(db):undefined});
  db.exec('CREATE TABLE notes(id INTEGER PRIMARY KEY,note_key TEXT UNIQUE NOT NULL,message_id TEXT NOT NULL,text TEXT NOT NULL,tags TEXT NOT NULL)');
  const put=db.prepare('INSERT INTO notes(note_key,message_id,text,tags) VALUES(?,?,?,?)');
  put.run('legacy','original-msg','Keep  summaries short!','["original"]');
  const fact='Keep summaries short.',cmd={text:fact,action:'save',requestId:'pin',messageId:'direct',tags:['summary'],
    sources:[{kind:'user',sessionId:s.id,seq:1,quote:'Keep summaries short.',sha256:'a'.repeat(64)}]};
  assert.deepEqual(reader.readPinned(s),[]);
  const pin=applyCurated(db,cmd,{sessionScoped:true});assert.equal(pin.status,'saved');
  assert.deepEqual({...db.prepare('SELECT pin_id,text,message_id,tags FROM pinned_originals').get()},
    {pin_id:pin.id,text:'Keep  summaries short!',message_id:'original-msg',tags:'["original"]'});
  for(let i=0;i<520;i++)put.run('passive-'+i,'p'+i,'Another fact '+i,'[]');
  put.run('legacy','again','Keep summaries short.','["again"]');pruneNotes(db,true);
  assert.equal(db.prepare('select count(*) n from notes').get().n,512);
  assert.deepEqual(reader.readPinned(s).map(r=>r.text),[fact]);
  assert.equal(retireCurated(db,{text:fact,requestId:'retire',messageId:'retire-it'}).status,'retired');
  assert.deepEqual(reader.readPinned(s),[]);assert.equal(db.prepare('SELECT count(*) n FROM pinned_originals').get().n,2);
  assert.equal(db.prepare('select count(*) n from notes where text=?').get(fact).n,0);
});

for(const countLimit of [true,false])test(`session ${countLimit?'count':'UTF-8 byte'} overflow rolls back note and receipt`,async t=>{
  const h=fixture(t),limit=countLimit?24:6;
  for(let i=0;i<=limit;i++){
    h.save('会话约定'+i+(countLimit?'。':'中'.repeat(400)));await h.send('本会话记住测试约定');
    assert.match(h.messages.at(-1),i<limit?/已新增/:/先撤回或精简/);
  }
  const db=h.dbs.get(h.keys.session);assert.equal(listCurated(db).length,limit);
  assert.equal(db.prepare('select count(*) n from curated_requests').get().n,limit);
});
