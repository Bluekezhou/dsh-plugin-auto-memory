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

test('allows one fresh self-contained decision verbatim for each project kind', async () => {
  for (const [kind, text] of Object.entries({ business: '退款期限为七天。', architecture: '项目统一使用 SQLite。',
    design: '所有弹窗的确认按钮靠右。', knowledge: '本项目中租户指企业。', workflow: '每次发布必须先通过集成测试。' })) {
    const row = { ...rows[3], text: `  ${text} ` };
    const decision = { kind, text, refs: [1] };
    assert.deepEqual(await run([decision], { rows: [row] }), [{ ...decision, refs: [row] }]);
  }
  assert.equal((await run([{ ...candidate, kind: 'workflow', refs: [1, 2, 4] }])).length, 1);
});

test('drops invalid singletons without losing other supported suggestions', async () => {
  const exact = { kind: 'workflow', text: rows[3].text, refs: [4] };
  for (const invalid of [ ...['preference', 'correction', 'experience'].map(kind => ({ ...exact, kind })),
    { ...exact, text: exact.text + '。' }, { ...exact, text: '默认每次都要运行测试' }, { ...exact, refs: [99] },
    { ...exact, refs: [1], text: rows[0].text }, { ...exact, text: '密码：fake' }]) {
    const result = await run([invalid, exact, candidate]);
    assert.deepEqual(result.map(item => item.text), [exact.text, candidate.text]);
  }
  const text = '每次都需要先跑测试吗？';
  assert.deepEqual(await run([{ ...exact, text, refs: [1] }], { rows: [{ ...rows[3], text }] }), []);
});

test('only sends screened adjacent assistant context, never as confirmation or single-row evidence', async () => {
  const context = '项目数据库统一采用 SQLite。';
  const input = [{ ...rows[3], context }, rows[4]];
  const result = await run([{ text: context, kind: 'architecture', refs: [1] }], { rows: input }, options => {
    assert.deepEqual(JSON.parse(options.messages[0].content[0].text).rows, [
      { n: 1, session: 1, text: rows[3].text, context }, { n: 2, session: 2, text: rows[4].text },
    ]);
    assert.match(options.system, /never evidence or user confirmation/);
    assert.match(options.system, /Questions, one-off tasks/);
    assert.match(options.system, /Never infer, paraphrase or complete a single row/);
  });
  assert.deepEqual(result, []);
  let calls = 0;
  const invoke = context => run([], { rows: [{ ...rows[3], context }] }, () => calls++);
  for (const unsafe of [null, 123, 'git status', '密码：fake', '字'.repeat(601)]) await assert.rejects(invoke(unsafe));
  await invoke('字'.repeat(600));
  assert.equal(calls, 1);
});

test('rejects the entire response on invalid structure, unsafe text or ungrounded multi-row references', async () => {
  for (const value of ['```json\n[]\n```', '[] trailing', {}, [null], Array(5).fill(candidate),
    [{ ...candidate, extra: true }], [{ ...candidate, kind: 'unknown' }]]) await assert.rejects(run(value));
  for (const refs of [null, [], [4, 4], [1, 1, 4], [1, 3], [4, 6], [4, 0], [4, '1'], [1.5, 4], [1, 2, 3, 4, 5]])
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
