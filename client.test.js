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
    return { ok: true, json: async () => ({ ...initial, [stage]: stage === 'TAG' ? fields : { ...initial[stage], ...fields } }) };
  }, react, component => { page = component; });
  function draw(fn, props, local) { states = local; index = 0; return fn(props); }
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
