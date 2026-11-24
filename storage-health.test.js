import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readdirSync,existsSync,writeFileSync,symlinkSync,readFileSync,rmSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createStorage,StorageError} from './storage-health.js';
import {registerMemory} from './index.js';
import {decision} from './fixtures/unified-model.js';
import {scopeKeys} from './scopes.js';

function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'dsh-storage-health-')), env=join(root,'fallback'), dir=join(root,'launcher');
  mkdirSync(dir); mkdirSync(env); const old=process.env.DSH_PROFILE_DIR; process.env.DSH_PROFILE_DIR=env;
  t.after(()=>{if(old===undefined)delete process.env.DSH_PROFILE_DIR;else process.env.DSH_PROFILE_DIR=old;
    assert.equal(dirname(root),tmpdir()); rmSync(root,{recursive:true,force:true});});
  const warnings=[], logger={warn:text=>warnings.push(text)};
  const context=value=>({logger,get:key=>key==='profileContext'?value:undefined,
    get profileContext(){assert.fail('Cordis forbids direct access without required injection');}});
  return {root,env,dir,context,warnings};
}

test('optional launcher service wins; only absent service falls back; probe leaves no files',t=>{
  const {env,dir,context,warnings}=fixture(t);
  const ready={ready:true,code:'ready'}, s=createStorage(context({dir}));
  assert.deepEqual(s.getHealth(),ready);
  assert.deepEqual(readdirSync(join(dir,'auto-memory')),[]); assert.deepEqual(readdirSync(env),[]);
  const notDir=join(dir,'file');writeFileSync(notDir,'not a profile');
  for (const value of [null,{}, {dir:'relative'}, {dir:join(dir,'missing')}, {dir:notDir}]) assert.deepEqual(createStorage(context(value)).getHealth(),{ready:false,code:'profile_unavailable'});
  assert.deepEqual(readdirSync(env),[]);
  assert.deepEqual(createStorage(context(undefined)).getHealth(),ready);
  assert.deepEqual(readdirSync(join(env,'auto-memory')),[]);
  assert(warnings.every(w=>!w.includes(dir)&&!w.includes(env)));
});

test('runtime database failure degrades health; unrelated read or domain rejection cannot clear or set it',t=>{
  const {dir,context,warnings}=fixture(t), {store,getHealth}=createStorage(context({dir}));
  const file=join(dir,'auto-memory','system.sqlite');
  const domain=Object.assign(Error('private-version-details'),{code:'version_conflict'});
  assert.throws(()=>store('system',true,()=>{throw domain}),e=>e===domain);
  assert.equal(getHealth().ready,true); assert.deepEqual(warnings,[]);
  writeFileSync(file,'private-not-a-db');
  assert.throws(()=>store('system',true,()=>true),StorageError);
  assert.deepEqual(getHealth(),{ready:false,code:'storage_unavailable'});
  assert.equal(store('b'.repeat(64),false,()=>true),undefined); assert.equal(getHealth().ready,false);
  unlinkSync(file); assert.equal(store('system',true,db=>db.prepare('SELECT count(*) AS n FROM notes').get().n),0);
  assert.equal(getHealth().ready,true); assert(warnings.every(w=>!w.includes('private')&&!w.includes(dir)));
});

test('real SQLite readonly error rolls back the partial transaction and reports a permission failure',t=>{
  const {dir,context}=fixture(t), {store,getHealth}=createStorage(context({dir}));
  store('system',true,()=>{});
  assert.throws(()=>store('system',true,db=>{
    db.exec("INSERT INTO notes VALUES(1,'key','message','uncommitted','[]'); PRAGMA query_only=ON; DELETE FROM notes");
  }),err=>err instanceof StorageError && err.code==='storage_permission');
  assert.equal(store('system',false,db=>db.prepare('SELECT COUNT(*) AS n FROM notes').get().n),0);
  assert.deepEqual(getHealth(),{ready:false,code:'storage_permission'});
  store('system',true,()=>{}); assert.equal(getHealth().ready,true);
});

test('refuse unsafe directory or linked SQLite journal; never follow or overwrite target',t=>{
  const {root,dir,context}=fixture(t), target=join(root,'untouched'), folder=join(dir,'auto-memory');
  writeFileSync(target,'untouched'); symlinkSync(root,folder);
  const s=createStorage(context({dir})); assert.deepEqual(s.getHealth(),{ready:false,code:'unsafe_store'});
  unlinkSync(folder); mkdirSync(folder,{mode:0o700}); s.ensureReady(); assert.equal(s.getHealth().ready,true);
  symlinkSync(target,join(folder,'system.sqlite-journal'));
  assert.throws(()=>s.store('system',true,()=>true),e=>e.code==='unsafe_store');
  assert(!existsSync(join(folder,'system.sqlite'))); assert.equal(readFileSync(target,'utf8'),'untouched');
});

test('failed initialization keeps explicit command listener, reports storage without calling a model; real read error does too',async t=>{
  const {env,dir,context,warnings}=fixture(t), hooks={}, notices=[], session={id:'human',header:{cwd:dir},isOwnSeq:()=>true};
  const agent={session,model:{current:()=>assert.fail('model route touched on failed storage')}};
  let profile={dir:'relative'};
  const ctx={logger:context().logger,get:key=>key==='profileContext'?profile:key==='agents'?new Map([[session.id,agent]]):undefined,
    on:(key,f)=>{hooks[key]=f;}};
  const s=createStorage(ctx);
  registerMemory(ctx,()=>assert.fail('passive tagger invoked'),()=>[],()=>({}),{classifyIntent:async text=>(text==='记住这个结论'?decision():{...decision('forget'),topic:'这个结论'}),deliver:(_s,_id,text)=>notices.push(text)},s);
  let seq=0;
  const user=text=>hooks['session/event'](session,{type:'user/message',surfaceOp:'append',seq:++seq,data:{id:`m${seq}`,role:'user',source:{kind:'user'},content:[{type:'text',text}]}});
  await user('记住这个结论');assert.match(notices.pop(),/未能保存.*profile_unavailable/u);assert.deepEqual(readdirSync(env),[]);
  profile={dir};s.ensureReady(); const key=scopeKeys(session).project;
  writeFileSync(join(dir,'auto-memory',`${key}.sqlite`),'private-not-a-db');
  await user('记住这个结论');assert.match(notices.pop(),/未能保存.*storage_unavailable/u);
  await user('取消项目记忆：这个结论');assert.match(notices.pop(),/未撤回.*storage_unavailable/u);
  assert.equal(s.getHealth().ready,false);assert(warnings.every(w=>!w.includes('private-not-a-db')&&!w.includes(dir)));
});

test('preflight leaves old scope DB and its notes untouched',t=>{
  const {dir,context}=fixture(t), folder=join(dir,'auto-memory'),key='d'.repeat(64);mkdirSync(folder,{mode:0o700});
  const file=join(folder,`${key}.sqlite`),db=new DatabaseSync(file);
  try{db.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY,note_key TEXT UNIQUE NOT NULL,message_id TEXT NOT NULL,text TEXT NOT NULL,tags TEXT NOT NULL)');
    db.prepare('INSERT INTO notes VALUES(1,?,?,?,?)').run('legacy-key','message','历史资料','[]');}finally{db.close()}
  const before=readFileSync(file),s=createStorage(context({dir}));assert.deepEqual(readFileSync(file),before);
  assert.equal(s.store(key,false,db=>db.prepare('SELECT text FROM notes').get().text),'历史资料');
});
