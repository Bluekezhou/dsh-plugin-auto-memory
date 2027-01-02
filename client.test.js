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
const snapshot = { TAG: { mode: 'follow' }, JEV: { baseUrl: 'https://example.org/v1', model: 'model', hasApiKey: true } };
function mount(fetch, react = {}, page, source = () => {}) {
  let module, entry, words;
  vm.runInNewContext(src, { window: { __ModuleLoader__: { load: value => { module = value; } } }, fetch, AbortController });
  assert.equal(module.id, 'dsh-plugin-auto-memory');
  module.factory(name => { assert.equal(name, 'react'); return react; }).apply({
    inputTriggers:{registerSource:source}, effect: fn => fn(), locale: { register: (_, dict) => { words = dict; }, bind: () => key => words.zh[key] },
    slots: { inject: (slot, fn) => { if (slot === 'settings.section') fn(); }, register: (opts, component) => { entry = opts; page?.(component); } },
  });
  assert.equal(entry.name, 'settings.section'); assert.equal(entry.label(), '工作区记忆');
  return entry.inject().call;
}
test('leading @mem offers an additive plain-text completion without claiming file paths or submit', async () => {
  let src; mount(()=>assert.fail('completion should be local'),{},undefined,s=>{src=s;});
  const opts={position:'leading',quoted:false,drilled:false,signal:new AbortController().signal};
  const list=(query,extra)=>src.candidates({sessionId:'demo'},{...opts,query,...extra});
  assert.equal(src.trigger,'@'); assert.ok(src.order<0);
  for(const q of ['', 'mem','memory']) {
    const [candidate]=await list(q); assert.equal(candidate.name,'memory');
    assert.equal(candidate.description,'保存、更正或撤回记忆');
    assert.equal(src.onPick({candidate,position:'leading',via:'menu',action:'pick'}).text,'@memory ');
  }
  for(const [query,extra] of [['memo.md'],['mem/file'],['mem',{position:'inline'}],['mem',{quoted:true}],['mem',{drilled:true}],['mem',{signal:AbortSignal.abort()}]]) assert.equal((await list(query,extra)).length,0);
  for(const hook of ['matchSpace','matchEnter','lexicon','codec','openReference']) assert.equal(src[hook],undefined);
});
test('settings read is same-origin, uncached, and projects only public fields', async () => {
  const read = mount(async (url, opts) => {
    assert.equal(url, '/api/auto-memory/settings'); assert.equal(opts.method, 'GET'); assert.equal(opts.credentials, 'same-origin');
    assert.equal(opts.mode, 'same-origin'); assert.equal(opts.redirect, 'error'); assert.equal(opts.cache, 'no-store');
    return { ok: true, json: async () => ({ ...snapshot, TAG: { ...snapshot.TAG, apiKey: 'hidden' }, JEV: { ...snapshot.JEV, apiKey: 'hidden' }, providers: [{ apiKey: 'hidden' }] }) };
  });
  assert.deepEqual(JSON.parse(JSON.stringify(await read(null))), snapshot);
});
test('save targets only its stage in a JSON body with CSRF header', async () => {
  const payload = { stage: 'TAG', mode: 'off' };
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
function formHooks() {
  let states, index;
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }),
    useState: value => { const i = index++, local = states; if (!(i in local)) local[i] = value; return [local[i], next => { local[i] = next; }]; },
    useRef: value => react.useState({ current: value })[0], useEffect() {},
  };
  function draw(fn, props, local) { states = local; index = 0; return fn(props); }
  return { react, draw };
}
function renderSettings(initial, probe) {
  let page;
  const { react, draw } = formHooks();
  const posts = [];
  const request = mount(async (_, opts) => {
    const body = JSON.parse(opts.body); posts.push(body);
    if (body.action === 'test') return { ok: true, json: () => probe(body.stage) };
    const { stage, ...fields } = body;
    return { ok: true, json: async () => ({ ...initial, [stage]: stage === 'TAG' ? fields : { ...initial[stage], ...fields } }) };
  }, react, component => { page = component; });
  const state = [initial];
  const section = () => draw(page, { t: k => k, call: request }, state);
  const forms = section().children.filter(c => typeof c?.type === 'function').map(c => {
    const local = []; return () => draw(c.type, c.props, local);
  });
  return { tag: forms[0], jev: forms[1], posts, section };
}
function nodes(tree, type) {
  return tree && typeof tree === 'object' ? [...(tree.type === type ? [tree] : []), ...tree.children.flatMap(child => nodes(child, type))] : [];
}
const probeButton = form => nodes(form, 'button').find(b => b.props.type === 'button');
const dirtyHint = form => nodes(form, 'small').some(n => n.children.includes('dirty'));
const status = form => nodes(form, 'span').find(n => n.props.role === 'status').children[0];

test('storage warnings survive successful model probes; unknown or missing health is not a failure', async () => {
  const read = storage => mount(async () => ({ ok: true, json: () => ({ ...snapshot, storage }) }))(null);
  for (const code of ['profile_unavailable', 'unsafe_store', 'storage_permission', 'storage_unavailable']) {
    const data = await read({ ready: false, code, path: '/private/example' });
    assert.deepEqual(Object.keys(data.storage).sort(), ['code', 'ready']);
    const { section, jev } = renderSettings(data, stage => ({ stage, ok: true, elapsedMs: 1, code: 'OK' }));
    const warning = () => nodes(section(), 'p').find(n => n.props.role === 'alert')?.children[0];
    assert.equal(warning(), code); await probeButton(jev()).props.onClick();
    assert.equal(status(jev()), 'passed · 1 ms'); assert.equal(warning(), code);
  }
  for (const storage of [undefined, { ready: true, code: 'ready' }, { ready: false, code: 'future_code' }, { ready: false, code: 'ready' }, { ready: 0, code: 'unsafe_store' }]) {
    const { section, jev } = renderSettings(await read(storage), stage => ({ stage, ok: true, elapsedMs: 1, code: 'OK' }));
    const storageStatus = () => nodes(section(), 'p').find(n => n.props.role === 'status')?.children[0];
    const expected = storage?.ready === true ? 'storageReady' : 'storageUnknown';
    assert.equal(storageStatus(), expected); assert.ok(!nodes(section(), 'p').some(n => n.props.role === 'alert'));
    await probeButton(jev()).props.onClick(); assert.equal(storageStatus(), expected);
  }
});

test('the JEV probe tests saved settings only, locks its form and preserves drafts', async () => {
  let finish;
  const { tag, jev, posts } = renderSettings(snapshot, () => new Promise(resolve => { finish = resolve; }));
  const change = (el, value) => el.props.onChange({ target: { value } });
  assert.equal(dirtyHint(tag()), false); assert.equal(dirtyHint(jev()), false);
  nodes(tag(), 'input')[0].props.onChange({ target: { checked: false } });
  const [url, model, key, clear] = nodes(jev(), 'input');
  key.props.ref.current = { value: 'private' }; change(key, 'private');
  assert.equal(dirtyHint(jev()), true);
  clear.props.onChange({ target: { checked: true } });
  assert.equal(key.props.ref.current.value, ''); assert.equal(dirtyHint(jev()), true);
  clear.props.onChange({ target: { checked: false } }); assert.equal(dirtyHint(jev()), false);
  key.props.ref.current.value = 'private'; change(key, 'private'); change(url, 'https://draft.invalid/'); change(model, 'draft-model');
  assert.equal(probeButton(tag()), undefined);
  const button = probeButton(jev()); const pending = button.props.onClick();
  await button.props.onClick(); await submit(jev());
  assert.deepEqual(posts, [{ action: 'test', stage: 'JEV' }]);
  assert.equal(status(jev()), 'testing'); assert.ok(nodes(jev(), 'button').every(b => b.props.disabled));
  assert.equal(nodes(tag(), 'button')[0].props.disabled, false);
  finish({ ok: false, stage: 'JEV', elapsedMs: 17, code: 'TIMEOUT' }); await pending;
  assert.equal(status(jev()), 'failed · TIMEOUT · 17 ms'); assert.equal(dirtyHint(jev()), true);
  assert.equal(probeButton(jev()).props.disabled, false); assert.equal(nodes(tag(), 'input')[0].props.checked, false);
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
// Drive the registered dock, not a router/global selector. A key change is a React
// unmount; the effect's disposer must invalidate any outstanding result.
function taskFixture(fetch, realTime=false, language='zh', {clock=performance, storage}={}) {
  let module, Dock, states, cursor, setup, cleanup, timer = 0, words;
  const listeners = new Set(), timers = new Set();
  vm.runInNewContext(src, { window: { __ModuleLoader__: { load: m => module = m }, ...(storage && {sessionStorage:storage}) }, fetch, AbortController,
    performance: clock, document: { hidden:false, addEventListener: (_,f) => listeners.add(f), removeEventListener: (_,f) => listeners.delete(f) },
    setTimeout: (fn,ms) => {
       const n = realTime ? setTimeout(()=>{timers.delete(n);fn();},ms) : ++timer; timers.add(n); return n;
     }, clearTimeout: n => {timers.delete(n); if(realTime) clearTimeout(n);} });
  const react = { createElement: (type, props, ...children) => ({type,props:props || {},children:children.flat(Infinity)}),
    useState(initial) { const index = cursor++, local = states; if (!(index in local)) local[index] = initial;
      return [local[index], value => { local[index] = typeof value === 'function' ? value(local[index]) : value; }]; },
    useRef(initial) { return react.useState({ current:initial })[0]; }, useEffect(fn) { setup = fn; } };
  module.factory(() => react).apply({ inputTriggers:{registerSource:()=>{}}, effect:fn=>fn(), locale:{register:(_,dict)=>words=dict,bind:()=>k=>k==='countdown'?words[language][k]:k}, slots:{inject:(n,f)=>{if(n==='conversation.input.dock') f();},register:(opts,fn)=>{Dock=fn;}} });
  const legacy = { useProjection() { throw Error('legacy notice read'); } };
  assert.equal(Dock(legacy), null);
  const mounted = Dock({...legacy,sessionId:'embed:B'}); assert.equal(mounted.props.key,'embed:B');
  const local = [], card = [];
  const draw = () => { states = local; cursor = 0; return mounted.type(mounted.props); };
  function drawCard() { const node = draw()?.children.find(c=>typeof c?.type==='function'); if (!node) return null;
    states=card; cursor=0; return node.type(node.props); }
  draw(); cleanup = setup();
  return { draw, drawCard, listeners, timers, close:()=>cleanup(), reopen:()=>{ cleanup(); draw(); cleanup = setup(); } };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
test('dock reads its slot session only; controls post task versions outside chat, and refresh on conflict', async () => {
  const requests = [], row = {id:'choice',version:7,text:'Question',options:[{label:'Answer',value:'pick'}],input:true};
  let answer, cards = [row];
  const f = taskFixture(async (url, opts) => {
    requests.push([url,opts]); assert.equal(opts.mode,'same-origin'); assert.equal(opts.credentials,'same-origin');
    if (opts.method === 'POST') return new Promise(r => { answer = r; });
    assert.equal(url,'/api/auto-memory/tasks?sessionId=embed%3AB'); return { ok:true,json:async()=>cards };
  });
  await flush(); let ui=f.drawCard(); assert.equal(nodes(ui,'p')[0].children[0],'Question');
  assert.equal(nodes(ui,'button')[1].props.disabled,true);
  nodes(ui,'textarea')[0].props.onChange({target:{value:' extra '}}); ui=f.drawCard();
  const submitted=nodes(ui,'button')[1].props.onClick(); await nodes(ui,'button')[0].props.onClick();
  assert.equal(requests.length,2); assert.ok(nodes(f.drawCard(),'button').every(b=>b.props.disabled));
  const [url,opts]=requests[1]; assert.equal(url,'/api/auto-memory/tasks'); assert.equal(opts.headers['X-Auto-Memory-Task'],'1');
  assert.deepEqual(JSON.parse(opts.body),{sessionId:'embed:B',id:'choice',version:7,value:'extra'});
  cards=[{...row,version:8}]; answer({ok:false,status:409}); await submitted; await flush();
  assert.ok(nodes(f.draw(),'p').some(p=>p.children.includes('stale')));
  const clicked=nodes(f.drawCard(),'button')[0].props.onClick(); assert.equal(JSON.parse(requests.at(-1)[1].body).version,8);
  const sending = f.drawCard();
  assert.equal(nodes(sending,'button')[0].props['data-pending'],'');
  assert.equal(nodes(sending,'button')[1].props['data-pending'],undefined);
  assert.ok(nodes(sending,'span').some(n=>n.props.role==='status' && !n.props.hidden && n.children.includes('submitting')));
  assert.equal(JSON.parse(requests.at(-1)[1].body).value,'pick'); cards=[]; answer({ok:true,status:204}); await clicked; await flush();
  assert.equal(f.draw(),null); f.close(); assert.equal(f.listeners.size,0); assert.equal(f.timers.size,0);
});
test('unmount aborts old session GET and ignores late responses', async () => {
  let resolve, signal;
  const f=taskFixture((_,opts)=>{signal=opts.signal;return new Promise(r=>resolve=r);});
  f.close(); assert.equal(signal.aborted,true);
  resolve({ok:true,json:async()=>[{id:'old',version:1,text:'Old session',options:[]}]}); await flush();
  assert.equal(f.draw(),null); assert.equal(f.listeners.size,0); assert.equal(f.timers.size,0);
});
test('terminal cards are read-only; an unmount cancels a pending POST without retry', async () => {
  let posts=0, gets=0, finish, signal, card={id:'id',version:1,text:'Done',options:[]};
  const f=taskFixture(async (_,opts)=>{
    if (opts.method === 'GET') { gets++; return {ok:true,json:async()=>[card]}; }
    posts++; signal=opts.signal; return new Promise(resolve=>finish=resolve);
  });
  await flush(); assert.equal(nodes(f.drawCard(),'button').length,0); assert.equal(nodes(f.drawCard(),'textarea').length,0);
  card={...card,version:2,options:[{label:'Next',value:'next'}]}; await [...f.listeners][0]();
  const pending=nodes(f.drawCard(),'button')[0].props.onClick(); f.close(); assert.equal(signal.aborted,true);
  finish({ok:true,status:204}); await pending;
  assert.equal(posts,1); assert.equal(gets,2); assert.equal(f.timers.size,0);
});
const submit = form => form.props.onSubmit({ preventDefault() {} });
test('intent recognition keeps the legacy mode and submits only that mode; JEV settings stay separate', async () => {
  const { tag, jev, posts } = renderSettings(snapshot);
  for (const [mode, checked] of [['off', false], ['follow', true]]) {
    const form = tag(); assert.equal(nodes(form, 'select').length, 0);
    const inputs = nodes(form, 'input'); assert.deepEqual(inputs.map(i => i.props.type), ['checkbox']);
    assert.equal(inputs[0].props.checked, !checked);
    inputs[0].props.onChange({ target: { checked } }); await submit(tag());
    assert.deepEqual(posts.at(-1), { stage: 'TAG', mode });
    assert.equal(nodes(tag(), 'button')[0].props.disabled, true);
  }
  const recall = jev(); const [url, model, key] = nodes(recall, 'input');
  assert.equal(url.props.value, snapshot.JEV.baseUrl); assert.equal(model.props.value, snapshot.JEV.model);
  key.props.ref.current = { value: '' }; await submit(recall);
  assert.deepEqual(posts[2], { stage: 'JEV', baseUrl: snapshot.JEV.baseUrl, model: snapshot.JEV.model });
});

test('a previously disabled tagging switch stays off until explicitly enabled', async () => {
  const { tag, posts } = renderSettings({ ...snapshot, TAG: { mode: 'off' } });
  const toggle = nodes(tag(), 'input')[0]; assert.equal(toggle.props.checked, false);
  await submit(tag()); assert.equal(posts.length, 0);
  toggle.props.onChange({ target: { checked: true } }); await submit(tag());
  assert.deepEqual(posts, [{ stage: 'TAG', mode: 'follow' }]);
});

// Drive the dock's timers and performance.now from the same virtual clock. Drain
// async GETs between ticks so each poll installs its next deadline at the right time.
function dockTime(t) {
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
  return {clock:{now:()=>Date.now()},async advance(ms){
    while(ms>0){const step=Math.min(ms,1000);t.mock.timers.tick(step);await flush();ms-=step;}
  }};
}
test('ten seconds from first display: polls do not reset, timeout is local, new version is actionable', async t=>{
  const row={id:'timed',version:1,text:'Question',autoDismiss:true,options:[{label:'Yes',value:'yes'}]};
  const time=dockTime(t);let cards=[row],gets=0;const posts=[];
  const dock=taskFixture(async(_,opts)=>{
    if(opts.method==='POST'){posts.push(JSON.parse(opts.body));cards=[];return {ok:true};}
    gets++;return {ok:true,json:async()=>cards.map(c=>({...c}))};
  },true,'en',time);t.after(dock.close);
  await flush();const label=()=>nodes(dock.drawCard(),'small')[0]?.children[0];
  assert.equal(label(),'Hides in 10s');
  await time.advance(5000);assert.ok(gets>=2);assert.equal(label(),'Hides in 5s');
  await time.advance(4999);assert.equal(label(),'Hides in 1s');
  await time.advance(1);assert.equal(dock.draw(),null);assert.deepEqual(posts,[]);
  await [...dock.listeners][0]();assert.equal(dock.draw(),null);
  cards=[{...row,version:2}];await [...dock.listeners][0]();assert.equal(label(),'Hides in 10s');
  await nodes(dock.drawCard(),'button')[0].props.onClick();assert.deepEqual(posts,[{sessionId:'embed:B',id:'timed',version:2,value:'yes'}]);
});
test('focused draft survives the deadline and polls; unmarked cards get no countdown',async t=>{
  let card={id:'form',version:1,input:true,text:'Details',options:[],autoDismiss:'true'};
  const time=dockTime(t),dock=taskFixture(async()=>({ok:true,json:async()=>[card]}),true,'zh',time);t.after(dock.close);
  await flush();assert.equal(nodes(dock.drawCard(),'small').length,0);
  card={...card,version:2,autoDismiss:true};await [...dock.listeners][0]();
  assert.equal(nodes(dock.drawCard(),'small')[0].children[0],'10 秒后自动隐藏');
  const input=nodes(dock.drawCard(),'textarea')[0];input.props.onFocus();input.props.onChange({target:{value:'unfinished'}});
  await time.advance(10100);assert.equal(nodes(dock.drawCard(),'textarea')[0].props.value,'unfinished');assert.equal(nodes(dock.drawCard(),'small').length,0);
});

test('a hidden prompt stays hidden after the dock remounts or the page reloads',async()=>{
  const clock={t:1000,now(){return this.t;}}, saved=new Map(), storage={getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,v)};
  const row={id:'once',version:3,text:'Question',autoDismiss:true,options:[{label:'Yes',value:'yes'}]};
  const fetch=async()=>({ok:true,json:async()=>[row]});
  const dock=taskFixture(fetch,false,'zh',{clock,storage});
  await flush();assert.equal(nodes(dock.drawCard(),'small')[0].children[0],'10 秒后自动隐藏');
  clock.t+=10001;await [...dock.listeners][0]();assert.equal(dock.draw(),null);
  dock.reopen();await flush();assert.equal(dock.draw(),null,'a remount must not restart the countdown');
  dock.close();
  const reloaded=taskFixture(fetch,false,'zh',{clock,storage});await flush();assert.equal(reloaded.draw(),null,'a reload keeps the dismissal');
  reloaded.close();
  const fresh=taskFixture(async()=>({ok:true,json:async()=>[{...row,version:4}]}),false,'zh',{clock,storage});await flush();
  assert.equal(nodes(fresh.drawCard(),'small')[0].children[0],'10 秒后自动隐藏','a new version is a new prompt');fresh.close();
});
test('an answered question never comes back; its acknowledgement is read-only',async t=>{
  const row={id:'q',version:1,text:'Question',options:[{label:'Yes',value:'yes'}]};
  let cards=[row],posts=0;
  const dock=taskFixture(async(_,opts)=>{
    if(opts.method==='POST'){posts++;return {ok:true,status:204};} // a slow handler: the question is still listed for a while
    return {ok:true,json:async()=>cards.map(c=>({...c}))};
  });t.after(dock.close);
  await flush();assert.equal(nodes(dock.drawCard(),'button').length,1);
  await nodes(dock.drawCard(),'button')[0].props.onClick();
  assert.equal(posts,1);assert.equal(dock.draw(),null,'the click hides the question at once');
  await [...dock.listeners][0]();assert.equal(dock.draw(),null,'a poll still listing the answered version does not revive it');
  dock.reopen();await flush();assert.equal(dock.draw(),null,'nor does a remount');
  cards=[{id:'q',version:2,text:'已收到，正在处理…',options:[]}];await [...dock.listeners][0]();
  let ui=dock.drawCard();assert.equal(nodes(ui,'p')[0].children[0],'已收到，正在处理…');assert.equal(nodes(ui,'button').length,0);
  cards=[{id:'q',version:3,text:'已新增记忆：x',options:[],remainingMs:8000}];await [...dock.listeners][0]();
  assert.equal(nodes(dock.drawCard(),'p')[0].children[0],'已新增记忆：x');assert.equal(nodes(dock.drawCard(),'button').length,0);
});

function dreamFixture(fetch) {
  let module, states, cursor, setup, page, opened = [];
  const docks = [];
  vm.runInNewContext(src, { window: { __ModuleLoader__: { load: m => module = m } }, fetch, AbortController });
  const react = { createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }),
    useState(initial) { const index = cursor++, local = states; if (!(index in local)) local[index] = initial;
      return [local[index], value => { local[index] = typeof value === 'function' ? value(local[index]) : value; }]; },
    useRef(initial) { return react.useState({ current: initial })[0]; }, useEffect(fn) { setup = fn; } };
  module.factory(() => react).apply({ inputTriggers: { registerSource() {} }, effect: fn => fn(), uiWorkspace: { openSession: id => opened.push(id) },
    locale: { register() {}, bind: () => key => key }, slots: { inject: (_n, f) => f(), register: (opts, fn) => { if (opts.name === 'settings.section') page = fn; else docks.push([opts.id, fn]); } } });
  const draw = (fn, props, local) => { states = local; cursor = 0; return fn(props); };
  assert.deepEqual(docks.map(d => d[0]), ['auto-memory.tasks'], 'Dream never registers a conversation prompt or results dock');
  return { draw, page, opened, take: () => setup };
}

test('Dream settings select one task without history, preserve edits and retain legacy review', async () => {
  const posts = [];
  const snapshot2 = { config: { enabled: false, minHours: 24, minSessions: 5, cadence: 'weekly', confirm: { project: false, system: true } },
    tasks: [{ key: 'k', scope: 'project', title: 'T', managed: true, removed: false, status: 'active', next: '周日 04:00', active: 3, lastDreamAt: null },
      { key:'system', scope:'system', title:'S', managed:true, status:'paused', active:7 },
      { key:'old', scope:'project', title:'Old', managed:true, removed:true, active:1 }],
    pending: [{ sessionId: 'old-session', runId: 'd_000000000000000002', scope: 'system', key: 'system', items: [{ index: 0, op: 'rewrite', before: ['Yesterday.'], text: 'On 2026-12-05.', reason: 'absolute-date' }, { index: 1, op: 'retire', before: ['C.'], reason: 'stale' }] }],
    runs: [{ key: 'k', runId: 'd_000000000000000003', scope: 'project', status: 'committed', trigger: 'event', at: 1796900000000, summary: 'Summary', sessionId: 'session-dream', counts: { merge: 1, rewrite: 0, retire: 0, promote: 0 }, undoable: true }] };
  const f = dreamFixture(async (url, opts) => {
    assert.equal(url, '/api/auto-memory/dream');
    assert.equal(opts.credentials, 'same-origin');
    if (opts.method === 'POST') {
      assert.equal(opts.headers['X-Auto-Memory-Dream'], '1');
      const payload = JSON.parse(opts.body); posts.push(payload);
      const response = payload.action === 'undo' ? { status: 'undone', results: [{ state: 'kept' }] } : { ok: true };
      return { ok: true, status: 200, json: async () => response };
    }
    return { ok: true, status: 200, json: async () => snapshot2 };
  });
  const pageState = [];
  const find = (tree, pred) => (pred(tree) ? tree : (tree?.children ?? []).map(c => find(c, pred)).find(Boolean));
  const dream = () => find(f.draw(f.page, { t: k => k, call: async () => snapshot, open: id => f.opened.push(id) }, pageState), n => typeof n?.type === 'function' && n.type.name === 'DreamSettings');
  f.draw(f.page, { t: k => k, call: async () => snapshot, open: id => f.opened.push(id) }, pageState); const pageCleanup = f.take()(); await flush();
  const dreamState = [], block = () => f.draw(dream().type, dream().props, dreamState);
  block(); const cleanup = f.take()(); await flush();
  assert.equal(nodes(block(), 'input')[0].props.checked, false, 'auto-dream is off until the owner turns it on');
  nodes(block(), 'input')[0].props.onChange({ target: { checked: true } });
  nodes(block(), 'input').find(i => i.props.type === 'number').props.onChange({ target: { value: '12' } });
  const switches = () => nodes(block(), 'input').filter(i => i.props.type === 'checkbox');
  assert.deepEqual(switches().map(i => i.props.checked), [true], 'only automatic runs have a switch');
  delete snapshot2.config.confirm;
  const saving = block().props.onSubmit({ preventDefault() {} }); const locked = block();
  assert.equal(nodes(locked, 'button').find(b => b.props.type === 'submit').props.disabled, true); await saving;
  assert.deepEqual(posts[0], { action: 'config', enabled: true, minHours: 12 });
  assert.equal(nodes(block(), 'span').find(n => n.props.role === 'status').children[0], 'dreamSaved');
  const task = () => nodes(block(), 'select').find(x => x.props.name === 'dreamTask');
  const changeTask = value => task().props.onChange({target:{value}});
  const action = label => nodes(block(), 'button').find(b=>b.children.includes(label));
  assert.equal(nodes(block(),'li').length,0);
  assert.equal(action('dreamRefresh'),undefined);
  assert.equal(action('dreamUndo'),undefined);
  assert.equal(task().props.value,'k');
  assert.equal(nodes(task(),'option').length,3);
  nodes(block(), 'select')[0].props.onChange({ target: { value: 'daily' } });
  changeTask('system');
  assert.equal(posts.length,1,'switching tasks never starts a Dream');
  assert.match(nodes(block(),'p').find(p=>p.props.id==='dsh-memory-dream-status').children[0],/dreamTaskPaused/);
  await action('dreamRunNow').props.onClick();
  assert.deepEqual(posts.at(-1),{action:'run',key:'system'});
  assert.equal(task().props.value,'system');
  changeTask('old');assert.equal(action('dreamRunNow'),undefined);
  await action('dreamRestore').props.onClick();
  assert.deepEqual(posts.at(-1),{action:'restore',key:'old'});
  assert.equal(nodes(block(), 'select')[0].props.value, 'daily', 'task actions preserve unsaved edits');
  await block().props.onSubmit({ preventDefault() {} });
  assert.deepEqual(posts.at(-1), { action:'config', cadence:'daily' }, 'cadence edits cannot grant automatic access');
  const listElement = () => { const el = nodes(block(), 'div').flatMap(d => d.children).find(c => typeof c?.type === 'function' && c.props.list); return el; };
  const local = []; let list = f.draw(listElement().type, listElement().props, local);
  assert.equal(nodes(list, 'span')[1].children.join(''), 'dreamRetire：C.（reasonStale）');
  nodes(list, 'button').find(b => b.children.includes('dreamView')).props.onClick();
  assert.deepEqual(f.opened, ['old-session']);
  nodes(list, 'input')[1].props.onChange();
  list = f.draw(listElement().type, listElement().props, local);
  await nodes(list, 'button').find(b => b.children.includes('dreamApply')).props.onClick();
  assert.deepEqual(posts.at(-1), { action: 'confirm', key: 'system', runId: 'd_000000000000000002', accept: [0], decline: [1] });
  cleanup(); pageCleanup();
});

test('session memo copy distinguishes conditional maintenance, inactive modes and record origins', async () => {
  const center = await readFile(new URL('./ui/center.js', import.meta.url), 'utf8');
  const {centerHintKey, memoryKindLabel} = vm.runInNewContext(`${center}\n({centerHintKey, memoryKindLabel})`);
  let module, copy;
  vm.runInNewContext(src, {window:{__ModuleLoader__:{load:m=>module=m}}});
  module.factory(()=>({})).apply({effect:fn=>fn(), inputTriggers:{registerSource(){}}, slots:{inject(){}},
    locale:{register:(_,dict)=>{copy=dict;},bind:()=>k=>k}});
  for (const lang of ['zh','en']) {
    const t = key => copy[lang][key];
    assert.equal(t('memoScope'), lang==='zh' ? '会话备忘' : 'Session memos');
    assert.ok(t('memoDiscover').includes(t('memoScope')));
    assert.match(t(centerHintKey('library','session','standard')), /JEV.*自动备忘/u);
    for (const mode of ['explicit','local','paused']) {
      assert.match(t(centerHintKey('library','session',mode)), /不自动维护|disables automatic/u);
    }
    assert.match(t('memoReview'), /纠错与历史|corrections & history/u);
    assert.ok(t('memoEmpty'));
    assert.match(t(centerHintKey('library','system','standard')), /Dream.*证据|Dream.*evidence/u);
    assert.match(t('dreamHint'), /跨项目.*引文|quotations across projects/u);
    assert.match(t('dreamIntro'), /自动应用.*撤销|automatically applies.*undo/u);
    assert.match(t('dreamNoticeTitle'), /\{promote\}/u);
    const labels = ['original','curated','model-summary','explicit'].map(kind=>memoryKindLabel(kind,lang,t));
    assert.ok(labels.every(Boolean)); assert.equal(new Set(labels).size,4);
  }
  assert.equal(centerHintKey('library','project','standard'),'centerHint');
  assert.equal(centerHintKey('feedback','session','standard'),'centerHint');
});

test('batch synthesis pins the displayed route, requires separate automatic consent and keeps all evidence', async () => {
  const { react, draw } = formHooks();
  const code = await readFile(new URL('./ui/reflection.js', import.meta.url), 'utf8');
  const { ReflectionPanel, ReflectionHistory } = vm.runInNewContext(`${code}\n({ReflectionPanel, ReflectionHistory})`,
    { React: react, h: react.createElement });
  const data = { since: 1, revision: 4, automatic: false, count: 3, items: [] }, posts = [];
  const call = async (action, input) => {
    if (action === 'list') return data;
    posts.push([action, {...input}]);
    return {ok:true};
  };
  const panel = () => draw(ReflectionPanel, {call, scope:'project', lang:'zh'}, [data]);
  const button = label => nodes(panel(), 'button').find(b => b.children.includes(label));
  assert.equal(button('允许批量归纳').props.disabled, true);
  data.route = 'provider/model';
  data.automatic = true;
  assert.equal(button('允许手动和自动批量归纳').props.disabled, false);
  data.automatic = false;
  await button('允许批量归纳').props.onClick();
  data.synthesis = true;
  data.revision++;
  data.items = [{kind:'preference', synthesized:true, text:'summary', evidence:['a','b','c'].map(text=>({text,at:1}))}];
  const item = nodes(panel(), 'article').at(-1);
  assert.match(nodes(item, 'strong')[0].children.join(''), /模型归纳/);
  assert.deepEqual(nodes(nodes(item, 'details')[0], 'p').map(p=>p.children.at(-1)), ['a','b','c']);
  await button('允许自动复核并批量归纳').props.onClick();
  data.automatic = true;
  data.revision++;
  assert.match(JSON.stringify(panel()), /同时关闭自动复核/);
  await button('关闭批量归纳并清除归纳建议').props.onClick();
  assert.deepEqual(posts, [['configure',{synthesis:true,route:data.route,revision:4}],
    ['configure',{automatic:true,revision:5}], ['configure',{synthesis:false,revision:6}]]);
  data.history = [{status:'reviewed',synthesis:true,added:1,messages:3,sessions:2,started:1}];
  const history = ReflectionHistory({data,t:zh=>zh});
  assert.match(JSON.stringify(history), /新增 1 条建议/);
  assert.equal(nodes(history,'details').length, 0);
});

test('collection progress, capacity warnings and backlog acceleration use explicit project consent', async () => {
  const {react,draw}=formHooks();
  const code=await readFile(new URL('./ui/reflection.js',import.meta.url),'utf8');
  const ReflectionPanel=vm.runInNewContext(`${code}\nReflectionPanel`,{React:react,h:react.createElement});
  const posts=[], state=[{since:1,automatic:false,adaptive:false,revision:8,count:399,capacity:500,highWater:400,processed:43,items:[]}];
  let data=state[0];
  const call=async(action,input)=>{
    if(action==='list')return data;
    posts.push([action,{...input}]);
    data={...data,adaptive:input.adaptive,revision:data.revision+1};
    return {ok:true};
  };
  const panel=(lang='zh')=>draw(ReflectionPanel,{call,scope:'project',lang},state);
  const button=label=>nodes(panel(),'button').find(b=>b.children.includes(label));
  assert.match(JSON.stringify(panel()),/已采集 399 \/ 500 条.*已复核 43 条 · 待复核 356 条/);
  assert.doesNotMatch(JSON.stringify(panel()),/采集池已使用|积压加速|NaN|undefined/);
  data.synthesis=true;data.count=400;
  assert.match(JSON.stringify(panel()),/待确认依据独立保留.*最长 30 天.*已归纳 43 条 · 待归纳 357 条.*采集池已使用 80%/);
  data.automatic=true;
  assert.match(JSON.stringify(panel()),/积压加速已关闭.*不足 48 条为 12 小时.*48–119 条为 6 小时.*120–239 条为 3 小时.*240 条起为 1 小时.*预算.*费用/);
  await button('允许积压加速').props.onClick();
  data.count=500;
  assert.match(JSON.stringify(panel()),/采集池已满.*继续采集.*积压加速已开启/);
  assert.match(JSON.stringify(panel('en')),/Pool full.*Backlog acceleration on.*increase model costs/);
  await button('关闭积压加速').props.onClick();
  assert.deepEqual(posts,[['configure',{adaptive:true,revision:8}],['configure',{adaptive:false,revision:9}]]);
  delete data.adaptive; delete data.processed;
  assert.doesNotMatch(JSON.stringify(panel()),/NaN|undefined|积压加速/);
});

test('related context requires separate consent and assistant replies never count as evidence', async () => {
  const { react, draw } = formHooks();
  const code = await readFile(new URL('./ui/reflection.js', import.meta.url), 'utf8');
  const { ReflectionPanel, ReflectionHistory } = vm.runInNewContext(`${code}\n({ReflectionPanel, ReflectionHistory})`,
    { React: react, h: react.createElement });
  const posts = [], state = [{since:1, automatic:true, revision:7, count:1, items:[]}];
  let data = state[0];
  const call = async (action,input) => {
    if(action==='list') return data;
    posts.push([action,{...input}]);
    data = {...data,context:input.context,revision:data.revision+1};
    return {ok:true};
  };
  const panel = (lang='zh') => draw(ReflectionPanel,{call,scope:'project',lang},state);
  const button = label => nodes(panel(),'button').find(b=>b.children.includes(label));
  assert.equal(button('允许使用相关上下文'),undefined);
  data.synthesis = true;
  assert.match(JSON.stringify(panel()),/相关上下文已关闭.*600 字符.*不回读历史.*已绑定模型.*费用/);
  assert.match(JSON.stringify(panel()),/1 条用户消息.*按原话.*2–4 条用户消息/);
  await button('允许使用相关上下文').props.onClick();
  assert.match(JSON.stringify(panel()),/清除暂存的回复及依赖这些回复的待确认建议/);
  const kinds = ['business','architecture','design','knowledge','workflow'];
  data.items = kinds.map(kind=>({kind,token:kind,synthesized:true,text:'decision',evidence:[{at:1,text:'decision',context:'<assistant>'}]}));
  const items = nodes(panel(),'article').slice(-5);
  assert.deepEqual(items.map(item=>nodes(item,'strong')[0].children.at(-1)),['业务规则','架构决策','设计决策','项目知识','工作流程']);
  assert.deepEqual(nodes(items[0],'summary')[0].children,['原文依据 · 1 条用户消息']);
  assert.deepEqual(nodes(items[0],'p').map(p=>p.children.at(-1)),['decision','decision']);
  assert.equal(nodes(items[0],'aside')[0].children.at(-1),'<assistant>');
  assert.match(JSON.stringify(items[0]),/助手回复.*非证据/);
  assert.match(JSON.stringify(panel('en')),/Evidence · 1 user message".*Assistant reply .*not evidence/);
  await button('关闭并清除相关上下文').props.onClick();
  assert.deepEqual(posts,[['configure',{context:true,revision:7}],['configure',{context:false,revision:8}]]);
  assert.ok(button('允许使用相关上下文'));
  data.history = [{started:1,status:'reviewed',pairs:[{refs:[],values:{preference:0,correction:0,experience:0}}]}];
  await button('学习历史').props.onClick();
  const history = ReflectionHistory(nodes(panel(),ReflectionHistory)[0].props);
  assert.equal(nodes(history,'span').length,3);
});

test('memory center keeps three tabs and retains linked workspace scope',async()=>{
  const {react,draw}=formHooks();
  react.useCallback=fn=>fn;
  const code=await readFile(new URL('./ui/center.js',import.meta.url),'utf8');
  const MemoryCenter=vm.runInNewContext(`${code}\nMemoryCenter`,{React:react,h:react.createElement,
    LibraryPanel:()=>{},FeedbackPanel:()=>{},ReflectionPanel:()=>{}});
  for(const [lang,labels] of [['zh',['记忆库','召回','学习建议']],['en',['Library','Recall','Suggestions']]]){
    const view=draw(MemoryCenter,{t:()=>lang},['library','project',{scopes:['project','workspace'],mode:'standard'}]);
    assert.deepEqual(nodes(view,'button').map(b=>b.children[0]),labels);
    assert.deepEqual(nodes(view,'option').map(o=>o.props.value),['project','workspace']);
  }
});

test('memory center uses a native sidebar page and header utility, not a composer dock',()=>{
  let module,tab;const slots=[];
  vm.runInNewContext(src,{window:{__ModuleLoader__:{load:m=>module=m}}});
  const plugin=module.factory(()=>({}));
  plugin.apply({effect:fn=>fn(), locale:{register(){},bind:()=>k=>k},inputTriggers:{registerSource(){}},
    sidebarRight:{},sidebarRightTabs:{register:def=>{tab=def;}},slots:{inject:(_,fn)=>fn(),register:def=>slots.push(def)}});
  assert.equal(tab.kind,'auto-memory-center');assert.equal(tab.keepMounted,true);
  assert.ok(slots.some(s=>s.name==='sidebar.right.pane.tab'&&s.key===tab.id));
  assert.ok(slots.some(s=>s.name==='conversation.session.header.utilities'&&s.id===tab.id));
  assert.deepEqual(slots.filter(s=>s.name==='conversation.input.dock').map(s=>s.id),['auto-memory.tasks']);
});
