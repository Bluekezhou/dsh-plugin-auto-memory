import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {Readable} from 'node:stream';
import {randomUUID,createHash} from 'node:crypto';
import {createCenter,installCenter} from './center.js';
import {createStorage} from './storage-health.js';
import {scopeKeys} from './scopes.js';
import {registerMemory} from './index.js';
import {applyCurated} from './curated-store.js';
import {createForgetStore} from './forget-store.js';
import {dreamSnapshot,saveRun,readState} from './dream-store.js';

function setup(t,services={}){
  const root=mkdtempSync(join(tmpdir(),'am-center-'));
  t.after(()=>{assert.equal(dirname(root),tmpdir());rmSync(root,{recursive:true,force:true});});
  const sessions=new Map(), events=new Map(),registry={archivedSessionIds:[]};
  for(const id of ['one','two','outside']){
    const cwd=join(root,id);mkdirSync(cwd);sessions.set(id,{id,header:{cwd},isOwnSeq:()=>true});
  }
  const session=sessions.get('one'),keys=scopeKeys(session);
  let handler, owner=true,recalls=0,intents=0;
  const ctx={get:k=>({ ...services,profileContext:{dir:root},workspaceRegistry:registry,agents:{get:id=>({session:sessions.get(id)})}}[k]),
    on:(k,f)=>events.set(k,f),effect:f=>f(),inject:(_,f)=>f(ctx),
    webServer:{register:o=>{handler=o.handler;}}};
  const storage=createStorage(ctx),features=createCenter(ctx,storage,()=>({}));
  installCenter(ctx,features);
  const api=async (feature,action,input={},scope='project',sessionId='one',headers={},extra={})=>{
    const req=Readable.from([Buffer.from(JSON.stringify({sessionId,feature,action,input,scope,...extra}))]);
    req.method='POST';req.headers={host:'localhost',origin:'http://localhost','content-type':'application/json','x-auto-memory-center':'1',...headers};
    const res={writeHead(status){this.status=status;},end(body){this.body=body&&JSON.parse(body);}};
    await handler(req,res,{principal:{kind:owner?'owner':'guest'}});return res;
  };
  const call=async (...args)=>{const res=await api(...args);assert.equal(res.status,200);return res.body;};
  const save=(key,text='项目默认使用青杉验收代号。')=>storage.store(key,true,db=>applyCurated(db,{action:'save',requestId:randomUUID(),messageId:randomUUID(),text,tags:['约定'],sources:[{kind:'user',sessionId:'one',seq:1,sha256:'f'.repeat(64),quote:text}]}));
  const reader=registerMemory(ctx,null,async(rows,q,opts)=>{recalls++;opts.onScores?.(rows.map(row=>({row,p:.95})));return rows;},()=>({}),{
    features,classifyIntent:async()=>{intents++;return {action:'none'};},deliver:async()=>{}},storage);
  async function turn(seq,text){
    const data={id:'u'+seq,role:'user',source:{kind:'user'},content:[{type:'text',text}]};
    await events.get('session/event')(session,{type:'user/message',surfaceOp:'append',seq,data});
    return (await events.get('agent/pre-step')({agent:{session},step:1,messages:[data]},async()=>({kind:'enter',messages:[data]}))).messages;
  }
  return {call,api,session,keys,features,sessions,registry,save,storage,reader,turn,guest:()=>{owner=false;},usage:()=>[intents,recalls]};
}

test('project diagnostics isolate anonymous counters and omit evidence, ids and previous text',async t=>{
  const {call,api,storage,features,keys,turn,save}=setup(t);
  assert.deepEqual((await call('diagnostics','get')).runs,[]);
  assert.equal((await api('diagnostics','get',{},'system')).status,400);
  assert.equal((await api('diagnostics','get',{project:keys.project})).status,400);
  save(keys.project);
  await turn(1,'这个项目昨天发布时使用了哪个验收代号？');
  features.diagnostics.record(keys.project,['updated','do-not-disclose']);
  assert.equal(features.diagnostics.activity(keys.project)('one'),true);
  const before=storage.store(keys.project,false,db=>readState(db));
  storage.store(keys.project,true,db=>saveRun(db,{id:'r',scope:'project',sessionId:'do-not-disclose',status:'suppressed',trigger:'schedule',
    startedAt:10,finishedAt:20,summary:'do-not-disclose',operations:[{op:'rewrite',state:'dropped',reason:'sensitive',text:'do-not-disclose',targets:[{id:'x',version:1}]}]}));
  const report=await call('diagnostics','get');
  assert.equal(report.changes,before.changesSince);
  assert.equal(report.counts.classified,1);assert.equal(report.counts.updated,1);
  assert.equal(report.runs[0].unresolved,1);assert.equal(report.runs[0].applied,0);
  assert.equal(report.lastAttempt,10);assert.deepEqual(report.runs[0].guards,{unknown:1});
  assert.doesNotMatch(JSON.stringify(report),/do-not-disclose|验收代号|sessionId|leaseOwner/);
  assert.deepEqual((await call('diagnostics','get',{},'project','two')).counts,{});
});

test('owner admission, CSRF, archive and strict session partition checks precede dispatch',async t=>{
  const {call,api,registry,guest}=setup(t);
  assert.deepEqual((await call('center','open')).scopes,['session','project','system']);
  assert.equal((await api('library','list',{},'workspace')).status,409);
  assert.equal((await api('library','list',{},'project','one',{origin:'https://other'})).status,403);
  assert.equal((await api('library','list',{},'project','one',{},{key:'system'})).status,400);
  assert.equal((await api('__proto__','list')).status,400);
  assert.equal((await api('library','list',{},'project','ghost')).status,404);
  registry.archivedSessionIds.push('one');assert.equal((await api('library','list')).status,404);
  guest();assert.equal((await api('library','list')).status,403);
});

test('locking invalidates stale withdrawal and Dream targets; archive hides recall and feedback',async t=>{
  const {call,session,keys,save,storage,reader,turn}=setup(t);
  save(keys.project);
  const forget=createForgetStore(storage.store), [target]=forget.search(session,{scope:'project',topic:'验收代号'});
  assert.ok(target);
  const note=async()=>(await call('library','list')).rows[0];
  await call('library','lock',{...await note(),locked:true});
  assert.equal(forget.retire(session,target,'u1').status,'stale');
  assert.deepEqual(storage.store(keys.project,false,db=>dreamSnapshot(db,{write:false})),[]);
  const result=await turn(2,'这个项目的验收代号是什么？');
  assert.equal(result[0].source.form,'recall');
  assert.equal((await call('feedback','list')).rows[0].p,.95);
  await call('library','lock',{...await note(),locked:false});
  await call('library','archive',await note());
  assert.deepEqual(await reader.recall(session,'青杉'),[]);
  assert.deepEqual((await call('feedback','list')).rows,[]);
});

test('explicit, local and paused modes govern actual routing and tools',async t=>{
  const {call,turn,keys,save,usage,reader,session}=setup(t);save(keys.project);
  const configure=async override=>{const {revision,settings}=await call('policy','get');assert.equal((await call('policy','save',{revision,settings,override})).override,override);};
  await configure('explicit');await turn(1,'查询验收代号');assert.deepEqual(usage(),[0,1]);
  await turn(2,'@memory 记住项目验收规则');assert.deepEqual(usage(),[1,1]);
  await configure('local');await turn(3,'查询验收代号');assert.equal((await reader.lookup(session,'青杉')).length,1);
  assert.deepEqual(await reader.lookup(session,'unrelated'),[]);
  await configure('paused');await turn(4,'@memory 记住项目验收规则');assert.deepEqual(await reader.lookup(session,'青杉'),[]);
  assert.deepEqual(usage(),[1,1]);
});

test('workspace reads require current explicit membership; storage never lists workspaces as projects',async t=>{
  const {call,keys,reader,storage,sessions,features,save}=setup(t);
  const {id}=await call('workspaces','create',{name:'开发组'});
  for(const sid of ['one','two'])assert.ok((await call('workspaces','link',{id},'project',sid)).ok);
  const key=features.workspaces.keyFor(keys.project);save(key);
  assert.ok(!storage.listKeys().includes(key));
  assert.equal((await reader.recall(sessions.get('two'),'青杉'))[0].scope,'workspace');
  assert.deepEqual(await reader.recall(sessions.get('outside'),'青杉'),[]);
  const {link}=await call('workspaces','overview');await call('workspaces','unlink',{revision:link.revision});
  assert.deepEqual(await reader.recall(sessions.get('one'),'青杉'),[]);
});

test('session imports cannot bypass pinned capacity',async t=>{
  const {call}=setup(t);
  const payload={format:'auto-memory/1',scope:'session',notes:Array.from({length:25},(_,i)=>({text:`Example memory ${i}`,tags:['example']}))};
  const file=JSON.stringify({...payload,sha256:createHash('sha256').update(JSON.stringify(payload)).digest('hex')});
  const {token}=await call('transfer','previewImport',{file},'session');assert.ok(token);
  const result=await call('transfer','import',{token,file,confirm:true,selected:payload.notes.map((_,i)=>i)},'session');
  assert.match(result.error,/24/);assert.equal((await call('library','list',{},'session')).total,0);
});

test('cold sessions use verified projections, release observations and never start agents',async t=>{
  let disposed=0,reads=0;
  const {api,session,registry,guest}=setup(t,{sessionQuery:{observeSession:async id=>{
    reads++;
    if(id==='missing')throw Object.assign(Error(),{code:'SESSION_QUERY_SESSION_NOT_FOUND'});
    return {header:{id:id==='wrong'?'other':id,cwd:session.header.cwd,delegationDepth:id==='child'?1:0},
      projections:{values:{agentPreset:id==='dream'?'auto-memory-dreamer':'standard'}},[Symbol.dispose](){disposed++;}};
  }}});
  const open=id=>api('center','open',{},'project',id);
  assert.equal((await open('cold')).status,200);
  assert.equal((await open('wrong')).status,404);
  assert.equal((await open('child')).status,404);
  assert.equal((await open('dream')).status,404);
  registry.archivedSessionIds.push('cold');assert.equal((await open('cold')).status,404);
  assert.equal((await open('missing')).status,404);
  guest();assert.equal((await open('cold')).status,403);
  assert.equal(disposed,5);assert.equal(reads,6);
});

test('removed handoff actions cannot access old data or inject it into chat',async t=>{
  const {call,keys,storage,turn}=setup(t);
  storage.store(keys.project,true,db=>{
    db.exec('CREATE TABLE transfer_handoffs (recipient TEXT, draft TEXT, expires INTEGER)');
    db.prepare('INSERT INTO transfer_handoffs VALUES(?,?,?)').run(keys.session,'legacy draft',Date.now()+60000);
  });
  for(const action of ['handoffs','draft','accept','cancel'])assert.ok((await call('transfer',action)).error);
  assert.deepEqual((await turn(1,'继续任务')).map(m=>m.source.kind),['user']);
  assert.equal(storage.store(keys.project,false,db=>db.prepare('SELECT draft FROM transfer_handoffs').get().draft),'legacy draft');
});
