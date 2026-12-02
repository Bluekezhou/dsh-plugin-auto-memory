import test from 'node:test';
import assert from 'node:assert/strict';
import {createNativeWorker} from './native-worker.js';

const row={id:'s3',kind:'user',text:'命名规则使用纯中文。',source:{seq:3}};
const save={action:'save',text:'命名规则使用纯中文。',tags:['命名'],sources:[{id:'s3',quote:'使用纯中文'}]};
const done=a=>({stopReason:'completed',structured:a});
const known={id:'m-1',version:2,text:'命名规则使用英文。',tags:['命名']};
function harness(handler,{selected=false,signal,dispose=async()=>{},current=()=>true}={}){
  const parent={session:{id:'parent',header:{}}},caps=new Map(),events=[];
  const registry={bind(id,b){assert(!caps.has(id));caps.set(id,b);events.push('bind');return ()=>{caps.delete(id);events.push('unbind');};}};
  const subagents={async startActivation(req){events.push('start');assert.equal(req.provider,'spawn');assert.equal(req.agentPreset,'auto-memory-organizer');assert.equal(req.delivery,'caller');assert.equal(req.parent,parent);assert.deepEqual(req.agentOptions,{provider:'route',model:'model'});assert(req.outputSchema.type==='object');assert.equal(req.maxDepth,1);
    const b=caps.get(req.childId);assert(b);return {childId:req.childId,result:Promise.resolve().then(()=>handler(JSON.parse(req.prompt[0].text),b)),dispose:async()=>{events.push('dispose');await dispose();}};
  }};
  const evidence=selected?{list:async()=>[{id:'reply',kind:row.kind}],read:async()=>({...row,id:'reply'})}:{path:'/session/opaque.jsonl',around:()=>[row],search:()=>({hits:[{seq:3,kind:row.kind}],nextCursor:null})};
  return {caps,events,run:(args={})=>createNativeWorker({get:k=>k==='subagents'?subagents:null},registry)({text:'记住命名规则。',known:[known],evidence,options:{parent,signal,triggerSeq:5,isCurrent:current,provider:'route',model:'model'},...args})};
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
test('reject hints, other runs, mismatching quotes, repeats, fields, tags, version and unstructured text',async()=>{
  for(const [load,a] of [[false,save],[true,{...save,sources:[{id:'s9',quote:'使用纯中文'}]}],[true,{...save,sources:[{id:'s3',quote:'使用英文名称'}]}],[true,{...save,sources:[save.sources[0],save.sources[0]]}],[true,{...save,tags:[]}],[true,{...save,scope:'system'}],[true,{...save,extra:1}],[true,{...save,action:'update',id:'m-1',expectedVersion:1}],[true,{action:'skip',reason:'duplicate',id:'bad'}],[false,undefined]]){
    const h=harness(async(_,b)=>{await b.evidence.search('命名');if(load)await open(b);return {...done(a),output:[{type:'text',text:JSON.stringify(save)}]};});
    assert.deepEqual(await h.run(),{action:'skip',reason:'invalid'});assert.equal(h.caps.size,0);
  }
});
test('supports updates at current version, clarifications, duplicate and skip',async()=>{
  for(const a of [{...save,action:'update',id:known.id,expectedVersion:2},{action:'clarify',question:'请选择具体结论。'},{action:'skip',reason:'duplicate',id:known.id},{action:'skip',reason:'non-durable'}]){
    const h=harness(async(_,b)=>{await open(b);return done(a);});const r=await h.run();assert.equal(r.action,a.action);if(a.action==='update')assert.equal(r.expectedVersion,2);if(a.action==='skip')assert.equal(r.reason,a.reason);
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
