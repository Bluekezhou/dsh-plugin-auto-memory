import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createRestore, installRestore } from './restore.js';

const row = { text: '本次会话使用短句。', tags: ['表达'], kind: '模型总结', audit: 'must not leak' };
const config = Object.freeze({provider:'local',model:'test'});
const signal = new AbortController().signal;
const request = (fn,session,next=async()=>config,s=signal) => fn({agent:{session},signal:s,turn:3,step:6},next);
function host() {
  const ctx = { effect(fn) { this.dispose = fn(); }, on(event,fn,opts) {
    assert.equal(event,'agent/request'); assert.equal(opts.prepend,true); this.listener=fn;
  }, sessionProjections: { async register(def) { return { stateOf: s =>
    s.log.reduce(def.apply,def.init({},s.inherited ?? 0)) }; } } };
  return ctx;
}
function fresh(log=[]) { return {log, append(type,data,opts) {
  const event={seq:log.length,type,data,...opts}; log.push(event); return event;
}}; }
const message = (text,source) => ({role:'user',id:crypto.randomUUID(),source,content:[{type:'text',text}]});
function compact(s,id='c') {
  const old=s.append('user/message',message('old',{kind:'user'}),{surfaceOp:'append'});
  const a=s.append('compaction/start',{turn:null,compactionId:id});
  const b=s.append('compaction/summary',{compactionId:id,summary:[{type:'text',text:'summary'}],shadowedRange:{start:old.seq,end:old.seq},shadowedSeqs:[old.seq],shadowedTokenCount:8,provider:'test',model:'test'});
  s.append('user/message',message('summary',{kind:'compact-checkpoint',compactionId:id}),{surfaceOp:{op:'replace',startSeq:old.seq,endSeq:old.seq},sourceEventSeqs:[a.seq,b.seq,old.seq]});
  s.append('compaction/end',{turn:null,compactionId:id});
}
const receipts = s => s.log.filter(e=>e.data.source?.form==='restore');

test('latest checkpoint is read after routing, even in an empty continuation/retry; commit once per epoch across reload',async()=>{
  const s=fresh(),ctx=host(); let reads=0;
  await installRestore(ctx,session=>{assert.equal(session,s);++reads;return [row,{...row,text:'secret=abc123'}];});
  assert.equal(await request(ctx.listener,s),config); assert.equal(reads,0);
  assert.equal(await request(ctx.listener,s,async()=>{compact(s);return config;}),config);
  const [first]=receipts(s); assert.equal(first.surfaceOp,'append'); assert.equal(first.data.source.kind,'auto-memory');
  assert.match(first.data.content[0].text,/本次会话使用短句/);assert.doesNotMatch(first.data.content[0].text,/secret|audit|must not leak/);
  const replay=fresh(structuredClone(s.log)); const fn=await createRestore(host(),()=>{++reads;return [row];});
  await request(fn,replay); assert.equal(reads,1);compact(replay,'second');
  await Promise.all([request(fn,replay),request(fn,replay)]); assert.equal(receipts(replay).length,2); assert.equal(reads,2);
});

test('failed/aborted routing, unload and uncommitted append leave pending history retryable',async()=>{
  const s=fresh();compact(s);const ctx=host(),fn=await createRestore(ctx,()=>[row]);
  await assert.rejects(request(fn,s,()=>{throw Error('route');}),/route/);
  const abort=new AbortController();await request(fn,s,async()=>{abort.abort();return config;},abort.signal);
  const append=s.append;s.append=()=>{throw Error('before commit');}; await request(fn,s);s.append=append;
  await request(fn,s,async()=>{ctx.dispose();return config;});assert.equal(receipts(s).length,0);
  const replay=fresh(structuredClone(s.log));await request(await createRestore(host(),()=>[row]),replay);assert.equal(receipts(replay).length,1);
});

test('non-compaction replacement, failed summary, fork prefix, completed no-pin attempt do not restore',async()=>{
  const s=fresh();compact(s);s.inherited=s.log.length;
  s.append('user/message',message('summary',{kind:'compact-checkpoint'}),{surfaceOp:'append'});
  s.append('system/message',{}, {surfaceOp:{op:'replace',startSeq:0,endSeq:0}});
  s.append('compaction/end',{error:'cancelled'});
  s.append('compaction/prune',{shadowedSeqs:[3]}); // no matching replacement
  const fn=await createRestore(host(),()=>[row]);await request(fn,s);assert.equal(receipts(s).length,0);
  compact(s);await request(await createRestore(host(),()=>[]),s);s.append('assistant/message',{}, {surfaceOp:'append'});
  await request(fn,s);assert.equal(receipts(s).length,0);
  s.append('compaction/prune',{shadowedSeqs:[3]});s.append('tool/result',{}, {surfaceOp:{op:'replace',startSeq:3,endSeq:3},sourceEventSeqs:[3]});
  await request(fn,s);assert.equal(receipts(s).length,1);
});

test('installed DSH: committed message enters actual deriveMessages; a fresh registry and restored Session do not duplicate it',
  {skip:!process.env.DSH_INSTALL_DIR && 'requires DSH installation'},async()=>{
  const r=createRequire(join(process.env.DSH_INSTALL_DIR,'package.json'));
  const {Context}=r('@deepseek-ai/cordis'),{Session}=r('@deepseek-ai/dsh-session-store');
  const {SessionProjectionRegistry}=r('@deepseek-ai/dsh-session-projection');
  const data = r('@deepseek-ai/dsh-session-data');
  async function realHost() {
    const ctx=new Context();
    new data.SessionDataService(ctx);
    await ctx.plugin(SessionProjectionRegistry);
    return ctx;
  }
  function session(ctx, log, header) {
    const id='restore-test';
    const {buildSessionHeader,checkSessionLog}=r('@deepseek-ai/dsh-session');
    const checked=checkSessionLog(id,header ?? buildSessionHeader(id),log,undefined,'snapshot');
    return Session.fromData(new data.ArraySessionData(checked,ctx.sessionData),{mode:log?'restore':'create'});
  }
  const first=await realHost(),s=session(first);compact(s);
  const fn=await createRestore(first,()=>[row]);await request(fn,s);
  const messages=s.deriveMessages();assert.deepEqual(messages.map(m=>m.source.kind),['compact-checkpoint','auto-memory']);
  const log=Array.from({length:s.seq},(_,i)=>s.eventAt(i));const second=await realHost(),restored=session(second,structuredClone(log),s.header);
  const reopenSeq=restored.seq;
  await request(await createRestore(second,()=>[row]),restored);
  assert.deepEqual(restored.deriveMessages(),messages);assert.equal(restored.seq,reopenSeq);
});
