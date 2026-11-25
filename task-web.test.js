import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { installTaskWeb } from './task-web.js';

const path = '/api/auto-memory/tasks';
const action = { sessionId: 'embed', id: 'task', version: 2, value: 'keep' };
const card = { id: 'task', version: 2, text: 'Apply?', autoDismiss: true, input: true, options: [{ label: 'Keep', value: 'keep' }] };
async function fixture(t) {
  let route, closed = false, done = false;
  const calls = [];
  const scope = { webServer: { register(r) { route = r; return () => { closed = true; }; } },
    connection: { admit(req) { const who = req.headers.cookie;
      return who === 'owner' || who === 'guest' ? { peer: { principal: { kind: who } } } : { rejection: 401 }; } },
    effect(fn) { t.after(() => { fnDispose(); assert.equal(closed, true); }); const fnDispose = fn(); } };
  installTaskWeb({ inject(deps, fn) { assert.deepEqual(deps, ['webServer','connection']); fn(scope); } }, {
    list(sessionId) { calls.push(['list', sessionId]); if (sessionId === 'failed') throw Error('private details');
      return sessionId !== 'embed' || done ? [] : [{ ...card, callback: 'private', options: [{ ...card.options[0], secret: 'private' }] }]; },
    async act(...args) { calls.push(args); if (!done && args[0] === 'embed' && args[1] === 'task' && args[2] === 2) { done = true; return true; } return false; },
  });
  assert.equal(route.kind, 'exact'); assert.equal(route.path, path);
  const server = createServer(route.handler); await new Promise(r => server.listen(0,'127.0.0.1',r));
  t.after(() => new Promise(r => server.close(r)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { calls, request(method = 'GET', query = '', input, overrides = {}) {
    const headers = { cookie: 'owner', ...(method === 'POST' && { origin, 'x-auto-memory-task': '1', 'content-type': 'application/json' }), ...overrides };
    for (const k of Object.keys(headers)) if (headers[k] == null) delete headers[k];
    return fetch(origin + path + query, { method, headers, body: typeof input === 'string' ? input : JSON.stringify(input) });
  } };
}
test('owner task route reads only its session; replies are no-store, public and versioned', async t => {
  const { request, calls } = await fixture(t);
  for (const [cookie, code] of [[null,401], ['guest',403]]) for (const method of ['GET','POST'])
    assert.equal((await request(method, '?sessionId=embed', method === 'POST' ? action : undefined, { cookie })).status, code);
  assert.deepEqual(calls, []);
  const r = await request('GET','?sessionId=embed'); assert.equal(r.headers.get('cache-control'),'no-store'); assert.deepEqual(await r.json(), [card]);
  assert.deepEqual(await (await request('GET','?sessionId=other')).json(), []);
  assert.equal((await request('POST','',{ ...action, sessionId: 'other' })).status,409);
  assert.equal((await request('POST','',action)).status,204);
  assert.deepEqual(calls.at(-1), ['embed','task',2,'keep','web']);
  assert.equal((await request('POST','',action)).status,409);
  assert.deepEqual(await (await request('GET','?sessionId=embed')).json(), []);
  const bad = await request('GET','?sessionId=failed'); assert.equal(bad.status,503); assert.doesNotMatch(await bad.text(),/private/);
});
test('rejects CSRF, ambiguous sessions, invalid actions and oversized bodies before service invocation', async t => {
  const { request, calls } = await fixture(t);
  for (const headers of [{ origin: null }, { origin: 'null' }, { origin: 'https://elsewhere.test' }, { 'sec-fetch-site':'same-site' }, { 'x-auto-memory-task': null }])
    assert.equal((await request('POST','',action,headers)).status,403);
  assert.equal((await request('POST','',action,{ 'content-type':'text/plain' })).status,415);
  for (const q of ['', '?sessionId=', '?sessionId=a&sessionId=b','?sessionId=a&b=c']) assert.equal((await request('GET',q)).status,400);
  assert.equal((await request('POST','?sessionId=a',action)).status,400);
  for (const input of ['{', null, { ...action, channel: 'feishu' }, { ...action, version: '2' }, { ...action, sessionId: null }, { ...action, value: ' ' }])
    assert.equal((await request('POST','',input)).status,400);
  assert.equal((await request('POST','','a'.repeat(20000))).status,413);
  assert.equal((await request('DELETE')).status,405); assert.deepEqual(calls, []);
});
