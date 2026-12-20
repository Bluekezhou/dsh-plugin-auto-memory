import test from 'node:test';
import assert from 'node:assert/strict';
import {createNativeWorker,createGate,installGate,gates,WORKER_TIMEOUT_MS} from './native-worker.js';
import {MAX_REJECTIONS} from './proposal.js';
import {FINALIZE_MS} from './memory-tools.js';
import { toolHost } from './fixtures/tool-host.js';
import {assertObjectJsonSchema} from '@deepseek-ai/dsh-tools';

const row={id:'s3',kind:'user',text:'命名规则使用纯中文。',source:{seq:3}};
const save={action:'save',text:'命名规则使用纯中文。',tags:['命名'],sources:[{id:'s3',quote:'使用纯中文'}]};
const done=a=>({stopReason:'completed',structured:a});
const known={id:'m-1',version:2,text:'命名规则使用英文。',tags:['命名']};
function harness(handler,{selected=false,signal,dispose=async()=>{},current=()=>true,extra={}}={}){
  const parent={session:{id:'parent',header:{}}},caps=new Map(),events=[],guards=[],childIds=[];let created;
  const tools={guard:g=>{guards.push(g);return ()=>{const i=guards.indexOf(g);if(i>=0)guards.splice(i,1);};}};
  const registry={bind(id,b){assert(!caps.has(id));caps.set(id,b);events.push('bind');return ()=>{caps.delete(id);events.push('unbind');};}};
  const subagents={async startActivation(req){events.push('start');childIds.push(req.childId);
    assertObjectJsonSchema(req.outputSchema);
    // The child is created inside startActivation; the host's agent/created attaches the staged gate to its tools.
    await created({agent:{session:{id:req.childId},ctx:{get:()=>tools}}});assert.equal(req.provider,'spawn');assert.equal(req.agentPreset,'auto-memory-organizer');assert.equal(req.delivery,'caller');assert.equal(req.parent,parent);assert.deepEqual(req.agentOptions,{provider:'route',model:'model'});assert(req.outputSchema.type==='object');assert.equal(req.maxDepth,1);
    const b=caps.get(req.childId);assert(b);return {childId:req.childId,result:Promise.resolve().then(()=>handler(JSON.parse(req.prompt[0].text),b)),dispose:async()=>{events.push('dispose');await dispose();}};
  }};
  const evidence=selected?{list:async()=>[{id:'reply',kind:row.kind}],read:async()=>({...row,id:'reply'})}:{path:'/session/opaque.jsonl',around:()=>[row],search:()=>({hits:[{seq:3,kind:row.kind}],nextCursor:null})};
  // What the child's structured_output call meets: every global guard, with this child's agent.
  const structured=(a,agent={session:{id:childIds.at(-1)}})=>guards.map(g=>g({agent,name:'structured_output',arguments:a})).find(r=>r!==undefined);
  const host={get:k=>k==='subagents'?subagents:null,on:(e,f)=>{assert.equal(e,'agent/created');created=f;}};installGate(host);
  return {caps,events,guards,childIds,structured,run:(args={})=>createNativeWorker(host,registry)({text:'记住命名规则。',known:[known],evidence,options:{parent,signal,triggerSeq:5,isCurrent:current,provider:'route',model:'model',...extra},...args})};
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
test('the task states the gate\'s limits; one activation, and the settled verdict reports the gate\'s last check with the attempt count',async()=>{
  const prompts=[],invalid=[],stats=[];let n=0;
  const h=harness(async(task,b)=>{prompts.push(task);await open(b);n++;if(n===1)b.stats.rejections=2;return done(save);},{extra:{onInvalid:e=>invalid.push(e),onStats:s=>stats.push(s)}});
  assert.deepEqual(await h.run(),{...save,sourceIds:['s3']});
  assert.equal(n,1);assert.equal('rejected' in prompts[0],false);assert.match(prompts[0].limits,/4-480 characters/u);
  assert.deepEqual(h.events,['bind','start','unbind','dispose']);assert.equal(stats[0].rejections,2);assert.deepEqual(invalid,[]);
  let m=0;const seen=[];
  const h2=harness(async(task,b)=>{await open(b);m++;b.stats.rejections=3;return done(long);},{extra:{onInvalid:e=>seen.push(e)}});
  assert.deepEqual(await h2.run(),{action:'skip',reason:'invalid'});assert.equal(m,1,'no second activation: corrections happen inside the child');
  assert.deepEqual(seen,[{round:3,action:'save',check:'note-text'}]);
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
test('null extras from the flat schema are ignored; a second quote from a cited row keeps only the first',async()=>{
  const padded={action:'save',reason:null,id:null,expectedVersion:null,question:null,text:save.text,tags:save.tags,sources:[save.sources[0],{id:'s3',quote:'命名规则使用纯中文'}]};
  const ok=harness(async(_,b)=>{await open(b);return done(padded);});
  assert.deepEqual(await ok.run(),{...save,sourceIds:['s3']});
  for(const a of [{...padded,reason:'no-evidence'},{...padded,action:'update',id:null,expectedVersion:null,text:save.text,tags:save.tags,sources:save.sources},{...padded,action:'update',id:known.id,expectedVersion:null,text:save.text,tags:save.tags,sources:save.sources}]){
    const h=harness(async(_,b)=>{await open(b);return done(a);});
    assert.deepEqual(await h.run(),{action:'skip',reason:'invalid'},JSON.stringify(a));
  }
});

test('a bad structured_output call is a tool error for the same child: the gate names the check, counts attempts and goes away with the worker',async()=>{
  const stats=[],invalid=[];const long={...save,text:'命名规则使用纯中文。'.repeat(60)};
  const h=harness(async(_,b)=>{await open(b);
    assert.match(h.structured(long),/^Rejected \(note-text\): text must be one concise note of 4-480 characters.*Call structured_output again/u);
    assert.match(h.structured({...save,sources:[{id:'s9',quote:'使用纯中文'}]}),/^Rejected \(source-not-read\): every source id must be a row returned by read_around.*open it with read_around first/u);
    assert.match(h.structured({...save,text:'命名规则改完后用 git commit 提交。'}),/^Rejected \(note-text\): text must not contain a runnable command.*describe the step in words/u,'a command is reported as a command, not as length');
    assert.equal(h.structured({action:'skip',reason:'no-evidence'}),undefined,'a skip is never held back');
    assert.equal(h.structured(long,{session:{id:'another-child'}}),undefined,'another agent is not gated');
    assert.equal(h.structured(save),undefined,'the corrected call passes');return done(save);},{extra:{onStats:s=>stats.push(s),onInvalid:e=>invalid.push(e)}});
  assert.deepEqual(await h.run(),{...save,sourceIds:['s3']});assert.equal(stats[0].rejections,3);assert.deepEqual(invalid,[]);
  assert.equal(h.guards.length,0,'the guard is unsubscribed when the worker settles');assert.deepEqual(h.events,['bind','start','unbind','dispose']);
});
test('the gate lets the call through after three corrections or within thirty seconds of the deadline, and the settled verdict reports it',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const long={...save,text:'命名规则使用纯中文。'.repeat(60)};const invalid=[],stats=[];let seen=0;
  const h=harness(async(_,b)=>{await open(b);for(let i=1;i<=MAX_REJECTIONS;i++)assert.match(h.structured(long),/^Rejected \(note-text\)/u);
    assert.equal(h.structured(long),undefined,`after ${MAX_REJECTIONS} corrections the next attempt stands`);return done(long);},{extra:{onInvalid:e=>invalid.push(e),onStats:s=>stats.push(s)}});
  assert.deepEqual(await h.run(),{action:'skip',reason:'invalid'});assert.deepEqual(invalid,[{round:MAX_REJECTIONS,action:'save',check:'note-text'}]);assert.equal(stats[0].rejections,MAX_REJECTIONS);
  const late=harness(async(_,b)=>{await open(b);t.mock.timers.tick(WORKER_TIMEOUT_MS-FINALIZE_MS-1000+1000);assert.equal(h.structured(long),undefined,'under thirty seconds left: no correction loop');seen++;return done(save);});
  assert.equal((await late.run()).action,'save');assert.equal(seen,1);
});
test('the gate reaches the child from its own scope through agent/created, not from the entry scope; removed with the worker',{skip:!process.env.DSH_INSTALL_DIR},async t=>{
  const {ctx,createScope,scopeTarget,bindScopeParent}=await toolHost(t);
  const entryKey={},entry=createScope(ctx,entryKey);installGate(entry.ctx);t.after(()=>entry.dispose());
  const opened=new Map([['s3',row]]),stats={rejections:0},long={...save,text:'命名规则使用纯中文。'.repeat(60)};
  const gate=createGate({childId:'child-a',opened,shown:[],alias:new Map(),stats,deadline:Date.now()+300000,isCurrent:()=>true});
  // A sibling scope (the entry's own tools) would never see the child: the staged gate is what agent/created attaches.
  const sibling={session:{id:'child-a'}};bindScopeParent(sibling,{});const sib=createScope(ctx,sibling);sib.ctx=sib.ctx;
  assert.equal(sib.ctx.get('tools').checkGuards({agent:sibling,name:'structured_output',arguments:long}),undefined);
  gates.set('child-a',gate);
  const agent={session:{id:'child-a'}};bindScopeParent(agent,{});const child=createScope(ctx,agent);agent.ctx=child.ctx;t.after(()=>child.dispose());
  await ctx.serial(scopeTarget({},agent),'agent/created',{agent});
  const so=(a,x=agent)=>child.ctx.get('tools').checkGuards({agent:x,name:'structured_output',arguments:a});
  assert.match(so(long).reason,/Rejected \(note-text\).*4-480/u);assert.equal(so(save),undefined);
  assert.equal(so(long,{session:{id:'child-b'}}),undefined,'another agent is not gated');
  assert.equal(child.ctx.get('tools').checkGuards({agent,name:'read_around',arguments:{}}),undefined,'only structured_output is gated');
  gate.detach();assert.equal(so(long),undefined,'detached with the worker');gates.delete('child-a');
});

test('native memo gate requires opened trigger, supports several changes and refuses invented owners',async()=>{
  const proposal={operations:[{action:'save',category:'约束',text:row.text,sources:save.sources},
    {action:'retire',id:known.id,expectedVersion:2,sources:save.sources}]};
  const h=harness(async(task,b)=>{
    assert.match(task.limits,/working agreements/);
    assert.match(h.structured(proposal),/Invalid memo batch/);
    await open(b);assert.equal(h.structured(proposal),undefined);
    assert.match(h.structured({operations:Array(6).fill(proposal.operations[0])}),/response-shape/);
    assert.match(h.structured({operations:[{...proposal.operations[1],id:'other'}]}),/update-target-mismatch/);
    return done(proposal);
  },{extra:{triggerSeq:3,autoMemo:true}});
  const r=await h.run();assert.equal(r.action,'memo');assert.deepEqual(r.operations.map(o=>o.action),['save','retire']);
  assert.deepEqual(r.operations[0].tags,['自动备忘','约束']);
});

test('activation rejection is distinct from an empty memo and does not leak host errors',async()=>{
  const ctx={get:()=>({startActivation:async()=>{throw Error('private host details');}})};
  const run=createNativeWorker(ctx,{bind:()=>()=>{}});
  const result=await run({text:row.text,evidence:{path:'/session/test'},options:{parent:{},triggerSeq:3,provider:'p',model:'m',autoMemo:true}});
  assert.deepEqual(result,{action:'skip',reason:'activation-error'});
});
