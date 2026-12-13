import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ensureCreatedAt, normalize, schema } from '../curated-store.js';
import { retiredTexts, snapshot } from '../dream-store.js';
import { isSafe } from '../engine.js';

const FORMAT = 'auto-memory/1', LIMIT = 512;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const has = (db, name) => !!db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
const exact = (obj, fields) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === fields.length && fields.every(f => Object.hasOwn(obj, f));
const invalid = { error: '备份格式、范围、内容或校验和无效。' };
const stale = { error: '预览无效或已过期，请重新预览。' };

// A portable backup is data, never a copy of a database or a source reference.
function portable(s, max) {
  return typeof s === 'string' && s.length <= max && s.trim() === s && isSafe(s) &&
    !/\p{Cs}|<\/?(?:think|analysis|reasoning)\b|[a-z]:[\\/]|\\\\|(?:^|[\s~:：="'`(])\/\S|\/[\p{L}\p{N}_.-]+\/|[\w.+-]+@[\w.-]+\.[a-z]+/iu.test(s.normalize('NFKC'));
}
function validNote({ text, tags }) {
  return portable(text, 480) && text.length >= 4 && normalize(text) &&
    Array.isArray(tags) && tags.length > 0 && tags.length <= 6 &&
    tags.every(t => portable(t, 32) && /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} _+#.-]*$/u.test(t)) &&
    isSafe([text, ...tags].join('\n'));
}
function backup(scope, notes) {
  const payload = { format: FORMAT, scope, notes };
  return { ...payload, sha256: digest(payload) };
}
function decode(raw, scope) {
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > 1536 * 1024) return;
  let doc;
  try { doc = JSON.parse(raw); } catch { return; }
  if (!exact(doc, ['format','scope','notes','sha256']) || doc.format !== FORMAT || doc.scope !== scope ||
      !Array.isArray(doc.notes) || !doc.notes.length || doc.notes.length > LIMIT ||
      !doc.notes.every(n => exact(n, ['text','tags']) && validNote(n))) return;
  const parsed = backup(scope, doc.notes.map(({ text, tags }) => ({ text, tags })));
  if (doc.sha256 === parsed.sha256) return parsed;
}
function exportPlan(db, library) {
  const notes = [], revisions = [], seen = new Set();
  const count = has(db, 'notes') ? db.prepare('SELECT count(*) AS n FROM notes').get().n : 0;
  for (const n of db ? snapshot(db, { write: false }) : []) {
    // Do not silently turn a temporary memory into a permanent one.
    if (!validNote(n) || !library.visible(db, n)) continue;
    const meta = library.meta(db, n);
    if (meta.validUntil != null) continue;
    const normalized = normalize(n.text);
    if (seen.has(normalized) || notes.length >= LIMIT) continue;
    seen.add(normalized);
    notes.push({ text: n.text, tags: n.tags });
    revisions.push([n.id, n.version, meta.revision]);
  }
  return { notes, skipped: count - notes.length, revision: digest(revisions) };
}
function importPlan(db, doc) {
  const existing = has(db, 'notes') ? db.prepare('SELECT * FROM notes ORDER BY id').all() : [];
  const seen = db ? retiredTexts(db) : new Set();
  for (const row of existing) seen.add(normalize(row.text));
  if (has(db, 'curated_heads')) {
    for (const row of db.prepare('SELECT normalized FROM curated_heads').all()) seen.add(row.normalized);
  }
  const notes = doc.notes.filter(n => {
    const key = normalize(n.text);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { notes, skipped: doc.notes.length - notes.length, room: Math.max(0, LIMIT - existing.length), revision: digest(existing) };
}

// applyCurated requires verified evidence. These are explicitly user-approved
// imports with no such evidence; never make them originals or forge a source.
function append(db, notes, time) {
  db.exec(schema);
  ensureCreatedAt(db);
  const head = db.prepare('INSERT INTO curated_heads(id,version,normalized) VALUES(?,1,?)');
  const version = db.prepare(`INSERT INTO curated_versions(id,version,request_id,message_id,text,tags,sources,created_at)
    VALUES(?,1,?,?,?,?,'[]',?)`);
  const put = db.prepare('INSERT INTO notes(note_key,message_id,text,tags) VALUES(?,?,?,?)');
  for (const { text, tags } of notes) {
    const id = 'm_' + randomBytes(10).toString('hex'), label = 'transfer:' + id, labels = JSON.stringify(tags);
    head.run(id, normalize(text));
    version.run(id, label, label, text, labels, time);
    put.run('curated:' + id, label, text, labels);
  }
  return { imported: notes.length };
}

export function createFeature({ store, features, now }) {
  // Only opaque, short-lived commitments are held in memory, never file contents.
  const previews = new Map();
  async function handle(action, input, { keys, scope, key }) {
    if (!key || !keys.session || key !== keys[scope] || !['project','session','system','workspace'].includes(scope)) return invalid;
    if (!['previewExport','export','previewImport','import'].includes(action)) return invalid;
    const importing = action === 'previewImport' || action === 'import';
    const doc = importing && decode(input.file, scope);
    if (importing && !doc) return invalid;
    const planFor = db => importing ? importPlan(db, doc) : exportPlan(db, features.library);
    const binding = plan => digest([keys.session, key, scope, importing, doc?.sha256, plan]);
    if (action.startsWith('preview')) {
      const plan = store(key, false, planFor) ?? planFor(null);
      const token = randomUUID();
      if (previews.size >= 64) previews.delete(previews.keys().next().value);
      previews.set(token, { hash: binding(plan), expires: now() + 300000 });
      return { token, notes: plan.notes, skipped: plan.skipped, room: plan.room };
    }
    const preview = previews.get(input.token);
    if (!preview || input.confirm !== true) return stale;
    previews.delete(input.token);
    return store(key, importing, db => {
      const plan = planFor(db);
      if (preview.expires <= now() || preview.hash !== binding(plan)) return stale;
      const ids = input.selected;
      if (!Array.isArray(ids) || !ids.length || ids.length > plan.notes.length || new Set(ids).size !== ids.length ||
          !ids.every(i => Number.isInteger(i) && i >= 0 && i < plan.notes.length)) return invalid;
      const notes = ids.map(i => plan.notes[i]);
      if (!importing) return { backup: backup(scope, notes) };
      if (notes.length > plan.room) return { error: '容量不足，请减少选择，不会覆盖已有记忆。' };
      if (scope === 'session') {
        const saved = db.prepare("SELECT text FROM notes WHERE note_key LIKE 'curated:%'").all();
        if (saved.length + notes.length > 24 || [...saved,...notes].reduce((n,r)=>n+Buffer.byteLength(r.text),0)>8192)
          return {error:'超过会话记忆上限（24 条或 8 KiB），未导入。'};
      }
      return append(db, notes, now());
    }) ?? stale;
  }

  return { handle };
}
