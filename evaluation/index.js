import { snapshot, suppressed } from '../dream-store.js';
import { validateDream, DREAM_LIMITS } from '../dream-proposal.js';
import { isSafe } from '../engine.js';
import { compare } from './report.js';

// This simulator receives only detached values. It cannot run a model, acquire a
// lease or call a database writer. Only exact duplicates are proposed locally.
export function simulate(scope, rows, declined = new Set()) {
  const notes = new Map(), keep = new Map(), proposals = [];
  const skipped = { protected:0, unsafe:0, suppressed:0, rejected:0 };
  for (const [i, row] of rows.entries()) {
    if (!row.writable) { skipped.protected++; continue; }
    if (!isSafe(row.text) || !Array.isArray(row.tags) || !row.tags.every(t => isSafe(t) && t.trim().toLowerCase() !== 'secret')) {
      skipped.unsafe++; continue;
    }
    const note = { ...row, ordinal:i + 1 };
    notes.set(row.id, note);
    const key = JSON.stringify([row.text, [...row.tags].sort()]);
    if (!keep.has(key)) keep.set(key, row.id);
    else proposals.push({ op:'retire', targets:[row.id], reason:'duplicate', by:keep.get(key) });
  }
  const changes = [];
  for (const proposal of proposals.slice(0, DREAM_LIMITS.operations)) {
    const result = validateDream({ summary:'Offline duplicate check', operations:[proposal] }, { scope, notes, suppressed:declined });
    if (!result.ok) { skipped.rejected++; continue; }
    if (result.value.dropped.length) { skipped.suppressed++; continue; }
    const [op] = result.value.operations;
    const target = notes.get(op.targets[0].id);
    changes.push({ retire:target.ordinal, keep:notes.get(op.by).ordinal });
    notes.delete(target.id);
  }
  return { before:rows.length, after:rows.length - changes.length, changes, skipped,
    remaining:Math.max(0, proposals.length - DREAM_LIMITS.operations), modelCalls:0, writes:0 };
}

export function demo() {
  const rows = ['Alpha','Beta','Alpha','Beta','Gamma'].map((text, i) => ({
    id:`example${i}`, version:1, kind:'original', text, tags:['demo'], writable:i !== 3,
  }));
  return simulate('project', rows);
}

export function createFeature(env) {
  return {
    async handle(action, _input, { scope, key }) {
      if (action === 'compare') return compare();
      if (action === 'demo') return demo();
      if (action !== 'dryRun') return { error:'不支持此评测操作' };
      const library = env.features.library;
      const data = env.store(key, false, db => {
        const rows = snapshot(db, { write:false }).map(note => {
          const { id, version, kind, text, tags } = note;
          const writable = library.visible(db, note) && library.meta(db, note).locked === false;
          return { id, version, kind, text, tags, writable };
        });
        return { rows, declined:suppressed(db, env.now()) };
      });
      return simulate(scope, data?.rows ?? [], data?.declined);
    },
  };
}
