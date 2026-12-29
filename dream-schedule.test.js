import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDreamScheduler, installDreamScheduler, triggerGate, timingOf } from './dream-schedule.js';
import { createStorage } from './storage-health.js';
import { applyCurated } from './curated-store.js';
import { projectKey } from './scopes.js';
import { DREAM_PRESET } from './scopes.js';
import { readDream } from './dream-settings.js';

const src = n => ({ sessionId: 's', seq: n, kind: 'user', sha256: 'a'.repeat(64), quote: 'quote ' + n });
let counter = 0;
const save = (store, key, text) => store(key, true, db => applyCurated(db, { action: 'save', requestId: 'r' + (++counter), messageId: 'm' + counter, text, tags: ['t'], sources: [src(counter)] }));

function schedule() {
  const tasks = new Map(), calls = []; let n = 0;
  return { tasks, calls,
    async create(req) { const id = 'task-' + (++n); const task = { id, title: req.title, prompt: req.prompt, kind: req.timing.kind, timing: req.timing, status: 'active', target: req.target, scheduledAtLocal: '周日 04:00' }; tasks.set(id, task); calls.push(['create', req]); return task; },
    async list() { return { items: [...tasks.values()] }; },
    async edit({ id, action, patch }) { calls.push(['edit', id, action, patch]); if (action === 'delete') { tasks.delete(id); return { id, deleted: true }; } const t = tasks.get(id); if (!t) return { id, code: 'schedule_not_found' }; if ('active' in patch) t.status = patch.active ? 'active' : 'paused'; Object.assign(t, { timing: patch.timing ?? t.timing }, patch.target ? { target: patch.target } : {}); if (patch.timing) t.kind = patch.timing.kind; return t; },
    async run({ id }) { calls.push(['run', id]); const t = tasks.get(id); if (!t) return { id, code: 'schedule_not_found' }; if (t.last === 'now') return { id, code: 'schedule_execution_pending' }; t.last = 'now'; return t; },
    async view({ id }) { return tasks.get(id); } };
}
function fixture(t, { config = {}, sessions = [], workspaces, watch=false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dream-sched-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const profile = join(root, 'profile'), cwd = join(root, 'p'), thin = join(root, 'thin');
  for (const d of [profile, cwd, thin]) mkdirSync(d);
  const schedule2 = schedule(), lines = [], handlers = new Map();
  let clock = 1_800_000_000_000, record = { kind: 'grant', payload: { version: 1, DREAM: { enabled: true, minSessions: 2, ...config } } };
  const headers = sessions.map(([id, createdAt, dir, extra = {}], i) => ({ id, createdAt, cwd: dir ?? cwd, origin: undefined, delegationDepth: 0, ...extra }));
  const ctx = { on(name, fn) { handlers.set(name, [...(handlers.get(name) ?? []), fn]); }, get: k => (k === 'profileContext' ? { dir: profile } : k === 'schedule' ? schedule2 : k === 'credentials' ? { readRecord: async () => record, modifyRecord: async (_n, fn) => (record = await fn(record)) } :
    k === 'workspaceRegistry' ? workspaces?.(cwd,thin) ?? { list: () => [{ path: cwd, title: 'P' }, { path: thin, title: 'Thin' }], archivedSessionIds: [] } : k === 'sessionPersistence' ? { list: async () => headers.map(header => ({ header })) } : undefined) };
  let ready,fill;
  if(watch)ctx.inject=(_,fn)=>{ready=fn;};
  const storage = createStorage(ctx,watch ? k=>{fill=scheduler.ensureProjectTasks(k);} : undefined), key = projectKey(cwd), thinKey = projectKey(thin);
  const options = { store: storage.store, listKeys: storage.listKeys, readConfig: async () => readDream(record),
    modifyConfig: async change => { const next = await change(readDream(record)); record = { kind: 'grant', payload: { ...record.payload, DREAM: { ...next.config, tasks: next.tasks } } }; },
    now: () => clock, log: l => lines.push(l) };
  const scheduler = installDreamScheduler(ctx, options);
  const registry = async () => Object.keys((await options.readConfig()).tasks);
  return { scheduler, schedule: schedule2, store: storage.store, key, thinKey, cwd, thinDir: thin, lines, handlers, registry, headers, ready,fill:()=>fill, tick: ms => { clock += ms; }, setConfig: async patch => { record.payload.DREAM = { ...record.payload.DREAM, ...patch }; } };
}
const day = 1, hour = 3600_000;

test('project commits fill missing tasks without a turn, rollback, duplicate or wake-up',async t=>{
  const f=fixture(t,{watch:true});
  save(f.store,f.key,'First project convention.');
  const first=f.fill();assert.deepEqual(await first,{created:0});
  assert.throws(()=>f.store(f.key,true,db=>{db.exec("DELETE FROM notes");throw Error('rollback');}),/rollback/);
  f.store(f.key,true,db=>db.exec('CREATE TABLE metrics(n INTEGER)'));
  assert.equal(f.fill(),first);
  save(f.store,f.key,'Second project convention.');
  save(f.store,f.key,'Third project convention.');
  await Promise.all([f.fill(),f.scheduler.reconcile()]);
  assert.deepEqual(await f.registry(),[f.key]);
  assert.deepEqual(f.schedule.calls.map(c=>c[0]),['create']);
  const [id]=f.schedule.tasks.keys();f.schedule.tasks.delete(id);
  await f.scheduler.reconcile();
  save(f.store,f.key,'Fourth project convention.');await f.fill();
  assert.equal(f.schedule.tasks.size,0);
});

test('startup fills eligible workspaces only when enabled and preserves paused tasks',async t=>{
  const f=fixture(t,{watch:true,config:{enabled:false}});
  save(f.store,f.key,'First project convention.');save(f.store,f.key,'Second project convention.');await f.fill();
  assert.equal(f.schedule.tasks.size,0);
  await f.setConfig({enabled:true});f.ready();
  await f.scheduler.ensureProjectTasks(f.thinKey);
  assert.equal(f.schedule.tasks.size,1);
  const [task]=f.schedule.tasks.values();task.status='paused';
  f.ready();save(f.store,f.key,'Third project convention.');await f.fill();
  assert.equal(task.status,'paused');assert.equal(f.schedule.calls.length,1);
});

test('startup detaches legacy Dream targets once without resuming, waking or editing unrelated tasks', async t => {
  const f = fixture(t, {watch:true, config:{enabled:false}});
  await f.setConfig({tasks:{[f.key]:{id:'project',cwd:f.cwd},system:{id:'system',scope:'system'},[f.thinKey]:{id:'removed',removed:true}}});
  const legacy = {kind:'session',sessionId:'old'};
  for (const id of ['project','system','removed','other']) f.schedule.tasks.set(id, {
    id, status:'paused', kind:'daily', target:id==='system' ? {kind:'new_once',sessionId:'reserved',create:{agentPreset:DREAM_PRESET}} : legacy
  });
  f.ready(); f.ready(); await f.scheduler.ensureProjectTasks(f.key);
  assert.equal(f.schedule.calls.length,2);
  assert.ok(f.schedule.calls.every(([op,,,patch])=>op==='edit' && Object.keys(patch).join()==='target'));
  assert.deepEqual(f.schedule.tasks.get('project').target,{kind:'new',create:{cwd:f.cwd,agentPreset:DREAM_PRESET}});
  assert.deepEqual(f.schedule.tasks.get('system').target,{kind:'new',create:{agentPreset:DREAM_PRESET}});
  for (const id of ['removed','other']) assert.equal(f.schedule.tasks.get(id).target,legacy);
});

test('the event gate needs auto-dream on, enough memories, time, change and new sessions', () => {
  const base = { active: 3, leaseOwner: null, leaseUntil: null, retryAfter: null, lastDreamAt: 1000, changesSince: 1, lastStatus: 'committed' }, config = { enabled: true, minHours: 24, minSessions: 5 };
  const now = 1000 + 25 * hour;
  assert.equal(triggerGate({ state: base, sessions: 5, config, now }).ok, true);
  for (const [state, sessions, reason] of [[{ ...base, active: 1 }, 5, 'too-few'], [{ ...base, leaseOwner: 'x', leaseUntil: now + 1 }, 5, 'lease'], [{ ...base, retryAfter: now + 1 }, 5, 'retry-later'],
    [{ ...base, lastDreamAt: now - hour }, 5, 'too-soon'], [{ ...base, changesSince: 0 }, 5, 'no-change'], [base, 4, 'few-sessions']])
    assert.equal(triggerGate({ state, sessions, config, now }).reason, reason);
  assert.equal(triggerGate({ state: { ...base, changesSince: 0, lastStatus: 'failed' }, sessions: 5, config, now }).ok, true);
  // A never-dreamed partition has all of its sessions and memories to gain.
  assert.equal(triggerGate({ state: { ...base, lastDreamAt: null }, sessions: 5, config, now }).ok, true);
  assert.equal(triggerGate({ state: base, sessions: 5, config: { ...config, enabled: false }, now }).reason, 'disabled');
  assert.equal(timingOf('daily').kind, 'daily'); assert.equal(timingOf('weekly').kind, 'weekly');
});

test('reconcile keeps one paused task per partition with enough memories and none elsewhere', async t => {
  const f = fixture(t, { config: { enabled: false } });
  save(f.store, f.key, 'First memory text.'); save(f.store, f.key, 'Second memory text.');
  save(f.store, f.thinKey, 'Only one memory.'); save(f.store, 'system', 'A system memory.'); save(f.store, 'system', 'Another system memory.');
  assert.deepEqual(await f.scheduler.reconcile(), { created: 2 });
  assert.deepEqual((await f.registry()).sort(), [f.key, 'system'].sort());
  const made = f.schedule.calls.filter(c => c[0] === 'create').map(c => c[1]);
  assert.ok(made.every(r => r.target.kind === 'new'));
  assert.deepEqual(made.map(r => [r.title, r.prompt, r.target.create.agentPreset, r.timing.kind]),
    [['整理记忆 · 系统', '执行一次记忆整理（Dream）。范围：system。', DREAM_PRESET, 'weekly'], ['整理记忆 · P', '执行一次记忆整理（Dream）。范围：project。', DREAM_PRESET, 'weekly']]);
  assert.equal(made[0].target.create.cwd, undefined); assert.ok(made[1].target.create.cwd.endsWith('/p'));
  assert.equal(f.schedule.calls.filter(c => c[0] === 'edit' && c[2] === 'update' && c[3].active === false).length, 2, 'created paused while auto-dream is off');
  assert.deepEqual(await f.scheduler.reconcile(), { created: 0 });
  // Turning it on resumes the same tasks; a daily fallback rewrites their rule.
  await f.setConfig({ enabled: true, cadence: 'daily' });
  await f.scheduler.reconcile();
  assert.ok([...f.schedule.tasks.values()].every(x => x.status === 'active' && x.kind === 'daily'));
  await f.setConfig({ cadence: 'off' });
  await f.scheduler.reconcile();
  assert.ok([...f.schedule.tasks.values()].every(x => x.status === 'paused'));
  assert.deepEqual(f.lines.filter(l => l.includes('task-created')).length, 2);
});

test('0.4 Dream deduplicates project paths; only unambiguous main directories target a workspace', async t=>{
  const rows=[{id:'ws1',defaultEnvironmentId:'env1',title:'P'}];
  const f=fixture(t,{workspaces:(cwd,thin)=>({list:()=>rows,environments:{
    mainDirectory:()=>cwd,get:()=>({resources:[{kind:'dir',path:cwd},{kind:'dir',path:thin}]})
  }})});
  for(const key of [f.key,f.thinKey]){save(f.store,key,'First memory text.');save(f.store,key,'Second memory text.');}
  assert.deepEqual(await f.scheduler.reconcile(),{created:2});
  const [main,secondary]=f.schedule.tasks.values();
  assert.deepEqual(main.target.create,{agentPreset:DREAM_PRESET,workspaceId:'ws1'});
  assert.deepEqual(secondary.target.create,{agentPreset:DREAM_PRESET,cwd:f.thinDir});
  assert.equal(await f.scheduler.manualRun(f.key),'started');
  assert.equal(main.target.create.workspaceId,'ws1');
  rows.push({id:'ws2',defaultEnvironmentId:'env2',title:'Also P'});
  assert.deepEqual(await f.scheduler.reconcile(),{created:0});
  assert.deepEqual(main.target.create,{agentPreset:DREAM_PRESET,cwd:f.cwd});
  assert.equal(f.schedule.tasks.size,2);
});

test('change batches replace only the session threshold after a first Dream',()=>{
  const config={enabled:true,minHours:24,minSessions:5};
  const check=patch=>triggerGate({state:{active:3,lastDreamAt:1,changesSince:5,...patch},config,now:25*hour,sessions:0});
  assert.ok(check({}).ok);assert.ok(check({morePending:true,changesSince:0}).ok);
  assert.equal(check({lastDreamAt:null}).reason,'few-sessions');
  assert.equal(check({changesSince:4}).reason,'few-sessions');
  assert.equal(check({lastDreamAt:2*hour}).reason,'too-soon');
  assert.equal(check({retryAfter:26*hour}).reason,'retry-later');
});

test('diagnostics do not dispatch; archived activity needs evidence; reflection is independent',async t=>{
  const f=fixture(t);const calls=[];
  const services={workspaceRegistry:{archivedSessionIds:['active','empty','child']},schedule:f.schedule,
    sessionPersistence:{list:async()=>['active','empty','child','ordinary'].map(id=>({header:{id,cwd:f.cwd,createdAt:1,delegationDepth:id==='child'?1:0}}))}};
  const features={diagnostics:{activity:()=>id=>id!=='empty'},reflection:{review:async(...args)=>calls.push(args)},
    policy:{mode:()=> 'standard',shouldDream:()=>true,remaining:()=>true}};
  let enabled=false;
  const scheduler=createDreamScheduler({get:name=>services[name]}, {features,store:f.store,
    readConfig:async()=>({config:{enabled,minHours:24,minSessions:2},tasks:{}})});
  const session={id:'ordinary',header:{cwd:f.cwd}};
  await scheduler.maybeTrigger(session);await scheduler.maybeTrigger(session);
  assert.equal(calls.length,1);assert.equal(calls[0][0],f.key);assert.equal(calls[0][1].automatic,true);
  enabled=true;
  const check=()=>scheduler.diagnose(f.key,{active:3,lastDreamAt:null},session);
  assert.equal((await check()).fresh,2);assert.equal((await check()).reason,'eligible');
  features.policy.remaining=()=>false;
  assert.equal((await check()).reason,'budget');assert.deepEqual(f.schedule.calls,[]);
});

test('only the exact receipt and partition identify a business-turn wake-up',async t=>{
  const f=fixture(t,{sessions:[['one',1],['two',2]]});
  save(f.store,f.key,'First project memory.');save(f.store,f.key,'Second project memory.');
  await f.scheduler.reconcile();
  const task=[...f.schedule.tasks.values()][0];
  task.lastDelivery={messageId:'exact-receipt'};
  task.scheduledAt='2027-01-03T20:00:00Z';
  await f.scheduler.maybeTrigger({id:'one',header:{cwd:f.cwd}});
  assert.equal(f.scheduler.source('system','exact-receipt'),'schedule');
  assert.equal(f.scheduler.source(f.key,'different'),'schedule');
  assert.equal(f.scheduler.source(f.key,'exact-receipt'),'event');
  assert.equal(f.scheduler.source(f.key,'exact-receipt'),'schedule');
  assert.equal((await f.scheduler.diagnose(f.key,{active:2,lastDreamAt:null})).next,task.scheduledAt);
});

test('a task deleted on the Automation page is not recreated until it is restored in the settings', async t => {
  const f = fixture(t, { config: { enabled: false } });
  save(f.store, f.key, 'First memory text.'); save(f.store, f.key, 'Second memory text.');
  await f.scheduler.reconcile();
  const [id] = await f.registry().then(keys => f.schedule.tasks.keys());
  await f.schedule.edit({ id, action: 'delete' });
  assert.deepEqual(await f.scheduler.reconcile(), { created: 0 });
  assert.equal(await f.scheduler.manualRun(f.key), 'no-task');
  assert.equal(await f.scheduler.restore(f.key), true);
  assert.equal(f.schedule.calls.filter(c => c[0] === 'create').length, 2);
  assert.equal(await f.scheduler.manualRun(f.key), 'started');
  assert.equal(await f.scheduler.manualRun(f.key), 'schedule_execution_pending', 'the delivery floor of the schedule is reported, not retried');
  assert.equal(await f.scheduler.restore('not-a-key'), false);
});

test('a finished business turn triggers due partitions once per ten minutes; other sessions and outcomes never trigger', async t => {
  const f = fixture(t, { sessions: Array.from({ length: 5 }, (_, i) => [`s${i}`, 1_000 + i]) });
  save(f.store, f.key, 'First memory text.'); save(f.store, f.key, 'Second memory text.');
  save(f.store, 'system', 'A system memory.'); save(f.store, 'system', 'Another system memory.');
  save(f.store, f.thinKey, 'Only one memory.');
  await f.scheduler.reconcile();
  const runs = () => f.schedule.calls.filter(c => c[0] === 'run').length;
  const turn = (session, kind = 'completed') => f.handlers.get('session/event')[0](session, { type: 'turn/end', data: { reason: { kind } } });
  const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setImmediate(r)); };
  // A Dream's own session, an aborted turn, a subagent and a session of another directory start nothing.
  await turn({ id: 'dream', header: { cwd: f.cwd, agentPreset: DREAM_PRESET } }); await settle();
  await turn({ id: 's9', header: { cwd: f.cwd } }, 'aborted'); await settle();
  await turn({ id: 'child', header: { cwd: f.cwd, origin: 'subagent', delegationDepth: 1 } }); await settle();
  await turn({ id: 'elsewhere', header: { cwd: join(f.cwd, 'missing') } }); await settle();
  assert.equal(runs(), 0);
  await turn({ id: 's9', header: { cwd: f.cwd } }); await settle();
  assert.equal(runs(), 2, 'project and system partitions each start one Dream');
  // A partition with too few memories says so and starts nothing; the system scan is still within its window.
  await turn({ id: 'thin', header: { cwd: f.thinDir } }); await settle();
  assert.equal(runs(), 2);
  await turn({ id: 's10', header: { cwd: f.cwd } }); await settle();
  assert.equal(runs(), 2, 'not again within ten minutes');
  // Neither wake-up has reached its partition (no lease, no run): an hour holds them.
  f.tick(11 * 60_000);
  await turn({ id: 's11', header: { cwd: f.cwd } }); await settle();
  assert.equal(runs(), 2, 'a wake-up that left no trace is not repeated within the hour');
  assert.ok(f.lines.some(l => l.includes('"outcome":"awaiting"')), 'and the journal says it is waiting');
  f.tick(50 * 60_000);
  await turn({ id: 's13', header: { cwd: f.cwd } }); await settle();
  assert.equal(runs(), 4, 'each partition is asked again once the hold is over');
  await f.setConfig({ enabled: false });
  f.tick(11 * 60_000);
  await turn({ id: 's12', header: { cwd: f.cwd } }); await settle();
  assert.equal(runs(), 4, 'off means no event-driven Dream');
  assert.ok(f.lines.some(l => l.includes('"outcome":"triggered"')));
assert.ok(f.lines.some(l => l.includes('"gate":"too-few"')), 'a partition that is not due says why');
  assert.ok(f.lines.some(l => l.includes('"sessions":5')));
});

test('a target the Automation page rewrote without the preset is put back at the next reconciliation', async t => {
  const f = fixture(t);
  save(f.store, f.key, 'First memory text.'); save(f.store, f.key, 'Second memory text.');
  save(f.store, 'system', 'A system memory.'); save(f.store, 'system', 'Another system memory.');
  await f.scheduler.reconcile();
  // The page: switching a session-bound task to a new session per delivery drops the preset and takes the default project.
  for (const id of f.schedule.tasks.keys()) await f.schedule.edit({ id, action: 'update', patch: { target: { kind: 'new', create: { cwd: '/elsewhere' } } } });
  await f.scheduler.reconcile();
  const taskOf = title => [...f.schedule.tasks.values()].find(x => x.title === title);
  assert.deepEqual(taskOf('整理记忆 · 系统').target, { kind: 'new', create: { agentPreset: DREAM_PRESET } });
  assert.deepEqual(taskOf('整理记忆 · P').target, { kind: 'new', create: { cwd: f.cwd, agentPreset: DREAM_PRESET } });
  assert.equal(f.lines.filter(l => l.includes('"task-repaired"')).length, 2);
  // A session-bound target is detached, but a correct target is left alone.
  const repairs = () => f.schedule.calls.filter(c => c[0] === 'edit' && c[3]?.target?.create?.agentPreset === DREAM_PRESET).length;
  const before = repairs();
  await f.schedule.edit({ id: taskOf('整理记忆 · P').id, action: 'update', patch: { target: { kind: 'session', sessionId: 'reserved' } } });
  await f.scheduler.reconcile();
  assert.equal(repairs(), before + 1);
  assert.equal(taskOf('整理记忆 · P').target.kind, 'new');
});

test('a target changed after the last reconciliation is checked right before the wake-up is delivered', async t => {
  const f = fixture(t);
  save(f.store, f.key, 'First memory text.'); save(f.store, f.key, 'Second memory text.');
  save(f.store, 'system', 'A system memory.'); save(f.store, 'system', 'Another system memory.');
  await f.scheduler.reconcile();
  const [, task] = [...f.schedule.tasks].find(([, x]) => x.title === '整理记忆 · 系统');
  task.target = { kind: 'new', create: { cwd: '/elsewhere', agentPreset: 'standard' } };
  assert.equal(await f.scheduler.manualRun('system'), 'started');
  const order = f.schedule.calls.map(c => c[0] === 'edit' && c[3]?.target?.create?.agentPreset ? 'repair' : c[0] === 'run' ? 'run' : null).filter(Boolean);
  assert.deepEqual(order.slice(-2), ['repair', 'run']);
  assert.deepEqual(task.target, { kind: 'new', create: { agentPreset: DREAM_PRESET } });
  // A repair the schedule refuses ends the request before any delivery.
  const runs = f.schedule.calls.filter(c => c[0] === 'run').length;
  task.target = { kind: 'session', sessionId: 'old' };
  f.schedule.edit = async () => ({code:'schedule_conflict'});
  assert.equal(await f.scheduler.manualRun('system'), 'target-unrepaired');
  f.schedule.edit = async () => { throw new Error('storage down'); };
  assert.equal(await f.scheduler.manualRun('system'), 'target-unrepaired');
  assert.equal(f.schedule.calls.filter(c => c[0] === 'run').length, runs);
  assert.ok(f.lines.some(l => l.includes('"task-repair-failed"')));
});

test('first global candidate makes the empty system store eligible without enabling automation',async t=>{
  const f=fixture(t,{config:{enabled:false}});
  const r=save(f.store,f.key,'每个项目都默认使用中文说明。');
  assert.deepEqual(f.scheduler.partitions(),[]);
  f.store(f.key,true,db=>{
    db.exec('CREATE TABLE system_candidates(id TEXT,version INTEGER,explicit_global INTEGER,source_seq INTEGER)');
    db.prepare('INSERT INTO system_candidates VALUES(?,?,1,?)').run(r.id,r.version,counter);
  });
  assert.deepEqual(f.scheduler.partitions().map(p=>p.key),['system']);
  assert.deepEqual(f.schedule.calls,[]);
});
