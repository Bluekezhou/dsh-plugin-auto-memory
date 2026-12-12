import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createScopedReader, recallCandidates } from './scoped-reader.js';
import { scopeKeys } from './scopes.js';

const bucket = (scope, count) => Array.from({ length: count }, (_, i) => ({ scope, text: `${scope} row ${i}`, tags: [] }));

test('recent, historical and topical lanes share one cap across tiers', () => {
  const tiers = ['session', 'project', 'system'].map(scope => bucket(scope, 512));
  tiers[1][420].tags = ['依赖管理'];
  tiers[2][440].text = '曾约定使用 pnpm 安装。';
  const selected = recallCandidates(tiers, 'pnpm依赖管理怎么做？');
  assert.equal(selected.length, 60);
  assert.equal(new Set(selected).size, 60);
  for (const tier of tiers) {
    for (const row of tier.slice(0, 8)) assert.ok(selected.includes(row));
    assert.ok(selected.includes(tier.at(-1)));
  }
  assert.ok(selected.includes(tiers[1][420]));
  assert.ok(selected.includes(tiers[2][440]));
});

test('deduplication prefers narrow scopes before allocating slots; empty tiers lend capacity', () => {
  const project = bucket('project', 512);
  const session = { scope: 'session', text: 'PROJECT ROW 0', tags: [] };
  const rows = recallCandidates([[session], project, []], 'absent');
  assert.equal(rows.length, 60);
  assert.equal(rows[0], session);
  assert.ok(!rows.includes(project[0]));
  assert.ok(rows.includes(project.at(-1)));
  assert.deepEqual(recallCandidates([[], [], []], 'empty'), []);
});

test('private and current-turn rows stay local; local hits never bypass JEV', async () => {
  const session = { id: 's', header: { cwd: process.cwd() } };
  const key = scopeKeys(session).project;
  const fixtures = bucket('project', 510).map((r, i) => ({ note_key: `curated:${i}`, message_id: String(i), text: r.text, tags: '[]' }));
  fixtures[0].tags = '["private"]';
  fixtures[406].tags = '["海棠"]';
  const reader = createScopedReader({ signal: new AbortController().signal, optionsFor: () => ({}),
    store: (k, write, op) => k === key ? op({ prepare: () => ({ all: () => fixtures }) }) : undefined,
    ranker: (rows, query, options) => {
      assert.equal(options.adaptive, true);
      assert.equal(rows.length, 60);
      assert.ok(rows.some(r => r.tags.includes('海棠')));
      assert.ok(!rows.some(r => [fixtures[0].text, fixtures[1].text].includes(r.text)));
      return [];
    } });
  assert.deepEqual(await reader.recall(session, '海棠项目', { excludeIds: ['1'] }), []);
});

test('semantic reserve reaches nonliteral rows and remains bounded at 360', () => {
  const rows = bucket('project', 340);
  rows[111].text = '通过 pnpm 安装依赖。';
  const query = '使用哪个包管理器？';
  const selected = recallCandidates([rows], query, { reserve: true });
  assert.equal(selected.length, 340);
  assert.ok(selected.includes(rows[111]));
  assert.deepEqual(selected.slice(0, 60), recallCandidates([rows], query));
  const project = bucket('project', 512);
  const old = project[443];
  old.text = '通过 pnpm 安装依赖。';
  old.tags = ['构建'];
  const large = recallCandidates([project, bucket('system', 512)], query, { reserve: true });
  assert.equal(new Set(large).size, 360);
  assert.ok(large.includes(old), 'the reserve covers a previously unrepresented topic');
});
