import { createHash } from 'node:crypto';
import { constants as C, closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import { isSafe } from './engine.js';
import { isDreamSession } from './scopes.js';

const WINDOW = 96, MAX_ITEM = 4096, MAX_TOTAL = 24 * 1024, MAX_ITEMS = 24, MAX_FILES = 4;
// Metadata shown to the model before a read: only fixed vocabulary, no snippets.
const topics = '构建 测试 命名 界面 部署 依赖 数据库 版本 迁移 文档 格式 语言 插件 偏好 飞书 菜单 权限 规则 方案 会话 build test naming deploy schema migration documentation format plugin pnpm npm SQLite Markdown'.split(' ');
const sha = text => createHash('sha256').update(text).digest('hex');
const idOK = id => typeof id === 'string' && /^[\w.-]{1,128}$/u.test(id);
const privateLabel = /private|sensitive|confidential|personal|do not (?:share|store|remember)|私密|隐私|保密|机密|敏感|不要(?:保存|记住)|\.env\b|\.ssh\b/iu;
const safe = s => isSafe(s) && !privateLabel.test(s.normalize('NFKC'));
const main = s => s?.header && s.header.origin === undefined && !isDreamSession(s) && (s.header.delegationDepth ?? 0) === 0 &&
  idOK(s.id ?? s.header.id) && typeof s.header.cwd === 'string' && isAbsolute(s.header.cwd);
const owned = (s, e) => Number.isSafeInteger(e?.seq) && e.seq >= 0 && s.isOwnSeq?.(e.seq) === true;

// Admit inline identifiers for assistant evidence, never arbitrary code spans. Keep
// the original text (including Markdown) so a quote can be checked byte-for-byte.
const command = /\b(?:bash|sh|zsh|powershell|pwsh|cmd(?:\.exe)?|sudo|curl|wget|rm|chmod|chown|cat|echo|ls|cp|mv|ssh|scp|sed|awk|grep|git|printf|printenv|env|export|unset|touch|mkdir|tar|base64|kill|systemd-run|apt-get|cmake|cargo|docker|kubectl|python3?|node|npx|pip3?|apt|systemctl)\s+[-./~\w]|\b(?:make|go)\s+(?:run|test|build|install|clean|generate|mod)\b|\b(?:npm|pnpm|yarn)\s+(?:run|install|add|exec|build|test|start|remove|publish|dlx|--?\w+)\b|&&|\|\||(?:^|\s)\.\/\S|^(?:\t| {4})/imu;
export function isEvidenceText(kind, text) {
  if (typeof text !== 'string') return false;
  if (kind !== 'assistant') return safe(text);
  return !command.test(text.normalize('NFKC')) && safe(text.replace(/`([\p{L}\p{N}_][\p{L}\p{N}_.-]{0,30})`/gu,'$1'));
}

function assistantExcerpt(text, forReply = false) {
  // A confidentiality label applies to the entire answer; never rescue adjacent
  // lines of credentials or textual reasoning by filtering only their header.
  const normalized = text.normalize('NFKC');
  if (privateLabel.test(normalized) || /<\/?(?:think|reasoning|analysis|thought)\b|BEGIN [^\n]*KEY|password|secret|api[ _-]?key|credential|token|authorization|bearer|cookie|密码|口令|令牌|凭据|密钥/iu.test(normalized)) return;
  let fence, start = -1, end = 0, best = '', score = -1;
  const finish = () => {
    if (start < 0) return;
    const part = text.slice(start,end), rank = part.length + (/规则|约定|必须|默认|优先|一律|不得|\b(?:rule|must|always|default|prefer)\b/iu.test(part) ? MAX_ITEM : 0);
    if ((!forReply ? rank > score : !text.slice(end).trim()) && isEvidenceText('assistant',part)) { best = part; score = rank; }
    start = -1;
  };
  const admit = (offset,fragment) => {
    if (Buffer.byteLength(fragment)>MAX_ITEM || !isEvidenceText('assistant',fragment)) { finish(); return; }
    if (start >= 0 && Buffer.byteLength(text.slice(start,offset+fragment.length))>MAX_ITEM) finish();
    if (start < 0) start=offset;
    end=offset+fragment.length;
  };
  for (const match of text.matchAll(/[^\n]+/gu)) {
    const line=match[0].replace(/\r$/u,''), mark=/^\s*(`{3,}|~{3,})(.*)$/u.exec(line);
    if (mark && !fence) { finish(); fence = mark[1]; continue; }
    if (fence) { if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = null; continue; }
    if (!line.trim()) continue;
    if (Buffer.byteLength(line)<=MAX_ITEM) admit(match.index,line);
    else {
      // Check the complete line for code/commands first. Splitting must never
      // turn part of an unsafe command or token into apparent prose.
      if (line.length>16000 || !isEvidenceText('assistant',line)) { finish(); continue; }
      for (const piece of line.matchAll(/[^。！？.!?]+[。！？.!?]*|[。！？.!?]+/gu)) admit(match.index+piece.index,piece[0]);
    }
  }
  finish(); return best || undefined;
}

function textOf(m, role, kind, forReply=false) {
  if (!idOK(m?.id) || m.role !== role || m.source?.kind !== kind || m.source.principal !== undefined ||
      !Array.isArray(m.content) || !m.content.length || m.content.length > 32) return;
  let text = '';
  for (const block of m.content) {
    // Reasoning, tool arguments, images and provider replay state are never material.
    if (block?.type !== 'text') { if (role !== 'assistant') return; continue; }
    if (typeof block.text !== 'string' || block.text.length + text.length > (role === 'assistant' ? 65536 : MAX_ITEM)) return;
    text += (text ? '\n' : '') + block.text;
  }
  if (role === 'assistant') return assistantExcerpt(text,forReply);
  if (Buffer.byteLength(text) <= MAX_ITEM && safe(text)) return text;
}

function human(e) {
  return e?.type === 'user/message' && e.surfaceOp === 'append' && e.sourceEventSeqs === undefined && textOf(e.data, 'user', 'user');
}

// Accept only a typed producer AND its closed public output grammar, not generic
// shell stdout, search hits, read results, tool arguments, metadata or errors.
const toolGrammars = new Map([
  ['todo_write', /^Updated todo list: \d{1,3} pending, \d{1,3} in progress, \d{1,3} completed\.$/u],
  ['bash', /^(?:\d{1,4} (?:tests? )?(?:passed|failed|skipped)(?:, \d{1,4} (?:passed|failed|skipped))*\.?)(?:\n\[exit code: 0\])?$/iu],
]);

/** Feed only committed `session/event` notifications. No history reads or FS I/O. */
function observe(observed, session, e) {
  if (!main(session) || !owned(session, e)) return;
  let state = observed.get(session);
  if (!state) observed.set(session, state = { rows: new Map(), latest: -1 });
  if (e.seq <= state.latest) return;
  state.latest = e.seq;
  for (const seq of state.rows.keys()) if (seq <= e.seq - WINDOW) state.rows.delete(seq);
  if (e.surfaceOp && e.surfaceOp !== 'append') { state.rows.clear(); return; }
  const d = e.data, m = d?.message;
  let kind, text;
  if (e.type === 'tool/call' && e.sourceEventSeqs === undefined && toolGrammars.has(d?.name) && idOK(d.callId)) {
    state.rows.set(e.seq, { call: d.name, id: d.callId, turn: d.turn, step: d.step }); return;
  }
  if (e.surfaceOp !== 'append') return;
  if (e.type === 'user/message') {
    kind = 'user'; text = human(e);
    // An unsafe real human message is still a file-authorization boundary.
    if (!text && e.sourceEventSeqs === undefined && d?.role === 'user' && d.source?.kind === 'user' && d.source.principal === undefined)
      state.rows.set(e.seq, { boundary: true });
  } else if (e.type === 'assistant/message' && e.sourceEventSeqs === undefined) {
    if(d?.interrupted){state.rows.set(e.seq,{assistantBoundary:true});return;}
    kind = 'assistant'; text = textOf(m, 'assistant', 'model');
    // An ineligible last answer must not silently retarget ‘the last reply’ to
    // an older eligible answer. Record the boundary, never its rejected text.
    if (!text && m?.role === 'assistant' && m.source?.kind === 'model' && m.source.principal === undefined && Array.isArray(m.content) && m.content.some(b=>b?.type==='text')) state.rows.set(e.seq,{assistantBoundary:true});
  } else if (e.type === 'tool/result' && !m?.isError && !d?.error && e.sourceEventSeqs?.length === 1) {
    const call = state.rows.get(e.sourceEventSeqs[0]);
    if (!call?.call || call.id !== m?.toolCallId || call.id !== m.source?.callId || call.turn !== d.turn || call.step !== d.step) return;
    kind = 'tool'; text = textOf(m, 'tool', 'tool');
    if (!text || !toolGrammars.get(call.call).test(text)) return;
  }
  if (text) state.rows.set(e.seq, { kind, text, ...(kind==='assistant' && {reply:textOf(m,'assistant','model',true)}) });
}

// Replay persisted events through exactly the same public-text and tool provenance filters.
export function createPersistedEvidenceProjector(session) {
  const state = new WeakMap();
  return event => {
    observe(state, session, event);
    return state.get(session)?.rows.get(event.seq);
  };
}
export {human as directEvidenceText, main as isMainEvidenceSession};

// No arbitrary-path read API. Only exact @mentions in an eligible human task;
// plain text/project documentation only. No absolute, dot, hidden, config,
// private, generated, device or escape components; never list a directory.
function pathsIn(text) {
  const paths = [];
  for (const m of text.matchAll(/(?:^|\s)@(?:"([^"\n]{1,180})"|([^\s"@]+))(?=$|\s)/gu)) {
    const p = m[1] ?? m[2].replace(/[。，；！？,;!?]$/u, ''), parts = p.split('/');
    if (p.length > 180 || parts.length > 8 || !/\.(?:md|rst|txt)$/iu.test(p) ||
        !parts.every(s => /^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,70}$/u.test(s) && !s.endsWith('.') && !s.endsWith(' ')) ||
        /private|personal|confidential|sensitive|credential|passwd|password|secret|vault|backup|cookie|token|(?:^|[ /._-])(?:auth|env|config|keys?|id_rsa|id_ed25519|node_modules|cache|logs?)(?:$|[ /._-])|(?:^|\/)(?:dist|build)\/|私密|隐私|备份|机密|凭据|密钥/iu.test(p)) continue;
    paths.push(p); if (paths.length === MAX_FILES) break;
  }
  return paths;
}

function projectText(root, path) {
  // Node has no portable openat. Linux proc-fd traversal pins each directory
  // while opening the next component with NOFOLLOW. Else omit file evidence.
  if (process.platform !== 'linux' || root !== resolve(root) || root === '/' || root === homedir() ||
      root.length > 2048 || root.split('/').length > 48 || /\/(?:\.|etc(?:\/|$)|proc(?:\/|$)|sys(?:\/|$)|dev(?:\/|$))/u.test(root)) return;
  const dir = C.O_RDONLY | C.O_NOFOLLOW | C.O_DIRECTORY;
  const fds = [];
  try {
    let fd = openSync('/', dir); fds.push(fd);
    const parts = [...root.slice(1).split('/'), ...path.split('/')], leaf = parts.pop();
    for (const part of parts) { fd = openSync(`/proc/self/fd/${fd}/${part}`, dir); fds.push(fd); }
    const target = `/proc/self/fd/${fd}/${leaf}`;
    // Pin the leaf without opening a possible FIFO/device, then open only that inode.
    const O_PATH = 0o10000000; // Linux UAPI; not exported by node:fs.
    fd = openSync(target, O_PATH | C.O_NOFOLLOW); fds.push(fd);
    const st = fstatSync(fd, { bigint: true });
    if (!st.isFile() || st.nlink !== 1n || !(st.mode & 0o004n) || st.size <= 0n || st.size > BigInt(MAX_ITEM)) return;
    fd = openSync(`/proc/self/fd/${fd}`, C.O_RDONLY | C.O_NONBLOCK); fds.push(fd);
    const buf = Buffer.alloc(Number(st.size) + 1);
    const n = readSync(fd, buf, 0, buf.length, 0), after = fstatSync(fd, { bigint: true });
    if (n !== Number(st.size) || after.size !== st.size || after.ctimeNs !== st.ctimeNs) return;
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf.subarray(0, n));
    if (safe(text)) return text;
  } catch { /* Missing, inaccessible, non-text, changed or unsafe: no material. */ }
  finally { for (const fd of fds.reverse()) closeSync(fd); }
}

/** Construct synchronously at a live native human trigger. list() returns metadata
 * only; read() accepts a catalog handle, never a path or caller-supplied query.
 * files:false disables host file evidence (e.g. non-local or restricted workspaces).
 */
function build(observed, { session, trigger, files = true } = {}) {
  const items = new Map(), catalog = [], seen = new Set();
  let bytes = 0, attempts = 0, latestAssistantSeq = null;
  function add(seq, kind, text, path) {
    if (!text || items.size >= MAX_ITEMS) return;
    const n = Buffer.byteLength(text); if (bytes + n > MAX_TOTAL) return;
    const source = Object.freeze({ sessionId: session.id ?? session.header.id, seq, kind, sha256: sha(text), ...(path ? { path } : {}) });
    const haystack = text.toLowerCase();
    const hint = topics.filter(word => haystack.includes(word.toLowerCase())).slice(0, 5).join(' · ');
    const entry = Object.freeze({ id: `e${items.size + 1}`, kind, source, hint });
    items.set(entry.id, Object.freeze({ ...entry, text })); catalog.push(entry); bytes += n;
  }
  function filesFor(seq, text) {
    const paths = pathsIn(text);
    for (const path of paths) {
      if (!files || seen.has(path) || attempts >= MAX_FILES || items.size >= MAX_ITEMS || bytes >= MAX_TOTAL) continue;
      seen.add(path); attempts++;
      add(seq, 'file', projectText(session.header.cwd, path), path);
    }
    return /(?:^|\s)@/u.test(text); // Even a denied mention closes the preceding task's grant.
  }
  if (main(session) && owned(session, trigger)) {
    const text = human(trigger);
    if (text) {
      const start = trigger.seq;
      add(start, 'user', text);
      let fileScopeDone = filesFor(start, text);
      const rows = observed.get(session)?.rows;
      // Only the trigger or its immediately preceding human task grants file access;
      // assistant/tool strings (including embedded @paths) never grant it.
      for (let seq = start - 1; rows && seq >= Math.max(0, start - WINDOW + 1) && items.size < MAX_ITEMS; seq--) {
        const row = rows.get(seq); if (!row) continue;
        if (latestAssistantSeq===null && (row.kind==='assistant' || row.assistantBoundary)) latestAssistantSeq=seq;
        if (row.kind) add(seq, row.kind, row.text);
        if (!fileScopeDone && row.kind === 'user') filesFor(seq, row.text);
        if (row.kind === 'user' || row.boundary) fileScopeDone = true;
      }
    }
  }
  Object.freeze(catalog);
  return Object.freeze({ latestAssistantSeq, list: () => catalog, read: id => items.get(id) ?? null });
}

/** Prefer one collector per Host registration. Disposal does not affect another profile. */
export function createEvidenceCollector() {
  let state = new WeakMap();
  return Object.freeze({
    observeEvidence: (session, event) => observe(state, session, event),
    buildEvidence: options => build(state, options),
    captureEvidence: ({session,trigger}) => {
      // Admission runs on every native input. Pin references, not a rebuilt and
      // rehashed catalog. Never retain raw events, tool arguments or file grants.
      const text = main(session) && owned(session,trigger) && human(trigger);
      const seq = trigger?.seq, rows = new Map();
      let bytes = text ? Buffer.byteLength(text) : 0, hasAssistant = false, latestAssistantSeq = null;
      const observed = state.get(session)?.rows;
      for (let n = seq - 1; text && observed && n >= Math.max(0,seq-WINDOW+1) && rows.size < MAX_ITEMS-1; --n) {
        const r = observed.get(n);
        if (latestAssistantSeq===null && (r?.kind==='assistant' || r?.assistantBoundary)) latestAssistantSeq=n;
        if (!r?.kind || bytes + Buffer.byteLength(r.text) > MAX_TOTAL) continue;
        rows.set(n,r); bytes += Buffer.byteLength(r.text); hasAssistant ||= r.kind === 'assistant';
      }
      const fixed = new WeakMap([[session,{rows}]]);
      const event = text ? {seq,type:'user/message',surfaceOp:'append',data:{id:trigger.data.id,role:'user',source:{kind:'user'},content:[{type:'text',text}]}} : null;
      let catalog;
      const get = () => catalog ??= build(fixed,{session,trigger:event,files:false});
      return Object.freeze({hasAssistant,latestAssistantSeq,list:()=>get().list(),read:id=>get().read(id)});
    },
    forgetEvidence: session => state.delete(session),
    // The admitted assistant excerpt the human is replying to; an ineligible
    // newer answer yields nothing instead of an older, unrelated one.
    latestAssistant: (session, beforeSeq) => {
      const rows = state.get(session)?.rows;
      if (!rows || !Number.isSafeInteger(beforeSeq)) return;
      for (let n = beforeSeq - 1; n >= Math.max(0, beforeSeq - WINDOW + 1); n--) {
        const r = rows.get(n);
        if (r?.assistantBoundary || r?.boundary || r?.kind==='user') return;
        if (r?.kind === 'assistant') return r.reply;
      }
    },
    clearEvidence: () => { state = new WeakMap(); },
  });
}
export const { observeEvidence, buildEvidence, forgetEvidence } = createEvidenceCollector();
