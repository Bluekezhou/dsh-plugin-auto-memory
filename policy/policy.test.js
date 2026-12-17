import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createFeature } from './index.js';

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let time = Date.UTC(2026, 4, 1, 23, 59, 59);
  const env = { now: () => time, store(key, write, fn) {
    assert.equal(key, 'system');
    if (!write) return fn(db);
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(db); db.exec('COMMIT'); return result; }
    catch (e) { db.exec('ROLLBACK'); throw e; }
  } };
  const feature = createFeature(env);
  const session = { id: 'private-session-id' };
  const call = (action, input = {}, target = session) => feature.handle(action, input, { session: target });
  return { feature, db, session, call, env, advance: ms => { time += ms; } };
}

test('project budget combines with profile limits atomically, survives old clients and rolls over in UTC',async t=>{
  const {feature,session,advance,env}=fixture(t);
  const a='a'.repeat(64), b='b'.repeat(64);
  const call=(action,input={})=>feature.handle(action,input,{session,keys:{project:a}});
  const state=await call('get');state.settings.limits.total=3;
  assert.ok((await call('save',{...state,projectLimit:-1})).error);
  const saved=await call('save',{...state,projectLimit:1});
  assert.equal(saved.projectUsed,0);
  assert.equal(feature.reserve('intent',a),true);
  assert.equal(feature.remaining('dream',a),false);
  assert.equal(createFeature(env).reserve('reflection',a),false);
  assert.equal(feature.reserve('dream','system'),true);
  assert.equal(feature.reserve('recall',b),true);
  assert.equal(feature.reserve('maintain',b),false);
  const old=await call('get');delete old.projectLimit;
  const kept=await call('save',old);
  assert.equal(kept.projectLimit,1);assert.equal(kept.projectUsed,1);assert.equal(kept.total,3);
  advance(2000);assert.equal(feature.remaining('dream',a),true);
  assert.equal((await call('get')).projectUsed,0);
  assert.equal(feature.reserve('dream',a),true);
});

test('legacy or absent database preserves defaults, invalid session fails closed', async t => {
  const { feature, session, env, call } = fixture(t);
  const absent = createFeature({ ...env, store: () => undefined });
  assert.deepEqual(await absent.handle('get', {}, { session }), await call('get'));
  for (const f of [feature, absent]) {
    assert.equal(f.mode(session), 'standard'); assert.equal(f.mode({}), 'paused');
    assert.equal(f.dreamBudget(), 12); assert.equal(f.shouldDream({}), true);
    assert.equal(f.model('maintain'), undefined);
  }
  assert.equal(absent.reserve('intent'), false);
});

test('session overrides survive reopening, cannot target other sessions and can be cleared', async t => {
  const { feature, env, db, session, call } = fixture(t);
  const other = { id: 'other' };
  const data = await call('get');
  data.settings.mode = 'explicit'; data.override = 'local'; data.sessionId = other.id;
  const saved = await call('save', data);
  assert.equal(feature.mode(), 'explicit'); assert.equal(feature.mode(other), 'explicit');
  assert.equal(createFeature(env).mode(session), 'local');
  assert.ok((await call('save', data, other)).error);
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM memory_policy').all()).includes(session.id), false);
  await call('save', { ...saved, override: null });
  assert.equal(feature.mode(session), 'explicit');
});

test('concurrent editors cannot undo a newer pause, even when editing a different session', async t => {
  const { feature, call, session } = fixture(t);
  const other = { id: 'second' };
  const stale = await call('get', {}, other);
  const fresh = await call('get');
  fresh.settings.mode = 'paused';
  await call('save', fresh);
  stale.override = 'standard';
  assert.ok((await call('save', stale, other)).error);
  assert.equal(feature.mode(other), 'paused');
  assert.equal(feature.mode(session), 'paused');
});

test('limits count successful reservations only; total, per-kind, reset and persisted counts', async t => {
  const { feature, env, call, advance } = fixture(t);
  const f2 = createFeature(env);
  const data = await call('get');
  Object.assign(data.settings.limits, { total: 4, intent: 0, recall: 1 });
  await call('save', data);
  assert.equal(feature.reserve('unknown'), false);
  assert.equal(feature.reserve('intent'), false);
  assert.equal(feature.reserve('recall'), true);
  assert.equal(f2.reserve('recall'), false);
  for (const k of ['maintain', 'dream', 'reflection']) assert.equal(feature.reserve(k), true);
  assert.equal(f2.reserve('dream'), false);
  const current = await call('get');
  assert.deepEqual(current.counts, { intent: 0, recall: 1, maintain: 1, dream: 1, reflection: 1 });
  assert.equal((await call('save', { ...current, counts: {}, total: 0 })).total, 4);
  advance(1000);
  assert.equal((await call('get')).total, 0);
  assert.equal(f2.reserve('recall'), true);
  assert.equal((await call('get')).day, '2026-05-02');
});

test('only maintenance accepts a model; adaptive gate batches modest changes but allows retries', async t => {
  const { feature, env, call, advance } = fixture(t);
  const input = await call('get');
  const model = { provider: 'configured-provider', model: 'org/model:1.1' };
  Object.assign(input.settings, { adaptive: true, dreamBudget: 3, models: { maintain: model } });
  await call('save', input);
  assert.deepEqual(feature.model('maintain'), model);
  for (const k of ['intent', 'dream', 'reflection', 'recall', 'constructor']) assert.equal(feature.model(k), undefined);
  assert.equal(feature.dreamBudget(), 3);
  const state = { active: 500, changesSince: 1, lastDreamAt: env.now() };
  assert.equal(feature.shouldDream(state), false);
  for (const patch of [{ active: 10 }, { changesSince: 10 }, { lastDreamAt: null }, { morePending: true }, { lastStatus: 'failed' }])
    assert.equal(feature.shouldDream({ ...state, ...patch }), true);
  advance(7 * 86400000);
  assert.equal(feature.shouldDream(state), true);
  assert.equal(feature.shouldDream({ ...state, changesSince: 0 }), false);
});

test('invalid saves do not weaken policy or add routes and unknown actions cannot execute', async t => {
  const { call, feature } = fixture(t);
  const input = await call('get');
  const initial = input.settings;
  const model = { provider: 'test', model: 'm' };
  for (const patch of [{ mode: 'auto' }, { adaptive: 1 }, { dreamBudget: 0 }, { dreamBudget: 13 },
    { limits: { ...initial.limits, total: -1 } }, { limits: { ...initial.limits, recall: 0.5 } },
    { models: { maintain: model, dream: model } }, { models: { maintain: { ...model, apiKey: 'test' } } },
    { models: { maintain: { ...model, provider: 'https://example.com' } } }])
    assert.ok((await call('save', { ...input, override: 'paused', settings: { ...initial, ...patch } })).error);
  assert.ok((await call('save', { ...input, override: 'invalid' })).error);
  assert.ok((await call('reserve', input)).error);
  assert.deepEqual(await call('get'), input);
  assert.equal(feature.mode(), 'standard');
});

test('storage failures, corrupt policy and counters deny work', async t => {
  const { feature, db, env } = fixture(t);
  const broken = createFeature({ ...env, store() { throw Error('unavailable'); } });
  assert.equal(feature.reserve('intent'), true);
  db.exec("UPDATE memory_daily SET counts='{}'");
  assert.equal(feature.reserve('intent'), false);
  db.exec("UPDATE memory_policy SET value='{}'");
  for (const f of [broken, feature]) {
    assert.equal(f.mode(), 'paused'); assert.equal(f.reserve('maintain'), false);
    assert.equal(f.model('maintain'), undefined); assert.equal(f.dreamBudget(), 0);
    assert.equal(f.shouldDream({}), false);
  }
});
