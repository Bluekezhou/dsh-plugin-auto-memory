import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createForgetStore,installForgetTracking} from './forget-store.js';
import {applyCurated} from './curated-store.js';
import {scopeKeys} from './scopes.js';
import {createScopedReader} from './scoped-reader.js';

function fixture(t) {
  const session={id:'owner',header:{cwd:process.cwd()}},keys=scopeKeys(session),dbs=new Map(),calls=[];
  t.after(()=>{for(const db of dbs.values())db.close();});
  function store(key,write,op) {
    calls.push({key,write});let db=dbs.get(key);
    if(!db){if(!write)return;db=new DatabaseSync(':memory:');dbs.set(key,db);
      db.exec('CREATE TABLE notes(id INTEGER PRIMARY KEY,note_key TEXT UNIQUE NOT NULL,message_id TEXT NOT NULL,text TEXT NOT NULL,tags TEXT NOT NULL)');}
    if (!write) return op(db);
    db.exec('BEGIN IMMEDIATE');try{const r=op(db);db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}
  }
  const original=(tier,text,tags=['约定'],mid='m1')=>store(keys[tier],true,db=>db.prepare('INSERT OR IGNORE INTO notes(note_key,message_id,text,tags) VALUES(?,?,?,?)').run(text,mid,text,JSON.stringify(tags)));
  const summary=(tier,text,update={})=>store(keys[tier],true,db=>applyCurated(db,{action:'save',text,tags:['约定'],messageId:text,requestId:text,
    sources:[{sessionId:session.id,seq:1,kind:'user',sha256:'a'.repeat(64),quote:text}],...update},{sessionScoped:tier==='session'}));
  return {session,keys,dbs,store,calls,original,summary,...createForgetStore(store)};
}

test('搜索不依赖模型，不因非命中而打开其他范围写事务或猜测目标',t=>{
  const f=fixture(t);f.original('project','验收用的代号是青芒。');f.original('session','Use Tea for release.',['release']);f.original('system','Use TEAM mode for builds.',['build']);
  f.calls.length=0;assert.deepEqual(f.search(f.session,{scope:'project',topic:'不存在'}),[]);
  assert.deepEqual(f.calls,[{key:f.keys.project,write:false}]);
  assert.equal(f.search(f.session,{topic:'之前提到的那条关于验收代号的记忆'})[0].scope,'project');
  assert.deepEqual(f.search(f.session,{topic:'the previous tea note'}).map(x=>x.scope),['session']);
  for (const query of [{topic:'关于那个'},{topic:''},{scope:'foreign',topic:'代号'}])assert.deepEqual(f.search(f.session,query),[]);
  f.calls.length=0;assert.deepEqual(f.search({...f.session,header:{...f.session.header,delegationDepth:1}},{topic:'验收'}),[]);assert.deepEqual(f.calls,[]);
});

test('旧原话即使以相同 ROWID、来源、原文和标签重新插入，也不能用旧确认撤回',t=>{
  const f=fixture(t), text='验收代号是青芒。';f.original('project',text);
  const query={scope:'project',topic:'验收代号'},[prior]=f.search(f.session,query);
  assert.equal(prior.kind,'用户原话');assert.deepEqual(prior,f.search(f.session,query)[0]);
  f.store(f.keys.project,true,db=>{const r=db.prepare('SELECT * FROM notes').get();db.exec('DELETE FROM notes');db.prepare('INSERT INTO notes VALUES(?,?,?,?,?)').run(r.id,r.note_key,r.message_id,r.text,r.tags);});
  const [current]=f.search(f.session,query);assert.notEqual(prior.id,current.id);
  assert.equal(f.retire(f.session,prior,'c1').status,'stale');
  assert.equal(f.retire({...f.session,id:'another'},current,'c2').status,'stale');
  assert.equal(f.retire(f.session,current,'c3').status,'retired');assert.equal(f.retire(f.session,current,'c4').status,'already_retired');
  f.original('project',text);assert.deepEqual(f.search(f.session,query),[],'旧消息重放不恢复原话');
  const archived=f.dbs.get(f.keys.project).prepare('SELECT * FROM forget_history').get();assert.equal(archived.text,text);assert.equal(archived.message_id,'m1');
  f.original('project',text,['约定'],'new-source');assert.notEqual(f.search(f.session,query)[0].id,current.id);
});

test('模型总结按当前版本撤回；召回与压缩恢复投影消失，所有证据版本仍在',async t=>{
  const f=fixture(t), first='验收代号是青芒。',second='验收代号是白茶。', cmd=f.summary('session',first), q={scope:'session',topic:'验收代号'};
  const [old]=f.search(f.session,q);assert.equal(old.kind,'模型总结');f.summary('session',second,{action:'update',id:cmd.id,expectedVersion:cmd.version});
  const [now]=f.search(f.session,q);assert.equal(now.id,old.id);assert.equal(now.version,2);assert.equal(f.retire(f.session,old,'confirm').status,'stale');
  const reader=createScopedReader({store:f.store,ranker:rows=>rows,optionsFor:()=>({}),signal:new AbortController().signal});
  assert.equal(reader.readPinned(f.session)[0].text,second);assert.equal(f.retire(f.session,now,'confirm2').status,'retired');
  assert.deepEqual(reader.readPinned(f.session),[]);assert.deepEqual(await reader.recall(f.session,'验收代号'),[]);
  assert.equal(f.dbs.get(f.keys.session).prepare('SELECT count(*) AS n FROM curated_versions').get().n,2);
});

test('写失败回滚：不标为已撤回，原投影与确认均保留',t=>{
  const f=fixture(t);f.original('system','验收代号是青芒。');const q={scope:'system',topic:'验收'},[row]=f.search(f.session,q);
  f.store(f.keys.system,true,db=>{installForgetTracking(db);db.exec("CREATE TRIGGER fail_remove BEFORE DELETE ON notes BEGIN SELECT RAISE(ABORT,'test'); END");});
  assert.equal(f.retire(f.session,row,'confirm').status,'failed');assert.deepEqual(f.search(f.session,q),[row]);
  assert.equal(f.dbs.get(f.keys.system).prepare('SELECT count(*) n FROM forget_history').get().n,0);
});
