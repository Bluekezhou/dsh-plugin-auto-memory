import test from 'node:test';
import * as nativeRoot from '@deepseek-ai/dsh-tool-registry-native';
import assert from 'node:assert/strict';
import { toolHost } from './fixtures/tool-host.js';
import { apply, registry, MEMORY_PRESET_ID, RETRIEVAL_BUDGET, FINALIZE_MS } from './memory-tools.js';

// Exercise the real Cordis scope and ToolsService, not a locally emulated allowlist.
test('scoped organizer masks global and ancestor tools, keeps only owned tools including single-use submission', {skip:!process.env.DSH_INSTALL_DIR}, async t=>{
  const {ctx,createScope,scopeTarget,bindScopeParent}=await toolHost(t);
  const fake=n=>({name:n,description:n,parameters:{type:'object'},output:{schema:{type:'string'},render:()=>[]},execute:()=>n});
  await ctx.plugin(nativeRoot);
  ctx.get('tools').register(fake('bash'));const key={}, pre=createScope(ctx,key);pre.ctx.get('tools').register(fake('read'));await pre.ctx.plugin(nativeRoot);apply(pre.ctx);
  const agent={session:{id:'child-a',header:{origin:'subagent',parentSession:'parent',agentPreset:MEMORY_PRESET_ID}}};
  bindScopeParent(agent,key);const child=createScope(ctx,agent);agent.ctx=child.ctx;
  t.after(async()=>{await child.dispose();await pre.dispose();});
  const parent={session:{id:'parent'}}, row={id:'s8',kind:'user',text:'存储格式改用纯中文名称。',source:{sessionId:'parent',seq:8,kind:'user'}},opened=new Map();
  const unbind=registry.bind(agent.session.id,{parent,opened,triggerSeq:11,parameters:{type:'object'},submit:a=>{if(!a.ok)throw Error('invalid');return {final:true};},evidence:{around:()=>[row,{...row,id:'s7',source:{...row.source,seq:7,sessionId:'other'}}],search:()=>({hits:[{seq:8,kind:'user',hint:'纯中文名称。'}],nextCursor:null})}});t.after(unbind);
  await ctx.serial(scopeTarget({},agent),'agent/created',{agent});
  ctx.get('tools').register(fake('future-global'));
  const tools=ctx.get('tools');
  const names=scope=>tools.getAll(scope).map(x=>x.name).sort();
  const get=name=>tools.get(name,agent);
  assert.deepEqual(names(agent),['read_around','search_session','submit_memory_proposal']);
  assert.deepEqual(names(),['bash','future-global']);assert.equal(get('bash'),undefined);
  const exec={agent,signal:new AbortController().signal};const search=get('search_session'),read=get('read_around');
  assert.equal((await search.execute({query:'名称'},exec)).hits.length,1);assert.equal(opened.size,0);
  assert.deepEqual((await read.execute({seq:8},exec)).map(r=>r.id),['s8']);assert.equal(opened.get('s8'),row);
  await assert.rejects(()=>read.execute({seq:8},{...exec,agent:{...agent}}));await assert.rejects(()=>read.execute({seq:12},exec));
  const submit=get('submit_memory_proposal');
  await assert.rejects(submit.execute({ok:true},{...exec,agent:{...agent}}),/unavailable/);
  await assert.rejects(submit.execute({},exec),/invalid/);
  assert.deepEqual(await submit.execute({ok:true},exec),{final:true});
  await assert.rejects(submit.execute({ok:true},exec),/unavailable/);
  unbind();await assert.rejects(()=>read.execute({seq:8},exec));
  child.ctx.get('tools').register(fake('unexpected-local'));
  assert.match(child.ctx.get('tools').checkGuards({agent,name:'unexpected-local'}).reason,/outside/);
  await assert.rejects(()=>ctx.serial(scopeTarget({},agent),'agent/pre-step',{agent},async()=>({kind:'enter'})),/Unexpected memory organizer tool/);
});

// A minimal fake host: enough to exercise budget, deadline, clamping and step counting.
function fakeHost(task){
  const hooks={},defs=[],childHooks={};
  const tools={restrict(){},register:d=>defs.push(d),guard(){},getAll:()=>defs};
  apply({get:()=>tools,on:(e,f)=>{hooks[e]=f;}});
  const agent={session:{id:'child-'+Math.random(),header:{origin:'subagent',parentSession:'parent',agentPreset:MEMORY_PRESET_ID}},ctx:{get:()=>tools,on:(e,f)=>{childHooks[e]=f;}}};
  const unbind=registry.bind(agent.session.id,{parent:{session:{id:'parent'}},opened:new Map(),triggerSeq:11,parameters:{type:'object'},submit:()=>({final:true}),...task});
  hooks['agent/created']({agent});
  const exec={agent,signal:new AbortController().signal},tool=n=>defs.find(d=>d.name===n);
  return {unbind,exec,search:a=>tool('search_session').execute(a,exec),read:a=>tool('read_around').execute(a,exec),step:()=>childHooks['agent/pre-step']({agent},async()=>({kind:'enter'}))};
}
const evidence=searches=>({around:()=>[],search:(q,before)=>{searches.push(before);return {hits:[],nextCursor:null};}});

test('retrieval budget is 16 well-formed calls, then tells the model to submit; steps and calls are counted', async()=>{
  const searches=[],stats={steps:0,calls:0},h=fakeHost({evidence:evidence(searches),stats});
  try{
    await h.step();await h.step();
    for(let i=0;i<RETRIEVAL_BUDGET;i++)await h.search({query:'q'+i});
    await assert.rejects(()=>h.search({query:'more'}),/budget \(16 calls\) exhausted.*submit_memory_proposal/);
    await assert.rejects(()=>h.read({seq:3}),/exhausted/);
    assert.deepEqual(stats,{steps:2,calls:16});assert.equal(searches.length,16);
  }finally{h.unbind();}
});
test('malformed calls are not charged; beforeSeq past the trigger is clamped', async()=>{
  const searches=[],stats={steps:0,calls:0},h=fakeHost({evidence:evidence(searches),stats});
  try{
    await assert.rejects(()=>h.search({query:''}),/Invalid search/);
    await assert.rejects(()=>h.read({seq:99}),/seq must be 0\.\.11/);
    assert.equal(stats.calls,0);
    await h.search({query:'x',beforeSeq:3000});await h.search({query:'y',beforeSeq:4});
    assert.deepEqual(searches,[11,4]);assert.equal(stats.calls,2);
  }finally{h.unbind();}
});
test('close to the activation deadline the tools ask for an immediate submission', async()=>{
  const searches=[],h=fakeHost({evidence:evidence(searches),deadline:Date.now()+FINALIZE_MS-1000});
  try{await assert.rejects(()=>h.search({query:'x'}),/time is almost up.*submit_memory_proposal/);assert.deepEqual(searches,[]);}finally{h.unbind();}
  const later=fakeHost({evidence:evidence(searches),deadline:Date.now()+FINALIZE_MS+60000});
  try{await later.search({query:'x'});assert.equal(searches.length,1);}finally{later.unbind();}
});
