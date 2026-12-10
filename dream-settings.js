// Dream settings share the plugin's credentials record, so one owner write changes
// them atomically and they survive restarts. Pure: no host access.

export const DREAM_DEFAULTS = Object.freeze({ enabled: false, minHours: 24, minSessions: 5, cadence: 'weekly', confirm: { project: false, system: true }, snoozeUntil: 0 });
export const CADENCES = Object.freeze(['weekly', 'daily', 'off']);
export const KEY_PATTERN = /^(?:system|[0-9a-f]{64})$/u;
const intIn = (v, lo, hi) => Number.isSafeInteger(v) && v >= lo && v <= hi;
const record = value => value && typeof value === 'object' && !Array.isArray(value);

/** Split a stored credentials record into public settings and the task registry. */
export function readDream(saved) {
  const raw = record(saved?.payload?.DREAM) ? saved.payload.DREAM : {};
  const confirm = record(raw.confirm) ? raw.confirm : {};
  const config = {
    // Off until the owner turns it on: an enabled Dream spends model calls and changes project memories.
    enabled: raw.enabled === true,
    minHours: intIn(raw.minHours, 6, 168) ? raw.minHours : DREAM_DEFAULTS.minHours,
    minSessions: intIn(raw.minSessions, 1, 50) ? raw.minSessions : DREAM_DEFAULTS.minSessions,
    cadence: CADENCES.includes(raw.cadence) ? raw.cadence : DREAM_DEFAULTS.cadence,
    confirm: { project: confirm.project === true, system: confirm.system !== false },
    snoozeUntil: intIn(raw.snoozeUntil, 0, Number.MAX_SAFE_INTEGER) ? raw.snoozeUntil : 0,
  };
  const tasks = {};
  for (const [key, t] of Object.entries(record(raw.tasks) ? raw.tasks : {}))
    if (KEY_PATTERN.test(key) && t && typeof t.id === 'string' && t.id.length > 0 && t.id.length <= 128)
      tasks[key] = { id: t.id, scope: t.scope === 'system' ? 'system' : 'project', title: typeof t.title === 'string' ? t.title.slice(0, 120) : '',
        ...(typeof t.cwd === 'string' && t.cwd.length <= 4096 && { cwd: t.cwd }), ...(t.removed === true && { removed: true }) };
  return { config, tasks };
}

/** Validate one settings update as a whole; unknown or malformed fields reject it. */
export function parseDreamUpdate(input) {
  const fields = ['enabled', 'minHours', 'minSessions', 'cadence', 'confirmProject', 'confirmSystem'];
  if (!record(input) || Object.keys(input).some(k => !fields.includes(k))) return null;
  const out = {};
  if ('enabled' in input) { if (typeof input.enabled !== 'boolean') return null; out.enabled = input.enabled; }
  if ('minHours' in input) { if (!intIn(input.minHours, 6, 168)) return null; out.minHours = input.minHours; }
  if ('minSessions' in input) { if (!intIn(input.minSessions, 1, 50)) return null; out.minSessions = input.minSessions; }
  if ('cadence' in input) { if (!CADENCES.includes(input.cadence)) return null; out.cadence = input.cadence; }
  if ('confirmProject' in input) { if (typeof input.confirmProject !== 'boolean') return null; out.confirmProject = input.confirmProject; }
  if ('confirmSystem' in input) { if (typeof input.confirmSystem !== 'boolean') return null; out.confirmSystem = input.confirmSystem; }
  return Object.keys(out).length ? out : null;
}

/** Apply a validated update to a config. */
export function withDreamUpdate(config, update) {
  return { ...config, ...Object.fromEntries(Object.entries(update).filter(([k]) => !k.startsWith('confirm'))),
    confirm: { project: 'confirmProject' in update ? update.confirmProject : config.confirm.project, system: 'confirmSystem' in update ? update.confirmSystem : config.confirm.system } };
}
