import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { jevDiagnostic, recallJev } from './jev.js';

test('unknown errors never log caller-controlled causes, URL path, userinfo, or configured key', () => {
  const err = Object.assign(new Error('private error'), {failure:'http',httpStatus:401});
  assert.deepEqual(jevDiagnostic(err,{baseUrl:'https://name:pass@opencode.ai/private?q=private',model:'paid/jev',apiKey:'pass'}),
    {failure:'unknown',host:'opencode.ai',model:'paid/jev',timeoutMs:2000});
  assert.deepEqual(jevDiagnostic(err,{baseUrl:'https://abc123.example/private',model:'provider/abc123',apiKey:'abc123'}),{failure:'unknown',timeoutMs:2000});
});

async function mock(t, reply) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    requests.push({ method: req.method, url: req.url, headers: req.headers, body });
    reply(res, body, requests.length);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return { requests, options: { apiKey: 'unit-test', baseUrl: `http://127.0.0.1:${server.address().port}/inference/v1/` } };
}
const response = (body, p) => JSON.stringify({ answers: Object.fromEntries(Object.keys(body.questions)
  .map(id => [id, { type: 'noul', noul: p(Number(id.slice(1))), text: 'invented text' }])) });

test('System One wire format, inclusive probability threshold, stable ties and row identity', async t => {
  const { requests, options } = await mock(t, (res, body) => res.end(response(body, i => [0.59, 0.6, 1, 0.6, 0.6][i])));
  const rows = ['lint', 'first', 'second', 'third', 'fourth'].map(text => ({ text, tags: ['tooling'], metadata: 'not for the model' }));
  const hits = await recallJev(rows, 'lint', { ...options, model: 'custom-id' });
  const [r] = requests;
  assert.equal(r.url, '/inference/v1/systemone'); assert.equal(r.method, 'POST');
  assert.equal(r.headers.authorization, 'Bearer unit-test'); assert.equal(r.headers['content-type'], 'application/json');
  assert.deepEqual(Object.keys(r.body).sort(), ['model', 'questions', 'state']);
  assert.equal(r.body.model, 'custom-id'); assert.equal(r.body.state.user_message, 'lint');
  assert.equal(r.body.state.session, 'main'); assert.match(r.body.state.today, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(r.body.questions.e0.type, 'noul'); assert.match(r.body.questions.e0.instructions, /lint/);
  assert.deepEqual(Object.keys(r.body.questions.e0.criteria), ['true', 'false']);
  assert.ok(!JSON.stringify(r.body).includes('not for the model'));
  assert.equal(hits.length, 3); [2, 1, 3].forEach((j, i) => assert.equal(hits[i], rows[j]));
});

test('bounded input, serial batches and global ranking across batches', async t => {
  const { requests, options } = await mock(t, (res, body) => res.end(response(body, i => i / 360)));
  const rows = Array.from({ length: 390 }, (_, i) => ({ text: `row ${i}` }));
  assert.deepEqual(await recallJev(rows, '问'.repeat(3000), options), rows.slice(357, 360).reverse());
  assert.ok(requests.length > 1);
  assert.equal(requests.flatMap(r => Object.keys(r.body.questions)).length, 360);
  for (const r of requests) {
    assert.equal(r.body.model, 'jev-1.13-free'); assert.equal(r.body.state.user_message.length, 2000);
    assert.ok(Buffer.byteLength(JSON.stringify(r.body)) < 64 * 1024);
  }
});

test('private rows stay local; strict byte budget for returned rows', async t => {
  const { requests, options } = await mock(t, (res, body) => res.end(response(body, () => 1)));
  const rows = [{ text: 'never transmit', tags: ['private'] }, { text: '界'.repeat(1000) }, { text: '文'.repeat(500) }];
  assert.deepEqual(await recallJev(rows, 'query', options), [rows[1]]);
  assert.ok(!JSON.stringify(requests).includes('never transmit'));
});

test('no lexical or partial fallback on failed batch or invalid probabilities', async t => {
  for (const value of [null, { type: 'bool', probability: 1 }, { type: 'noul', noul: '1' }, { type: 'noul', noul: 2 }]) {
    const { options } = await mock(t, res => res.end(JSON.stringify({ answers: { e0: value } })));
    await assert.rejects(recallJev([{ text: 'exact' }], 'exact', options), /Invalid JEV probability/);
  }
  const { options, requests } = await mock(t, (res, body, n) => n === 1 ? res.end(response(body, () => 1)) : res.writeHead(503).end());
  await assert.rejects(recallJev(Array(100).fill({ text: 'exact' }), 'exact', options), /JEV HTTP 503/);
  assert.equal(requests.length, 2);
});

test('rejects unbounded response and honors caller cancellation during body read', async t => {
  const huge = await mock(t, res => res.end('x'.repeat(65537)));
  const rows = [{ text: 'match' }];
  await assert.rejects(recallJev(rows, 'match', huge.options), /Oversized/);
  const controller = new AbortController();
  const stalled = await mock(t, res => { res.write('{'); controller.abort(); });
  await assert.rejects(recallJev(rows, 'match', { ...stalled.options, signal: controller.signal }), { name: 'AbortError' });
});

test('internal deadline covers a stalled response body', { timeout: 6000 }, async t => {
  const { options } = await mock(t, res => res.write('{'));
  await assert.rejects(recallJev([{ text: 'exact' }], 'exact', options), { name: /^(?:Abort|Timeout)Error$/ });
});

test('adaptive slots require strong JEV scores; oversized hits leave room for later ones', async t => {
  const { options } = await mock(t, (res, body) => res.end(response(body, i => [1, .99, .95, .92, .9, .88, .85, .849][i])));
  const rows = ['界'.repeat(1000), '文'.repeat(500), 'a', 'b', 'c', 'd', 'e', 'f'].map(text => ({ text }));
  const adaptive = { ...options, adaptive: true };
  assert.deepEqual(await recallJev(rows, 'test', adaptive), [rows[0], ...rows.slice(2, 7)]);
  const weak = await mock(t, (res, body) => res.end(response(body, () => .849)));
  assert.deepEqual(await recallJev(rows.slice(2), 'test', { ...weak.options, adaptive: true }), rows.slice(2, 5));
});

test('semantic reserve is sent only after a valid empty verdict, under the same cap', async t => {
  const first = [{ text: 'Release notes.' }];
  const reserve = [{ text: 'Use pnpm to install dependencies.' }, { text: 'private', tags: ['private'] }];
  const hit = await mock(t, (res, body) => res.end(response(body, () => .6)));
  assert.deepEqual(await recallJev(first, 'release', { ...hit.options, reserve }), first);
  assert.equal(hit.requests.length, 1);
  assert.ok(!JSON.stringify(hit.requests).includes('pnpm'));
  const miss = await mock(t, (res, body) => res.end(response(body, i => i === 1 ? .9 : .2)));
  assert.deepEqual(await recallJev(first, '包管理器', { ...miss.options, reserve }), [reserve[0]]);
  assert.equal(miss.requests.length, 2);
  assert.deepEqual(Object.keys(miss.requests[1].body.questions), ['e1']);
  const bad = await mock(t, res => { res.writeHead(503); res.end(); });
  await assert.rejects(recallJev(first, 'test', { ...bad.options, reserve }), /503/);
  assert.equal(bad.requests.length, 1);
});
