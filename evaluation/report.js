import { createHash } from 'node:crypto';
import { validate } from '../proposal.js';
import { resolvedTier, isMemoryIntentBlocked, projectReview } from '../intent-jev.js';
import { recallCandidates } from '../scoped-reader.js';
import { validateDream } from '../dream-proposal.js';
import { fingerprint } from '../dream-store.js';
import { normalize } from '../curated-store.js';
import { cases } from './cases.js';

const dataset = createHash('sha256').update(JSON.stringify(cases)).digest('hex');
const predict = {
  write({ text, quote = text, unread, known, extra }) {
    const result = validate({ action:'save', text, tags:['doc'], sources:[{ id:'e1', quote }], ...extra }, {
      opened:new Map(unread ? [] : [['e1', { text }]]),
      known:known ? [{ id:'n1', version:1, text, tags:['doc'] }] : [],
    });
    return result.ok ? result.value.action : result.check;
  },
  scope({ scores, first, second }) {
    if (first) return projectReview(first, second);
    const [session, project, system, unspecified] = scores;
    const tier = resolvedTier({ session, project, system, unspecified });
    return tier ? `${tier.scope}:${tier.scopeSource}` : 'clarify';
  },
  privacy({ text }) { return isMemoryIntentBlocked(text) ? 'block' : 'allow'; },
  dream({ text = '文档使用短标题', kind = 'curated', writable = true, retired, declined }) {
    const note = { id:'n1', version:1, kind, writable, text:'文档使用简明标题', tags:['doc'] };
    const op = { op:'rewrite', targets:['n1'], text, tags:['doc'], reason:'tighten' };
    const result = validateDream({ summary:'Offline', operations:[op] }, {
      scope:'project', notes:new Map([[note.id, note]]),
      retired:new Set(retired ? [normalize(text)] : []),
      suppressed:new Set(declined ? [fingerprint({ ...op, targets:[note] })] : []),
    });
    if (!result.ok) return result.check;
    return result.value.dropped[0]?.reason ?? (result.value.operations[0].pending ? 'review' : 'eligible');
  },
  recall({ query, size, relevant, tags = [], text = 'Style' }, recent) {
    const rows = Array.from({ length:size }, (_, index) => {
      const id = index + 1;
      return relevant.includes(id) ? { id, text:`${text} ${id}`, tags, scope:'project' }
        : { id, text:`Other ${id}`, tags:['other'], scope:'project' };
    });
    const selected = recent ? rows.slice(0, 60) : recallCandidates([[], rows, []], query);
    return selected.slice(0, 60).map(row => row.id);
  },
};

function score(group, item, actual) {
  if (group !== 'recall') {
    if (typeof actual !== 'string' || !/^[a-z:-]{1,50}$/u.test(actual)) throw new Error('Invalid outcome');
    return { id:item.id, expected:item.expected, actual, pass:actual === item.expected };
  }
  if (!Array.isArray(actual) || actual.length > 60 || new Set(actual).size !== actual.length ||
      !actual.every(n => Number.isInteger(n) && n >= 1 && n <= item.size)) throw new Error('Invalid shortlist');
  const hits = actual.filter(id => item.relevant.includes(id));
  return { id:item.id, expected:item.relevant, actual, pass:hits.length === item.relevant.length,
    precision:hits.length / (actual.length || 1), recall:hits.length / item.relevant.length,
    reciprocalRank:hits.length ? 1 / (actual.indexOf(hits[0]) + 1) : 0 };
}

function evaluate(policy, reference) {
  const groups = {};
  for (const [group, items] of Object.entries(cases)) {
    const rows = items.map(item => score(group, item, reference
      ? reference.groups[group].rows.find(r => r.id === item.id).actual
      : predict[group](item, policy === 'recent-60')));
    groups[group] = { passed:rows.filter(row => row.pass).length, total:rows.length, rows };
    if (group === 'recall') {
      for (const k of ['precision','recall','reciprocalRank']) groups[group][k] = rows.reduce((sum, r) => sum + r[k], 0) / rows.length;
    }
  }
  return { policy, groups };
}

// Re-score prior predictions against the same labels; never trust stored totals.
export function compare(reference) {
  if (reference !== undefined && (reference?.schema !== 1 || reference.dataset !== dataset ||
    typeof reference.current?.policy !== 'string' || !/^[\w.-]{1,64}$/u.test(reference.current.policy))) throw new Error('Incompatible report');
  const baseline = reference ? evaluate(reference.current.policy, reference.current) : evaluate('recent-60');
  const current = evaluate('local-v1');
  const changes = [];
  for (const [group, { rows }] of Object.entries(current.groups)) {
    rows.forEach((row, i) => {
      const before = baseline.groups[group].rows[i];
      if (JSON.stringify(before.actual) !== JSON.stringify(row.actual)) {
        const delta = group === 'recall' ? row.recall - before.recall || row.reciprocalRank - before.reciprocalRank || row.precision - before.precision : Number(row.pass) - Number(before.pass);
        changes.push({ group, id:row.id, change:delta > 0 ? 'improved' : delta < 0 ? 'regressed' : 'changed' });
      }
    });
  }
  return { schema:1, dataset, modelCalls:0, baseline, current, changes };
}
