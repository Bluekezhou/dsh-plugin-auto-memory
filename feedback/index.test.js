import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { recallJev } from '../jev.js';
import { scopeKeys } from '../scopes.js';
import { installForgetTracking } from '../forget-store.js';
import { snapshot } from '../dream-store.js';
import { createFeature } from './index.js';

function fixture(t) {
  const session = {id:'raw-session-id', header:{cwd:process.cwd()}, question:'private-question'};
  const keys = {...scopeKeys(session), workspace:'shared'};
  const databases = new Map();
  const hidden = new Set();
  let now = 1000;
  const env = {now:() => now++, features:{library:{visible:(_db,n) => !hidden.has(n.id)},
    workspaces:{keyFor:project => project === keys.project ? 'shared' : undefined}},
    store:(key,write,fn) => {
      const db = databases.get(key);
      if (!db && !write) return;
      return fn(db);
    }};
  const feature = createFeature(env);
  t.after(() => { for (const db of databases.values()) db.close(); });
  function seed(scope, text = 'Prefer short answers') {
    const db = new DatabaseSync(':memory:');
    databases.set(keys[scope], db);
    db.exec('CREATE TABLE notes(id INTEGER PRIMARY KEY,note_key TEXT UNIQUE,message_id TEXT,text TEXT,tags TEXT)');
    installForgetTracking(db);
    db.prepare(`INSERT INTO notes(note_key,message_id,text,tags) VALUES('key','id',?,'["style"]')`).run(text);
    const row = {scope, kind:'用户原话', text, tags:['style']};
    const context = {session, scope, key:keys[scope], keys};
    const call = (action = 'list', input = {}) => feature.handle(action, input, context);
    return {row, db, context, call, note:snapshot(db, {write:false})[0]};
  }
  return {session, feature, seed, hidden};
}

test('scored candidates and injections share a round across validated scopes without saving plaintext', async t => {
  const {session, feature, seed} = fixture(t);
  const [a,b,c,d] = ['session','project','workspace','system'].map(scope => seed(scope));
  assert.equal(feature.signals(a.db,a.note).lastRecalledAt, null);
  assert.equal(feature.record(session, [a.row,c.row,d.row], [{row:a.row,p:.98},{row:b.row,p:0},{row:c.row,p:.75}]), undefined);
  const results = await Promise.all([a,b,c,d].map(x => x.call()));
  assert.equal(new Set(results.map(r => r.turn)).size,1);
  assert.deepEqual(results.map(r => [r.rows[0].scope,r.rows[0].hit,r.rows[0].p]),
    [['session',true,.98],['project',false,0],['workspace',true,.75],['system',true,null]]);
  const stored = JSON.stringify(a.db.prepare('SELECT * FROM recall_feedback').all());
  for (const value of [a.row.text, session.id, session.question, 'style', a.note.id]) assert.ok(!stored.includes(value));
  assert.equal(feature.signals(b.db,b.note).lastRecalledAt,null);
  assert.equal(feature.signals(c.db,c.note).lastRecalledAt,1000);
});

test('one replaceable vote per session/round/version, aggregate signals, no memory mutation', async t => {
  const {session, feature, seed} = fixture(t);
  const {row,db,context,note,call} = seed('project');
  feature.record(session,[row]);
  const {turn,rows} = await call();
  const ref = rows[0].ref;
  const vote = value => call('vote',{turn,ref,vote:value});
  for (const v of ['correct','correct','irrelevant','outdated','correction']) {
    const result = await vote(v);
    assert.equal(result.rows[0].vote,v);
    assert.equal(result.rows[0].stats[v],1);
  }
  assert.equal((await vote(null)).rows[0].vote,null);
  await vote('correction');
  assert.ok((await vote('anything')).error);
  const other = {...session,id:'other'};
  const otherContext = {...context,keys:scopeKeys(other),session:other};
  assert.deepEqual((await feature.handle('list',{turn:undefined},otherContext)).rows,[]);
  assert.ok((await feature.handle('vote',{turn,ref,vote:'correct'},otherContext)).error);
  feature.record(other,[row]);
  feature.record(session,[],[{row,p:.3}]);
  assert.equal((await call()).turns.length,2);
  assert.equal((await call('list',{turn})).rows[0].vote,'correction');
  assert.deepEqual(feature.signals(db,note),{candidates:3,hits:2,lastRecalledAt:1001,correct:0,irrelevant:0,outdated:0,correction:1});
  assert.deepEqual(snapshot(db,{write:false}),[note]);
  assert.ok((await call('record')).error);
});

test('hidden, deleted and byte-identical replacement notes do not reappear; stale votes rejected', async t => {
  const {session, feature, seed, hidden} = fixture(t);
  const {row,db,note,call} = seed('project');
  feature.record(session,[row]);
  const {turn,rows} = await call();
  const payload = {turn,ref:rows[0].ref,vote:'correct'};
  hidden.add(note.id);
  assert.deepEqual((await call()).rows,[]);
  assert.ok((await call('vote',payload)).error);
  hidden.clear();
  db.exec('DELETE FROM notes');
  assert.deepEqual((await call()).rows,[]);
  db.prepare(`INSERT INTO notes(note_key,message_id,text,tags) VALUES('key','id',?,'["style"]')`).run(row.text);
  assert.deepEqual((await call()).rows,[]);
  assert.ok((await call('vote',payload)).error);
  assert.equal(feature.signals(db,snapshot(db,{write:false})[0]).hits,0);
});

test('bounded diagnostics and ineligible sessions', async t => {
  const {session,feature,seed} = fixture(t);
  const {row,call} = seed('session');
  feature.record({...session,header:{...session.header,delegationDepth:1}},[row]);
  assert.deepEqual((await call()).turns,[]);
  for (let i=0; i<205; i++) feature.record(session,[row]);
  assert.equal((await call()).turns.length,200);
});

test('onScores reports only fully classified original row references, never skipped reserve or partial failures', async t => {
  const first = {text:'first'}, reserve = {text:'second'};
  const calls = [];
  let p = .9, fail = false;
  t.mock.method(globalThis, 'fetch', async (_url,{body}) => {
    const id = Object.keys(JSON.parse(body).questions)[0];
    return Response.json({answers:{[id]:{type:'noul',noul:fail && id === 'e1' ? 2 : p}}});
  });
  const options = {apiKey:'dummy',reserve:[reserve],onScores:s => calls.push(s)};
  assert.deepEqual(await recallJev([first],'test',options),[first]);
  assert.equal(calls[0][0].row,first);
  assert.deepEqual(calls[0],[{row:first,p:.9}]);
  p = .2;
  assert.deepEqual(await recallJev([first],'test',options),[]);
  assert.deepEqual(calls[1],[{row:first,p:.2},{row:reserve,p:.2}]);
  fail = true;
  await assert.rejects(recallJev([first],'test',options));
  assert.equal(calls.length,2);
});
