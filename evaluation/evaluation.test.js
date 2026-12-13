import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compare } from './report.js';
import { createFeature, simulate } from './index.js';
import { installForgetTracking } from '../forget-store.js';
import { fingerprint, installDreamTracking, snapshot, suppress } from '../dream-store.js';

const ctx = { key:'selected', scope:'project' };
test('all local labels run without model access, including older items missed by recent-only', async t => {
  const network = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected network'); });
  const feature = createFeature({});
  const report = await feature.handle('compare', {}, ctx);
  assert.deepEqual(report, compare());
  assert.deepEqual(Object.keys(report.current.groups), ['write','scope','privacy','recall','dream']);
  for (const group of Object.values(report.current.groups)) assert.equal(group.passed, group.total);
  assert.equal(report.current.groups.recall.recall, 1);
  assert.ok(report.baseline.groups.recall.recall < 1);
  assert.ok(Math.abs(report.current.groups.recall.precision - 2 / 60) < 1e-12);
  assert.equal((await feature.handle('demo', {}, ctx)).after, 4);
  assert.equal(network.mock.callCount(), 0);
});

test('re-score reports; reject incompatible labels and duplicate shortlist ids', () => {
  const reference = compare();
  assert.deepEqual(compare(reference).changes, []);
  reference.current.groups.privacy.rows[0].actual = 'allow';
  assert.deepEqual(compare(reference).changes, [{ group:'privacy', id:'credential', change:'improved' }]);
  assert.throws(() => compare({ ...reference, dataset:'different' }));
  reference.current.groups.recall.rows[0].actual = [1,1];
  assert.throws(() => compare(reference));
});

test('dry run reads only the host scope; query-only snapshot remains untouched', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE notes(id INTEGER PRIMARY KEY, note_key TEXT UNIQUE, message_id TEXT, text TEXT, tags TEXT)');
  installForgetTracking(db); installDreamTracking(db);
  for (let i = 1; i <= 6; i++) db.prepare('INSERT INTO notes VALUES(?,?,?,?,?)').run(i, 'note'+i, 'msg'+i, i === 6 ? 'token=synthetic' : 'Local text', '["doc"]');
  const notes = snapshot(db, { write:false });
  suppress(db, [fingerprint({ op:'retire', targets:[notes[4]] })], 1);
  db.exec('PRAGMA query_only=ON');
  const before = db.prepare('SELECT total_changes() AS count').get().count;
  const feature = createFeature({ now:() => 2, features:{ library:{
    visible:(_, n) => n.id !== notes[2].id, meta:(_, n) => ({ locked:n.id === notes[3].id }),
  } }, store:(key, write, fn) => { assert.equal(key, 'selected'); assert.equal(write, false); return fn(db); } });
  const result = await feature.handle('dryRun', { key:'system', scope:'system', operations:[{}] }, ctx);
  assert.deepEqual(result.changes, [{ keep:1, retire:2 }]);
  assert.deepEqual(result.skipped, { protected:2, unsafe:1, rejected:0, suppressed:1 });
  assert.equal(result.after, 5);
  assert.doesNotMatch(JSON.stringify(result), /synthetic|Local text|msg|o_/u);
  assert.deepEqual(snapshot(db, { write:false }), notes);
  assert.equal(db.prepare('SELECT total_changes() AS count').get().count, before);
  assert.ok((await feature.handle('apply', {}, ctx)).error);
  assert.equal((await createFeature({ store:() => undefined, features:{} }).handle('dryRun', {}, ctx)).before, 0);
});

test('simulate respects tag differences, exact text and single-batch limit', () => {
  const rows = Array.from({ length:17 }, (_, i) => Object.freeze({ id:`o_${i}`, version:1, writable:true,
    kind:'original', text:i === 1 ? 'Title' : 'title', tags:i === 2 ? ['test'] : ['doc'] }));
  const result = simulate('session', rows);
  assert.equal(result.changes.length, 12);
  assert.equal(result.remaining, 2);
  assert.equal(result.changes[0].retire, 4);
});

test('CLI can compare saved policy versions and fail closed for incompatible inputs', () => {
  const cli = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('cli.js', import.meta.url)), ...args], { encoding:'utf8', timeout:10000 });
  const saved = cli('--json', '--label', 'prior');
  assert.equal(saved.status, 0, saved.stderr);
  const dir = mkdtempSync(join(tmpdir(), 'auto-memory-eval-'));
  const file = join(dir, 'reference.json');
  try {
    writeFileSync(file, saved.stdout, { flag:'wx' });
    const next = cli('--against', file, '--label', 'next');
    assert.equal(next.status, 0, next.stderr);
    assert.match(next.stdout, /prior → next/u);
    writeFileSync(file, '{}');
    assert.equal(cli('--against', file).status, 2);
    assert.equal(JSON.parse(cli('--dry-run', '--json').stdout).writes, 0);
  } finally {
    unlinkSync(file); rmdirSync(dir);
  }
});
