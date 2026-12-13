import { createHash, randomBytes } from 'node:crypto';
import { applyCurated, normalize } from '../curated-store.js';
import { snapshot } from '../dream-store.js';
import { isSafe } from '../engine.js';
import { isEvidenceText } from '../evidence.js';
import { memory } from '../proposal.js';

const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const digest = value => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(16).toString('hex');
const stale = { error: '项目关联或记忆已变化，请刷新后重试。' };
const safe = text => isSafe(text) && isEvidenceText('assistant', text) &&
  !/[\\/]|<\/?(?:think|reasoning|analysis|thought)\b/iu.test(text.normalize('NFKC'));
const preference = /偏好|习惯|优先|默认|约定|一律|总是|喜欢|\b(?:prefers?|preferred|preferences?|conventions?|defaults?|always)\b/iu;
const schema = `CREATE TABLE IF NOT EXISTS memory_workspaces (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, normalized TEXT NOT NULL UNIQUE);
  CREATE TABLE IF NOT EXISTS memory_memberships (
  project TEXT PRIMARY KEY, workspace TEXT NOT NULL, revision TEXT NOT NULL);`;

function membership(db, project) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='memory_memberships'").get()) return;
  const row = db.prepare(`SELECT workspace, revision FROM memory_memberships m
    JOIN memory_workspaces w ON w.id=m.workspace WHERE project=?`).get(project);
  if (row && hex(row.workspace)) return row;
}

function profile(notes) {
  const topics = new Map();
  for (const note of notes) {
    for (const tag of new Set(note.tags)) {
      if (!topics.has(tag)) topics.set(tag, { tag, count: 0, evidence: [] });
      const topic = topics.get(tag);
      topic.count++;
      if (topic.evidence.length < 3) topic.evidence.push({ id: note.id, version: note.version, text: note.text });
    }
  }
  return { total: notes.length, topics: [...topics.values()].sort((a,b) => b.count - a.count).slice(0,12) };
}

export function createFeature({ store, features }) {
  function keyFor(project) {
    if (!hex(project)) return;
    try {
      const link = store('system', false, db => membership(db, project));
      if (link) return `workspace-${link.workspace}`;
    } catch { /* Storage records its own health failure. Do not infer a fallback workspace. */ }
  }

  function readNotes(project) {
    return store(project, false, db => snapshot(db, { write: false }).reverse().filter(n =>
      memory(n) && safe(n.text) && n.tags.every(safe) && features.library.visible(db, n))) ?? [];
  }

  // Only look up members of this exact workspace, never enumerate stores or inspect directories.
  function candidates(db, project, link) {
    const members = db.prepare(`SELECT project, revision FROM memory_memberships WHERE workspace=?
      ORDER BY project=? DESC, project`).all(link.workspace, project);
    const groups = new Map();
    for (const member of members) {
      if (!hex(member.project)) continue;
      for (const { text, tags, id, version } of readNotes(member.project)) {
        if (!preference.test([text,...tags].join(' ')) || text.slice(0,240).trim().length < 4) continue;
        const key = normalize(text);
        if (!key) continue;
        if (member.project === project && !groups.has(key)) groups.set(key, new Map());
        const group = groups.get(key);
        if (group && !group.has(member.project)) group.set(member.project, { ...member, id, version, text });
      }
    }
    return [...groups.values()].filter(group => group.size >= 2).map(group => {
      const refs = [...group.values()];
      return { id: digest(JSON.stringify([link.workspace, refs])), text: refs[0].text, refs };
    }).sort((a,b) => b.refs.length - a.refs.length);
  }

  function suggest(db, project, revision) {
    const link = membership(db, project);
    if (!link || revision !== link.revision) return stale;
    const existing = store(`workspace-${link.workspace}`, false, target =>
      new Set(snapshot(target, { write: false }).map(n => normalize(n.text))));
    const suggestions = candidates(db, project, link).filter(c => !existing?.has(normalize(c.text))).slice(0,20)
      .map(({ id, text, refs }) => ({ id, text, evidence: refs.map(r => ({
        project: r.project.slice(0,12), id: r.id, version: r.version, text: r.text,
      })) }));
    return { suggestions };
  }

  function promote(db, project, input) {
    const link = membership(db, project);
    if (!link || !hex(input.id) || input.confirm !== true) return stale;
    const item = candidates(db, project, link).find(c => c.id === input.id);
    if (!item) return stale;
    // Local derived evidence, not user quotations or session events. Keep only memory references.
    const sources = item.refs.slice(0,4).map(r => ({
      kind: 'tool', sessionId: `derived:workspace:${r.project.slice(0,12)}:${r.id}`, seq: r.version,
      sha256: digest(r.text), quote: r.text.slice(0,240),
    }));
    return store(`workspace-${link.workspace}`, true, target => {
      if (target.prepare('SELECT COUNT(*) AS n FROM notes').get().n >= 512)
        return { error: '工作区记忆已满，请先整理。' };
      if (target.prepare('SELECT text FROM notes').all().some(n => normalize(n.text) === normalize(item.text))) return stale;
      const requestId = `workspace-promotion:${token()}`;
      return applyCurated(target, { action: 'save', requestId, messageId: requestId,
        text: item.text, tags: ['workspace', 'preference'], sources });
    });
  }

  async function handle(action, input, { keys }) {
    const project = keys.project;
    if (!hex(project)) return { error: '当前项目不可用。' };
    if (action === 'overview') {
      const catalog = store('system', false, db => {
        const link = membership(db, project);
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='memory_workspaces'").get()) return;
        const spaces = db.prepare(`SELECT w.id, w.name, count(m.project) AS members FROM memory_workspaces w
          LEFT JOIN memory_memberships m ON m.workspace=w.id GROUP BY w.id ORDER BY w.name`).all()
          .filter(w => hex(w.id) && safe(w.name));
        return { spaces, link };
      });
      return { project: project.slice(0,12), profile: profile(readNotes(project)), spaces: [], ...catalog };
    }
    if (action === 'suggest') return store('system', false, db => suggest(db, project, input.revision)) ?? stale;
    if (!['create','link','unlink','promote'].includes(action)) return { error: '不支持的工作区操作。' };
    return store('system', true, db => {
      db.exec(schema);
      if (action === 'promote') return promote(db, project, input);
      if (action === 'create') {
        const name = typeof input.name === 'string' ? input.name.trim() : '';
        if (!name || name.length > 64 || /\p{Cc}/u.test(name) || !safe(name) || !normalize(name))
          return { error: '请输入安全的工作区名称（1–64 字，不含路径）。' };
        const id = randomBytes(32).toString('hex');
        const added = db.prepare('INSERT OR IGNORE INTO memory_workspaces VALUES(?,?,?)').run(id, name, normalize(name));
        return added.changes ? { id } : { error: '工作区名称已存在。' };
      }
      const link = membership(db, project);
      if (action === 'unlink') {
        if (!link || input.revision !== link.revision) return stale;
        db.prepare('DELETE FROM memory_memberships WHERE project=?').run(project);
      } else {
        if (link || !hex(input.id) || !db.prepare('SELECT 1 FROM memory_workspaces WHERE id=?').get(input.id)) return stale;
        if (db.prepare('SELECT count(*) AS n FROM memory_memberships WHERE workspace=?').get(input.id).n >= 24)
          return { error: '此工作区已关联 24 个项目。' };
        db.prepare('INSERT INTO memory_memberships VALUES(?,?,?)').run(project, input.id, token());
      }
      return { ok: true };
    });
  }
  return { handle, keyFor };
}
