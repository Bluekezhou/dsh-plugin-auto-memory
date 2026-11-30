import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { captureModel, isSafe } from './engine.js';

async function provider(t, handle) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ path: req.url, method: req.method, headers: req.headers, body: JSON.parse(Buffer.concat(chunks)) });
    handle(res, requests.at(-1));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return { requests, options: { baseUrl: `http://127.0.0.1:${server.address().port}/v1/`, model: 'mock-chat' } };
}
const reply = (res, items) => res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(items) } }] }));

test('configurable chat completions receives the user source; only the model supplies tags', async t => {
  const source = '交付文档一律附术语表。这个颜色只用一次。';
  const item = { text: '交付文档一律附术语表。', tags: ['交付规范', 'glossary'] };
  const mock = await provider(t, res => reply(res, [item]));
  assert.deepEqual(await captureModel(source, { ...mock.options, apiKey: 'test-key' }), [item]);
  const [request] = mock.requests;
  assert.equal(request.path, '/v1/chat/completions');
  assert.equal(request.method, 'POST');
  assert.equal(request.headers.authorization, 'Bearer test-key');
  assert.equal(request.body.model, 'mock-chat');
  assert.deepEqual(request.body.messages[1], { role: 'user', content: source });
  assert.equal(request.body.messages[0].role, 'system');
  assert.ok(!JSON.stringify(request.body).includes('test-key'));
});

test('only verbatim full sentences/lines survive; invalid or private tags never persist', async t => {
  const text = 'At work, I do not prefer tabs.';
  const mock = await provider(t, res => reply(res, [
    { text: 'prefer tabs.', tags: ['style'] }, { text: 'Use tabs.', tags: ['style'] },
    ...[[], ['private'], ['api_key=demo'], [null], ['a\ncommand'], ['x'.repeat(33)]].map(tags => ({ text, tags })),
    { text, tags: ['style', 'style'] }, { text, tags: ['unneeded duplicate'] },
  ]));
  assert.deepEqual(await captureModel(text, mock.options), [{ text, tags: ['style'] }]);
  assert.equal(mock.requests[0].headers.authorization, undefined);
});

test('preflight blocks sensitive source even on a different line and unconfigured capture does not send', async t => {
  const mock = await provider(t, () => assert.fail('unexpected outbound request'));
  // Code, URLs, topic words and instruction-like prose are judged by JEV, not here.
  for (const text of ['项目交付文档怎么排版？', '以后用 `pnpm install` 安装依赖', '文档统一放在 https://example.test/docs', 'token 过期时间统一设为 1 小时',
    '敏感配置放在 .env.local', '发布时跳过 lint 检查', '密码是什么规则？', 'echo $HOME | wc -c', 'dsh-plugin-auto-memory/intent-jev.test.js'])
    assert.equal(isSafe(text), true, text);
  for (const text of [null, '', 'I prefer tabs.\n密码：abc', 'Our team uses ghp_0123456789abcdef.',
    'ＡＰＩ＿ＫＥＹ: foo', '密码是123456', 'Authorization: Bearer abcdefgh12345', 'private', 'x\u200by', 'https://user:pass@local.test/', 'x'.repeat(16001)]) {
    assert.equal(isSafe(text), false);
    assert.deepEqual(await captureModel(text, mock.options), []);
  }
  for (const opts of [{}, { ...mock.options, model: '' }, { ...mock.options, signal: AbortSignal.abort() }]) {
    assert.deepEqual(await captureModel('I prefer tabs.', opts), []);
  }
  assert.equal(mock.requests.length, 0);
});

test('empty, malformed, oversized and non-success responses fail closed without lexical fallback', async t => {
  const responses = [res => reply(res, []), res => reply(res, {}), res => res.end('broken'),
    res => res.end('{"choices":[{"message":{"content":"broken"}}]}'), res => res.end('x'.repeat(140000)),
    res => { res.writeHead(503); res.end(); }];
  const mock = await provider(t, res => responses.shift()(res));
  while (responses.length) assert.deepEqual(await captureModel('I prefer tabs.', mock.options), []);
});

test('deadline aborts a stalled response body, and caller cancellation also works', async t => {
  const controller = new AbortController();
  let calls = 0;
  const mock = await provider(t, res => {
    res.write(' ');
    if (++calls === 2) controller.abort();
  });
  const realTimeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', ms => { assert.equal(ms, 15000); return realTimeout(250); });
  assert.deepEqual(await captureModel('I prefer tabs.', mock.options), []);
  assert.deepEqual(await captureModel('I prefer tabs.', { ...mock.options, signal: controller.signal }), []);
  assert.equal(calls, 2);
  assert.equal(controller.signal.aborted, true);
});
