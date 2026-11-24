import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { installSettings, getModelOptions, getTagRoute } from './settings.js';

// Exercise the registered Node HTTP handler, with the inspected admission and credential
// service contracts. No dependency on a live profile, real account, or actual secret.
async function fixture(t, records = new Map(), getHealth) {
  let route, admissions = 0, reads = 0, writes = 0;
  const credentials = {
    async readRecord(key) { reads++; return structuredClone(records.get(key)); },
    async modifyRecord(key, mutate) { writes++; const next = await mutate(records.get(key)); records.set(key, next); return next; },
  };
  const scope = { credentials, effect(start) { t.after(start()); }, webServer: { register(r) { route = r; return () => { route = undefined; }; } }, connection: { admit(req) {
    admissions++;
    if (req.headers.cookie === 'fixture=owner') return { peer: { principal: { kind: 'owner' } } };
    if (req.headers.cookie === 'fixture=guest') return { peer: { principal: { kind: 'guest' } } };
    if (req.headers.cookie === 'fixture=denied') return { rejection: 403 };
    return { rejection: 401 };
  } } };
  const ctx = { inject(names, cb) { assert.deepEqual(names, ['webServer', 'connection', 'credentials']); cb(scope); },
    get(name) { return scope[name]; } };
  installSettings(ctx, getHealth);
  assert.equal(route.kind, 'exact'); assert.equal(route.path, '/api/auto-memory/settings');
  const server = createServer(route.handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = (method = 'GET', input, overrides = {}) => {
    const headers = new Headers({ cookie: 'fixture=owner', ...(method === 'POST' && {
      origin, 'x-auto-memory-settings': '1', 'content-type': 'application/json' }) });
    for (const [k, v] of Object.entries(overrides)) { if (v === null) headers.delete(k); else headers.set(k, v); }
    return fetch(origin + route.path, { method, headers, body: typeof input === 'string' ? input : JSON.stringify(input) });
  };
  return { ctx, credentials, request, records, counts: () => ({ admissions, reads, writes }) };
}
const jev = { stage: 'JEV', baseUrl: 'https://tag.example/v1', model: 'tagger' };
const marker = 'fixture-key-not-for-client';

test('only owner snapshots expose recognized storage health and never Host diagnostics', async t => {
  let health, calls = 0;
  const f = await fixture(t, undefined, () => { calls++; if (health instanceof Error) throw health; return health; });
  assert.equal((await f.request('GET', undefined, { cookie: null })).status, 401);
  assert.equal((await f.request('GET', undefined, { cookie: 'fixture=guest' })).status, 403);
  assert.equal((await f.request('POST', jev, { origin: null })).status, 403);
  await expectProbe(await f.request('POST', probeInput('TAG')), 'TAG', 'SESSION_REQUIRED');
  assert.equal(calls, 0);
  for (const code of ['ready', 'profile_unavailable', 'unsafe_store', 'storage_permission', 'storage_unavailable']) {
    const ready = code === 'ready'; health = { ready, code, path: `/private/${marker}`, apiKey: marker };
    for (const response of [await f.request(), await f.request('POST', jev)]) {
      const data = await response.json(); assert.deepEqual(data.storage, { ready, code });
      assert.ok(!JSON.stringify(data).includes(marker));
    }
  }
  for (health of [undefined, {}, { ready: false, code: marker }, { ready: true, code: 'unsafe_store' },
    { ready: false, code: 'ready' }, new Error(marker)]) {
    const response = await f.request(); assert.equal(response.status, 200);
    const data = await response.json(); assert.ok(!('storage' in data)); assert.ok(!JSON.stringify(data).includes(marker));
  }
});

test('credential binding survives reactivation; read and write responses never contain keys', async t => {
  const f = await fixture(t);
  const initial = await (await f.request()).json();
  assert.deepEqual(initial.TAG, { mode: 'follow' });
  assert.equal(initial.JEV.model, 'jev-1.13-free');
  for (const payload of [{ ...jev, apiKey: marker }, { ...jev, model: 'new', apiKey: '' }]) {
    const r = await f.request('POST', payload); assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const data = await r.text(); assert.ok(!data.includes(marker)); assert.equal(JSON.parse(data).JEV.hasApiKey, true);
  }
  const fresh = await fixture(t, f.records);
  assert.deepEqual(await getModelOptions(fresh.ctx, 'JEV'), { model: 'new', baseUrl: jev.baseUrl, apiKey: marker });
  assert.ok(!(await (await fresh.request()).text()).includes(marker));
  await assert.rejects(getModelOptions(fresh.ctx, '__proto__'));
  const moved = { ...jev, baseUrl: jev.baseUrl + '/other' };
  assert.equal((await (await fresh.request('POST', moved)).json()).JEV.hasApiKey, false);
  assert.equal((await getModelOptions(fresh.ctx, 'JEV')).apiKey, '');
  await fresh.request('POST', { ...moved, apiKey: marker });
  await fresh.request('POST', { ...moved, apiKey: null });
  assert.equal((await getModelOptions(fresh.ctx, 'JEV')).apiKey, '');
  const off = await fresh.request('POST', { stage: 'JEV', model: '', baseUrl: '' });
  assert.deepEqual((await off.json()).JEV, { baseUrl: '', model: '', hasApiKey: false });
});

test('only a passive on/off preference can be saved, and no model catalog is needed', async t => {
  const f = await fixture(t);
  const tag = { stage: 'TAG' };
  for (const fields of [{ provider: 'p', model: 'm' }, { provider: '', model: '' },
    { mode: 'off', apiKey: marker }, { mode: 'follow', baseUrl: jev.baseUrl },
    { mode: 'follow', model: 'm' }, { mode: 'custom' }, {}]) {
    assert.equal((await f.request('POST', { ...tag, ...fields })).status, 400);
  }
  assert.equal(f.counts().writes, 0);
  for (const mode of ['off', 'follow']) {
    const response = await f.request('POST', { ...tag, mode });
    assert.equal(response.status, 200); assert.deepEqual((await response.json()).TAG, { mode });
  }
});

test('old custom TAG routes follow the trigger immediately; both historical opt-outs stay off', async t => {
  const key = 'dsh-plugin-auto-memory/model-settings', current = { provider: 'session', model: 'chat' };
  const nativeOff = { provider: '', model: '' }, manualOff = { baseUrl: '', model: '', apiKey: '' };
  const records = new Map(); const f = await fixture(t, records);
  const savedJev = { baseUrl: jev.baseUrl, model: jev.model, apiKey: marker };
  for (const [tag, mode] of [[nativeOff, 'off'], [manualOff, 'off'], [{ mode: 'off' }, 'off'],
    [{ provider: 'p', model: 'old' }, 'follow'], [{ baseUrl: 'http://127.0.0.1:1', model: 'old', apiKey: marker }, 'follow']]) {
    records.set(key, { kind: 'grant', payload: { version: 1, TAG: tag, JEV: savedJev } });
    const snapshot = await (await f.request()).json();
    assert.deepEqual(snapshot.TAG, { mode }); assert.ok(!('providers' in snapshot)); assert.ok(!JSON.stringify(snapshot).includes(marker));
    assert.deepEqual(await getTagRoute(f.ctx, { ...current, baseUrl: jev.baseUrl, apiKey: marker }), mode === 'off' ? nativeOff : current);
    for (const incomplete of [undefined, {}, { provider: 'session' }, { model: 'chat' }]) assert.deepEqual(await getTagRoute(f.ctx, incomplete), nativeOff);
    await expectProbe(await f.request('POST', probeInput('TAG')), 'TAG', mode === 'off' ? 'NOT_CONFIGURED' : 'SESSION_REQUIRED');
    assert.equal((await f.request('POST', jev)).status, 200);
    assert.deepEqual(records.get(key).payload, { version: 1, JEV: savedJev, ...(mode === 'off' && { TAG: { mode } }) });
    assert.deepEqual(await getModelOptions(f.ctx, 'TAG'), { mode });
  }
  await f.request('POST', { stage: 'TAG', mode: 'off' });
  assert.deepEqual(await getModelOptions(f.ctx, 'JEV'), savedJev);
});

test('unreadable or malformed settings never authorize following the session', async () => {
  const session = { provider: 'p', model: 'm' };
  await assert.rejects(getTagRoute({ get() {} }, session));
  for (const value of [{ kind: 'bad' }, { kind: 'grant', payload: { version: 2 } },
    { kind: 'grant', payload: { version: 1, TAG: null } }]) {
    await assert.rejects(getTagRoute({ get: () => ({ readRecord: async () => value }) }, session));
  }
});

test('DSH admission, owner and CSRF gates run before any credential operation', async t => {
  const f = await fixture(t);
  for (const method of ['GET', 'POST']) {
    for (const [cookie, status] of [[null, 401], ['fixture=guest', 403], ['fixture=denied', 403]]) {
      assert.equal((await f.request(method, method === 'POST' ? jev : undefined, { cookie, 'x-role': 'owner' })).status, status);
    }
  }
  for (const headers of [{ origin: null }, { origin: 'null' }, { origin: 'https://unrelated.example' },
    { 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'cross-site' }, { 'x-auto-memory-settings': null }]) {
    assert.equal((await f.request('POST', jev, headers)).status, 403);
  }
  assert.equal((await f.request('POST', jev, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await f.request('OPTIONS')).status, 405);
  assert.deepEqual(f.counts(), { admissions: 14, reads: 0, writes: 0 });
});

test('reject malformed, oversized and unsafe settings; do not relay provider errors', async t => {
  const f = await fixture(t);
  for (const input of ['{', {}, { ...jev, stage: 'constructor' }, { ...jev, apiKey: {} }, { ...jev, model: '' },
    ...['http://remote.example', 'https://user:pass@remote.example', 'https://tag.example?token=test',
      'https://tag.example/#frag'].map(baseUrl => ({ ...jev, baseUrl }))]) {
    assert.equal((await f.request('POST', input)).status, 400);
  }
  assert.equal((await f.request('POST', 'a'.repeat(32768))).status, 413);
  assert.equal(f.counts().writes, 0);
  f.credentials.modifyRecord = async () => { throw new Error(marker); };
  const r = await f.request('POST', { ...jev, apiKey: marker });
  assert.equal(r.status, 503); assert.ok(!(await r.text()).includes(marker));
});

async function expectProbe(response, stage, code) {
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.ok(Number.isSafeInteger(result.elapsedMs) && result.elapsedMs >= 0);
  assert.deepEqual(result, { ok: code === 'OK', stage, code, elapsedMs: result.elapsedMs });
}
const probeInput = stage => ({ action: 'test', stage });

test('probe requires owner, CSRF and an exact payload before credential reads', async t => {
  const f = await fixture(t), input = probeInput('JEV');
  for (const [headers, status] of [[{ cookie: null }, 401], [{ cookie: 'fixture=guest' }, 403],
    [{ origin: null }, 403], [{ 'x-auto-memory-settings': null }, 403]]) {
    assert.equal((await f.request('POST', input, headers)).status, status);
  }
  for (const invalid of [{ ...input, stage: 'x' }, { ...input, baseUrl: jev.baseUrl }, { ...input, apiKey: marker },
    { ...input, model: 'm' }, { ...input, query: 'history' }, { action: 'test' }]) {
    assert.equal((await f.request('POST', invalid)).status, 400);
  }
  assert.equal(f.counts().reads, 0);
  await expectProbe(await f.request('POST', probeInput('TAG')), 'TAG', 'SESSION_REQUIRED');
  await expectProbe(await f.request('POST', probeInput('JEV')), 'JEV', 'NOT_CONFIGURED');
  f.credentials.readRecord = async () => { throw new Error(marker); };
  await expectProbe(await f.request('POST', input), 'JEV', 'SETTINGS_UNAVAILABLE');
  assert.equal(f.counts().writes, 0);
});

test('overlapping probes do not start a second credential read', async t => {
  const f = await fixture(t);
  let begin, release;
  const entered = new Promise(resolve => { begin = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  f.credentials.readRecord = async () => { begin(); await gate; };
  const first = f.request('POST', probeInput('JEV')); await entered;
  try { await expectProbe(await f.request('POST', probeInput('TAG')), 'TAG', 'BUSY'); } finally { release(); }
  await expectProbe(await first, 'JEV', 'NOT_CONFIGURED');
});

test('JEV probes saved System One credentials using one synthetic question and redacts errors', async t => {
  const f = await fixture(t), calls = [];
  let status = 200, body;
  const upstream = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    calls.push({ path: req.url, auth: req.headers.authorization, data: JSON.parse(Buffer.concat(chunks)) });
    res.writeHead(status); res.end(body);
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => upstream.close(resolve)));
  await f.request('POST', { ...jev, apiKey: marker, baseUrl: `http://127.0.0.1:${upstream.address().port}/v1` });
  for (const [s, b, code] of [[401, marker, 'AUTH_FAILED'], [429, marker, 'RATE_LIMITED'], [503, marker, 'UPSTREAM_ERROR'],
    [200, marker, 'INVALID_RESPONSE'], [200, '{"answers":{"e0":{"type":"noul","noul":0}}}', 'NO_MATCH'],
    [200, '{"answers":{"e0":{"type":"noul","noul":1}}}', 'OK']]) {
    status = s; body = b; await expectProbe(await f.request('POST', probeInput('JEV')), 'JEV', code);
  }
  assert.equal(calls.length, 6);
  for (const { path, auth, data } of calls) {
    assert.equal(path, '/v1/systemone'); assert.equal(auth, `Bearer ${marker}`); assert.equal(data.model, jev.model);
    assert.deepEqual(Object.keys(data.questions), ['e0']); assert.match(data.questions.e0.instructions, /two spaces for indentation/u);
    assert.deepEqual(Object.keys(data.state).sort(), ['session', 'today', 'user_message']);
    assert.equal(data.state.user_message, 'How many spaces should I use for indentation?');
  }
  assert.equal(f.counts().writes, 1);
});
