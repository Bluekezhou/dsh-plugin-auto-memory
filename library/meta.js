// Original keys describe content; the generation identifies the actual incarnation.
// Keep metadata by stable ID even while a Dream has retired a row for possible undo.
const has = (db, table) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
export function installMeta(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS library_meta (
    id TEXT PRIMARY KEY NOT NULL, locked INTEGER NOT NULL, archived INTEGER NOT NULL,
    valid_until INTEGER, importance INTEGER NOT NULL, revision INTEGER NOT NULL, reviewed_at INTEGER)`);
}
export function unpack(row) {
  return { locked: !!row?.locked, archived: !!row?.archived, validUntil: row?.valid_until ?? null,
    importance: row?.importance ?? 0, revision: row?.revision ?? 0, reviewedAt: row?.reviewed_at ?? null };
}
export function meta(db, note) {
  return unpack(has(db, 'library_meta') && db.prepare('SELECT * FROM library_meta WHERE id=?').get(note.id));
}
export const expired = (m, now) => m.validUntil != null && m.validUntil <= now;
export const protectedMeta = (m, now) => !!m && (m.locked || m.archived || expired(m, now));
export function visibleRows(db) {
  if (!has(db, 'library_meta') || !has(db, 'notes')) return new Map();
  const originals = has(db, 'forget_generations') ? `UNION ALL SELECT g.note_key,m.* FROM forget_generations g
    JOIN library_meta m ON m.id='o_'||g.generation JOIN notes n ON n.note_key=g.note_key` : '';
  const rows = db.prepare(`SELECT n.note_key,m.* FROM notes n JOIN library_meta m ON n.note_key='curated:'||m.id ${originals}`).all();
  return new Map(rows.map(row => [row.note_key, unpack(row)]));
}
export function protectedKey(db, key, now = Date.now()) {
  return protectedMeta(visibleRows(db).get(key), now);
}
export function setMeta(db, id, m) {
  installMeta(db);
  db.prepare(`INSERT OR REPLACE INTO library_meta VALUES(?,?,?,?,?,?,?)`)
    .run(id, +m.locked, +m.archived, m.validUntil, m.importance, m.revision + 1, m.reviewedAt);
  if (has(db, 'dream_state')) db.exec('UPDATE dream_state SET changes_since=changes_since+1 WHERE id=1');
}
