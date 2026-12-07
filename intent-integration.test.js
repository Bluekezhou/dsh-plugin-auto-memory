import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';import {join,dirname} from 'node:path';import {tmpdir} from 'node:os';import {registerMemory} from './index.js';import {intentReport} from './intent-report.js';
import {DatabaseSync} from 'node:sqlite';
import {scopeKeys} from './scopes.js';
import {decision} from './fixtures/unified-model.js';
import {runMemoryWorker as legacyWorker} from './fixtures/legacy-worker.js';
import {PREFIX} from './intent-analysis.js';

test('one session routes natural requests, records anonymous decisions and requires confirmation',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'intent-flow-'));t.after(()=>{assert.equal(dirname(dir),tmpdir());rmSync(dir,{recursive:true,force:true})});
 const session={id:'s-private',header:{cwd:dir},isOwnSeq:()=>true};const agent={session,model:{current:()=>({provider:'p',model:'m'})}};
 const notices=[],journal=[],events={},sent=[],passive=[];let seq=0;
 const services={profileContext:{dir},agents:new Map([[session.id,agent]])};
 const sample='以后这个项目就叫白桦，帮我留个记录。', note='这个项目的验收代号是白桦。';
 const reader=registerMemory({get:k=>services[k],on:(k,f)=>events[k]=f},async text=>{passive.push(text);return []},async rows=>rows,()=>({}),{
 analysisSink:line=>journal.push(line),deliver:async(s,id,text)=>notices.push(text),
 classifyIntent:async(text,{onAnalysis})=>{sent.push(text);if(text.includes('不要记住')){onAnalysis({reason:'no_store',elapsedMs:3});return {action:'no-store'};}const action=text===sample?'maintain':text.includes('哪个')?'lookup':text.includes('不用记了')?'forget':'none';onAnalysis({scores:{maintain:action==='maintain'?.95:.02,forget:action==='forget'?.96:.02,lookup:action==='lookup'?.97:.02,none:action==='none'?.98:.01},scopeScores:{session:.01,project:.01,system:.01,unspecified:.97},reason:'accepted',elapsedMs:4});return action==='none'?{action}:decision(action);},
 worker:async({evidence})=>({action:'save',text:note,tags:['验收代号'],sources:[{id:'e1',quote:(await evidence.read('e1')).text}]})});
 async function say(text){await events['session/event'](session,{type:'user/message',surfaceOp:'append',seq:++seq,data:{role:'user',id:'private-'+seq,source:{kind:'user'},content:[{type:'text',text}]}})}
 const metas=['还有一个点，除特别提醒，一般记忆都是项目记忆，会话记忆和全局记忆需要特别说明','还没有更改记忆。你想查看已有条目，还是保存一条长期约定？请说明主题。','这个需要优化相关代码或任务提示词'];for(const meta of metas)await say(meta);
 assert.deepEqual(notices,[]);assert.deepEqual(sent,metas);assert.deepEqual(passive,[]);
 await say(sample);assert.equal(reader.listProject(session).total,1,notices.join(';'));
 const before=sent.length;await say('不要记住我的家乡。');assert.equal(reader.listProject(session).total,1);assert.equal(sent.length,before+1,'JEV, not a local rule, judges the opt-out');
 const m={id:'no-store',role:'user',source:{kind:'user'},content:[{type:'text',text:'不要记住我的家乡。'}]};const initial={kind:'enter',messages:[m]};assert.equal(await events['agent/pre-step']({step:1,agent,messages:[m]},async()=>initial),initial);
   // A question never gets a card; the main agent answers from the auto-recall injection instead.
  const cardsBefore=notices.length;await say('现在这个项目用的是哪个验收代号？');assert.equal(notices.length,cardsBefore);
  const asked={id:'asked',role:'user',source:{kind:'user'},content:[{type:'text',text:'现在这个项目用的是哪个验收代号？'}]};
  const recalled=await events['agent/pre-step']({step:1,agent,messages:[asked]},async()=>({kind:'enter',messages:[asked]}));
  assert.equal(recalled.messages[0].source.form,'recall');assert.match(recalled.messages[0].content[0].text,/白桦/u);
 await say('这次演示先别提白桦。');assert.equal(reader.listProject(session).total,1);
 await say('之前那个项目代号不用记了。');assert.match(notices.at(-1),/是否撤回.*\n.*白桦/u);assert.equal(reader.listProject(session).total,1);
 await say('对');assert.equal(reader.listProject(session).total,0);assert.equal(sent.filter(text=>[sample,'现在这个项目用的是哪个验收代号？','之前那个项目代号不用记了。'].includes(text)).length,3);assert.deepEqual(passive,[]);
 assert.doesNotMatch(journal.join('\n'),/白桦|验收代号|s-private|private-/);const report=await intentReport([journal.join('\n')]);assert.equal(report.byOutcome['route/classified'],sent.length);assert.equal(report.feedback.confirmed,1);assert.equal(report.byOutcome['final/success'],1);
});

const convention = '往后咱们的验收代号统一用青杉。';
const summary = '验收代号统一用青杉';
const save = {action:'save', text:summary, tags:['验收代号'], sources:[{id:'e1', quote:summary}]};
const human = (id,text) => ({id,role:'user',source:{kind:'user'},content:[{type:'text',text}]});

// Stub the two model boundaries, not the router, evidence collector, worker,
// storage or recall hook. Each scenario gets its own on-disk profile.
function intentFlow(t, replies) {
  const dir=mkdtempSync(join(tmpdir(),'intent-worker-'));
  t.after(()=>{assert.equal(dirname(dir),tmpdir());rmSync(dir,{recursive:true,force:true});});
  const events={}, agents=new Map(), journal=[], classified=[], passive=[], receipts=[], calls=[];
  const services={profileContext:{dir},agents,llm:{async *stream(request){
    const reply=replies[calls.length];
    calls.push(request.messages.map(m=>JSON.parse(m.content[0].text)));
    if(reply instanceof Error)throw reply;
    yield {type:'text-delta',text:JSON.stringify(reply)};
    yield {type:'finish',reason:{kind:'stop'}};
  }}};
  const reader=registerMemory({get:k=>services[k],on:(k,f)=>events[k]=f},
    async text=>{passive.push(text);return [];},async rows=>rows,()=>({}),{
      worker:legacyWorker,analysisSink:line=>journal.push(JSON.parse(line.slice(PREFIX.length))),
      deliver:async(session,mid,text)=>receipts.push({sid:session.id,mid,text}),
      classifyIntent:async(text,{onAnalysis})=>{
        classified.push(text);
        onAnalysis({scopeScores:{session:.01,project:.01,system:.01,unspecified:.97},scores:{maintain:text===convention?.97:.01,forget:.01,lookup:.01,none:text===convention?.01:.97},reason:'accepted'});
        return text===convention?decision():{action:'none'};
      },
    });
  function open(id){
    const session={id,header:{cwd:dir},isOwnSeq:()=>true};
    const agent={session,model:{current:()=>({provider:'mock',model:'worker'})}};
    agents.set(id,agent);return agent;
  }
  let seq=0;
  async function say(agent,text){
    const msg=human(`user-${++seq}`,text);
    await events['session/event'](agent.session,{type:'user/message',surfaceOp:'append',seq,data:msg});
    return msg;
  }
  return {dir,open,say,events,reader,journal,classified,passive,receipts,calls};
}
test('explicit memory address adds one routing reminder without replacing ordinary work',async t=>{
  const h=intentFlow(t,[]),agent=h.open('main'),handle=h.events['agent/pre-step'];
  const addr=human('addr','@memory 更新发布规则'),work=human('work','继续完成测试'),example=human('example','文档里提到 @memory。');
  const run=(messages,admitted=messages,step=1)=>handle({step,agent,messages},async()=>({kind:'enter',messages:admitted}));
  const result=await run([work,addr]);assert.deepEqual(result.messages.slice(1),[work,addr]);assert.equal(result.messages[0].source.form,'address-reminder');
  assert.deepEqual((await run([addr],result.messages)).messages,result.messages);
  assert.deepEqual((await run([example])).messages,[example]);assert.deepEqual((await run([addr],[])).messages,[]);
  assert.deepEqual((await run([addr],[addr],2)).messages,[addr]);
});
function accepted(h){
  assert.deepEqual(h.classified,[convention]);
  const route=h.journal.filter(e=>e.stage==='route'&&e.outcome==='classified');
  assert.equal(route.length,1);assert.equal(route[0].action,'maintain');assert.equal(route[0].reason,'accepted');
  assert.deepEqual(h.passive,[]);
  return route[0].ref;
}

test('semantic-only convention goes through worker evidence, disk commit, receipt and fresh session recall',async t=>{
  const h=intentFlow(t,[save]);
  const writer=h.open('writer'),msg=await h.say(writer,convention),ref=accepted(h);
  assert.equal(h.calls.length,1,'session context enables extraction on the first turn');
  assert.equal(h.calls[0][0].request,convention);
  assert.deepEqual(h.calls[0][0].sessionContext,[{id:'e1',kind:'user',text:convention}]);
  assert.deepEqual(h.journal.filter(e=>e.stage==='maintain'&&e.ref===ref).map(e=>e.outcome),['inspecting','saved']);
  assert.equal(h.receipts.length,1);assert.equal(h.receipts[0].sid,writer.session.id);assert.equal(h.receipts[0].mid,msg.id);
  assert.match(h.receipts[0].text,/项目范围.*已新增记忆.*青杉/u);
  const db=new DatabaseSync(join(h.dir,'auto-memory',`${scopeKeys(writer.session).project}.sqlite`),{readOnly:true});
  try {
    assert.deepEqual(db.prepare('SELECT text,message_id FROM notes').all().map(r=>[r.text,r.message_id]),[[summary,msg.id]]);
    const [source]=JSON.parse(db.prepare('SELECT sources FROM curated_versions').get().sources);
    assert.equal(source.sessionId,writer.session.id);assert.equal(source.seq,1);assert.equal(source.kind,'user');assert.equal(source.quote,summary);
  } finally {db.close();}
  const next=h.open('later'),question=human('new-question','验收代号是什么？'),messages=[question];
  const decision=await h.events['agent/pre-step']({agent:next,step:1,messages},async()=>({kind:'enter',messages}));
  assert.equal(decision.messages[0].source.form,'recall');
  const recalled=JSON.parse(decision.messages[0].content[0].text.split('\n').at(-1));
  assert.deepEqual(recalled.map(({text,scope})=>[text,scope]),[[summary,'project']]);
});

test('one-off exception and discussion do not start a worker or write through passive extraction',async t=>{
  const h=intentFlow(t,[]),agent=h.open('negative');
  const messages=['这次验收先用青杉，之后照旧。','讨论一下记忆机制：'+convention];
  for(const text of messages)await h.say(agent,text);assert.deepEqual(h.classified,messages);
  assert.deepEqual(h.calls,[]);assert.deepEqual(h.passive,[]);
  assert.deepEqual(h.receipts,[]);assert.equal(h.reader.listProject(agent.session).total,0);
});

for(const [name,replies,outcome] of [
  ['no evidence',[{action:'list'},{action:'skip',reason:'no-evidence'}],'skipped'],
  ['citation outside session snapshot',[{...save,sources:[{id:'e9',quote:summary}]}],'failed'],
  ['model transport failure',[new Error('mock stream unavailable')],'failed'],
])test(`accepted with ${name} reports no save`,async t=>{
  const h=intentFlow(t,replies),agent=h.open('no-save'),msg=await h.say(agent,convention),ref=accepted(h);
  assert.equal(h.calls.length,replies.length);
  assert.equal(h.reader.listProject(agent.session).total,0);
  assert.equal(h.receipts.length,1);assert.equal(h.receipts[0].mid,msg.id);
  assert.match(h.receipts[0].text,/未保存|未能.*保存/u);assert.doesNotMatch(h.receipts[0].text,/已新增|已保存|已更新/u);
  assert.deepEqual(h.journal.filter(e=>e.stage==='maintain'&&e.ref===ref).map(e=>e.outcome),['inspecting',outcome]);
   assert.ok(h.journal.filter(e=>e.stage==='maintain'&&e.outcome===outcome).every(e=>typeof e.reason==='string'));
  assert.ok(!h.journal.some(e=>['saved','updated','success'].includes(e.outcome)));
});

test('lookups never reply: an ordinary question is deferred to the main agent, an @memory question only gets the usage hint',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'intent-lookup-'));t.after(()=>{assert.equal(dirname(dir),tmpdir());rmSync(dir,{recursive:true,force:true})});
  const session={id:'s-lookup',header:{cwd:dir},isOwnSeq:()=>true};
  const services={profileContext:{dir},agents:new Map([[session.id,{session,model:{current:()=>({provider:'p',model:'m'})}}]])};
  const events={},notices=[],journal=[],addressed=[];let seq=0;
  registerMemory({get:k=>services[k],on:(k,f)=>events[k]=f},async()=>[],async rows=>rows,()=>({}),{
    analysisSink:line=>journal.push(JSON.parse(line.slice(PREFIX.length))),deliver:async(s,id,text)=>notices.push(text),
    classifyIntent:async(text,{onAnalysis,addressed:flag})=>{addressed.push(!!flag);onAnalysis({scores:{maintain:.01,forget:.01,lookup:.97,none:.01},scopeScores:{session:.01,project:.01,system:.01,unspecified:.97},reason:'accepted'});return decision('lookup');}});
  const say=text=>events['session/event'](session,{type:'user/message',surfaceOp:'append',seq:++seq,data:{role:'user',id:'q-'+seq,source:{kind:'user'},content:[{type:'text',text}]}});
  await say('之前我们定过什么发版规矩来着？');
  assert.deepEqual(notices,[],'an implicit lookup never replies');
  await say('@memory 查询发版规矩');
  assert.equal(notices.length,1);assert.match(notices[0],/未执行操作.*保存、更正还是撤回/u);assert.doesNotMatch(notices[0],/查询|记忆查询结果|没有找到/u);
  assert.deepEqual(addressed,[false,true]);
  assert.deepEqual(journal.filter(e=>e.stage==='lookup').map(e=>e.outcome),['no-match'],'an addressed question never reaches the lookup stage');
  assert.deepEqual(journal.filter(e=>e.stage==='route'&&e.outcome==='classified').map(e=>e.action),['lookup','lookup']);
});
