import { support, permission } from './dream-evidence.js';
import { isSafe } from './engine.js';
import { normalize } from './curated-store.js';
import { LIMITS, noteIssue, validTags } from './proposal.js';
import { fingerprint, legacyFingerprint } from './dream-store.js';

export const DREAM_LIMITS = Object.freeze({ operations: 12, mergeMin: 2, mergeMax: 6, summaryMax: 400, rejections: 3, resubmissions: 2 });
export const dreamLimitsText = `operations: at most ${DREAM_LIMITS.operations}; every memory id may be a target of only one operation and a memory named in "by" may not be a target; ` +
  `merge: ${DREAM_LIMITS.mergeMin}-${DREAM_LIMITS.mergeMax} writable model summaries; rewrite: one writable model summary; retire: one writable memory; ` +
  `Only in a system Dream: promote a general preference, or reinforce a writable system note named in by with new evidence. Cite every project target: 3 independent projects and sessions or one explicitlyGlobal quote. Leave projects intact. Demote a prior promotion using retire reason project-only. No permissions, local details, unresolved conflicts or implicit grants. ` +
  `text: one note of ${LIMITS.textMin}-${LIMITS.textMax} characters describing the rule in words, no runnable commands, credentials or private-file references; ` +
  `tags: ${LIMITS.tagsMin}-${LIMITS.tagsMax}, each 1-${LIMITS.tagMax} characters; sources: ${LIMITS.sourcesMin}-${LIMITS.sourcesMax} picks {note, quote} where quote is a quote id (q1, q2, ...) that read_memory showed for that note; summary: 1-${DREAM_LIMITS.summaryMax} characters.`;

const REASONS = { rewrite: ['absolute-date', 'tighten', 'retag'], retire: ['duplicate', 'superseded', 'stale','project-only'] };
const datePattern = /(?:\d{4}-\d{1,2}-\d{1,2}|\d{4}年\d{1,2}月\d{1,2}日|\d{4}\/\d{1,2}\/\d{1,2})/u;
const hints = {
  batch: 'hasMore must be boolean; use true only with a full batch at the current operationBudget',
  shape: 'pass {summary, operations}; each operation is {op, targets, text?, tags?, sources?, reason?, by?} with targets a list of memory ids from dream_status',
  summary: `summary must be 1-${DREAM_LIMITS.summaryMax} plain characters`,
  'too-many': `submit at most ${DREAM_LIMITS.operations} operations; keep the most valuable ones`,
  op: 'op must be merge, rewrite, retire, promote or reinforce',
  unknown: 'every target and "by" must be an id listed by dream_status',
  'read-only': 'memories marked readonly may only be named in "by" (or as promote targets in a system Dream); they cannot be changed here',
  'targets-count': 'merge needs 2-6 targets; rewrite and retire need exactly one',
  'target-twice': 'a memory may be a target of only one operation; drop or combine the duplicates',
  'by-targeted': 'a memory named in "by" must stay active, so it cannot also be a target',
  'original': 'a verbatim user note (kind original) may only be retired as a duplicate of another memory',
  'note-text': 'text must be one concise note of 4-480 characters in words, without commands, credentials or private-file references',
  'note-tags': `tags must be ${LIMITS.tagsMin}-${LIMITS.tagsMax} short labels of at most ${LIMITS.tagMax} characters`,
  sources: `cite ${LIMITS.sourcesMin}-${LIMITS.sourcesMax} sources as {note, quote}, where note is one of this operation's targets and quote an id such as q1 shown by read_memory for it`,
  'sources-spread': 'a merge must cite quotes from at least two of its targets',
  unread: 'call read_memory for every target before citing its quotes',
  reason: 'rewrite reason must be absolute-date, tighten or retag; retire reason must be duplicate, superseded or stale',
  'by-required': 'retire as duplicate or superseded must name the covering memory in "by"',
  'by-order': 'superseded needs a "by" memory recorded later than the target, with both dates known',
  'no-change': 'a rewrite must change the text or the tags',
  'date-missing': 'an absolute-date rewrite must contain an explicit date such as 2026-12-08, and its target must have a known recorded date',
  'duplicates-active': 'the new text equals another active memory; retire this one as its duplicate instead',
  resurrects: 'the new text equals a memory that was retired before; do not bring it back',
  'promotion-proof': 'Read and cite each target, three distinct projects and sessions or one explicitlyGlobal human quote. Do not promote authorizations or project-specific details.',
  'promote-targets': 'only a system Dream may promote or reinforce, using 1-4 read-only project summaries with independent user quotes from three projects or a host-marked global quote',
};
export const dreamHint = check => hints[check] ?? 'the operations do not match the required format';

const reject = (check, index) => ({ ok: false, check, ...(index !== undefined && { index }) });
const fields = (o, allowed) => o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).every(k => allowed.includes(k));

// Conservative review triggers, not a proof of semantic equivalence. Even a retained
// negation may have moved to a different clause. Tag-only edits need no review.
const guarded = /禁止|不|仅|必须|除非|只有|不得|先确认|授权|允许|权限|例外|无需|严禁|请勿|切勿|\b(?:not|never|no|only|unless|except|must|require[sd]?|forbid\w*|allow\w*|permission|approval|authorized?|cannot)\b|n['’]t\b/iu;
const literals = text => (text.match(/`[^`]+`|(?:[A-Za-z]:)?[/\\][\w./\\-]+|\d+(?:\.\d+)*/gu) ?? []).sort();
// Prove a narrow equivalence, not merely equal sets of guard words: moving a
// negation or swapping the subjects of a permission can invert its meaning.
// Only remove exact adjacent duplicate sentences; don't parse quotes/code.
function deduplicate(text) {
  if (/[`"'“”‘’「」『』《》\r\n]/u.test(text)) return text;
  const parts = text.split(/(?<=。)/u);
  return parts.filter((s, i) => s !== parts[i - 1]).join('');
}
function reviewReason(op) {
  const before = op.targets.map(t => t.text).join('\n');
  if (before === op.text) return null;
  const after = op.reason === 'absolute-date' ? op.text.replace(datePattern, '') : op.text;
  if (JSON.stringify(literals(before)) !== JSON.stringify(literals(after))) return 'literal';
  if (op.op === 'rewrite' && op.reason === 'tighten' && deduplicate(before) === op.text) return null;
  return guarded.test(before) || guarded.test(op.text) ? 'constraint' : null;
}

/**
 * Validate one dream_apply call against the run's snapshot.
 * ctx.notes: Map id -> {id, version, kind:'curated'|'original', text, tags, recordedAt, sources, writable, project?}
 * ctx.opened: ids read with read_memory; ctx.retired: normalized retired texts; ctx.suppressed: fingerprints.
 */
export function validateDream(args, ctx) {
  const { scope, notes, opened = new Set(), retired = new Set(), suppressed = new Set() } = ctx;
  if (!fields(args, ['summary', 'operations', 'hasMore']) || !Array.isArray(args.operations)) return reject('shape');
  const summary = typeof args.summary === 'string' ? args.summary.trim() : '';
  if (!summary || summary.length > DREAM_LIMITS.summaryMax || !isSafe(summary)) return reject('summary');
  if (args.operations.length > DREAM_LIMITS.operations) return reject('too-many');
  if (args.hasMore !== undefined && (typeof args.hasMore !== 'boolean' || (args.hasMore && args.operations.length !== (ctx.limit ?? DREAM_LIMITS.operations)))) return reject('batch');
  const targeted = new Set(), named = new Set(), out = [], dropped = [];
  for (const [index, raw] of args.operations.entries()) {
    if (!fields(raw, ['op', 'targets', 'text', 'tags', 'sources', 'reason', 'by']) || !Array.isArray(raw.targets) || !raw.targets.every(t => typeof t === 'string')) return reject('shape', index);
    const a = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== null && v !== undefined));
    if (!['merge', 'rewrite', 'retire', 'promote', 'reinforce'].includes(a.op)) return reject('op', index);
    const targets = a.targets.map(id => notes.get(id));
    if (targets.some(t => !t)) return reject('unknown', index);
    if (new Set(a.targets).size !== a.targets.length) return reject('target-twice', index);
    const systemPromote = ['promote','reinforce'].includes(a.op);
    if (systemPromote) {
      if (scope!=='system' || !targets.length || targets.length>LIMITS.sourcesMax ||
          targets.some(t=>t.writable || t.kind!=='curated' || !t.key || t.project===undefined)) return reject('promote-targets',index);
      if(a.op==='reinforce') {
        const by=notes.get(a.by);
        if(!by?.writable || by.kind!=='curated' || !opened.has(a.by) || targeted.has(a.by) || named.has(a.by))return reject('by-required',index);
        a.text=by.text; a.tags=by.tags;
        named.add(a.by);
      }
    } else {
      if (targets.some(t => !t.writable)) return reject('read-only', index);
      const [min, max] = { merge: [2, 6], rewrite: [1, 1], retire: [1, 1], promote: [1, 6] }[a.op];
      if (targets.length < min || targets.length > max) return reject(a.op === 'promote' ? 'promote-targets' : 'targets-count', index);
    }
    for (const id of a.targets) { if (targeted.has(id)) return reject('target-twice', index); if (named.has(id)) return reject('by-targeted', index); }
    if (targets.some(t => t.kind === 'original') && !(a.op === 'retire' && a.reason === 'duplicate')) return reject('original', index);
    const op = { op: a.op, targets: targets.map(t => ({ id: t.id, version: t.version, text: t.text, ...(t.project !== undefined && { project: t.project, key: t.key, ref: t.ref }) })) };
    if (a.op === 'retire') {
      if (!REASONS.retire.includes(a.reason)) return reject('reason', index);
      op.reason = a.reason;
      if(a.reason==='project-only' && (scope!=='system'|| !targets[0].promoted || !opened.has(a.targets[0])))return reject('reason',index);
      if (!['stale','project-only'].includes(a.reason)) {
        const by = typeof a.by === 'string' ? notes.get(a.by) : undefined;
        if (!by || a.targets.includes(a.by)) return reject('by-required', index);
        // A general preference cannot replace its own project evidence (or vice versa).
        if(!by.writable){dropped.push({...op,state:'dropped',reason:'cross-scope'});continue;}
        if (targeted.has(a.by)) return reject('by-targeted', index);
        if (a.reason === 'superseded' && !(by.recordedAt && targets[0].recordedAt && by.recordedAt > targets[0].recordedAt)) return reject('by-order', index);
        op.by = a.by; named.add(a.by);
      }
    } else {
      const issue = noteIssue(a.text);
      if (issue) return reject('note-text', index);
      if (!validTags(a.tags)) return reject('note-tags', index);
      op.text = a.text; op.tags = [...new Set(a.tags)];
      const key = normalize(a.text);
      if (a.op === 'rewrite') {
        if (!REASONS.rewrite.includes(a.reason)) return reject('reason', index);
        const t = targets[0];
        if (normalize(t.text) === key && JSON.stringify([...t.tags].sort()) === JSON.stringify([...op.tags].sort())) return reject('no-change', index);
        if (a.reason === 'absolute-date' && (!datePattern.test(a.text) || !t.recordedAt)) return reject('date-missing', index);
        op.reason = a.reason;
      } else {
        // merge / promote: cite the targets' own verified quotes.
        if (!Array.isArray(a.sources) || a.sources.length < LIMITS.sourcesMin) return reject('sources', index);
        const quotes = [];
        for (const s of a.sources.slice(0, LIMITS.sourcesMax)) {
          if (!fields(s, ['note', 'quote']) || !a.targets.includes(s.note) || typeof s.quote !== 'string' || !/^q[1-9]\d?$/u.test(s.quote)) return reject('sources', index);
          if (!opened.has(s.note)) return reject('unread', index);
          const n = Number(s.quote.slice(1)) - 1;
          if (!notes.get(s.note).sources[n]) return reject('sources', index);
          if (!quotes.some(q => q.note === s.note && q.index === n)) quotes.push({ note: s.note, index: n });
        }
        if (a.op === 'merge' && new Set(quotes.map(q => q.note)).size < Math.min(2, targets.filter(t => t.sources.length).length)) return reject('sources-spread', index);
        if(systemPromote){
          if(!support(targets,quotes) || permission.test(a.text) || literals(a.text).some(l=>l.includes('/')))return reject('promotion-proof',index);
          if(a.op==='reinforce')op.by={id:a.by,version:notes.get(a.by).version};
        }
        op.quotes = quotes;
      }
      // The new text may not equal another live memory in the partition it lands in, nor a retired one.
      const landing = a.op === 'promote' ? [...notes.values()].filter(n => n.system) : [...notes.values()].filter(n => n.writable);
      if (a.op!=='reinforce' && landing.some(n => !a.targets.includes(n.id) && normalize(n.text) === key)) return reject('duplicates-active', index);
      if (a.op!=='reinforce' && retired.has(key)) return reject('resurrects', index);
    }
    a.targets.forEach(id => targeted.add(id));
    // Never weaken a constraint merely because confirmation dialogs are off.
    let guard;
    if (a.op === 'retire') {
      if (a.reason === 'stale' && !opened.has(a.targets[0])) guard = 'unread';
      else if (guarded.test(targets[0].text) && (a.reason === 'stale' ||
        (a.by && normalize(targets[0].text) !== normalize(notes.get(a.by).text)))) guard = 'constraint';
    } else if (!systemPromote) guard = reviewReason(op);
    if (guard) { dropped.push({ ...op, state: 'dropped', reason: 'sensitive', guard }); continue; }
    op.pending=false;
    op.fingerprint = fingerprint(op);
    if (suppressed.has(op.fingerprint) || (op.op==='promote' && suppressed.has(legacyFingerprint(op)))) { dropped.push({ ...op, state: 'dropped', reason: 'declined-before' }); continue; }
    out.push(op);
  }
  return { ok: true, value: { summary, operations: out, dropped } };
}
