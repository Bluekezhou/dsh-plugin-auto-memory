import test from 'node:test';
import assert from 'node:assert/strict';
import {createNativeWorker,WORKER_TIMEOUT_MS} from './native-worker.js';

const row={id:'s3',kind:'user',text:'命名规则使用纯中文。',source:{seq:3}};
const save={action:'save',text:'命名规则使用纯中文。',tags:['命名'],sources:[{id:'s3',quote:'使用纯中文'}]};
const done=a=>({stopReason:'completed',structured:a});
const known={id:'m-1',version:2,text:'命名规则使用英文。',tags:['命名']};
function harness(handler,{selected=false,signal,dispose=async()=>{},current=()=>true,extra={}}={}){
  const parent={session:{id:'parent',header:{}}},caps=new Map(),events=[];
  const registry={bind(id,b){assert(!caps.has(id));caps.set(id,b);events.push('bind');return ()=>{caps.delete(id);events.push('unbind');};}};
  const subagents={async startActivation(req){events.push('start');assert.equal(req.provider,'spawn');assert.equal(req.agentPreset,'auto-memory-organizer');assert.equal(req.delivery,'caller');assert.equal(req.parent,parent);assert.deepEqual(req.agentOptions,{provider:'route',model:'model'});assert(req.outputSchema.type==='object');assert.equal(req.maxDepth,1);
    const b=caps.get(req.childId);assert(b);return {childId:req.childId,result:Promise.resolve().then(()=>handler(JSON.parse(req.prompt[0].text),b)),dispose:async()=>{events.push('dispose');await dispose();}};
  }};
  const evidence=selected?{list:async()=>[{id:'reply',kind:row.kind}],read:async()=>({...row,id:'reply'})}:{path:'/session/opaque.jsonl',around:()=>[row],search:()=>({hits:[{seq:3,kind:row.kind}],nextCursor:null})};
  return {caps,events,run:(args={})=>createNativeWorker({get:k=>k==='subagents'?subagents:null},registry)({text:'记住命名规则。',known:[known],evidence,options:{parent,signal,triggerSeq:5,isCurrent:current,provider:'route',model:'model',...extra},...args})};
}
const open=async b=>{for(const r of await b.evidence.around(3,1,0))b.opened.set(r.id,r);};
test('one native caller-delivered activation: model sees path and trigger, reads on demand, result verified and disposed',async()=>{
  const h=harness(async(task,b)=>{assert.equal(task.request,'记住命名规则。');assert.equal(task.sessionPath,'/session/opaque.jsonl');assert.equal(task.triggerSeq,5);assert.deepEqual(task.known,[known]);assert.equal(b.opened.size,0);await open(b);return done(save);});
  assert.deepEqual(await h.run(),{...save,sourceIds:['s3']});assert.deepEqual(h.events,['bind','start','unbind','dispose']);assert.equal(h.caps.size,0);
});
test('selected evidence is read through same activation and source id mapped back for sidecar',async()=>{
  const h=harness(async(task,b)=>{assert(!('sessionPath' in task));assert.equal(task.selectedSeq,3);assert.deepEqual(await b.evidence.search('anything'),{hits:[],nextCursor:null});await open(b);return done(save);},{selected:true});
  assert.deepEqual(await h.run(),{...save,sources:[{...save.sources[0],id:'reply'}],sourceIds:['reply']});
});
test('reject hints, other runs, mismatching quotes, fields, tags, version and unstructured text',async()=>{
  for(const [load,a] of [[false,save],[true,{...save,sources:[{id:'s9',quote:'使用纯中文'}]}],[true,{...save,sources:[{id:'s3',quote:'使用英文名称'}]}],[true,{...save,tags:[]}],[true,{...save,scope:'system'}],[true,{...save,extra:1}],[true,{...save,action:'update',id:'m-1',expectedVersion:1}],[true,{action:'skip',reason:'duplicate',id:'bad'}],[false,undefined]]){
    const h=harness(async(_,b)=>{await b.evidence.search('命名');if(load)await open(b);return {...done(a),output:[{type:'text',text:JSON.stringify(save)}]};});
    assert.deepEqual(await h.run(),{action:'skip',reason:'invalid'});assert.equal(h.caps.size,0);
  }
});
test('supports updates at current version, clarifications, duplicate and skip',async()=>{
  for(const a of [{...save,action:'update',id:known.id,expectedVersion:2},{action:'clarify',question:'请选择具体结论。'},{action:'skip',reason:'duplicate',id:known.id},{action:'skip',reason:'non-durable'}]){
    const h=harness(async(_,b)=>{await open(b);return done(a);});const r=await h.run();assert.equal(r.action,a.action);if(a.action==='update')assert.equal(r.expectedVersion,2);if(a.action==='skip')assert.equal(r.reason,a.reason);
  }
});
test('skip and clarify ignore echoed note fields but still require their decisive field',async()=>{
  const echo={text:'这是一次性的开发任务，不写入长期记忆。',tags:['notify'],sources:[{id:'s3',quote:'使用纯中文'}]};
  for(const [a,expected] of [
    [{action:'skip',reason:'non-durable',...echo},{action:'skip',reason:'non-durable'}],
    [{action:'skip',reason:'no-evidence',...echo},{action:'skip',reason:'no-evidence'}],
    [{action:'skip',reason:'duplicate',id:known.id,...echo},{action:'skip',reason:'duplicate'}],
    [{action:'clarify',question:'请选择具体结论。',...echo},{action:'clarify',question:'请选择具体结论。'}],
    [{action:'skip',...echo},{action:'skip',reason:'invalid'}],
    [{action:'skip',reason:'non-durable',scope:'system'},{action:'skip',reason:'invalid'}],
    [{action:'clarify',...echo},{action:'skip',reason:'invalid'}],
  ]){
    const h=harness(async(_,b)=>{await open(b);return done(a);});
    assert.deepEqual(await h.run(),expected,JSON.stringify(a));
  }
});
test('aborted published child is cancelled through dispose and never commits',async()=>{
  const ac=new AbortController();let finish,started;const start=new Promise(r=>{started=r;});
  const h=harness(()=>{started();return new Promise(r=>{finish=r;});},{signal:ac.signal,dispose:()=>finish(done(save))});
  const p=h.run();await start;ac.abort();assert.equal((await p).action,'skip');assert.equal(h.events.filter(e=>e==='dispose').length,1);assert.equal(h.caps.size,0);
});
test('unavailable service never falls back; stale completed child cannot save',async()=>{
  const missing=createNativeWorker({get:()=>null},{});const res=await missing({text:'请记住这个约定。',options:{parent:{},provider:'p',model:'m',triggerSeq:1}});assert.deepEqual(res,{action:'skip',reason:'unavailable'});
  let valid=true;const h=harness(async(_,b)=>{await open(b);valid=false;return done(save);},{current:()=>valid});assert.equal((await h.run()).action,'skip');assert.equal(h.caps.size,0);
});
test('worker allows 300s, passes deadline and stats to tools, and reports them on finish',async()=>{
  assert.equal(WORKER_TIMEOUT_MS,300000);
  const stats=[],before=Date.now();
  const h=harness(async(_,b)=>{assert.ok(b.deadline>=before+WORKER_TIMEOUT_MS&&b.deadline<=Date.now()+WORKER_TIMEOUT_MS);b.stats.steps=3;b.stats.calls=7;await open(b);return done(save);},{extra:{onStats:s=>stats.push(s)}});
  assert.equal((await h.run()).action,'save');
  assert.equal(stats.length,1);assert.equal(stats[0].steps,3);assert.equal(stats[0].calls,7);assert.ok(Number.isSafeInteger(stats[0].elapsedMs)&&stats[0].elapsedMs>=0);
});
test('caller cancellation is unavailable, not timeout; a throwing stats sink is ignored',async()=>{
  const ac=new AbortController();let started,finish;const start=new Promise(r=>{started=r;});
  const h=harness(()=>{started();return new Promise(r=>{finish=r;});},{signal:ac.signal,dispose:()=>finish({stopReason:'aborted'}),extra:{onStats:()=>{throw Error('sink');}}});
  const p=h.run();await start;ac.abort();assert.deepEqual(await p,{action:'skip',reason:'unavailable'});
});
const long={...save,text:'命名规则使用纯中文。'.repeat(60)};
test('the task states the gate\'s limits and a rejected note gets one correction round with the check fed back',async()=>{
  const prompts=[],invalid=[];let n=0;
  const h=harness(async(task,b)=>{prompts.push(task);await open(b);return done(n++?save:long);},{extra:{onInvalid:e=>invalid.push(e)}});
  const r=await h.run();
  assert.equal(r.action,'save','the shortened resubmission commits');
  assert.equal(n,2);assert.deepEqual(h.events,['bind','start','unbind','dispose','bind','start','unbind','dispose']);assert.equal(h.caps.size,0);
  assert.match(prompts[0].limits,/4-480 characters/u);assert.equal('rejected' in prompts[0],false);
  const {advice,...rejected}=prompts[1].rejected;
  assert.deepEqual(rejected,{check:'note-text',action:'save',text:long.text,tags:save.tags,sources:save.sources},'the rejected proposal travels back so only the format is fixed');
  assert.match(advice,/Re-open the cited rows with read_around/u);assert.match(advice,/without searching again/u);
  assert.deepEqual(invalid,[{round:0,action:'save',check:'note-text'}]);
  // Nothing unsafe or oversized is echoed into the next round's prompt.
  const huge={...save,text:'命名规则使用纯中文。'.repeat(400)};const seen=[];
  const h2=harness(async(task,b)=>{seen.push(task.rejected);await open(b);return done(seen.length>1?save:huge);});
  assert.equal((await h2.run()).action,'save');assert.equal('text' in seen[1],false);assert.deepEqual(seen[1].sources,save.sources);
});
test('a second rejection is final: reported as round 1, no third activation',async()=>{
  const invalid=[];let n=0;
  const h=harness(async(_,b)=>{n++;await open(b);return done(long);},{extra:{onInvalid:e=>invalid.push(e)}});
  assert.deepEqual(await h.run(),{action:'skip',reason:'invalid'});
  assert.equal(n,2);assert.deepEqual(invalid.map(e=>e.round),[0,1]);assert.equal(h.caps.size,0);
});
test('extra citations are trimmed to the first four and still face every check',async()=>{
  const five=[1,2,3,4,5].map(i=>({id:'s3'+i,quote:'引用来源'+i}));
  const openedRows=b=>{for(const i of [1,2,3,4,5])b.opened.set('s3'+i,{id:'s3'+i,kind:'user',text:'第'+i+'条：引用来源'+i,source:{seq:3}});};
  const trimmed=harness(async(_,b)=>{openedRows(b);return done({...save,sources:five});});
  const r=await trimmed.run();
  assert.deepEqual([r.action,r.sources.length,r.sourceIds],['save',4,['s31','s32','s33','s34']],'the fifth citation is dropped, the first four commit');
  const repeated=harness(async(_,b)=>{openedRows(b);return done({...save,sources:[five[0],five[0],five[2],five[3],five[4]]});});
  const r2=await repeated.run();
  assert.deepEqual([r2.action,r2.sourceIds],['save',['s31','s33','s34']],'a repeated row among the kept four is cited once, by its first quote');
  const unread=harness(async(_,b)=>{await open(b);return done({...save,sources:[save.sources[0],{id:'s9',quote:'从未打开的来源'}]});});
  assert.deepEqual(await unread.run(),{action:'skip',reason:'invalid'},'an unopened citation is still fatal');
});
test('no correction round when less than sixty seconds remain',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  let n=0;
  const h=harness(async(_,b)=>{n++;await open(b);if(n===1)t.mock.timers.tick(245000);return done(long);});
  assert.deepEqual(await h.run(),{action:'skip',reason:'invalid'});assert.equal(n,1);
});

test('null extras from the flat schema are ignored; a second quote from a cited row keeps only the first',async()=>{
  const padded={action:'save',reason:null,id:null,expectedVersion:null,question:null,text:save.text,tags:save.tags,sources:[save.sources[0],{id:'s3',quote:'命名规则使用纯中文'}]};
  const ok=harness(async(_,b)=>{await open(b);return done(padded);});
  assert.deepEqual(await ok.run(),{...save,sourceIds:['s3']});
  for(const a of [{...padded,reason:'no-evidence'},{...padded,action:'update',id:null,expectedVersion:null,text:save.text,tags:save.tags,sources:save.sources},{...padded,action:'update',id:known.id,expectedVersion:null,text:save.text,tags:save.tags,sources:save.sources}]){
    const h=harness(async(_,b)=>{await open(b);return done(a);});
    assert.deepEqual(await h.run(),{action:'skip',reason:'invalid'},JSON.stringify(a));
  }
});
