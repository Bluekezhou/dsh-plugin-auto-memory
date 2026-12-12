import { isDreamSession, scopeKeys } from './scopes.js';
import { KEY_PATTERN, parseDreamUpdate, withDreamUpdate } from './dream-settings.js';
import { listRuns, readState, UNDO_MS } from './dream-store.js';
import { HttpError, reply, checkWrite } from './task-web.js';

// Owner-only route of the Dream: settings, the lists that wait for a decision, run
// history with undo, and what a business conversation shows. Confirming and undoing
// are the owner's acts; the model never calls this route.
const PATH = '/api/auto-memory/dream', MAX_BODY = 8 * 1024, NOTICE_MS = 48 * 3600_000;
const validId = s => typeof s === 'string' && s.length > 0 && s.length <= 256 && !/[\s\x00-\x1f\x7f]/u.test(s);
const publicConfig = ({ enabled, minHours, minSessions, cadence, confirm }) => ({ enabled, minHours, minSessions, cadence, confirm });
const counts = ops => Object.fromEntries(['merge', 'rewrite', 'retire', 'promote'].map(k => [k, ops.filter(o => o.op === k && ['applied', 'accepted'].includes(o.state)).length]));
const ints = v => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > 64 || !v.every(n => Number.isSafeInteger(n) && n >= 0)) throw new HttpError(400);
  return v;
};
async function readAction(req) {
  if (Number(req.headers['content-length']) > MAX_BODY) throw new HttpError(413);
  const chunks = []; let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > MAX_BODY) throw new HttpError(413);
    chunks.push(chunk);
  }
  let a;
  try { a = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400); }
  if (!a || typeof a !== 'object' || Array.isArray(a) || typeof a.action !== 'string') throw new HttpError(400);
  return a;
}

export function installDreamWeb(ctx, { store, listKeys, readConfig, modifyConfig, scheduler, dream, now = Date.now }) {
  const runView = r => ({ runId: r.id, scope: r.scope, status: r.status, trigger: r.trigger, at: r.finishedAt ?? r.startedAt, summary: r.summary, sessionId: r.sessionId,
    counts: counts(r.operations), undone: !!r.undoneAt,
    undoable: !r.undoneAt && r.operations.some(o => ['applied', 'accepted'].includes(o.state)) && r.finishedAt > now() - UNDO_MS });
  const rowsOf = key => store(key, false, db => listRuns(db, 30)) ?? [];
  const waiting = r => r.status === 'pending' && (!r.expiresAt || r.expiresAt > now());

  /** What a business conversation shows: a list that waits for the owner, and its project's last committed Dream. */
  async function dock(sessionId) {
    const session = ctx.get?.('agents')?.get(sessionId)?.session;
    const keys = session && !isDreamSession(session) ? scopeKeys(session) : undefined;
    if (!keys?.project) return {};
    const { config } = await readConfig();
    const system = rowsOf('system').find(waiting), project = rowsOf(keys.project).find(waiting);
    const notice = rowsOf(keys.project).find(r => ['committed', 'partially-applied'].includes(r.status) && !r.undoneAt && !r.acknowledged && r.finishedAt > now() - NOTICE_MS);
    const list = system ?? project, snoozed = config.snoozeUntil > now();
    return { ...(snoozed && { snoozed }),
      ...(list && !snoozed && { pending: { key: system ? 'system' : keys.project, ...dream.pendingView(list) } }),
      ...(notice && { notice: { key: keys.project, ...runView(notice) } }) };
  }

  async function snapshot() {
    const { config, tasks } = await readConfig();
    const schedule = ctx.get?.('schedule');
    const items = typeof schedule?.list === 'function' ? (await schedule.list({ limit: 500 })).items : [];
    const titles = new Map(scheduler.partitions().map(p => [p.key, p.title]));
    const rows = [], pending = [], runs = [];
    for (const key of new Set(['system', ...Object.keys(tasks), ...(listKeys?.() ?? [])])) {
      const t = tasks[key], item = t && items.find(i => i.id === t.id), state = store(key, false, db => readState(db));
      if (t || state?.active > 0) rows.push({ key, scope: key === 'system' ? 'system' : 'project', title: t?.title ?? (key === 'system' ? '整理记忆 · 系统' : titles.get(key) ?? ''),
        managed: !!t, removed: !!t?.removed, status: item?.status ?? null, next: item?.scheduledAtLocal ?? null,
        active: state?.active ?? 0, lastDreamAt: state?.lastDreamAt ?? null });
      for (const r of rowsOf(key)) {
        const view = runView(r);
        if (waiting(r)) pending.push({ key, ...dream.pendingView(r) });
        // A mixed batch needs both the review card and the history undo action.
        if (!waiting(r) || view.undoable) runs.push({ key, ...view });
      }
    }
    runs.sort((a, b) => b.at - a.at);
    return { config: publicConfig(config), tasks: rows, pending, runs: runs.slice(0, 30) };
  }

  return ctx.inject(['webServer', 'connection'], scope => scope.effect(() => scope.webServer.register({ kind: 'exact', path: PATH, async handler(req, res) {
    try {
      const { peer, rejection } = scope.connection.admit(req);
      if (rejection === 401) throw new HttpError(401);
      if (rejection || peer?.principal?.kind !== 'owner') throw new HttpError(403);
      if (!['GET', 'POST'].includes(req.method)) throw new HttpError(405);
      if (req.method === 'GET') {
        const q = new URL(req.url, 'http://localhost').searchParams, sessionId = q.get('sessionId');
        if (q.size > 1 || (sessionId !== null && !validId(sessionId))) throw new HttpError(400);
        return reply(res, 200, sessionId ? await dock(sessionId) : await snapshot());
      }
      checkWrite(req.headers, 'x-auto-memory-dream');
      if (req.url !== PATH) throw new HttpError(400);
      const a = await readAction(req);
      if (res.destroyed || req.aborted) return;
      let result = { ok: true };
      if (a.action === 'config') {
        const { action, ...fields } = a, update = parseDreamUpdate(fields);
        if (!update) throw new HttpError(400);
        await modifyConfig(cur => ({ ...cur, config: withDreamUpdate(cur.config, update) }));
        await scheduler.reconcile();
        result = await snapshot();
      } else if (a.action === 'snooze') {
        if (!Number.isSafeInteger(a.hours) || a.hours < 1 || a.hours > 72) throw new HttpError(400);
        await modifyConfig(cur => ({ ...cur, config: { ...cur.config, snoozeUntil: now() + a.hours * 3600_000 } }));
      } else if (a.action === 'restore') {
        if (!await scheduler.restore(a.key)) throw new HttpError(400);
      } else if (['confirm', 'undo', 'ack', 'run'].includes(a.action)) {
        if (typeof a.key !== 'string' || !KEY_PATTERN.test(a.key)) throw new HttpError(400);
        if (a.action === 'run') { const code = await scheduler.manualRun(a.key); result = { ok: code === 'started', code }; }
        else {
          const located = dream.at(a.key, a.runId);
          if (!located) throw new HttpError(404);
          if (a.action === 'confirm') result = dream.confirm(located, ints(a.accept), ints(a.decline), 'web');
          else if (a.action === 'undo') result = dream.undo(located, 'web');
          else dream.acknowledge(a.key, a.runId);
        }
      } else throw new HttpError(400);
      reply(res, 200, result);
    } catch (error) { reply(res, error instanceof HttpError ? error.status : 503, { error: 'Dream request failed' }); }
    },
  }), 'auto-memory: owner dream route'));
}
