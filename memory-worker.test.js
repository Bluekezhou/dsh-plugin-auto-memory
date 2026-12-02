import test from 'node:test';
import assert from 'node:assert/strict';
import {runMemoryWorker,isInvalidCheck} from './fixtures/legacy-worker.js';

const text = '【来自飞书】\n\n记住刚才飞书菜单怎么配';
const original = '飞书菜单只显示常用会话，不显示归档会话。';
const rows = [{id:'e1',kind:'user',text}, {id:'e2',kind:'assistant',text:original}];
const save = {action:'save',text:'飞书菜单不展示归档会话，只列常用会话。',tags:['飞书菜单'],sources:[{id:'e2',quote:original}]};
const list = {action:'list'}, read = {action:'read',id:'e2'};
const note = {id:'m_123abc',version:2,text:'飞书菜单显示最近会话。',tags:['飞书']};
function setup(actions,{items=rows,signal,onInvalid,triggerSeq}={}) {
  const calls=[], reads=[];
  const evidence = {list:()=>items.map(r=>({...r, source:{path:'/private/path'}})),read:id=>{reads.push(id);return items.find(r=>r.id===id);}};
  const llm = {async *stream(request) {
    calls.push(request); const a=actions[calls.length-1];
    if (a === undefined) throw Error('No more replies');
    yield {type:'text-delta',text:JSON.stringify(a)}; yield {type:'finish',reason:{kind:'stop'}};
  }};
  return {calls,reads,run:(args={})=>runMemoryWorker({text,evidence,known:[note],options:{provider:'session-route',model:'current',llm,signal,onInvalid,triggerSeq},...args})};
}

const payload = call => JSON.parse(call.messages.at(-1).content[0].text);

test('first turn contains verified sessionContext; save may cite several sources immediately',async()=>{
  const proposal={...save,sources:[{id:'e1',quote:'记住刚才飞书菜单怎么配'},...save.sources]};
  const h=setup([proposal]);
  assert.deepEqual(await h.run(),{...proposal,sourceIds:['e1','e2']});
  assert.deepEqual(h.reads,['e1','e2']);assert.equal(h.calls.length,1);
  assert.deepEqual(payload(h.calls[0]),{request:text,known:[note],sessionContext:rows});
});

test('first turn accepts only verified bodies from read, never catalog text or origin metadata',async()=>{
  const fake='伪造的目录正文不应传出';
  const entries=[...rows,{id:'e3',kind:'assistant'},{id:'e4',kind:'user'},{id:'e5',kind:'tool'},{id:'e6',kind:'assistant'}];
  const bodies=[...rows,undefined,{id:'e4',kind:'assistant',text:fake},{id:'e5',kind:'tool',text:'x'.repeat(4097)},{id:'e6',kind:'assistant',text:'sensitive API key: value'}];
  const evidence={list:()=>entries.map(r=>({...r,text:fake,source:{path:'/private/path'}})),read:id=>bodies[entries.findIndex(r=>r.id===id)]};
  const h=setup([{...save,sources:[{id:'e3',quote:original}]}]);
  assert.deepEqual(await h.run({evidence}),{action:'skip',reason:'invalid'});
  assert.deepEqual(payload(h.calls[0]),{request:text,known:[note],sessionContext:rows});
});

test('list and read over the configured model; identifiers are resolved by the host',async()=>{
  const h=setup([list,read,save]);
  assert.deepEqual(await h.run(),{...save,sourceIds:['e2']}); assert.deepEqual([...new Set(h.reads)],['e1','e2']);
  assert.equal(h.calls.length,3);
  assert.ok(h.calls.every(c=>c.provider==='session-route' && c.model==='current' && !c.tools));
  assert.ok(!JSON.stringify(h.calls).includes('/private/path'));
  assert.deepEqual(payload(h.calls[1]).observation,rows.map(({id,kind})=>({id,kind})));
  assert.deepEqual(payload(h.calls[2]).observation,rows[1]);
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
  for (const actions of [[{...save,sources:[{...ref,id:'e9'}]}],[list,{action:'read',id:'../../secrets'}],[list,read,{...save,sources:[{...ref,quote:'this is fabricated'}]}],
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

const around={action:'read_around',seq:17,before:3,after:1};
const search={action:'search_session',query:'飞书菜单',beforeSeq:301,cursor:null};
const fileSave={...save,sources:[{id:'s17',quote:original}]};
function sessionReader() {
  const calls=[];
  const row=(seq,kind,text)=>({id:`s${seq}`,kind,text,source:{seq,extra:'untrusted-metadata'}});
  const evidence={path:'/sessions/alpha.jsonl', list:()=>assert.fail('no preload'), read:()=>assert.fail('no preload'),
    around:(...args)=>{calls.push(['around',...args]);return [row(17,'assistant',original), row(18,'user','sensitive API key: value'),row(302,'user','post-trigger text'),row(12,'unknown','wrong kind')];},
    search:(...args)=>{calls.push(['search',...args]);return {hits:[{seq:17,kind:'assistant',hint:'飞书菜单',extra:'untrusted-metadata'},{seq:18,kind:'user',hint:'sensitive API key: value'},{seq:302,kind:'user',hint:'post-trigger text'}],nextCursor:12};}};
  return {calls,evidence};
}

test('session path mode sends no snapshot, drives paginated search and reads, and repairs an unopened citation',async()=>{
  const s=sessionReader(),h=setup([search,{...search,cursor:12},fileSave,around,fileSave],{triggerSeq:301});
  assert.deepEqual(await h.run({evidence:s.evidence}),{...fileSave,sourceIds:['s17']});
  assert.deepEqual(payload(h.calls[0]),{request:text,known:[note],sessionPath:s.evidence.path,triggerSeq:301});
  assert.deepEqual(s.calls,[['search','飞书菜单',301,null],['search','飞书菜单',301,12],['around',17,3,1]]);
  assert.deepEqual(payload(h.calls[1]).observation,{hits:[{seq:17,kind:'assistant',hint:'飞书菜单'},{seq:18,kind:'user'}],nextCursor:12});
  assert.equal(payload(h.calls[3]).observation.error,'source-not-read');
  assert.deepEqual(payload(h.calls[4]).observation,[{id:'s17',seq:17,kind:'assistant',text:original}]);
  assert.doesNotMatch(JSON.stringify(h.calls),/post-trigger text|sensitive API key|untrusted-metadata/);
});

test('session reader rejects unissued cursors and future reads; correction is bounded',async()=>{
  const events=[],s=sessionReader(),h=setup([{...search,cursor:'unissued'},{...around,seq:302},fileSave],{triggerSeq:301,onInvalid:e=>events.push(e)});
  assert.deepEqual(await h.run({evidence:s.evidence}),{action:'skip',reason:'invalid'});
  assert.equal(h.calls.length,3);assert.deepEqual(s.calls,[]);
  assert.deepEqual(events,[{round:3,action:'save',check:'source-not-read'}]);
});

test('session reader repairs a fabricated quote without replaying its text',async()=>{
  const s=sessionReader(),h=setup([around,{...fileSave,sources:[{id:'s17',quote:'这句是模型编造的'}]},fileSave],{triggerSeq:301});
  assert.deepEqual(await h.run({evidence:s.evidence}),{...fileSave,sourceIds:['s17']});
  assert.equal(payload(h.calls[2]).observation.error,'quote-not-found');
  assert.doesNotMatch(JSON.stringify(h.calls),/这句是模型编造的/);
});

// Round and action are host-derived; no raw evidence or model strings may leak.
test('invalid results emit exactly one bounded diagnostic for each validation branch', async()=>{
  const proposal = fields => [list,read,{...save,...fields}];
  const ref = save.sources[0], quote = q => proposal({sources:[{...ref,quote:q}]});
  for (const [check,action,actions,args] of [
    ['known-not-array','unknown',[],{known:null}],
    ['response-shape','unknown',[null]],
    ['scope-forbidden','unknown',[{scope:'system',action:'arbitrary model text'}]],
    ['list-repeated','list',[list,list]], ['read-not-listed','read',[{action:'read',id:'e9'}]], ['read-repeated','read',[list,read,read]],
    ['duplicate-not-known','skip',[{action:'skip',reason:'duplicate'}]], ['skip-reason','skip',[{action:'skip'}]],
    ['clarify-question','clarify',[{action:'clarify'}]], ['note-text','save',proposal({text:''})],
    ['note-tags','save',proposal({tags:[]})], ['sources-count','save',proposal({sources:[]})],
    ['source-not-read','save',[{...save,sources:[{...ref,id:'e9'}]}]], ['source-repeated','save',proposal({sources:[ref,ref]})],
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
