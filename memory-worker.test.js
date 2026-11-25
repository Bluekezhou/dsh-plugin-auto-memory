import test from 'node:test';
import assert from 'node:assert/strict';
import {runMemoryWorker,isInvalidCheck} from './memory-worker.js';

const text = '【来自飞书】\n\n记住刚才飞书菜单怎么配';
const original = '飞书菜单只显示常用会话，不显示归档会话。';
const rows = [{id:'e1',kind:'user',text}, {id:'e2',kind:'assistant',text:original}];
const save = {action:'save',text:'飞书菜单不展示归档会话，只列常用会话。',tags:['飞书菜单'],sources:[{id:'e2',quote:original}]};
const list = {action:'list'}, read = {action:'read',id:'e2'};
const note = {id:'m_123abc',version:2,text:'飞书菜单显示最近会话。',tags:['飞书']};
function setup(actions,{items=rows,signal,onInvalid}={}) {
  const calls=[], reads=[];
  const evidence = {list:()=>items.map(r=>({...r, source:{path:'/private/path'}})),read:id=>{reads.push(id);return items.find(r=>r.id===id);}};
  const llm = {async *stream(request) {
    calls.push(request); const a=actions[calls.length-1];
    if (a === undefined) throw Error('No more replies');
    yield {type:'text-delta',text:JSON.stringify(a)}; yield {type:'finish',reason:{kind:'stop'}};
  }};
  return {calls,reads,run:(args={})=>runMemoryWorker({text,evidence,known:[note],options:{provider:'session-route',model:'current',llm,signal,onInvalid},...args})};
}

test('list and read over the configured model; identifiers are resolved by the host',async()=>{
  const h=setup([list,read,save]);
  assert.deepEqual(await h.run(),{...save,sourceIds:['e2']}); assert.deepEqual(h.reads,['e2']);
  assert.equal(h.calls.length,3);
  assert.ok(h.calls.every(c=>c.provider==='session-route' && c.model==='current' && !c.tools));
  assert.ok(!JSON.stringify(h.calls).includes('/private/path'));
  assert.ok(!JSON.stringify(h.calls[1]).includes(original));
  assert.ok(JSON.stringify(h.calls[2]).includes(original));
  assert.ok(JSON.stringify(h.calls[0]).includes(note.text));
});

test('updates require the visible original id/version; exact duplicates are not new saves', async()=>{
  const update={...save,action:'update',id:note.id,expectedVersion:2};
  assert.deepEqual(await setup([list,read,update]).run(),{...update,sourceIds:['e2']});
  for (const a of [{...update,expectedVersion:1},{...update,id:'m_other'},{...save,id:note.id},{...save,scope:'system'},{...update,scopeSource:'explicit'}]) assert.deepEqual(await setup([list,read,a]).run(),{action:'skip',reason:'invalid'});
  for (const actions of [[list,read,{...save,text:note.text}],[{action:'skip',reason:'duplicate',id:note.id}]]) assert.deepEqual(await setup(actions).run(),{action:'skip',reason:'duplicate'});
  assert.deepEqual(await setup([{action:'skip',reason:'duplicate',id:'m_unknown'}]).run(),{action:'skip',reason:'invalid'});
});

test('only evidence actually opened and literal excerpts qualify; unsafe or unknown actions are inert',async()=>{
  const ref=save.sources[0];
  for (const actions of [[save],[read,save],[list,{action:'read',id:'../../secrets'}],[list,read,{...save,sources:[{...ref,quote:'this is fabricated'}]}],
    [list,read,{...save,sources:[{...ref,id:'e1'}]}],[list,read,{...save,sources:[ref,ref]}],[list,read,{...save,tags:['private']} ]]) {
    assert.deepEqual(await setup(actions).run(),{action:'skip',reason:'invalid'});
  }
  const h=setup([list,read,save],{items:[rows[0],{...rows[1],text:'sensitive API key: value'}]});
  assert.deepEqual(await h.run(),{action:'skip',reason:'invalid'}); assert.ok(!JSON.stringify(h.calls).includes('API key: value'));
});

test('ambiguous references can clarify; unsafe or cancelled jobs fail before egress',async()=>{
  const clarify={action:'clarify',question:'你希望记住哪一套菜单配置？'};
  assert.deepEqual(await setup([list,clarify]).run(),clarify);
  for (const [txt,signal] of [[text,AbortSignal.abort()],['记住 API key: private']]) {
    const h=setup([],{signal}); assert.deepEqual(await h.run({text:txt}),{action:'skip',reason:signal?'unavailable':'no-evidence'});assert.equal(h.calls.length,0);
  }
});

test('limits actions to eight, even when more evidence exists',async()=>{
  const items=Array.from({length:12},(_,i)=>({id:`e${i+1}`,kind:'user',text:'可引用的普通内容。'}));
  const h=setup([list,...items.map(({id})=>({action:'read',id}))],{items});
  assert.deepEqual(await h.run(),{action:'skip',reason:'no-evidence'});assert.equal(h.calls.length,8);
});

test('bounded safe topic hints allow navigation without leaking unvetted metadata',async()=>{
  const items=[{...rows[0],hint:'secret: do not send'},{...rows[1],hint:'飞书菜单\nshould not appear'}];
  const h=setup([list,read,save],{items});assert.equal((await h.run()).action,'save');
  const directory=JSON.parse(h.calls[1].messages.at(-1).content[0].text).observation;
  assert.deepEqual(directory,[{id:'e1',kind:'user'},{id:'e2',kind:'assistant',hint:'飞书菜单'}]);
});

test('a clarification reply may be phrased as a question',async()=>{
  const items=[{id:'reply',kind:'user',text:'能改成只显示常用会话吗？'},...rows];
  const h=setup([list,{action:'read',id:'reply'},{...save,sources:[{id:'reply',quote:items[0].text}]}],{items});
  assert.equal((await h.run({text:`${text}\n用户补充：${items[0].text}`})).action,'save');
  assert.deepEqual(await setup([]).run(),{action:'skip',reason:'transport'});
});

// Round and action are host-derived; no raw evidence or model strings may leak.
test('invalid results emit exactly one bounded diagnostic for each validation branch', async()=>{
  const proposal = fields => [list,read,{...save,...fields}];
  const ref = save.sources[0], quote = q => proposal({sources:[{...ref,quote:q}]});
  for (const [check,action,actions,args] of [
    ['known-not-array','unknown',[],{known:null}],
    ['response-shape','unknown',[null]],
    ['scope-forbidden','unknown',[{scope:'system',action:'arbitrary model text'}]],
    ['list-repeated','list',[list,list]], ['read-not-listed','read',[read]], ['read-repeated','read',[list,read,read]],
    ['duplicate-not-known','skip',[{action:'skip',reason:'duplicate'}]], ['skip-reason','skip',[{action:'skip'}]],
    ['clarify-question','clarify',[{action:'clarify'}]], ['note-text','save',proposal({text:''})],
    ['note-tags','save',proposal({tags:[]})], ['sources-count','save',proposal({sources:[]})],
    ['source-not-read','save',[save]], ['source-repeated','save',proposal({sources:[ref,ref]})],
    ['quote-unsafe','save',quote(null)], ['quote-length','save',quote('菜单')], ['quote-not-found','save',quote('不存在的原文')],
    ['save-target-forbidden','save',proposal({id:note.id})], ['update-target-mismatch','update',proposal({action:'update'})],
  ]) {
    const events=[];
    const result=await setup(actions,{onInvalid:event=>{events.push(event);throw Error('logger unavailable');}}).run(args);
    assert.deepEqual(result,{action:'skip',reason:'invalid'},check);
    assert.deepEqual(events,[{round:actions.length,action,check}],check);
    assert.equal(isInvalidCheck(check),true,check);
  }
  assert.equal(isInvalidCheck('arbitrary model text'),false);
});

test('invalid telemetry accepts rejected promises, stops at round eight, and excludes other outcomes',async()=>{
  const items=Array.from({length:6},(_,i)=>({id:`e${i+1}`,kind:'user',text:original}));
  const events=[], onInvalid=e=>{events.push(e);return Promise.reject(Error('telemetry unavailable'));};
  const actions=[list,...items.map(({id})=>({action:'read',id})),read];
  assert.deepEqual(await setup(actions,{items,onInvalid}).run(),{action:'skip',reason:'invalid'});
  assert.deepEqual(events,[{round:8,action:'read',check:'read-repeated'}]);
  for(const run of [[list,read,save],[{action:'unknown'}],[],[{action:'skip',reason:'non-durable'}]])
    await setup(run,{onInvalid}).run();
  assert.equal(events.length,1);
});
