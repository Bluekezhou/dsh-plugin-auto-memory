import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { captureModel, tagCompletion } from './engine.js';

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

const transcript = [
  { role: 'user', content: 'request' }, { role: 'assistant', content: 'list' },
  { role: 'user', content: 'observation' },
];
const nativeOptions = { provider: 'p', model: 'm' };
const stop = { type: 'finish', reason: { kind: 'stop' } };
const delta = text => ({ type: 'text-delta', text });
const failure = code => ({ type: 'finish', reason: { kind: 'error', failure: { code, message: 'private detail' } } });

test('multi-turn request uses identified assistant history but identity-free user inputs', async () => {
  const calls = [], codes = [];
  await tagCompletion('instructions', transcript, { ...nativeOptions, llm: route('stop', calls), onFailure: c => codes.push(c) });
  assert.deepEqual(codes, []);
  const { messages } = calls[0];
  assert.deepEqual(messages.map(m => m.role), ['user', 'assistant', 'user']);
  assert.deepEqual(messages.map(m => m.content[0].text), transcript.map(m => m.content));
  assert.equal('source' in messages[0], false);
  assert.equal('id' in messages[2], false);
  assert.match(messages[1].id, /^[a-f0-9-]{36}$/);
  assert.deepEqual(messages[1].source, { kind: 'model', provider: 'p', model: 'm' });
});

test('native failures return undefined and notify exactly once with a fixed code only', async () => {
  for (const [expected, chunks] of [
    ['timeout', [failure('TIMEOUT')]], ['empty-output', [failure('EMPTY_RESPONSE')]],
    ['truncated', [failure('STREAM_CLOSED')]], ['transport', [failure('raw private detail')]],
    ['transport', [new Error('private exception')]], ['truncated', [delta('partial')]],
    ['truncated', [delta('界'.repeat(45000)), stop]], ['empty-output', [delta(' \n'), stop]],
    ['truncated', [{ type: 'finish', reason: { kind: 'max-tokens' } }]],
  ]) {
    const calls = [];
    const llm = { async *stream() { for (const c of chunks) { if (c instanceof Error) throw c; yield c; } } };
    assert.equal(await tagCompletion('private system', transcript, { ...nativeOptions, llm,
      onFailure: async (...args) => { calls.push(args); throw new Error('observer failed'); },
    }), undefined);
    assert.deepEqual(calls, [[expected]]);
  }
  const calls = [];
  await tagCompletion('private', transcript, { ...nativeOptions, signal: AbortSignal.abort(new DOMException('private', 'TimeoutError')), onFailure: (...args) => calls.push(args) });
  assert.deepEqual(calls, [['timeout']]);
});

test('legacy HTTP diagnostics do not expose error bodies, partial replies or credentials', async t => {
  const http = { model: 'm', baseUrl: 'http://localhost', apiKey: 'private' };
  const fetch = t.mock.method(globalThis, 'fetch');
  for (const [response, expected] of [
    [new Response('private error body', { status: 401 }), 'transport'],
    [new Response('private error body', { status: 504 }), 'timeout'],
    [new Response('invalid private body'), 'transport'],
    [Response.json({ choices: [{ message: { content: '  ' } }] }), 'empty-output'],
    [Response.json({ choices: [{ message: { content: 'partial' }, finish_reason: 'length' }] }), 'truncated'],
    [new Response('界'.repeat(45000)), 'truncated'],
    [Response.json({ choices: [{ message: { content: 'done' } }] }), null], // pre-picker servers may omit finish_reason
  ]) {
    fetch.mock.mockImplementation(async () => response);
    const calls = [];
    const text = await tagCompletion('private', transcript, { ...http, onFailure: (...args) => calls.push(args) });
    assert.equal(text, expected ? undefined : 'done');
    assert.deepEqual(calls, expected ? [[expected]] : []);
  }
});

test('installed DeepSeek adapter serializes assistant history and consumes a complete Messages stream', { skip: !process.env.DSH_INSTALL_DIR }, async t => {
  const require = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
  const { DeepSeekAdapter } = require('@deepseek-ai/dsh-llm-deepseek');
  const llm = new DeepSeekAdapter({
    // 0.3 reads filePolicy even when the transcript has no attachments.
    options: () => ({ models: [], defaults: {}, baseURL: 'http://localhost', streamIdleTimeoutMs: 5000, filePolicy: { uploadConcurrency: 1 } }),
    resolveAuth: () => ({ headers: {} }), resolveUserId: () => 'fixture',
    prepareExtensions: () => ({ fields: {}, accept() {} }),
  });
  const events = [
    { type: 'message_start', message: { usage: {} } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'done' } },
    { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
    { type: 'message_stop' },
  ];
  const wire = [];
  t.mock.method(globalThis, 'fetch', async (_url, req) => {
    wire.push(JSON.parse(req.body));
    return new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join(''));
  });
  const oldHistory = transcript.map(({ role, content: text }) => ({ role, content: [{ type: 'text', text }] }));
  await assert.rejects(Array.fromAsync(llm.stream({ ...nativeOptions, messages: oldHistory })),
    error => error.cause instanceof TypeError);
  assert.equal(wire.length, 0); // Missing source fails in replay, before any HTTP request.
  assert.equal(await tagCompletion('instructions', transcript, { ...nativeOptions, llm }), 'done');
  assert.deepEqual(wire[0].messages.map(m => [m.role, m.content[0].text]), transcript.map(m => [m.role, m.content]));
  assert.equal(wire[0].system, 'instructions');
});
