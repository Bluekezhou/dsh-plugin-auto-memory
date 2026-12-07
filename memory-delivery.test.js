import test from 'node:test';import assert from 'node:assert/strict';import {createMemoryTasks} from './memory-delivery.js';
function setup(t,ttl=1000){const s={id:'origin'},other={id:'other'},agent=session=>({session,inject:()=>assert.fail('must not inject'),followup:()=>assert.fail('must not wake')});const services={agents:new Map([[s.id,agent(s)],[other.id,agent(other)]])};let time=0;const tasks=createMemoryTasks({get:k=>services[k]},{now:()=>time,ttl});t.after(tasks.close);return {s,tasks,services,setTime:n=>time=n,expire:()=>time=ttl}}
test('only cancelled web receipts disappear after four seconds',async t=>{
 const {s,tasks,setTime}=setup(t,60000);
 for(const id of ['cancelled','saved'])tasks.observe(s,id,'web');
 await tasks.deliver(s,'cancelled','已取消',{cancelled:true});await tasks.deliver(s,'saved','已保存');
 setTime(3999);assert.equal(tasks.list(s.id)[0].remainingMs,1);
 setTime(4000);assert.deepEqual(tasks.list(s.id).map(c=>c.text),['已保存']);
});
test('web address hints replace only earlier hints in the same session and expire six seconds after replacement',async t=>{
 const {s,tasks,services,setTime}=setup(t,60000),other=services.agents.get('other').session;
 for(const [ss,id] of [[s,'first'],[s,'second'],[s,'normal'],[other,'other']])tasks.observe(ss,id,'web');
 await tasks.deliver(s,'normal','记忆意图判定不可用');await tasks.deliver(s,'first','用法',{addressHint:true});await tasks.deliver(other,'other','另一个会话的用法',{addressHint:true});
 setTime(1500);await tasks.deliver(s,'second','操作不明确',{addressHint:true});
 assert.deepEqual(tasks.list(s.id).map(c=>[c.text,c.remainingMs]),[['操作不明确',6000],['记忆意图判定不可用',undefined]]);
 assert.equal(tasks.list(other.id)[0].remainingMs,4500);setTime(7499);assert.equal(tasks.list(s.id)[0].remainingMs,1);
 setTime(7500);assert.deepEqual(tasks.list(s.id).map(c=>c.text),['记忆意图判定不可用']);
});
const form={text:'此约定要应用到哪个范围？',options:[{label:'系统',value:'system'}]};
test('only explicitly marked interactive Web pages request idle dismissal',async t=>{
 const {s,tasks}=setup(t); tasks.observe(s,'m','web');
 await tasks.publish(s,'m',form,()=>true); assert.equal(tasks.list(s.id)[0].autoDismiss,undefined);
 await tasks.publish(s,'m',{...form,autoDismiss:true},()=>true); assert.equal(tasks.list(s.id)[0].autoDismiss,true);
 await tasks.deliver(s,'m','已保存'); assert.equal(tasks.list(s.id)[0].autoDismiss,undefined);
});
test('web controls update the same task without entering the agent; no cross-session or stale writes',async t=>{const {s,tasks}=setup(t);tasks.observe(s,'original','web');let n=0;await tasks.publish(s,'original',form,async v=>{assert.equal(v,'system');n++;await tasks.deliver(s,'original','已保存');return true});
 const [card]=tasks.list(s.id);assert.equal(tasks.list('other').length,0);for(const [sid,version,value] of [['other',card.version,'system'],[s.id,0,'system'],[s.id,card.version,'anything']])assert.equal(await tasks.act(sid,card.id,version,value,'web'),false);
 assert.deepEqual(await Promise.all([tasks.act(s.id,card.id,card.version,'system','web'),tasks.act(s.id,card.id,card.version,'system','web')]),[true,false]);assert.equal(n,1);const [done]=tasks.list(s.id);assert.equal(done.id,card.id);assert.equal(done.text,'已保存');assert.deepEqual(done.options,[]);
});
test('Feishu callback is bound to an inbound epoch and a single card; Web cannot redeem it',async t=>{const {s,tasks,services}=setup(t);let channel=Symbol(),cb,updates=[],release;
  services.feishuInboundReceipts={channelOf:()=>channel,async task(session,mid,c,f){assert.equal(session,s);assert.ok(['q','fast'].includes(mid));cb=f;return {update(card,handle){updates.push([card.text,card.options.length,typeof handle])},close(){}}}};
  tasks.observe(s,'q',channel);await tasks.publish(s,'q',form,async()=>{await new Promise(r=>{release=r;});await tasks.deliver(s,'q','ok');return true});assert.deepEqual(tasks.list(s.id),[]);
  const answered=cb('system');await new Promise(r=>setTimeout(r,0));
  assert.deepEqual(updates,[['已收到，正在处理…',0,'undefined']],'a slow handler: the answered Feishu card loses its buttons first');
  release();assert.equal(await answered,true);assert.deepEqual(updates.at(-1),['ok',0,'undefined'],'the receipt then replaces the acknowledgement');
  assert.equal(await cb('system'),false,'the spent callback stays spent');
  // A handler that answers at once sends only its receipt: no acknowledgement flash.
  tasks.observe(s,'fast',channel);const before=updates.length;await tasks.publish(s,'fast',form,async()=>{await tasks.deliver(s,'fast','已保存');return true});
  assert.equal(await cb('system'),true);assert.deepEqual(updates.slice(before),[['已保存',0,'undefined']]);
  tasks.observe(s,'z',channel);channel=Symbol();await assert.rejects(tasks.publish(s,'z',form,()=>true));});
test('expired and disposed tasks cannot execute',async t=>{const {s,tasks,expire}=setup(t);tasks.observe(s,'id','web');await tasks.publish(s,'id',form,()=>assert.fail());const [c]=tasks.list(s.id);expire();assert.equal(await tasks.act(s.id,c.id,c.version,'system','web'),false);assert.deepEqual(tasks.list(s.id),[])});
test('a newer web question retires older unanswered questions; receipts stay; a card expires with its dialog step',async t=>{
 const {s,tasks,setTime}=setup(t,60000);
 for(const id of ['old','done','new'])tasks.observe(s,id,'web');
 let oldCalls=0;await tasks.publish(s,'old',form,()=>{oldCalls++;return true;});await tasks.deliver(s,'done','已保存');
 const [oldCard]=tasks.list(s.id);
 await tasks.publish(s,'new',{...form,text:'新问题',expiresInMs:5000},()=>true);
 assert.deepEqual(tasks.list(s.id).map(c=>c.text),['已保存','新问题']);
 assert.equal(await tasks.act(s.id,oldCard.id,oldCard.version,'system','web'),false);assert.equal(oldCalls,0);
 await tasks.deliver(s,'old','旧消息的回执仍可送达');assert.ok(tasks.list(s.id).some(c=>c.text==='旧消息的回执仍可送达'));
 setTime(4999);assert.ok(tasks.list(s.id).some(c=>c.text==='新问题'));
 setTime(5000);assert.ok(!tasks.list(s.id).some(c=>c.text==='新问题'));
});
test('a stale answer explains that nothing was done',async t=>{
 const {s,tasks}=setup(t,60000);tasks.observe(s,'m','web');
 await tasks.publish(s,'m',form,()=>false);const [c]=tasks.list(s.id);
 assert.equal(await tasks.act(s.id,c.id,c.version,'system','web'),false);
 assert.equal(tasks.list(s.id)[0].text,'这个提示已过期或已被新的提示替代，没有执行任何操作。');
});
test('after an answer, the result card hides after eight seconds; unanswered receipts stay',async t=>{
 const {s,tasks,setTime}=setup(t,60000);for(const id of ['asked','plain'])tasks.observe(s,id,'web');
 await tasks.deliver(s,'plain','记忆意图判定不可用');
 await tasks.publish(s,'asked',form,async()=>{await tasks.deliver(s,'asked','未保存：这不是需要长期保留的约定。');return true;});
 const card=tasks.list(s.id).find(c=>c.text===form.text);
 assert.equal(await tasks.act(s.id,card.id,card.version,'system','web'),true);
 assert.deepEqual(tasks.list(s.id).map(c=>[c.text,c.remainingMs]).sort(),[['未保存：这不是需要长期保留的约定。',8000],['记忆意图判定不可用',undefined]]);
 setTime(8000);assert.deepEqual(tasks.list(s.id).map(c=>c.text),['记忆意图判定不可用']);
});
test('a slow handler is acknowledged promptly and its result arrives later',async t=>{
 const s={id:'origin'};const services={agents:new Map([[s.id,{session:s}]])};
 const tasks=createMemoryTasks({get:k=>services[k]},{ackMs:5});t.after(tasks.close);tasks.observe(s,'m','web');
 let finish;const done=new Promise(r=>{finish=r;});
 await tasks.publish(s,'m',form,async()=>{await done;await tasks.deliver(s,'m','已新增记忆：x');return true;});
 const [c]=tasks.list(s.id);
 assert.equal(await tasks.act(s.id,c.id,c.version,'system','web'),true);
 assert.equal(await tasks.act(s.id,c.id,c.version,'system','web'),false,'the answer stays claimed');
 // While the handler runs, a poll must not get the question's buttons back.
 const [waiting]=tasks.list(s.id);
 assert.equal(waiting.id,c.id);assert.notEqual(waiting.version,c.version);
 assert.deepEqual([waiting.text,waiting.options,waiting.remainingMs],['已收到，正在处理…',[],undefined],'a read-only acknowledgement, not a result card');
 assert.equal(await tasks.act(s.id,waiting.id,waiting.version,'system','web'),false,'the acknowledgement has no controls to answer');
 finish();await new Promise(r=>setTimeout(r,5));
 const [result]=tasks.list(s.id);
 assert.equal(result.text,'已新增记忆：x');assert.ok(result.remainingMs>0&&result.remainingMs<=8000,"the handler's receipt replaces the acknowledgement and hides after eight seconds");
});
test('a handler that refuses synchronously is still reported as refused',async t=>{
 const s={id:'origin'};const services={agents:new Map([[s.id,{session:s}]])};
 const tasks=createMemoryTasks({get:k=>services[k]},{ackMs:5});t.after(tasks.close);tasks.observe(s,'m','web');
 await tasks.publish(s,'m',form,async()=>false);const [c]=tasks.list(s.id);
 assert.equal(await tasks.act(s.id,c.id,c.version,'system','web'),false);
});
