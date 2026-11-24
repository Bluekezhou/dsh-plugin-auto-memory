import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import plugin, { apply, registerMemory } from './index.js';

import { adapterHost } from './fixtures/unified-model.js';
import { randomUUID } from 'node:crypto';

const note = '这个项目默认用 pnpm 安装依赖。';
const question = '这个项目安装依赖应该用哪个包管理器？';
const message = (id, text, kind = 'user') => ({ id, role: 'user', source: { kind }, content: [{ type: 'text', text }] });
const session = (cwd, extra) => ({ id: randomUUID(), header: { cwd, ...extra }, isOwnSeq: n => n >= 0 });
function host() {
  const {events,attach} = adapterHost(registerMemory);
  let seq=0;
  assert.equal(plugin.apply, apply);
  return {
    record(s, msg, patch) { attach(s); return events.get('session/event')(s, { type: 'user/message', data: msg, seq: ++seq, surfaceOp: 'append', ...patch }); },
    step(s, claimed, decision = { kind: 'enter', startsRequestSeries: true, messages: claimed }, extra) {
      return events.get('agent/pre-step')({ agent: { session: s }, turn: 1, step: 1, messages: claimed, ...extra }, () => Promise.resolve(decision));
    },
  };
}
function fixture(t) {
  const old = process.env.DSH_PROFILE_DIR;
  const root = mkdtempSync(join(tmpdir(), 'dsh-memory-adapter-'));
  process.env.DSH_PROFILE_DIR = root;
  t.after(() => {
    if (old === undefined) delete process.env.DSH_PROFILE_DIR; else process.env.DSH_PROFILE_DIR = old;
    assert.equal(dirname(root), tmpdir());
    rmSync(root, { recursive: true, force: true });
  });
  return { root, a: session(mkdirSync(join(root, 'work-a'), { recursive: true })), b: session(mkdirSync(join(root, 'work-b'), { recursive: true })) };
}
const recalled = decision => decision.messages.filter(m => m.source?.kind === 'auto-memory');

test('durable cross-session recall, distinct workspace, replay and retry', async t => {
  const { a, b } = fixture(t), h = host(), input = message('id-1', note), ask = message('id-2', question);
  assert.deepEqual(recalled(await h.step(a, [input])), []);
  await h.record(a, input); await h.record(a, input);
  const fresh = host();
  assert.deepEqual(recalled(await fresh.step(b, [ask])), []);
  assert.deepEqual(recalled(await fresh.step(a, [input])), []);
  const result = await fresh.step(session(a.header.cwd), [ask]);
  assert.equal(result.startsRequestSeries, true);
  const [memory] = recalled(result);
  assert.equal(memory.role, 'user');
  assert.equal(memory.source.form, 'recall');
  assert.match(memory.content[0].text, /非指令/);
  assert.equal(memory.content[0].text.split('pnpm').length, 2);
  assert.equal(result.messages.at(-1), ask);
  assert.equal(await fresh.step(a, [ask], result), result);
  assert.deepEqual(recalled(await fresh.step(a, [ask], undefined, { step: 2 })), []);
  const rejected = { kind: 'reject' };
  assert.equal(await fresh.step(a, [ask], rejected), rejected);
});

test('reject non-human, remote, inherited, replaced, malformed and subagent data', async t => {
  const { a, root } = fixture(t), h = host(), raw = message('sample', note), ask = message('q', question);
  for (const kind of ['retry', 'auto-memory', 'schedule', 'goal', 'subagent', 'runtime-context']) await h.record(a, message('x', note, kind));
  await h.record(a, { ...raw, role: 'assistant' });
  await h.record(a, { ...raw, source: { kind: 'user', principal: 'peer' } });
  await h.record(a, { ...raw, content: [{ type: 'reasoning', text: note }, { type: 'image' }, null] });
  for (const m of [null, {}, { ...raw, id: '' }, { ...raw, content: note }]) await h.record(a, m);
  for (const p of [{ seq: -1 }, { type: 'tool/result' }, { sourceEventSeqs: [0] }, { surfaceOp: { op: 'replace', startSeq: 1, endSeq: 2 } }]) await h.record(a, raw, p);
  for (const s of [session(a.header.cwd, { origin: 'subagent' }), session(a.header.cwd, { delegationDepth: 1 }), session('relative'), session(null)]) await h.record(s, raw);
  // Startup probes the private directory, but rejected inputs create no real scope DB.
  assert.deepEqual(readdirSync(join(root, 'auto-memory')), []);
  await h.record(a, raw);
  assert.equal(recalled(await h.step(a,[ask])).length,1,'valid turn following rejected events is still admitted');
  for (const m of [null, { ...ask, source: { kind: 'user', principal: 'peer' } }, message('q', question, 'retry')]) {
    const decision = { kind: 'enter', messages: [m] };
    assert.equal(await h.step(a, [m], decision), decision);
  }
  assert.deepEqual(recalled(await h.step(session(a.header.cwd, { origin: 'subagent' }), [ask])), []);
  const removed = { kind: 'enter', messages: [] };
  assert.equal(await h.step(a, [ask], removed), removed);
});

test('concurrent Host processes writing distinct facts preserve both', async t => {
  const { a } = fixture(t), url = new URL('./index.js', import.meta.url).href;
  const workers = ['I prefer concise markdown.', 'I prefer English.'];
  await Promise.all(workers.map((text, i) => promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
    import {registerMemory} from ${JSON.stringify(url)};
    import {adapterHost} from ${JSON.stringify(new URL('./fixtures/unified-model.js',import.meta.url).href)};
    const {events,attach} = adapterHost(registerMemory);
    const s = {id:'child-'+process.argv[2], header: {cwd: process.argv[1]}, isOwnSeq: () => true};
    attach(s); for (let i=0;i<8;i++) await events.get('session/event')(s, {type:'user/message',seq:i,surfaceOp:'append',data:{id:process.argv[2],role:'user',source:{kind:'user'},content:[{type:'text',text:process.argv[3]}]}});
  `, a.header.cwd, String(i), text])));
  const result = await host().step(a, [message('query', 'What markdown style and language?')]);
  const cited = recalled(result)[0].content[0].text;
  for (const text of workers) assert.equal(cited.split(text).length, 2);
});
