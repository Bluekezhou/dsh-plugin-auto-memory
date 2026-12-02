import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { buildEvidence, observeEvidence, createEvidenceCollector } from './evidence.js';

const msg = (role, text, kind = role) => ({ role, id: 'msg-1', source: { kind }, content: [{ type: 'text', text }] });
const user = (seq, text) => ({ seq, type: 'user/message', surfaceOp: 'append', data: msg('user', text) });
const assistant = (seq, text) => ({ seq, type: 'assistant/message', surfaceOp: 'append', data: { message: msg('assistant', text, 'model') } });
const s = (cwd = tmpdir()) => ({ id: 'main-1', header: { cwd }, isOwnSeq: seq => seq >= 0 });
const rows = e => e.list().map(({ id }) => e.read(id));
const texts = e => rows(e).map(({ text }) => text);

function publicText(path, data) { writeFileSync(path, data); chmodSync(path, 0o644); }
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-evidence-'));
  const workspace = join(root, 'project'); mkdirSync(workspace);
  t.after(() => { assert.equal(dirname(root), tmpdir()); assert.match(root.split('/').at(-1), /^dsh-evidence-/); rmSync(root, { recursive: true, force: true }); });
  return { root, workspace, session: s(workspace) };
}

test('bounded own-session native text, through the triggering event only; no reasoning or raw history access', () => {
  const session = { ...s(), isOwnSeq: n => n >= 2, get events() { throw Error('history'); } };
  const other = s(); observeEvidence(other, user(1, 'Different main session.'));
  const a = assistant(3, 'Use pnpm for builds.');
  a.data.message.content.push({ type: 'reasoning', text: 'internal' }, { type: 'tool-call', arguments: 'private' });
  const trigger = user(12, '请记住部署的默认语言是中文。');
  const remote = user(6, 'Remote'); remote.data.source.principal = 'remote';
  for (const e of [user(0, 'Inherited'), user(2, 'Testing uses SQLite.'), a,
    { ...user(4, 'Retry'), sourceEventSeqs: [2] }, { ...assistant(5, 'Partial'), data: { ...a.data, interrupted: true } }, remote,
    { ...user(7, 'Injected'), data: msg('user', 'Injected', 'auto-memory') },
    { ...assistant(8, 'Not model'), data: { message: msg('assistant', 'Injected', 'plugin') } },
    user(9, 'Confidential meeting notes.'), user(10, 'api_key: sample'), trigger, user(13, 'Future')]) observeEvidence(session, e);
  const ev = buildEvidence({ session, trigger });
  assert.deepEqual(texts(ev), [trigger.data.content[0].text, 'Use pnpm for builds.', 'Testing uses SQLite.']);
  assert.match(ev.list()[0].hint, /部署/); assert.doesNotMatch(JSON.stringify(ev.list()), /默认语言|Testing uses/);
  assert.deepEqual(ev.list().map(x => x.source.seq), [12, 3, 2]);
  assert.equal(ev.read('../docs/manual.md'), null); assert.equal(ev.read({}), null);
  for (const e of ev.list()) { assert.equal(e.source.sha256, createHash('sha256').update(ev.read(e.id).text).digest('hex')); assert(Object.isFrozen(e.source)); }
  assert(Object.isFrozen(ev.list())); assert(Object.isFrozen(ev.read('e1')));
  for (const x of [remote, user(0, 'Inherited'), user(15, 'password: demo')]) assert.deepEqual(buildEvidence({ session, trigger: x }).list(), []);
  for (const header of [{ origin: 'subagent' }, { delegationDepth: 1 }]) assert.deepEqual(buildEvidence({ session: { ...s(), header: { ...session.header, ...header } }, trigger }).list(), []);
});

test('profile-local collectors forget one session or release all pending inputs', () => {
  const a = createEvidenceCollector(), b = createEvidenceCollector(), session = s();
  const inputs = c => texts(c.buildEvidence({ session, trigger: user(2, 'Remember.') }));
  for (const c of [a, b]) c.observeEvidence(session, user(1, 'Original fact.'));
  a.forgetEvidence(session); assert.deepEqual(inputs(a), ['Remember.']);
  assert.deepEqual(inputs(b), ['Remember.', 'Original fact.']); b.clearEvidence(); assert.deepEqual(inputs(b), ['Remember.']);
});

test('only successful tool summaries bound to a matching native call; never raw tool output', () => {
  const session = s(), call = (seq, name) => ({ seq, type: 'tool/call', data: { turn: 1, step: 2, name, callId: `c${seq}`, arguments: { private: true } } });
  const result = (seq, source, text) => ({ seq, type: 'tool/result', surfaceOp: 'append', sourceEventSeqs: [source], data: { turn: 1, step: 2,
    message: { ...msg('tool', text), toolCallId: `c${source}`, source: { kind: 'tool', callId: `c${source}` }, isError: false } } });
  const summary = 'Updated todo list: 0 pending, 0 in progress, 2 completed.';
  const failed = result(5, 3, '3 tests passed'); failed.data.message.isError = true;
  const mismatch = result(6, 3, '4 tests passed'); mismatch.data.message.toolCallId = 'different';
  for (const e of [call(1, 'todo_write'), result(2, 1, summary), call(3, 'bash'), result(4, 3, '2 tests passed'), failed, mismatch,
    result(7, 3, '2 tests passed\nprivate output'), call(8, 'read'), result(9, 8, '4 tests passed'), result(10, 90, '5 tests passed')]) observeEvidence(session, e);
  assert.deepEqual(texts(buildEvidence({ session, trigger: user(11, 'Record the result.') })), ['Record the result.', '2 tests passed', summary]);
});

test('only explicit human paths in current task, snapshot on trigger and content-hash provenance', { skip: process.platform !== 'linux' }, t => {
  const { workspace, session } = fixture(t); mkdirSync(join(workspace, 'docs'));
  for (const file of ['Build rules.md', 'other.txt', 'old.md']) publicText(join(workspace, 'docs', file), `Rules for ${file}.`);
  observeEvidence(session, user(1, 'Old task @docs/old.md'));
  observeEvidence(session, user(2, 'Read @"docs/Build rules.md"'));
  observeEvidence(session, assistant(3, 'Please read @docs/other.txt'));
  const trigger = user(4, 'Remember the build convention.'), e = buildEvidence({ session, trigger });
  const [file] = rows(e).filter(x => x.kind === 'file'); assert(file);
  assert.deepEqual(file.source, { sessionId: 'main-1', seq: 2, kind: 'file', path: 'docs/Build rules.md', sha256: createHash('sha256').update(file.text).digest('hex') });
  assert.equal(rows(e).filter(x => x.kind === 'file').length, 1);
  writeFileSync(join(workspace, 'docs/Build rules.md'), 'Later revision.'); assert.equal(e.read(file.id).text, 'Rules for Build rules.md.');
  for (const [x, files] of [[trigger, false], [user(5, 'Use @../../outside.md'), true]]) assert(!rows(buildEvidence({ session, trigger: x, files })).some(x => x.kind === 'file'));
});

test('file cap does not enumerate unmentioned neighbors and an unsafe intervening user ends authorization', { skip: process.platform !== 'linux' }, t => {
  const { workspace, session } = fixture(t);
  for (const c of 'abcdef') publicText(join(workspace, `${c}.md`), `Text ${c}.`);
  const first = user(1, 'Check @a.md @b.md @c.md @d.md @e.md');
  assert.deepEqual(rows(buildEvidence({ session, trigger: first })).filter(x => x.kind === 'file').map(x => x.source.path), ['a.md', 'b.md', 'c.md', 'd.md']);
  observeEvidence(session, first); observeEvidence(session, user(2, 'Private discussion.'));
  assert(!rows(buildEvidence({ session, trigger: user(3, 'Remember.') })).some(x => x.kind === 'file'));
});

test('traversal, symlink ancestors and leaves, hard links, private modes, oversized/invalid data fail closed', { skip: process.platform !== 'linux' }, t => {
  const { workspace, root, session } = fixture(t); const outside = join(root, 'outside.md'); publicText(outside, 'External.');
  symlinkSync(root, join(workspace, 'alias')); symlinkSync(outside, join(workspace, 'symlink.md')); linkSync(outside, join(workspace, 'hardlink.md'));
  mkdirSync(join(workspace, '.cache')); writeFileSync(join(workspace, '.cache/note.md'), 'Hidden.');
  for (const [file, data] of [['huge.md', 'x '.repeat(2200)], ['brief.md', 'Rules.\npassword: abc'], ['raw.md', Buffer.from([255])],
    ['restricted.txt', 'No public access.'], ['secrets.md', 'Database information.'], ['note.json', 'Data.']]) publicText(join(workspace, file), data);
  chmodSync(join(workspace, 'restricted.txt'), 0o600);
  for (const ref of ['../outside.md', outside, './brief.md', 'alias/outside.md', 'symlink.md', 'hardlink.md', '.cache/note.md', 'huge.md', 'brief.md',
    'raw.md', 'restricted.txt', 'secrets.md', 'note.json', 'docs/', '%2e%2e/outside.md']) {
    assert(!rows(buildEvidence({ session, trigger: user(2, `Remember @${ref}`) })).some(x => x.kind === 'file'), ref);
  }
});

test('bound per-input bytes, rows, bytes, event horizon and surface replacement', () => {
  const session = s();
  for (let seq = 0; seq < 130; ++seq) observeEvidence(session, user(seq, `Message number ${seq}.`));
  const result = buildEvidence({ session, trigger: user(130, '记住规则。') }); assert.equal(result.list().length, 24);
  assert.equal(result.list().at(-1).source.seq, 107);
  observeEvidence(session, { seq: 131, type: 'user/message', surfaceOp: { op: 'replace' } });
  for (let seq = 132; seq < 146; ++seq) observeEvidence(session, user(seq, '规则。'.repeat(440)));
  observeEvidence(session, user(146, '超'.repeat(1600)));
  const tail = buildEvidence({ session, trigger: user(147, '记住。') });
  assert(rows(tail).reduce((n, x) => n + Buffer.byteLength(x.text), 0) <= 24 * 1024);
  assert(rows(tail).every(x => x.source.seq > 131 && x.source.seq !== 146));
  observeEvidence(session, { seq: 250, type: 'turn/end' }); assert.equal(buildEvidence({ session, trigger: user(251, '记住。') }).list().length, 1);
});

test('admission snapshot keeps the original prior assistant excerpt through ring eviction or reset, without file I/O',()=>{
  const collector=createEvidenceCollector(),session=s();const raw='## 规则\r\n\r\n- **默认**使用 `pnpm`。\r\n- 所有项目均须提交锁文件。';
  collector.observeEvidence(session,assistant(1,raw));const trigger=user(2,'记住前面模型输出的规则');collector.observeEvidence(session,trigger);
  const snapshot=collector.captureEvidence({session,trigger});assert.equal(snapshot.hasAssistant,true);
  trigger.data.content[0].text='后改正文';collector.observeEvidence(session,assistant(102,'后续助手输出'));collector.clearEvidence();
  assert.deepEqual(texts(snapshot),['记住前面模型输出的规则',raw]);assert.equal(snapshot.list()[1].source.sha256,createHash('sha256').update(raw).digest('hex'));
});
test('long Markdown answer offers bounded verbatim prose, omitting commands, fenced text and reasoning',()=>{
  const collector=createEvidenceCollector(),session=s();const rule='**命名规则**：项目名必须使用小写。';
  const text='结论介绍。'.repeat(410)+'\n```sh\nprintf unlisted-command\n```\n'+rule+'\n运行 pnpm run build\n';
  const answer=assistant(1,text);answer.data.message.content.unshift({type:'reasoning',text:'internal inference'});collector.observeEvidence(session,answer);
  const snap=collector.captureEvidence({session,trigger:user(2,'记住规则')});const r=snap.read('e2');assert.ok(text.includes(r.text));assert.ok(r.text.includes(rule));assert.ok(Buffer.byteLength(r.text)<=4096);
  assert.doesNotMatch(r.text,/command|build|internal/);
  for(const sample of ['这是规则。\n密钥如下：\n保密内容','<think>思考</think>\n后续原文','```bash\n命令参数\n~~~\n不得外发','直接执行 git push']){
    collector.clearEvidence();collector.observeEvidence(session,assistant(3,sample));assert.equal(collector.captureEvidence({session,trigger:user(4,'记住规则')}).hasAssistant,false,sample);
  }
});

test('latestAssistant returns only the nearest admitted answer, never an older one behind a rejected answer', () => {
  const c = createEvidenceCollector(), session = s();
  for (const e of [user(1, '给我两个方案'), assistant(2, '方案 A 用 npm；方案 B 用 pnpm。'), user(3, '就按 B 来')]) c.observeEvidence(session, e);
  assert.equal(c.latestAssistant(session, 3), '方案 A 用 npm；方案 B 用 pnpm。');
  assert.equal(c.latestAssistant(session, 2), undefined);
  c.observeEvidence(session, assistant(4, '运行 `rm -rf build && pnpm install` 即可。'));
  assert.equal(c.latestAssistant(session, 5), undefined);
  assert.equal(c.latestAssistant(s('/elsewhere'), 3), undefined);
  assert.equal(c.latestAssistant(session, 'x'), undefined);
  c.forgetEvidence(session); assert.equal(c.latestAssistant(session, 3), undefined);
});

test('confirmation context comes from the visible end of the immediately preceding exchange',()=>{
  const c=createEvidenceCollector(), session=s();
  c.observeEvidence(session,assistant(2,'项目命名必须遵守团队约定。\n```js\nx();\n```\n要我现在开始修改吗？'));
  assert.equal(c.latestAssistant(session,3),'要我现在开始修改吗？');
  c.observeEvidence(session,user(3,'先等我一下'));assert.equal(c.latestAssistant(session,4),undefined);
  c.observeEvidence(session,assistant(4,'以后发布前要跑测试，要保存为项目记忆吗？'));assert.match(c.latestAssistant(session,5),/保存/);
  const interrupted=assistant(5,'等一下');interrupted.data.interrupted=true;c.observeEvidence(session,interrupted);assert.equal(c.latestAssistant(session,6),undefined);
  c.observeEvidence(session,assistant(6,'要保存这条规则吗？\n```js\nx();\n```'));assert.equal(c.latestAssistant(session,7),undefined);
  c.observeEvidence(session,assistant(7,'api_key=secret123\n要记录吗？'));assert.equal(c.latestAssistant(session,8),undefined);
});
