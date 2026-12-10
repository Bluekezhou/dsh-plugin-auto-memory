import assert from 'node:assert/strict';
import test from 'node:test';
import { readDream, parseDreamUpdate, withDreamUpdate, DREAM_DEFAULTS } from './dream-settings.js';
import { getModelOptions, readDreamSettings, modifyDreamSettings } from './settings.js';

test('missing or malformed Dream settings fall back to the safe defaults', () => {
  const d = readDream(null);
  assert.deepEqual(d, { config: DREAM_DEFAULTS, tasks: {} });
  assert.equal(readDream({ payload: { DREAM: { enabled: 'yes', minHours: 1, cadence: 'hourly', confirm: 'x', tasks: [] } } }).config.enabled, false, 'auto-dream is off until the owner turns it on');
  const saved = readDream({ payload: { DREAM: { enabled: true, minHours: 48, minSessions: 3, cadence: 'daily', confirm: { project: true, system: false }, snoozeUntil: 5,
    tasks: { system: { id: 'schedule-1', scope: 'system', title: 't' }, ['z'.repeat(64)]: { id: 'bad key' }, abc: { id: 'x' }, ['a'.repeat(64)]: { id: 'schedule-2', cwd: '/p', removed: true } } } } });
  assert.deepEqual(saved.config, { enabled: true, minHours: 48, minSessions: 3, cadence: 'daily', confirm: { project: true, system: false }, snoozeUntil: 5 });
  assert.deepEqual(saved.tasks, { system: { id: 'schedule-1', scope: 'system', title: 't' }, ['a'.repeat(64)]: { id: 'schedule-2', scope: 'project', title: '', cwd: '/p', removed: true } });
});

test('a settings update is validated as a whole and maps onto the two confirmation switches', () => {
  assert.deepEqual(parseDreamUpdate({ enabled: true, minHours: 12, minSessions: 8, cadence: 'off', confirmProject: true, confirmSystem: false }),
    { enabled: true, minHours: 12, minSessions: 8, cadence: 'off', confirmProject: true, confirmSystem: false });
  for (const bad of [null, {}, { enabled: 1 }, { minHours: 5 }, { minSessions: 51 }, { cadence: 'hourly' }, { tasks: {} }, { snoozeUntil: 9 }]) assert.equal(parseDreamUpdate(bad), null);
  const next = withDreamUpdate(DREAM_DEFAULTS, { enabled: true, confirmProject: true });
  assert.deepEqual(next, { ...DREAM_DEFAULTS, enabled: true, confirm: { project: true, system: true } });
});

test('Dream settings share the model record: writing one keeps the other readable', async () => {
  const jev = { baseUrl: 'https://example.org/v1', model: 'jev', apiKey: 'k' };
  let record = { kind: 'grant', payload: { version: 1, JEV: jev } };
  const ctx = { get: k => (k === 'credentials' ? { readRecord: async () => record, modifyRecord: async (_n, fn) => (record = await fn(record)) } : undefined) };
  assert.deepEqual(await readDreamSettings(ctx), { config: DREAM_DEFAULTS, tasks: {} });
  const saved = await modifyDreamSettings(ctx, cur => ({ config: { ...cur.config, enabled: true }, tasks: { ...cur.tasks, system: { id: 'schedule-9', scope: 'system', title: '系统' } } }));
  assert.equal(saved.config.enabled, true);
  assert.equal(saved.tasks.system.id, 'schedule-9');
  assert.deepEqual(await getModelOptions(ctx, 'JEV'), jev);
  assert.equal((await modifyDreamSettings(ctx, cur => cur)).tasks.system.id, 'schedule-9', 'an unrelated write keeps the registry');
  await assert.rejects(modifyDreamSettings({ get: () => undefined }, cur => cur));
});
