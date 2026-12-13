import { createHash, randomBytes } from 'node:crypto';
import { isSafe } from './engine.js';
import { meta, protectedMeta, visibleRows } from './library/meta.js';

// notes is the compatibility projection, not the authority for model ownership.
// Old notes have no entry in curated_heads and are never an update target.
export const schema = `
  CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, note_key TEXT UNIQUE NOT NULL,
    message_id TEXT NOT NULL, text TEXT NOT NULL, tags TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS curated_heads (id TEXT PRIMARY KEY NOT NULL,
    version INTEGER NOT NULL, normalized TEXT NOT NULL UNIQUE);
  CREATE TABLE IF NOT EXISTS curated_versions (id TEXT NOT NULL, version INTEGER NOT NULL,
    request_id TEXT NOT NULL UNIQUE, message_id TEXT NOT NULL, text TEXT NOT NULL,
    tags TEXT NOT NULL, sources TEXT NOT NULL, created_at INTEGER, PRIMARY KEY(id,version));
  CREATE TABLE IF NOT EXISTS curated_requests (request_id TEXT PRIMARY KEY NOT NULL,
    fingerprint TEXT NOT NULL, result TEXT NOT NULL, sources TEXT NOT NULL);`;
const digest = s => createHash('sha256').update(s).digest('hex');
export const normalize = s => s.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ').replace(/[.!。！]+$/u, '').trim();
function check(condition, code = 'invalid_request') {
  if (!condition) throw Object.assign(new Error(`Curated memory: ${code}`), { code });
}
const identifier = s => typeof s === 'string' && s.length > 0 && s.length <= 512 && !/[\x00-\x1f\x7f]/u.test(s) && s === s.trim();

/** A bounded, read-only list suitable for the worker (no quotes, audit data or raw user notes). */
export function listCurated(db, limit = 64, { includeProtected = false, now = Date.now() } = {}) {
  check(Number.isSafeInteger(limit) && limit >= 0 && limit <= 512);
  if (!hasTable(db, 'curated_heads')) return [];
  const filter = !includeProtected && hasTable(db, 'library_meta')
    ? `WHERE NOT EXISTS (SELECT 1 FROM library_meta m WHERE m.id=h.id AND (locked OR archived OR valid_until<=?))` : '';
  return db.prepare(`SELECT h.id,h.version,v.text,v.tags FROM curated_heads h
    JOIN notes n ON n.note_key='curated:'||h.id
    JOIN curated_versions v ON v.id=h.id AND v.version=h.version ${filter} ORDER BY n.id DESC LIMIT ?`)
    .all(...(filter ? [now, limit] : [limit])).map(r => ({ ...r, tags: JSON.parse(r.tags) }));
}

// Versions written before 0.7 have no time; Dream backfills them from their first source.
export function ensureCreatedAt(db) {
  if (hasTable(db, 'curated_versions') && !db.prepare('PRAGMA table_info(curated_versions)').all().some(c => c.name === 'created_at'))
    db.exec('ALTER TABLE curated_versions ADD COLUMN created_at INTEGER');
}

const hasTable = (db, name) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);

/** Check successful processing before spending another model call; never creates schema. */
export function lookupReceipt(db, requestId) {
  check(identifier(requestId));
  if (!hasTable(db, 'curated_requests')) return;
  const row = db.prepare('SELECT result FROM curated_requests WHERE request_id=?').get(requestId);
  if (row) return JSON.parse(row.result);
}

function validateSources(sources) {
  check(Array.isArray(sources) && sources.length >= 1 && sources.length <= 4);
  const seen = new Set();
  return sources.map(s => {
    check(s && identifier(s.sessionId) && Number.isSafeInteger(s.seq) && s.seq >= 0 &&
      ['user','assistant','tool','file'].includes(s.kind) && typeof s.sha256 === 'string' && /^[a-f0-9]{64}$/u.test(s.sha256));
    const ref = { sessionId: s.sessionId, seq: s.seq, kind: s.kind, sha256: s.sha256 };
    if (s.kind === 'file') {
      check(identifier(s.path) && !/[\\:]/u.test(s.path) && s.path.split('/').every(p => p && p !== '.' && p !== '..'));
      ref.path = s.path;
    } else check(s.path === undefined);
    const key = JSON.stringify(ref);
    check(!seen.has(key));
    seen.add(key);
    check(isSafe(s.quote) && s.quote.trim().length >= 4 && s.quote.length <= 240);
    ref.quote = s.quote;
    return ref;
  });
}

export function validateContent(text, tags) {
  check(isSafe(text) && text === text.trim() && text.length >= 4 && text.length <= 480 && normalize(text));
  check(Array.isArray(tags) && tags.length >= 1 && tags.length <= 6 && tags.every(t =>
    isSafe(t) && t.length <= 32 && /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} _+#.-]{0,31}$/u.test(t)));
}
function validate(cmd) {
  check(cmd && identifier(cmd.requestId) && identifier(cmd.messageId));
  const { action, requestId, messageId, text, tags } = cmd;
  check(action === 'save' || action === 'update');
  validateContent(text, tags);
  const sources = validateSources(cmd.sources);
  const data = { requestId, messageId, action, text, tags: [...new Set(tags.map(t => t.trim()))], sources };
  if (action === 'update') {
    check(typeof cmd.id === 'string' && /^m_[0-9a-f]{20}$/u.test(cmd.id));
    check(Number.isSafeInteger(cmd.expectedVersion) && cmd.expectedVersion >= 1);
    Object.assign(data, { id: cmd.id, expectedVersion: cmd.expectedVersion });
  } else check(cmd.id === undefined && cmd.expectedVersion === undefined);
  return data;
}

// The legacy writer also evicts notes. Treat a missing projection as expired,
// but keep its immutable versions and receipts for audit and replay.
const dropExpired = db => db.exec(`DELETE FROM curated_heads WHERE NOT EXISTS
  (SELECT 1 FROM notes n WHERE n.note_key='curated:'||curated_heads.id)`);

// Both the passive writer and the explicit writer call this inside their write
// transaction. Session pins are not part of the evictable FIFO. If an original
// and a pinned summary normalize identically, retain the verbatim original and
// its metadata off the recall projection, including across update/retirement.
export function pruneNotes(db, sessionScoped = false, now = Date.now()) {
  const metadata = visibleRows(db);
  if (!sessionScoped && !metadata.size) {
    db.exec('DELETE FROM notes WHERE id NOT IN (SELECT id FROM notes ORDER BY id DESC LIMIT 512)');
    return;
  }
  const protectedRow = row => protectedMeta(metadata.get(row.note_key), now);
  if (sessionScoped && hasTable(db, 'curated_heads')) {
    const heads = new Map(db.prepare('SELECT id,version,normalized FROM curated_heads').all().map(h => [h.normalized,h]));
    if (heads.size) {
      const originals = db.prepare("SELECT * FROM notes WHERE note_key NOT LIKE 'curated:%'").all();
      const matches = originals.map(row => [row,heads.get(normalize(row.text))]).filter(([row,head]) =>
        head && !protectedRow(row) && !protectedMeta(metadata.get('curated:' + head.id), now));
      if (matches.length) {
        db.exec(`CREATE TABLE IF NOT EXISTS pinned_originals (pin_id TEXT NOT NULL, version INTEGER NOT NULL,
          original_id INTEGER NOT NULL, note_key TEXT NOT NULL, message_id TEXT NOT NULL, text TEXT NOT NULL, tags TEXT NOT NULL,
          PRIMARY KEY(pin_id,version,note_key,message_id))`);
        const archive = db.prepare('INSERT OR IGNORE INTO pinned_originals VALUES(?,?,?,?,?,?,?)');
        const remove = db.prepare('DELETE FROM notes WHERE id=?');
        for (const [row,head] of matches) {
          archive.run(head.id,head.version,row.id,row.note_key,row.message_id,row.text,row.tags);
          remove.run(row.id);
        }
      }
    }
  }
  // Protected items sit outside the eviction queue. Preserve FIFO within an
  // importance level, always admitting the latest write rather than losing it.
  const queue = db.prepare('SELECT id,note_key FROM notes ORDER BY id DESC').all().filter(row => !protectedRow(row));
  if (queue.length <= 512) return;
  const weight = row => metadata.get(row.note_key)?.importance ?? 0;
  const candidates = queue.filter(row => !(sessionScoped && row.note_key.startsWith('curated:')));
  if (metadata.size) candidates.sort((a,b) => (b === queue[0]) - (a === queue[0]) || weight(b) - weight(a));
  const remove = db.prepare('DELETE FROM notes WHERE id=?');
  for (const row of candidates.slice(Math.max(0, candidates.length - (queue.length - 512)))) remove.run(row.id);
}

function commit(db, cmd, sessionScoped) {
  const { requestId, messageId, action, text, tags, sources } = cmd;
  const fingerprint = digest(JSON.stringify(cmd));
  const prior = db.prepare('SELECT fingerprint,result FROM curated_requests WHERE request_id=?').get(requestId);
  if (prior) {
    check(prior.fingerprint === fingerprint, 'request_id_conflict');
    return JSON.parse(prior.result);
  }
  dropExpired(db);
  const normalized = normalize(text);
  const duplicate = db.prepare('SELECT id,version FROM curated_heads WHERE normalized=?').get(normalized);
  // Legacy keys predate this normalizer. Compare the bounded active originals
  // without assigning a model-owned ID to a user's own words.
  const sameOriginal = !sessionScoped && db.prepare("SELECT text FROM notes WHERE note_key NOT LIKE 'curated:%'").all()
    .some(note => normalize(note.text) === normalized);
  let result;
  if (action === 'save' && (duplicate || sameOriginal)) {
    result = { status: 'duplicate', id: duplicate?.id ?? null, version: duplicate?.version ?? 0 };
  } else {
    const id = cmd.id ?? `m_${randomBytes(10).toString('hex')}`;
    const version = (cmd.expectedVersion ?? 0) + 1;
    if (action === 'update') {
      const head = db.prepare('SELECT version FROM curated_heads WHERE id=?').get(id);
      check(head && head.version === cmd.expectedVersion && !protectedMeta(meta(db, cmd), Date.now()), 'version_conflict');
      check(!sameOriginal && (!duplicate || duplicate.id === id), 'duplicate_target');
      db.prepare('UPDATE curated_heads SET version=?,normalized=? WHERE id=?').run(version, normalized, id);
    } else db.prepare('INSERT INTO curated_heads(id,version,normalized) VALUES(?,?,?)').run(id, version, normalized);
    const labels = JSON.stringify(tags);
    db.prepare(`INSERT INTO curated_versions (id,version,request_id,message_id,text,tags,sources,created_at)
      VALUES(?,?,?,?,?,?,?,?)`).run(id, version, requestId, messageId, text, labels, JSON.stringify(sources), Date.now());
    // Replace only our prior projection. Reinsert to keep the active version in JEV's recency window.
    if (action === 'update') db.prepare('DELETE FROM notes WHERE note_key=?').run('curated:' + id);
    db.prepare('INSERT INTO notes(note_key,message_id,text,tags) VALUES(?,?,?,?)')
      .run('curated:' + id, messageId, text, labels);
    pruneNotes(db, sessionScoped);
    dropExpired(db);
    result = { status: action === 'save' ? 'saved' : 'updated', id, version };
  }
  db.prepare('INSERT INTO curated_requests(request_id,fingerprint,result,sources) VALUES(?,?,?,?)')
    .run(requestId, fingerprint, JSON.stringify(result), JSON.stringify(sources));
  return result;
}

/** Trusted host supplies stable request/message IDs and resolved source references, not model-supplied paths. */
export function applyCurated(db, input, { sessionScoped = false } = {}) {
  const cmd = validate(input);
  const nested = db.isTransaction;
  db.exec(nested ? 'SAVEPOINT curated_write' : 'BEGIN IMMEDIATE');
  try {
    db.exec(schema);
    ensureCreatedAt(db);
    const result = commit(db, cmd, sessionScoped);
    db.exec(nested ? 'RELEASE curated_write' : 'COMMIT');
    return result;
  } catch (error) {
    db.exec(nested ? 'ROLLBACK TO curated_write; RELEASE curated_write' : 'ROLLBACK');
    throw error;
  }
}
