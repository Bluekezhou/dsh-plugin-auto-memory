import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join,dirname} from 'node:path';
import {decision} from './fixtures/unified-model.js';
import {registerMemory} from './index.js';

function setup(t,tagger=async()=>[]){
 const prev=process.env.DSH_PROFILE_DIR,root=mkdtempSync(join(tmpdir(),'dsh-three-scopes-'));
 delete process.env.DSH_PROFILE_DIR;t.after(()=>{if(prev===undefined)delete process.env.DSH_PROFILE_DIR;else process.env.DSH_PROFILE_DIR=prev;assert.equal(dirname(root),tmpdir());rmSync(root,{recursive:true,force:true})});
 for(const d of ['one','two'])mkdirSync(join(root,d));
 const events=new Map(),routes=new Map(),cmds=[],queries=[],notices=[];let seq=0;
 const agent=(id,dir)=>({id,session:{id,header:{cwd:join(root,dir)},isOwnSeq:()=>true},model:{current:()=>({provider:'fixture',model:'model'})}});
 const a=agent('a','one'),b=agent('b','one'),c=agent('c','two'),agents=new Map([a,b,c].map(a=>[a.id,a]));
 const reader=registerMemory({on:(k,f)=>events.set(k,f),get:k=>k==='agents'?agents:k==='profileContext'?{dir:root}:undefined},tagger,async(rows,q)=>{queries.push({rows,q});return rows},()=>({}),{
   classifyIntent:async text=>routes.get(text)??{action:'none'},
   worker:async({evidence,known})=>{const {text,update}=cmds.shift();const item=await evidence.read('e1');return {action:update?'update':'save',text,tags:['测试'],sources:[{id:'e1',quote:item.text}],...(update?{id:known[0].id,expectedVersion:known[0].version}:{})}},
   deliver:async(s,id,text)=>notices.push(text)});
 async function user(a,text){const id='user-'+ ++seq;await events.get('session/event')(a.session,{type:'user/message',surfaceOp:'append',seq,data:{id,role:'user',source:{kind:'user'},content:[{type:'text',text}]}})}
 return {a,b,c,reader,notices,queries,user,routes,async save(a,cmd,text,update=false,scope){routes.set(cmd,decision('maintain',scope??'project',scope?'explicit':'default'));cmds.push({text,update});await user(a,cmd)},
   todo(a,content){return events.get('session/event')(a.session,{type:'todo/write',seq:++seq,data:{todos:[{status:'in_progress',content}]}})},
   step(a){return events.get('agent/pre-step')({agent:a,step:2,messages:[]},async()=>({kind:'enter',messages:[]}))}};
}
test('scope filtering precedes model egress; only an explicit active session note can be restored',async t=>{
 const h=setup(t),notes=['本次测试不执行删除。','这个项目使用手工验证。','所有项目统一使用中文。'];
 for(const [i,text] of notes.entries())await h.save(h.a,['记住本次会话的测试要求：','记住这个项目的测试要求：','记住所有项目都使用这个惯例：'][i]+text,text,false,['session','project','system'][i]);
 assert.equal(h.notices.filter(s=>s.includes('已新增')).length,3,JSON.stringify(h.notices));
 for(const [agent,scopes] of [[h.a,['session','project','project']],[h.b,['project','project']],[h.c,[]]]){
   const rows=await h.reader.recall(agent.session,'测试');assert.deepEqual(rows.map(r=>r.scope),scopes);
 }
 assert.deepEqual(h.reader.readPinned(h.b.session),[]);assert.deepEqual(h.reader.readPinned(h.a.session).map(r=>r.text),[notes[0]]);
 const revised='本次测试允许只读检查。';await h.save(h.a,'记住本次会话的更新：'+revised,revised,true,'session');
 assert.deepEqual(h.reader.readPinned(h.a.session).map(r=>r.text),[revised]);const retire='取消会话记忆：'+revised;h.routes.set(retire,{...decision('forget','session','explicit'),topic:revised});await h.user(h.a,retire);assert.deepEqual(h.reader.readPinned(h.a.session).map(r=>r.text),[revised]);await h.user(h.a,'对');assert.deepEqual(h.reader.readPinned(h.a.session),[]);
});
test('implicit and explicit maintenance writes are visible only in the same project',async t=>{
 const hometown='以后遇到问你的家乡，你要知道是贵州的。',explicit='菜单使用推送事件。';
 const h=setup(t,()=>assert.fail('must not use passive tagging'));
 await h.save(h.a,hometown,hometown);assert.match(h.notices.at(-1),/【项目范围】已新增记忆/);await h.save(h.a,'记住：'+explicit,explicit);
 assert.match(h.notices.at(-1),/【项目范围】已新增记忆/);
 for(const agent of [h.a,h.b]){
   const rows=await h.reader.recall(agent.session,'约定');
   assert.deepEqual(new Set(rows.map(r=>r.text)),new Set([hometown,explicit]));
   assert.ok(rows.every(r=>r.scope==='project'));assert.deepEqual(h.reader.readPinned(agent.session),[]);
 }
 assert.deepEqual(await h.reader.recall(h.c.session,'约定'),[]);
});
test('spoken follow-up from screenshot enters explicit project extraction without passive tagging',async t=>{
 const h=setup(t,()=>assert.fail('must not use passive tagging'));
 const note='以后开发的时候，需要先和我讨论清楚才能进入开发流程';
 await h.save(h.a,'还需要记住一点，'+note,note);
 assert.match(h.notices.at(-1),/【项目范围】已新增记忆/);
 assert.deepEqual(h.reader.listProject(h.b.session).rows.map(r=>r.text),[note]);
});
test('successful plan injection suppresses rapid phase changes in that session only',async t=>{
 const h=setup(t);await h.save(h.a,'记住这个项目的测试约定：使用只读验证。','使用只读验证。');await h.todo(h.a,'验证网页权限切换');
 const first=await h.step(h.a);assert.match(first.messages[0].content[0].text,/使用只读验证/);assert.match(h.queries.at(-1).q,/网页权限/);
  await h.step(h.a);assert.equal(h.queries.length,1);await h.todo(h.a,'核对发布版本');
  assert.deepEqual((await h.step(h.a)).messages,[]);assert.equal(h.queries.length,1);
  await h.todo(h.b,'核对发布版本');assert.equal((await h.step(h.b)).messages.length,1);assert.equal(h.queries.length,2);
});
