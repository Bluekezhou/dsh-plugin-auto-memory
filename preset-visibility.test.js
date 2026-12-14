import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { toolHost } from './fixtures/tool-host.js';
import * as nativeRoot from '@deepseek-ai/dsh-tool-registry-native';
import { installDream, DREAM_TOOLS, DREAM_PRESET } from './dream.js';
import { registerQueryMemory } from './recall-triggers.js';

test('manifest and both native preset roots target RC1 only', () => {
  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
  const manifest = JSON.parse(read('./package.json'));
  const rc = '0.3.0-rc.1';
  assert.equal(manifest.engines.dsh, rc);
  for (const pkg of ['@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-tool-registry-native']) {
    assert.equal(manifest.peerDependencies[pkg], rc);
  }
  const patch = read(manifest.dsh.bundle.patch);
  for (const preset of ['organizer', 'dreamer']) {
    assert.ok(patch.includes(`id: memory-${preset}-root\n            name: '@deepseek-ai/dsh-tool-registry-native'`));
  }
});

// Use real scoped tools with synthetic sessions. No models, store or profile.
test('host recall and Dream are mutually exclusive across load, creation and reselection', { skip: !process.env.DSH_INSTALL_DIR }, async t => {
  const { ctx, createScope } = await toolHost(t);
  await ctx.plugin(nativeRoot);
  const tools = ctx.get('tools'), live = new Map(), hooks = new Map();
  const agents = { list: () => [...live.values()], get: id => live.get(id) };
  const host = {
    tools, agents, inject(_, fn) { fn(this); }, get: key => key === 'agents' ? agents : undefined,
    on(key, fn) { hooks.set(key, [...(hooks.get(key) ?? []), fn]); },
  };
  const emit = (key, ...args) => { for (const fn of hooks.get(key) ?? []) fn(...args); };
  const create = (id, header = {}) => {
    const agent = { id, session: { id, header: { cwd: process.cwd(), ...header } } };
    const scope = createScope(ctx, agent); agent.ctx = scope.ctx;
    t.after(() => scope.dispose());
    live.set(id, agent); emit('agent/created', {agent}); return agent;
  };
  const signal = new AbortController().signal;
  const names = agent => tools.getAll(agent).map(d => d.name).sort();
  const main = create('main');
  installDream(host, {});
  registerQueryMemory(host, async () => [], () => []);
  const queryNames = ['list_project_memories', 'query_memory'];
  assert.deepEqual(names(main), queryNames);
  const query = tools.get('query_memory', main);
  for (const [id, header] of [['child',{origin:'subagent',agentPreset:DREAM_PRESET}], ['nested',{delegationDepth:1}], ['relative',{cwd:'rel'}]]) {
    const child = create(id, header);
    if (id !== 'relative') emit('session/event', child.session, {type:'agent-preset/selected',data:{agentPreset:DREAM_PRESET}});
    assert.deepEqual(names(child), []);
    await assert.rejects(query.execute({query:'q'}, {agent:child,signal}), /main session/);
  }
  const select = agentPreset => emit('session/event', main.session, {type:'agent-preset/selected',data:{agentPreset}});
  // A ToolStep captured before the switch must not return even an in-flight lookup.
  const pendingQuery = query.execute({query:'q'}, {agent:main,signal});
  select(DREAM_PRESET);
  await assert.rejects(pendingQuery, /no longer available/);
  assert.deepEqual(names(main), [...DREAM_TOOLS].sort());
  await assert.rejects(query.execute({query:'q'}, {agent:main,signal}), /main session/);
  const stale = tools.get('dream_status', main);
  select('standard');
  assert.deepEqual(names(main), queryNames);
  await assert.rejects(stale.execute({}, {agent:main,signal}), /own session/);
  live.delete(main.id); emit('agent/disposed', {agent:main});
  assert.deepEqual(names(main), []);
  await assert.rejects(query.execute({query:'q'}, {agent:main,signal}), /main session/);
});
