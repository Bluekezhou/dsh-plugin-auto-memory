import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import test from 'node:test';
import {classifyMemoryIntent,intentTimeoutMs,mayNeedMemoryIntent} from './intent-jev.js';

const ids=['maintain','forget','lookup','none'], scopes=['session','project','system','unspecified'];
const axis=(labels,id,top=.95)=>Object.fromEntries(labels.map(k=>[k,k===id?top:.06]));
const guards=['private','no_store'], quiet={private:.03,no_store:.02};
const explicit={explicit_memory:.97,auto_memo:.02};
const values=(a,s,g=quiet)=>({...explicit,dependent_assent:.01,memory_offer:.01,...a,...Object.fromEntries(Object.entries(s).map(([k,p])=>['scope_'+k,p])),...Object.fromEntries(Object.entries(g).map(([k,p])=>['guard_'+k,p]))});
const answers=v=>({answers:Object.fromEntries(Object.entries(v).map(([id,noul])=>[id,{type:'noul',noul}]))});
async function endpoint(t,reply){
  const requests=[];
  const server=createServer(async(req,res)=>{
    const chunks=[]; for await(const b of req) chunks.push(b);
    const body=JSON.parse(Buffer.concat(chunks)); requests.push({body,path:req.url,method:req.method,auth:req.headers.authorization});
    reply(body,res);
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>new Promise(done=>{server.close(done);server.closeAllConnections();}));
  return {requests,options:{baseUrl:`http://127.0.0.1:${server.address().port}/v1`,apiKey:'fixture-only',model:'test-jev'}};
}

test('all eligible text, including code, URLs, privacy words, opt-outs and unseen phrasing, gets one fourteen-question POST; no history or topic', async t=>{
  const samples=[['以后报数都写成大写','maintain'],['以后用 `pnpm install`，文档见 https://example.test/x','maintain'],['请记住我的私密约定','maintain'],['不要记住我的家乡','none'],['刚才那条不算了','forget'],['代号？','lookup'],['继续','none'],['打开项目日志','none'],['如果我说忘掉白桦，你会删吗？','none'],['另起一行\n这是普通消息','none'],['“记住这句话”','none'],['这个需要优化相关代码或任务提示词','none'],['甲'.repeat(2100),'none']];
  const ss=axis(scopes,'unspecified');let aa;
  const {requests,options}=await endpoint(t,(_b,res)=>res.end(JSON.stringify(answers(values(aa,ss)))));
  for(const [txt,action] of samples){
    const text='【来自飞书】\n\n'+txt; aa=axis(ids,action);let metrics;
    assert.equal(mayNeedMemoryIntent(text),true,text);
    const decision=await classifyMemoryIntent(text,{...options,history:'NOT SENT',topic:'私密主题',onAnalysis:m=>{metrics=m;}});
    assert.deepEqual(decision,action==='none'?{action}:{action,scope:'project',scopeSource:'default'});
    assert.deepEqual(metrics,{...decision,policy:'intent-v2',scores:aa,scopeScores:ss,guardScores:quiet,memoScores:explicit,assentScores:{dependent_assent:.01,memory_offer:.01},reason:'accepted',elapsedMs:metrics.elapsedMs});
    assert.ok(metrics.elapsedMs>=0);
    const {body,path,method,auth}=requests.at(-1);assert.equal(path,'/v1/systemone');assert.equal(method,'POST');assert.equal(auth,'Bearer fixture-only');
    assert.equal(body.model,'test-jev');assert.deepEqual(body.state,{user_message:txt});assert.deepEqual(Object.keys(body.questions),[...ids,...scopes.map(k=>'scope_'+k),'dependent_assent','memory_offer',...guards.map(k=>'guard_'+k),...Object.keys(explicit)]);
    for(const q of Object.values(body.questions)){assert.equal(q.type,'noul');assert.deepEqual(Object.keys(q.criteria),['true','false']);}
  }
  assert.equal(requests.length,samples.length);
});

test('implicit working agreements and cancellations can only request session maintenance, never withdrawal or clarification',async t=>{
  let v; const {requests,options}=await endpoint(t,(_,r)=>r.end(JSON.stringify(answers(v))));
  const auto={action:'maintain',scope:'session',scopeSource:'default',autoMemo:true};
  const activeMemos=['只读审查','api_key=demo',null,'','x'.repeat(401)];
  const classify=(text,extra={})=>{
    v={...values(axis(ids,'maintain'),axis(scopes,'system')),explicit_memory:.02,auto_memo:.96,...extra};
    return classifyMemoryIntent(text,{...options,activeMemos});
  };
  for(const text of ['本会话你负责文档，只审不改','我们的目标是离线运行','我喜欢简短结论','以后改用 B'])
    assert.deepEqual(await classify(text),auto);
  assert.deepEqual(await classify('取消只读限制',{forget:.97,maintain:.2}),auto);
  assert.deepEqual(requests.at(-1).body.state,{user_message:'取消只读限制',active_memos:['只读审查']});
  assert.deepEqual(await classify('进展如何？',{auto_memo:.79}),{action:'none'});
  assert.deepEqual(await classify('继续跑测试',{none:.95}),{action:'none'});
  assert.deepEqual(await classify('查一下',{lookup:.97,maintain:.1}),{action:'lookup',scope:'system',scopeSource:'explicit'});
  assert.deepEqual(await classify('请勿记录',{guard_no_store:.85,forget:.91}),{action:'no-store'});
  assert.deepEqual(await classify('私密信息',{guard_private:.6}),{action:'none'});
  assert.deepEqual(await classify('撤回之前的记忆',{explicit_memory:.96,maintain:.1,forget:.98}),{action:'forget',scope:'system',scopeSource:'explicit'});
  assert.deepEqual(await classify('记住这条',{explicit_memory:.96}),{action:'maintain',scope:'system',scopeSource:'explicit'});
});

test('short assent requires an adopted ongoing proposal, not mere authorization or an active memo',async t=>{
  let v;const {options}=await endpoint(t,(_,r)=>r.end(JSON.stringify(answers(v))));
  const previous='本会话我只审查，不改代码，对吗？';
  const classify=(prior,extra={})=>{
    v={...values(axis(ids,'maintain',.62),axis(scopes,'project')),dependent_assent:.96,explicit_memory:.03,auto_memo:.97,...extra};
    return classifyMemoryIntent('可以',{...options,previous:prior,activeMemos:['只审查']});
  };
  assert.deepEqual(await classify(previous),{action:'maintain',scope:'session',scopeSource:'default',autoMemo:true});
  for(const [prior,extra] of [[undefined],['token=abcdef123'],['可以运行一次测试吗？',{auto_memo:.04}],[previous,{guard_private:.8}],[previous,{memory_offer:.84}],[previous,{dependent_assent:.7}]])
    assert.deepEqual(await classify(prior,extra),{action:'none'});
  assert.deepEqual(await classify('要存为项目记忆吗？',{memory_offer:.96}),{action:'maintain',scope:'project',scopeSource:'explicit'});
});

test('explicit address does not supply an operation, scope, or consent to override safeguards',async t=>{
  let v;const {requests,options}=await endpoint(t,(_b,r)=>r.end(JSON.stringify(answers(v))));
  const op={maintain:'op_save',forget:'op_withdraw',lookup:'op_read_only'};
  const ops=(top,a)=>Object.fromEntries(Object.entries(op).map(([k,id])=>[id,k===a?top:.05]));
  const classify=(text,operation,action='maintain',g=quiet,generic=action)=>{v={...values(axis(ids,generic),axis(scopes,'project'),g),...ops(operation,action)};return classifyMemoryIntent(text,{...options,addressed:true});};
  assert.deepEqual(await classify('发布规则',.15,'maintain',quiet,'none'),{action:'none'});
  for(const a of ['maintain','forget','lookup'])assert.deepEqual(await classify('明确请求',.95,a),{action:a,scope:'project',scopeSource:'explicit'});
  // Live JEV scores an explicit “保存：…” about a workflow rule as none≈.85; the address must still save it.
  assert.deepEqual(await classify('保存：安装插件前先审查源码',.92,'maintain',quiet,'none'),{action:'maintain',scope:'project',scopeSource:'explicit'});
  assert.deepEqual(await classify('禁止记录',.95,'maintain',{private:.01,no_store:.99}),{action:'no-store'});
  assert.deepEqual(await classify('保存个人隐私',.95,'maintain',{private:.99,no_store:.01}),{action:'none'});
  assert.deepEqual(await classify('密码是abc123',.95),{action:'none'});assert.equal(requests.length,7);
  let m;v={...values(axis(ids,'none'),axis(scopes,'unspecified')),op_save:.72,op_withdraw:.03,op_read_only:.59};
  assert.deepEqual(await classifyMemoryIntent('保存：发布前跑测试',{...options,addressed:true,onAnalysis:x=>{m=x;}}),{action:'none'});
  assert.equal(m.addressed,true);assert.equal(m.reason,'close_scores');assert.deepEqual(m.operationScores,{save:.72,withdraw:.03,read_only:.59});
  v={...values(axis(ids,'none'),axis(scopes,'unspecified')),op_save:.05,op_withdraw:.03,op_read_only:.10};
  await classifyMemoryIntent('发布规则',{...options,addressed:true,onAnalysis:x=>{m=x;}});assert.equal(m.reason,'insufficient_signal');
  v={...values(axis(ids,'none'),axis(scopes,'project')),op_save:.70,op_withdraw:.62,op_read_only:.05};
  assert.deepEqual(await classifyMemoryIntent('那个约定不用记了',{...options,addressed:true,onAnalysis:x=>{m=x;}}),{action:'forget',scope:'project',scopeSource:'explicit'});assert.equal(m.reason,'safer_operation');
  v={...values(axis(ids,'none'),axis(scopes,'project')),dependent_assent:.9,op_save:.05,op_withdraw:.03,op_read_only:.05};
  await classifyMemoryIntent('好的',{...options,addressed:true,onAnalysis:x=>{m=x;}});assert.equal(m.reason,'dependent_assent');assert.equal(m.assentScores.dependent_assent,.9);
  // Live 20:07 case: a standing rule given mid-task reads as assent (.88), but @memory already asked to save it.
  v={...values(axis(ids,'none'),axis(scopes,'project')),dependent_assent:.88,op_save:.74,op_withdraw:.03,op_read_only:.07};
  assert.deepEqual(await classifyMemoryIntent('发版没问题就自动往下走，有问题停下来问我',{...options,addressed:true}),{action:'maintain',scope:'project',scopeSource:'explicit'});
  v={...values(axis(ids,'none'),axis(scopes,'project'),{private:.9,no_store:.02}),dependent_assent:.88,op_save:.9,op_withdraw:.03,op_read_only:.07};
  assert.deepEqual(await classifyMemoryIntent('保存我的住址',{...options,addressed:true}),{action:'none'});
  v={...values(axis(ids,'maintain'),axis(scopes,'project')),dependent_assent:.88,memory_offer:.01};
  assert.deepEqual(await classifyMemoryIntent('好的，就这样',options),{action:'none'});
  requests.splice(7);
  assert.ok(requests.every(r=>Object.keys(r.body.questions).length===15 && Object.values(op).every(id=>r.body.questions[id]) && !r.body.questions.explicit_operation));
});

test('addressed operations: a save needs a clear margin, withdrawal and lookup win ties with a write',async()=>{
  const {decideAddressed}=await import('./intent-jev.js');
  const d=(op_save,op_withdraw,op_read_only,lookup=0)=>decideAddressed({op_save,op_withdraw,op_read_only,lookup});
  assert.equal(d(.75,.03,.08,.40),'maintain');
  assert.equal(d(.66,.77,.06,.51),'forget');
  assert.equal(d(.04,.02,.40,.80),'lookup');
  assert.equal(d(.31,.04,.17,.49),'none');
  assert.equal(d(.70,.02,.05,.60),'lookup');
  assert.equal(d(.72,.02,.05,.59),'none');
  assert.equal(d(.72,.65,.05),'forget');
  assert.equal(d(NaN,.9,.9),'none');
});

test('only empty input and credential values stay local',async t=>{
  const {requests,options}=await endpoint(t,(_b,r)=>r.end());
  for(const txt of [undefined,'','【来自飞书】\n\n','记住项目代号\nａｐｉ＿ｋｅｙ＝demo','以后密码是abc123','部署用 ghp_0123456789abcdef','甲'.repeat(16001)]){
    let m;assert.equal(mayNeedMemoryIntent(txt),false);assert.deepEqual(await classifyMemoryIntent(txt,{...options,onAnalysis:v=>{m=v;}}),{action:'none'});
    assert.equal(m.reason,'local_skip');assert.ok(!('scores' in m));
  }
  assert.equal(requests.length,0);
});

test('JEV guards veto writes semantically: prospective opt-out and private data',async t=>{
  let v;const {requests,options}=await endpoint(t,(_b,r)=>r.end(JSON.stringify(answers(v))));
  const ss=axis(scopes,'unspecified');
  const cases=[
    [values(axis(ids,'maintain'),ss,{private:.02,no_store:.92}),{action:'no-store'},'no_store'],
    [values(axis(ids,'forget'),ss,{private:.02,no_store:.80}),{action:'forget',scope:'project',scopeSource:'default'},'accepted'],
    [values(axis(ids,'maintain'),ss,{private:.75,no_store:.02}),{action:'none'},'private'],
    [values({...axis(ids,'maintain',.7),none:.3},ss,{private:.65,no_store:.02}),{action:'none'},'private'],
    [values(axis(ids,'lookup'),ss,{private:.90,no_store:.02}),{action:'lookup',scope:'project',scopeSource:'default'},'accepted'],
    [values(axis(ids,'maintain'),ss,{private:.59,no_store:.69}),{action:'maintain',scope:'project',scopeSource:'default'},'accepted'],
  ];
  for(const [answer,result,reason] of cases){v=answer;let m;
    assert.deepEqual(await classifyMemoryIntent('任意措辞',{...options,onAnalysis:x=>{m=x;}}),result);assert.equal(m.reason,reason);
    assert.deepEqual(m.guardScores,{private:answer.guard_private,no_store:answer.guard_no_store});
  }
  assert.equal(requests.length,cases.length);
});

test('previous assistant reply is sent only as bounded, credential-free context',async t=>{
  const {requests,options}=await endpoint(t,(_b,r)=>r.end(JSON.stringify(answers(values(axis(ids,'maintain'),axis(scopes,'unspecified'))))));
  await classifyMemoryIntent('就按 B 来，后面都这样',{...options,previous:'  方案 A 用 npm；方案 B 用 pnpm。 '});
  assert.deepEqual(requests.at(-1).body.state,{user_message:'就按 B 来，后面都这样',previous_assistant_message:'方案 A 用 npm；方案 B 用 pnpm。'});
  await classifyMemoryIntent('继续',{...options,previous:'界'.repeat(3000)});
  assert.equal(Array.from(requests.at(-1).body.state.previous_assistant_message).length,1500);
  for(const previous of ['token=abcdef123',42,'']){await classifyMemoryIntent('继续',{...options,previous});assert.deepEqual(requests.at(-1).body.state,{user_message:'继续'});}
  const q=requests[0].body.questions.maintain.instructions;
  assert.match(q,/whether or not the user asks to save it/);assert.match(q,/以后发布前都要跑测试/);assert.match(q,/previous_assistant_message/);
});

test('action thresholds and runner-up margins remain independent of scope',async t=>{
  let aa;const ss=axis(scopes,'system');const {options}=await endpoint(t,(_b,r)=>r.end(JSON.stringify(answers(values(aa,ss)))));
  const cases=[[axis(ids,'lookup',.449),'none','insufficient_signal'],[axis(ids,'lookup',.45),'ambiguous','below_threshold']];
  for(const [id,threshold,margin] of [['maintain',.8,.15],['forget',.88,.2],['lookup',.72,.12],['none',.70,.10]]){
    const other=ids.find(k=>k!==id);cases.push([axis(ids,id,threshold-.001),'ambiguous','below_threshold'],[{...axis(ids,id,threshold),[other]:threshold-margin},id,'accepted'],[{...axis(ids,id,threshold),[other]:threshold-margin+.001},'ambiguous','close_scores'],[{...axis(ids,id,threshold),[other]:threshold},'ambiguous','close_scores']);
  }
  for(const [v,action,reason] of cases){aa=v;let rec;const result=await classifyMemoryIntent('不透明的输入',{...options,onAnalysis:m=>{rec=m;}});assert.equal(result.action,action);assert.equal(rec.reason,reason);assert.deepEqual(rec.scores,v);assert.deepEqual(rec.scopeScores,ss);}
});

test('only a decisive unspecified prediction gets default project; plausible system is never downgraded',async t=>{
  let aa,ss;const {options}=await endpoint(t,(_b,r)=>r.end(JSON.stringify(answers(values(aa,ss)))));
  for(const action of ['maintain','forget','lookup']){
    aa=axis(ids,action);
    for(const [v,scope,scopeSource] of [[axis(scopes,'session'),'session','explicit'],[axis(scopes,'project'),'project','explicit'],[{...axis(scopes,'system',.90),project:.70},'system','explicit'],[axis(scopes,'unspecified'),'project','default'],
      [{...axis(scopes,'project'),system:.60}], [{...axis(scopes,'unspecified'),system:.61}], [axis(scopes,'system',.899)], [{...axis(scopes,'system',.95),session:.8}],[axis(scopes,'unspecified',.74)],[{...axis(scopes,'session',.8),project:.66}]]){
      ss=v;let m;const result=await classifyMemoryIntent('相同的一句话',{...options,onAnalysis:x=>{m=x;}});
      // Read-only lookup never asks: an unclear scope falls back to the all-tier default.
      const fallback=action==='lookup'&&!scope;
      assert.deepEqual(result,fallback?{action,scope:'project',scopeSource:'default'}:scope?{action,scope,scopeSource}:{action:'scope-clarify',intent:action,scopeSource:'uncertain'});
      assert.equal(m.reason,scope||fallback?'accepted':'ambiguous_scope');assert.deepEqual(m.scopeScores,ss);
    }
  }
});

test('missing scope answer, protocol failures, cancellation and absent credentials all fail closed',async t=>{
  let reply;const {options,requests}=await endpoint(t,(_b,r)=>reply(r));
  for(const bad of [r=>r.end('garbage'),r=>r.end(JSON.stringify(answers(axis(ids,'maintain')))),r=>r.end(JSON.stringify(answers(values(axis(ids,'lookup'),{...axis(scopes,'project'),system:'0.1'})))),r=>r.writeHead(429).end('remote details'),r=>r.end('x'.repeat(65537))]){
    reply=bad;let m;assert.deepEqual(await classifyMemoryIntent('普通文本',{...options,onAnalysis:x=>{m=x;}}),{action:'unavailable'});
    assert.deepEqual(Object.keys(m).sort(),['action','diagnostic','elapsedMs','policy','reason']);assert.equal(m.reason,'service_unavailable');
    assert.deepEqual(m.diagnostic,{model:'test-jev',host:'127.0.0.1',timeoutMs:intentTimeoutMs(),...(m.diagnostic.httpStatus ? {failure:'http',httpStatus:429} : {failure:'invalid_response'})});
  }
  const before=requests.length;
  for(const [opts,reason] of [[{apiKey:''},'service_unavailable'],[{baseUrl:'http://example.test'},'service_unavailable'],[{signal:AbortSignal.abort()},'aborted']]){
    let m;assert.deepEqual(await classifyMemoryIntent('普通文本',{...options,...opts,onAnalysis:x=>{m=x;}}),{action:'unavailable'});assert.equal(m.reason,reason);
    assert.equal(m.diagnostic.failure,reason==='aborted'?'aborted':'configuration');
  }
  assert.equal(requests.length,before);
  const abort=new AbortController();reply=r=>{r.write('{');abort.abort();};assert.deepEqual(await classifyMemoryIntent('普通文本',{...options,signal:abort.signal}),{action:'unavailable'});
});

test('failed transport identifies network and body deadline, not payload or path',async t=>{
  const old=process.env.DSH_AUTO_MEMORY_INTENT_TIMEOUT_MS;
  process.env.DSH_AUTO_MEMORY_INTENT_TIMEOUT_MS='1000';
  t.after(()=>{if(old===undefined) delete process.env.DSH_AUTO_MEMORY_INTENT_TIMEOUT_MS;else process.env.DSH_AUTO_MEMORY_INTENT_TIMEOUT_MS=old;});
  const get=async options=>{let d;await classifyMemoryIntent('普通文本',{...options,onAnalysis:m=>{d=m.diagnostic;}});return d;};
  const stalled=await endpoint(t,(_,r)=>r.write('{'));
  assert.deepEqual(await get({...stalled.options,model:'provider/jev-paid'}),{failure:'timeout',timeoutMs:intentTimeoutMs(),host:'127.0.0.1',model:'provider/jev-paid'});
  assert.equal(stalled.requests.length,1);
  const reset=await endpoint(t,(_,r)=>r.destroy());
  assert.deepEqual(await get({...reset.options,baseUrl:reset.options.baseUrl+'/private-path',model:'sk-secret-example'}),{failure:'network',timeoutMs:intentTimeoutMs(),host:'127.0.0.1'});
  assert.deepEqual(await get({apiKey:'',baseUrl:'https://sk-secret-example.test/never-log',model:'x'.repeat(120)}),{failure:'configuration',timeoutMs:intentTimeoutMs()});
});

test('HTTP 204 with a null body is an invalid response, not a network error',async t=>{
  const {options}=await endpoint(t,(_,r)=>r.writeHead(204).end());
  let metrics;
  assert.deepEqual(await classifyMemoryIntent('普通文本',{...options,onAnalysis:m=>{metrics=m;}}),{action:'unavailable'});
  assert.deepEqual(metrics.diagnostic,{failure:'invalid_response',model:'test-jev',host:'127.0.0.1',timeoutMs:intentTimeoutMs()});
});

test('classification budget accepts only integer milliseconds within bounds',()=>{
  for (const s of ['', '999','30001','6000.5','1e3','-1000','6000ms',' 1000','1000\n']) assert.equal(intentTimeoutMs(s),6000,s);
  for (const s of ['1000','30000','4567']) assert.equal(intentTimeoutMs(s),Number(s));
});

const uncertain = {...values(axis(ids,'maintain',.68),axis(scopes,'unspecified')), explicit_memory:.08, auto_memo:.6};
const correction = {standing:.32, correction:.94, project:.96, unsafe:.04, guard_private:.03, guard_no_store:.03};
test('review is separately budgeted, shares no prior context and only offers a project confirmation',async t=>{
  let first=uncertain, second=correction, reservations=0, metrics;
  const {requests,options}=await endpoint(t,(body,res)=>res.end(JSON.stringify(answers(body.questions.correction ? second : first))));
  const text='不是这样，这个站点以后都从目录生成索引。';
  const classify=()=>classifyMemoryIntent(text,{...options,previous:'只用于首轮',activeMemos:['会话备忘'],
    reserveReview:async()=>{reservations++;return true;},onAnalysis:m=>{metrics=m;}});
  const prompt={action:'confirm-maintenance',scope:'project',scopeSource:'default'};
  assert.deepEqual(await classify(),prompt);
  assert.equal(requests.length,2);assert.equal(reservations,1);assert.equal(metrics.calls,2);
  assert.deepEqual(requests[1].body.state,{user_message:text});
  assert.doesNotMatch(JSON.stringify(metrics),/索引|首轮|备忘/u);
  first={...uncertain,scope_unspecified:.1,scope_project:.93,maintain:.85,auto_memo:.1};
  second={...correction,standing:.93,correction:.12};
  assert.deepEqual(await classify(),{...prompt,scopeSource:'explicit'});
  first={...first,maintain:.95};
  assert.deepEqual(await classify(),{action:'maintain',scope:'project',scopeSource:'explicit',autoProject:true});
  assert.equal(reservations,2);assert.equal(requests.length,5);
});

test('private, opt-out, ambiguous action, assent, withdrawal and conflicting tiers never enter a second request',async t=>{
  let first, reservations=0;
  const {requests,options}=await endpoint(t,(_,res)=>res.end(JSON.stringify(answers(first))));
  const classify=text=>classifyMemoryIntent(text,{...options,reserveReview:()=>{reservations++;return true;}});
  for(const patch of [{guard_private:.61},{guard_no_store:.75},{forget:.48},{lookup:.49},{none:.65},{maintain:.54},
      {dependent_assent:.58},{explicit_memory:.52},{scope_session:.64},{scope_system:.42},{memory_offer:.7}]){
    first={...uncertain,...patch};
    assert.ok(['none','no-store'].includes((await classify('示例')).action));
  }
  assert.equal(reservations,0);
  const n=requests.length;
  assert.deepEqual(await classify('密码：示例'),{action:'none'});assert.equal(requests.length,n);
});

test('review fails closed on absent/denied budget, cancellation, weak second signal, privacy or malformed reply',async t=>{
  let second=correction, metrics;
  const {requests,options}=await endpoint(t,(body,res)=>res.end(JSON.stringify(answers(body.questions.correction ? second : uncertain))));
  const classify=(reserveReview,signal)=>classifyMemoryIntent('调整手册模板',{...options,reserveReview,signal,onAnalysis:m=>{metrics=m;}});
  for (const reserve of [undefined,()=>false,()=>1,async()=>undefined]) assert.deepEqual(await classify(reserve),{action:'none'});
  const controller=new AbortController();
  assert.deepEqual(await classify(()=>{controller.abort();return true;},controller.signal),{action:'none'});
  assert.equal(requests.length,5);
  for(const patch of [{project:.89},{unsafe:.2},{correction:.89},{guard_private:.71},{guard_no_store:.91}]){
    second={...correction,...patch};
    assert.deepEqual(await classify(()=>true),{action:patch.guard_no_store?'no-store':'none'});
    if (patch.guard_private) {assert.equal(metrics.reason,'private');assert.equal(metrics.guardScores.private,patch.guard_private);}
    if (patch.guard_no_store) assert.equal(metrics.guardScores.no_store,patch.guard_no_store);
  }
  second={};assert.deepEqual(await classify(()=>true),{action:'unavailable'});
  assert.equal(requests.length,17);
});

test('assent needs a present, unequivocally affirmed offer; privacy and opt-out veto ambiguous and decisive saves',async t=>{
  let answer;const {options}=await endpoint(t,(_b,r)=>r.end(JSON.stringify(answers(answer))));
  const prior='要把这条项目约定存为记忆吗？';
  for(const [previous,offer,guards,want] of [[prior,.84,quiet,'none'],[undefined,.99,quiet,'none'],[prior,.95,{private:.75,no_store:.02},'none'],[prior,.95,{private:.01,no_store:.9},'no-store'],[prior,.95,quiet,'maintain']]){
    answer={...values(axis(ids,'maintain'),axis(scopes,'project'),guards),dependent_assent:.98,memory_offer:offer};
    assert.equal((await classifyMemoryIntent('可以',{...options,previous})).action,want);
  }
});
