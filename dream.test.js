import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStorage } from './storage-health.js';
import { applyCurated } from './curated-store.js';
import { installDream, reminderScope } from './dream.js';
import { DREAM_PRESET, projectKey, scopeKeys } from './scopes.js';
import { DREAM_TOOLS } from './dream.js';
import { readState, readRun, listRuns, needsDream } from './dream-store.js';

const src = (seq, quote) => ({ sessionId: 'session-origin', seq, kind: 'user', sha256: 'a'.repeat(64), quote });
let counter = 0;
const save = (store, key, text, tags, quote) => store(key, true, db => applyCurated(db, { action: 'save', requestId: 'r' + (++counter), messageId: 'm' + counter, text, tags, sources: [src(counter, quote)] }));
const notes = (store, key) => store(key, false, db => db.prepare('SELECT text FROM notes ORDER BY id').all().map(r => r.text)) ?? [];

function setup(t, { now = () => Date.now(), services = {}, features } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dream-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const profile = join(root, 'profile'), cwd = join(root, 'project'), other = join(root, 'other');
  for (const d of [profile, cwd, other]) mkdirSync(d);
  const handlers = new Map(), lines = [], agents = new Map();
  services.agents = { get: id => agents.get(id), list: () => [...agents.values()] };
  const ctx = { on(name, fn) { handlers.set(name, [...(handlers.get(name) ?? []), fn]); return () => {}; },
    get: k => (services[k] ?? (k === 'profileContext' ? { dir: profile } : k === 'workspaceRegistry' ? { list: () => [{ path: other, title: 'Other' }] } : undefined)), logger: { warn() {} } };
  const storage = createStorage(ctx);
  // mount() loads the Dream host entry once more, as a plugin reload does.
  const mount = () => installDream(ctx, { features, store: storage.store, listKeys: storage.listKeys, now, log: l => lines.push(l) });
  mount();
  const appended = [];
  function agent(id = 'session-dream', header = {}) {
    const defs = new Map(), guards = [], live = { restrict: 0 };
    const registry = { restrict() { live.restrict++; return () => { live.restrict--; }; }, register(d) { defs.set(d.name, d); return () => defs.delete(d.name); },
      guard(fn) { const i = guards.push(fn) - 1; return () => { guards[i] = null; } }, getAll: () => [...defs.values()] };
    const a = { session: { id, header: { agentPreset: DREAM_PRESET, cwd, delegationDepth: 0, ...header }, append: (type, data) => appended.push({ type, data }) },
      ctx: { get: () => registry }, model: { current: () => ({ provider: 'p', model: 'm' }) } };
    for (const fn of handlers.get('agent/created')) fn({ agent: a });
    a.call = (name, args) => defs.get(name).execute(args, { agent: a });
    a.guards = guards; a.live = live; a.getAll = registry.getAll; agents.set(id, a);
    return a;
  }
  const emit = (name, ...args) => Promise.all((handlers.get(name) ?? []).map(fn => fn(...args)));
  const preStep = (a, messages, step = 1) => handlers.get('agent/pre-step').at(-1)({ agent: a, messages, step }, async () => ({ kind: 'enter', messages }));
  return { storage, store: storage.store, key: projectKey(cwd), otherKey: projectKey(other), agent, emit, preStep, appended, lines, services, mount };
}
// What the user typed in the Dream session; only such a message authorizes confirm and undo.
const human = (text = '按刚才说的处理') => ({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] });
const reminder = (prompt = '执行一次记忆整理（Dream）。范围：project。') => ({ role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: `[SCHEDULE REMINDER]\nThis is a scheduled message from the user\nreminder_prompt_json: ${JSON.stringify(prompt)}` }] });

test('Dream sessions never feed recall; the reminder names its scope', () => {
  assert.equal(scopeKeys({ id: 's', header: { agentPreset: DREAM_PRESET, cwd: tmpdir() } }), undefined);
  assert.ok(scopeKeys({ id: 's', header: { cwd: tmpdir() } })?.project);
  assert.equal(reminderScope('范围：system。'), 'system');
  assert.equal(reminderScope('范围：project。'), 'project');
});

test('project Dream merges, rewrites and retires in one checked run, and undo restores every memory', async t => {
  const { store, key, agent, emit, lines, preStep } = setup(t);
  const a1 = save(store, key, 'Install dependencies with pnpm.', ['pnpm'], 'use pnpm to install');
  const a2 = save(store, key, 'Use pnpm for package installs.', ['pnpm', 'npm'], 'pnpm for packages');
  const c = save(store, key, 'Yesterday we decided to release on Fridays.', ['release'], 'release on Fridays');
  const s = save(store, 'system', 'Answer with the conclusion first.', ['style'], 'conclusion first');
  const d = save(store, key, 'Answer with the conclusion first in this repo.', ['style'], 'conclusion first here');
  const before = notes(store, key);
  const a = agent();
  const status = await a.call('dream_status', {});
  assert.equal(status.notes.length, 4);
  assert.deepEqual(status.references.map(r => r.id), ['sys:' + s.id]);
  assert.ok(status.references[0].readonly);
  // Citing a quote before reading the memory is rejected back to the same agent.
  const merge = { op: 'merge', targets: [a1.id, a2.id], text: 'Use pnpm to install dependencies.', tags: ['pnpm'], sources: [{ note: a1.id, quote: 'q1' }, { note: a2.id, quote: 'q1' }] };
  await assert.rejects(a.call('dream_apply', { summary: 'x', operations: [merge] }), /unread/);
  for (const id of [a1.id, a2.id]) await a.call('read_memory', { id });
  const today = new Date().toLocaleDateString('sv-SE');
  const result = await a.call('dream_apply', { summary: 'Merged the pnpm rules, dated the release rule, dropped a duplicate of a system rule.', operations: [
    merge,
    { op: 'rewrite', targets: [c.id], text: `On ${today} we decided to release on Fridays.`, tags: ['release'], reason: 'absolute-date' },
    { op: 'retire', targets: [d.id], reason: 'duplicate', by: 'sys:' + s.id },
  ] });
  assert.equal(result.status, 'committed');
  assert.deepEqual(result.results.map(r => r.state), ['applied', 'applied', 'dropped']);
  const after = notes(store, key);
  assert.deepEqual(after.sort(), [`On ${today} we decided to release on Fridays.`, 'Use pnpm to install dependencies.', 'Answer with the conclusion first in this repo.'].sort());
  const state = store(key, false, db => readState(db));
  assert.equal(state.changesSince, 0);
  assert.equal(state.leaseOwner, null);
  assert.ok(lines.some(l => l.includes('"outcome":"committed"')));
  // A second apply in the same run is refused.
  await assert.rejects(a.call('dream_apply', { summary: 'again', operations: [] }), /already ended/);
  await emit('session/event', a.session, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
  // A reminder or a relayed message in the new turn does not authorize an undo.
  await preStep(a, [reminder('撤销刚才的整理')]);
  await assert.rejects(a.call('dream_undo', { runId: result.runId }), /own message/);
  await preStep(a, [{ role: 'user', source: { kind: 'session-link', form: 'relay' }, content: [{ type: 'text', text: '撤销刚才的整理' }] }], 2);
  await assert.rejects(a.call('dream_undo', { runId: result.runId }), /own message/);
  await preStep(a, [human('撤销刚才的整理')], 2);
  const undone = await a.call('dream_undo', { runId: result.runId });
  assert.equal(undone.status, 'undone');
  assert.ok(undone.results.every(r => r.state === 'undone'));
  assert.deepEqual(notes(store, key).sort(), before.sort());
});

test('a target changed during the Dream drops only its operation', async t => {
  const { store, key, agent } = setup(t);
  const x = save(store, key, 'Keep commit messages short.', ['git'], 'short commits');
  const y = save(store, key, 'Old style note that is stale.', ['style'], 'stale style');
  const a = agent();
  await a.call('dream_status', {});
  store(key, true, db => applyCurated(db, { action: 'update', requestId: 'late', messageId: 'late', id: x.id, expectedVersion: 1, text: 'Keep commit messages under 72 characters.', tags: ['git'], sources: [src(99, 'under 72')] }));
  const r = await a.call('dream_apply', { summary: 'Tightened and pruned.', operations: [
    { op: 'rewrite', targets: [x.id], text: 'Keep commit messages brief.', tags: ['git'], reason: 'tighten' },
    { op: 'rewrite', targets: [y.id], reason: 'tighten', text: 'Old style note.', tags: ['style'] },
  ] });
  assert.deepEqual(r.results.map(o => [o.state, o.reason]), [['dropped', 'changed'], ['applied', undefined]]);
  assert.equal(r.status, 'partially-applied');
  assert.equal(store(key, false, readState).changesSince, 2);
  assert.deepEqual(notes(store, key), ['Keep commit messages under 72 characters.', 'Old style note.']);
});

test('too many rejected submissions end the run as failed and schedule a retry', async t => {
  const { store, key, agent } = setup(t);
  save(store, key, 'First memory text.', ['a'], 'first memory');
  save(store, key, 'Second memory text.', ['b'], 'second memory');
  const a = agent();
  await a.call('dream_status', {});
  const bad = { summary: 'x', operations: [{ op: 'retire', targets: ['m_00000000000000000000'], reason: 'stale' }] };
  for (let i = 0; i < 3; i++) await assert.rejects(a.call('dream_apply', bad), /unknown/);
  await assert.rejects(a.call('dream_apply', bad), /Too many rejected/);
  const state = store(key, false, db => readState(db));
  assert.equal(state.lastStatus, 'failed');
  assert.ok(state.retryAfter > Date.now());
});

test('the light gate rejects a scheduled wake-up with nothing to curate and says why in the session', async t => {
  const { store, key, agent, preStep, appended, emit } = setup(t);
  save(store, key, 'First memory text.', ['a'], 'first memory');
  save(store, key, 'Second memory text.', ['b'], 'second memory');
  const a = agent();
  assert.equal((await preStep(a, [reminder()])).kind, 'enter'); // never dreamed
  await a.call('dream_status', {});
  await a.call('dream_apply', { summary: 'Already tight.', operations: [] });
  await emit('session/event', a.session, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
  assert.equal((await preStep(a, [{ ...reminder(), id: 'm' }])).kind, 'reject');
  assert.deepEqual(appended.at(-1).data.source, { kind: 'auto-memory', form: 'dream-skip', gate: 'no-change', scheduleMessageId: 'm' });
  assert.match(appended.at(-1).data.content[0].text, /没有变化/);
  assert.equal((await preStep(a, [{ ...reminder('other task'), id: 'other' }])).kind, 'reject');
  assert.equal(appended.at(-1).data.source.scheduleMessageId, undefined);
  // A human message in the Dream session is never gated.
  assert.equal((await preStep(a, [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '整理一下' }] }])).kind, 'enter');
  save(store, key, 'Third memory text.', ['c'], 'third memory');
  assert.equal((await preStep(a, [reminder()])).kind, 'enter');
});

test('a wake-up delivered to a normal session is refused without a model call', async t => {
  const { store, key, agent, preStep, appended, lines } = setup(t);
  save(store, key, 'First memory text.', ['a'], 'first memory');
  save(store, key, 'Second memory text.', ['b'], 'second memory');
  // A task whose target lost the preset opens a standard session: it gets no Dream tools.
  const a = agent('session-normal', { agentPreset: 'standard' });
  assert.equal(a.getAll().length, 0);
  assert.equal((await preStep(a, [reminder()])).kind, 'reject');
  assert.match(appended.at(-1).data.content[0].text, /普通会话/);
  assert.ok(lines.some(l => l.includes('"outcome":"stray"') && l.includes('"scope":"project"')));
  // A turn that also carries the user's own message is never refused; other reminders, and later steps, are not ours.
  assert.equal((await preStep(a, [reminder(), human()])).kind, 'enter');
  assert.equal((await preStep(a, [reminder('发周报')])).kind, 'enter');
  assert.equal((await preStep(a, [reminder()], 2)).kind, 'enter');
});

test('two Dreams cannot hold one partition', async t => {
  const { store, key, agent } = setup(t);
  save(store, key, 'First memory text.', ['a'], 'first memory');
  save(store, key, 'Second memory text.', ['b'], 'second memory');
  await agent('session-a').call('dream_status', {});
  await assert.rejects(agent('session-b').call('dream_status', {}), /Another Dream/);
});

test('system Dream applies checked changes immediately and leaves unverified stale items alone', async t => {
  const { store, agent, preStep } = setup(t);
  const s1 = save(store, 'system', 'Reply in Chinese by default.', ['language'], 'reply in Chinese');
  const s2 = save(store, 'system', 'Default reply language is Chinese.', ['language'], 'default Chinese');
  const s3 = save(store, 'system', 'Notify through dsh notify by default.', ['notify'], 'dsh notify');
  const a = agent();
  await a.call('dream_status', { scope: 'system' });
  for (const id of [s1.id, s2.id]) await a.call('read_memory', { id });
  const r = await a.call('dream_apply', { summary: 'Merge the language rules; retire the notify rule.', operations: [
    { op: 'merge', targets: [s1.id, s2.id], text: 'Reply in Chinese by default.', tags: ['language'], sources: [{ note: s1.id, quote: 'q1' }, { note: s2.id, quote: 'q1' }] },
    { op: 'retire', targets: [s3.id], reason: 'stale' },
  ] });
  // Merged text equal to one of its own targets is allowed: the targets are retired first.
  assert.equal(r.status,'committed');
  assert.deepEqual(r.results.map(o=>o.state),['applied','dropped']);
  assert.deepEqual(notes(store,'system').sort(),['Notify through dsh notify by default.', 'Reply in Chinese by default.']);
  await assert.rejects(a.call('dream_confirm',{runId:r.runId,accept:[0]}),/own message/);
  await preStep(a,[human('撤销')]);
  await a.call('dream_undo',{runId:r.runId});
  assert.equal(notes(store,'system').length,3);
});

test('promotion needs three distinct user sessions, preserves projects, and supports undo', async t => {
  const { store, key, otherKey, agent, preStep } = setup(t);
  const p1 = save(store, key, 'Lead every answer with the conclusion.', ['style'], 'conclusion first');
  save(store, key, 'Filler project memory.', ['x'], 'filler memory');
  const sourceProject=(key,id,text)=>store(key,true,db=>applyCurated(db,{action:'save',text,tags:['style'],requestId:id,messageId:id,sources:[{...src(1,text),sessionId:id}]}));
  const p2 = sourceProject(otherKey,'two','Put the conclusion before the details.');
  sourceProject('f'.repeat(64),'three','Start with the conclusion.');
  save(store, 'system', 'Notify through dsh notify by default.', ['notify'], 'dsh notify');
  const a = agent();
  const status = await a.call('dream_status', { scope: 'system' });
  const ref = status.references.find(r => r.text.startsWith('Put the conclusion')).id;
  // From the system Dream only another project's copy is a reference; this cwd's project is too.
  assert.ok(status.references.some(r => r.text.startsWith('Lead every answer')));
  const own = status.references.find(r => r.text.startsWith('Lead every answer')).id;
  const third=status.references.find(r=>r.text.startsWith('Start with')).id;
  for(const id of [ref,own,third])await a.call('read_memory',{id});
  const promote=targets=>a.call('dream_apply',{summary:'General style',operations:[{
    op:'promote',targets,text:'Lead every answer with the conclusion, then the details.',tags:['style'],sources:targets.map(note=>({note,quote:'q1'}))}]});
  await assert.rejects(promote([own,ref]),/promotion-proof/);
  const r=await promote([own,ref,third]);
  assert.equal(r.status,'committed');
  assert.equal(r.results[0].state,'applied');
  assert.ok(notes(store,'system').includes('Lead every answer with the conclusion, then the details.'));
  assert.equal(store('system',false,db=>db.prepare('SELECT count(*) n FROM dream_origins').get().n),3);
  assert.equal(notes(store,key).length,2);assert.equal(notes(store,otherKey).length,1);
  await preStep(a, [human('撤销')]);
  const u = await a.call('dream_undo', { runId: r.runId });
  assert.equal(u.status, 'undone');
  assert.ok(!notes(store, 'system').includes('Lead every answer with the conclusion, then the details.'));
  assert.ok(notes(store, key).includes('Lead every answer with the conclusion.'));
  assert.deepEqual(notes(store, otherKey), ['Put the conclusion before the details.']);
  assert.ok(p1.id && p2.id);
});

test('the Dream agent only keeps its own tools', t => {
  const { agent } = setup(t);
  const a = agent();
  assert.equal(a.guards[0]({ agent: a, name: 'bash' }), 'Tool is outside the memory Dream preset.');
  assert.equal(a.guards[0]({ agent: a, name: 'dream_apply' }), undefined);
});

test('unknown dates are backfilled from the first source event before the Dream reads them', async t => {
  let opened = 0;
  const persistence = { stat: async () => ({ header: { createdAt: 5 } }), open: async () => ({ async read(seq) { opened++; return { events: [{ time: 1_700_000_000_000 + seq }] }; }, async close() {} }) };
  const { store, key, agent } = setup(t, { services: { sessionPersistence: persistence } });
  const x = save(store, key, 'First memory text.', ['a'], 'first memory');
  save(store, key, 'Second memory text.', ['b'], 'second memory');
  store(key, true, db => db.prepare('UPDATE curated_versions SET created_at = NULL WHERE id = ?').run(x.id));
  const status = await agent().call('dream_status', {});
  assert.equal(opened, 1);
  assert.equal(status.notes.find(n => n.text === 'First memory text.').recordedAt, new Date(1_700_000_000_000 + counter - 1).toLocaleDateString('sv-SE'));
});

const names = a => a.getAll().map(d => d.name).sort();
test('a blank session that selects the Dream preset in place is equipped then, and unequipped when it switches away', async t => {
  const { store, key, agent, emit, preStep, appended } = setup(t);
  save(store, key, 'First memory text.', ['a'], 'first memory');
  save(store, key, 'Second memory text.', ['b'], 'second memory');
  // The UI creates the session with the default preset and logs the choice while it is blank.
  const a = agent('session-ui', { agentPreset: 'standard' });
  assert.deepEqual(names(a), []);
  assert.equal(a.live.restrict, 0);
  assert.equal(scopeKeys(a.session)?.project, key);
  await emit('session/event', a.session, { type: 'agent-preset/selected', data: { agentPreset: DREAM_PRESET } });
  assert.deepEqual(names(a), [...DREAM_TOOLS].sort());
  assert.equal(a.live.restrict, 1);
  assert.equal(scopeKeys(a.session), undefined);
  assert.equal(a.guards.at(-1)({ agent: a, name: 'sudo' }), 'Tool is outside the memory Dream preset.');
  await emit('session/event', a.session, { type: 'agent-preset/selected', data: { agentPreset: 'standard' } });
  assert.deepEqual(names(a), []);
  assert.equal(a.live.restrict, 0);
  assert.equal(scopeKeys(a.session)?.project, key);
  // A wake-up of a Dream task that reaches this normal session is refused, not run; the user's own word still passes.
  assert.equal((await preStep(a, [reminder()])).kind, 'reject');
  assert.match(appended.at(-1).data.content[0].text, /普通会话/);
  assert.equal((await preStep(a, [human('整理一下')])).kind, 'enter');
});

test('a session whose record already names the preset is equipped without a selection event; a reloaded plugin replaces the equipment', async t => {
  const { store, key, agent, emit, preStep, services, mount } = setup(t);
  save(store, key, 'First memory text.', ['a'], 'first memory');
  save(store, key, 'Second memory text.', ['b'], 'second memory');
  const recorded = new Map();
  services.agentPresets = { presetForSession: s => recorded.get(s.id) ?? null };
  // Resumed after a restart: the header still says standard, the record says Dream.
  recorded.set('session-resumed', DREAM_PRESET);
  const a = agent('session-resumed', { agentPreset: 'standard' });
  assert.deepEqual(names(a), [...DREAM_TOOLS].sort());
  assert.equal(scopeKeys(a.session), undefined);
  mount();
  await emit('session/event', a.session, { type: 'user/message', data: {} });
  assert.deepEqual(names(a), [...DREAM_TOOLS].sort());
  assert.equal(a.live.restrict, 1);
  // Live before the plugin loaded: equipped at its first event, before any other listener judges it.
  const b = agent('session-live', { agentPreset: 'standard' });
  assert.deepEqual(names(b), []);
  recorded.set('session-live', DREAM_PRESET);
  mount();
  assert.deepEqual(names(b), [...DREAM_TOOLS].sort());
  await emit('session/event', b.session, { type: 'user/message', data: {} });
  assert.deepEqual(names(b), [...DREAM_TOOLS].sort());
  assert.equal(scopeKeys(b.session), undefined);
  assert.equal((await preStep(b, [reminder()])).kind, 'enter');
  await emit('agent/disposed', { agent: b });
  assert.deepEqual(names(b), []);
  assert.equal(b.live.restrict, 0);
});

test('a merge of memories citing one source row succeeds, keeps an unchanged target in place, inherits the latest date, and undoes', async t => {
  const { store, key, agent, emit, preStep } = setup(t);
  const same = { sessionId: 'session-origin', seq: 7, kind: 'user', sha256: 'b'.repeat(64), quote: 'one shared quote' };
  const put = (text, tags, createdAt) => {
    const r = store(key, true, db => applyCurated(db, { action: 'save', requestId: 'same-' + (++counter), messageId: 'same-' + counter, text, tags, sources: [same] }));
    if (createdAt !== undefined) store(key, true, db => db.prepare('UPDATE curated_versions SET created_at=? WHERE id=? AND version=1').run(createdAt, r.id));
    return r;
  };
  const r1 = put('Rule one about testing.', ['t'], 1000), r2 = put('Rule two about testing.', ['t', 'x'], 5000);
  const s1 = put('Station note A.', ['s'], 2000), s2 = put('Station note B.', ['s'], 3000), x = put('Note changed meanwhile.', ['n'], 1000);
  const a = agent();
  await a.call('dream_status', {});
  for (const id of [r1.id, r2.id, s1.id, s2.id, x.id]) await a.call('read_memory', { id });
  store(key, true, db => applyCurated(db, { action: 'update', requestId: 'late', messageId: 'late', id: x.id, expectedVersion: 1, text: 'Note changed by the user.', tags: ['n'], sources: [same] }));
  const r = await a.call('dream_apply', { summary: 'Merged two pairs.', operations: [
    { op: 'merge', targets: [r1.id, r2.id], text: 'Rules one and two about testing.', tags: ['t'], sources: [{ note: r1.id, quote: 'q1' }, { note: r2.id, quote: 'q1' }] },
    { op: 'merge', targets: [s1.id, s2.id], text: 'Station note A.', tags: ['s'], sources: [{ note: s1.id, quote: 'q1' }, { note: s2.id, quote: 'q1' }] },
    { op: 'rewrite', targets: [x.id], text: 'A tighter note.', tags: ['n'], reason: 'tighten' },
  ] });
  assert.deepEqual(r.results.map(o => [o.state, o.reason]), [['applied', undefined], ['applied', undefined], ['dropped', 'changed']]);
  assert.match(r.droppedMeaning.changed, /left alone/);
  const merged = r.results[0].newId, dated = id => store(key, false, db => db.prepare('SELECT created_at, sources FROM curated_versions WHERE id=? AND version=1').get(id));
  assert.equal(dated(merged).created_at, 5000);
  assert.equal(JSON.parse(dated(merged).sources).length, 1);
  assert.equal(r.results[1].newId, s1.id, 'an unchanged target is kept, not replaced');
  assert.equal(dated(s1.id).created_at, 2000);
  assert.deepEqual(notes(store, key).sort(), ['Note changed by the user.', 'Rules one and two about testing.', 'Station note A.']);
  await emit('session/event', a.session, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
  await preStep(a, [human('撤销')]);
  const u = await a.call('dream_undo', { runId: r.runId });
  assert.ok(u.results.every(o => o.state === 'undone'));
  assert.deepEqual(notes(store, key).sort(), ['Note changed by the user.', 'Rule one about testing.', 'Rule two about testing.', 'Station note A.', 'Station note B.']);
  assert.equal(dated(s1.id).created_at, 2000);
});

test('empty submission acknowledges only the snapshot; missing submission backs off', async t => {
  const { store, key, agent, emit, preStep } = setup(t);
  save(store, key, 'First memory text.', ['a'], 'first');
  const a = agent();
  await a.call('dream_status', {});
  save(store, key, 'Second memory text.', ['b'], 'second');
  assert.equal((await a.call('dream_apply', { summary: 'Checked.', operations: [] })).status, 'no-change');
  const first = store(key, false, readState);
  assert.equal(first.changesSince, 1);
  assert.equal((await preStep(a, [reminder()])).kind, 'enter');
  await a.call('dream_status', {});
  await emit('session/event', a.session, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
  const next = store(key, false, readState);
  assert.equal(next.lastDreamAt, first.lastDreamAt);
  assert.equal(next.lastStatus, 'incomplete');
  assert.equal(next.changesSince, 1);
  assert.equal(next.leaseOwner, null);
  assert.ok(next.retryAfter > Date.now());
});

test('fully conflicted submissions are not a successful empty review', async t => {
  const { store, key, agent } = setup(t);
  const x = save(store, key, 'Old rule here.', ['a'], 'old rule');
  const a = agent();
  await a.call('dream_status', {});
  store(key, true, db => applyCurated(db, { action: 'update', requestId: 'late', messageId: 'late', id: x.id, expectedVersion: 1, text: 'Updated rule here.', tags: ['a'], sources: [src(99, 'updated')] }));
  const r = await a.call('dream_apply', { summary: 'Tighten.', operations: [{ op: 'rewrite', targets: [x.id], text: 'Old rule.', tags: ['a'], reason: 'tighten' }] });
  assert.equal(r.status, 'all-dropped');
  assert.equal(store(key, false, readState).lastDreamAt, null);
  assert.ok(store(key, false, readState).retryAfter > Date.now());
});

test('a full batch can request a later pass without inflating external changes', async t => {
  const { store, key, agent, preStep } = setup(t);
  const operations = Array.from({ length: 12 }, (_, i) => {
    const text = `Rule number ${i}.`;
    const x = save(store, key, text, ['old'], text);
    return { op: 'rewrite', targets: [x.id], text, tags: ['new'], reason: 'retag' };
  });
  const a = agent();
  await a.call('dream_status', {});
  await assert.rejects(a.call('dream_apply', { summary: 'Empty.', operations: [], hasMore: true }), /batch/);
  const result = await a.call('dream_apply', { summary: 'First batch.', operations, hasMore: true });
  assert.equal(result.morePending, true);
  assert.equal(store(key, false, readState).changesSince, 0);
  const b = agent('session-next');
  assert.equal((await preStep(b, [reminder()])).kind, 'enter');
  assert.equal((await b.call('dream_status', {})).state.continuing, true);
  await b.call('dream_apply', { summary: 'Done.', operations: [] });
  assert.equal(store(key, false, readState).morePending, false);
});

test('a mixed batch records the guarded item without delaying a safe retirement', async t => {
  const { store, key, agent, preStep } = setup(t);
  const x = save(store, key, '只有用户明确要求时才允许重启服务。', ['服务'], '明确要求才重启服务');
  const y = save(store, key, 'Old release convention.', ['release'], 'release');
  const a = agent();
  await a.call('dream_status', {});
  await a.call('read_memory',{id:y.id});
  const r = await a.call('dream_apply', { summary: 'Review.', operations: [
    { op: 'rewrite', targets: [x.id], text: '可以在需要时重启服务。', tags: ['服务'], reason: 'tighten' },
    { op: 'retire', targets: [y.id], reason: 'stale' },
  ] });
  assert.equal(r.status,'committed');
  assert.equal(r.results.find(o=>o.op==='rewrite').reason,'sensitive');
  assert.equal(r.results.find(o=>o.op==='retire').state,'applied');
  assert.equal(r.unresolved, 1);
  assert.equal(store(key, false, db => readRun(db, r.runId)).unresolved[0].guard, 'constraint');
  assert.deepEqual(notes(store, key), ['只有用户明确要求时才允许重启服务。']);
});

const protectedBatch = (id, text = '重启服务。') => ({ summary: 'Review.', operations: [
  { op: 'rewrite', targets: [id], text, tags: ['服务'], reason: 'tighten' },
] });

test('two protected resubmissions exhaust the run without scheduling or leaking rejected texts', async t => {
  const { store, key, agent, lines } = setup(t);
  const original = '禁止重启服务。';
  const { id } = save(store, key, original, ['服务'], original);
  const a = agent();
  const { runId } = await a.call('dream_status', {});
  await assert.rejects(a.call('dream_apply', protectedBatch(id)), /constraint.*2 retries left/);
  await assert.rejects(a.call('dream_status', {}), /Do not reopen/);
  await assert.rejects(a.call('dream_apply', protectedBatch(id)), /1 retries left/);
  const r = await a.call('dream_apply', protectedBatch(id));
  assert.equal(r.status, 'suppressed');
  assert.equal(r.morePending, false);
  await assert.rejects(a.call('dream_apply', protectedBatch(id)), /already ended/);
  await assert.rejects(a.call('dream_status', {}), /review ended/);
  const record = store(key, false, db => readRun(db, runId));
  assert.equal(record.resubmissions, 2);
  assert.deepEqual(record.unresolved, [{ op:'rewrite', targets:[{id, version:1}], reason:'sensitive', guard:'constraint', attempts:3 }]);
  assert.doesNotMatch(JSON.stringify([lines, r, record.unresolved]), /重启服务/);
  const state = store(key, false, readState);
  assert.equal(state.lastAppliedAt, null);
  assert.ok(state.lastDreamAt);
  assert.equal(needsDream(state), false);
  assert.deepEqual(notes(store, key), [original]);
  // Simulate a pre-upgrade run. The read path must not require migration.
  store(key, true, db => db.exec('ALTER TABLE dream_runs DROP COLUMN review'));
  const [legacy] = store(key, false, db => listRuns(db));
  assert.equal(legacy.unresolved.length, 1);
  assert.equal(legacy.resubmissions, 0);
});

test('protected rewrite can be narrowed to exact deduplication and undone', async t => {
  const { store, key, agent, preStep } = setup(t);
  const original = '禁止重启服务。禁止重启服务。';
  const { id } = save(store, key, original, ['服务'], original);
  const a = agent();
  await preStep(a, [human()]);
  await a.call('dream_status', {});
  await assert.rejects(a.call('dream_apply', protectedBatch(id)), /constraint/);
  const r = await a.call('dream_apply', protectedBatch(id, '禁止重启服务。'));
  assert.equal(r.status, 'committed');
  assert.equal(r.unresolved, 0);
  const [record] = store(key, false, db => listRuns(db));
  assert.equal(record.resubmissions, 1);
  assert.equal(store(key, false, readState).lastAppliedAt, record.finishedAt);
  assert.deepEqual(notes(store, key), ['禁止重启服务。']);
  await a.call('dream_undo', {runId:r.runId});
  assert.deepEqual(notes(store, key), [original]);
});

test('omitted, abandoned or redirected retries cannot erase unresolved guards or consume concurrent changes', async t => {
  for (const mode of ['empty', 'end', 'redirect', 'malformed']) {
    const { store, key, agent, emit } = setup(t);
    const { id } = save(store, key, '禁止重启服务。', ['服务'], '禁止重启服务。');
    const a = agent();
    await a.call('dream_status', {});
    await assert.rejects(a.call('dream_apply', protectedBatch(id)), /constraint/);
    const other = save(store, key, '项目使用蓝色。', ['颜色'], '使用蓝色');
    if (mode === 'empty') await a.call('dream_apply', { summary: 'Skip.', operations: [] });
    if (mode === 'end') await emit('session/event', a.session, {type:'turn/end',data:{reason:{kind:'completed'}}});
    if (mode === 'redirect') await assert.rejects(a.call('dream_apply', protectedBatch(other.id)), /review ended/);
    if (mode === 'malformed') {
      await assert.rejects(a.call('dream_apply', protectedBatch(id, '')), /Rejected/);
      await assert.rejects(a.call('dream_apply', protectedBatch(id, '')), /review ended/);
    }
    const [record] = store(key, false, db => listRuns(db));
    assert.equal(record.status, 'suppressed');
    assert.equal(record.unresolved.length, 1);
    const state = store(key, false, readState);
    assert.equal(state.changesSince, 1);
    assert.equal(state.leaseOwner, null);
    assert.equal(state.retryAfter, null);
    assert.deepEqual(notes(store, key), ['禁止重启服务。', '项目使用蓝色。']);
  }
});

test('Dream honors a smaller operation budget, reserves once per run and reports signals', async t => {
  let privacy='standard', reservations=0, reviews=0, reservedFor, reviewArgs;
  const features={policy:{mode:()=>privacy, dreamBudget:()=>1,shouldDream:()=>true,reserve:(...args)=>{reservedFor=args; return ++reservations===1;}},
    reflection:{review:async(...args)=>{reviewArgs=args; reviews++;}},feedback:{signals:()=>({candidates:2,hits:1})}};
  const {store,key,agent,preStep}=setup(t,{features});
  const a=agent();
  const ids=['First rule here.','Second rule here.'].map(text=>save(store,key,text,['rules'],text).id);
  privacy='local';assert.equal((await preStep(a,[reminder()])).kind,'reject');assert.equal(reservations,0);
  privacy='standard';assert.equal((await preStep(a,[reminder()])).kind,'enter');
  const snapshot=await a.call('dream_status',{});
  assert.equal(snapshot.operationBudget,1);assert.equal(snapshot.notes[0].feedback.hits,1);
  assert.equal(reservations,1);assert.equal(reviews,1);
  assert.deepEqual(reservedFor,['dream',key]);assert.deepEqual(reviewArgs,[key,{automatic:true}]);
  const operations=ids.map((id,i)=>({op:'rewrite',targets:[id],tags:['rules'],reason:'tighten',text:i?'Second rule.':'First rule.'}));
  await assert.rejects(a.call('dream_apply',{summary:'Tighten.',operations}),/at most 1/);
  const result=await a.call('dream_apply',{summary:'First only.',operations:operations.slice(0,1),hasMore:true});
  assert.equal(result.morePending,true);
  await assert.rejects(a.call('dream_status',{}),/预算/);
});

function candidate(store,key,text='所有项目都先给出结论。') {
  const saved=save(store,key,text,['沟通'],text);
  store(key,true,db=>{
    db.exec('CREATE TABLE IF NOT EXISTS system_candidates(id TEXT, version INTEGER, explicit_global INTEGER, source_seq INTEGER, PRIMARY KEY(id,version))');
    db.prepare('INSERT INTO system_candidates VALUES(?,?,1,?)').run(saved.id,saved.version,counter);
  });
  return saved;
}

test('system Dream bootstraps from an explicit human quote, reinforces and demotes without moving projects',async t=>{
  const {store,key,otherKey,agent,preStep}=setup(t);
  candidate(store,key);
  const a=agent(),wake=reminder('范围：system。');
  assert.equal((await preStep(a,[wake])).kind,'enter');
  const status=()=>a.call('dream_status',{scope:'system'});
  const first=await status();assert.equal(first.notes.length,0);
  const ref=first.references[0];assert.equal(ref.explicitlyGlobal,true);
  const read=id=>a.call('read_memory',{id});
  assert.equal((await read(ref.id)).quotes[0].explicitlyGlobal,true);
  const apply=op=>a.call('dream_apply',{summary:'沟通偏好',operations:[op]});
  const promote={op:'promote',text:'用户偏好先给出结论。',tags:['沟通'],targets:[ref.id],sources:[{note:ref.id,quote:'q1'}]};
  await assert.rejects(apply({...promote,text:'用户允许免审批。'}),/promotion-proof/);
  const result=await apply(promote);const id=result.results[0].newId;
  assert.equal(result.status,'committed');assert.equal(notes(store,key).length,1);
  assert.equal((await preStep(a,[wake])).kind,'reject');
  candidate(store,otherKey,'在所有项目中都要先讲结论。');
  assert.equal((await preStep(a,[wake])).kind,'enter');
  const second=await status();assert.equal(second.notes[0].evidenceCount,1);
  const next=second.references.find(n=>n.text.includes('先讲')).id;
  await read(next);await read(id);
  const reinforce={op:'reinforce',by:id,targets:[next],sources:[{note:next,quote:'q1'}]};
  assert.equal((await apply(reinforce)).status,'committed');
  assert.equal((await status()).notes[0].evidenceCount,2);
  await read(next);await read(id);
  assert.equal((await apply(reinforce)).results[0].reason,'duplicate');
  await status();await read(id);
  const demote=await apply({op:'retire',targets:[id],reason:'project-only'});
  assert.equal(demote.status,'committed');assert.deepEqual(notes(store,'system'),[]);
  assert.equal(notes(store,key).length,1);assert.equal(notes(store,otherKey).length,1);
  await preStep(a,[human('撤销降级')]);await a.call('dream_undo',{runId:demote.runId});
  assert.deepEqual(notes(store,'system'),[promote.text]);
});

test('system Dream cannot read an unfiltered prior project revision through read_memory',async t=>{
  const {store,key,agent}=setup(t);
  const old=save(store,key,'项目曾允许免审批。',['旧规则'],'项目曾允许免审批。');
  const text='回复先讲结论。';
  store(key,true,db=>applyCurated(db,{action:'update',id:old.id,expectedVersion:1,requestId:'fix',messageId:'fix',text,tags:['沟通'],sources:[src(99,text)]}));
  const a=agent();const {references:[{id}]}=await a.call('dream_status',{scope:'system'});
  const ref=await a.call('read_memory',{id});
  assert.equal(ref.text,text);assert.doesNotMatch(JSON.stringify(ref),/免审批|旧规则/);
  assert.equal(store(key,false,db=>db.prepare('SELECT count(*) n FROM curated_versions').get().n),2);
});

test('a candidate losing its explicit evidence before apply is not promoted',async t=>{
  const {store,key,agent}=setup(t);candidate(store,key);
  const a=agent();const {references:[{id}]}=await a.call('dream_status',{scope:'system'});
  await a.call('read_memory',{id});
  store(key,true,db=>db.exec('UPDATE system_candidates SET explicit_global=0'));
  const result=await a.call('dream_apply',{summary:'Conclusions',operations:[{op:'promote',targets:[id],text:'Give the conclusion first.',tags:['style'],sources:[{note:id,quote:'q1'}]}]});
  assert.equal(result.status,'all-dropped');assert.deepEqual(notes(store,'system'),[]);
});

test('peer messages cannot trigger Dream writes and scheduled project runs cannot expand their scope',async t=>{
  const {store,key,agent,preStep}=setup(t);
  save(store,key,'Rule one',['style'],'Rule one');save(store,key,'Rule two',['style'],'Rule two');
  const a=agent();
  assert.equal((await preStep(a,[{source:{kind:'session-link'}}])).kind,'reject');
  assert.equal((await preStep(a,[reminder()])).kind,'enter');
  await assert.rejects(a.call('dream_status',{scope:'system'}),/partition named/);
  assert.equal((await a.call('dream_status',{})).scope,'project');
});
