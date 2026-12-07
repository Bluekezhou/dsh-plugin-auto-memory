import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgetDialog } from './forget-dialog.js';

const session = () => ({id:'same-id',isOwnSeq:()=>true});
const row = (scope,id) => ({scope,id,version:3,text:`验收代号为${id}。`,kind:'模型总结'});
const none = {action:'none'};
const intent = (action,scope='project',topic='验收代号') => ({action,scope,scopeSource:'explicit',topic});
const commands = new Map([['忘掉这个项目的验收代号',intent('forget')], ['忘掉验收代号',intent('forget')],
  ['移除相关记忆',{action:'forget',scope:'project',scopeSource:'default'}]]);
function fixture(options={}) {
  const s=session(), rows=[row('project','蓝鲸')], queries=[], retired=[], notices=[], calls=[], intents=[];
  let seq=0,time=0;
  const controller=new AbortController();
  const {classify=({text})=>commands.get(text) ?? none,...rest}=options;
  const handle=createForgetDialog({search:(_,q)=>{queries.push(q);return rows},retire:(...args)=>{retired.push(args);return true},
    deliver:(_,mid,text)=>notices.push(text),classify:arg=>{calls.push(arg);return classify(arg)},
    now:()=>time,ttlMs:1000,signal:controller.signal,...rest});
  const event = text => ({type:'user/message',surfaceOp:'append',seq:++seq,data:{role:'user',source:{kind:'user'},id:'m'+seq,content:[{type:'text',text}]}});
  const send = (text,target=s,patch) => {const e=event(text);patch?.(e);return handle(target,e,text,(...args)=>intents.push(args));};
  return {s,rows,queries,retired,notices,intents,calls,handle,event,send,controller,expire:()=>{time+=1000}};
}

test('explicit @memory routes the body but preserves the native evidence and all withdrawal confirmations',async()=>{
  const h=fixture({classify:({text,addressed})=>addressed ? text.startsWith('更正')||text.startsWith('保存')?intent('maintain'):text.startsWith('查询')?intent('lookup'):text.startsWith('撤回')?intent('forget'):none : none});
  for(const text of ['@memory','@memory  \n'])await h.send(text);
  assert.equal(h.calls.length,0);assert.ok(h.notices.every(n=>n.startsWith('用法')));assert.doesNotMatch(h.notices.join('\n'),/查询/u);
  for(const text of ['示例 @memory 保存','> @memory 查询','`@memory 查询`','    @memory 保存','@memory.txt','@memoryful','@mem','@memory/abc'])await h.send(text);
  assert.ok(h.calls.every(c=>!c.addressed));assert.equal(h.intents.length,0);
  for(const msg of ['保存这个项目的验收代号','更正这个项目的验收代号']){const text='@memory '+msg;await h.send(text);assert.equal(h.calls.at(-1).text,msg);assert.equal(h.calls.at(-1).addressed,true);assert.equal(h.intents.at(-1)[1].text,text);assert.equal(h.intents.at(-1)[1].event.data.content[0].text,text);}
  // @memory only writes: an addressed question is refused with the usage hint, never answered from memory.
  await h.send('@memory 查询这个项目的验收代号');assert.equal(h.calls.at(-1).addressed,true);assert.match(h.notices.at(-1),/未执行操作.*保存、更正还是撤回/u);assert.doesNotMatch(h.notices.at(-1),/查询|记忆查询结果|没有找到/u);assert.equal(h.intents.length,2);
  await h.send('@memory 项目');assert.match(h.notices.at(-1),/请.*说明/);assert.equal(h.intents.length,2);
  await h.send('@memory 撤回验收代号');assert.equal(h.retired.length,0);assert.match(h.notices.at(-1),/是否撤回/);await h.send('对');assert.equal(h.retired.length,1);
});

test('无真实待办时，明确命令、普通话、讨论、孤立编号与回执均交分类；none 不查不写',async()=>{
  const h=fixture({classify:()=>none});
  const inputs=['忘掉这个项目的验收代号','记住以后用中文','取消项目记忆：旧规则','补充记忆：新规则','对','取消','1','主题：发布','这个需要优化相关代码或任务提示词','如果我说忘掉会怎样？','去跑测试','这是引文：\n“记住我的例子”'];
  for(const text of inputs){assert.equal(h.handle.expects(h.s,text),false);assert.equal(await h.send(text),true)}
  assert.deepEqual(h.calls.map(c=>c.text),inputs);
  assert.deepEqual([h.intents,h.queries,h.retired,h.notices],[[],[],[],[]]);
});

test('线上 brain 分数只触发一次全局确认，保留原话，不提前写入',async()=>{
 const {createIntentRouter}=await import('./intent-route.js');
 const text='无论是什么项目，开发都需要注意函数名需要规范一点';
 const route=createIntentRouter({optionsFor:async()=>({}),classifier:async(t,{onAnalysis})=>{
   if(t!==text)return none;
   onAnalysis({scores:{maintain:.61,forget:.06,lookup:.24,none:.54},scopeScores:{system:.79,unspecified:.64,session:.08,project:.24},reason:'below_threshold'});return {action:'ambiguous'};
 }});
 for(const reply of ['对','取消','过期']){const h=fixture({classify:route});await h.send(text);assert.equal(h.intents.length,0);assert.ok(h.notices[0].includes(text));assert.match(h.notices[0],/所有项目/);
   if(reply==='过期')h.expire();await h.send(reply==='过期'?'对':reply);
   assert.equal(h.intents.length,reply==='对'?1:0);if(h.intents.length){const [r,o]=h.intents[0];assert.deepEqual(r,{action:'maintain',scope:'system',scopeSource:'confirmed'});assert.equal(o.text,text);assert.equal(o.replyId,'m2');assert.equal(h.calls.length,1);}
 }
});

test('已有明确措辞不越过模型：分类结果透传动作、范围、来源与字面主题',async()=>{
  for(const action of ['maintain','lookup']) {
    const h=fixture({classify:()=>({...intent(action,'session'),junk:'x'})});
    const text='忘掉这个项目的验收代号';await h.send(text);
    const [[decision,original]]=h.intents;
    assert.deepEqual(decision,intent(action,'session'));assert.equal(original.event.data.id,'m1');assert.equal(original.text,text);
    assert.equal(original.replyId,'m1');assert.ok(original.isCurrent());assert.deepEqual([h.queries,h.retired],[[],[]]);
  }
  for(const classify of [()=>({action:'unavailable'}),()=>{throw Error('private')},()=>({action:'bypass'}),()=>({action:'forget',topic:'验收代号'})]){
    const h=fixture({classify});assert.equal(await h.send('忘掉验收代号'),true);assert.deepEqual([h.queries,h.retired,h.notices],[[],[],[]]);
  }
});

test('只对原生同源人类文本送审；凭据值及假飞书标识不会出机，隐私与不存储交给 JEV',async()=>{
  const h=fixture();const t='忘掉验收代号';
  for(const patch of [e=>{e.data.role='assistant'},e=>{e.data.source.kind='auto-memory'},e=>{e.data.source.principal='peer'},
    e=>{e.type='tool/result'},e=>{e.sourceEventSeqs=[1]},e=>{e.surfaceOp='replace'},e=>{e.seq=-1},e=>{e.data.content.push({type:'image'})},e=>{e.data.content[0].text='other'}]) assert.equal(await h.send(t,h.s,patch),false);
  assert.equal(await h.send(t,{...h.s,isOwnSeq:()=>false}),false);assert.equal(await h.send(t,{...h.s,header:{origin:'subagent',delegationDepth:1}}),false);
  assert.equal(await h.send('【来自飞书】\n\n'+t),false);
  for(const text of ['密码是123456','api_key=demo','ghp_0123456789abcdef']) await h.send(text);
  assert.deepEqual([h.calls,h.notices,h.queries],[[],[],[]]);
  for(const text of ['这是保密的','不要记住我的住址']) await h.send(text);
  assert.deepEqual(h.calls.map(c=>c.text),['这是保密的','不要记住我的住址']);
});

test('JEV 判定不存储时交给宿主清理，不写入、不提问',async()=>{
  const h=fixture({classify:()=>({action:'no-store'})});
  assert.equal(await h.send('这条就别留档了'),true);
  assert.deepEqual(h.intents.map(([r])=>r),[{action:'no-store'}]);assert.ok(h.intents[0][1].isCurrent());
  assert.deepEqual([h.notices,h.queries,h.retired],[[],[],[]]);
});

test('上一条助手回复只作为分类上下文传给 JEV',async()=>{
  const h=fixture({contextOf:(_s,e)=>e.data.id==='m1'?'方案 A 用 npm，方案 B 用 pnpm。':undefined});
  await h.send('就按 B 来，后面都这样');await h.send('继续');
  assert.deepEqual(h.calls.map(c=>c.previous),['方案 A 用 npm，方案 B 用 pnpm。',undefined]);
  const bad=fixture({contextOf:()=>{throw Error('x')}});assert.equal(await bad.send('继续'),true);assert.equal(bad.calls.length,1);
});

test('中间分数的长期约定：弹出保存确认；确认前不写，范围未定时再问范围',async()=>{
  const {createIntentRouter}=await import('./intent-route.js');
  const text='以后发布前都要跑测试';
  const scoped={session:.05,project:.10,system:.08,unspecified:.90}, unclear={session:.40,project:.45,system:.30,unspecified:.50};
  for(const [scopeScores,reply,expected] of [[scoped,'对',{action:'maintain',scope:'project',scopeSource:'default'}],[scoped,'取消',null],[unclear,'对','scope']]){
    const route=createIntentRouter({optionsFor:async()=>({}),classifier:async(t,{onAnalysis})=>{
      if(t!==text)return none;
      onAnalysis({scores:{maintain:.68,forget:.04,lookup:.10,none:.40},scopeScores,reason:'below_threshold'});return {action:'ambiguous'};
    }});
    const h=fixture({classify:route});await h.send(text);
    assert.equal(h.intents.length,0);assert.match(h.notices[0],/长期保留/u);assert.ok(h.notices[0].includes(text));
    assert.equal(h.handle.expects(h.s,'对'),true);await h.send(reply);
    if(expected==='scope'){assert.equal(h.intents.length,0);assert.match(h.notices.at(-1),/保存为记忆，请选择范围：\n「以后发布前都要跑测试」/u);await h.send('项目');
      assert.deepEqual(h.intents[0][0],{action:'maintain',scope:'project',scopeSource:'confirmed'});}
    else if(expected){const [r,o]=h.intents[0];assert.deepEqual(r,expected);assert.equal(o.text,text);}
    else assert.equal(h.intents.length,0);
    assert.equal(h.calls.length,1,'the confirmation reply is never re-classified');
  }
  // Below the band, or another action close behind, stays silent.
  for(const scores of [{maintain:.54,forget:.04,lookup:.10,none:.40},{maintain:.68,forget:.04,lookup:.60,none:.40},{maintain:.60,forget:.04,lookup:.10,none:.62}]){
    const route=createIntentRouter({optionsFor:async()=>({}),classifier:async(_t,{onAnalysis})=>{onAnalysis({scores,scopeScores:scoped,reason:'below_threshold'});return {action:'ambiguous'};}});
    const h=fixture({classify:route});await h.send(text);assert.deepEqual([h.intents,h.notices],[[],[]]);
  }
});

test('缺失主题只接受带标签的真实澄清；保留范围，编号选择后仍须确认',async()=>{
  const h=fixture();h.rows.push(row('project','白鹭'));await h.send('移除相关记忆');assert.match(h.notices[0],/主题：/u);
  assert.equal(h.handle.expects(h.s,'主题：验收代号'),true);await h.send('主题：验收代号');
  assert.deepEqual(h.queries,[{scope:'project',scopeSource:'default',topic:'验收代号'}]);assert.match(h.notices.at(-1),/2\. 【项目范围】.*白鹭/u);
  assert.equal(h.handle.expects(h.s,'对'),false);assert.ok(h.handle.expects(h.s,'2'));await h.send('2');assert.match(h.notices.at(-1),/是否撤回.*[\s\S]*白鹭/u);
  assert.deepEqual(h.retired,[]);assert.ok(h.handle.expects(h.s,'对'));await h.send('对');assert.deepEqual(h.retired,[[h.s,h.rows[1],'m4']]);assert.equal(h.calls.length,1);
  await h.send('对');assert.equal(h.calls.length,2);assert.equal(h.retired.length,1);
  for(const text of ['现在几点','请运行测试','验收代号','对']){
    const g=fixture();await g.send('移除相关记忆');assert.equal(g.handle.expects(g.s,text),false);await g.send(text);
    assert.equal(g.calls.at(-1).text,text);assert.deepEqual(g.queries,[]);
  }
});

test('确认只在送达后生效，不同会话、错误编号、渠道、超时、其他输入均不能越界撤回',async()=>{
  let started,finish;const admitted=new Promise(r=>{started=r});
  const early=fixture({deliver:()=>new Promise(r=>{started();finish=r})});
  const pending=early.send('忘掉验收代号');await admitted;await early.send('对');finish();await pending;await early.send('对');assert.deepEqual(early.retired,[]);
  for(const stop of ['取消','ordinary','expire','multi','channel']){
    let channel=Symbol();const h=fixture({channelOf:()=>channel});await h.send('忘掉验收代号');
    if(stop==='expire')h.expire();else if(stop==='channel')channel=Symbol();else if(stop==='multi')await h.send('',h.s,e=>{e.data.content=[{type:'image'}]});else await h.send(stop);
    await h.send('对');assert.deepEqual(h.retired,[],stop);
  }
  const h=fixture();await h.send('忘掉验收代号');await h.send('对',session());assert.deepEqual(h.retired,[]);
  h.rows[0].version=4;await h.send('对');assert.equal(h.retired[0][1].version,3);
  for(const reply of ['对','0','3','1 和 2']){
    const g=fixture();g.rows.push(row('project','绿叶'));await g.send('忘掉验收代号');await g.send(reply);await g.send('1');await g.send('对');assert.deepEqual(g.retired,[]);
  }
});

test('分类、查询的异步结果不得在较新输入、终止或失去资格后复活',async()=>{
  for(const stage of ['classify','search'])for(const stop of ['next','abort','ineligible','rebind']){
    let resolve,admit,ok=true,channel=Symbol();const start=new Promise(r=>{admit=r});const slow=()=>new Promise(r=>{resolve=r;admit()});
    const h=fixture({[stage]:stage==='classify'?({text})=>text==='忘掉验收代号'?slow():none:slow,eligible:()=>ok,channelOf:()=>channel});
    const pending=h.send('忘掉验收代号');await start;
    if(stop==='next')await h.send('对');else if(stop==='abort')h.controller.abort();else if(stop==='rebind')channel=Symbol();else ok=false;
    resolve(stage==='search'?h.rows:intent('maintain'));await pending;assert.deepEqual([h.notices,h.intents,h.retired],[[],[],[]]);
  }
});

test('范围澄清在原回合通知，同源答复恢复原始证据，以选择回合回执且可复核版本',async()=>{
  const channel=Symbol();const text='【来自飞书】\n\n今后使用验收代号';
  for(const action of ['maintain','forget']){
    const h=fixture({channelOf:()=>channel,classify:()=>({action:'scope-clarify',intent:action,topic:'验收代号',scopeSource:'uncertain'})});
    h.rows.splice(0,1,row('session','青芒'));await h.send(text);assert.match(h.notices[0],/会话.*项目.*系统/u);assert.deepEqual([h.intents,h.queries,h.retired],[[],[],[]]);
    assert.ok(h.handle.expects(h.s,'本次会话'));await h.send('【来自飞书】\n\n本次会话');
    assert.equal(h.calls.length,1);assert.equal(h.calls[0].channel,'feishu');
    if(action==='forget'){
      assert.deepEqual(h.queries,[{scope:'session',scopeSource:'confirmed',topic:'验收代号'}]);assert.deepEqual(h.retired,[]);await h.send('对');assert.equal(h.retired.length,1);
    }else{
      const [[decision,origin]]=h.intents;assert.deepEqual(decision,{action,scope:'session',scopeSource:'confirmed',topic:'验收代号'});
      assert.equal(origin.text,text);assert.equal(origin.event.data.id,'m1');assert.equal(origin.replyId,'m2');assert.ok(origin.isCurrent());await h.send('其他');assert.equal(origin.isCurrent(),false);
    }
  }
});

test('飞书单次回执投递即消费：以新消息的绑定 epoch 恢复原请求与后续撤回确认',async()=>{
  const channel=Symbol('binding');const receipts=new Map(),notices=[];
  const h=fixture({channelOf:(_,event)=>receipts.get(event.data.id),deliver:(_,mid,msg)=>{assert.ok(receipts.delete(mid));notices.push(msg)},
    classify:({text})=>text==='请撤回验收代号'?{action:'scope-clarify',intent:'forget',scopeSource:'uncertain',topic:'验收代号'}:none});
  const say=(text,epoch=channel)=>h.send('【来自飞书】\n\n'+text,h.s,e=>receipts.set(e.data.id,epoch));
  await say('请撤回验收代号');assert.equal(receipts.size,0);await say('项目');assert.match(notices.at(-1),/是否撤回/u);assert.equal(receipts.size,0);
  await say('对');assert.equal(h.retired.length,1);assert.equal(receipts.size,0);
  await say('请撤回验收代号');await say('项目',Symbol('rebound'));assert.equal(h.queries.length,1);assert.equal(h.calls.at(-1).text,'项目');
});

test('范围回答“全部”不撤回、不重分类，随后可选择系统并单条确认',async()=>{
 const h=fixture({classify:()=>({action:'scope-clarify',intent:'forget',topic:'函数命名',scopeSource:'uncertain'})});h.rows.splice(0,1,row('system','规范'));
 await h.send('删除关于函数命名的全局记忆');await h.send('全部');assert.match(h.notices.at(-1),/没有撤回/);assert.deepEqual(h.queries,[]);
 await h.send('系统');assert.equal(h.calls.length,1);assert.equal(h.queries[0].scope,'system');assert.deepEqual(h.retired,[]);await h.send('对');assert.equal(h.retired.length,1);
});

test('范围选择在取消、过期、换渠道、其他输入后不能恢复原请求',async()=>{
  for(const stop of ['取消','expire','channel','ordinary']){
    let channel=Symbol();const h=fixture({channelOf:()=>channel,classify:({text})=>text==='保存它'?{action:'scope-clarify',intent:'maintain',scopeSource:'uncertain'}:none});
    await h.send('保存它');if(stop==='expire')h.expire();else if(stop==='channel')channel=Symbol();else await h.send(stop);
    await h.send('系统');assert.deepEqual([h.intents,h.queries,h.retired],[[],[],[]]);assert.equal(h.calls.at(-1).text,'系统');
  }
});

test('提示只来自本轮字面主题；编造的目标不能查询，前一轮仅可借用同源主题',async()=>{
  const h=fixture({classify:({text,topic})=>text.startsWith('记住')?intent('maintain'):intent('forget','project',topic ?? '不存在的主题')});
  await h.send('把不对的那条删了');assert.deepEqual(h.queries,[]);assert.match(h.notices[0],/主题/u);
  await h.send('记住：验收代号是蓝鲸');await h.send('把刚才那条撤了');assert.equal(h.calls.at(-1).topic,'验收代号');assert.deepEqual(h.queries,[{scope:'project',scopeSource:'explicit',topic:'验收代号'}]);
  assert.doesNotMatch(JSON.stringify(h.calls.at(-1)),/蓝鲸/u);
});

test('错误范围的候选、读写失败、陈旧版本及空列表均不能报告成功',async()=>{
  let h=fixture();h.rows[0].scope='system';await h.send('忘掉验收代号');assert.match(h.notices.at(-1),/无法核对/u);
  h=fixture();h.rows.length=0;await h.send('忘掉验收代号');assert.match(h.notices.at(-1),/没有找到/u);
  for(const retire of [()=>false,()=>({status:'stale'}),()=>{throw Error('SECRET')}]){
    h=fixture({retire});await h.send('忘掉验收代号');await h.send('对');assert.doesNotMatch(h.notices.at(-1),/SECRET|已撤回/u);
  }
  h=fixture({search:()=>{throw Error('SECRET')}});await h.send('忘掉验收代号');assert.match(h.notices.at(-1),/无法查找/u);assert.doesNotMatch(h.notices.at(-1),/SECRET/u);
});

test('分析只带枚举、数量、作用域及本地关联 ID',async()=>{
  const logs=[],h=fixture({onAnalysis:r=>logs.push(r)});h.rows.push(row('project','海鸥'));
  await h.send('忘掉验收代号');await h.send('2');await h.send('对');assert.deepEqual(logs.map(({outcome,rootMid})=>[outcome,rootMid]),['candidates','selected','offered','confirmed','success'].map(outcome=>[outcome,'m1']));
  assert.equal(logs[0].count,2);assert.doesNotMatch(JSON.stringify(logs),/海鸥|蓝鲸|验收/u);
});

function withTasks(options={}) {
  const cards=[];
  return {...fixture({taskUI:(session,mid,form,answer)=>{cards.push({session,mid,form,answer})},...options}),cards};
}

test('只澄清不确定的动作，沿用原请求中已判定的范围；查询不参与澄清',async()=>{
  const {createIntentRouter}=await import('./intent-route.js');
  const scopeScores={session:.1,project:.1,system:.1,unspecified:.1};
  for(const scope of ['session','project','system']) {
    const classify=createIntentRouter({optionsFor:async()=>({}),classifier:async(_,o)=>{
      o.onAnalysis({reason:'close_scores',scores:{maintain:.84,forget:.8,lookup:.1,none:.1},scopeScores:{...scopeScores,[scope]:.96}});
      return {action:'ambiguous'};
    }});
    const h=withTasks({classify});h.rows.splice(0,1,row(scope,'蓝鲸'));await h.send('项目代号');assert.equal(h.intents.length,0);
    const [card]=h.cards;assert.deepEqual(card.form.options.map(o=>o.value),['maintain','forget','取消']);
    assert.ok(await card.answer('forget'));assert.equal(h.intents.length,0);
    assert.deepEqual(h.queries,[{scope,scopeSource:'explicit',topic:'代号'}]);assert.match(h.cards.at(-1).form.text,/是否撤回[\s\S]*蓝鲸/u);
  }
  // A question is answered by the main agent and auto-recall: lookup among the top two never becomes a prompt.
  for(const scores of [{maintain:.84,lookup:.8,forget:.1,none:.1},{lookup:.84,maintain:.8,forget:.1,none:.1}]){
    const classify=createIntentRouter({optionsFor:async()=>({}),classifier:async(_,o)=>{o.onAnalysis({reason:'close_scores',scores,scopeScores});return {action:'ambiguous'};}});
    const h=withTasks({classify});await h.send('项目代号');assert.deepEqual([h.cards,h.intents,h.notices],[[],[],[]]);
  }
});

test('独立待办：主题、候选、确认只能通过卡片继续；普通聊天保留待办，重复点击不重复执行',async()=>{
  const h=withTasks();h.rows.push(row('project','白鹭'));
  await h.send('移除相关记忆');const [topic]=h.cards;
  assert.equal(topic.form.input,true);assert.equal(h.handle.expects(h.s,'主题：验收代号'),false);
  await h.send('主题：验收代号');await h.send('1');assert.deepEqual(h.queries,[]);
  for(const value of ['', 'api_key=demo', 'a\nb', {},'a'.repeat(121)])assert.equal(await topic.answer(value),false);
  assert.ok(await topic.answer('验收代号'));const select=h.cards.at(-1);
  assert.deepEqual(h.queries,[{topic:'验收代号',scope:'project',scopeSource:'default'}]);
  assert.match(select.form.options[1].label,/白鹭/u);assert.equal(await select.answer('3'),false);
  assert.ok(await select.answer('2'));const confirm=h.cards.at(-1);
  h.rows[1].version++;await h.send('对');assert.deepEqual(h.retired,[]);
  assert.deepEqual(h.notices,[]);assert.deepEqual(h.cards.map(c=>[c.session,c.mid]),Array(3).fill([h.s,'m1']));
  assert.deepEqual(await Promise.all([confirm.answer('对'),confirm.answer('对')]),[true,false]);
  assert.equal(h.retired.length,1);assert.equal(h.retired[0][1].version,3);assert.equal(h.retired[0][2],'m1');
  assert.deepEqual(h.calls.map(c=>c.text),['移除相关记忆','主题：验收代号','1','对']);
});

test('独立任务：范围或全局确认后，保存以原消息为证据并回执，不依赖最新消息',async()=>{
  for(const action of ['maintain','confirm-global-maintenance']) {
    const input='记忆项目代号',h=withTasks({classify:({text})=>text!==input?none:action.startsWith('confirm')?{action}:{action:'scope-clarify',intent:action,topic:'项目代号'}});
    const event=h.event(input);await h.handle(h.s,event,input,(...args)=>h.intents.push(args));
    const [card]=h.cards;await h.send('系统');await h.send('对');assert.deepEqual(h.intents,[]);
    assert.ok(await card.answer(action.startsWith('confirm')?'对':'系统'));const [[result,origin]]=h.intents;
    assert.equal(result.action,action.startsWith('confirm')?'maintain':action);assert.equal(result.scope,'system');
    assert.equal(origin.event,event);assert.equal(origin.text,input);assert.equal(origin.replyId,'m1');
    assert.equal(origin.fromTask,true);assert.ok(origin.isCurrent());assert.equal(await card.answer('对'),false);
  }
});

test('独立任务：覆盖、过期、换绑、会话对象被替换、退出、隐私清空后，旧回调均失效',async()=>{
  for(const stop of ['replace','expire','rebind','replace-session','abort','privacy','cancel']) {
    let live,channel=Symbol();const h=withTasks({eligible:s=>s===live,channelOf:()=>channel});live=h.s;
    await h.send('忘掉验收代号');const [old]=h.cards;
    if(stop==='replace')await h.send('忘掉验收代号');else if(stop==='expire')h.expire();else if(stop==='rebind')channel=Symbol();
    else if(stop==='replace-session')live=session();else if(stop==='abort')h.controller.abort();
    else if(stop==='privacy')await h.handle(h.s,h.event('不要记住这个'), '');else assert.ok(await old.answer('取消'));
    assert.equal(await old.answer('对'),false,stop);assert.deepEqual(h.retired,[],stop);
    if(stop==='replace'){assert.ok(await h.cards[1].answer('对'));assert.equal(h.retired[0][2],'m2')}
  }
});

test('独立任务：发布失败或尚未完成，按钮无权操作；不会退回文本对话',async()=>{
  let answer,rejectTask,started;const publishing=new Promise(resolve=>{started=resolve});
  const h=fixture({taskUI:(_s,_id,_form,cb)=>{answer=cb;started();return new Promise((_,reject)=>{rejectTask=reject})}});
  const pending=h.send('忘掉验收代号');await publishing;assert.equal(await answer('对'),false);
  rejectTask(Error('task unavailable'));await assert.rejects(pending,/task unavailable/u);
  assert.equal(await answer('对'),false);assert.equal(h.handle.expects(h.s,'对'),false);await h.send('对');assert.deepEqual([h.retired,h.notices],[[],[]]);
});

test('范围卡写明要保存的原话或要撤回的主题，按钮说明各范围；查询永远不问范围',async()=>{
  const long='以后'+'很长的约定'.repeat(40);
  const cases=[[{action:'scope-clarify',intent:'maintain',scopeSource:'uncertain'},'以后发布前都要跑测试',/^要把下面这句话保存为记忆，请选择范围：\n「以后发布前都要跑测试」$/u],
    [{action:'scope-clarify',intent:'forget',scopeSource:'uncertain',topic:'验收代号'},'忘掉验收代号',/^要撤回关于「验收代号」的记忆，请选择范围：$/u],
    [{action:'scope-clarify',intent:'forget',scopeSource:'uncertain'},'把那条约定撤回',/^要撤回与下面这句话相关的记忆，请选择范围：\n「把那条约定撤回」$/u],
    [{action:'scope-clarify',intent:'maintain',scopeSource:'uncertain'},long,/…」$/u]];
  for(const [result,text,pattern] of cases){
    const h=withTasks({classify:()=>result});await h.send(text);const [card]=h.cards;
    assert.match(card.form.text,pattern);
    assert.deepEqual(card.form.options.map(o=>o.value),['会话','项目','系统','取消']);
    assert.match(card.form.options[0].label,/仅本次对话/u);assert.match(card.form.options[2].label,/所有项目/u);
  }
  const h=withTasks({classify:()=>cases[0][0]});await h.send('以后发布前都要跑测试');
  assert.ok(await h.cards[0].answer('项目'));assert.deepEqual(h.intents[0][0],{action:'maintain',scope:'project',scopeSource:'confirmed'});
  const silent=withTasks({classify:()=>({action:'scope-clarify',intent:'lookup',scopeSource:'uncertain'})});await silent.send('之前定过什么');assert.deepEqual([silent.cards,silent.notices,silent.intents],[[],[],[]]);
});

test('拒绝不确定的保存提示后，冷却期内同类不确定提示不再弹出；明确判定和撤回不受影响',async()=>{
  const logs=[];let result={action:'scope-clarify',intent:'maintain',scopeSource:'uncertain'};
  const h=withTasks({classify:()=>result,cooldownMs:5000,onAnalysis:r=>logs.push(r)});
  await h.send('以后发布前都要跑测试');assert.equal(h.cards.length,1);assert.equal(h.cards[0].form.expiresInMs,1000);
  assert.ok(await h.cards[0].answer('取消'));
  for(const r of [{action:'scope-clarify',intent:'maintain',scopeSource:'uncertain'},{action:'confirm-maintenance'},{action:'confirm-global-maintenance'},{action:'clarify-action',choices:['maintain','forget'],topic:'代号'}]){
    result=r;await h.send('以后提交前都要格式化 代号');
  }
  assert.equal(h.cards.length,1,'no new uncertain prompt while cooling down');
  assert.equal(logs.filter(l=>l.outcome==='suppressed').length,4);
  result={action:'scope-clarify',intent:'forget',scopeSource:'uncertain',topic:'验收代号'};await h.send('把那条约定撤回');assert.equal(h.cards.length,2,'withdrawal still asks');
  result={action:'maintain',scope:'project',scopeSource:'default'};await h.send('以后统一用 pnpm');assert.equal(h.intents.at(-1)[0].action,'maintain');
  h.expire();h.expire();h.expire();h.expire();h.expire();
  result={action:'scope-clarify',intent:'maintain',scopeSource:'uncertain'};await h.send('以后发布前都要跑测试');assert.equal(h.cards.length,3,'asks again after the cooldown');
});
