import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { applyCurated, listCurated, lookupReceipt } from './curated-store.js';

const originalSchema = `CREATE TABLE notes (id INTEGER PRIMARY KEY, note_key TEXT UNIQUE NOT NULL,
  message_id TEXT NOT NULL, text TEXT NOT NULL, tags TEXT NOT NULL)`;
const source = { sessionId: 'root', seq: 17, kind: 'user', sha256: 'c'.repeat(64), quote: 'Use relative paths.' };
const save = { action: 'save', requestId: 'r1', messageId: 'msg1', text: 'Use relative paths in docs.', tags: ['docs'], sources: [source] };
const update = id => ({ ...save, action: 'update', id, expectedVersion: 1, requestId: 'r2', messageId: 'msg2',
  text: 'Use relative paths in manuals.', sources: [{ ...source, kind: 'file', path: 'guide/manual.md' }] });
function setup(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(originalSchema);
  return db;
}
const count = (db, table) => db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n;
const recall = db => db.prepare('SELECT text,tags,message_id FROM notes ORDER BY id DESC').all().map(r => ({ ...r, tags: JSON.parse(r.tags) }));

test('旧库只读查询无迁移；总结更新仅替换 JEV 投影，历史及其来源仍在', t => {
  const db = setup(t);
  db.prepare('INSERT INTO notes VALUES(?,?,?,?,?)').run(41, 'original', 'msg0', 'Keep this quote verbatim.', '["user"]');
  const original = db.prepare('SELECT * FROM notes').get();
  assert.deepEqual(listCurated(db), []);
  assert.equal(lookupReceipt(db, 'unknown'), undefined);
  assert.equal(count(db, 'sqlite_master'), 2); // notes and its unique index only
  const a = applyCurated(db, save), b = applyCurated(db, update(a.id));
  assert.deepEqual(b, { status: 'updated', id: a.id, version: 2 });
  assert.deepEqual(db.prepare('SELECT * FROM notes WHERE id=41').get(), original);
  assert.deepEqual(listCurated(db), [{ id: a.id, version: 2, text: update(a.id).text, tags: ['docs'] }]);
  assert.deepEqual(recall(db), [{ text: update(a.id).text, tags: ['docs'], message_id: 'msg2' },
    { text: original.text, tags: ['user'], message_id: 'msg0' }]);
  const versions = db.prepare('SELECT * FROM curated_versions ORDER BY version').all();
  assert.deepEqual(versions.map(r => [r.version, r.text, JSON.parse(r.sources)]),
    [[1, save.text, save.sources], [2, update(a.id).text, update(a.id).sources]]);
});

test('幂等请求回放原结果；冲突请求、陈旧更新、覆盖其他总结均无副作用', t => {
  const db = setup(t);
  const a = applyCurated(db, save), b = applyCurated(db, update(a.id));
  assert.deepEqual(applyCurated(db, save), a);
  assert.deepEqual(lookupReceipt(db, 'r2'), b);
  assert.deepEqual(applyCurated(db, update(a.id)), b);
  assert.throws(() => applyCurated(db, { ...save, tags: ['other'] }), { code: 'request_id_conflict' });
  assert.throws(() => applyCurated(db, { ...update(a.id), requestId: 'stale' }), { code: 'version_conflict' });
  const other = applyCurated(db, { ...save, requestId: 'r3' });
  assert.throws(() => applyCurated(db, { ...update(other.id), requestId: 'collision' }), { code: 'duplicate_target' });
  assert.equal(count(db, 'curated_versions'), 3);
  assert.equal(count(db, 'curated_requests'), 3);
  assert.equal(count(db, 'notes'), 2);
});

test('两个独立连接竞争同一版本；重开只读数据库仍能取回已提交版本和回执', () => {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'dsh-memory-store-'));
  try {
    const file = join(dir.path, 'db.sqlite');
    const first = new DatabaseSync(file), second = new DatabaseSync(file, { timeout: 1 });
    let a, b;
    try {
      a = applyCurated(first, save);
      assert.equal(listCurated(second)[0].version, 1);
      first.exec('BEGIN IMMEDIATE');
      b = applyCurated(first, update(a.id));
      const stale = { ...update(a.id), requestId: 'other-writer' };
      assert.throws(() => applyCurated(second, stale), /locked/u);
      first.exec('COMMIT');
      assert.throws(() => applyCurated(second, stale), { code: 'version_conflict' });
    } finally { first.close(); second.close(); }
    const reader = new DatabaseSync(file, { readOnly: true });
    try {
      assert.deepEqual(lookupReceipt(reader, 'r1'), a);
      assert.deepEqual(lookupReceipt(reader, 'r2'), b);
      assert.equal(listCurated(reader)[0].version, 2);
    } finally { reader.close(); }
  } finally { dir.remove(); }
});

test('归一化去重包括旧原话；不能将原话转换为可更新总结', t => {
  const db = setup(t);
  db.prepare('INSERT INTO notes VALUES(1,?,?,?,?)').run('legacy', 'old', 'Legacy user rule!', '[]');
  const a = applyCurated(db, save);
  const duplicate = applyCurated(db, { ...save, text: 'USE   relative paths in docs！', requestId: 'dup', sources: [{ ...source, seq: 18 }] });
  assert.deepEqual(duplicate, { status: 'duplicate', id: a.id, version: 1 });
  assert.deepEqual(lookupReceipt(db, 'dup'), duplicate);
  assert.deepEqual(applyCurated(db, { ...save, text: 'legacy User rule.', requestId: 'rawDup' }), { status: 'duplicate', id: null, version: 0 });
  assert.throws(() => applyCurated(db, { ...update('legacy'), requestId: 'rawUpdate' }), { code: 'invalid_request' });
  assert.equal(count(db, 'curated_versions'), 1);
  assert.equal(count(db, 'notes'), 2);
});

test('外层事务和内部失败均可回滚，不留下孤立的新版本或请求回执', t => {
  const db = setup(t);
  db.exec('BEGIN IMMEDIATE');
  applyCurated(db, save);
  db.exec('ROLLBACK');
  assert.equal(lookupReceipt(db, save.requestId), undefined);
  const a = applyCurated(db, save);
  db.exec(`CREATE TRIGGER reject_receipt BEFORE INSERT ON curated_requests BEGIN SELECT RAISE(ABORT,'injected'); END;
    BEGIN IMMEDIATE`);
  assert.throws(() => applyCurated(db, update(a.id)), /injected/u);
  assert.equal(db.isTransaction, true);
  db.exec('COMMIT');
  assert.equal(listCurated(db)[0].version, 1);
  assert.equal(recall(db)[0].text, save.text);
  assert.equal(count(db, 'curated_versions'), 1);
  assert.equal(lookupReceipt(db, 'r2'), undefined);
});

test('旧写入者或总结写入者触发容量淘汰后不召回或复活旧总结', t => {
  const db = setup(t);
  const a = applyCurated(db, save);
  const put = db.prepare('INSERT INTO notes(note_key,message_id,text,tags) VALUES(?,?,?,?)');
  for (let i = 0; i < 512; ++i) put.run(`legacy-${i}`, `msg-${i}`, `Original line ${i}.`, '[]');
  db.exec('DELETE FROM notes WHERE id NOT IN (SELECT id FROM notes ORDER BY id DESC LIMIT 512)');
  assert.deepEqual(listCurated(db), []);
  assert.deepEqual(applyCurated(db, save), a); // replay is not a new write
  assert.throws(() => applyCurated(db, update(a.id)), { code: 'version_conflict' });
  const fresh = applyCurated(db, { ...save, requestId: 'again' });
  assert.notEqual(fresh.id, a.id);
  assert.equal(count(db, 'curated_heads'), 1);
  assert.equal(count(db, 'curated_versions'), 2);
  assert.equal(count(db, 'notes'), 512);
});

test('缺失或无效出处、越界路径、敏感文本和标签在落盘前拒绝', t => {
  const db = setup(t);
  for (const fields of [{ sources: [] }, { sources: [source, source] }, { sources: [{ ...source, seq: -1 }] },
    { sources: [{ ...source, path: 'extra' }] }, { sources: [{ ...source, kind: 'file', path: '../escape' }] },
    { sources: [{ ...source, quote: 'token=abcdef12' }] }, { sources: [{ ...source, sha256: 'oops' }] },
    { tags: ['private'] }, { text: 'deploy key is ghp_0123456789abcdef' }]) {
    assert.throws(() => applyCurated(db, { ...save, ...fields }), { code: 'invalid_request' });
  }
  assert.equal(count(db, 'notes'), 0);
  assert.equal(lookupReceipt(db, 'r1'), undefined);
});
