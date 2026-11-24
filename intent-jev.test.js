import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import test from 'node:test';
import {classifyMemoryIntent,intentTimeoutMs,isNoStoreRequest,mayNeedMemoryIntent} from './intent-jev.js';

const ids=['maintain','forget','lookup','none'], scopes=['session','project','system','unspecified'];
const axis=(labels,id,top=.95)=>Object.fromEntries(labels.map(k=>[k,k===id?top:.06]));
const values=(a,s)=>({...a,...Object.fromEntries(Object.entries(s).map(([k,p])=>['scope_'+k,p]))});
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

test('all eligible text, including code tasks, meta speech and unseen phrasing, gets one eight-question POST; no history or topic', async t=>{
  const samples=[['以后报数都写成大写','maintain'],['刚才那条不算了','forget'],['代号？','lookup'],['继续','none'],['打开项目日志','none'],['如果我说忘掉白桦，你会删吗？','none'],['另起一行\n这是普通消息','none'],['“记住这句话”','none'],['这个需要优化相关代码或任务提示词','none'],['甲'.repeat(2100),'none']];
  const ss=axis(scopes,'unspecified');let aa;
  const {requests,options}=await endpoint(t,(_b,res)=>res.end(JSON.stringify(answers(values(aa,ss)))));
  for(const [txt,action] of samples){
    const text='【来自飞书】\n\n'+txt; aa=axis(ids,action);let metrics;
    assert.equal(mayNeedMemoryIntent(text),true,text);
    const decision=await classifyMemoryIntent(text,{...options,history:'NOT SENT',topic:'私密主题',onAnalysis:m=>{metrics=m;}});
    assert.deepEqual(decision,action==='none'?{action}:{action,scope:'project',scopeSource:'default'});
    assert.deepEqual(metrics,{...decision,policy:'intent-v2',scores:aa,scopeScores:ss,reason:'accepted',elapsedMs:metrics.elapsedMs});
    assert.ok(metrics.elapsedMs>=0);
    const {body,path,method,auth}=requests.at(-1);assert.equal(path,'/v1/systemone');assert.equal(method,'POST');assert.equal(auth,'Bearer fixture-only');
    assert.equal(body.model,'test-jev');assert.deepEqual(body.state,{user_message:txt});assert.deepEqual(Object.keys(body.questions),[...ids,...scopes.map(k=>'scope_'+k)]);
    for(const q of Object.values(body.questions)){assert.equal(q.type,'noul');assert.deepEqual(Object.keys(q.criteria),['true','false']);}
  }
  assert.equal(requests.length,samples.length);
});

test('privacy, complete-input isSafe, empty payload and prospective no-store prevent egress',async t=>{
  const {requests,options}=await endpoint(t,(_b,r)=>r.end());
  for(const txt of [undefined,'','【来自飞书】\n\n','记住项目代号\nａｐｉ＿ｋｅｙ＝demo','请记住我的私密约定','甲'.repeat(16001),
    '不要记住我的家乡','请别记下我的住址。','不用记录这个信息','不要把这个写入长期记忆。','我来自白桦镇，这条请不要保存。',
    '【来自飞书】\n\n别记我的家乡。','Don’t remember my hometown.','Please do not store this.','之前那个代号不用记了；另外不要记住我的家乡。']){
    let m;assert.equal(mayNeedMemoryIntent(txt),false);assert.deepEqual(await classifyMemoryIntent(txt,{...options,onAnalysis:v=>{m=v;}}),{action:'none'});
    assert.equal(m.reason,'local_skip');assert.ok(!('scores' in m));
  }
  assert.equal(requests.length,0);
  for(const text of ['分别记录这两个约定。','不要忘记之前的约定。','之前那个项目代号不用记了。','火车站那条不用再记了']) assert.equal(isNoStoreRequest(text),false,text);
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
      assert.deepEqual(result,scope?{action,scope,scopeSource}:{action:'scope-clarify',intent:action,scopeSource:'uncertain'});
      assert.equal(m.reason,scope?'accepted':'ambiguous_scope');assert.deepEqual(m.scopeScores,ss);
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
