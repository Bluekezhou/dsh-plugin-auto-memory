import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const src = await readFile(new URL('./client.js', import.meta.url), 'utf8');
test('settings typography follows the native title, body and hint hierarchy', () => {
  assert.match(src, /\.dsh-memory-settings\{[^}]*font:var\(--dsw-font-s-14\)/);
  assert.match(src, /\.dsh-memory-settings h3\{[^}]*font:var\(--dsw-font-base-strong-16\)/);
  assert.match(src, /\.dsh-memory-settings small,\.dsh-memory-settings \.hint\{[^}]*font:var\(--dsw-font-xxs-12\)/);
});
const providers = ['local', 'cloud'].map(id => ({ id, name: id.toUpperCase(), models: [{ id: 'same/id', name: 'Shared name' }] }));
const snapshot = { TAG: { provider: 'local', model: 'same/id' }, JEV: { baseUrl: 'https://example.org/v1', model: 'model', hasApiKey: true }, providers };
function mount(fetch, react = {}, page) {
  let module, entry, words;
  vm.runInNewContext(src, { window: { __ModuleLoader__: { load: value => { module = value; } } }, fetch, AbortController });
  assert.equal(module.id, 'dsh-plugin-auto-memory');
  module.factory(name => { assert.equal(name, 'react'); return react; }).apply({
    effect: fn => fn(), locale: { register: (_, dict) => { words = dict; }, bind: () => key => words.zh[key] },
    slots: { inject: (slot, fn) => { assert.equal(slot, 'settings.section'); fn(); }, register: (opts, component) => { entry = opts; page?.(component); } },
  });
  assert.equal(entry.name, 'settings.section'); assert.equal(entry.label(), '工作区记忆');
  return entry.inject().call;
}
test('settings read is same-origin, uncached, and projects only public fields', async () => {
  const read = mount(async (url, opts) => {
    assert.equal(url, '/api/auto-memory/settings'); assert.equal(opts.method, 'GET'); assert.equal(opts.credentials, 'same-origin');
    assert.equal(opts.mode, 'same-origin'); assert.equal(opts.redirect, 'error'); assert.equal(opts.cache, 'no-store');
    return { ok: true, json: async () => ({ ...snapshot, TAG: { ...snapshot.TAG, apiKey: 'hidden' }, JEV: { ...snapshot.JEV, apiKey: 'hidden' }, providers: providers.map(p => ({ ...p, apiKey: 'hidden' })) }) };
  });
  assert.deepEqual(JSON.parse(JSON.stringify(await read(null))), snapshot);
});
test('save targets only its stage in a JSON body with CSRF header', async () => {
  const payload = { stage: 'TAG', provider: 'cloud', model: 'same/id' };
  const save = mount(async (url, opts) => {
    assert.equal(url, '/api/auto-memory/settings'); assert.equal(opts.method, 'POST');
    assert.equal(opts.headers['Content-Type'], 'application/json'); assert.equal(opts.headers['X-Auto-Memory-Settings'], '1');
    assert.deepEqual(JSON.parse(opts.body), payload); return { ok: true, json: async () => snapshot };
  });
  await save(payload);
});
test('rejects failed/malformed responses without echoing service text', async () => {
  for (const [status, key] of [[400, 'invalid'], [403, 'denied'], [503, 'unavailable']]) {
    const save = mount(async () => ({ ok: false, status, json: async () => ({ error: 'sensitive text' }) }));
    await assert.rejects(save({ stage: 'TAG' }), { message: key });
  }
  const read = mount(async () => ({ ok: true, json: async () => ({ TAG: snapshot.TAG }) }));
  await assert.rejects(read(null), { message: 'unavailable' });
});

// Drive the actual form callbacks with a minimal per-component hook dispatcher.
function renderSettings(initial, probe) {
  let page, states, index;
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }),
    useState: value => { const i = index++, local = states; if (!(i in local)) local[i] = value; return [local[i], next => { local[i] = next; }]; },
    useRef: value => react.useState({ current: value })[0], useEffect() {},
  };
  const posts = [];
  const request = mount(async (_, opts) => {
    const body = JSON.parse(opts.body); posts.push(body);
    if (body.action === 'test') return { ok: true, json: () => probe(body.stage) };
    const { stage, ...fields } = body;
    return { ok: true, json: async () => ({ ...initial, [stage]: { ...initial[stage], ...fields } }) };
  }, react, component => { page = component; });
  function draw(fn, props, local) { states = local; index = 0; return fn(props); }
  const section = draw(page, { t: k => k, call: request }, [initial]);
  const forms = section.children.filter(c => typeof c?.type === 'function').map(c => {
    const local = []; return () => draw(c.type, c.props, local);
  });
  return { tag: forms[0], jev: forms[1], posts };
}
function nodes(tree, type) {
  return tree && typeof tree === 'object' ? [...(tree.type === type ? [tree] : []), ...tree.children.flatMap(child => nodes(child, type))] : [];
}
const probeButton = form => nodes(form, 'button').find(b => b.props.type === 'button');
const dirtyHint = form => nodes(form, 'small').some(n => n.children.includes('dirty'));
const status = form => nodes(form, 'span').find(n => n.props.role === 'status').children[0];

test('each probe tests saved settings only, locks its form and preserves drafts', async () => {
  let finish;
  const { tag, jev, posts } = renderSettings(snapshot, () => new Promise(resolve => { finish = resolve; }));
  const change = (el, value) => el.props.onChange({ target: { value } });
  assert.equal(dirtyHint(tag()), false); assert.equal(dirtyHint(jev()), false);
  change(nodes(tag(), 'select')[0], 'off');
  const [url, model, key, clear] = nodes(jev(), 'input');
  key.props.ref.current = { value: 'private' }; change(key, 'private');
  assert.equal(dirtyHint(jev()), true);
  clear.props.onChange({ target: { checked: true } });
  assert.equal(key.props.ref.current.value, ''); assert.equal(dirtyHint(jev()), true);
  clear.props.onChange({ target: { checked: false } }); assert.equal(dirtyHint(jev()), false);
  key.props.ref.current.value = 'private'; change(key, 'private'); change(url, 'https://draft.invalid/'); change(model, 'draft-model');
  for (const [stage, draw, other, ok] of [['TAG', tag, jev, true], ['JEV', jev, tag, false]]) {
    assert.equal(dirtyHint(draw()), true);
    const button = probeButton(draw()); const pending = button.props.onClick();
    await button.props.onClick(); await submit(draw());
    assert.deepEqual(posts.at(-1), { action: 'test', stage });
    assert.equal(status(draw()), 'testing'); assert.ok(nodes(draw(), 'button').every(b => b.props.disabled));
    assert.equal(probeButton(other()).props.disabled, false);
    finish({ ok, stage, elapsedMs: 17, code: ok ? 'OK' : 'TIMEOUT' }); await pending;
    assert.equal(status(draw()), ok ? 'passed · 17 ms' : 'failed · TIMEOUT · 17 ms');
    assert.equal(probeButton(draw()).props.disabled, false); assert.equal(dirtyHint(draw()), true);
  }
  assert.equal(posts.length, 2); assert.equal(nodes(tag(), 'select')[0].props.value, 'off');
  assert.deepEqual(nodes(jev(), 'input').slice(0, 2).map(n => n.props.value), ['https://draft.invalid/', 'draft-model']);
  assert.equal(key.props.ref.current.value, 'private');
});

test('test transport strips extra fields and rejects malformed or untrusted diagnostics', async () => {
  const report = { ok: false, stage: 'TAG', elapsedMs: 0, code: 'NOT_CONFIGURED' };
  const payload = { action: 'test', stage: 'TAG', apiKey: 'draft', provider: 'draft' };
  function client(raw) { return mount(async (url, opts) => {
    assert.equal(url, '/api/auto-memory/settings'); assert.equal(opts.method, 'POST');
    assert.equal(opts.headers['X-Auto-Memory-Settings'], '1'); assert.deepEqual(JSON.parse(opts.body), { action: 'test', stage: 'TAG' });
    return { ok: true, json: async () => raw };
  }); }
  assert.deepEqual(JSON.parse(JSON.stringify(await client({ ...report, error: 'private' })(payload))), report);
  for (const patch of [{ stage: 'JEV' }, { ok: 'yes' }, { elapsedMs: -1 }, { code: 'private' }, { ok: true }]) {
    await assert.rejects(client({ ...report, ...patch })(payload), { message: 'unavailable' });
  }
});
const submit = form => form.props.onSubmit({ preventDefault() {} });
test('tag selector groups by provider, saves exact route, and never uses JEV or session model APIs', async () => {
  const { tag, jev, posts } = renderSettings(snapshot);
  let form = tag();
  assert.equal(nodes(form, 'input').length, 0);
  assert.deepEqual(nodes(form, 'optgroup').map(g => g.props.label), ['LOCAL', 'CLOUD']);
  const [select] = nodes(form, 'select');
  assert.equal(select.props.value, '["local","same/id"]');
  select.props.onChange({ target: { value: nodes(form, 'option').at(-1).props.value } });
  await submit(tag());
  assert.deepEqual(posts, [{ stage: 'TAG', provider: 'cloud', model: 'same/id' }]);
  form = tag(); assert.equal(nodes(form, 'select')[0].props.value, '["cloud","same/id"]');
  assert.equal(nodes(form, 'button')[0].props.disabled, true);
  const recall = jev(); assert.equal(nodes(recall, 'select').length, 0);
  const [url, model, key] = nodes(recall, 'input'); assert.equal(url.props.value, snapshot.JEV.baseUrl);
  assert.equal(model.props.value, snapshot.JEV.model); key.props.ref.current = { value: '' };
  await submit(recall);
  assert.deepEqual(posts[1], { stage: 'JEV', baseUrl: snapshot.JEV.baseUrl, model: snapshot.JEV.model });
});
test('legacy and missing routes are explicit, preserved until a selection, and can be disabled', async () => {
  for (const TAG of [{ baseUrl: 'https://legacy.example', model: 'old', hasApiKey: true }, { provider: 'removed', model: 'old' }]) {
    const { tag, posts } = renderSettings({ ...snapshot, TAG, providers: [] });
    const form = tag(), [select] = nodes(form, 'select');
    assert.ok(nodes(form, 'option').some(o => o.props.value === select.props.value && o.props.disabled));
    await submit(form); assert.deepEqual(posts, []);
    select.props.onChange({ target: { value: 'off' } }); await submit(tag());
    assert.deepEqual(posts, [{ stage: 'TAG', provider: '', model: '' }]);
  }
});
