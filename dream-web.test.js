import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installDreamWeb } from './dream-web.js';
import { installDream } from './dream.js';
import { createDreamScheduler } from './dream-schedule.js';
import { createStorage } from './storage-health.js';
import { applyCurated } from './curated-store.js';
import { projectKey, DREAM_PRESET } from './scopes.js';
import { newRunId, saveRun, applyOperations } from './dream-store.js';
import { readDream } from './dream-settings.js';

const path = '/api/auto-memory/dream';
const src = n => ({ sessionId: 's', seq: n, kind: 'user', sha256: 'a'.repeat(64), quote: 'quote ' + n });
let counter = 0;
const save = (store, key, text) => store(key, true, db => applyCurated(db, { action: 'save', requestId: 'r' + (++counter), messageId: 'm' + counter, text, tags: ['t'], sources: [src(counter)] }));
const notes = (store, key) => store(key, false, db => db.prepare('SELECT text FROM notes ORDER BY id').all().map(r => r.text)) ?? [];

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'dream-web-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const profile = join(root, 'profile'), cwd = join(root, 'p');
  for (const d of [profile, cwd]) mkdirSync(d);
  const handlers = new Map(), agents = new Map(), tasks = new Map(), calls = []; let n = 0, route, record = { kind: 'grant', payload: { version: 1 } };
  const schedule = {
    async create(req) { const id = 'task-' + (++n); const task = { id, title: req.title, kind: req.timing.kind, timing: req.timing, status: 'active', target: { kind: 'new_once', sessionId: 'reserved-' + id }, scheduledAtLocal: '周日 04:00' }; tasks.set(id, task); return task; },
    async list() { return { items: [...tasks.values()] }; },
    async edit({ id, action, patch }) { if (action === 'delete') { tasks.delete(id); return { id, deleted: true }; } const task = tasks.get(id); if (!task) return { id, code: 'schedule_not_found' }; if ('active' in patch) task.status = patch.active ? 'active' : 'paused'; return task; },
    async run({ id }) { calls.push(['run', id]); return tasks.get(id) ?? { id, code: 'schedule_not_found' }; },
  };
  const ctx = { on(name, fn) { handlers.set(name, [...(handlers.get(name) ?? []), fn]); },
    get: k => ({ profileContext: { dir: profile }, agents: { get: id => agents.get(id) }, workspaceRegistry: { list: () => [{ path: cwd, title: 'P' }], archivedSessionIds: [] },
      schedule, credentials: { readRecord: async () => record, modifyRecord: async (_n, fn) => (record = await fn(record)) }, sessionPersistence: { list: async () => [] } })[k],
    inject(deps, fn) { assert.deepEqual(deps, ['webServer', 'connection']); fn({ webServer: { register(r) { route = r; return () => {}; } },
      connection: { admit(req) { const who = req.headers.cookie; return who === 'owner' || who === 'guest' ? { peer: { principal: { kind: who } } } : { rejection: 401 }; } }, effect(fn) { fn(); } }); },
    logger: { warn() {} } };
  const storage = createStorage(ctx), key = projectKey(cwd);
  const options = { store: storage.store, listKeys: storage.listKeys, readConfig: async () => readDream(record),
    modifyConfig: async change => { const next = await change(readDream(record)); record = { kind: 'grant', payload: { ...record.payload, DREAM: { ...next.config, tasks: next.tasks } } }; } };
  const dream = installDream(ctx, { ...options, config: async () => (await options.readConfig()).config, log: () => {} });
  const scheduler = createDreamScheduler(ctx, { ...options, log: () => {} });
  installDreamWeb(ctx, { ...options, scheduler, dream });
  assert.equal(route.path, path);
  const server = createServer(route.handler); await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => server.close(r)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = (method = 'GET', query = '', input, overrides = {}) => {
    const headers = { cookie: 'owner', ...(method === 'POST' && { origin, 'x-auto-memory-dream': '1', 'content-type': 'application/json' }), ...overrides };
    for (const k of Object.keys(headers)) if (headers[k] == null) delete headers[k];
    return fetch(origin + path + query, { method, headers, body: input === undefined ? undefined : JSON.stringify(input) });
  };
  const json = async (...args) => { const r = await request(...args); return { status: r.status, cache: r.headers.get('cache-control'), body: r.status === 204 ? null : await r.json() }; };
  // A Dream session of the project (header preset) or of the system scope, with its real tools.
  const dreamer = (id, scope) => {
    const defs = new Map();
    const registry = { restrict: () => () => {}, register(d) { defs.set(d.name, d); return () => defs.delete(d.name); }, guard: () => () => {} };
    const a = { session: { id, header: { agentPreset: DREAM_PRESET, cwd, delegationDepth: 0 }, append() {} }, ctx: { get: () => registry }, model: { current: () => ({ provider: 'p', model: 'm' }) } };
    for (const fn of handlers.get('agent/created')) fn({ agent: a });
    a.call = (name, args) => defs.get(name).execute(args, { agent: a });
    return a;
  };
  return { store: storage.store, key, json, request, dreamer, calls, agents, cwd, setAgent: (id, session) => agents.set(id, { session }) };
}

test('the Dream route is owner-only and refuses writes without the browser origin and header', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('GET', '', undefined, { cookie: null })).status, 401);
  assert.equal((await f.request('GET', '', undefined, { cookie: 'guest' })).status, 403);
  assert.equal((await f.request('POST', '', { action: 'snooze', hours: 24 }, { cookie: 'guest' })).status, 403);
  assert.equal((await f.request('POST', '', { action: 'snooze', hours: 24 }, { 'x-auto-memory-dream': null })).status, 403);
  assert.equal((await f.request('POST', '', { action: 'snooze', hours: 24 }, { origin: 'http://evil.example' })).status, 403);
  assert.equal((await f.request('PUT')).status, 405);
  for (const field of ['confirmProject', 'confirmSystem']) {
    assert.equal((await f.json('POST', '', { action:'config', enabled:true, [field]:false })).status, 400);
  }
  const read = await f.json('GET');
  assert.equal(read.cache, 'no-store');
  assert.deepEqual(read.body.config, { enabled: false, minHours: 24, minSessions: 5, cadence: 'weekly' });
});

test('settings create tasks; new system changes apply silently and remain undoable', async t => {
  const f = await fixture(t), key = f.key;
  const s1 = save(f.store, 'system', 'Reply in Chinese by default.'), s2 = save(f.store, 'system', 'Notify through dsh notify.');
  const p1 = save(f.store, key, 'Yesterday we chose Friday releases.'), p2 = save(f.store, key, 'Use pnpm here.');
  // Enabling auto-dream creates one task per partition with enough memories.
  const saved = await f.json('POST', '', { action: 'config', enabled: true, minSessions: 3 });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.config.enabled, true); assert.equal(saved.body.config.minSessions, 3); assert.equal('confirm' in saved.body.config, false);
  assert.deepEqual(saved.body.tasks.map(x => [x.scope, x.title, x.status, x.active]).sort(), [['project', '整理记忆 · P', 'active', 2], ['system', '整理记忆 · 系统', 'active', 2]]);
  for (const bad of [{ action: 'config', enabled: 'yes' }, { action: 'config', tasks: {} }, { action: 'explode' }, { action: 'confirm', key: 'nope' }, { action: 'snooze', hours: 500 }]) assert.equal((await f.json('POST', '', bad)).status, 400);
  const a = f.dreamer('dream-sys', 'system');
  await a.call('dream_status', { scope: 'system' });
  await a.call('read_memory', { id: s1.id }); await a.call('read_memory', { id: s2.id });
  const applied = await a.call('dream_apply', { summary: 'Merge the language rules.', operations: [
    { op: 'merge', targets: [s1.id, s2.id], text: 'Reply in Chinese and notify through dsh notify.', tags: ['t'], sources: [{ note: s1.id, quote: 'q1' }, { note: s2.id, quote: 'q1' }] } ] });
  assert.equal(applied.status, 'committed');
  assert.deepEqual((await f.json('GET', '?sessionId=biz')).body, {});
  assert.equal((await f.json('GET', '?sessionId=biz&x=1')).status, 400);
  assert.equal((await f.json('GET', '?other=biz')).status, 400);
  assert.deepEqual((await f.json('GET')).body.pending, []);
  assert.deepEqual(notes(f.store, 'system'), ['Reply in Chinese and notify through dsh notify.']);
  const run = (await f.json('GET')).body.runs.find(r => r.runId === applied.runId);
  assert.equal(run.undoable, true); assert.deepEqual(run.counts, { merge: 1, rewrite: 0, retire: 0, promote: 0, reinforce: 0 });
  assert.equal((await f.json('POST', '', { action: 'confirm', key: 'system', runId: applied.runId, accept: [0] })).body.status, 'committed', 'a settled run is not applied twice');
  assert.equal((await f.json('POST', '', { action: 'undo', key: 'system', runId: 'd_000000000000000000' })).status, 404);
  assert.equal((await f.json('POST', '', { action: 'undo', key: 'system', runId: applied.runId })).body.status, 'undone');
  assert.deepEqual(notes(f.store, 'system').sort(), ['Notify through dsh notify.', 'Reply in Chinese by default.']);
  assert.equal((await f.json('GET')).body.runs.find(r => r.runId === applied.runId).undoable, false);
});

test('a committed project Dream appears only in settings; run and restore remain owner actions', async t => {
  const f = await fixture(t), key = f.key;
  const p1 = save(f.store, key, 'Yesterday we chose Friday releases.'), p2 = save(f.store, key, 'Use pnpm here.'), p3 = save(f.store, key, 'Keep commits small.');
  f.setAgent('biz', { id: 'biz', header: { cwd: f.cwd } });
  assert.deepEqual((await f.json('GET', '?sessionId=biz')).body, {});
  const a = f.dreamer('dream-p', 'project');
  await a.call('dream_status', {});
  const applied = await a.call('dream_apply', { summary: 'Dated the release rule.', operations: [
    { op: 'rewrite', targets: [p1.id], text: 'On 2026-12-05 we chose Friday releases.', tags: ['t'], reason: 'absolute-date' },
    { op: 'rewrite', targets: [p2.id], reason: 'retag', text: 'Use pnpm here.', tags: ['pnpm'] } ] });
  assert.equal(applied.status, 'committed', 'project changes apply at once by default');
  assert.deepEqual((await f.json('GET', '?sessionId=biz')).body, {});
  const run = (await f.json('GET')).body.runs.find(r => r.runId === applied.runId);
  assert.deepEqual(run.counts, { merge: 0, rewrite: 2, retire: 0, promote: 0, reinforce: 0 });
  // A manual run and a restored task go through the schedule; a removed task reports why it cannot run.
  assert.equal((await f.json('POST', '', { action: 'run', key })).body.code, 'no-task');
  await f.json('POST', '', { action: 'config', enabled: true });
  assert.equal((await f.json('POST', '', { action: 'run', key })).body.ok, true);
  const registry = () => f.json('GET').then(r => r.body.tasks.find(x => x.key === key));
  assert.equal((await registry()).managed, true);
  assert.equal((await f.json('POST', '', { action: 'snooze', hours: 24 })).status, 200);
  assert.deepEqual((await f.json('GET', '?sessionId=biz')).body, {}, 'legacy snooze has no visible effect');
  assert.equal((await f.json('POST', '', { action: 'restore', key })).status, 200);
  assert.equal((await registry()).managed, true);
  assert.equal(f.calls.length, 1);
  assert.equal((await f.json('POST', '', { action: 'run', key: 'nope' })).status, 400);
  assert.ok(p2.id && p3.id);
});

test('legacy pending system changes can only be reviewed in settings, even with automatic runs off', async t => {
  const f = await fixture(t), key = 'system', runId = newRunId(), now = Date.now();
  const text = 'Use a short introduction.', note = save(f.store, key, text);
  f.store(key, true, db => saveRun(db, { id:runId, scope:key, sessionId:'legacy', trigger:'manual', startedAt:now,
    finishedAt:now, expiresAt:now+86400000, status:'pending', operations:[{ op:'rewrite', state:'pending',
      targets:[{ id:note.id, version:note.version, text }], text:'Keep introductions brief.', tags:['intro'], reason:'tighten' }] }));
  f.setAgent('biz', { id:'biz', header:{ cwd:f.cwd } });
  assert.deepEqual((await f.json('GET', '?sessionId=biz')).body, {});
  const listed = (await f.json('GET')).body;
  assert.equal(listed.config.enabled, false);
  assert.equal(listed.runs.length, 0);
  assert.deepEqual(listed.pending.map(r => [r.key, r.runId, r.items[0].before]), [[key, runId, [text]]]);
  assert.deepEqual(notes(f.store, key), [text]);
  const decision = { action:'confirm', key, runId, accept:[0] };
  assert.equal((await f.json('POST', '', decision)).body.status, 'confirmed');
  assert.equal((await f.json('POST', '', decision)).body.status, 'confirmed');
  assert.deepEqual(notes(f.store, key), ['Keep introductions brief.']);
  assert.deepEqual((await f.json('GET')).body.pending, []);
  assert.equal((await f.json('POST', '', { action:'undo', key, runId })).body.status, 'undone');
  assert.deepEqual(notes(f.store, key), [text]);
});

test('a legacy mixed pending batch exposes undo for applied changes and closes pending review', async t => {
  const f = await fixture(t), key = f.key;
  const x = save(f.store, key, 'Keep release notes concise.');
  const y = save(f.store, key, 'Release on Fridays.');
  const r = { runId:newRunId() }, now = Date.now();
  f.store(key, true, db => {
    const [applied] = applyOperations(db, r.runId, [{ op:'rewrite', targets:[{ id:x.id, version:x.version }], text:'Write concise release notes.', tags:['release'], reason:'tighten' }]);
    saveRun(db, { id:r.runId, scope:'project', sessionId:'legacy', trigger:'manual', startedAt:now, finishedAt:now,
      expiresAt:now+86400000, status:'pending', operations:[applied, { op:'retire', state:'pending', targets:[{ id:y.id, version:y.version }], reason:'stale' }] });
  });
  assert.ok(notes(f.store, key).includes('Write concise release notes.'));
  assert.equal((await f.json('GET')).body.runs.find(row => row.runId === r.runId).undoable, true);
  assert.equal((await f.json('POST', '', { action: 'undo', key, runId: r.runId })).body.status, 'undone');
  assert.deepEqual(notes(f.store, key).sort(), ['Keep release notes concise.', 'Release on Fridays.']);
  assert.equal((await f.json('GET')).body.runs.find(row => row.runId === r.runId).status, 'undone');
});
