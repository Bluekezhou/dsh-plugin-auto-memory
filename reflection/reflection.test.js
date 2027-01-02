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
  const env={ctx:{get:name=>name==='workspaceRegistry'?f.registry:f.services?.[name]},store,now:()=>f.time,
    features:{library:{visible:()=>!f.hidden},policy:{mode:()=>f.mode,reserve:(k,project)=>{assert.equal(project,key);f.calls.push(k);return f.allow;}}},
    optionsFor:async kind=>{f.calls.push(kind);await f.beforeOptions?.();return {apiKey:'test',baseUrl:'https://example.invalid'};}};
  f.feature=createFeature(env);f.restart=()=>{f.feature=createFeature(env);};
  t.mock.method(globalThis,'fetch',async (_,init)=>{
    const {state,questions}=JSON.parse(init.body);f.sent.push(state);
    if(f.onSend)await f.onSend();
    const answers=Object.fromEntries(Object.keys(questions).map(k=>[k,{type:'noul',noul:f.scores?.[k]??(k.startsWith(f.kind)?0.98:0.01)}]));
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

test('history reports actual pair scores, not guessed outcomes, and never duplicates original messages',async t=>{
  const f=fixture(t);await f.enable();await toggle(f);f.pair();f.add(f.context.session);
  f.scores={preference_0:.8999,correction_1:.95,preference_2:.9};
  f.onSend=async()=>{
    assert.equal((await f.handle('list')).history[0].status,'running');
    f.time+=37;
  };
  assert.deepEqual(await auto(f),{status:'reviewed',added:1});
  f.restart();
  const {history:[h],items:[item]}=await f.handle('list');
  assert.equal(h.automatic,true);assert.equal(h.elapsed,37);assert.equal(h.sessions,3);assert.equal(h.messages,3);
  assert.deepEqual(h.pairs.map(p=>p.reason),['below','ambiguous','added']);
  assert.equal(h.pairs[0].values.preference,.8999);assert.equal(h.pairs[2].candidate,0);
  assert.doesNotMatch(JSON.stringify(f.db.prepare('SELECT * FROM reflection_history').all()),/项目标题|owner|"one"|"two"|example.invalid/);
  assert.equal((await f.handle('accept',item)).status,'saved');
  const resolved=(await f.handle('list')).history[0].pairs[2];
  assert.equal(resolved.candidate,undefined);assert.equal(resolved.resolution,'saved');
  assert.equal(f.sent.length,1);
});

test('history separates no match from transport errors, budget limits and configuration failures',async t=>{
  const f=fixture(t);await f.enable();f.pair();f.kind='none';
  f.db.exec('DROP TABLE reflection_history');
  assert.deepEqual((await f.handle('list')).history,[]);
  f.allow=false;await f.handle('review');f.allow=true;
  f.beforeOptions=()=>{throw Error('sensitive configuration value');};await f.handle('review');
  f.beforeOptions=null;await f.handle('review');
  f.add(f.a,2);f.onSend=()=>{throw Error('sensitive network details');};await f.handle('review');
  const {history}=await f.handle('list');
  assert.deepEqual(history.map(h=>[h.status,h.failure]),[['failed','network'],['reviewed',null],['failed','configuration'],['limited',null]]);
  assert.equal(history[1].added,0);assert.equal(history[1].pairs[0].reason,'below');
  assert.equal(history[0].pairs[0].values,undefined);assert.doesNotMatch(JSON.stringify(history),/sensitive/);
  await f.handle('configure',{enabled:false});
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM reflection_history').get().n,0);
});

test('history has count and time bounds; idle checks and revocation leave no new batches',async t=>{
  const f=fixture(t);await f.enable();await f.handle('review');
  assert.equal((await f.handle('list')).history.length,0);
  f.pair();f.allow=false;
  for(let n=0;n<32;n++){f.time++;await f.handle('review');}
  assert.equal((await f.handle('list')).history.length,30);
  f.time+=14*86400000;assert.equal((await f.handle('list')).history.length,0);
  f.allow=true;f.add(f.a,2);f.add(f.b,2);
  f.onSend=()=>f.handle('configure',{enabled:false});
  await f.handle('review');await f.enable();assert.deepEqual((await f.handle('list')).history,[]);
});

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
  f.time+=14*86400000;assert.equal((await f.handle('list')).count,1);
  f.time+=16*86400000;assert.equal((await f.handle('list')).count,0);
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

const auto=f=>f.feature.review(f.key,{automatic:true});
function fillPool(f,n){
  for(let i=0;i<n;i++)assert.ok(f.add(f.context.session,1000+i,`独立学习样例编号 ${i}`));
}
test('upgrade keeps previous pending receipts and never opts an existing project into acceleration',async t=>{
  const f=fixture(t);await f.enable();await toggle(f);f.pair();await f.handle('review');
  const [item]=(await f.handle('list')).items;
  f.db.exec('DROP TABLE reflection_held; DROP TABLE reflection_outcome; DROP TABLE reflection_evictions; DROP TABLE reflection_adaptive');
  f.restart();const list=await f.handle('list');
  assert.equal(list.automatic,true);assert.equal(list.adaptive,false);assert.equal(list.count,2);
  assert.deepEqual(list.items,[item]);assert.equal((await f.handle('accept',item)).status,'saved');
});
test('capacity evicts processed first, keeps an unreviewed backlog and counts unavoidable loss',async t=>{
  const f=fixture(t);await f.enable();await enableSynthesis(f);
  f.add(f.a,1,'历史未处理消息。');f.add(f.a,2,'已处理的消息。');
  f.db.exec('UPDATE reflection_signal SET checked=2 WHERE id=2');
  fillPool(f,499);
  const state=await f.handle('list');assert.equal(state.count,500);assert.equal(state.processed,0);
  assert.equal(f.db.prepare('SELECT min(id) n FROM reflection_signal').get().n,1);
  f.add(f.a,3,'最新一条消息。');
  assert.equal(f.db.prepare('SELECT min(id) n FROM reflection_signal').get().n,3);
  assert.deepEqual({...f.db.prepare('SELECT processed,unprocessed FROM reflection_evictions').get()},{processed:1,unprocessed:1});
});
test('rotated synthesis evidence survives restart, is not resent, and is released on approval',async t=>{
  const f=fixture(t);await f.enable();await enableSynthesis(f);await setContext(f,true);
  answered(f,1,design,'采用约定配色。');
  f.answers=[{text:design,kind:'design',refs:[1]}];await f.handle('review');
  const [item]=(await f.handle('list')).items;
  fillPool(f,500);f.restart();
  const list=await f.handle('list');assert.equal(list.count,500);assert.equal(list.processed,0);
  assert.deepEqual(list.items,[item]);assert.equal(list.items[0].evidence[0].context,'采用约定配色。');
  f.answers=[];await f.handle('review');assert.ok(f.requests[1].rows.every(r=>!r.context && r.text!==design));
  assert.equal((await f.handle('accept',item)).status,'saved');
  for(const table of ['reflection_held','reflection_dependencies','reflection_reply'])assert.equal(f.db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n,0);
  assert.equal(f.db.prepare('SELECT result FROM reflection_outcome').get().result,'saved');
});
test('JEV evidence survives rotation but not no-store, and disabling collection purges outcomes',async t=>{
  const f=fixture(t);await f.enable();f.pair();await f.handle('review');
  const [item]=(await f.handle('list')).items;fillPool(f,499);
  assert.equal(f.db.prepare('SELECT count(*) n FROM reflection_held').get().n,1);
  assert.deepEqual((await f.handle('list')).items,[item]);
  f.feature.forget(f.b);assert.ok((await f.handle('accept',item)).error);
  assert.equal(f.db.prepare('SELECT result FROM reflection_outcome').get().result,'invalidated');
  await f.handle('configure',{enabled:false});
  for(const table of ['reflection_held','reflection_outcome','reflection_evictions'])assert.equal(f.db.prepare(`SELECT count(*) n FROM ${table}`).get().n,0);
});
test('evidence expiry uses original observation, not the time of rotation',async t=>{
  const f=fixture(t);await f.enable();await enableSynthesis(f);f.add(f.a,1,design);
  f.answers=[{text:design,kind:'design',refs:[1]}];await f.handle('review');
  f.time+=29*86400000;fillPool(f,500);assert.equal((await f.handle('list')).items.length,1);
  f.time+=86400000;assert.equal((await f.handle('list')).items.length,0);
  assert.equal(f.db.prepare('SELECT result FROM reflection_outcome').get().result,'expired');
});
test('incoming messages cannot displace a batch while its model request is in flight',async t=>{
  const f=fixture(t);await f.enable();await enableSynthesis(f);f.add(f.a,1,design);fillPool(f,499);
  f.answers=[{text:design,kind:'design',refs:[1]}];f.during=()=>f.add(f.a,2,'模型调用期间的新消息。');
  assert.equal((await f.handle('review')).added,1);
  const list=await f.handle('list');assert.equal(list.count,500);assert.equal(list.processed,24);
  assert.equal((await f.handle('reject',list.items[0])).status,'rejected');
  assert.equal(f.db.prepare('SELECT result FROM reflection_outcome').get().result,'rejected');
});
async function enableSynthesis(f){
  f.requests=[];
  f.services={agents:{get:()=>({model:{current:()=>({provider:'fixture',model:'batch'})}})},
    llm:{async *stream({messages,provider,model}){
      f.requests.push({provider,model,...JSON.parse(messages[0].content[0].text)});
      await f.during?.();
      yield {type:'text-delta',text:JSON.stringify(f.answers??[])};
      yield {type:'finish',reason:{kind:'stop'}};
    }}};
  const {route,synthesis}=await f.handle('list');
  assert.equal(synthesis,false);assert.equal(route,'fixture/batch');
  assert.ok((await f.handle('configure',{synthesis:true,route:'other/model'})).error);
  assert.deepEqual(await f.handle('configure',{synthesis:true,route}),{ok:true});
  f.revision=(await f.handle('list')).revision;
}

test('batch summary is a proposal, not a quote; confirmation uses only the bound text and evidence',async t=>{
  const f=fixture(t);await f.enable();f.pair();await enableSynthesis(f);
  f.add(f.context.session,1,'项目名称应该尽量短一些。');
  const text='项目标题应简洁明了。';
  f.answers=[{text,kind:'preference',refs:[1,2,3]}];
  assert.deepEqual(await f.handle('review'),{status:'reviewed',added:1});
  assert.deepEqual(f.calls,['reflection']);assert.equal(f.requests.length,1);
  assert.equal(snapshot(f.db).length,0);f.restart();
  const {items:[item],history:[h]}=await f.handle('list');
  assert.equal(h.synthesis,true);assert.equal(h.messages,3);assert.equal(h.added,1);
  assert.equal(item.synthesized,true);assert.equal(item.evidence.length,3);assert.equal(item.text,text);
  assert.equal((await f.handle('accept',{token:item.token,text:'伪造内容'})).status,'saved');
  assert.ok((await f.handle('accept',item)).error);
  const [saved]=snapshot(f.db);assert.equal(saved.text,text);assert.equal(saved.sources.length,3);
  assert.equal((await f.handle('review')).status,'empty');
  f.add(f.a,2,'项目标题不要太长。');f.answers=[{text,kind:'preference',refs:[2,4]}];
  assert.equal((await f.handle('review')).added,0);assert.deepEqual(f.requests[1].known,[text]);
  f.hidden=true;f.add(f.b,2,'标题最好较短。');f.answers=[];
  await f.handle('review');assert.deepEqual(f.requests[2].known,[]);
});

test('manual synthesis can revisit JEV pairs, and turning it off cannot silently switch automatic providers',async t=>{
  const f=fixture(t);await f.enable();f.pair();f.kind='none';
  await f.handle('review');assert.equal(f.sent.length,1);
  await enableSynthesis(f);await toggle(f);
  assert.equal((await auto(f)).status,'empty');
  f.answers=[{text:'项目标题应简洁明了。',kind:'preference',refs:[1,2]}];
  assert.equal((await f.handle('review')).added,1);
  assert.deepEqual(f.requests[0].fresh,[1,2]);
  assert.deepEqual(await f.handle('configure',{synthesis:false}),{ok:true});
  const list=await f.handle('list');assert.equal(list.automatic,false);assert.deepEqual(list.items,[]);
  assert.equal((await auto(f)).status,'disabled');assert.equal(f.sent.length,1);
});

test('one session can supply separate messages for a manual summary and confirmed sources',async t=>{
  const f=fixture(t);await f.enable();f.add(f.a);
  f.add(f.a,2,'新页面也要使用简短的项目标题。');
  assert.equal((await f.handle('review')).status,'empty'); // JEV still needs two sessions
  await enableSynthesis(f);
  f.answers=[{text:'项目标题应简洁明了。',kind:'preference',refs:[1,2]}];
  assert.deepEqual(await f.handle('review'),{status:'reviewed',added:1});
  const {items:[item],history:[entry]}=await f.handle('list');
  assert.equal(entry.sessions,1);assert.equal(entry.messages,2);
  assert.deepEqual(await f.handle('review'),{status:'empty',reason:'no-new-signals'});
  assert.equal(f.requests.length,1);assert.equal(snapshot(f.db).length,0);
  assert.equal((await f.handle('accept',item)).status,'saved');
  assert.deepEqual(snapshot(f.db)[0].sources.map(s=>s.seq),[1,2]);
});

test('single-session synthesis opens at 20 and respects cooldown',async t=>{
  const f=fixture(t);await f.enable();await enableSynthesis(f);await toggle(f);
  f.add(f.a);
  for(let i=2;i<=19;i++)f.add(f.a,i,'项目规范样例编号 '+i);
  assert.equal((await auto(f)).status,'empty');assert.deepEqual(f.calls,[]);
  f.add(f.a,20,'其他页面也应该用短标题。');
  assert.equal((await auto(f)).status,'reviewed');assert.equal(f.requests[0].rows.length,20);
  f.add(f.a,21,'以后不要使用过长的标题。');
  assert.equal((await auto(f)).status,'empty');assert.equal(f.requests.length,1);
});

const design='趋势图中健康为绿色，缺口为红色。';
function answered(f,seq,text,reply,extra={}){
  const send=(type,n,data)=>f.feature.observeTurn(f.a,{type,seq:n,surfaceOp:'append',data});
  send('user/message',seq,{source:{kind:'user'}});
  assert.equal(f.add(f.a,seq,text),true);
  send('assistant/message',seq+1,{message:{role:'assistant',source:{kind:'model'},content:[{type:'reasoning',text:'never sent'},{type:'text',text:reply}]},...extra});
  send('turn/end',seq+2,{reason:{kind:'completed'}});
}
async function setContext(f,context){
  assert.deepEqual(await f.handle('configure',{context}),{ok:true});
  const next=await f.handle('list');assert.equal(next.context,context);f.revision=next.revision;
}
test('a single decision needs confirmation and saves only verbatim user evidence',async t=>{
  const f=fixture(t);await f.enable();await enableSynthesis(f);
  answered(f,1,design,'默认不应发送助手回复。');
  f.answers=[{text:design,kind:'design',refs:[1]}];
  assert.equal((await f.handle('review')).added,1);
  assert.equal(f.requests[0].rows[0].context,undefined);assert.equal(snapshot(f.db).length,0);
  const [item]=(await f.handle('list')).items;
  assert.equal((await f.handle('accept',item)).status,'saved');
  const [note]=snapshot(f.db);assert.equal(note.text,design);assert.deepEqual(note.sources.map(s=>s.quote),[design]);
});
test('context opt-in persists, is prospective, and revocation invalidates pending summaries',async t=>{
  const f=fixture(t);await f.enable();await enableSynthesis(f);
  answered(f,1,'项目需要展示趋势图。','授权之前不可外发。');
  await setContext(f,true);f.restart();
  const reply='好的，按这个颜色规范展示。';
  answered(f,4,design,reply);
  answered(f,7,'不同页面的颜色保持一致。','字'.repeat(601));
  answered(f,10,'整体趋势需要显示缺口。','中断回复不可外发。',{interrupted:true});
  f.answers=[{text:design,kind:'design',refs:[2]}];
  assert.equal((await f.handle('review')).added,1);
  assert.deepEqual(f.requests[0].rows.map(r=>r.context),[undefined,reply,undefined,undefined]);
  const [item]=(await f.handle('list')).items;assert.equal(item.evidence[0].context,reply);
  await setContext(f,false);assert.deepEqual((await f.handle('list')).items,[]);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM reflection_reply').get().n,0);
  assert.ok((await f.handle('accept',item)).error);
});
test('revoking context cancels a live synthesis and leaves no proposal',async t=>{
  const f=fixture(t);await f.enable();await enableSynthesis(f);await setContext(f,true);
  answered(f,1,design,'将采用红绿配色。');f.during=()=>setContext(f,false);
  f.answers=[{text:design,kind:'design',refs:[1]}];
  assert.equal((await f.handle('review')).status,'cancelled');assert.deepEqual((await f.handle('list')).items,[]);
});

test('automatic synthesis uses only prospectively authorized rows, drains bounded batches and pins model',async t=>{
  const f=fixture(t);await f.enable();await toggle(f);f.pair();await enableSynthesis(f);
  f.services.agents.get=()=>undefined;
  for(let i=2;i<=31;i++)f.add(i%2?f.a:f.b,i,'新约定样例编号 '+i);
  assert.equal((await auto(f)).status,'reviewed');
  assert.equal(f.requests[0].rows.length,24);assert.equal(f.requests[0].model,'batch');
  assert.ok(f.requests[0].rows.every(r=>r.text.startsWith('新约定')));
  assert.equal((await auto(f)).status,'empty');f.time+=12*3600000;
  assert.equal((await auto(f)).status,'reviewed');assert.equal(f.requests[1].fresh.length,6);
  f.time+=12*3600000;assert.equal((await auto(f)).status,'empty');
});

test('batch cancellation and loss of any cited session invalidate summaries',async t=>{
  const f=fixture(t);await f.enable();await enableSynthesis(f);f.pair();
  f.answers=[{text:'项目标题应简洁明了。',kind:'preference',refs:[1,2]}];
  await f.handle('review');const [item]=(await f.handle('list')).items;
  f.feature.forget(f.a);assert.ok((await f.handle('accept',item)).error);
  f.add(f.a,2);f.during=()=>f.handle('configure',{synthesis:false});
  assert.equal((await f.handle('review')).status,'cancelled');
  assert.deepEqual((await f.handle('list')).items,[]);assert.equal(snapshot(f.db).length,0);
});
async function toggle(f,automatic=true){
  assert.deepEqual(await f.handle('configure',{automatic}),{ok:true});
  const list=await f.handle('list');
  assert.equal(list.automatic,automatic);f.revision=list.revision;
}

test('automatic review needs separate prospective consent and a persistent activity gate',async t=>{
  const f=fixture(t);await f.enable();f.pair();
  // An old database has no automatic authorization, even with collection enabled.
  f.db.exec('DROP TABLE reflection_auto; DROP TABLE reflection_support');f.restart();
  assert.equal((await auto(f)).status,'disabled');
  await toggle(f);
  f.add(f.a,2,'后续的项目标题采用短标题。');f.add(f.b,2,'优先选择较短的项目标题。');
  assert.equal((await auto(f)).status,'empty');assert.deepEqual(f.calls,[]);
  f.add(f.context.session,1,'本项目标题使用简短的措辞。');
  assert.equal((await auto(f)).status,'reviewed');
  assert.ok(!JSON.stringify(f.sent).includes('我偏好用简短的项目标题'));
  f.restart();f.add(f.a,3,'以后不要再使用冗长的标题。');
  assert.equal((await auto(f)).status,'empty');assert.equal(f.sent.length,1);
  f.time+=12*3600000;
  assert.equal((await auto(f)).status,'reviewed');assert.equal(f.sent.length,2);
  await toggle(f,false);f.time+=12*3600000;f.add(f.b,3,'标题改为短句。');
  assert.equal((await auto(f)).status,'disabled');
  assert.equal((await f.handle('review')).status,'reviewed');
});

test('20 new messages admit bounded batches; old evidence is not resubmitted as new',async t=>{
  const f=fixture(t);await f.enable();await toggle(f);f.kind='none';
  for(let i=1;i<=19;i++)f.add(i%2?f.a:f.b,i,'本项目使用短标题规则编号 '+i);
  assert.equal((await auto(f)).status,'empty');f.add(f.b,20,'本项目使用短标题规则编号 20');
  f.allow=false;assert.equal((await auto(f)).status,'limited');f.allow=true;
  for(let i=0;i<5;i++) {
    assert.equal((await auto(f)).status,'reviewed');f.time+=12*3600000;f.restart();
  }
  assert.equal((await auto(f)).status,'empty');
  const later=f.sent.flatMap(batch=>Object.values(batch).map(p=>p.later));
  assert.equal(later.length,19);assert.equal(new Set(later).size,19);
});

test('only distinct sessions strengthen one candidate; approval pins current evidence and excludes duplicate notes',async t=>{
  const f=fixture(t);await f.enable();f.pair();await f.handle('review');
  const [first]=(await f.handle('list')).items;
  f.add(f.a,2);assert.equal((await f.handle('review')).status,'empty');
  f.add(f.context.session);assert.deepEqual(await f.handle('review'),{status:'reviewed',added:0});
  const {items}=await f.handle('list');assert.equal(items.length,1);assert.equal(items[0].evidence.length,3);
  assert.ok((await f.handle('accept',first)).error);
  assert.equal((await f.handle('accept',items[0])).status,'saved');
  assert.equal(snapshot(f.db,{write:false})[0].sources.length,3);
  f.time+=15*86400000;f.add(f.a,3);f.add(f.b,2);
  assert.equal((await f.handle('review')).status,'empty');assert.equal(f.sent.length,2);
});

test('revoking automatic review during setup blocks egress; re-enable does not reuse old signals',async t=>{
  const f=fixture(t);await f.enable();await toggle(f);f.pair();f.add(f.context.session);
  f.beforeOptions=()=>toggle(f,false);await auto(f);
  assert.equal(f.sent.length,0);await toggle(f);assert.equal((await auto(f)).status,'empty');
  assert.equal(f.sent.length,0);
});

test('evidence loss invalidates an old receipt; paused mode never confirms a pending candidate',async t=>{
  const f=fixture(t);await f.enable();f.pair();
  const third={header:f.a.header,isOwnSeq:f.a.isOwnSeq,id:'three'};
  f.add(third);await f.handle('review');
  const [item]=(await f.handle('list')).items;assert.equal(item.evidence.length,3);
  f.registry.archivedSessionIds.push(third.id);
  assert.ok((await f.handle('accept',item)).error);
  const [current]=(await f.handle('list')).items;assert.equal(current.evidence.length,2);
  f.mode='paused';assert.ok((await f.handle('accept',current)).error);
  f.mode='standard';assert.equal((await f.handle('accept',current)).status,'saved');
  assert.equal(snapshot(f.db,{write:false})[0].sources.length,2);
});
