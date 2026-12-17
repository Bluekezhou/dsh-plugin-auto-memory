import { createHash } from 'node:crypto';

const kinds = ['intent', 'recall', 'maintain', 'dream', 'reflection'];
const routes = ['maintain'];
const modes = ['standard', 'explicit', 'local', 'paused'];
const fields = (keys, value) => Object.fromEntries(keys.map(k => [k, value]));
const exact = (o, keys) => o && typeof o === 'object' && !Array.isArray(o) &&
  Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o, k));
const natural = n => Number.isSafeInteger(n) && n >= 0;
const identifier = s => typeof s === 'string' && /^[\p{L}\p{N}_][\p{L}\p{N}_.:/@+-]{0,159}$/u.test(s) && !s.includes('://') && !/^sk-/iu.test(s);
function validSettings(s) {
  return exact(s, ['mode', 'limits', 'models', 'dreamBudget', 'adaptive']) && modes.includes(s.mode) &&
    exact(s.limits, ['total', ...kinds]) && Object.values(s.limits).every(n => n === null || natural(n)) &&
    exact(s.models, routes) && Object.values(s.models).every(m => m === null ||
      (exact(m, ['provider', 'model']) && identifier(m.provider) && identifier(m.model))) &&
    natural(s.dreamBudget) && s.dreamBudget >= 1 && s.dreamBudget <= 12 && typeof s.adaptive === 'boolean';
}
function initial() {
  return { revision: 0, settings: { mode: 'standard', limits: fields(['total', ...kinds], null),
    models: fields(routes, null), dreamBudget: 12, adaptive: false } };
}
function sessionKey(session) {
  if (typeof session?.id !== 'string' || !session.id.trim()) throw Error('Invalid session');
  return createHash('sha256').update(session.id).digest('hex');
}

// Absence is compatible with stores predating policy. Never reinterpret an
// unreadable row or partially initialized schema as permission to resume.
function initialized(db) {
  const { n } = db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('memory_policy','memory_daily')").get();
  if (n === 1) throw Error('Incomplete policy');
  return n === 2;
}
function read(db, key) {
  if (!initialized(db)) return { ...initial(), override: null };
  // Read both halves in one snapshot, including across separate Host processes.
  const { value, override } = db.prepare(`SELECT p.value, s.value AS override FROM memory_policy p
    LEFT JOIN memory_policy s ON s.id=? WHERE p.id='profile'`).get(key ?? null);
  const { revision, settings } = JSON.parse(value);
  if (!natural(revision) || !validSettings(settings)) throw Error('Invalid policy');
  if (override !== null && !modes.includes(override)) throw Error('Invalid override');
  return { revision, settings, override };
}
function initialize(db) {
  if (initialized(db)) return;
  db.exec('CREATE TABLE memory_policy(id TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE memory_daily(day TEXT PRIMARY KEY, counts TEXT NOT NULL)');
  db.prepare("INSERT INTO memory_policy VALUES ('profile',?)").run(JSON.stringify(initial()));
}
function usage(db, day) {
  const row = db?.prepare('SELECT counts FROM memory_daily WHERE day=?').get(day);
  const counts = row ? JSON.parse(row.counts) : fields(kinds, 0);
  if (!exact(counts, kinds) || !Object.values(counts).every(natural)) throw Error('Invalid usage');
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  if (!natural(total)) throw Error('Invalid total');
  return { day, counts, total };
}

const projectId = key => typeof key==='string' && /^[a-f0-9]{64}$/u.test(key);
function projectUsage(db,key,day) {
  if(!projectId(key))return {};
  const row=db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='memory_project_budget'").get() &&
    db.prepare('SELECT cap,day,used FROM memory_project_budget WHERE project=?').get(key);
  if(row && (!(row.cap===null || natural(row.cap)) || !natural(row.used)))throw Error('Invalid project budget');
  return {projectLimit:row?.cap??null,projectUsed:row?.day===day?row.used:0};
}
function writeProject(db,key,day,limit,used) {
  db.exec('CREATE TABLE IF NOT EXISTS memory_project_budget(project TEXT PRIMARY KEY, day TEXT NOT NULL, cap INTEGER, used INTEGER NOT NULL)');
  db.prepare('INSERT OR REPLACE INTO memory_project_budget VALUES(?,?,?,?)').run(key,day,limit,used);
}
function available(limits,usage,kind,project) {
  return usage.total < (limits.total??Number.MAX_SAFE_INTEGER) && usage.counts[kind] < (limits[kind]??Number.MAX_SAFE_INTEGER) &&
    (project.projectUsed??0) < (project.projectLimit??Number.MAX_SAFE_INTEGER);
}

export function createFeature({ store, now }) {
  const today = () => new Date(now()).toISOString().slice(0, 10);
  function lookup(fallback, fn, session) {
    try {
      const key = session === undefined ? undefined : sessionKey(session);
      const state = store('system', false, db => read(db, key)) ?? initial();
      return fn(state.settings, state.override);
    } catch { return fallback; }
  }
  function reserve(kind,project) {
    if (!kinds.includes(kind)) return false;
    try {
      // store holds BEGIN IMMEDIATE until after the counter update commits.
      return store('system', true, db => {
        initialize(db);
        const { limits } = read(db).settings;
        const stats=usage(db,today()), {day,counts}=stats;
        const local=projectUsage(db,project,day);
        if(!available(limits,stats,kind,local))return false;
        if(projectId(project))writeProject(db,project,day,local.projectLimit,local.projectUsed+1);
        counts[kind]++;
        db.prepare('INSERT OR REPLACE INTO memory_daily VALUES (?,?)').run(day, JSON.stringify(counts));
        db.prepare("DELETE FROM memory_daily WHERE day < date(?, '-30 days')").run(day);
        return true;
      }) === true;
    } catch { return false; }
  }
  function remaining(kind,project) {
    if(!kinds.includes(kind))return false;
    try {
      const day=today();
      return store('system',false,db=>!initialized(db)||available(read(db).settings.limits,usage(db,day),kind,projectUsage(db,project,day)))??true;
    } catch { return false; }
  }
  async function handle(action, input, { session,keys }) {
    const key = sessionKey(session);
    const project=keys?.project;
    if (action === 'get') {
      const day = today();
      const empty = () => ({ ...initial(), override: null, ...usage(null, day),...projectUsage(null,project,day) });
      return store('system', false, db => {
        if (!initialized(db)) return empty();
        return { ...read(db, key), ...usage(db, day),...projectUsage(db,project,day) };
      }) ?? empty();
    }
    if (action !== 'save' || !natural(input?.revision) || !validSettings(input.settings) ||
        (input.projectLimit!==undefined && (!projectId(project) || !(input.projectLimit===null || natural(input.projectLimit)))) ||
        !(input.override === null || modes.includes(input.override))) return { error: '请检查策略、模型标识和限额。' };
    return store('system', true, db => {
      initialize(db);
      const current = read(db, key);
      if (input.revision !== current.revision) return { error: '策略已在其他窗口更改，请重新加载。' };
      const revision = current.revision + 1;
      if (!natural(revision)) throw Error('Invalid revision');
      const { settings, override } = input;
      db.prepare("UPDATE memory_policy SET value=? WHERE id='profile'").run(JSON.stringify({ revision, settings }));
      if (override === null) db.prepare('DELETE FROM memory_policy WHERE id=?').run(key);
      else db.prepare('INSERT OR REPLACE INTO memory_policy VALUES (?,?)').run(key, override);
      const day=today(), local=projectUsage(db,project,day);
      if(input.projectLimit!==undefined && input.projectLimit!==local.projectLimit){
        writeProject(db,project,day,input.projectLimit,local.projectUsed);
        local.projectLimit=input.projectLimit;
      }
      return { revision, settings, override, ...usage(db, day),...local };
    });
  }
  return {
    handle, reserve, remaining,
    mode: session => lookup('paused', (s, override) => override ?? s.mode, session),
    model: kind => routes.includes(kind) ? lookup(undefined, s => s.models[kind] ?? undefined) : undefined,
    dreamBudget: () => lookup(0, s => s.dreamBudget),
    shouldDream: state => lookup(false, s => {
      if (!s.adaptive) return true;
      if (!natural(state.active) || !natural(state.changesSince)) return false;
      if (state.lastDreamAt === null || state.morePending || ['failed', 'incomplete', 'all-dropped'].includes(state.lastStatus)) return true;
      // Batch small edits in large collections, but never defer them indefinitely.
      return state.changesSince >= Math.min(10, Math.ceil(state.active / 10)) ||
        (state.changesSince > 0 && natural(state.lastDreamAt) && now() - state.lastDreamAt >= 7 * 86400000);
    }),
  };
}
