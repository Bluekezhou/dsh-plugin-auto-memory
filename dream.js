import { projectEvidence, currentSupport, systemGateState, acknowledgeEvidence } from './dream-evidence.js';
import { randomUUID } from 'node:crypto';
import { DREAM_PRESET, isDreamSession, markDreamSession, projectKey } from './scopes.js';
import { isSafe } from './engine.js';
import {
  acquireLease, applyOperations, expirePending, finishLease, fingerprint, gate, history, holdsLease, listRuns, markUndone, newRunId,
  readRun, readState, restoreOrigins, retiredTexts, retireProduct, saveRun, savePromoted, setDates, dreamSnapshot, canDream,
  sourcesFor, suppress, suppressed, undated, undoOperations, UNDO_MS, unresolvedOf,
} from './dream-store.js';
import { validateDream, dreamHint, dreamLimitsText, DREAM_LIMITS } from './dream-proposal.js';
import { KEY_PATTERN } from './dream-settings.js';
import { acknowledge as acknowledgeRun } from './dream-store.js';
import { reminderFor } from './dream-schedule.js';

export const DREAM_TOOLS = Object.freeze(['dream_status', 'read_memory', 'dream_apply', 'dream_confirm', 'dream_undo']);
const REMINDER = '[SCHEDULE REMINDER]';
const MAX_REFERENCE = 200;
const INSTALL = Symbol.for('dsh-plugin-auto-memory.dream-install');
const day = t => (Number.isSafeInteger(t) ? new Date(t).toLocaleDateString('sv-SE', { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }) : null);
const textOf = m => (m?.content ?? []).filter(b => b?.type === 'text').map(b => b.text).join('');
const params = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties, required });
const output = { schema: { type: 'object' }, render: (_, v) => [{ type: 'text', text: JSON.stringify(v) }] };
const GATE_TEXT = {
  'no-change': '上次整理后记忆没有变化',
  'too-few': '可整理的记忆少于 2 条',
  lease: '另一次整理正在进行',
  policy: '当前隐私模式暂停记忆整理',
  budget: '已达到记忆整理预算',
  adaptive: '变化较少，等待下一批',
  pending: '上一批整理仍在等待确认',
  'retry-later': '上次整理未完成，稍后自动重试',
  stray: '提醒投递到了普通会话，任务目标不是整理会话',
};

/** Which partition a scheduled reminder asks for; the task prompt names it. */
export const reminderScope = text => (/范围[:：]\s*system|scope[:：]\s*system/iu.test(text) ? 'system' : 'project');
export const isReminder = m => m?.source?.kind === 'schedule' && textOf(m).startsWith(REMINDER);
/** One of this plugin's own wake-ups, by the prompt the scheduler quotes in its reminder. */
const isDreamReminder = m => isReminder(m) && ['system', 'project'].some(scope => textOf(m).includes(`reminder_prompt_json: ${JSON.stringify(reminderFor(scope))}`));

/**
 * The Dream: a scheduled, observable curation pass that runs in its own top-level
 * session of the auto-memory-dreamer preset. Tools and gates live in this host
 * entry so a plugin reload replaces them; the preset only selects the persona.
 */
export function installDream(ctx, { store, listKeys, now = Date.now, log = line => console.info(line), features } = {}) {
  const runs = new Map(); // session id -> the run of its current turn
  const triggers = new Map(); // session id -> trusted reminder id for this turn (manual otherwise)
  const scheduledScopes = new Map();
  const humanTurns = new Set(); // sessions whose open turn carries a message the user typed here
  const seen = new WeakSet(), mine = new Set();
  // Equipping a Dream agent is recorded on the agent under a shared symbol, so a
  // reloaded plugin replaces an earlier equipment instead of stacking a second one.
  const token = Symbol('dream-install');
  const journal = record => { try { log('[memory-dream] ' + JSON.stringify(record)); } catch { /* observational */ } };

  const keyOf = (session, scope) => (scope === 'system' ? 'system' : projectKey(session?.header?.cwd));
  const workspaceTitles = () => {
    const titles = new Map();
    try { for (const w of ctx.get?.('workspaceRegistry')?.list?.() ?? []) { const k = projectKey(w.path); if (k && typeof w.title === 'string') titles.set(k, w.title); } } catch { /* optional */ }
    return titles;
  };

  async function eventTimes(items) {
    const persistence = ctx.get?.('sessionPersistence');
    if (!persistence || !items.length) return [];
    const bySession = new Map();
    for (const it of items) bySession.set(it.source.sessionId, [...(bySession.get(it.source.sessionId) ?? []), it]);
    const out = [];
    for (const [id, list] of bySession) {
      let h;
      try {
        const stat = await persistence.stat(id);
        h = await persistence.open(id, 'read');
        for (const it of list) {
          let time;
          try { time = (await h.read(it.source.seq, 1))?.events?.[0]?.time; } catch { /* outside this log */ }
          out.push({ id: it.id, version: it.version, time: Number.isSafeInteger(time) ? time : stat?.header?.createdAt });
        }
      } catch { /* the session is gone; the date stays unknown */ }
      finally { try { await h?.close(); } catch { /* best effort */ } }
    }
    return out;
  }

  function references(scope) {
    if(scope==='project') {
      const notes=store('system',false,db=>dreamSnapshot(db,{write:false,now:now()}))??[];
      return {refs:notes.filter(n=>n.kind==='curated').map(n=>({...n,ref:n.id,id:'sys:'+n.id,key:'system',writable:false,system:true}))
        .sort((a,b)=>(b.recordedAt??0)-(a.recordedAt??0)).slice(0,MAX_REFERENCE)};
    }
    const titles=workspaceTitles();
    const evidence=projectEvidence(store,listKeys,now());
    for(const n of evidence.refs)n.projectTitle=titles.get(n.key)??`项目 ${n.project}`;
    return evidence;
  }

  const reserved = new Set();
  const view = n => ({ id: n.id, kind: n.kind === 'curated' ? '模型总结' : '用户原话', recordedAt: day(n.recordedAt), text: n.text, tags: n.tags,
    ...(n.promoted && {promoted:true,evidenceCount:n.evidenceCount}), ...(n.explicit>=0 && {explicitlyGlobal:true}), ...(n.feedback && { feedback:n.feedback }), sourceCount: n.sources.length, ...(!n.writable && { readonly: true }), ...(n.projectTitle && { project: n.projectTitle }) });
  // What waits for the owner, told in memory texts rather than storage ids.
  const pendingView = r => ({ runId: r.id, scope: r.scope, summary: r.summary, expiresAt: day(r.expiresAt), sessionId: r.sessionId,
    items: r.operations.map((o, index) => ({ index, op: o.op, before: o.targets.map(t => t.text ?? ''), text: o.text ?? '', reason: o.reason ?? '' }))
      .filter((_, index) => r.operations[index].state === 'pending') });

  function requireRun(exec) {
    const run = runs.get(exec.agent.session.id);
    if (!run) throw Error('Call dream_status first to open this Dream.');
    if (run.settled) throw Error(`This Dream already ended (${run.status}). Call dream_status to start a new one.`);
    return run;
  }
  // Every tool call renews the lease; a lapsed lease means the run is already over.
  const renew = run => {
    try { store(run.key, true, db => { if (!holdsLease(db, run.id, now())) throw Object.assign(Error('lease lost'), { code: 'leased' }); acquireLease(db, run.id, now()); }); }
    catch (error) {
      if (error?.code === 'leased') throw Error('The partition lease expired; this Dream ended without changes. Report that briefly and stop.');
      throw Error('Memory storage is unavailable; stop and report it.');
    }
  };
  // Confirmation and undo are the user's acts. A turn may carry them only when it holds
  // a message the user typed in this session: reminders, notices and relayed messages,
  // which a schedule target or another session can add, never authorize them.
  const requireHuman = exec => {
    if (!humanTurns.has(exec.agent.session.id)) throw Error('This needs the user\'s own message in this conversation: a scheduled reminder or a relayed message cannot confirm or undo. Tell the user what waits for them and stop.');
  };

  function settle(run, status, extra = {}) {
    if (run.settled) return;
    // Leaving a protected batch unchanged is a completed review, not a failed
    // job for the scheduler to wake repeatedly. Preserve concurrent changes.
    if (run.review) status = 'suppressed';
    run.settled = true; run.status = status;
    try {
      store(run.key, true, db => {
        const remaining = run.review ? Math.max(0, readState(db).changesSince - run.snapshotChanges) : undefined;
        const finished = finishLease(db, run.id, now(), status, remaining);
        if (finished && run.review && run.scope === 'system') acknowledgeEvidence(db, run.evidenceRevision);
        if (!extra.saved) saveRun(db, { id: run.id, scope: run.scope, sessionId: run.sessionId, trigger: run.trigger, startedAt: run.startedAt, finishedAt: now(), status,
          unresolved: run.review?.items, resubmissions: run.review?.resubmissions,
          provider: run.provider, model: run.model, summary: extra.summary ?? null, operations: extra.operations ?? [] });
      });
    } catch { /* lease expiry recovers */ }
    journal({ outcome: status, trigger: run.trigger, scope: run.scope, elapsedMs: now() - run.startedAt, rejections: run.rejections, ...extra.counts });
  }

  const tools = {
    dream_status: {
      description: 'Open this Dream: lease the partition, list every active memory (oldest first) with read-only references, pending confirmations and the limits. Call once at the start.',
      parameters: params({ scope: { type: 'string', enum: ['project', 'system'] } }),
      async execute(a, exec) {
        const session = exec.agent.session, scope = a?.scope ?? (runs.get(session.id)?.scope ?? 'project');
        const bound=scheduledScopes.get(session.id);
        if(bound && bound!==scope)throw Error('Use only the partition named in the scheduled Dream.');
        const key = keyOf(session, scope);
        if (!key) throw Error('This Dream session has no usable project directory.');
        let run = runs.get(session.id);
        if (run?.review) throw Error(run.settled ? 'Protected review ended. Stop this turn.' : 'Do not reopen the snapshot. Revise only the rejected rewrites or submit an empty list.');
        if (run && (run.settled || run.scope !== scope)) { if (!run.settled) settle(run, 'incomplete'); run = undefined; }
        const policy = features?.policy;
        if (policy && ['local','paused'].includes(policy.mode())) throw Error(GATE_TEXT.policy);
        const budget = policy?.dreamBudget() ?? DREAM_LIMITS.operations;
        if (!budget || (!run && policy && !reserved.delete(session.id) && !policy.reserve('dream', key))) throw Error(GATE_TEXT.budget);
        if (!run && scope==='project' && features) {
          try { await features.reflection.review(key, { automatic: true }); } catch { journal({outcome:'reflection-failed',scope}); }
        }
        const dates = await eventTimes(store(key, false, db => undated(db)) ?? []);
        if (policy && ['local','paused'].includes(policy.mode())) throw Error(GATE_TEXT.policy);
        const id = run?.id ?? newRunId();
        let data;
        try {
          data = store(key, true, db => {
            acquireLease(db, id, now());
            setDates(db, dates);
            expirePending(db, now());
            return { state: readState(db), notes: dreamSnapshot(db,{now:now()}).map(n=>{
              const feedback=features?.feedback.signals(db,n);
              return feedback?.candidates ? {...n,feedback} : n;
            }), retired: retiredTexts(db), suppressed: suppressed(db, now()), pending: listRuns(db, 10).filter(r => r.status === 'pending') };
          });
        } catch (error) {
          if (error?.code === 'leased') throw Error('Another Dream holds this partition right now. Stop and report that a Dream is already running.');
          throw Error('Memory storage is unavailable; stop and report it.');
        }
        const writable = data.notes.map(n => ({ ...n, key, writable: true, system: scope === 'system' }));
        let snapshot;
        try { snapshot=references(scope); }
        catch {
          store(key,true,db=>finishLease(db,id,now(),'failed'));
          throw Error('Could not check reference evidence. Nothing was applied.');
        }
        const {refs,revision}=snapshot;
        const route = exec.agent.model?.current?.();
        if(!run){
          const trigger=triggers.has(session.id)?features?.diagnostics?.source?.(key,triggers.get(session.id))??'schedule':'manual';
          run={ id, scope, key, sessionId: session.id, trigger, startedAt: now(), provider: route?.provider, model: route?.model, opened: new Set(), rejections: 0 };
        }
        run.evidenceRevision=revision;
        run.budget=budget;
        run.snapshotChanges = data.state.changesSince;
        run.opened.clear();
        run.notes = new Map([...writable, ...refs].map(n => [n.id, n]));
        run.retired = data.retired; run.suppressed = data.suppressed;
        runs.set(session.id, run);
        journal({ outcome: 'started', trigger: run.trigger, scope, count: writable.length, references: refs.length });
        return { runId: id, scope, today: day(now()), state: { lastDreamAt: day(data.state.lastDreamAt), changesSince: data.state.changesSince, continuing: data.state.morePending, active: data.state.active },
          notes: writable.map(view), references: refs.map(view), pending: data.pending.map(pendingView),
          confirmation: 'Validated operations apply immediately. Never solicit confirmations. Skip unsafe, uncertain or conflicting changes.',
          limits: dreamLimitsText.replace('at most 12',`at most ${budget}`), operationBudget:budget,
          guidance:'Use hasMore only for a full batch at the current operationBudget. Feedback counts are hints for review, not evidence or permission to change a memory.' };
      },
    },
    read_memory: {
      description: 'Read one memory from dream_status: its versions and the verified quotes (q1, q2, ...) of its current version. Required before citing its quotes.',
      parameters: params({ id: { type: 'string', maxLength: 96 } }, ['id']),
      async execute(a, exec) {
        const run = requireRun(exec), n = typeof a?.id === 'string' && run.notes.get(a.id);
        if (!n) throw Error('Unknown memory id; use an id listed by dream_status.');
        if(features && ['local','paused'].includes(features.policy.mode()))throw Error(GATE_TEXT.policy);
        if(!store(n.key,false,db=>canDream(db,{id:n.ref??n.id,version:n.version},now())))throw Error('Memory changed or protected; refresh dream_status.');
        renew(run);
        run.opened.add(n.id);
        // A cross-partition reference grants only its filtered current snapshot,
        // not old revisions that may have been corrected or screened out.
        const versions = n.writable && n.kind === 'curated' ? (store(n.key, false, db => history(db, n.id)) ?? []) : [];
        return { id: n.id, kind: n.kind === 'curated' ? '模型总结' : '用户原话', ...(!n.writable && { readonly: true }), text: n.text, tags: n.tags, recordedAt: day(n.recordedAt),
          versions: versions.map(v => ({ version: v.version, recordedAt: day(v.recordedAt), text: v.text, tags: v.tags })),
          quotes: n.sources.map((s, i) => ({ id: 'q' + (i + 1), kind: s.kind, quote: s.quote, ...(n.explicit===i && {explicitlyGlobal:true}) })) };
      },
    },
    dream_apply: {
      description: 'Submit this Dream\'s operations: merge, rewrite, retire, promote, reinforce. A rejection names the rule to fix. Only when requested, retry protected rewrites within this run or submit an empty list to leave them unresolved. Never reopen a run to retry.',
      parameters: params({
        hasMore: { type: 'boolean', description: 'Set true if you filled the operationBudget slots and still have work for a future Dream.' },
        summary: { type: 'string', maxLength: DREAM_LIMITS.summaryMax },
        operations: { type: 'array', maxItems: DREAM_LIMITS.operations, items: params({
          op: { type: 'string', enum: ['merge', 'rewrite', 'retire', 'promote', 'reinforce'] }, targets: { type: 'array', items: { type: 'string' } },
          text: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } },
          sources: { type: 'array', items: params({ note: { type: 'string' }, quote: { type: 'string' } }, ['note', 'quote']) },
          reason: { type: 'string', enum: ['absolute-date', 'tighten', 'retag', 'duplicate', 'superseded', 'stale', 'project-only'] }, by: { type: 'string' },
        }, ['op', 'targets']) },
      }, ['summary', 'operations']),
      async execute(a, exec) {
        const run = requireRun(exec);
        const limit=Math.min(run.budget,features?.policy.dreamBudget()??DREAM_LIMITS.operations);
        if(features && ['local','paused'].includes(features.policy.mode())) throw Error(GATE_TEXT.policy);
        const review = run.review;
        if (review) {
          review.resubmissions++;
          const valid = review.resubmissions <= DREAM_LIMITS.resubmissions && Array.isArray(a?.operations) && a.operations.length <= limit && !a.hasMore &&
            a.operations.every(o => o?.op === 'rewrite' && ['tighten','retag'].includes(o.reason) && Array.isArray(o.targets) && o.targets.length === 1 &&
              review.items.some(item => item.targets[0].id === o.targets[0]));
          if (!valid || !limit) {
            settle(run, 'suppressed');
            throw Error('Protected review ended. Only the same rewrite targets were eligible. Nothing applied.');
          }
        }
        if(!limit || a?.operations?.length>limit)throw Error(`Submit at most ${limit} operations.`);
        const verdict = validateDream(a, { limit, scope: run.scope, notes: run.notes, opened: run.opened, retired: run.retired, suppressed: run.suppressed });
        if (!verdict.ok) {
          if (review && review.resubmissions >= DREAM_LIMITS.resubmissions) {
            settle(run, 'suppressed');
            throw Error('Protected review ended without changes. Stop this turn.');
          }
          run.rejections++;
          if (run.rejections > DREAM_LIMITS.rejections) { settle(run, 'failed'); throw Error('Too many rejected submissions; this Dream ended without changes. Report the failure briefly.'); }
          const attempts = review ? DREAM_LIMITS.resubmissions - review.resubmissions : DREAM_LIMITS.rejections + 1 - run.rejections;
          throw Error(`Rejected (${verdict.check}${verdict.index !== undefined ? ` at operation ${verdict.index}` : ''}): ${dreamHint(verdict.check)}. Fix that and call dream_apply again; ${attempts} attempts left.`);
        }
        const { summary, operations, dropped } = verdict.value;
        const blocked = unresolvedOf(dropped);
        // Never postpone a valid operation. Only a wholly blocked rewrite batch
        // can be revised, under the original snapshot, lease and run budget.
        if (!review && blocked.length && blocked.length === a.operations.length && blocked.every(o => o.op === 'rewrite')) {
          run.review = { items: blocked, resubmissions: 0 };
        } else if (review) {
          for (const item of blocked) {
            const old = review.items.find(o => o.targets[0].id === item.targets[0].id);
            old.attempts++; old.guard = item.guard;
          }
        }
        if (run.review && blocked.length && blocked.length === a.operations.length && run.review.resubmissions < DREAM_LIMITS.resubmissions) {
          renew(run);
          const reasons = blocked.map(o => `${o.targets[0].id}: ${o.guard}`).join(', ');
          throw Error(`Protected rewrites (${reasons}). Nothing applied. Retry only these rewrites: preserve constraints verbatim, numbers, paths and code; tighten by removing exact duplicate sentences or retag unchanged text. Omit uncertain edits or submit [] to stop. ${DREAM_LIMITS.resubmissions - run.review.resubmissions} retries left.`);
        }
        let applied;
        try {
          applied = store(run.key, true, db => {
            if (!holdsLease(db, run.id, now())) throw Object.assign(Error('lease lost'), { code: 'leased' });
            // Capture external writes before our own note triggers fire, under the same write lock.
            const remaining = Math.max(0, readState(db).changesSince - run.snapshotChanges);
            const results = applyOperations(db, run.id, operations, {
              resolveEvidence:op=>run.scope==='system'?currentSupport(store,op,run,now()):null,
            });
            const all = [...results, ...dropped];
            const missed = results.some(r => r.state === 'dropped' && ['changed','error'].includes(r.reason));
            const changed = results.some(r => r.state === 'applied');
            const unresolved = review ? review.items.filter(item => !results.some(o => o.state === 'applied' && o.targets[0].id === item.targets[0].id)) : blocked;
            const status = changed ? (missed ? 'partially-applied' : 'committed')
              : missed ? 'all-dropped' : all.length || unresolved.length ? 'suppressed' : 'no-change';
            const more = missed || (a.hasMore === true && changed);
            const record = { id: run.id, scope: run.scope, sessionId: run.sessionId, trigger: run.trigger, startedAt: run.startedAt, finishedAt: now(), status,
              provider: run.provider, model: run.model, summary, operations: all, expiresAt: null, unresolved, resubmissions: review?.resubmissions ?? 0 };
            saveRun(db, record);
            if (run.scope==='system' && !missed) acknowledgeEvidence(db,run.evidenceRevision);
            finishLease(db, run.id, now(), status, remaining, more);
            return { all, status, record, more };
          });
        } catch (error) {
          settle(run, 'failed');
          throw Error(error?.code === 'leased' ? 'The partition lease expired; this Dream ended without changes.' : 'Memory storage failed; this Dream ended without changes.');
        }
        run.settled = true; run.status = applied.status;
        const count = s => applied.all.filter(o => o.state === s).length;
        journal({ outcome: applied.status, trigger: run.trigger, scope: run.scope, elapsedMs: now() - run.startedAt, rejections: run.rejections,
          applied: count('applied'), pending: count('pending'), dropped: count('dropped'), ops: Object.fromEntries(['merge', 'rewrite', 'retire', 'promote', 'reinforce'].map(k => [k, operations.filter(o => o.op === k).length])) });
        return { runId: run.id, status: applied.status, morePending: applied.more,
          unresolved: applied.record.unresolved.length, resubmissions: applied.record.resubmissions,
          results: applied.all.map(o => ({ op: o.op, targets: o.targets.map(t => t.id), state: o.state, ...(o.reason && o.state === 'dropped' && { reason: o.reason }), ...(o.after && { newId: o.after.id }) })),
          ...(applied.all.some(o => o.state === 'dropped') && { droppedMeaning: {
            changed: 'that memory changed after dream_status, so it was left alone; call dream_status again and re-read it if it still needs work',
            error: 'it could not be saved; nothing changed for it', duplicate: 'an active memory already has that text',
            sensitive:'protected wording, dates, paths or unsupported expiry; kept unchanged', retired:'never resurrect a retired summary', 'declined-before': 'the user declined this same proposal recently' } }),
          ...(applied.all.some(o => o.state === 'applied') && { undo: `dream_undo with this runId until ${day(now() + UNDO_MS)}` }),
        };
      },
    },
    dream_confirm: {
      description: 'Apply or decline items of a pending Dream, as the user decided in this conversation. Never call it without an explicit user decision.',
      parameters: params({ runId: { type: 'string' }, accept: { type: 'array', items: { type: 'integer' } }, decline: { type: 'array', items: { type: 'integer' } } }, ['runId']),
      async execute(a, exec) {
        requireHuman(exec);
        const located = locate(exec.agent.session, a?.runId);
        if (!located) throw Error('Unknown runId.');
        return confirm(located, a.accept ?? [], a.decline ?? []);
      },
    },
    dream_undo: {
      description: 'Undo an applied Dream (within 7 days) when the user asks. Items changed again after it stay as they are.',
      parameters: params({ runId: { type: 'string' } }, ['runId']),
      async execute(a, exec) {
        requireHuman(exec);
        const located = locate(exec.agent.session, a?.runId);
        if (!located) throw Error('Unknown runId.');
        return undo(located);
      },
    },
  };

  function locate(session, runId) {
    if (typeof runId !== 'string' || !/^d_[0-9a-f]{16}$/u.test(runId)) return null;
    for (const key of [projectKey(session?.header?.cwd), 'system'].filter(Boolean)) {
      const run = store(key, false, db => readRun(db, runId));
      if (run) return { key, run };
    }
    return null;
  }

  function promote(run, op, index) {
    // Legacy pending proposals can still be explicitly accepted, without moving originals.
    const origin = t => t.key ?? run.key;
    if(!op.targets.every(t=>store(origin(t),false,db=>canDream(db,{id:t.ref??t.id,version:t.version},now()))))
      return {...op,state:'dropped',reason:'changed'};
    const sources = op.quotes.map(q => { const t = op.targets.find(x => x.id === q.note); return t && (store(origin(t), false, db => sourcesFor(db, { id: t.ref ?? t.id, version: t.version })) ?? [])[q.index]; }).filter(Boolean);
    if (!sources.length) return { ...op, state: 'dropped', reason: 'changed' };
    const saved = store('system', true, db => savePromoted(db, run.id, index, { text: op.text, tags: op.tags, sources }));
    if (saved.status !== 'saved') return { ...op, state: 'dropped', reason: 'duplicate' };
    return { ...op, state: 'accepted', after: { id: saved.id, version: saved.version }, origins: [] };
  }

  function at(key, runId) {
    if (typeof key !== 'string' || !KEY_PATTERN.test(key)) return null;
    const run = store(key, false, db => readRun(db, runId));
    return run ? { key, run } : null;
  }

  function confirm({ key, run }, accept, decline, channel = 'session') {
    if (run.status !== 'pending') return { runId: run.id, status: run.status, message: 'Nothing waits for confirmation in this Dream.' };
    if (run.expiresAt && run.expiresAt <= now()) { store(key, true, db => expirePending(db, now())); return { runId: run.id, status: 'expired' }; }
    const ops = run.operations.map(o => ({ ...o }));
    const pick = list => new Set(list.filter(i => Number.isSafeInteger(i) && ops[i]?.state === 'pending'));
    const yes = pick(accept), no = pick(decline);
    for (const i of yes) if (no.has(i)) no.delete(i);
    for (const i of yes) {
      if (ops[i].op === 'promote') { try { ops[i] = promote(run, ops[i], i); } catch { ops[i] = { ...ops[i], state: 'dropped', reason: 'error' }; } continue; }
      const [r] = store(key, true, db => applyOperations(db, run.id, [{ ...ops[i], index: i }]));
      ops[i] = { ...r, state: r.state === 'applied' ? 'accepted' : r.state };
    }
    for (const i of no) ops[i] = { ...ops[i], state: 'declined' };
    const left = ops.some(o => o.state === 'pending');
    const status = left ? 'pending' : ops.some(o => o.state === 'accepted') ? 'confirmed' : 'discarded';
    store(key, true, db => { if (no.size) suppress(db, [...no].map(i => ops[i].fingerprint ?? fingerprint(ops[i])), now()); saveRun(db, { ...run, finishedAt: now(), status, operations: ops }); });
    journal({ outcome: status === 'confirmed' && left ? 'partially-confirmed' : status, scope: run.scope, channel, accepted: yes.size, declined: no.size });
    return { runId: run.id, status, results: ops.map((o, index) => ({ index, op: o.op, state: o.state, ...(o.reason && { reason: o.reason }),
      ...(o.origins?.some(x => x.state !== 'applied') && { note: 'the system copy was saved, but some project copies stayed; the next Dream will see the duplicate' }) })) };
  }

  function undo({ key, run }, channel = 'session') {
    if (run.undoneAt) return { runId: run.id, status: 'undone', message: 'Already undone.' };
    if (!run.finishedAt || now() - run.finishedAt > UNDO_MS) return { runId: run.id, status: run.status, message: 'The 7-day undo window has passed.' };
    const local = run.operations.filter(o => o.op !== 'promote');
    const results = store(key, true, db => { const r = undoOperations(db, run.id, run.operations.map(o => (o.op === 'promote' && o.state==='accepted' ? { ...o, state: 'skip' } : o))); markUndone(db, run.id, now()); return r; });
    for (const [i, o] of run.operations.entries()) {
      if (o.op !== 'promote' || o.state !== 'accepted') continue;
      const ok = store('system', true, db => retireProduct(db, run.id, o.after));
      if (ok) for (const x of o.origins ?? []) if (x.state === 'applied') store(x.key, true, db => restoreOrigins(db, run.id, [{ id: x.id, version: x.version }]));
      results.push({ index: i, state: ok ? 'undone' : 'kept', ...(!ok && { reason: 'changed' }) });
    }
    journal({ outcome: 'undone', scope: run.scope, channel, undone: results.filter(r => r.state === 'undone').length, kept: results.filter(r => r.state === 'kept').length });
    return { runId: run.id, status: 'undone', results, ...(local.length === 0 && !results.length && { message: 'Nothing in this Dream was applied.' }) };
  }

  // The preset a session runs now: its creation header, or the preset selected on it
  // while it was blank (which lives in the session's agentPreset record, not the header).
  const recordedPreset = session => {
    let recorded;
    try { recorded = ctx.get?.('agentPresets')?.presetForSession(session); } catch { /* an unreadable record falls back to the header */ }
    return recorded ?? session?.header?.agentPreset ?? null;
  };
  const liveAgent = session => { try { return ctx.get?.('agents')?.get(session.id); } catch { /* no registry */ } };
  const main = session => !!session?.header && session.header.origin === undefined && (session.header.delegationDepth ?? 0) === 0;
  function uninstall(agent, replace = false) {
    if (!agent || (!replace && agent[INSTALL]?.token !== token)) return;
    for (const dispose of agent[INSTALL]?.disposers ?? []) { try { dispose(); } catch { /* already gone */ } }
    delete agent[INSTALL]; mine.delete(agent);
  }
  // Mask every inherited tool, then offer only the Dream tools on the agent's own scope.
  function install(agent) {
    const prior = agent[INSTALL];
    if (prior?.token === token) return true;
    if (prior) uninstall(agent, true);
    const disposers = [];
    try {
      const registry = agent.ctx.get('tools');
      disposers.push(registry.restrict({ allow: [] }));
      for (const [name, def] of Object.entries(tools)) disposers.push(registry.register({ name, ...def, output,
        execute: async (args, exec) => {
          if (exec?.agent !== agent || agent[INSTALL]?.disposers !== disposers || !main(agent.session) ||
              !isDreamSession(agent.session) || liveAgent(agent.session) !== agent) throw Error('Dream tools belong to their own session.');
          exec.signal?.throwIfAborted();
          return def.execute(args, exec);
        } }));
      disposers.push(registry.guard(exec => (exec.agent === agent && !DREAM_TOOLS.includes(exec.name) ? 'Tool is outside the memory Dream preset.' : undefined)));
      agent[INSTALL] = { token, disposers }; mine.add(agent);
      return true;
    } catch (error) {
      for (const dispose of disposers.reverse()) { try { dispose(); } catch {} }
      ctx.logger?.warn?.('Memory Dream tools unavailable: ' + String(error?.message ?? error)); return false; }
  }
  // Bring a session's mark and its agent's tools in line with the preset it runs now.
  function sync(session, agent = liveAgent(session), selected) {
    const dream = main(session) && (selected ?? recordedPreset(session)) === DREAM_PRESET;
    if (dream !== isDreamSession(session)) markDreamSession(session, dream);
    if (agent && agent.session === session) { if (dream) install(agent); else if (agent[INSTALL]) uninstall(agent); }
    return dream;
  }
  if (ctx.effect) ctx.effect(() => () => { for (const agent of mine) uninstall(agent); });

  // A session created with the preset (scheduled task, resume) is equipped here.
  ctx.on('agent/created', ({ agent }) => {
    const session = agent.session;
    if (!main(session)) return;
    sync(session, agent);
  }, { global: true });

  for (const agent of ctx.get?.('agents')?.list?.() ?? []) sync(agent.session, agent);

  // A blank session that selects the preset in place is recomposed without a new
  // agent/created, so it is equipped when its selection is logged. Every other
  // session is checked once at its first event, which also covers a plugin reload.
  ctx.on('session/event', (session, event) => {
    if (event?.type === 'turn/end') { settleTurn(session, event); return; }
    if (event?.type === 'agent-preset/selected') sync(session, liveAgent(session), event.data?.agentPreset);
    else if (!seen.has(session)) { seen.add(session); sync(session); }
  }, { global: true });

  function settleTurn(session, event) {
    reserved.delete(session.id); triggers.delete(session.id); scheduledScopes.delete(session.id); humanTurns.delete(session.id);
    const run = runs.get(session.id);
    if (!run) return;
    runs.delete(session.id);
    if (!run.settled) settle(run, event.data?.reason?.kind === 'completed' ? 'incomplete' : 'failed');
  }

  // A refused wake-up spends no model call. The rejected reminder never reaches the
  // history, so the reason is appended in its place.
  const refuse = (session, outcome, scope, reason, reminder) => {
    journal({ outcome, trigger: 'schedule', scope, gate: reason });
    try {
      const source = { kind: 'auto-memory', form: 'dream-skip' };
      // A rejected pre-step never admits the schedule message. Bind only a
      // successful no-op to its delivery for session-link's receipt check.
      if (reason === 'no-change' && reminder?.id && isDreamReminder(reminder)) {
        source.gate = reason;
        source.scheduleMessageId = reminder.id;
      }
      session.append('user/message', { id: randomUUID(), role: 'user', source,
        content: [{ type: 'text', text: `【记忆整理】${day(now())} 未执行：${GATE_TEXT[reason] ?? reason}。` }] }, { surfaceOp: 'append' });
    } catch { /* the journal still records the refusal */ }
    return { kind: 'reject' };
  };

  // Light gate: a scheduled wake-up with nothing to curate spends no model call.
  ctx.on('agent/pre-step', async (payload, next) => {
    const session = payload.agent?.session;
    const human = (payload.messages ?? []).some(m => m?.source?.kind === 'user' && m.source.principal === undefined);
    if (!isDreamSession(session) && !sync(session, payload.agent)) {
      // A wake-up that reached a normal session has no Dream tools: run there it spends the
      // model on an ordinary task and leaves no trace in the partition. The scheduler
      // repairs the task and holds the partition for a while.
      const stray = payload.step === 1 && !human && (payload.messages ?? []).find(isDreamReminder);
      return stray ? refuse(session, 'stray', reminderScope(textOf(stray)), 'stray') : next();
    }
    if (!main(session) || payload.agent[INSTALL]?.token !== token) return { kind: 'reject' };
    const registry = payload.agent.ctx.get('tools');
    const visible = registry.getAll(payload.agent);
    if (visible.some(def => !DREAM_TOOLS.includes(def.name))) throw Error('Unexpected memory Dream tool.');
    const policy=features?.policy;
    if(policy && ['local','paused'].includes(policy.mode()))return refuse(session,'skipped','project','policy');
    if (!human && (payload.messages??[]).some(m=>m.source?.kind==='session-link'))return {kind:'reject'};
    if (human) humanTurns.add(session.id);
    if (payload.step === 1) {
      const reminder = (payload.messages ?? []).find(isReminder);
      if(reminder && !human)triggers.set(session.id,reminder.id);
      else triggers.delete(session.id);
      if (reminder && !human) {
        const scope = reminderScope(textOf(reminder)), key = keyOf(session, scope);
        scheduledScopes.set(session.id,scope);
        let verdict;
        try {
          const state=scope==='system'?systemGateState(store,listKeys,now()):key && store(key,false,db=>readState(db));
          verdict=state ? gate(state,now()) : {ok:false,reason:'too-few'};
          if(verdict.ok && policy && !policy.shouldDream(state))verdict={ok:false,reason:'adaptive'};
          if(verdict.ok && policy && (!policy.dreamBudget() || !policy.reserve('dream',key)))verdict={ok:false,reason:'budget'};
        }
        catch { verdict = { ok: false, reason: 'retry-later' }; }
        if (!verdict.ok) return refuse(session, 'skipped', scope, verdict.reason, reminder);
        if(policy)reserved.add(session.id);
      }
    }
    return next();
  }, { global: true });

  ctx.on('agent/disposed', ({ agent }) => {
    const run = runs.get(agent?.session?.id);
    if (run && !run.settled) settle(run, 'failed');
    reserved.delete(agent?.session?.id); runs.delete(agent?.session?.id); triggers.delete(agent?.session?.id); scheduledScopes.delete(agent?.session?.id); humanTurns.delete(agent?.session?.id); uninstall(agent);
  }, { global: true });

  // The owner has seen a committed run's notice in a conversation; it is not shown again.
  const acknowledge = (key, runId) => { if (!at(key, runId)) return false; store(key, true, db => acknowledgeRun(db, runId)); return true; };

  return { tools, runs, confirm, undo, locate, at, acknowledge, pendingView };
}

export { DREAM_PRESET, isDreamSession, isSafe };
