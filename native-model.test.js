import test from 'node:test';
import assert from 'node:assert/strict';
import { captureModel } from './engine.js';

const text = '我们用 pnpm 维护锁文件。';
const rows = [{text,tags:['依赖管理']}];
function route(kind, calls) {
  return { async *stream(req) {
    calls.push(req); yield {type:'reasoning-delta',text:'not part of the reply'};
    const json = JSON.stringify(rows);
    yield {type:'text-delta',text:json.slice(0,8)}; yield {type:'text-delta',text:json.slice(8)};
    if (kind) yield {type:'finish',reason:{kind}};
  } };
}
test('tag with the selected DSH provider and model; no duplicate credentials', async () => {
  const calls=[]; const hits=await captureModel(text,{provider:'my-provider',model:'test-model',llm:route('stop',calls)});
  assert.deepEqual(hits,rows); assert.equal(calls.length,1);
  const [req]=calls; assert.equal(req.provider,'my-provider'); assert.equal(req.model,'test-model');
  assert.equal(req.messages[0].content[0].text,text); assert(req.system.includes('JSON')); assert(!('apiKey' in req));
});
test('discard incomplete text and never send sensitive input to the native route',async()=>{
  const calls=[]; for (const kind of ['error','aborted','max-tokens',null]) assert.deepEqual(await captureModel(text,{provider:'p',model:'m',llm:route(kind,calls)}),[]);
  assert.deepEqual(await captureModel('API key: do-not-transmit',{provider:'p',model:'m',llm:route('stop',calls)}),[]);assert.equal(calls.length,4);
});
