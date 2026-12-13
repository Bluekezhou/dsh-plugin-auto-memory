import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {scopeKeys} from '../scopes.js';
import {createIntentRouter} from '../intent-route.js';
import {snapshot} from '../dream-store.js';
import {createFeature} from './index.js';

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const make = id => ({id,header:{cwd:process.cwd()},isOwnSeq:()=>true,get events(){throw Error('No history access');}});
  const a=make('one'), b=make('two'), owner=make('owner'), keys=scopeKeys(owner), key=keys.project;
  const context={session:owner,keys,key,scope:'project'};
  const registry={archivedSessionIds:[]};
  const f={db,a,b,key,context,time:1000,registry,mode:'standard',allow:true,kind:'preference',calls:[],sent:[]};
  function store(k,write,fn) {
    assert.equal(k,key);
    if(!write)return fn(db);
    db.exec(`BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY,note_key TEXT UNIQUE NOT NULL,message_id TEXT NOT NULL,text TEXT NOT NULL,tags TEXT NOT NULL)`);
    try { const out=fn(db);db.exec('COMMIT');return out; } catch(e){db.exec('ROLLBACK');throw e;}
  }
  const env={ctx:{get:name=>name==='workspaceRegistry'?f.registry:null},store,now:()=>f.time,
    features:{library:{visible:()=>!f.hidden},policy:{mode:()=>f.mode,reserve:k=>{f.calls.push(k);return f.allow;}}},
    optionsFor:async kind=>{f.calls.push(kind);await f.beforeOptions?.();return {apiKey:'test',baseUrl:'https://example.invalid'};}};
  f.feature=createFeature(env);f.restart=()=>{f.feature=createFeature(env);};
  t.mock.method(globalThis,'fetch',async (_,init)=>{
    const {state,questions}=JSON.parse(init.body);f.sent.push(state);
    if(f.onSend)await f.onSend();
    const answers=Object.fromEntries(Object.keys(questions).map(k=>[k,{type:'noul',noul:k.startsWith(f.kind)?0.98:0.01}]));
    return Response.json({answers});
  });
  f.handle=(action,input={})=>f.feature.handle(action,{revision:f.revision,...input},context);
  f.enable=async()=>{
    f.revision=(await f.handle('list')).revision;
    assert.deepEqual(await f.handle('configure',{enabled:true}),{ok:true});
    f.revision=(await f.handle('list')).revision;
  };
  f.add=(session,seq=1,text='我偏好用简短的项目标题。',extra={},event={})=>{
    const mid='m'+seq;
    return f.feature.observe(session,{type:'user/message',surfaceOp:'append',seq,data:{id:mid,role:'user',source:{kind:'user'},content:[{type:'text',text}]},...event},
      {mid,action:'none',outcome:'classified',observedAt:++f.time,reason:'accepted',guardScores:{private:0,no_store:0},scopeScores:{session:0,system:0},assentScores:{dependent_assent:0},...extra});
  };
  f.pair=()=>{assert.ok(f.add(a));assert.ok(f.add(b));};
  return f;
}

test('off by default; no replay, hidden provenance, out-of-scope or unreviewed traffic',async t=>{
  const f=fixture(t),{a,b}=f;
  assert.equal(f.add(a),false);
  assert.equal((await f.feature.review(f.key)).status,'disabled');
  assert.equal((await f.feature.handle('configure',{enabled:true},{...f.context,scope:'system'})).error!==undefined,true);
  await f.enable();
  for(const extra of [{observedAt:1000},{action:'no-store'},{reason:'private'},{mid:'different'},{guardScores:{}},{guardScores:{private:.6,no_store:0}},
    {guardScores:{private:0,no_store:.7}},{assentScores:{dependent_assent:.8}},{addressed:true},{outcome:'filtered'},{scopeScores:{session:.9,system:0}}])
    assert.equal(f.add(a,1,undefined,extra),false);
  assert.equal(f.add(a,1,'password=example'),false);
  assert.equal(f.add(a,1,undefined,{}, {sourceEventSeqs:[2]}),false);
  assert.equal(f.add({id:a.id,isOwnSeq:a.isOwnSeq,header:{...a.header,origin:'child'}}),false);
  f.registry.archivedSessionIds.push(b.id);
  assert.equal(f.add(b),false);
  assert.ok(f.add(a));assert.equal(f.add(a),false);assert.ok(f.add(a,2));
  assert.equal((await f.feature.review(f.key)).status,'empty');
  assert.deepEqual(f.calls,[]);
});

test('capture only with JEV route metrics, not the generic none result',async t=>{
  const f=fixture(t);await f.enable();f.kind='none';
  let metrics;
  const route=createIntentRouter({optionsFor:async()=>({apiKey:'test',baseUrl:'https://example.invalid'}),analysis:d=>{metrics=d;}});
  const decision=await route({text:'我偏好用简短的项目标题。',mid:'m1'});
  assert.equal(decision.action,'none');
  assert.equal(f.add(f.a,1,undefined,{...decision,guardScores:undefined}),false);
  assert.equal(f.add(f.a,1,undefined,metrics),true);
});

for(const kind of ['preference','correction','experience'])test(`review ${kind} once, save only the confirmed exact text and both references`,async t=>{
  const f=fixture(t);await f.enable();f.kind=kind;
  assert.ok(f.add(f.a,1,'项目的标题曾经比较长。'));assert.ok(f.add(f.b));
  f.allow=false;assert.equal((await f.handle('review')).status,'limited');assert.deepEqual(f.calls,['reflection']);
  f.allow=true;assert.deepEqual(await f.handle('review'),{status:'reviewed',added:1});
  assert.deepEqual(f.calls,['reflection','reflection','JEV']);
  assert.deepEqual(f.sent,[{pair_0:{earlier:'项目的标题曾经比较长。',later:'我偏好用简短的项目标题。'}}]);
  f.restart();assert.equal((await f.handle('review')).status,'empty');
  assert.deepEqual(snapshot(f.db,{write:false}),[]);
  const {items:[item]}=await f.handle('list');assert.equal(item.kind,kind);
  assert.ok((await f.handle('accept',{...item,revision:'stale'})).error);
  assert.equal((await f.handle('accept',{token:item.token,text:'forged'})).status,'saved');
  assert.ok((await f.handle('accept',{token:item.token})).error);
  const [note]=snapshot(f.db,{write:false});assert.equal(note.text,item.text);assert.deepEqual(note.sources.map(s=>s.quote),[item.earlier,item.text]);
});

test('rejection suppresses exact repeats; disable wipes raw evidence and invalidates previous consent',async t=>{
  const f=fixture(t);await f.enable();f.pair();await f.handle('review');
  const [item]=(await f.handle('list')).items;
  assert.equal((await f.handle('reject',item)).status,'rejected');
  f.add(f.a,2);assert.equal((await f.handle('review')).status,'empty');
  await f.handle('configure',{enabled:false});
  assert.equal(f.db.prepare('select count(*) n from reflection_signal').get().n,0);
  await f.enable();assert.ok((await f.handle('accept',item)).error);
  assert.equal((await f.handle('list')).count,0);
});

test('archive, no-store and expiry invalidate pending and in-flight work',async t=>{
  const f=fixture(t);await f.enable();f.pair();
  f.onSend=()=>f.feature.forget(f.a);
  assert.equal((await f.handle('review')).status,'cancelled');
  assert.equal((await f.handle('list')).count,1);
  f.onSend=null;assert.ok(f.add(f.a,2));await f.handle('review');
  const [item]=(await f.handle('list')).items;
  f.registry.archivedSessionIds.push(f.b.id);assert.ok((await f.handle('accept',item)).error);
  assert.equal((await f.handle('list')).count,1);
  f.time+=14*86400000;assert.equal((await f.handle('list')).count,0);
});

test('fail closed on missing registry, paused policy, network errors; no automatic retry',async t=>{
  const f=fixture(t);await f.enable();f.pair();
  const registry=f.registry;f.registry=null;
  assert.equal((await f.feature.review(f.key)).status,'blocked');f.registry=registry;
  f.mode='local';assert.equal((await f.feature.review(f.key)).status,'blocked');assert.equal(f.add(f.a,2),false);
  f.mode='standard';f.onSend=()=>{throw Error('test');};
  assert.equal((await f.handle('review')).status,'failed');
  assert.equal((await f.handle('review')).status,'empty');assert.equal(f.sent.length,1);
});

test('disable during option lookup cancels egress; a simultaneous review cannot reserve twice',async t=>{
  const f=fixture(t);await f.enable();f.pair();
  f.beforeOptions=async()=>{
    assert.equal((await f.handle('review')).status,'busy');
    await f.handle('configure',{enabled:false});
  };
  await f.handle('review');
  assert.deepEqual(f.calls,['reflection','JEV']);assert.deepEqual(f.sent,[]);
  assert.equal((await f.handle('list')).since,null);
});

test('do not restore a matching archived or retired note from observations',async t=>{
  const f=fixture(t);await f.enable();f.pair();
  f.db.exec(`CREATE TABLE forget_generations(note_key TEXT PRIMARY KEY,generation TEXT);
    INSERT INTO forget_generations VALUES('note','generation');
    INSERT INTO notes VALUES(1,'note','mid','我偏好用简短的项目标题。','[]')`);
  f.hidden=true;
  assert.equal((await f.handle('review')).status,'empty');
  assert.deepEqual(f.calls,[]);assert.equal((await f.handle('list')).count,0);
  f.hidden=false;f.add(f.a,2);f.add(f.b,2);
  f.db.exec('CREATE TABLE forget_history AS SELECT text FROM notes');
  assert.equal((await f.handle('review')).status,'empty');assert.deepEqual(f.sent,[]);
});
