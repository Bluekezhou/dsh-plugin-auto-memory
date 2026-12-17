import { createHash, randomBytes } from 'node:crypto';
import { applyCurated, ensureCreatedAt, normalize } from './curated-store.js';
import { installForgetTracking } from './forget-store.js';
import { meta, protectedMeta, unpack, visibleRows } from './library/meta.js';

// Dream state lives in each partition database next to the memories it curates,
// so SQLite's own locking orders it across processes sharing one profile.
export const LEASE_MS = 10 * 60_000, UNDO_MS = 7 * 24 * 3600_000, RETRY_MS = 6 * 3600_000, PENDING_MS = 7 * 24 * 3600_000, SUPPRESS_MS = 30 * 24 * 3600_000;
const has = (db, name) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
const digest = v => createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex');
const parse = (s, fallback) => { try { return JSON.parse(s); } catch { return fallback; } };
const sameTags = (a, b) => { const x = parse(a, null); return Array.isArray(x) && JSON.stringify([...x].sort()) === JSON.stringify([...b].sort()); };
const recordedAtOf = (db, ref) => db.prepare('SELECT created_at FROM curated_versions WHERE id = ? AND version = ?').get(ref.id, ref.version)?.created_at;

/** Called inside every write transaction after `notes` exists: counts changes since the last Dream. */
export function installDreamTracking(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS dream_state (id INTEGER PRIMARY KEY CHECK (id = 1),
      last_dream_at INTEGER, last_status TEXT, retry_after INTEGER, changes_since INTEGER NOT NULL DEFAULT 0,
      lease_owner TEXT, lease_until INTEGER);
    INSERT OR IGNORE INTO dream_state(id, changes_since) VALUES (1, (SELECT COUNT(*) FROM notes));
    CREATE TRIGGER IF NOT EXISTS dream_change_insert AFTER INSERT ON notes BEGIN UPDATE dream_state SET changes_since = changes_since + 1 WHERE id = 1; END;
    CREATE TRIGGER IF NOT EXISTS dream_change_delete AFTER DELETE ON notes BEGIN UPDATE dream_state SET changes_since = changes_since + 1 WHERE id = 1; END;
    CREATE TABLE IF NOT EXISTS dream_runs (id TEXT PRIMARY KEY, scope TEXT NOT NULL, session_id TEXT NOT NULL,
      trigger TEXT NOT NULL, started_at INTEGER NOT NULL, finished_at INTEGER, status TEXT NOT NULL,
      provider TEXT, model TEXT, summary TEXT, operations TEXT NOT NULL DEFAULT '[]', expires_at INTEGER, undone_at INTEGER, acknowledged INTEGER);
    CREATE TABLE IF NOT EXISTS dream_suppressions (fingerprint TEXT PRIMARY KEY, until INTEGER NOT NULL);`);
  if (!db.prepare('PRAGMA table_info(dream_state)').all().some(c => c.name === 'more_pending')) db.exec('ALTER TABLE dream_state ADD COLUMN more_pending INTEGER NOT NULL DEFAULT 0');
  // Tables created before acknowledgements existed gain the column in place.
  const columns = db.prepare('PRAGMA table_info(dream_runs)').all();
  if (!columns.some(c => c.name === 'acknowledged')) db.exec('ALTER TABLE dream_runs ADD COLUMN acknowledged INTEGER');
  if (!columns.some(c => c.name === 'review')) db.exec('ALTER TABLE dream_runs ADD COLUMN review TEXT');
  ensureCreatedAt(db);
}

/** Read-only state; a database that never saw a write has no row and counts as never dreamed. */
export function readState(db) {
  const row = has(db, 'dream_state') ? db.prepare('SELECT * FROM dream_state WHERE id = 1').get() : undefined;
  const now = Date.now();
  let active = has(db, 'notes') ? db.prepare('SELECT COUNT(*) AS n FROM notes').get().n : 0;
  for (const m of visibleRows(db).values()) if (protectedMeta(m,now)) active--;
  const timing = has(db, 'dream_runs') && db.prepare(`SELECT MAX(CASE WHEN status='pending' THEN expires_at END) AS pendingUntil,
    MAX(CASE WHEN status IN ('committed','partially-applied','confirmed') THEN finished_at END) AS lastAppliedAt FROM dream_runs`).get();
  return { morePending: !!row?.more_pending, pendingUntil: timing?.pendingUntil ?? null, lastAppliedAt: timing?.lastAppliedAt ?? null,
    lastDreamAt: row?.last_dream_at ?? null, lastStatus: row?.last_status ?? null, retryAfter: row?.retry_after ?? null,
    changesSince: row ? row.changes_since : active, leaseOwner: row?.lease_owner ?? null, leaseUntil: row?.lease_until ?? null, active };
}

export const needsDream = state => state.lastDreamAt === null || state.changesSince > 0 || state.morePending || ['failed', 'incomplete', 'all-dropped'].includes(state.lastStatus);

/** The light gate shared by scheduled wake-ups: is there anything a Dream could change? */
export function gate(state, now, { minActive = 2 } = {}) {
  if (state.leaseOwner && state.leaseUntil > now) return { ok: false, reason: 'lease' };
  if (state.active < minActive) return { ok: false, reason: 'too-few' };
  if (state.retryAfter && state.retryAfter > now) return { ok: false, reason: 'retry-later' };
  if (state.pendingUntil > now) return { ok: false, reason: 'pending' };
  if (needsDream(state)) return { ok: true };
  return { ok: false, reason: 'no-change' };
}

export function acquireLease(db, owner, now) {
  installDreamTracking(db);
  const s = db.prepare('SELECT lease_owner, lease_until FROM dream_state WHERE id = 1').get();
  if (s.lease_owner && s.lease_owner !== owner && s.lease_until > now) throw Object.assign(new Error('Dream lease held'), { code: 'leased' });
  db.prepare('UPDATE dream_state SET lease_owner = ?, lease_until = ? WHERE id = 1').run(owner, now + LEASE_MS);
}
export function holdsLease(db, owner, now) {
  const s = has(db, 'dream_state') && db.prepare('SELECT lease_owner, lease_until FROM dream_state WHERE id = 1').get();
  return !!s && s.lease_owner === owner && s.lease_until > now;
}
/** Settle a run: success acknowledges only the snapshot, failure schedules a retry; both free the lease. */
export function finishLease(db, owner, now, status, remaining, more = false) {
  installDreamTracking(db);
  const s = db.prepare('SELECT lease_owner FROM dream_state WHERE id = 1').get();
  if (s.lease_owner !== owner) return false;
  if (['failed', 'incomplete', 'all-dropped'].includes(status)) db.prepare('UPDATE dream_state SET last_status = ?, retry_after = ?, lease_owner = NULL, lease_until = NULL WHERE id = 1').run(status, now + RETRY_MS);
  else db.prepare('UPDATE dream_state SET last_dream_at = ?, last_status = ?, retry_after = NULL, changes_since = ?, more_pending = ?, lease_owner = NULL, lease_until = NULL WHERE id = 1').run(now, status, remaining, Number(more));
  return true;
}

/** Every active memory of one partition, oldest first, with the evidence a Dream may reuse. */
export function snapshot(db, { write = true } = {}) {
  if (!has(db, 'notes')) return [];
  // A read-only view (another partition) leaves untracked originals unaddressable.
  if (write) { installForgetTracking(db); ensureCreatedAt(db); }
  const curated = has(db, 'curated_heads'), generations = has(db, 'forget_generations');
  const dated = curated && db.prepare('PRAGMA table_info(curated_versions)').all().some(c => c.name === 'created_at');
  const rows = db.prepare(`SELECT n.id AS rowid, n.note_key, n.message_id, n.text, n.tags, ${generations ? 'g.generation' : 'NULL AS generation'},
      ${curated ? `h.id AS head_id, h.version AS head_version, v.sources, ${dated ? 'v.created_at' : 'NULL AS created_at'},` : 'NULL AS head_id, NULL AS head_version, NULL AS sources, NULL AS created_at,'}
      ${dated ? '(SELECT MIN(created_at) FROM curated_versions f WHERE f.id = h.id)' : 'NULL'} AS first_at
    FROM notes n ${generations ? 'LEFT JOIN forget_generations g ON g.note_key = n.note_key' : ''}
    ${curated ? "LEFT JOIN curated_heads h ON n.note_key = 'curated:' || h.id LEFT JOIN curated_versions v ON v.id = h.id AND v.version = h.version" : ''}
    ORDER BY n.id`).all();
  const out = [];
  for (const r of rows) {
    const tags = parse(r.tags, null);
    if (!Array.isArray(tags)) continue;
    if (r.note_key.startsWith('curated:')) {
      if (!r.head_id) continue;
      const sources = parse(r.sources, []);
      out.push({ id: r.head_id, version: r.head_version, kind: 'curated', text: r.text, tags, recordedAt: r.created_at ?? null, firstRecordedAt: r.first_at ?? r.created_at ?? null,
        sources: Array.isArray(sources) ? sources : [] });
    } else if (r.generation) {
      out.push({ id: 'o_' + r.generation, version: 1, kind: 'original', text: r.text, tags, recordedAt: null, firstRecordedAt: null, sources: [] });
    }
  }
  return out;
}

/** Library views need all rows; Dream must not even propose protected ones. */
export function dreamSnapshot(db, { write = true, now = Date.now() } = {}) {
  const notes = snapshot(db, { write });
  if(has(db,'dream_origins')) {
    const count=db.prepare('SELECT count(*) AS n FROM dream_origins WHERE note_id=?');
    for(const n of notes) {
      const total=count.get(n.id).n;
      if(total){n.promoted=true;n.evidenceCount=total;}
    }
  }
  if (!has(db, 'library_meta')) return notes;
  const blocked = new Set(db.prepare('SELECT * FROM library_meta').all()
    .filter(row => protectedMeta(unpack(row), now)).map(row => row.id));
  return notes.filter(note => !blocked.has(note.id));
}

/** All versions of one model summary, for read_memory. */
export function history(db, id) {
  if (!has(db, 'curated_versions')) return [];
  const dated = db.prepare('PRAGMA table_info(curated_versions)').all().some(c => c.name === 'created_at');
  return db.prepare(`SELECT version, text, tags, sources, ${dated ? 'created_at' : 'NULL AS created_at'} FROM curated_versions WHERE id = ? ORDER BY version`).all(id)
    .map(r => ({ version: r.version, text: r.text, tags: parse(r.tags, []), recordedAt: r.created_at ?? null, sources: parse(r.sources, []) }));
}

/** Versions whose time is unknown and the first source that could date them. */
export function undated(db, limit = 64) {
  if (!has(db, 'curated_versions')) return [];
  const dated = db.prepare('PRAGMA table_info(curated_versions)').all().some(c => c.name === 'created_at');
  const filter = has(db, 'library_meta') ? `AND NOT EXISTS (SELECT 1 FROM library_meta m
    WHERE m.id=v.id AND (locked OR archived OR valid_until<=?))` : '';
  return db.prepare(`SELECT id, version, sources FROM curated_versions v WHERE ${dated ? 'created_at IS NULL' : '1'} ${filter} LIMIT ?`)
    .all(...(filter ? [Date.now(),limit] : [limit]))
    .map(r => ({ id: r.id, version: r.version, source: parse(r.sources, [])[0] })).filter(r => r.source?.sessionId && Number.isSafeInteger(r.source.seq));
}
export function setDates(db, dates) {
  if (!dates.length || !has(db,'curated_versions')) return;
  ensureCreatedAt(db);
  const put = db.prepare('UPDATE curated_versions SET created_at = ? WHERE id = ? AND version = ? AND created_at IS NULL');
  const now = Date.now();
  for (const d of dates) if (Number.isSafeInteger(d.time) && d.time > 0 && !protectedMeta(meta(db,d),now)) put.run(d.time, d.id, d.version);
}

/** Normalized texts this partition has retired; a Dream must not resurrect them. */
export function retiredTexts(db) {
  if (!has(db, 'forget_history')) return new Set();
  return new Set(db.prepare('SELECT text FROM forget_history').all().map(r => normalize(r.text)));
}

// Current revision of one target, or null when it changed or vanished since the snapshot.
export const canDream = (db, ref, now = Date.now()) => !!current(db, ref, now);
function current(db, ref, now = Date.now()) {
  if (protectedMeta(meta(db, ref), now)) return null;
  if (ref.id.startsWith('o_')) {
    if (ref.version !== 1) return null;
    return db.prepare('SELECT n.* FROM notes n JOIN forget_generations g USING(note_key) WHERE g.generation = ?').get(ref.id.slice(2)) ?? null;
  }
  return db.prepare(`SELECT n.* FROM notes n JOIN curated_heads h ON n.note_key = 'curated:' || h.id WHERE h.id = ? AND h.version = ?`).get(ref.id, ref.version) ?? null;
}
function retireRow(db, ref, row, by) {
  db.prepare('INSERT INTO forget_history VALUES(?,?,?,?,?,?,?)').run(ref.id, ref.version, row.note_key, row.message_id, row.text, row.tags, by);
  db.prepare('DELETE FROM notes WHERE note_key = ?').run(row.note_key);
  if (!ref.id.startsWith('o_')) db.prepare('DELETE FROM curated_heads WHERE id = ? AND version = ?').run(ref.id, ref.version);
}
function sourcesOf(db, ref) {
  const row = db.prepare('SELECT sources FROM curated_versions WHERE id = ? AND version = ?').get(ref.id, ref.version);
  return parse(row?.sources, []);
}
function savepoint(db, fn) {
  db.exec('SAVEPOINT dream_op');
  try { const value = fn(); db.exec('RELEASE dream_op'); return value; }
  catch (error) { db.exec('ROLLBACK TO dream_op; RELEASE dream_op'); throw error; }
}

/**
 * Apply validated operations of one run inside the caller's write transaction. Each
 * operation is atomic on its own: a target changed since the snapshot drops only it.
 * Ops carry `targets` ({id,version}), and for merge/rewrite `text`, `tags`, `quotes`
 * (resolved {note,index} picks from the targets' current sources).
 */
export function applyOperations(db, runId, ops, { sessionScoped = false, resolveEvidence } = {}) {
  installForgetTracking(db);
  installDreamTracking(db);
  const by = 'dream:' + runId, messageId = 'dream:' + runId;
  return ops.map((op, position) => {
    const i = op.index ?? position;
    try {
      return savepoint(db, () => {
        if (op.op==='promote'||op.op==='reinforce') {
          const sources=resolveEvidence?.(op);
          if(!sources?.length)return {...op,state:'dropped',reason:'changed'};
          return saveEvidence(db,runId,i,op,sources);
        }
        const rows = op.targets.map(t => current(db, t));
        if (rows.some(r => !r)) return { ...op, state: 'dropped', reason: 'changed' };
        if (op.op === 'retire') { retireRow(db, op.targets[0], rows[0], by); return { ...op, state: 'applied' }; }
        if (op.op === 'rewrite') {
          const t = op.targets[0];
          const r = applyCurated(db, { action: 'update', requestId: `${by}:${i}`, messageId, id: t.id, expectedVersion: t.version, text: op.text, tags: op.tags, sources: sourcesOf(db, t) }, { sessionScoped });
          return { ...op, state: 'applied', after: { id: r.id, version: r.version } };
        }
        if (op.op === 'merge') {
          const current2 = op.targets.map(t => sourcesOf(db, t));
          const picked = op.quotes.map(q => current2[op.targets.findIndex(t => t.id === q.note)]?.[q.index]).filter(Boolean);
          if (!picked.length) return { ...op, state: 'dropped', reason: 'changed' };
          // The store keys rows, not quotes: targets may cite one and the same row.
          const unique = [...new Map(picked.map(ref => [JSON.stringify(ref), ref])).values()];
          // A merge that repeats one target word for word keeps that memory, with
          // its date: only the other targets retire as its duplicates.
          const kept = op.targets.findIndex((t, k) => normalize(rows[k].text) === normalize(op.text) && sameTags(rows[k].tags, op.tags));
          const latest = Math.max(...op.targets.map(t => recordedAtOf(db, t)).filter(Number.isSafeInteger));
          op.targets.forEach((t, k) => { if (k !== kept) retireRow(db, t, rows[k], by); });
          if (kept >= 0) return { ...op, state: 'applied', after: { id: op.targets[kept].id, version: op.targets[kept].version } };
          const r = applyCurated(db, { action: 'save', requestId: `${by}:${i}`, messageId, text: op.text, tags: op.tags, sources: unique }, { sessionScoped });
          if (r.status !== 'saved') throw Object.assign(new Error('Merged memory duplicates another'), { code: 'duplicate_target' });
          // The merged rule was last stated at the newest of its sources' dates, not today.
          if (Number.isSafeInteger(latest)) db.prepare('UPDATE curated_versions SET created_at = ? WHERE id = ? AND version = ?').run(latest, r.id, r.version);
          return { ...op, state: 'applied', after: { id: r.id, version: r.version } };
        }
        throw Object.assign(new Error('Unsupported operation'), { code: 'invalid_request' });
      });
    } catch (error) {
      return { ...op, state: 'dropped', reason: ['version_conflict', 'duplicate_target'].includes(error?.code) ? 'changed' : 'error' };
    }
  });
}

// Never move or delete project facts. Keep the source project, revision and
// human event in the system transaction alongside the summary and the run.
function saveEvidence(db,runId,index,op,sources) {
  db.exec(`CREATE TABLE IF NOT EXISTS dream_origins(
    note_id TEXT NOT NULL,run_id TEXT NOT NULL,project_key TEXT NOT NULL,origin_id TEXT NOT NULL,
    origin_version INTEGER NOT NULL,session_id TEXT NOT NULL,seq INTEGER NOT NULL,digest TEXT NOT NULL,
    PRIMARY KEY(note_id,session_id,seq))`);
  let after;
  if(op.op==='promote') {
    if(retiredTexts(db).has(normalize(op.text)))return {...op,state:'dropped',reason:'retired'};
    const result=savePromoted(db,runId,index,{...op,sources});
    if(result.status!=='saved')return {...op,state:'dropped',reason:'duplicate'};
    after={id:result.id,version:result.version};
  } else {
    if(!current(db,op.by))return {...op,state:'dropped',reason:'changed'};
    after=op.by;
  }
  const add=db.prepare('INSERT OR IGNORE INTO dream_origins VALUES(?,?,?,?,?,?,?,?)');
  let added=0;
  for(const [i,source] of sources.entries()) {
    const t=op.targets.find(t=>t.id===op.quotes[i].note);
    added+=add.run(after.id,runId,t.key,t.ref,t.version,source.sessionId,source.seq,source.sha256).changes;
  }
  if(!added)return {...op,state:'dropped',reason:'duplicate'};
  return {...op,state:'applied',after,added};
}

/** Write a promoted summary into another partition (the system store) with sources copied from its origin. */
export function savePromoted(db, runId, index, { text, tags, sources }) {
  installForgetTracking(db);
  installDreamTracking(db);
  return applyCurated(db, { action: 'save', requestId: `dream:${runId}:p${index}`, messageId: 'dream:' + runId, text, tags, sources });
}
/** Retire the origin copies of a promoted memory; each copy settles alone. */
export function retirePromotedOrigins(db, runId, targets) {
  installForgetTracking(db);
  return targets.map(t => {
    const row = current(db, t);
    if (!row) return { ...t, state: 'dropped', reason: 'changed' };
    retireRow(db, t, row, 'dream:' + runId);
    return { ...t, state: 'applied' };
  });
}
export function sourcesFor(db, ref) { return canDream(db, ref) ? sourcesOf(db, ref) : []; }
/** Undo a promotion: retire the system copy unless it changed, then restore each origin copy. */
export function retireProduct(db, runId, ref) {
  installForgetTracking(db);
  const row = current(db, ref);
  if (!row) return false;
  retireRow(db, ref, row, 'dream-undo:' + runId);
  return true;
}
export function restoreOrigins(db, runId, targets) {
  installForgetTracking(db);
  return targets.map(t => { try { return savepoint(db, () => restore(db, t, 'dream:' + runId)); } catch { return false; } });
}

export function newRunId() { return 'd_' + randomBytes(8).toString('hex'); }
// Review metadata is informational, never a queue of executable operations.
// Keep only target revisions and guard codes, not earlier candidate texts.
export function unresolvedOf(operations) {
  return operations.filter(o => o.state === 'dropped' && o.reason === 'sensitive').map(o => ({
    op: o.op, targets: o.targets.map(({ id, version }) => ({ id, version })),
    reason: 'sensitive', guard: o.guard ?? 'unknown', attempts: 1,
  }));
}
export function saveRun(db, run) {
  installDreamTracking(db);
  const review = { unresolved: run.unresolved ?? unresolvedOf(run.operations ?? []), resubmissions: run.resubmissions ?? 0 };
  db.prepare(`INSERT INTO dream_runs (id, scope, session_id, trigger, started_at, finished_at, status, provider, model, summary, operations, expires_at, review)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET finished_at = excluded.finished_at, status = excluded.status,
    summary = excluded.summary, operations = excluded.operations, expires_at = excluded.expires_at, review = excluded.review`)
    .run(run.id, run.scope, run.sessionId, run.trigger, run.startedAt, run.finishedAt ?? null, run.status, run.provider ?? null, run.model ?? null,
      run.summary ?? null, JSON.stringify(run.operations ?? []), run.expiresAt ?? null, JSON.stringify(review));
}
export function readRun(db, id) {
  if (!has(db, 'dream_runs')) return null;
  const r = db.prepare('SELECT * FROM dream_runs WHERE id = ?').get(id);
  return r ? rowToRun(r) : null;
}
function rowToRun(r) {
  const operations = parse(r.operations, []), review = parse(r.review, null);
  return { id: r.id, scope: r.scope, sessionId: r.session_id, trigger: r.trigger, startedAt: r.started_at, finishedAt: r.finished_at,
    status: r.status, provider: r.provider, model: r.model, summary: r.summary, operations, expiresAt: r.expires_at, undoneAt: r.undone_at, acknowledged: r.acknowledged === 1,
    unresolved: review?.unresolved ?? unresolvedOf(operations), resubmissions: review?.resubmissions ?? 0 };
}
export function listRuns(db, limit = 20) {
  if (!has(db, 'dream_runs')) return [];
  return db.prepare('SELECT * FROM dream_runs ORDER BY started_at DESC LIMIT ?').all(limit).map(rowToRun);
}
/** A newer pending list replaces the older one: at most one awaits confirmation per partition. */
export function supersedePending(db, keepId, now) {
  installDreamTracking(db);
  db.prepare("UPDATE dream_runs SET status = 'superseded', finished_at = COALESCE(finished_at, ?) WHERE status = 'pending' AND id <> ?").run(now, keepId);
}
export function expirePending(db, now) {
  if (!has(db, 'dream_runs')) return;
  db.prepare("UPDATE dream_runs SET status = 'expired' WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at <= ?").run(now);
}

/** The owner has seen a committed run's notice; it is not shown again. */
export function acknowledge(db, runId) {
  installDreamTracking(db);
  db.prepare('UPDATE dream_runs SET acknowledged = 1 WHERE id = ?').run(runId);
}
// A declined scope expansion stays declined when the assistant merely rephrases it.
// Use the real project and revision, not the ephemeral p1/p2 reference ordering.
export const fingerprint = op => op.op==='promote'
  ? digest(['promote-v2',op.targets.map(t=>JSON.stringify([t.key??null,t.ref??t.id,t.version])).sort()])
  : legacyFingerprint(op);
export const legacyFingerprint = op => digest([op.op, [...op.targets.map(t => t.id)].sort(), op.text ? normalize(op.text) : null]);
export function suppressed(db, now) {
  if (!has(db, 'dream_suppressions')) return new Set();
  return new Set(db.prepare('SELECT fingerprint FROM dream_suppressions WHERE until > ?').all(now).map(r => r.fingerprint));
}
export function suppress(db, prints, now) {
  installDreamTracking(db);
  const put = db.prepare('INSERT INTO dream_suppressions VALUES (?, ?) ON CONFLICT(fingerprint) DO UPDATE SET until = excluded.until');
  for (const p of prints) put.run(p, now + SUPPRESS_MS);
}

function restore(db, ref, by) {
  const h = db.prepare('SELECT * FROM forget_history WHERE id = ? AND version = ? AND retired_by = ?').get(ref.id, ref.version, by);
  const m = meta(db, ref);
  if (!h || protectedMeta(m, Date.now()) || db.prepare('SELECT 1 FROM notes WHERE note_key = ?').get(h.note_key)) return false;
  if (!ref.id.startsWith('o_')) {
    if (db.prepare('SELECT 1 FROM curated_heads WHERE id = ? OR normalized = ?').get(ref.id, normalize(h.text))) return false;
    db.prepare('INSERT INTO curated_heads(id, version, normalized) VALUES (?,?,?)').run(ref.id, ref.version, normalize(h.text));
  }
  // Remove the history row first so the forget_replay trigger admits the original again.
  db.prepare('DELETE FROM forget_history WHERE id = ? AND version = ?').run(ref.id, ref.version);
  db.prepare('INSERT INTO notes(note_key, message_id, text, tags) VALUES (?,?,?,?)').run(h.note_key, h.message_id, h.text, h.tags);
  if (m.revision && ref.id.startsWith('o_')) {
    db.prepare(`UPDATE library_meta SET id=(SELECT 'o_'||generation FROM forget_generations WHERE note_key=?) WHERE id=?`).run(h.note_key, ref.id);
  }
  return true;
}

/**
 * Undo one run within the caller's transaction, newest operation first. An item
 * changed again after the Dream stays as it is and is reported, never overwritten.
 */
export function undoOperations(db, runId, ops, { sessionScoped = false } = {}) {
  installForgetTracking(db);
  const by = 'dream:' + runId, undoBy = 'dream-undo:' + runId;
  const results = [];
  [...ops].map((op, i) => [op, i]).reverse().forEach(([op, i]) => {
    if (op.state !== 'applied' && op.state !== 'accepted') return;
    try {
      results[i] = savepoint(db, () => {
        if(op.op==='promote'||op.op==='reinforce') {
          const row=current(db,op.after);
          if(!row || (op.op==='promote' && db.prepare('SELECT 1 FROM dream_origins WHERE note_id=? AND run_id<>?').get(op.after.id,runId)))
            throw Object.assign(Error('changed'),{code:'changed'});
          if(op.op==='promote')retireRow(db,op.after,row,undoBy);
          db.prepare('DELETE FROM dream_origins WHERE note_id=? AND run_id=?').run(op.after.id,runId);
        } else if (op.op === 'retire') {
          if (!restore(db, op.targets[0], by)) throw Object.assign(new Error('changed'), { code: 'changed' });
        } else if (op.op === 'merge') {
          // A kept target never left; only the retired ones come back.
          const kept = op.targets.find(t => t.id === op.after.id);
          const row = current(db, op.after);
          if (!row) throw Object.assign(new Error('changed'), { code: 'changed' });
          if (!kept) retireRow(db, op.after, row, undoBy);
          for (const t of op.targets) if (t.id !== op.after.id && !restore(db, t, by)) throw Object.assign(new Error('changed'), { code: 'changed' });
        } else if (op.op === 'rewrite') {
          if (!current(db, op.after)) throw Object.assign(new Error('changed'), { code: 'changed' });
          const before = db.prepare('SELECT text, tags, sources FROM curated_versions WHERE id = ? AND version = ?').get(op.targets[0].id, op.targets[0].version);
          applyCurated(db, { action: 'update', requestId: `${undoBy}:${i}`, messageId: undoBy, id: op.after.id, expectedVersion: op.after.version,
            text: before.text, tags: parse(before.tags, []), sources: parse(before.sources, []) }, { sessionScoped });
        } else throw Object.assign(new Error('unsupported'), { code: 'unsupported' });
        return { index: i, state: 'undone' };
      });
    } catch (error) { results[i] = { index: i, state: 'kept', reason: error?.code === 'changed' ? 'changed' : 'error' }; }
  });
  return results.filter(Boolean);
}
export function markUndone(db, runId, now) {
  db.prepare("UPDATE dream_runs SET undone_at = ?, status = 'undone' WHERE id = ?").run(now, runId);
}
