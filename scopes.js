import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';

const hash = value => createHash('sha256').update(value).digest('hex');

// Sessions of the Dream preset curate memory; they never feed, recall or restore it.
export const DREAM_PRESET = 'auto-memory-dreamer';
// A creation header names the preset a session STARTED with. A preset chosen in the
// UI on a blank session is recorded as a session event instead and never reaches the
// header, so the Dream host entry (which can read that record) marks such sessions
// here: scopeKeys itself has no service access.
const dreamMarks = new WeakMap();
export const markDreamSession = (session, dream) => { if (session) dreamMarks.set(session, dream === true); };
export const isDreamSession = session => dreamMarks.has(session) ? dreamMarks.get(session) : session?.header?.agentPreset === DREAM_PRESET;

/** The project partition key of a directory: the hash of its real path. */
export function projectKey(dir) {
  if (typeof dir !== 'string' || !isAbsolute(dir)) return;
  try { return hash(realpathSync(dir)); } catch { return; }
}

// The host opens all three files under the *current profile's* private root.
// Never use an id/path supplied by a model. In particular, a normal fork's
// parentSession is not its id and a later working_directory is not its cwd.
export function scopeKeys(session) {
  const h = session?.header;
  if (!h || h.origin !== undefined || (h.delegationDepth ?? 0) !== 0 || isDreamSession(session) ||
      typeof h.cwd !== 'string' || !isAbsolute(h.cwd)) return;
  const project = projectKey(h.cwd);
  if (!project) return;
  const id = session.id;
  const hasId = typeof id === 'string' && !!id.trim();
  return {session: hasId ? `session-${hash(id)}` : undefined, project, system: hasId ? 'system' : undefined};
}
