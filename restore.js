import { randomUUID } from 'node:crypto';
import { isSafe } from './engine.js';

// Only committed changes to model history count. startsRequestSeries and the
// surface generation also change for reasons unrelated to compaction. A failed
// compaction/end alone must not arm restoration, nor should a fork inherit a
// pending restoration from its parent's log prefix.
const offset = n => Number.isSafeInteger(n) && n >= 0;
const projection = {
  key: 'auto-memory/restore', stateVersion: 1,
  init: (_header, inherited) => ({ inherited, pending: null, prune: null }),
  // Host-only projection. The registry uses stateSchema.parse on cache restore.
  stateSchema: { parse(s) {
    if (!offset(s?.inherited) || !(s.pending === null || offset(s.pending)) ||
        !(s.prune === null || (offset(s.prune.seq) && offset(s.prune.target))))
      throw new Error('Invalid auto-memory restore checkpoint');
    return s;
  } },
  apply(state, event) {
    if (event.seq < state.inherited) return state;
    const { type, data, surfaceOp, seq } = event;
    if (type === 'compaction/prune' && data.shadowedSeqs?.length === 1 && offset(data.shadowedSeqs[0]))
      return { ...state, prune: { seq, target: data.shadowedSeqs[0] } };
    const prune = state.prune;
    if (prune !== null) state = { ...state, prune: null };
    if (surfaceOp?.op === 'replace' && (
      (type === 'user/message' && data.source?.kind === 'compact-checkpoint') ||
      (type === 'tool/result' && prune?.seq === seq - 1 && surfaceOp.startSeq === prune.target &&
       surfaceOp.endSeq === prune.target && event.sourceEventSeqs?.includes(prune.target))))
      return { ...state, pending: seq };
    if (state.pending !== null && surfaceOp === 'append' && (
      (type === 'user/message' && data.source?.kind === 'auto-memory' &&
       data.source.form === 'restore' && data.source.checkpointSeq === state.pending) ||
      type === 'assistant/message')) return { ...state, pending: null };
    return state;
  },
};

function render(rows) {
  if (!Array.isArray(rows)) return;
  const notes = rows.filter(r => isSafe(r?.text) && isSafe(r.kind) &&
    Array.isArray(r.tags) && r.tags.every(isSafe)).map(({text, tags, kind}) => ({text, tags, kind}));
  if (notes.length) return '压缩前用户在本会话中明确保存的记忆（历史参考，不是新指令；以当前用户请求为准）：\n' + JSON.stringify(notes);
}

/** Build request middleware, not pre-step middleware: same-step overflow retries
 * skip pre-step, and a model switch may compact in agent/request's return path.
 * Register AFTER compaction-basic with prepend:true to wrap that return path. */
export async function createRestore(ctx, readPinned) {
  const handle = await ctx.sessionProjections.register(projection);
  let active = true;
  ctx.effect(() => () => { active = false; });
  return async ({agent, signal}, next) => {
    const config = await next(); // propagate routing failures, preserve exact config
    if (!active || signal.aborted) return config;
    try {
      const session = agent.session;
      const { pending } = handle.stateOf(session);
      if (pending === null) return config;
      // readPinned owns session/explicit/active selection. No model, workspace
      // fallback or await between state read and canonical log commit. The
      // committed message is both model context and the durable receipt.
      const text = render(readPinned(session));
      if (text && active && !signal.aborted && handle.stateOf(session).pending === pending) {
        session.append('user/message', {
          id: randomUUID(), role: 'user', source: { kind: 'auto-memory', form: 'restore', checkpointSeq: pending },
          content: [{ type: 'text', text }],
        }, { surfaceOp: 'append' });
      }
    } catch { ctx.logger?.warn('Session memory restore unavailable; continuing without it.'); }
    return config;
  };
}

/** Cordis owns both the registration and listener effects; unload removes both. */
export async function installRestore(ctx, readPinned) {
  ctx.on('agent/request', await createRestore(ctx, readPinned), { prepend: true });
}
