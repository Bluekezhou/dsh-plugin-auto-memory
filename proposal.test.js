import test from 'node:test';
import assert from 'node:assert/strict';
import { validate, hint, limitsText } from './proposal.js';
import { isInvalidCheck } from './memory-worker.js';

const opened = new Map([['s1', { text: '原文：发版后打附注标签并推送到远端。' }]]);
const note = text => ({ action: 'save', text, tags: ['发版'], sources: [{ id: 's1', quote: '打附注标签并推送' }] });
const why = a => { const r = validate(a, { opened }); return r.ok ? 'ok' : `${r.check}/${r.detail ?? '-'}`; };

test('note-text names the actual cause, and the journal check stays the stable note-text', () => {
  for (const [text, expected] of [
    ['链接安装的插件改完源码后，在插件管理器禁用再启用即可热加载，无需重启 DSH。', 'ok'],
    ['用 journalctl 查看 [auto-memory] loaded 行确认运行的构建。', 'ok'],
    ['发版时提交 Release 提交、打附注标签并用 git push 推送到 origin。', 'note-text/command'],
    ['改完后先跑 node --test 全套测试再提交。', 'note-text/command'],
    ['先构建再测试：npm run build && npm test。', 'note-text/command'],
    ['模型地址配置在项目 .env 里的 ANTHROPIC_BASE_URL。', 'note-text/private'],
    ['访问令牌：ghp_abcdefghijklmnop1234 存在本机。', 'note-text/credential'],
    ['发版规则。'.repeat(120), 'note-text/length'],
    [' 前后有空格的笔记 ', 'note-text/length'],
  ]) assert.equal(why(note(text)), expected, text);
  assert.ok(isInvalidCheck('note-text'), 'no new journal vocabulary');
});

test('each cause gets a hint the model can act on', () => {
  assert.match(hint('note-text', 'length'), /4-480 characters/u);
  assert.match(hint('note-text', 'command'), /runnable command.*describe the step in words/u);
  assert.doesNotMatch(hint('note-text', 'command'), /480/u, 'a command problem is not reported as a length problem');
  assert.match(hint('note-text', 'private'), /\.env/u);
  assert.match(hint('note-text', 'credential'), /credential/u);
  assert.match(hint('source-not-read', 'shape'), /exactly an object with id and quote/u);
  assert.match(hint('source-not-read', 'unread'), /open it with read_around/u);
  assert.match(hint('clarify-question'), /240 characters/u);
  assert.match(hint('note-tags'), /1-6/u, 'plain hints still work without a detail');
  assert.match(hint('no-such-check'), /required format/u);
});

test('source-not-read distinguishes a malformed citation from an unread row', () => {
  const base = note('发版后打附注标签并推送到远端。');
  assert.equal(why({ ...base, sources: [{ id: 's1', quote: '打附注标签并推送', page: 1 }] }), 'source-not-read/shape');
  assert.equal(why({ ...base, sources: [{ id: 's9', quote: '打附注标签并推送' }] }), 'source-not-read/unread');
});

test('the task limits warn about commands and private files before the first attempt', () => {
  assert.match(limitsText, /no runnable commands/u);
  assert.match(limitsText, /git push/u);
  assert.match(limitsText, /\.env/u);
});
