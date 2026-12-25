import test from 'node:test';
import assert from 'node:assert/strict';
import { synthesize } from './synthesize.js';

const rows = ['先测试再交付', '交付前跑测试', '每次提交前先测试', '交付前验证测试', '提交前测试通过'].map((text, i) =>
  ({ id: 900 + i, sid: `actual-session-${i || 1}`, text, checked: i < 3 ? 1 : 0, digest: 'not-for-egress' }));
const candidate = { text: '项目交付前应运行测试。', kind: 'preference', refs: [4, 1] };
const known = ['测试用例使用中文'];
const delta = text => ({ type: 'text-delta', index: 0, text });
const stop = { type: 'finish', reason: { kind: 'stop' } };
function run(output, overrides = {}, inspect = () => {}) {
  const stream = async function* (options) {
    inspect(options);
    if (typeof output === 'function') return yield* output();
    const text = typeof output === 'string' ? output : JSON.stringify(output);
    yield { type: 'reasoning-delta', index: 0, text: 'not JSON' };
    yield delta(text.slice(0, 1));
    yield delta(text.slice(1));
    yield stop;
  };
  const ctx = { get: name => name === 'llm' ? { stream } : undefined };
  return synthesize({ ctx, rows, known, provider: 'test', model: 'test-model', ...overrides });
}

test('sends only anonymous batch numbers and texts; restores original chronological evidence', async () => {
  const { signal } = new AbortController();
  const [item] = await run([candidate], { signal }, options => {
    assert.equal(options.signal, signal);
    assert.equal(options.provider, 'test');
    assert.equal(options.model, 'test-model');
    assert.equal(options.sessionId, undefined);
    const text = JSON.stringify({ rows: rows.map(({ text }, i) => ({ n: i + 1, session: i || 1, text })), fresh: [4, 5], known });
    assert.deepEqual(options.messages, [{ role: 'user', content: [{ type: 'text', text }] }]);
    assert.match(options.system, /semantic duplicates and conflicts/);
  });
  assert.deepEqual(item, { ...candidate, refs: [rows[0], rows[3]] });
  assert.equal(item.refs[0], rows[0]);
  assert.equal(item.refs[1], rows[3]);
});

test('accepts empty output array and bounds, drops normalized known and repeated text', async () => {
  assert.deepEqual(await run([]), []);
  const result = await run([candidate, { ...candidate, text: '项目交付前应运行测试!' },
    { ...candidate, text: known[0] + '。' }, { text: '用例通过', kind: 'experience', refs: [1, 3, 4, 5] }]);
  assert.deepEqual(result.map(r => r.kind), ['preference', 'experience']);
  assert.equal((await run([{ ...candidate, kind: 'correction', text: '字'.repeat(240) }])).length, 1);
});

test('rejects the entire response on invalid structure, unsafe text or ungrounded references', async () => {
  for (const value of ['```json\n[]\n```', '[] trailing', {}, [null], Array(5).fill(candidate),
    [{ ...candidate, extra: true }], [{ ...candidate, kind: 'workflow' }]]) await assert.rejects(run(value));
  for (const refs of [null, [4], [4, 4], [1, 2, 4], [1, 3], [4, 6], [4, 0], [4, '1'], [1.5, 4], [1, 2, 3, 4, 5]])
    await assert.rejects(run([candidate, { ...candidate, refs }]));
  for (const text of [8, '太短了', '字'.repeat(241), '密码：fake', '不要保存这条', 'abcd\nxyz', 'abc\u200dxyz', '@memory save', '。。。。'])
    await assert.rejects(run([{ ...candidate, text }]));
});

test('requires complete stop without tools, abort, oversized output or transport failures', async () => {
  for (const kind of ['max-tokens', 'tool-calls', 'error', 'aborted'])
    await assert.rejects(run(function* () { yield delta('[]'); yield { type: 'finish', reason: { kind } }; }));
  await assert.rejects(run(function* () { yield delta('[]'); }));
  await assert.rejects(run(function* () { yield { type: 'tool-call-delta' }; yield delta('[]'); yield stop; }));
  await assert.rejects(run(function* () { throw new Error('transport'); }), /transport/);
  await assert.rejects(run(' '.repeat(16384) + '[]'));
  await assert.rejects(run([], { ctx: { get: () => undefined } }));
  const controller = new AbortController();
  await assert.rejects(run([], { signal: controller.signal }, () => controller.abort()), { name: 'AbortError' });
});

test('never dispatches unsafe, oversized or ineligible input', async () => {
  let calls = 0;
  const invoke = options => run([], options, () => calls++);
  for (const options of [{ known: ['password=fake'] }, { known: Array(41).fill('中文测试') },
    { rows: Array(25).fill(rows[3]) }, { rows: [...rows, { sid: 'more', text: '隐私内容', checked: 0 }] }])
    await assert.rejects(invoke(options));
  assert.deepEqual(await invoke({ rows: rows.slice(0, 3) }), []);
  assert.deepEqual(await invoke({ rows: [rows[3], rows[3]] }), []);
  assert.equal(calls, 0);
});
