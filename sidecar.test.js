import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join,dirname} from 'node:path';import {DatabaseSync} from 'node:sqlite';
import {runMemoryWorker as legacyWorker} from './fixtures/legacy-worker.js';
import {createSidecar} from './sidecar.js';
import {createEvidenceCollector} from './evidence.js';
import {createIntentAnalysis,PREFIX,validRecord} from './intent-analysis.js';
import {intentReport} from './intent-report.js';
import {scopeKeys} from './scopes.js';

function fixture(t, actions, onAnalysis){
 const root=mkdtempSync(join(tmpdir(),'dsh-memory-sidecar-')),cwd=join(root,'work');mkdirSync(cwd);const old=process.env.DSH_PROFILE_DIR;process.env.DSH_PROFILE_DIR=root;
 t.after(()=>{if(old===undefined)delete process.env.DSH_PROFILE_DIR;else process.env.DSH_PROFILE_DIR=old;assert.equal(dirname(root),tmpdir());rmSync(root,{recursive:true,force:true})});
 const cards=[],notices=[],calls=[],tagged=[],evidence=createEvidenceCollector();const session={id:'session-test',header:{cwd},isOwnSeq:()=>true};
 const route={provider:'current-session-provider',model:'current-session-model'},agent={session,model:{current:()=>route}};
 let latest=-1,binding='fixture-chat';
  const services={feishuInboundReceipts:{channelOf:(_s,id)=>id==='user-2'?binding:'web'},agents:new Map([[session.id,agent]]),llm:{async *stream(r){calls.push(r);assert.equal(r.provider,route.provider);assert.equal(r.model,route.model);const a=actions.shift();assert.ok(a);yield {type:'text-delta',text:typeof a==='string'?a:JSON.stringify(a)};yield {type:'finish',reason:{kind:'stop'}}}}};
 const project=scopeKeys(session).project,db=new DatabaseSync(join(root,'fixture.sqlite'));t.after(()=>db.close());
 const taskUI=async(s,id,form,answer)=>{assert.equal(s,session);cards.push({id,...form,answer});};
  const run=createSidecar({worker:legacyWorker,taskUI,onAnalysis,ctx:{get:k=>services[k]},evidenceFor:opts=>{assert.equal(opts.files,false);return evidence.buildEvidence(opts)},store:(key,write,fn)=>{if(key!==project){assert.equal(write,false);return;}return fn(db)},signal:new AbortController().signal,deliver:async(s,id,text)=>{assert.equal(s,session);notices.push({id,text})}});
 const prepare=(seq,text,resume=false)=>{latest=seq;const e={type:'user/message',surfaceOp:'append',seq,data:{role:'user',id:'user-'+seq,source:{kind:'user'},content:[{type:'text',text}]}};evidence.observeEvidence(session,e);const snapshot=evidence.captureEvidence({session,trigger:e});return ()=>resume?run.resume(session,e,text,project):run(session,e,text,project,{action:'maintain',scope:'project',scopeSource:'default',classified:true,evidence:snapshot,isCurrent:()=>latest===seq});};
 const assistant=(seq,text)=>evidence.observeEvidence(session,{type:'assistant/message',surfaceOp:'append',seq,data:{message:{role:'assistant',id:'answer-'+seq,source:{kind:'model'},content:[{type:'text',text}]}}});
 const user=(...args)=>prepare(...args)();
  return {user,prepare,assistant,calls,cards,notices,tagged,actions,rebind:()=>{binding='new-binding'},clear:()=>run.clear(session),db(){return new DatabaseSync(join(root,'fixture.sqlite'),{readOnly:true})}};
}

test('explicit request uses the originating model, traces earlier evidence and commits once before receipt',async t=>{
 const fact='菜单使用推送事件。';const h=fixture(t,[{action:'list'},{action:'read',id:'e2'},{action:'save',text:fact,tags:['菜单'],sources:[{id:'e2',quote:fact}]}]);
 await h.assistant(1,fact);await h.user(2,'【来自飞书】\n\n记住刚才菜单的做法');assert.deepEqual(h.tagged,[]);assert.equal(h.calls.length,3);
 assert.equal(h.notices.length,1);assert.match(h.notices[0].text,/已新增记忆/);const db=h.db();try {const row=db.prepare('select * from curated_versions').get();assert.equal(row.text,fact);assert.equal(JSON.parse(row.sources)[0].seq,1);}finally{db.close()}
 await h.user(2,'【来自飞书】\n\n记住刚才菜单的做法');assert.equal(h.calls.length,3);assert.equal(h.notices.length,1);
});
test('original codename request persists on the session route, and protocol errors are distinguished',async t=>{
 const fact='项目验收代号是白桦。',input='记住这个项目的约定：'+fact+'只保存到项目记忆库，不修改任何项目文件。';
 const h=fixture(t,['not-json',{action:'something-else'},'```json\n{"action":"list"}\n```',{action:'read',id:'e1'},{action:'save',text:fact,tags:['验收代号'],sources:[{id:'e1',quote:fact}]}]);
 await h.user(1,input);assert.match(h.notices.at(-1).text,/未保存.*invalid-json/);
 await h.user(2,input);assert.match(h.notices.at(-1).text,/未保存.*unsupported-action/);
 await h.user(3,input);assert.match(h.notices.at(-1).text,/【项目范围】已新增记忆/);
 const db=h.db();try{assert.deepEqual(db.prepare('select text from notes').all().map(r=>r.text),[fact]);}finally{db.close()}
});
const proposal=(id,text)=>[{action:'list'},{action:'read',id},{action:'save',text,tags:['约定'],sources:[{id,quote:text}]}];
test('invalid quote reaches one correlated failure event and report without raw evidence',async t=>{
  const lines=[],log=createIntentAnalysis({logger:{info:s=>lines.push(s)}});
  const fact='项目约定使用青杉。',actions=proposal('e1',fact);
  actions[2].sources[0].quote='不在原文的引文';
  const h=fixture(t,actions,log);await h.user(2,'请记住：'+fact);
  const [start,fail]=lines.map(s=>JSON.parse(s.slice(PREFIX.length)));
  assert.equal(lines.length,2);assert.equal(start.ref,fail.ref);assert.equal(fail.reason,'model-invalid');
  assert.deepEqual(fail.extraction,{round:3,action:'save',check:'quote-not-found'});assert.ok(validRecord(fail));
  for(const bad of [{check:fact},{round:9},{action:fact},{extra:fact}])assert.equal(validRecord({...fail,extraction:{...fail.extraction,...bad}}),false);
  assert.doesNotMatch(lines.join(''),/青杉|不在原文|user-2/);assert.match(h.notices[0].text,/（invalid）/);assert.deepEqual(notes(h),[]);
  const report=await intentReport([lines.join('\n')]);assert.equal(report.byExtractionCheck['quote-not-found'],1);
});
const clarify={action:'clarify',question:'哪条是需要保留的约定？'};
function notes(h) {const db=h.db();try{return db.prepare("select 1 from sqlite_master where name='curated_versions'").get()?db.prepare('select * from curated_versions').all():[];}finally{db.close()}}

test('source cards show actual prior snippets; change source, preview, confirm once on the root mid',async t=>{
  const first='交付文档默认使用中文。',last='菜单使用推送事件。';
  const h=fixture(t,[clarify]);h.assistant(1,first);h.assistant(2,last);
  const admitted=h.prepare(3,'记住前面模型输出的规则');
  h.assistant(200,'这是分类后才出现的回答。');await admitted();
  const pick=h.cards.at(-1);assert.equal(pick.id,'user-3');assert.deepEqual(pick.options.slice(0,2).map(x=>x.label),['助手 #2：'+last,'助手 #1：'+first]);
  assert.equal(await h.user(201,'补充记忆：保存未来的内容',true),false);assert.equal(await pick.answer('confirm'),false);
  h.actions.push(...proposal('e2',last));assert.equal(await pick.answer('e2'),true);
  const preview=h.cards.at(-1);assert.match(preview.text,/待保存摘要：菜单使用推送事件/);assert.deepEqual(notes(h),[]);
  assert.equal(await preview.answer('change'),true);assert.equal(await preview.answer('confirm'),false);
  h.actions.push(...proposal('e3',first));await h.cards.at(-1).answer('e3');const confirm=h.cards.at(-1);
  assert.ok(confirm.text.includes(first));assert.deepEqual(await Promise.all([confirm.answer('confirm'),confirm.answer('confirm')]),[true,false]);
  const rows=notes(h);assert.equal(rows.length,1);assert.equal(rows[0].message_id,'user-3');assert.equal(rows[0].text,first);assert.equal(JSON.parse(rows[0].sources)[0].seq,1);
  assert.ok(h.cards.every(c=>c.id==='user-3'));assert.deepEqual(h.notices.map(n=>n.id),['user-3']);
});
test('only explicit card input can supplement; stale buttons and unsafe text cannot save',async t=>{
  const fact='飞书使用推送事件菜单。',h=fixture(t,[clarify]);await h.user(2,'记住刚才的菜单');
  await h.cards.at(-1).answer('supplement');const field=h.cards.at(-1);assert.equal(field.input,true);
  assert.equal(await field.answer('api_key: example'),false);assert.equal(await h.user(3,'补充记忆：'+fact,true),false);
  h.actions.push(...proposal('reply',fact));await field.answer(fact);assert.deepEqual(notes(h),[]);
  assert.ok(h.cards.at(-1).text.includes(fact));await h.cards.at(-1).answer('cancel');assert.deepEqual(notes(h),[]);assert.match(h.notices.at(-1).text,/已取消/);
  h.actions.push(clarify);await h.user(4,'记住刚才的菜单');const old=h.cards.at(-1);h.clear();assert.equal(await old.answer('supplement'),false);
});
test('direct clear reference saves without a question; referencing the trigger alone cannot save',async t=>{
  const fact='项目默认附带兼容矩阵。',req='记住上一条回答';const h=fixture(t,proposal('e2',fact));h.assistant(1,fact);await h.user(2,req);
  assert.equal(h.cards.length,0);assert.equal(notes(h)[0].text,fact);
  h.actions.push(...proposal('e1',req));await h.user(3,req);assert.equal(notes(h).length,1);assert.ok(h.cards.at(-1).options.some(x=>x.label.includes(fact)));
});

test('a stale binding cannot act on the original source card',async t=>{
  const h=fixture(t,[clarify]);await h.user(2,'【来自飞书】\n\n记住刚才的菜单');const card=h.cards.at(-1);h.rebind();assert.equal(await card.answer('supplement'),false);assert.deepEqual(notes(h),[]);
});
test('unavailable latest answer never silently falls back to an older answer',async t=>{
  const fact='交付文档默认使用中文。',h=fixture(t,proposal('e2',fact));h.assistant(1,fact);h.assistant(2,'password: example');await h.user(3,'记住上一条回答');
  assert.deepEqual(notes(h),[]);assert.ok(h.cards.at(-1).options.some(x=>x.label.includes(fact)));assert.doesNotMatch(JSON.stringify(h.cards),/password/);
});

test('worker reads a verbatim Markdown answer, and only checks in a supported plaintext quote',async t=>{
  const fact='所有项目均须提交锁文件。',raw='## 构建规则\n\n- 依赖管理器使用 `pnpm`。\n- '+fact;
  const h=fixture(t,proposal('e2',fact));h.assistant(1,raw);await h.user(2,'记住上一条回答中的规则');
  assert.equal(h.cards.length,0);const rows=notes(h);assert.equal(rows[0].text,fact);assert.deepEqual(JSON.parse(rows[0].sources).map(s=>[s.seq,s.quote]),[[1,fact]]);
});
