import assert from 'node:assert/strict';
import test from 'node:test';
import { createRecallTriggers, registerQueryMemory } from './recall-triggers.js';

const session = (cwd = '/workspace', extra = {}) => ({ header: { cwd, ...extra }, isOwnSeq: n => n > 0 });
const item = (content, status = 'in_progress') => ({ content, status });
function fixture(now) {
  const t = createRecallTriggers(now), s = session(); let seq = 0;
  const send = (type, data, extra = {}) => t.observe(s, { type, data, seq: ++seq, ...extra });
  return { t, s, send, todo: (...todos) => send('todo/write', { todos }), next: (userQuery, knownTopics) => t.select(s, { userQuery, knownTopics }) };
}

test('only successful injections cool down phase recalls; same-turn repeats stay filtered', () => {
  let time = 0;
  const { t, s, next, todo, send } = fixture(() => time);
  const a = { scope: 'project', text: '测试流程' }, b = { ...a, text: '发布流程' };
  next('如何测试？');
  t.injected(s, [a]);
  todo(item('测试'));
  assert.equal(next(), undefined);
  assert.equal(next('如何发布？'), '如何发布？');
  time = 59999;
  send('plan/mode', { active: false });
  assert.equal(next(), undefined);
  time++;
  assert.equal(next(), undefined);
  todo(item('核对版本'));
  assert.match(next(), /核对版本/);
  assert.deepEqual(t.unseen(s, [a, b]), [b]);
  t.injected(s, []);
  todo(item('发布'));
  assert.match(next(), /发布/);
  t.injected(s, [b]);
  send('turn/start', {});
  todo(item('发布'));
  assert.match(next(), /发布/);
  assert.deepEqual(t.unseen(s, [a, b]), [a, b]);
});

test('automatic recall follows committed visible phases, not steps, unrelated writes, or history', () => {
  const { todo, next, send } = fixture();
  assert.equal(next(), undefined);
  todo(item('构建'), item('测试'), item('归档', 'pending'));
  assert.match(next(), /构建；测试/);
  assert.equal(next(), undefined);
  todo(item('测试'), item('归档', 'completed'), item('构建'));
  assert.equal(next(), undefined);
  send('todo/write', { todos: [item('过期任务')] }, { seq: 1 });
  assert.equal(next(), undefined);
  todo(item('测试', 'completed'), item('部署', 'pending'));
  assert.match(next(), /部署/);
  todo(item('部署'));
  assert.equal(next(), undefined);
  send('plan/mode', { active: true });
  assert.match(next(), /制定计划：部署/);
  send('plan/mode', { active: true });
  assert.equal(next(), undefined);
  send('plan/mode', { active: false });
  send('turn/start', { turn: 2 });
  assert.equal(next(), '执行计划');
  assert.equal(next(), undefined);
  todo(item('部署', 'completed'));
  assert.equal(next(), undefined);
});

test('only ambiguous admitted text gets up to three visible/supplied safe topics', () => {
  const { todo, next, send, t, s } = fixture();
  todo(item('依赖迁移'));
  assert.equal(next('下一步？', ['private', 'api_key=demo', '测试', '测试', '命名', '构建']), '下一步？\n相关主题：依赖迁移；测试；命名');
  assert.equal(next(), undefined, 'same decision does not produce a second phase lookup');
  assert.equal(next('怎么配置数据库的备份周期？', ['测试']), '怎么配置数据库的备份周期？');
  send('turn/start', { turn: 2 });
  assert.equal(next(), undefined);
  assert.equal(next('Continue'), 'Continue\n相关主题：依赖迁移；数据库');
  assert.equal(next('把 API_KEY=sk-demo 填进去'), undefined);
  assert.equal(t.select(session(), { userQuery: '继续' }), '继续');
  t.forget(s); assert.equal(next('继续'), '继续');
});

test('ambiguous follow-up without any todo uses only literal prior human topic labels', () => {
  const { next } = fixture();
  assert.equal(next('这个项目的 SQLite 迁移有什么约定？'), '这个项目的 SQLite 迁移有什么约定？');
  assert.equal(next('按之前的方案来'), '按之前的方案来\n相关主题：SQLite；迁移');
  next('怎么配置飞书权限菜单？');
  assert.equal(next('那这个要怎么配？'),'那这个要怎么配？\n相关主题：飞书；权限；菜单');
  assert.equal(next('这个项目的 api_key=demo123 用于部署'), undefined);
  assert.equal(next('继续'), '继续');
});

test('reject unsupported sources, inherited envelopes, malformed scopes and sensitive topics', () => {
  const { todo, send, next, t } = fixture();
  send('assistant/message', { message: { reasoning: '隐含主题' } });
  send('tool/result', { todos: [item('工具输出')] });
  for (const extra of [{ seq: 0 }, { sourceEventSeqs: [1] }, { surfaceOp: 'append' }]) send('todo/write', { todos: [item('伪造')] }, extra);
  assert.equal(next(), undefined);
  todo(item('token=abc 迁移'), item('保密分类'), item('safe task', 'completed'));
  assert.equal(next(), undefined);
  for (const s of [session('relative'), session('/workspace', { origin: 'subagent' }), session('/workspace', { delegationDepth: 1 })]) {
    t.observe(s, { type: 'plan/mode', data: { active: true }, seq: 8 });
    assert.equal(t.select(s, { userQuery: '继续' }), undefined);
  }
});

function tool(recall, ...sessions) {
  const agents = sessions.map((session, id) => ({ session: Object.assign(session, { id }) }));
  let registry;
  registerQueryMemory({ inject(keys, cb) {
    assert.deepEqual(keys, ['tools', 'agents']);
    cb({ agents: { list: () => agents, get: id => agents[id] }, on() {}, tools: { include(r) { registry = r; } } });
  } }, recall);
  const definition = registry.get('query_memory', agents[0]);
  assert.equal(definition.name, 'query_memory');
  assert.deepEqual(definition.parameters.required, ['query']); assert.equal(definition.parameters.additionalProperties, false);
  return { definition, registry, agents };
}

test('explicit requests use only the calling session and shared scoped recall; output is bounded', async () => {
  const a = session('/a'), b = session('/b'), hits = new Map([[a, '甲规则'], [b, '乙规则']]);
  const signal = new AbortController().signal, calls = [];
  const { definition: d, registry, agents } = tool(async (s, q, opt) => {
    calls.push(q); assert.equal(opt.signal, signal); assert.deepEqual([...opt.excludeIds], []);
    return Array(5).fill({ text: hits.get(s), tags: ['显示'], kind: '模型总结', scope: '/private', sources: ['raw'] });
  }, a, b);
  for (const agent of agents) {
    const s = agent.session;
    assert.equal(registry.get('query_memory', agent), d);
    const rows = await d.execute({ query: '  scope=/b  ' }, { agent, signal });
    assert.deepEqual(rows, Array(3).fill({ text: hits.get(s), tags: ['显示'], kind: '模型总结' }));
    assert.deepEqual(d.output.render({}, rows), [{ type: 'text', text: JSON.stringify(rows) }]);
  }
  assert.deepEqual(calls, ['scope=/b', 'scope=/b']);
});

test('explicit lookup rejects routing knobs, standalone/subagent calls, invalid queries and cancellation', async () => {
  let calls = 0;
  const { definition: d, registry, agents } = tool(() => { calls++; throw new Error('database path /secret'); }, session(), session('/a', { origin: 'subagent' }));
  const exec = { agent: agents[0], signal: new AbortController().signal };
  for (const field of ['session', 'sessionId', 'scope', 'cwd', 'path', 'excludeIds', 'signal']) {
    await assert.rejects(d.execute({ query: '主题', [field]: '/elsewhere' }, exec));
  }
  for (const query of ['', null, 'API_KEY=demo', 'r '.repeat(1100)]) await assert.rejects(d.execute({ query }, exec));
  // RC1's unscoped catalog lists the tool, but execution still needs a live main Agent.
  assert.equal(registry.get('query_memory'), d);
  assert.equal(registry.get('query_memory', agents[1]), undefined);
  for (const agent of [undefined, agents[1], { session: agents[0].session }]) {
    await assert.rejects(d.execute({ query: '主题' }, { ...exec, agent }));
  }
  await assert.rejects(d.execute({ query: '主题' }, { ...exec, signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(calls, 0);
  await assert.rejects(d.execute({ query: '主题' }, exec), { message: 'Memory lookup unavailable.' });
  assert.equal(calls, 1);
});
