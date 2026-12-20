import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateIntent,intentCases} from './intent-zh.js';

test('Chinese intent evaluation sends only synthetic inputs, never labels or IDs',async()=>{
  const inputs=[];
  const report=await evaluateIntent(async input=>{inputs.push(input);return {action:'none'};});
  assert.equal(new Set(report.rows.map(r=>r.id)).size,intentCases.length);
  assert.equal(inputs.filter(x=>x.text==='可以').length,4);
  for(const input of inputs)assert.deepEqual(Object.keys(input),['text','previous','activeMemos']);
  assert.equal(report.precision,null);assert.equal(report.recall,0);
  assert.ok(!JSON.stringify(report).includes('文档'));
});

test('candidate detection separates scope, actual misroutes and transport failures',async()=>{
  const responses=[{action:'confirm-maintenance',scope:'project'},{action:'maintain',scope:'system'},
    {action:'none'},{action:'maintain',scope:'project'},{action:'unavailable'},{action:'lookup'}];
  const report=await evaluateIntent(async()=>responses.shift(),['project','session','project','no-store','project','lookup'].map((s,i)=>[String(i),'例',s]));
  assert.deepEqual({...report,rows:[]},{total:6,passed:2,unavailable:1,wrongScope:1,tp:2,fp:1,fn:1,precision:2/3,recall:2/3,rows:[]});
});
