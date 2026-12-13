import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ensureCreatedAt, normalize, schema, validateContent } from '../curated-store.js';
import { activePins } from '../session-memo.js';
import { snapshot } from '../dream-store.js';
import { installForgetTracking } from '../forget-store.js';
import { isSafe } from '../engine.js';
import { expired, meta, setMeta, unpack, visibleRows } from './meta.js';

const has = (db, name) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const stale = { error: '记忆已变化，请刷新后重试。' };
const invalid = { error: '操作或参数无效。' };
const writes = new Set(['edit','revert','lock','archive','restore','review','importance','withdraw']);
const statuses = new Set(['all','active','locked','archived','expired']);
const safe = n => isSafe(n.text) && Array.isArray(n.tags) && n.tags.length <= 16 && n.tags.every(t => isSafe(t) && !/^secret$/iu.test(t.trim()));
const pageSize = 20;
const pageOf = i => Number.isSafeInteger(i) && i > 0 && i < 1e6 ? i : 0;
const parse = json => { try { const a = JSON.parse(json); return Array.isArray(a) ? a : []; } catch { return []; } };
const stamp = (key, n, m) => hash([key, n.id, n.version, n.text, n.tags, m.revision]);

// Only expose evidence already stored alongside this version. Never load a path,
// accept a supplied citation or forward raw session/message IDs to the browser.
function sources(refs) {
  return refs.slice(0, 4).filter(s => s && ['assistant','user','tool','file'].includes(s.kind) &&
    isSafe(s.quote) && s.quote.length <= 240 && Number.isSafeInteger(s.seq) && s.seq >= 0 &&
    typeof s.sessionId === 'string' && /^[a-f0-9]{64}$/u.test(s.sha256)).map(s => ({
    kind: s.sessionId.startsWith('derived:workspace:') ? 'workspace' : s.kind,
    seq: s.seq, origin: hash(s.sessionId).slice(0, 10), quote: s.quote,
  }));
}
function author(message) {
  if (message.startsWith('library:original:')) return 'original';
  if (message.startsWith('library:')) return 'owner';
  if (message.startsWith('transfer:')) return 'import';
  if (message.startsWith('workspace-promotion:')) return 'workspace';
  if (message.startsWith('dream:') || message.startsWith('dream-undo:')) return 'dream';
  return 'summary';
}
function versions(db, note, page) {
  if (note.kind === 'original') return [{ version: 1, text: note.text, tags: note.tags, recordedAt: null, author: 'original', sources: [] }];
  const dated = db.prepare('PRAGMA table_info(curated_versions)').all().some(c => c.name === 'created_at');
  return db.prepare(`SELECT version,text,tags,message_id,sources,${dated ? 'created_at' : 'NULL'} AS recordedAt
    FROM curated_versions WHERE id=? AND version<=? ORDER BY version DESC LIMIT ? OFFSET ?`)
    .all(note.id, note.version, pageSize, page * pageSize).map(row => {
      const { version, text, recordedAt } = row, tags = parse(row.tags);
      if (!safe({ text, tags })) return { version, hidden: true };
      return { version, text, tags, recordedAt, author: author(row.message_id), sources: sources(parse(row.sources)) };
    });
}
function describe(key, n, m, now) {
  const { id, version, kind, text, tags, recordedAt } = n;
  return { id, version, kind, text, tags, recordedAt, ...m, expired: expired(m, now), stamp: stamp(key,n,m) };
}
function list(db, input, key, now) {
  const { query = '', status = 'all' } = input;
  if (typeof query !== 'string' || query.length > 256 || !statuses.has(status)) return invalid;
  const q = query.normalize('NFKC').trim().toLowerCase();
  const metadata = has(db, 'library_meta') ? new Map(db.prepare('SELECT * FROM library_meta').all().map(r => [r.id, unpack(r)])) : new Map();
  const rows = snapshot(db, { write:false }).reverse().filter(n => safe(n) && (!q ||
    [n.id,n.text,...n.tags].some(s => s.normalize('NFKC').toLowerCase().includes(q))))
    .map(n => describe(key, n, metadata.get(n.id) ?? unpack(), now))
    .filter(n => status === 'all' || (status === 'active' ? !n.archived && !n.expired : n[status]))
    .sort((a,b) => b.importance - a.importance);
  const page = Math.min(pageOf(input.page), Math.max(0, Math.ceil(rows.length/pageSize)-1));
  return { rows: rows.slice(page*pageSize, (page+1)*pageSize), total: rows.length, page, pageSize };
}

function retire(db, n, reason) {
  const row = n.kind === 'original'
    ? db.prepare('SELECT n.* FROM notes n JOIN forget_generations g USING(note_key) WHERE g.generation=?').get(n.id.slice(2))
    : db.prepare('SELECT * FROM notes WHERE note_key=?').get('curated:'+n.id);
  db.prepare('INSERT INTO forget_history VALUES(?,?,?,?,?,?,?)').run(n.id,n.version,row.note_key,row.message_id,row.text,row.tags,reason);
  db.prepare('DELETE FROM notes WHERE note_key=?').run(row.note_key);
  if (n.kind === 'curated') db.prepare('DELETE FROM curated_heads WHERE id=? AND version=?').run(n.id,n.version);
}

// Editing is an owner attestation, not a tool/model source. Store a new version
// without borrowed quotes. Never change an original in place or reuse its ID.
function edit(db, n, m, input, revert, sessionScoped, now) {
  let { text, tags } = input;
  if (revert) {
    if (!Number.isSafeInteger(input.toVersion) || input.toVersion < 1 || input.toVersion >= n.version) return invalid;
    const old = db.prepare('SELECT text,tags FROM curated_versions WHERE id=? AND version=?').get(n.id,input.toVersion);
    if (!old) return stale;
    text = old.text; tags = parse(old.tags);
  }
  try { validateContent(text, tags); } catch { return { error: '请检查正文（4–480 字）、标签（1–6 个，每个最多 32 字）及敏感内容。' }; }
  tags = [...new Set(tags.map(t => t.trim()))];
  if (!safe({ text, tags })) return invalid;
  if (text === n.text && JSON.stringify(tags) === JSON.stringify(n.tags)) return { error: '内容未变化。' };
  const normalized = normalize(text);
  if (snapshot(db,{write:false}).some(other => other.id !== n.id && normalize(other.text) === normalized))
    return { error: '范围内已存在相同记忆。' };
  db.exec(schema); ensureCreatedAt(db);
  if (sessionScoped) {
    const other = activePins(db).filter(r=>r.id!==n.id);
    if (other.length >= 24 || other.reduce((sum,r) => sum + Buffer.byteLength(r.text), Buffer.byteLength(text)) > 8192)
      return { error: '超出会话固定记忆容量。' };
  }
  const original = n.kind === 'original', id = original ? 'm_'+randomBytes(10).toString('hex') : n.id;
  const version = n.version + 1, message = `library:${revert ? 'revert' : 'edit'}:${randomUUID()}`;
  const add = db.prepare(`INSERT INTO curated_versions(id,version,request_id,message_id,text,tags,sources,created_at) VALUES(?,?,?,?,?,?,'[]',?)`);
  if (original) {
    retire(db, n, message);
    const source = 'library:original:'+n.id;
    add.run(id,1,source,source,n.text,JSON.stringify(n.tags),null);
    db.prepare('INSERT INTO curated_heads(id,version,normalized) VALUES(?,?,?)').run(id,version,normalized);
    if (m.revision) setMeta(db,id,m);
  } else {
    db.prepare('UPDATE curated_heads SET version=?,normalized=? WHERE id=? AND version=?').run(version,normalized,id,n.version);
    db.prepare('DELETE FROM notes WHERE note_key=?').run('curated:'+id);
  }
  add.run(id,version,message,message,text,JSON.stringify(tags),now);
  db.prepare('INSERT INTO notes(note_key,message_id,text,tags) VALUES(?,?,?,?)').run('curated:'+id,message,text,JSON.stringify(tags));
  return { id, version };
}
function change(db, action, input, context, now) {
  const n = snapshot(db,{write:false}).find(n => n.id === input.id);
  if (!n || !safe(n)) return stale;
  const m = meta(db,n);
  if (action === 'detail') {
    const page = Math.min(pageOf(input.page), Math.floor((n.version-1)/pageSize));
    return { note: describe(context.key,n,m,now), versions: versions(db,n,page), page, pageSize };
  }
  if (input.version !== n.version || input.stamp !== stamp(context.key,n,m)) return stale;
  if (m.locked && action !== 'lock') return { error: '请先解锁记忆。' };
  switch (action) {
    case 'edit': case 'revert':
      if (m.archived || expired(m,now)) return { error: '请先恢复归档或复核有效期。' };
      return edit(db,n,m,input,action==='revert',context.scope==='session',now);
    case 'withdraw':
      if (input.confirm !== true) return invalid;
      retire(db,n,'library:withdraw:'+randomUUID());
      return { withdrawn: true };
    case 'lock':
      if (typeof input.locked !== 'boolean') return invalid;
      m.locked = input.locked; break;
    case 'archive': case 'restore': m.archived = action === 'archive'; break;
    case 'importance':
      if (!Number.isInteger(input.importance) || input.importance < 0 || input.importance > 5) return invalid;
      m.importance = input.importance; break;
    case 'review':
      if (input.validUntil !== null && (!Number.isSafeInteger(input.validUntil) || input.validUntil <= now || input.validUntil > 8640000000000000)) return invalid;
      m.validUntil = input.validUntil; m.reviewedAt = now; break;
    default: return invalid;
  }
  if (context.scope==='session' && n.kind==='curated' && ['restore','review'].includes(action) && !m.archived && !expired(m,now)) {
    const other=activePins(db).filter(r=>r.id!==n.id);
    if(other.length>=24 || other.reduce((sum,r)=>sum+Buffer.byteLength(r.text),Buffer.byteLength(n.text))>8192)
      return {error:'超出会话固定记忆容量。'};
  }
  setMeta(db,n.id,m);
  return { id:n.id, version:n.version };
}
export function createFeature({ store, now = Date.now }) {
  return {
    meta, visibleRows,
    visible(db, note) { const m = meta(db,note); return !m.archived && !expired(m,now()); },
    async handle(action, input = {}, context) {
      if (!input || typeof input !== 'object' || (!writes.has(action) && !['list','detail'].includes(action))) return invalid;
      const { key } = context;
      if (action === 'list') {
        // Lazily give legacy originals stable generations, but never create an
        // empty partition merely because the owner opened the panel.
        const result = store(key,false,db => has(db,'notes') && !has(db,'forget_generations') &&
          db.prepare("SELECT 1 FROM notes WHERE note_key NOT LIKE 'curated:%' LIMIT 1").get() ? null : list(db,input,key,now()));
        if (result === null) return store(key,true,db => { installForgetTracking(db); return list(db,input,key,now()); });
        return result ?? { rows:[], total:0, page:0, pageSize };
      }
      return store(key,writes.has(action),db => change(db,action,input,context,now())) ?? stale;
    },
  };
}
