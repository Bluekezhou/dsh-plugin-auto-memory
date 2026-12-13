import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { snapshot } from '../dream-store.js';
import { installForgetTracking } from '../forget-store.js';
import { createFeature } from './index.js';

const a = 'a'.repeat(64), b = 'b'.repeat(64), other = 'c'.repeat(64);
function fixture(t) {
  const dbs = new Map(), reads = [];
  t.after(() => { for (const db of dbs.values()) db.close(); });
  function store(key, write, operation) {
    if (!write) reads.push(key);
    if (!dbs.has(key) && write) {
      const db = new DatabaseSync(':memory:');
      db.exec('CREATE TABLE notes(id INTEGER PRIMARY KEY,note_key TEXT UNIQUE,message_id TEXT,text TEXT,tags TEXT)');
      installForgetTracking(db);
      dbs.set(key, db);
    }
    const db = dbs.get(key);
    if (!db) return;
    if (!write) return operation(db);
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation(db);
      db.exec('COMMIT');
      return result;
    } catch (err) { db.exec('ROLLBACK'); throw err; }
  }
  const env = { store, features: { library: { visible: (_, n) => !n.tags.includes('archived') } } };
  const { handle, keyFor } = createFeature(env);
  const call = (project, action, input = {}) => handle(action, input, { keys: { project, system: 'system' } });
  const add = (project, text, tags = ['偏好']) => store(project, true, db =>
    db.prepare('INSERT OR REPLACE INTO notes(note_key,message_id,text,tags) VALUES(?,?,?,?)').run(text, 'msg', text, JSON.stringify(tags)));
  const notes = key => store(key, false, db => snapshot(db, { write: false })) ?? [];
  async function linked() {
    const { id } = await call(a, 'create', { name: 'Toolkit' });
    for (const project of [a,b]) assert.ok((await call(project, 'link', { id })).ok);
    return (await call(a, 'overview')).link;
  }
  return { env, call, keyFor, add, notes, linked, reads, dbs };
}

test('only explicit project keys link; separate worktrees survive restart; stale unlink fails', async t => {
  const { env, call, keyFor, dbs } = fixture(t);
  assert.equal(keyFor(a), undefined);
  assert.equal(keyFor('../path'), undefined);
  assert.ok((await call(a, 'overview')).spaces.length === 0);
  assert.equal(dbs.size, 0);
  for (const name of ['', 'secret=1234', '/tmp/dir', 'x'.repeat(65)]) assert.ok((await call(a,'create',{ name })).error);
  const { id } = await call(a,'create',{ name: 'Tools' });
  assert.ok((await call(a,'create',{ name: 'tools.' })).error);
  assert.equal(keyFor(a), undefined);
  assert.ok((await call(a,'link',{ id: other })).error);
  assert.ok((await call(a,'link',{ id, project: b })).ok);
  assert.equal(keyFor(b), undefined);
  assert.match(createFeature(env).keyFor(a), /^workspace-[0-9a-f]{64}$/u);
  assert.ok((await call(b,'link',{ id })).ok);
  const { link } = await call(a,'overview');
  assert.ok((await call(a,'unlink',link)).ok);
  assert.equal(keyFor(a), undefined);
  assert.equal(keyFor(b), `workspace-${id}`);
  await call(a,'link',{ id });
  assert.ok((await call(a,'unlink',link)).error);
  assert.ok((await call(a,'suggest',link)).error);
  assert.ok((await call(a,'constructor')).error);
});

test('profile cites only visible safe local notes; comparisons ignore unrelated projects and repeated local evidence', async t => {
  const { call, linked, add, reads } = fixture(t);
  const link = await linked();
  add(a, '默认采用中文。'); add(a, '默认采用中文'); add(a, 'API_KEY=123456');
  add(a, '偏好英文回复', ['archived']); add(a, '密码放在 .env 中'); add(a, '优先执行 git push');
  add(a, '模块包含四层', ['架构']); add(b, '模块包含四层', ['架构']); add(other, '默认采用中文。');
  const { profile } = await call(a, 'overview');
  assert.equal(profile.total, 3);
  assert.equal(profile.topics[0].count, 2);
  assert.match(profile.topics[0].evidence[0].id, /^o_/u);
  assert.ok(!reads.includes(b));
  assert.deepEqual((await call(a,'suggest',link)).suggestions, []);
  assert.ok(!reads.includes(other));
});

test('losing visibility or changing a peer membership invalidates prior approval', async t => {
  const { env, call, linked, add, keyFor, notes } = fixture(t);
  const link = await linked();
  for (const project of [a,b]) add(project, 'Prefer short replies.');
  const [item] = (await call(a,'suggest',link)).suggestions;
  const confirm = () => call(a,'promote',{ id: item.id, confirm: true });
  env.features.library.visible = () => false;
  assert.ok((await confirm()).error);
  env.features.library.visible = () => true;
  await call(b,'unlink',(await call(b,'overview')).link);
  await call(b,'link',{ id: link.workspace });
  assert.ok((await confirm()).error);
  assert.deepEqual(notes(keyFor(a)), []);
});

test('only confirmed current evidence is copied; stale, injected and repeated proposals cannot write', async t => {
  const { call, linked, add, keyFor, notes } = fixture(t);
  const link = await linked();
  const text = '默认采用中文。';
  add(a,text); add(b,'默认采用中文');
  const first = (await call(a,'suggest',link)).suggestions[0];
  assert.equal(first.evidence.length, 2);
  const promote = input => call(a,'promote',input);
  assert.ok((await promote({ id: first.id })).error);
  add(b,'默认采用中文'); // same bytes but a new generation
  assert.ok((await promote({ id: first.id, confirm: true })).error);
  assert.deepEqual(notes(keyFor(a)), []);
  const before = [notes(a), notes(b)];
  const { id } = (await call(a,'suggest',link)).suggestions[0];
  const input = { id, confirm: true, text: '伪造原文', sources: [], key: 'system' };
  assert.equal((await promote(input)).status, 'saved');
  assert.ok((await promote(input)).error);
  assert.deepEqual((await call(a,'suggest',link)).suggestions, []);
  assert.deepEqual([notes(a), notes(b)], before);
  assert.deepEqual(notes('system'), []);
  const [note] = notes(keyFor(b));
  assert.equal(note.text, text);
  assert.equal(note.kind, 'curated');
  assert.equal(note.sources.length, 2);
  assert.ok(note.sources.every(r => r.kind === 'tool' && r.sessionId.startsWith('derived:workspace:')));
});
