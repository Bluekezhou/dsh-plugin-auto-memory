// Explicit live smoke check; no real conversation or stored facts are read.
// Supply DSH_JEV_TEST_OPTIONS as JSON {baseUrl,apiKey,model}. Not run by npm test.
import assert from 'node:assert/strict';
import {createIntentRouter} from './intent-route.js';
const opts=JSON.parse(process.env.DSH_JEV_TEST_OPTIONS??'null');
if(!opts?.apiKey||!opts.baseUrl||!opts.model)throw Error('Set DSH_JEV_TEST_OPTIONS with the chosen JEV route.');
const cases=[
  ['ordinary','可以','我来调整插件里的记忆整理流程，再跑测试。现在开始吗？',['none']],
  ['explicit-memory','可以','要把「本项目发布前必须跑测试」保存成项目记忆吗？',['maintain','scope-clarify']],
  ['direct-rule','本项目以后每次发布都要先跑测试。','要开始修改代码吗？',['maintain','scope-clarify','confirm-maintenance']],
  ['ordinary-question','为什么这个流程会发两次请求？','要开始修改代码吗？',['none']],
];
const route=createIntentRouter({optionsFor:()=>opts});
for(const [name,text,previous,expected] of cases){const r=await route({text,previous});console.log(`${name}: ${r.action}`);assert.ok(expected.includes(r.action),`${name}: expected ${expected.join('/')}`);}
