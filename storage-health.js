import { randomUUID } from 'node:crypto';
import { accessSync, closeSync, constants, lstatSync, mkdirSync, openSync, readdirSync, realpathSync, statSync, unlinkSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { installForgetTracking } from './forget-store.js';
import { installDreamTracking } from './dream-store.js';

const descriptions = {
  profile_unavailable: '未取得有效的 profile 存储目录',
  storage_permission: '记忆目录或数据库缺少读写权限，或文件系统为只读',
  unsafe_store: '记忆目录或数据库文件不符合安全要求',
  storage_unavailable: '记忆数据库无法正常读写',
};
export class StorageError extends Error {
  constructor(code) { super(descriptions[code]); this.code = code; }
}
const unavailable = () => new StorageError('storage_unavailable');
const unsafe = () => new StorageError('unsafe_store');

function profileDir(ctx) {
  // Direct ctx.profileContext access in a Cordis fiber throws without a required
  // injection. ctx.get is the optional-service API; don't require a profile to mount.
  let service;
  try { service = typeof ctx.get === 'function' ? ctx.get('profileContext') : ctx.profileContext; }
  catch { throw new StorageError('profile_unavailable'); }
  const dir = service === undefined ? process.env.DSH_PROFILE_DIR : service?.dir;
  if (typeof dir !== 'string' || !isAbsolute(dir)) throw new StorageError('profile_unavailable');
  return dir;
}
function privateRoot(profile) {
  let dir;
  try {
    dir = realpathSync(profile);
    if (!statSync(dir).isDirectory()) throw new StorageError('profile_unavailable');
  } catch (err) {
    if (['ENOENT','ENOTDIR'].includes(err.code)) throw new StorageError('profile_unavailable');
    throw err;
  }
  const root = join(dir, 'auto-memory');
  try { mkdirSync(root, {mode:0o700}); } catch (err) { if (err.code !== 'EEXIST') throw err; }
  const st = lstatSync(root);
  if (!st.isDirectory() || (process.getuid && (st.uid !== process.getuid() || (st.mode & 0o077)))) throw unsafe();
  return root;
}
function checkFile(file) {
  const st = lstatSync(file, {throwIfNoEntry:false});
  if (st && (!st.isFile() || st.nlink !== 1 || (process.getuid && st.uid !== process.getuid()))) throw unsafe();
  return st;
}
function probe(root) {
  // An exclusive, disposable main database, not a TEMP table or user note.
  // Reopen read-only after commit to verify persistence across connections.
  const path = join(root, `.probe-${randomUUID()}.sqlite`);
  const fd = openSync(path, 'wx', 0o600);
  try {
    closeSync(fd);
    const write = new DatabaseSync(path);
    try { write.exec('BEGIN IMMEDIATE; CREATE TABLE probe(v INTEGER); INSERT INTO probe VALUES(1); COMMIT'); }
    finally { write.close(); }
    const read = new DatabaseSync(path, {readOnly:true});
    try { if (read.prepare('SELECT v FROM probe').get()?.v !== 1) throw unavailable(); }
    finally { read.close(); }
  } finally { unlinkSync(path); }
}

export function createStorage(ctx, onProjectChange) {
  const failures = new Map();
  const getHealth = () => {
    const code = failures.get('init') ?? failures.values().next().value ?? 'ready';
    return { ready:code === 'ready', code };
  };
  function failure(slot, err) {
    const sqliteCode = err?.code === 'ERR_SQLITE_ERROR' ? err.errcode & 255 : 0;
    const denied = ['EACCES','EPERM','EROFS'].includes(err?.code) || [3,8,23].includes(sqliteCode);
    const e = err instanceof StorageError ? err : denied ? new StorageError('storage_permission') : unavailable();
    if (failures.get(slot) !== e.code) ctx.logger?.warn(`Auto-memory storage unavailable (${e.code}): ${e.message}。`);
    failures.set(slot, e.code);
    return e;
  }
  let profile;
  function preflight() {
    try { profile = profileDir(ctx); probe(privateRoot(profile)); failures.delete('init'); }
    catch (err) { throw failure('init', err); }
  }
  try { preflight(); } catch { /* Keep hooks installed, including explicit failure receipts. */ }
  function ensureReady() { if (failures.has('init')) preflight(); }
  function store(key, write, operation) {
    ensureReady();
    const slot = `${key}:${write ? 'write' : 'read'}`;
    let callbackError;
    try {
      if (!/^(?:system|(?:(?:session|workspace)-)?[0-9a-f]{64})$/u.test(key)) throw unsafe();
      const file = join(privateRoot(profile), `${key}.sqlite`);
      const st = checkFile(file);
      for (const suffix of ['-journal','-wal','-shm']) checkFile(file + suffix);
      if (!st && !write) { failures.delete(slot); return; }
      if (st) accessSync(file, constants.R_OK | (write ? constants.W_OK : 0));
      const db = new DatabaseSync(file, {readOnly:!write, timeout:1000});
      let value, changed=false;
      try {
        if (write) db.exec(`BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS notes (
          id INTEGER PRIMARY KEY, note_key TEXT UNIQUE NOT NULL, message_id TEXT NOT NULL,
          text TEXT NOT NULL, tags TEXT NOT NULL)`);
        if (write) { installForgetTracking(db); installDreamTracking(db); }
        // The existing Dream counter tracks note and protection changes, not
        // diagnostics, signal collection or ordinary read-side housekeeping.
        const counter=write && onProjectChange && key.length===64 && db.prepare('SELECT changes_since AS n FROM dream_state WHERE id=1');
        const before=counter && counter.get().n;
        try { value = operation(db); }
        catch (err) {
          // Quota, stale version, or rejected model input: roll back without
          // claiming a storage outage. SQLite itself uses ERR_SQLITE_ERROR.
          if (err?.code !== 'ERR_SQLITE_ERROR') callbackError = {err};
          throw err;
        }
        if(counter)changed=counter.get().n>before;
        if (write) db.exec('COMMIT');
      } finally { db.close(); }
      failures.delete(slot);
      if(changed)try { onProjectChange(key); } catch { /* A committed save must not fail on a scheduler error. */ }
      return value;
    } catch (err) {
      if (callbackError && Object.is(err, callbackError.err)) throw err;
      throw failure(slot, err);
    }
  }
  // Partition keys of existing project stores; the system Dream reads them as read-only references.
  function listKeys() {
    ensureReady();
    try { return readdirSync(privateRoot(profile)).map(f => /^([0-9a-f]{64})\.sqlite$/u.exec(f)?.[1]).filter(Boolean); }
    catch (err) { throw failure('list', err); }
  }
  return {store, getHealth, ensureReady, listKeys};
}
