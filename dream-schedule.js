import {systemGateState} from './dream-evidence.js';
import { DREAM_PRESET, isDreamSession, projectKey, scopeKeys, workspaceProjects } from './scopes.js';
import { KEY_PATTERN } from './dream-settings.js';
import { needsDream, readState } from './dream-store.js';

// Event-driven Dreams: a finished turn in a business session asks, per partition,
// whether a Dream is due. The scheduled task only delivers the wake-up.
const SCAN_MS = 10 * 60_000, LIST_MS = 10 * 60_000, RECONCILE_MS = 10 * 60_000, MIN_ACTIVE = 2;
// How long an automatic trigger waits after a wake-up that left no trace in its partition.
const HOLD_MS = 60 * 60_000;
const CHANGE_BATCH = 5;
const zone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
export const reminderFor = scope => `执行一次记忆整理（Dream）。范围：${scope}。`;
/** The fallback rule of a managed task; 'off' and 'weekly' share it, an off fallback leaves the task paused. */
export function timingOf(cadence) {
  const time = '04:00:00', time_zone = zone();
  return cadence === 'daily' ? { kind: 'daily', daily: { time, time_zone } } : { kind: 'weekly', weekly: { weekdays: [7], time, time_zone } };
}

/** The destination that opens a Dream session: the Dream preset, in a project's own directory. */
const dreamTarget = ({ cwd, workspaceId }) => ({ kind: 'new', create: { ...(workspaceId ? {workspaceId} : cwd && {cwd}), agentPreset: DREAM_PRESET } });
/**
 * Whether a managed task delivers elsewhere. The Automation page and the schedule tools
 * rewrite a target without the Dream preset (the page keeps it only while the project is
 * unchanged). A wake-up then opens a normal session, is run there as an ordinary task and
 * never reaches the partition.
 */
export function lostDreamTarget(item, registered) {
  const target = item?.target;
  return !!target && (target.kind !== 'new' || target.create?.agentPreset !== DREAM_PRESET ||
    target.create?.workspaceId !== registered?.workspaceId || target.create?.cwd !== (registered?.workspaceId ? undefined : registered?.cwd));
}

/** Whether an event may start a Dream for one partition now. */
export function triggerGate({ state, sessions, config, now }) {
  if (config.enabled !== true) return { ok: false, reason: 'disabled' };
  if (state.active < MIN_ACTIVE) return { ok: false, reason: 'too-few' };
  if (state.leaseOwner && state.leaseUntil > now) return { ok: false, reason: 'lease' };
  if (state.retryAfter && state.retryAfter > now) return { ok: false, reason: 'retry-later' };
  if (state.pendingUntil > now) return { ok: false, reason: 'pending' };
  if (state.lastDreamAt !== null) {
    if (now - state.lastDreamAt < config.minHours * 3600_000) return { ok: false, reason: 'too-soon' };
    if (!needsDream(state)) return { ok: false, reason: 'no-change' };
  }
  // Changes count insert/delete events, not distinct notes. Never use a legacy
  // database's initial snapshot to bypass the first-run session requirement.
  const batch = state.lastDreamAt !== null && (state.changesSince >= CHANGE_BATCH || state.morePending);
  if (!batch && sessions < config.minSessions) return { ok: false, reason: 'few-sessions' };
  return { ok: true };
}

export function createDreamScheduler(ctx, { features, store, listKeys, readConfig, modifyConfig, now = Date.now, log = line => console.info(line) }) {
  const scanned = new Map(), reflected = new Map();
  const fired = new Map(); // partition key -> an admitted wake-up, with the lastDreamAt and retryAfter of the partition then
  // Match only a known Host delivery receipt. Older or unrelated wake-ups stay
  // labelled as task deliveries, never inferred from the clock or prompt text.
  const deliveries=new Map();
  function source(key,mid) {
    const delivery=deliveries.get(mid);
    if(!delivery || delivery.key!==key)return 'schedule';
    deliveries.delete(mid);
    return delivery.trigger;
  }
  let listed, reconciledAt = 0, running = null;
  const journal = record => { try { log('[memory-dream] ' + JSON.stringify(record)); } catch { /* observational */ } };

  const workspaces = () => {
    try {
      return workspaceProjects(ctx.get?.('workspaceRegistry'));
    } catch { return []; }
  };
  const stateOf = key => key==='system'?systemGateState(store,listKeys,now()):store(key,false,db=>readState(db));
  const activeOf = key => stateOf(key)?.active??0;
  const archived = () => new Set(ctx.get?.('workspaceRegistry')?.archivedSessionIds ?? []);

  /** Partitions with enough memories to be worth a Dream. */
  function partitions() {
    const stored = new Set(listKeys?.() ?? []);
    return [{ key: 'system', scope: 'system', title: '系统' }, ...workspaces().filter(w => stored.has(w.key)).map(w => ({ ...w, scope: 'project' }))]
      .filter(p => activeOf(p.key) >= MIN_ACTIVE);
  }

  // Top-level sessions and their creation time, read at most every ten minutes.
  async function sessions() {
    if (listed && now() - listed.at < LIST_MS) return listed.rows;
    const persistence = ctx.get?.('sessionPersistence');
    if (typeof persistence?.list !== 'function') return null;
    const rows = [];
    for (const snapshot of await persistence.list()) {
      const h = snapshot?.header;
      if (h && Number.isSafeInteger(h.createdAt)) rows.push({ id: h.id, createdAt: h.createdAt, cwd: h.cwd, origin: h.origin, depth: h.delegationDepth ?? 0, preset: h.agentPreset });
    }
    listed = { at: now(), rows };
    return rows;
  }
  // Count an archived project header only with anonymous evidence of actual
  // human activity. Never open an archived session or use it for learning.
  function countNew(rows, since, key, gone) {
    const active = key && features?.diagnostics?.activity(key);
    return rows.filter(r => r.origin === undefined && r.depth === 0 && r.preset !== DREAM_PRESET &&
      r.createdAt > since && (!gone.has(r.id) || active?.(r.id)) && (!key || projectKey(r.cwd) === key)).length;
  }

  // Read-only: do not reconcile, reserve budget, reset scan timers or wake a task.
  async function diagnose(key,state,session) {
    const {config,tasks}=await readConfig();
    const rows=await sessions();
    const fresh=rows ? countNew(rows,state.lastDreamAt??0,key,archived()) : null;
    const gate=triggerGate({state,sessions:fresh??0,config,now:now()});
    let reason=gate.reason;
    if(config.enabled && features && [features.policy.mode(),features.policy.mode(session)].some(m=>['local','paused'].includes(m)))reason='policy';
    else if(!reason && features && !features.policy.shouldDream(state))reason='adaptive';
    else if(!reason && unchanged(key,state))reason='awaiting';
    else if(!reason && tasks[key]?.removed)reason='removed';
    else if(!reason && features?.policy.remaining?.('dream',key)===false)reason='budget';
    if(fresh===null && (!reason || reason==='few-sessions'))reason='unavailable';
    const schedule=ctx.get?.('schedule'),task=tasks[key];
    let next=null;
    if(task && !task.removed && schedule?.view){
      const item=await schedule.view({id:task.id}).catch(()=>null);
      if(item?.status==='active')next=item.scheduledAt??null;
      if(!reason && item?.code==='schedule_not_found')reason='removed';
    }
    if(!reason && !schedule)reason='unavailable';
    return {reason:reason??'eligible',fresh,minSessions:config.minSessions,minHours:config.minHours,
      batch:CHANGE_BATCH,next,earliest:state.lastDreamAt===null?null:state.lastDreamAt+config.minHours*3600000};
  }

  async function create(schedule, config, p) {
    const timing = timingOf(config.cadence);
    const task = await schedule.create({ title: `整理记忆 · ${p.title}`, prompt: reminderFor(p.scope), timing, target: dreamTarget(p) });
    // Without the fallback, or with auto-dream off, the task only serves event-driven and manual runs.
    if (!(config.enabled && config.cadence !== 'off')) {
      try { await schedule.edit({ id: task.id, action: 'update', patch: { active: false } });
      }
      catch { journal({ outcome: 'task-pause-failed', scope: p.scope }); }
    }
    journal({ outcome: 'task-created', scope: p.scope });
    return { id: task.id, scope: p.scope, title: `整理记忆 · ${p.title}`, ...(p.cwd && { cwd: p.cwd }) };
  }

  // Only replace the target: archiving a past run must not stop future deliveries.
  async function repair(schedule, t, item) {
    try {
      const result = await schedule.edit({ id: t.id, action: 'update', expectedUpdatedAt: item.updatedAt ?? null, patch: { target: dreamTarget(t) } });
      if (result?.code) throw new Error(result.code);
    }
    catch { journal({ outcome: 'task-repair-failed', scope: t.scope }); return false; }
    journal({ outcome: 'task-repaired', scope: t.scope });
    return true;
  }
  // What a wake-up must change in its partition: a Dream records its time, a failure its retry.
  const trace = key => { try { const s = store(key, false, db => readState(db)); return s ? { lastDreamAt: s.lastDreamAt, retryAfter: s.retryAfter ?? null } : {}; } catch { return {}; } };
  const unchanged = (key, state) => { const f = fired.get(key); return !!f && now() - f.at < HOLD_MS && f.lastDreamAt === state.lastDreamAt && f.retryAfter === (state.retryAfter ?? null); };

  // Serialize fills with the normal settings reconciliation. A commit arriving
  // after the current scan must still get a fresh look at the task registry.
  let tail=Promise.resolve(), disposed=false;
  ctx.effect?.(()=>()=>{disposed=true;});
  function serial(fn){
    tail=tail.then(()=>disposed ? {unavailable:true} : fn()).catch(()=>{
      journal({outcome:'reconcile-failed'});return {failed:true};
    });
    return tail;
  }
  function ensureProjectTasks(key){
    return serial(async()=>{
      const schedule=ctx.get?.('schedule');
      if(!schedule?.create)return {unavailable:true};
      const {config,tasks}=await readConfig();
      if(tasks[key] || disposed)return {created:0};
      const projects = workspaces();
      // Startup only: migrate registered tasks even below the memory threshold.
      // Full reconciliation would also change pause state and timing.
      if (!key) {
        const destinations = new Map(projects.map(p => [p.key, p]));
        for (const [scopeKey, task] of Object.entries(tasks)) {
          if (disposed) break;
          if (task.removed) continue;
          const item = await schedule.view({ id: task.id });
          if (!['session', 'new_once'].includes(item.target?.kind) || item.status === 'ended') continue;
          const destination = destinations.get(scopeKey) ?? task;
          if (scopeKey !== 'system' && !destination.cwd && !destination.workspaceId) continue;
          await repair(schedule, { ...task, ...destination }, item);
        }
      }
      if(!config.enabled)return {created:0};
      let created=0;
      for(const p of projects){
        // Never restore tombstones, resume paused tasks or deliver a wake-up here.
        if((key && key!==p.key) || tasks[p.key] || activeOf(p.key)<MIN_ACTIVE)continue;
        if(disposed)break;
        const task=await create(schedule,config,{...p,scope:'project'});
        await modifyConfig(cur=>({...cur,tasks:{...cur.tasks,[p.key]:task}}));
        created++;
      }
      return {created};
    });
  }

  // Keep one task per partition, in line with the settings. Overlapping calls share one run.
  function reconcile() {
    return (running ??= serial(async () => {
        const schedule = ctx.get?.('schedule');
        if (typeof schedule?.create !== 'function') return { unavailable: true };
        const live = new Map((await schedule.list({ limit: 500 })).items.map(t => [t.id, t]));
        let { config, tasks } = await readConfig();
        // A task deleted on the Automation page stays deleted until it is restored in the settings.
        const gone = Object.entries(tasks).filter(([, t]) => !t.removed && !live.has(t.id)).map(([key]) => key);
        if (gone.length) {
          await modifyConfig(cur => ({ ...cur, tasks: { ...cur.tasks, ...Object.fromEntries(gone.map(k => [k, { ...cur.tasks[k], removed: true }])) } }));
          ({ config, tasks } = await readConfig());
        }
        const created = {}, active = config.enabled && config.cadence !== 'off', timing = timingOf(config.cadence);
        for (const p of partitions()) {
          const t = tasks[p.key];
          if (!t) { created[p.key] = await create(schedule, config, p); continue; }
          if (t.removed) continue;
          const item = live.get(t.id);
          if (!item) continue;
          if (lostDreamTarget(item, p)) await repair(schedule, {...t,...p}, item);
          if ((item.status === 'active') !== active) await schedule.edit({ id: t.id, action: 'update', patch: { active } });
          if (item.kind !== timing.kind) await schedule.edit({ id: t.id, action: 'update', patch: { timing } });
        }
        if (Object.keys(created).length) await modifyConfig(cur => ({ ...cur, tasks: { ...cur.tasks, ...created } }));
        reconciledAt = now();
        return { created: Object.keys(created).length };
    }).finally(()=>{running=null;}));
  }

  /** Deliver the wake-up now; the session's own light gate decides whether a model is spent. */
  async function manualRun(key,trigger='manual') {
    const schedule = ctx.get?.('schedule'), task = (await readConfig()).tasks[key];
    if (!schedule || !task || task.removed) return 'no-task';
    // The page can change the target between two reconciliations: look right before delivering.
    const item = await schedule.view({ id: task.id }).catch(() => undefined);
    if (!item?.target) return item?.code ?? 'target-unrepaired';
    const destination = key === 'system' ? task : {...task,...workspaces().find(p => p.key === key)};
    if (lostDreamTarget(item, destination) && !await repair(schedule, destination, item)) return 'target-unrepaired';
    const result = await schedule.run({ id: task.id });
    const mid=result?.lastDelivery?.messageId;
    if(!result?.code && typeof mid==='string' && mid){
      deliveries.set(mid,{key,trigger});
      if(deliveries.size>256)deliveries.delete(deliveries.keys().next().value);
    }
    // Until this wake-up shows in the partition, no automatic trigger repeats it.
    if (!result?.code) fired.set(key, { at: now(), ...trace(key) });
    return result?.code ?? 'started';
  }

  async function maybeTrigger(session) {
    try {
      if (features && [features.policy.mode(),features.policy.mode(session)].some(m=>['local','paused'].includes(m)))return;
      const keys = scopeKeys(session);
      if (!keys?.project || isDreamSession(session)) return;
      if (archived().has(session.id)) return;
      // Reflection has separate, explicit project consent and its own durable gate.
      if (features && features.policy.mode()==='standard' && features.policy.mode(session)==='standard' && now()-(reflected.get(keys.project)??0)>=SCAN_MS) {
        reflected.set(keys.project,now());
        void features.reflection.review(keys.project,{automatic:true,session}).catch(()=>journal({outcome:'reflection-failed',scope:'project'}));
      }
      const { config } = await readConfig();
      if (config.enabled !== true) return;
      if (now() - reconciledAt > RECONCILE_MS) await reconcile();
      const rows = await sessions();
      if (!rows) return;
      const gone = archived();
      for (const [scope, key] of [['project', keys.project], ['system', 'system']]) {
        if (now() - (scanned.get(key) ?? 0) < SCAN_MS) continue;
        scanned.set(key, now());
        const state = stateOf(key);
        if (!state || (features && !features.policy.shouldDream(state))) continue;
        const since = state.lastDreamAt ?? 0, fresh = countNew(rows, since, scope === 'project' ? key : undefined, gone);
        const gate = triggerGate({ state, sessions: fresh, config, now: now() });
        // A wake-up that left no trace in the partition is not repeated within the hold.
        const waiting = gate.ok && unchanged(key, state);
        const limited=gate.ok && !waiting && features?.policy.remaining?.('dream',key)===false;
        if(limited){journal({outcome:'not-due',trigger:'event',scope,gate:'budget'});continue;}
        journal({ outcome: gate.ok ? (waiting ? 'awaiting' : 'triggered') : 'not-due', trigger: 'event', scope, sessions: fresh, hours: since ? Math.floor((now() - since) / 3600_000) : null,
          ...(gate.ok ? (waiting ? { gate: 'awaiting' } : {}) : { gate: gate.reason }) });
        if (gate.ok && !waiting) await manualRun(key,'event');
      }
    } catch { journal({ outcome: 'trigger-failed' }); }
  }

  // A removed task gets a new one on the next reconciliation.
  async function restore(key) {
    if (typeof key !== 'string' || !KEY_PATTERN.test(key)) return false;
    await modifyConfig(cur => { const tasks = { ...cur.tasks }; delete tasks[key]; return { ...cur, tasks }; });
    await reconcile();
    return true;
  }

  // Reconcile now: after a settings save, or when a run is requested from the settings.
  const force = () => { reconciledAt = 0; listed = null; return reconcile(); };
  return { reconcile: force, ensureProjectTasks, maybeTrigger, manualRun, restore, partitions, diagnose, source, registry: async () => (await readConfig()).tasks };
}

/** A finished turn in a business session is when a Dream may start; a Dream's own session never starts one. */
export function installDreamScheduler(ctx, options) {
  const scheduler = createDreamScheduler(ctx, options);
  ctx.inject?.(['schedule','workspaceRegistry','credentials'],()=>{void scheduler.ensureProjectTasks();});
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'turn/end' || event.data?.reason?.kind !== 'completed') return;
    if (isDreamSession(session) || !scopeKeys(session)?.project) return;
    void scheduler.maybeTrigger(session);
  }, { global: true });
  return scheduler;
}
