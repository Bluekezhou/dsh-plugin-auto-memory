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
  assert.deepEqual(await route({text:'不要记住我的家乡'}),{action:'none'});assert.equal(calls,5);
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
});
