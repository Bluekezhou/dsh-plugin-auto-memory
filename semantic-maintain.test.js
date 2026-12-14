import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {runMemoryWorker as legacyWorker} from './fixtures/legacy-worker.js';
import {createSidecar} from './sidecar.js';
import {projectEvidence} from './dream-evidence.js';
import {commitMemos, knownMemos} from './session-memo.js';
import {installDreamTracking} from './dream-store.js';
import {scopeKeys} from './scopes.js';
import {StorageError} from './storage-health.js';
import {applyCurated,listCurated} from './curated-store.js';

const routed=(scope='project',scopeSource='default')=>({action:'maintain',classified:true,scope,scopeSource});
const before='项目验收代号是白桦。', after='项目验收代号是青杉。';
const change='以后验收代号不用白桦了，改成青杉';
const sha=s=>createHash('sha256').update(s).digest('hex');
function fixture(t,{sidecarOptions={},finalAction,evidenceText}={}){
  const session={id:'alice',isOwnSeq:()=>true,header:{cwd:process.cwd()}},keys=scopeKeys(session),db=new Map(),receipts=[],recipients=[],events=[],calls=[],stores=[],reads=[];
  t.after(()=>{for(const d of db.values())d.close()});
  const store=(key,write,fn)=>{stores.push(key);if(!db.has(key)&&write)db.set(key,new DatabaseSync(':memory:'));if(db.has(key))return fn(write?db.get(key):{prepare:sql=>{reads.push({key,sql});return db.get(key).prepare(sql)}});};
  const seed=(scope)=>store(keys[scope],true,d=>applyCurated(d,{action:'save',requestId:'seed',messageId:'u1',text:before,tags:['代号'],sources:[{kind:'user',sessionId:session.id,seq:1,sha256:sha(before),quote:before}]}));
  let mode='update',proposal=after,quote=change,beforeProposal;
  const llm={async *stream(r){const messages=r.messages,req=JSON.parse(messages[0].content[0].text);calls.push(req);
    if(messages.length===5)beforeProposal?.();
    const a=messages.length===1?{action:'list'}:messages.length===3?{action:'read',id:'e1'}:finalAction?finalAction(req):{action:mode,...(mode==='update' && {id:req.known[0].id,expectedVersion:req.known[0].version}),text:proposal,tags:['验收代号'],sources:[{id:'e1',quote}]};
    yield {type:'text-delta',text:JSON.stringify(a)};yield {type:'finish',reason:{kind:'stop'}};}};
  const services={agents:new Map([[session.id,{session,model:{current:()=>({model:'active',provider:'p'})}}]]),llm};
  const run=createSidecar({worker:legacyWorker,ctx:{get:k=>services[k]},signal:new AbortController().signal,store,deliver:async(s,id,msg)=>{recipients.push(id);receipts.push(msg)},onAnalysis:e=>events.push(e),
    evidenceFor:({trigger:e})=>{const text=evidenceText??e.data.text,row={id:'e1',kind:'user',text,source:{kind:'user',sessionId:session.id,seq:e.seq,sha256:sha(text)}};return {list:()=>[row],read:()=>row}},...sidecarOptions});
  return {seed,events,calls,stores,reads,receipts,recipients,keys,duringWorker:f=>beforeProposal=f,dbFor:scope=>db.get(keys[scope]),mode:m=>mode=m,save:(text,excerpt)=>{mode='save';proposal=text;quote=excerpt;},rows:scope=>store(keys[scope],false,listCurated)??[],run:(text,hint=routed(),seq=2,overrides={})=>run(session,{type:'user/message',surfaceOp:'append',data:{id:'u'+seq,text,role:'user',source:{kind:'user'},content:[{type:'text',text}]},seq,...overrides},text,keys.project,hint)};
}

test('legacy candidate, Dream and version tables migrate in place without granting old quotes global scope',async t=>{
  const h=fixture(t),old=h.seed('project'),db=h.dbFor('project');
  installDreamTracking(db);
  db.exec(`ALTER TABLE curated_versions DROP COLUMN created_at;
    ALTER TABLE dream_state DROP COLUMN more_pending;
    ALTER TABLE dream_runs DROP COLUMN acknowledged;
    INSERT INTO dream_runs(id,scope,session_id,trigger,started_at,status,operations) VALUES('run','project','alice','manual',1,'pending','[{"state":"pending"}]');
    CREATE TABLE system_candidates(id TEXT,version INTEGER,explicit_global INTEGER,PRIMARY KEY(id,version));`);
  db.prepare('INSERT INTO system_candidates VALUES(?,1,1)').run(old.id);
  const snapshot=()=>projectEvidence((key,write,fn)=>{assert.equal(write,false);assert.equal(key,h.keys.project);return fn(db);},()=>[h.keys.project],Date.now());
  assert.equal(snapshot().eligible,false);
  const oldVersion=()=>db.prepare('SELECT text,tags,sources,request_id FROM curated_versions WHERE id=?').get(old.id);
  const prior=oldVersion();
  installDreamTracking(db);installDreamTracking(db);
  const text='所有项目都先给出结论。';h.save(text,text);
  await h.run(text,{...routed('system','explicit'),autoProject:true});
  assert.equal(h.dbFor('system'),undefined);assert.deepEqual(h.receipts,[]);
  assert.deepEqual(snapshot().refs.map(r=>[r.text,r.explicit]),[[text,0],[before,-1]]);
  assert.deepEqual(db.prepare('SELECT source_seq FROM system_candidates ORDER BY rowid').all().map(r=>r.source_seq),[null,2]);
  assert.equal(db.prepare('SELECT count(*) n FROM auto_project_versions').get().n,1);
  assert.deepEqual(oldVersion(),prior);
  assert.equal(db.prepare('SELECT created_at FROM curated_versions WHERE id=?').get(old.id).created_at,null);
  assert.equal(db.prepare('SELECT more_pending FROM dream_state').get().more_pending,0);
  assert.equal(db.prepare('SELECT operations FROM dream_runs WHERE acknowledged IS NULL').get().operations,'[{"state":"pending"}]');
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
});

test('memo batches preserve explicit pins and prevent a replay from writing another partition',async t=>{
  const h=fixture(t),pin=h.seed('session'),db=h.dbFor('session');
  assert.deepEqual(knownMemos(db),[]);
  const text='本轮仅审核设计文档。',trigger={seq:2,sha256:sha(text),kind:'user',sessionId:'alice'};
  const batch={requestId:sha(JSON.stringify(['alice','u2'])),messageId:'u2',trigger,
    operations:[{action:'save',text,tags:['自动备忘','约束'],sources:[{...trigger,quote:text}]}]};
  assert.equal(commitMemos(db,batch),true);assert.equal(commitMemos(db,batch),false);
  assert.deepEqual(knownMemos(db).map(r=>r.text),[text]);
  assert.ok(listCurated(db).some(r=>r.id===pin.id && r.text===before));
  h.save(text,text);await h.run(text,routed(),2);
  assert.deepEqual(h.calls,[]);assert.equal(h.dbFor('project'),undefined);
});

test('out-of-band classification must correspond to the same direct user append',async t=>{
  const h=fixture(t);h.seed('project');for(const overrides of [{sourceEventSeqs:[1]},{type:'assistant/message'},{surfaceOp:'update'},{data:{id:'u2',role:'user',source:{kind:'user',principal:'tool'},content:[{type:'text',text:change}]}},{data:{id:'u2',role:'user',source:{kind:'user'},content:[{type:'text',text:'not the classified input'}]}}])assert.equal(await h.run(change,routed(),2,overrides),false);
  assert.deepEqual(h.calls,[]);assert.deepEqual(h.events,[]);
});
test('only the exact native current turn may reach semantic extraction',async t=>{
  const text='交付物一律附带兼容性矩阵。',h=fixture(t,{evidenceText:'另一轮的陈述与文件内容。'});
  await h.run(text);assert.equal(h.calls.length,0);assert.equal(h.events.at(-1).reason,'no-evidence');
  assert.equal(await h.run(text,routed(),3,{data:{id:'mixed',role:'user',source:{kind:'user'},content:[{type:'text',text},{type:'image'}]}}),false);
});
test('corrections cannot borrow a foreign or stale id/version',async t=>{
  const text='请把验收代号改叫青杉。';
  for(const mode of ['foreign','stale','valid']){
    let id;
    const h=fixture(t,{finalAction:req=>({action:mode==='save'?'save':'update',...(mode!=='save' && {id:mode==='foreign'?id:req.known[0].id,expectedVersion:mode==='stale'?2:1}),text:after,tags:['代号'],sources:[{id:'e1',quote:text}]})});
    id=h.seed('session').id;const seed=h.seed('project');await h.run(text);
    assert.deepEqual(h.rows('project').map(r=>[r.id,r.version]),[[seed.id,mode==='valid'?2:1]]);
    assert.equal(h.events.at(-1).reason,mode==='valid'?'committed':'model-invalid');
  }
});
test('separate non-durable, missing evidence, invalid model responses and unavailable storage',async t=>{
  const text='所有交付物附带兼容性矩阵。';
  for(const [action,outcome,reason] of [[{action:'skip',reason:'non-durable'},'skipped','non-durable'],[{action:'skip',reason:'no-evidence'},'skipped','no-evidence'],[{action:'bogus'},'failed','model-invalid']]){
    const h=fixture(t,{finalAction:()=>action});await h.run(text);assert.equal(h.events.at(-1).outcome,outcome);assert.equal(h.events.at(-1).reason,reason);assert.deepEqual(h.rows('project'),[]);
  }
  const h=fixture(t,{sidecarOptions:{ensureReady:()=>{throw new StorageError('storage_permission')}}});await h.run(text);
  assert.equal(h.events.at(-1).reason,'storage-failed');assert.match(h.receipts[0],/storage_permission/);assert.equal(h.calls.length,0);
});

test('all writes including local-rule phrases require a complete out-of-band grant; default is project only',async t=>{
  const h=fixture(t),text='以后遇到启动检查就回答准备就绪';
  for(const hint of [null,{}, {action:'maintain',scope:'system'}, {...routed('system','explicit'),classified:false},routed('system'),routed('session'),routed('all','explicit'),routed('project','model')]){
    assert.equal(await h.run(text,hint),false);
  }
  assert.deepEqual(h.calls,[]);assert.deepEqual(h.stores,[]);
});
test('global proposals stay project-bound; never read foreign notes, evidence, or receipt content',async t=>{
  for(const [scope,scopeSource] of [['session','explicit'],['system','confirmed'],['project','default']]){
    const h=fixture(t);for(const domain of ['session','project','system'])h.seed(domain);h.stores.length=0;
    const dest=scope==='system'?'project':scope;
    const hint={...routed(scope,scopeSource),replyId:'confirmed-message'};
    const text='这个名字以后用青杉，可以吗？';h.save(after,text);await h.run(text,hint);
    assert.equal(h.calls[0].request,text);assert.equal(h.calls[0].known.length,1);assert.equal(h.events.at(-1).reason,'committed');
    assert.deepEqual(h.recipients,['confirmed-message']);await h.run(text,hint);assert.equal(h.calls.length,3);assert.ok(h.reads.filter(r=>r.key!==h.keys[dest]).every(r=>["SELECT 1 FROM sqlite_master WHERE type='table' AND name='curated_requests'",'SELECT 1 FROM curated_requests WHERE request_id=?'].includes(r.sql) || (r.key===h.keys.session && r.sql==="SELECT 1 FROM sqlite_master WHERE type='table' AND name='memo_batches'")));
    assert.equal(h.dbFor(dest).prepare('select message_id from curated_versions where text=?').get(after).message_id,'u2');
  }
});
test('revoked grant while extracting cannot write or reply to the superseded turn',async t=>{
  const h=fixture(t);h.seed('project');let current=true;h.duringWorker(()=>{current=false});await h.run(change,{...routed(),isCurrent:()=>current});
  assert.equal(h.rows('project')[0].version,1);assert.deepEqual(h.receipts,[]);
});
test('in-domain concurrent version change fails closed inside the transaction',async t=>{
  const h=fixture(t),note=h.seed('project');h.duringWorker(()=>applyCurated(h.dbFor('project'),{action:'update',id:note.id,expectedVersion:1,requestId:'competing',messageId:'other',text:'项目验收代号是松柏。',tags:['代号'],sources:[{kind:'user',sessionId:'alice',seq:1,sha256:sha(before),quote:before}]}));
  await h.run(change);assert.equal(h.events.at(-1).reason,'version-conflict');assert.equal(h.rows('project')[0].text,'项目验收代号是松柏。');
});

test('replaying a historical classified event under a wider scope cannot duplicate the original note',async t=>{
  const h=fixture(t),text='有关联的交付物一律附上尺寸表。';h.save(text,text);await h.run(text,routed('session','explicit'));
  const n=h.calls.length;await h.run(text,{...routed('system','confirmed'),replyId:'another-confirmation'});
  assert.equal(h.calls.length,n);assert.equal(h.events.at(-1).reason,'duplicate');assert.deepEqual(h.rows('system'),[]);
  assert.deepEqual(h.rows('session').map(r=>r.text),[text]);
});

test('a timed-out extraction is reported with code, elapsed time, steps and calls',async t=>{
  const worker=async({options})=>{options.onStats({elapsedMs:300004,steps:9,calls:16});return {action:'skip',reason:'timeout'};};
  const h=fixture(t,{sidecarOptions:{worker}});await h.run('请记住验收代号是青杉。');
  const fail=h.events.find(e=>e.outcome==='failed');
  assert.equal(fail.reason,'model-unavailable');assert.equal(fail.code,'timeout');
  assert.deepEqual([fail.elapsedMs,fail.steps,fail.calls],[300004,9,16]);
  assert.equal(h.events.find(e=>e.outcome==='inspecting').code,undefined);
  assert.match(h.receipts.at(-1),/超时（timeout）/);
});
