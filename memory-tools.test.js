import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { apply, registry, MEMORY_PRESET_ID } from './memory-tools.js';

// Exercise the real Cordis scope and ToolsService, not a locally emulated allowlist.
test('scoped organizer masks global and ancestor tools, keeps only owned tools and DSH structured output', {skip:!process.env.DSH_INSTALL_DIR}, async t=>{
  const req=createRequire(join(process.env.DSH_INSTALL_DIR,'package.json')), get=n=>import(req.resolve(`@deepseek-ai/${n}`));
  const {Context}=await get('cordis'), {createScope,scopeTarget,bindScopeParent}=await get('dsh-scope'),ctx=new Context();
  const sys=ctx.plugin((await get('dsh-system-prompt')).default), svc=ctx.plugin((await get('dsh-tools')).default);await sys;await svc;t.after(async()=>{await svc.dispose();await sys.dispose();});
  const fake=n=>({name:n,description:n,parameters:{type:'object'},output:{schema:{type:'string'},render:()=>[]},execute:()=>n});
  ctx.get('tools').register(fake('bash'));const key={}, pre=createScope(ctx,key);pre.ctx.get('tools').register(fake('read'));apply(pre.ctx);
  const agent={session:{id:'child-a',header:{origin:'subagent',parentSession:'parent',agentPreset:MEMORY_PRESET_ID}}};
  bindScopeParent(agent,key);const child=createScope(ctx,agent);agent.ctx=child.ctx;
  t.after(async()=>{await child.dispose();await pre.dispose();});
  const parent={session:{id:'parent'}}, row={id:'s8',kind:'user',text:'存储格式改用纯中文名称。',source:{sessionId:'parent',seq:8,kind:'user'}},opened=new Map();
  const unbind=registry.bind(agent.session.id,{parent,opened,triggerSeq:11,evidence:{around:()=>[row,{...row,id:'s7',source:{...row.source,seq:7,sessionId:'other'}}],search:()=>({hits:[{seq:8,kind:'user',hint:'纯中文名称。'}],nextCursor:null})}});t.after(unbind);
  child.ctx.get('tools').register(fake('structured_output'));await ctx.serial(scopeTarget({},agent),'agent/created',{agent});
  ctx.get('tools').register(fake('future-global'));const names=child.ctx.get('tools').schemas(agent).map(x=>x.name).sort();assert.deepEqual(names,['read_around','search_session','structured_output']);
  assert.deepEqual(ctx.get('tools').schemas().map(x=>x.name).sort(),['bash','future-global']);assert.equal(ctx.get('tools').executable('bash',agent),undefined);
  const exec={agent,signal:new AbortController().signal};const search=ctx.get('tools').executable('search_session',agent),read=ctx.get('tools').executable('read_around',agent);
  assert.equal((await search.execute({query:'名称'},exec)).hits.length,1);assert.equal(opened.size,0);
  assert.deepEqual((await read.execute({seq:8},exec)).map(r=>r.id),['s8']);assert.equal(opened.get('s8'),row);
  await assert.rejects(()=>read.execute({seq:8},{...exec,agent:{...agent}}));await assert.rejects(()=>read.execute({seq:12},exec));unbind();await assert.rejects(()=>read.execute({seq:8},exec));
  child.ctx.get('tools').register(fake('unexpected-local'));
  assert.match(child.ctx.get('tools').checkGuards({agent,name:'unexpected-local'}).reason,/outside/);
  await assert.rejects(()=>ctx.serial(scopeTarget({},agent),'agent/pre-step',{agent},async()=>({kind:'enter'})),/Unexpected memory organizer tool/);
});
