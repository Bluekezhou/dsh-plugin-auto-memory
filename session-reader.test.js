import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createSessionReader} from './session-reader.js';
const user=(seq,text)=>({type:'user/message',seq,surfaceOp:'append',data:{id:'u'+seq,source:{kind:'user'},role:'user',content:[{type:'text',text}]}});
const assistant=(seq,text)=>({type:'assistant/message',seq,surfaceOp:'append',data:{message:{id:'a'+seq,role:'assistant',source:{kind:'model'},content:[{type:'reasoning',text:'invisible'},{type:'text',text}]}}});
const path='/host/opaque/v9.jsonl.zst';
function setup(events,event=events.at(-1),inherited=0){
  const header={id:'current',cwd:'/work'},session={id:header.id,header,isOwnSeq:seq=>seq>=inherited},calls=[];
  const stat={header,location:{kind:'jsonl',path},sizeBytes:1024};
  const handle={id:header.id,header,inheritedEventCount:inherited,read:async(offset,length)=>{calls.push(['read',offset,length]);return {events:events.slice(offset,offset+length)};},close:async()=>{calls.push('close');}};
  const store={stat:async id=>{calls.push(['stat',id]);return stat;},open:async(id,access)=>{calls.push(['open',id,access]);return handle;}};
  const ctx={get:k=>k==='sessions'?{flush:async s=>{assert.equal(s,session);calls.push('flush');}}:store};
  return {calls,stat,handle,make:opts=>createSessionReader({ctx,session,event,...opts})};
}
test('persisted history before live window is searchable; never opens model paths or reads past trigger',async()=>{
  const events=Array.from({length:153},(_,seq)=>seq===1?assistant(seq,'Earlier choice was cedar.'):user(seq,'Topic number '+seq));
  const h=setup(events,events[150],1),r=await h.make();assert.equal(r.path,path);
  assert.deepEqual(h.calls,['flush',['stat','current'],['open','current','read'],['read',1,150],'close']);
  assert.deepEqual(r.search('CEDAR').hits.map(x=>x.seq),[1]);assert.equal(r.latestAssistantSeq,1);
  assert.deepEqual(r.around(1,99,0).map(x=>x.id),['s1']); const row=r.read('s1');
  assert.deepEqual(row.source,{sessionId:'current',seq:1,kind:'assistant',sha256:createHash('sha256').update(row.text).digest('hex')});
  assert.equal(r.read('e1').id,'e1');assert.equal(r.read('e1').source.seq,150);
  assert.equal(r.read('s151'),null);assert.equal(r.read('s0'),null);assert.deepEqual(r.around(151),[]);
  assert.deepEqual(r.search('invisible').hits,[]);assert.deepEqual(r.list(),[{id:'s1',kind:'assistant'}]);
  const a=r.search('Topic',40),b=r.search('Topic',40,a.nextCursor);assert.equal(a.hits.length,8);assert.ok(Math.max(...b.hits.map(x=>x.seq))<Math.min(...a.hits.map(x=>x.seq)));assert.ok(a.hits[0].seq<40);
});
test('privacy fence gates assistant echoes until next eligible direct user; filter every surface',async()=>{
 const events=[user(0,'Project colors'),assistant(1,'Private choice'),assistant(2,'Old color persists'),user(3,'Project style guide'),assistant(4,'Current color is green'),assistant(5,'password: hunter2'),user(6,'Remember the current color')];
 const r=await setup(events).make({minSeq:2});assert.deepEqual(r.around(3,12,12).map(x=>x.id),['s3','s4','s6']);assert.deepEqual(r.search('old').hits,[]);assert.deepEqual(r.search('hunter').hits,[]);assert.equal(r.read('s2'),null);assert.equal(r.latestAssistantSeq,5);assert.deepEqual(r.list().map(x=>x.id),['s4']);
});
test('rewrite barriers clear historical evidence; mismatched trigger or persistence identity fails closed',async()=>{
 const events=[user(0,'Earlier retained wording'),{seq:1,type:'session/test',surfaceOp:'replace'},user(2,'Remember the new decision')];
 const r=await setup(events).make();assert.deepEqual(r.search('earlier').hits,[]);assert.equal(r.read('s0'),null);
 const h=setup(events,user(2,'different trigger'));assert.equal(await h.make(),null);assert.ok(h.calls.includes('close'));
 for(const change of [s=>s.header={id:'other',cwd:'/work'},s=>s.location.path='relative',s=>s.sizeBytes=100_000_000]){const h=setup(events);change(h.stat);assert.equal(await h.make(),null);assert.ok(!h.calls.some(x=>x[0]==='open'));}
 const h2=setup(events);assert.equal(await h2.make({signal:AbortSignal.abort()}),null);assert.deepEqual(h2.calls,[]);
});
