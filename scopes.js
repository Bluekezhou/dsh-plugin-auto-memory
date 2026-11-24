import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';

const hash = value => createHash('sha256').update(value).digest('hex');

// The host opens all three files under the *current profile's* private root.
// Never use an id/path supplied by a model. In particular, a normal fork's
// parentSession is not its id and a later working_directory is not its cwd.
export function scopeKeys(session) {
  const h = session?.header;
  if (!h || h.origin !== undefined || (h.delegationDepth ?? 0) !== 0 ||
      typeof h.cwd !== 'string' || !isAbsolute(h.cwd)) return;
  let project;
  try { project = hash(realpathSync(h.cwd)); } catch { return; }
  const id = session.id;
  const hasId = typeof id === 'string' && !!id.trim();
  return {session: hasId ? `session-${hash(id)}` : undefined, project, system: hasId ? 'system' : undefined};
}
