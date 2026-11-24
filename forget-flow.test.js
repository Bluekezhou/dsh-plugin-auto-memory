import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { registerMemory } from './index.js';

test('项目验收代号只有在发起会话确认后才停止召回，其他项目记忆保留', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-forget-flow-'));
  t.after(() => {
    assert.equal(dirname(root), tmpdir());
    rmSync(root, { recursive: true, force: true });
  });
  const cwd = join(root, 'project');
  mkdirSync(cwd);
  const agent = id => ({
    session: { id, header: { cwd }, isOwnSeq: () => true },
    model: { current: () => ({ provider: 'fixture', model: 'model' }) },
  });
  const origin = agent('origin'), other = agent('other');
  const agents = new Map([origin, other].map(a => [a.session.id, a]));
  const handlers = new Map(), notices = [];
  const ctx = {
    on: (name, fn) => handlers.set(name, fn),
    get: name => ({ agents, profileContext: { dir: root } })[name],
  };
  const codename = '验收代号是青芒。', docs = '文档示例使用中文。';
  const reader = registerMemory(ctx, async () => [], async rows => rows, () => ({}), {
    classifyIntent(text) {
      if (text.startsWith('记住这个项目的约定')) return {action:'maintain',scope:'project',scopeSource:'explicit'};
      if (['取消项目代号','取消项目验收代号'].includes(text)) return {action:'forget',scope:'project',scopeSource:'explicit',topic:text.endsWith('验收代号')?'验收代号':'代号'};
      return {action:'none'};
    },
    async worker({ text, evidence }) {
      const note = [codename, docs].find(n => text.includes(n));
      if (!note) return { action: 'skip' };
      const item = await evidence.read('e1');
      return { action: 'save', text: note, tags: ['约定'], sources: [{ id: 'e1', quote: item.text }] };
    },
    async deliver(session, id, text) { notices.push({ session, id, text }); },
  });
  let seq = 0;
  async function say({ session }, text) {
    const id = `${session.id}-${++seq}`;
    await handlers.get('session/event')(session, {
      type: 'user/message', surfaceOp: 'append', seq,
      data: { id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] },
    });
    return notices.filter(n => n.session === session && n.id === id).map(n => n.text).join('\n');
  }
  async function recall({ session }) {
    const rows = await reader.recall(session, '项目的验收代号和文档约定是什么？');
    return rows.map(r => [r.scope, r.text]).sort();
  }
  const both = [['project', codename], ['project', docs]].sort();
  for (const note of [codename, docs]) await say(origin, `记住这个项目的约定：${note}`);
  assert.deepEqual(await recall(other), both, '独立会话共享同一项目的两条记忆');

  const preview={id:'preview',role:'user',source:{kind:'user'},content:[{type:'text',text:'请忘掉这个项目的验收代号'}]};
  const guidance=await handlers.get('agent/pre-step')({agent:origin,step:1,messages:[preview]},async()=>({kind:'enter',messages:[preview]}));
  assert.ok(!guidance.messages.some(m=>m.source?.form==='forget-control'), '尚无已送达的确认请求时，预判不能替代分类');
  assert.equal(await say(origin,'取消项目发布'),'');
  assert.match(await say(origin,'取消项目代号'),/确认/);
  assert.match(await say(origin,'取消'),/已取消/);
  const question = await say(origin, '取消项目验收代号');
  assert.match(question, /验收代号/u, '应告知用户等待确认的目标');
  assert.match(question, /确认|是否|对吗|回复.{0,5}对/u, '应询问而非直接撤回');
  assert.deepEqual(await recall(origin), both, '请求本身不能撤回记忆');
  await say(other, '对');
  assert.deepEqual(await recall(origin), both, '同项目的其他会话不能代为确认');
  await say(origin, '对');
  for (const a of [origin, other]) {
    assert.deepEqual(await recall(a), [['project', docs]], '确认后项目不再召回验收代号，仍可召回文档约定');
  }
});
