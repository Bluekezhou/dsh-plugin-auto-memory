import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { scopeKeys } from '../scopes.js';
import { installForgetTracking } from '../forget-store.js';
import { schema } from '../curated-store.js';
import { snapshot } from '../dream-store.js';
import { createFeature } from './index.js';

const text = 'Use short release notes.';
const note = { text, tags: ['release'] };
function file(notes = [note], scope = 'project') {
  const data = { format: 'auto-memory/1', scope, notes };
  return JSON.stringify({ ...data, sha256: createHash('sha256').update(JSON.stringify(data)).digest('hex') });
}
function context(id, cwd, scope = 'project') {
  const session = { id, header: { cwd } }, keys = scopeKeys(session);
  return { session, keys, scope, key: keys[scope] };
}
function setup(t) {
  const stores = new Map();
  t.after(() => { for (const db of stores.values()) db.close(); });
  const store = (key, write, op) => {
    if (!stores.has(key) && write) stores.set(key, new DatabaseSync(':memory:'));
    const db = stores.get(key);
    if (!db) return;
    if (!write) return op(db);
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(schema); installForgetTracking(db);
      const result = op(db);
      db.exec('COMMIT');
      return result;
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  const state = { time: 1000000 };
  const features = {
    library: { visible: (_, n) => n.text !== 'Archived note', meta: (_, n) => ({ validUntil: n.text === 'Temporary note' ? state.time + 1 : null }) },
  };
  const env = { store, features, now: () => state.time };
  const feature = createFeature(env);
  const a = context('a', process.cwd()), b = context('b', process.cwd()), c = context('c', '/');
  const send = (action, input = {}, ctx = a) => feature.handle(action, input, ctx);
  const add = (ctx, ...texts) => store(ctx.key, true, db => {
    for (const txt of texts) db.prepare('INSERT INTO notes(note_key,message_id,text,tags) VALUES(?,?,?,?)').run('private-key:' + txt, 'private-msg-id', txt, '["release"]');
  });
  const read = ctx => store(ctx.key, false, db => snapshot(db, { write: false })) ?? [];
  return { a, b, c, store, stores, state, send, add, read };
}
const approve = ({ token }, file, selected = [0]) => ({ token, file, selected, confirm: true });

test('project migration filters sensitive and nonportable data, adds without overwriting or inventing evidence', async t => {
  const { a, c, send, add, read, stores } = setup(t);
  add(a, text, 'password=hidden', 'Archived note', 'Temporary note', '/home/user/private', 'Work at abc@example.org', 'Other note');
  const before = read(a);
  const exp = await send('previewExport');
  assert.equal(exp.skipped, 5);
  assert.equal(exp.notes.length, 2);
  const { backup } = await send('export', approve(exp));
  assert.equal(JSON.stringify(backup), file());
  add(c, 'Keep me');
  const pre = await send('previewImport', { file: file(), key: a.key }, c);
  assert.equal(pre.room, 511);
  assert.deepEqual(await send('import', approve(pre, file()), c), { imported: 1 });
  assert.deepEqual(read(a), before);
  const rows = read(c);
  assert.equal(rows[0].text, 'Keep me');
  assert.equal(rows[1].kind, 'curated');
  assert.equal(rows[1].text, text);
  assert.deepEqual(rows[1].sources, []);
  assert.match(stores.get(c.key).prepare('SELECT message_id FROM curated_versions').get().message_id, /^transfer:/u);
  assert.equal((await send('previewImport', { file: file() }, c)).skipped, 1);
  assert.ok((await send('import', approve(pre, file()), c)).error);
});

test('strict format, checksum, scope and content checks happen before any write', async t => {
  const { stores, send } = setup(t);
  for (const raw of ['{}', '{', file().replace('short','long'), file([note], 'system'), file([{ ...note, sources: [] }]),
    file([{ ...note, tags: ['secret=test'] }]), file([{ ...note, text: 'Token: abc' }]), file([{ ...note, text: '<think>hidden' }]),
    file([null]), file(Array(513).fill(note)), 'X'.repeat(1600000)]) {
    const result = await send('previewImport', { file: raw });
    assert.deepEqual(Object.keys(result), ['error']);
  }
  assert.ok((await send('import', { file: file(), confirm: true, selected: [0] })).error);
  assert.equal(stores.size, 0);
});

test('preview bound to session, destination, content, confirmation, inventory and time', async t => {
  const { b, c, send, read, state, add } = setup(t);
  const preview = () => send('previewImport', { file: file() });
  for (const ctx of [b, c]) assert.ok((await send('import', approve(await preview(), file()), ctx)).error);
  assert.ok((await send('import', approve(await preview(), file([{ ...note, text: 'Swapped note' }])))).error);
  assert.ok((await send('import', { ...approve(await preview(), file()), confirm: false })).error);
  assert.ok((await send('import', approve(await preview(), file(), [0,0]))).error);
  const expired = await preview();
  state.time += 300000;
  assert.ok((await send('import', approve(expired, file()))).error);
  const stale = await preview();
  add(b, 'Unrelated note');
  assert.ok((await send('import', approve(stale, file()))).error);
  assert.equal(read(b).length, 1);
});

test('avoid resurrecting retired or duplicate text and refuse overflow without evicting originals', async t => {
  const { a, send, store, add, read } = setup(t);
  add(a, ...Array.from({ length: 511 }, (_, i) => `Existing ${i}`));
  store(a.key, true, db => db.exec("INSERT INTO forget_history VALUES ('o_old',1,'key','mid','Removed note','[]','gone')"));
  const raw = file([note, ...['USE SHORT RELEASE NOTES!', 'existing 0', 'Removed note!', 'One more'].map(text => ({ text, tags: ['tag'] }))]);
  const preview = await send('previewImport', { file: raw });
  assert.equal(preview.skipped, 3);
  assert.equal(preview.room, 1);
  assert.ok((await send('import', approve(preview, raw, [0,1]))).error);
  assert.equal(read(a).length, 511);
  assert.equal((await send('import', approve(await send('previewImport', { file: raw }), raw))).imported, 1);
  assert.equal(read(a).length, 512);
});

test('identical replacement invalidates export preview; failed batch rolls back all imported versions', async t => {
  const { a, add, send, store, read } = setup(t);
  add(a, text);
  const preview = await send('previewExport');
  store(a.key, true, db => db.exec('UPDATE notes SET text=text'));
  assert.ok((await send('export', approve(preview))).error);
  store(a.key, true, db => db.exec(`CREATE TRIGGER reject_import BEFORE INSERT ON notes WHEN NEW.text='Second item'
    BEGIN SELECT RAISE(ABORT, 'reject batch'); END`));
  const raw = file(['First item', 'Second item'].map(text => ({ text, tags: ['tag'] })));
  const plan = await send('previewImport', { file: raw });
  await assert.rejects(send('import', approve(plan, raw, [0,1])), /reject batch/u);
  assert.deepEqual(read(a).map(row => row.text), [text]);
  assert.equal(store(a.key, false, db => db.prepare('SELECT count(*) AS n FROM curated_versions').get().n), 0);
});
