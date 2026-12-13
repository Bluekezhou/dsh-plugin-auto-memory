import { createHash, randomUUID } from 'node:crypto';
import { snapshot } from '../dream-store.js';
import { isSafe } from '../engine.js';
import { scopeKeys } from '../scopes.js';

const votes = ['correct', 'irrelevant', 'outdated', 'correction'];
const scopes = ['session', 'project', 'workspace', 'system'];
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const refOf = note => hash([note.id, note.version, note.text, note.tags]);
const matchKey = row => hash([row.kind === '模型总结' || row.kind === 'curated', row.text, row.tags ?? []]);
const exists = db => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='recall_feedback'").get();
const stale = {error:'记录已失效，请刷新后重试'};

function setup(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS recall_feedback (
    owner TEXT NOT NULL, turn TEXT NOT NULL, at INTEGER NOT NULL, ref TEXT NOT NULL,
    p REAL, hit INTEGER NOT NULL, vote TEXT, PRIMARY KEY(owner,turn,ref));
    CREATE INDEX IF NOT EXISTS feedback_ref ON recall_feedback(ref);
    CREATE INDEX IF NOT EXISTS feedback_time ON recall_feedback(at DESC,turn DESC);`);
}

function counts(db, ref) {
  const row = db.prepare(`SELECT count(*) candidates, total(hit) hits, max(CASE WHEN hit THEN at END) lastRecalledAt,
    total(vote='correct') correct, total(vote='irrelevant') irrelevant,
    total(vote='outdated') outdated, total(vote='correction') correction FROM recall_feedback WHERE ref=?`).get(ref);
  return {...row};
}

export function signals(db, note) {
  return exists(db) ? counts(db, refOf(note)) :
    {candidates:0, hits:0, lastRecalledAt:null, correct:0, irrelevant:0, outdated:0, correction:0};
}

export function createFeature(env) {
  const visible = (db, note) => isSafe(note.text) && note.tags.length <= 16 && note.tags.every(t =>
    typeof t === 'string' && isSafe(t) && !/^(private|secret|sensitive|私密|隐私|敏感)$/iu.test(t.trim())) &&
    (env.features.library?.visible(db, note) ?? true);

  function record(session, hits = [], scores = []) {
    const keys = scopeKeys(session);
    if (!keys?.session) return;
    const turn = randomUUID(), at = env.now();
    for (const scope of scopes) {
      const rows = new Map();
      for (const {row,p} of scores) {
        if (row?.scope === scope && Number.isFinite(p) && p >= 0 && p <= 1) rows.set(matchKey(row), {p, hit:0});
      }
      for (const row of hits) {
        if (row?.scope !== scope) continue;
        const key = matchKey(row);
        rows.set(key, {p:rows.get(key)?.p ?? null, hit:1});
      }
      if (!rows.size) continue;
      try {
        const key = scope === 'workspace' ? env.features.workspaces?.keyFor(keys.project) : keys[scope];
        if (!key) continue;
        env.store(key, true, db => {
          // Never guess which version was scored if several live records look alike.
          const matches = new Map();
          for (const note of snapshot(db, {write:false})) {
            const k = matchKey(note);
            if (rows.has(k) && visible(db, note)) matches.set(k, matches.has(k) ? null : refOf(note));
          }
          setup(db);
          const insert = db.prepare('INSERT INTO recall_feedback(owner,turn,at,ref,p,hit) VALUES(?,?,?,?,?,?)');
          for (const [k, {p,hit}] of rows) {
            const ref = matches.get(k);
            if (ref) insert.run(keys.session, turn, at, ref, p, hit);
          }
          db.exec(`DELETE FROM recall_feedback WHERE (at,turn) <
            (SELECT DISTINCT at,turn FROM recall_feedback ORDER BY at DESC,turn DESC LIMIT 1 OFFSET 199)`);
        });
      } catch { /* Diagnostics are best effort; never break injection or log the payload. */ }
    }
  }

  function list(db, owner, scope, requested) {
    if (!exists(db)) return {turns:[], rows:[]};
    const turns = db.prepare(`SELECT turn, at FROM recall_feedback WHERE owner=? GROUP BY turn
      ORDER BY at DESC,max(rowid) DESC`).all(owner);
    const turn = requested ?? turns[0]?.turn;
    if (!turn) return {turns, rows:[]};
    if (!turns.some(t => t.turn === turn)) return stale;
    const entries = db.prepare(`SELECT ref,p,hit,vote FROM recall_feedback WHERE owner=? AND turn=?
      ORDER BY hit DESC,p DESC,rowid`).all(owner, turn);
    const wanted = new Set(entries.map(e => e.ref));
    const current = new Map();
    for (const note of snapshot(db, {write:false})) {
      const ref = refOf(note);
      if (wanted.has(ref) && visible(db, note)) current.set(ref, note);
    }
    const rows = [];
    for (const entry of entries) {
      const note = current.get(entry.ref);
      if (!note) continue;
      rows.push({...entry, id:note.id, version:note.version, hit:!!entry.hit, scope, text:note.text, kind:note.kind, stats:counts(db, entry.ref)});
    }
    return {turns, turn, rows};
  }

  async function handle(action, input, {keys, scope, key}) {
    if (!keys.session || !key || keys[scope] !== key || !scopes.includes(scope)) return stale;
    if (action === 'list') return env.store(key, false, db => list(db, keys.session, scope, input.turn)) ?? {turns:[], rows:[]};
    if (action !== 'vote') return {error:'不支持此操作'};
    const {turn, ref, vote} = input;
    if (typeof turn !== 'string' || typeof ref !== 'string' || !(votes.includes(vote) || vote === null)) return {error:'反馈无效'};
    return env.store(key, true, db => {
      if (!exists(db) || !snapshot(db, {write:false}).some(n => refOf(n) === ref && visible(db, n))) return stale;
      const result = db.prepare('UPDATE recall_feedback SET vote=? WHERE owner=? AND turn=? AND ref=?')
        .run(vote, keys.session, turn, ref);
      return result.changes ? list(db, keys.session, scope, turn) : stale;
    });
  }
  return {handle, record, signals};
}
