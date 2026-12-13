import test from 'node:test';
import assert from 'node:assert/strict';
import {createIntentRouter} from './intent-route.js';

test('scope/action come only from classifier; local topic serves retrieval only',async()=>{
  let result, metrics={}, calls=0;const logs=[];
  const route=createIntentRouter({optionsFor:async()=>({}),analysis:r=>logs.push(r),classifier:async(text,opts)=>{
    assert.equal('topic' in opts,false);calls++;opts.onAnalysis(metrics);return result;
  }});
  const text='本会话查一下项目代号';
  for(const r of [{action:'maintain',scope:'system',scopeSource:'explicit'},{action:'lookup',scope:'project',scopeSource:'default'},{action:'forget',scope:'session',scopeSource:'explicit'},{action:'scope-clarify',intent:'maintain',scopeSource:'uncertain'}]){
    result=r;assert.deepEqual(await route({text,mid:'m'}),{...r,topic:'代号'});
    assert.equal(logs.at(-1).policy,'intent-v2');assert.ok(!JSON.stringify(logs.at(-1)).includes('项目代号'));
  }
  result={action:'none'};assert.deepEqual(await route({text:'记住：我的长期约定',topic:'项目代号'}),result);assert.equal(calls,5);
  result={action:'no-store'};assert.deepEqual(await route({text:'不要记住我的家乡'}),result);assert.equal(calls,6,'opt-out is judged by JEV');
  assert.deepEqual(await route({text:'api_key=demo'}),{action:'none'});assert.equal(calls,6,'credential values never leave');
});

test('the preceding assistant reply is forwarded to the classifier only as context',async()=>{
  const seen=[];const route=createIntentRouter({optionsFor:async()=>({}),classifier:async(_t,o)=>{seen.push(o.previous);return {action:'none'};}});
  await route({text:'就按 B 来',previous:'方案 B 用 pnpm'});await route({text:'继续'});
  assert.deepEqual(seen,['方案 B 用 pnpm',undefined]);
});

test('automatic maintenance forwards context but never inherits a topic or opens a confirmation',async()=>{
  const seen=[],logs=[],activeMemos=['代号白桦'];
  const auto={action:'maintain',scope:'session',scopeSource:'default',autoMemo:true};
  let result=auto;
  const route=createIntentRouter({optionsFor:async()=>({}),analysis:r=>logs.push(r),classifier:async(_,o)=>{seen.push(o);return result;}});
  const input={text:'取消之前的代号',topic:'其他主题',activeMemos};
  assert.deepEqual(await route(input),auto);assert.deepEqual(seen[0].activeMemos,activeMemos);
  assert.equal(logs[0].autoMemo,true);assert.doesNotMatch(JSON.stringify(logs),/白桦|代号/);
  for(const fields of [{action:'forget'},{action:'ambiguous'},{action:'scope-clarify'},{scope:'project'}]){
    result={...auto,...fields};assert.deepEqual(await route(input),{action:'none'});
  }
  result=auto;assert.deepEqual(await route({...input,addressed:true}),{action:'none'});assert.equal(seen.at(-1).activeMemos,undefined);
});

test('a probable durable statement becomes a save prompt in any resolved tier',async()=>{
  let metrics;const route=createIntentRouter({optionsFor:async()=>({}),classifier:async(_,o)=>{o.onAnalysis(metrics);return {action:'ambiguous'};}});
  const scores={maintain:.66,forget:.03,lookup:.12,none:.35};
  for(const [scopeScores,tier] of [[{session:.02,project:.05,system:.04,unspecified:.92},{scope:'project',scopeSource:'default'}],[{session:.90,project:.05,system:.04,unspecified:.10},{scope:'session',scopeSource:'explicit'}],[{session:.40,project:.42,system:.20,unspecified:.45},{}]]){
    metrics={scores,scopeScores,reason:'below_threshold'};
    assert.deepEqual(await route({text:'以后发布前都要跑测试'}),{action:'confirm-maintenance',...tier});
  }
  metrics={scores:{...scores,none:.70},scopeScores:{session:.02,project:.05,system:.04,unspecified:.92},reason:'close_scores'};
  assert.deepEqual(await route({text:'以后发布前都要跑测试'}),{action:'none'});
});

test('prefer only grounded topics; never treat project as part of the codename keyword',async()=>{
  let topic='青杉'; const route=createIntentRouter({optionsFor:async()=>({}),classifier:async()=>({action:'forget',scope:'project',scopeSource:'explicit',topic})});
  const text='取消项目代号青杉'; assert.equal((await route({text})).topic,'青杉');
  topic='白桦';assert.equal((await route({text})).topic,'代号');assert.equal((await route({text,topic:'白桦'})).topic,'白桦');
});

test('an uncertain action is not an accepted write, with or without a strong scope',async()=>{
  let metrics;const route=createIntentRouter({optionsFor:async()=>({}),classifier:async(_,o)=>{o.onAnalysis(metrics);return {action:'ambiguous'};}});
  metrics={scores:{maintain:.85,forget:.82,lookup:.3,none:.2},reason:'close_scores'};
  assert.deepEqual(await route({text:'项目代号'}),{action:'clarify-action',choices:['maintain','forget'],topic:'代号'});
  metrics.scores.none=.84;assert.deepEqual(await route({text:'记下项目代号'}),{action:'none'});
  // A question among the top two is answered by the main agent, never offered as a prompt.
  for(const scores of [{maintain:.85,forget:.3,lookup:.82,none:.2},{maintain:.82,forget:.3,lookup:.85,none:.2}]){
    metrics={scores,reason:'close_scores'};assert.deepEqual(await route({text:'项目代号'}),{action:'none'});
  }
});
