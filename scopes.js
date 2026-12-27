import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { basename, isAbsolute } from 'node:path';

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

// A project remains a physical directory, not the union of the workspace's
// resources. Only a unique main directory can safely launch via workspaceId.
export function workspaceProjects(registry) {
  const projects = new Map();
  const environments = registry?.environments;
  for (const w of registry?.list?.() ?? []) {
    try {
      const main = environments ? environments.mainDirectory(w.defaultEnvironmentId) : w.path;
      const resources = environments?.get?.(w.defaultEnvironmentId)?.resources ?? [];
      const directories = new Set([main, ...resources.filter(r => r.kind === 'dir').map(r => r.path)]);
      for (const cwd of directories) {
        const key = projectKey(cwd);
        if (!key) continue;
        if (projects.has(key)) {
          projects.set(key, { key, cwd, title: basename(cwd) });
        } else {
          const primary = main === cwd;
          projects.set(key, { key, cwd, title: primary ? String(w.title ?? '') : basename(cwd),
            ...(primary && environments && w.id ? {workspaceId:w.id} : {}) });
        }
      }
    } catch { /* A removed environment must not hide the remaining projects. */ }
  }
  return [...projects.values()];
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
