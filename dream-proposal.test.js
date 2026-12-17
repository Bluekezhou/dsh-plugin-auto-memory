import assert from 'node:assert/strict';
import test from 'node:test';
import { validateDream } from './dream-proposal.js';
import { normalize } from './curated-store.js';

const quote = { sessionId: 's', seq: 1, kind: 'user', sha256: 'a'.repeat(64), quote: 'some quote' };
const note = (id, text, extra = {}) => [id, { id, version: 1, kind: 'curated', text, tags: ['t'], recordedAt: 1000, sources: [quote], writable: true, ...extra }];
const notes = new Map([note('m_a', 'Rule A.'), note('m_b', 'Rule B.', { recordedAt: 2000 }), note('o_x', 'Original words.', { kind: 'original', sources: [] }),
  note('sys:m_s', 'System rule.', { writable: false, system: true }), note('m_u', 'Undated rule.', { recordedAt: null })]);
const check = (operations, extra = {}) => { const r = validateDream({ summary: 'ok', operations }, { scope: 'project', notes, opened: new Set(['m_a', 'm_b']), ...extra }); return r.ok ? 'ok' : r.check; };

test('targets: known, writable, used once, never also a covering memory', () => {
  assert.equal(check([{ op: 'retire', targets: ['m_zz'], reason: 'stale' }]), 'unknown');
  assert.equal(check([{ op: 'retire', targets: ['sys:m_s'], reason: 'stale' }]), 'read-only');
  assert.equal(check([{ op: 'retire', targets: ['m_a'], reason: 'stale' }, { op: 'retire', targets: ['m_a'], reason: 'stale' }]), 'target-twice');
  assert.equal(check([{ op: 'retire', targets: ['m_a'], reason: 'duplicate', by: 'm_b' }, { op: 'retire', targets: ['m_b'], reason: 'stale' }]), 'by-targeted');
  assert.equal(check([{ op: 'retire', targets: ['m_b'], reason: 'stale' }, { op: 'retire', targets: ['m_a'], reason: 'duplicate', by: 'm_b' }]), 'by-targeted');
  assert.equal(check([{ op: 'retire', targets: ['m_a'], reason: 'duplicate', by: 'sys:m_s' }]), 'ok');
});

test('reasons: superseded needs a later rule, originals only retire as duplicates, dates must be explicit', () => {
  assert.equal(check([{ op: 'retire', targets: ['m_b'], reason: 'superseded', by: 'm_a' }]), 'by-order');
  assert.equal(check([{ op: 'retire', targets: ['m_a'], reason: 'superseded', by: 'm_b' }]), 'ok');
  assert.equal(check([{ op: 'retire', targets: ['o_x'], reason: 'stale' }]), 'original');
  assert.equal(check([{ op: 'retire', targets: ['o_x'], reason: 'duplicate', by: 'm_a' }]), 'ok');
  assert.equal(check([{ op: 'rewrite', targets: ['m_a'], text: 'Rule A since yesterday.', tags: ['t'], reason: 'absolute-date' }]), 'date-missing');
  assert.equal(check([{ op: 'rewrite', targets: ['m_u'], text: 'Rule since 2026-12-01.', tags: ['t'], reason: 'absolute-date' }]), 'date-missing');
  assert.equal(check([{ op: 'rewrite', targets: ['m_a'], text: 'Rule A since 2026-12-01.', tags: ['t'], reason: 'absolute-date' }]), 'ok');
  assert.equal(check([{ op: 'rewrite', targets: ['m_a'], text: 'Rule A.', tags: ['t'], reason: 'tighten' }]), 'no-change');
});

test('merges cite read quotes of at least two targets and never resurrect or duplicate', () => {
  const merge = (extra = {}) => ({ op: 'merge', targets: ['m_a', 'm_b'], text: 'Rules A and B.', tags: ['t'], sources: [{ note: 'm_a', quote: 'q1' }, { note: 'm_b', quote: 'q1' }], ...extra });
  assert.equal(check([merge()]), 'ok');
  assert.equal(check([merge({ sources: [{ note: 'm_a', quote: 'q1' }] })]), 'sources-spread');
  assert.equal(check([merge({ sources: [{ note: 'm_a', quote: 'q9' }, { note: 'm_b', quote: 'q1' }] })]), 'sources');
  assert.equal(check([merge()], { opened: new Set(['m_a']) }), 'unread');
  assert.equal(check([merge({ text: 'Undated rule.' })]), 'duplicates-active');
  assert.equal(check([merge()], { retired: new Set([normalize('Rules A and B.')]) }), 'resurrects');
  assert.equal(check([merge({ text: 'Run npm run build && deploy.' })]), 'note-text');
  assert.equal(check([merge({ targets: ['m_a'] })]), 'targets-count');
});

test('project Dreams cannot promote; a system Dream requires independent projects', () => {
  const p = { op: 'promote', targets: ['m_a'], text: 'Rule A everywhere.', tags: ['t'], sources: [{ note: 'm_a', quote: 'q1' }] };
  const ok = validateDream({ summary: 's', operations: [p] }, { scope: 'project', notes, opened: new Set(['m_a']) });
  assert.equal(ok.check,'promote-targets');
  const refs = new Map([note('p1:m_a', 'A.', { writable: false, project: 1 }), note('p1:m_b', 'B.', { writable: false, project: 1 })]);
  const sys = validateDream({ summary: 's', operations: [{ ...p, targets: ['p1:m_a', 'p1:m_b'], sources: [{ note: 'p1:m_a', quote: 'q1' }] }] }, { scope: 'system', notes: refs, opened: new Set(['p1:m_a']) });
  assert.equal(sys.check, 'promote-targets');
});

test('sensitive merges and changed literals stay untouched; retagging alone does not', () => {
  const checkReview = (before, text, pending) => {
    const result = validateDream({ summary: 'Check.', operations: [{ op: 'rewrite', targets: ['x'], text, tags: ['new'], reason: 'retag' }] },
      { scope: 'project', notes: new Map([note('x', before)]) });
    assert.equal(result.value.dropped[0]?.reason==='sensitive',pending);
  };
  checkReview('Wait 15 minutes.', 'Wait 5 minutes.', true);
  checkReview('Use /var/tmp here.', 'Use /tmp here.', true);
  checkReview('Never skip tests.', 'Never skip tests.', false);
  const result = validateDream({ summary: 'Merge.', operations: [{ op: 'merge', targets: ['x', 'y'], text: 'Restart freely.', tags: ['t'],
    sources: [{ note: 'x', quote: 'q1' }, { note: 'y', quote: 'q1' }] }] },
    { scope: 'project', notes: new Map([note('x', 'Restart only with approval.'), note('y', 'Restart on request.')]), opened: new Set(['x', 'y']) });
  assert.equal(result.value.dropped[0].reason,'sensitive');
});

test('guarded tightening proves exact adjacent sentence deduplication, never just word-set equality', () => {
  const guard = (before, text) => {
    const result = validateDream({ summary: 'Review.', operations: [{ op: 'rewrite', targets: ['x'], text, tags: ['t'], reason: 'tighten' }] },
      { scope: 'project', notes: new Map([note('x', before)]) });
    assert.equal(result.ok, true);
    return result.value.dropped[0]?.guard;
  };
  assert.equal(guard('地址不变。地址不变。必须检查。', '地址不变。必须检查。'), undefined);
  assert.equal(guard('允许甲操作。禁止乙操作。', '允许乙操作。禁止甲操作。'), 'constraint');
  assert.equal(guard('必须先检查。', '建议先检查。'), 'constraint');
  assert.equal(guard('必须等待 5 分钟。必须等待 5 分钟。', '必须等待 5 分钟。'), 'literal');
  assert.equal(guard('不得更改“甲。乙。乙。”。', '不得更改“甲。乙。”。'), 'constraint');
  assert.equal(guard('不得改动 /tmp/data。', '不得改动 /tmp/files。'), 'literal');
});
