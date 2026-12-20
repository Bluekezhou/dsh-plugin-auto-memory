import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,realpathSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {registerMemory} from './index.js';
import {scopeKeys} from './scopes.js';
import {createStorage} from './storage-health.js';
import {createRestore} from './restore.js';
import {validateMemos,knownMemos,commitMemos} from './session-memo.js';
import {meta,setMeta} from './library/meta.js';

const hash=text=>createHash('sha256').update(text).digest('hex');
const rule='本会话只做只读检查。';
const auto={action:'maintain',scope:'session',scopeSource:'default',autoMemo:true};
function fixture(t,worker){
  const dir=mkdtempSync(join(tmpdir(),'dsh-auto-memo-'));
  t.after(()=>{assert.equal(dirname(realpathSync(dir)),realpathSync(tmpdir()));rmSync(dir,{recursive:true});});
  const hooks={},notices=[],agents=new Map(),sent=[],log=[],analysis=[];
  const session={id:'memo-test',header:{cwd:dir},isOwnSeq:()=>true,log,append(type,data,opts){log.push({type,data,seq:log.length,...opts});}};
  const agent={session,model:{current:()=>({provider:'p',model:'m'})}};agents.set(session.id,agent);
  const services={profileContext:{dir},agents};
  const ctx={on:(name,fn)=>hooks[name]=fn,get:k=>services[k],effect:fn=>fn(),sessionProjections:{register:def=>({stateOf:s=>s.log.reduce(def.apply,def.init({},0))})}};
  const storage=createStorage(ctx),key=scopeKeys(session).session;
  const reader=registerMemory(ctx,null,async rows=>rows,()=>({}),{
    classifyIntent:async(text,opts)=>{sent.push(opts.activeMemos);return auto;},
    deliver:(...a)=>notices.push(a),taskUI:(...a)=>notices.push(a),
    analysisSink:line=>analysis.push(JSON.parse(line.slice(line.indexOf('{')))),
    worker:worker??(async({text,known,options})=>{
      assert.equal(options.autoMemo,true);
      if(text==='没有足够证据')return {action:'clarify',question:'要保存吗？'};
      const op={action:known.length?(text==='之前的限制已取消'?'retire':'update'):'save',text,tags:['自动备忘','约束'],sources:[{id:'e1',quote:text}]};
      if(known.length)Object.assign(op,{id:known[0].id,expectedVersion:known[0].version});
      return {action:'memo',operations:[op]};
    })
  },storage);
  let seq=0;
  const say=(text,kind='user')=>hooks['session/event'](session,{type:'user/message',surfaceOp:'append',seq:++seq,data:{id:`m${seq}`,role:'user',source:{kind},content:[{type:'text',text}]}});
  return {ctx,session,agent,reader,say,sent,notices,log,analysis,db:fn=>storage.store(key,true,fn)};
}

test('silent memo preserves extraction failure codes without prompting or logging content',async t=>{
  for(const [result,outcome,reason,code] of [
    [{action:'skip',reason:'activation-error'},'failed','model-unavailable','activation-error'],
    [{action:'skip',reason:'timeout'},'failed','model-unavailable','timeout'],
    [{action:'skip',reason:'worker-error'},'failed','model-invalid','worker-error'],
    [{action:'skip',reason:rule},'failed','model-invalid','invalid'],
    [{action:'skip',reason:'no-evidence'},'skipped','no-evidence'],
    [{action:'memo',operations:[]},'skipped','memo-empty'],
  ]){
    const h=fixture(t,async()=>result);
    await h.say(rule);
    const last=h.analysis.at(-1);
    assert.deepEqual([last.stage,last.outcome,last.reason,last.code],['maintain',outcome,reason,code]);
    assert.ok(!JSON.stringify(h.analysis).includes(rule));
    assert.deepEqual(h.notices,[]);
    assert.deepEqual(h.reader.readPinned(h.session),[]);
  }
});

test('silent session-only create, replace, archive; no prompts or generic recalls; replay and compaction',async t=>{
  const h=fixture(t),{reader,session,agent,log}=h;
  const request=async()=>{const fn=await createRestore(h.ctx,reader.readPinned,reader.snapshot);await fn({agent,signal:new AbortController().signal},async()=>({}));};
  await h.say(rule,'session-link');assert.equal(h.sent.length,0);
  await h.say('没有足够证据');assert.deepEqual(h.notices,[]);
  await h.say(rule);
  assert.deepEqual(reader.readPinned(session).map(r=>r.text),[rule]);
  assert.deepEqual(reader.readPinned({...session,id:'other'}),[]);
  assert.equal(reader.listProject(session).total,0);
  assert.deepEqual(await reader.recall(session,'只读检查'),[]);
  await request();await request();assert.equal(log.length,1);
  assert.match(log[0].data.content[0].text,/只读检查/);
  await h.say('本会话改为只审核文档。');assert.deepEqual(h.sent.at(-1),[rule]);
  await request();assert.equal(log.length,2);assert.match(log.at(-1).data.content[0].text,/只审核文档/);
  session.append('user/message',{source:{kind:'compact-checkpoint'}},{surfaceOp:{op:'replace'}});
  await request();await request();assert.equal(log.at(-1).data.source.form,'restore');assert.equal(log.length,4);
  await h.say('之前的限制已取消');await request();await request();
  assert.equal(log.length,5);assert.match(log.at(-1).data.content[0].text,/已失效/);
  assert.doesNotMatch(log.at(-1).data.content[0].text,/审核文档/);
  assert.deepEqual(reader.readPinned(session),[]);assert.deepEqual(h.notices,[]);
  h.db(db=>assert.equal(db.prepare('SELECT count(*) n FROM curated_versions').get().n,2));
});

test('a lock taken while a batch is pending blocks all its changes, including earlier inserts',async t=>{
  const h=fixture(t);await h.say(rule);
  const row=h.db(db=>knownMemos(db)[0]);
  h.db(db=>setMeta(db,row.id,{...meta(db,row),locked:true}));
  const trigger={seq:3,sha256:hash(rule),sessionId:h.session.id,kind:'user'};
  const op={action:'save',text:'审核文档内容',tags:['自动备忘','职责'],sources:[{...trigger,quote:rule}]};
  assert.throws(()=>h.db(db=>commitMemos(db,{operations:[op,{...op,action:'retire',id:row.id,expectedVersion:1}],trigger,requestId:'test',messageId:'a'})),/stale/);
  assert.deepEqual(h.reader.readPinned(h.session).map(r=>r.text),[rule]);
});

test('short agreement needs the exact opened trigger and latest proposal; tool results never suffice',()=>{
  const opened=new Map([['s5',{text:'可以',kind:'user',source:{seq:5}}],['s2',{text:rule,kind:'assistant',source:{seq:2}}]]);
  const input={operations:[{action:'save',text:rule,category:'约束',sources:[{id:'s2',quote:rule}]}]};
  const check=latestAssistantSeq=>validateMemos(input,{opened,triggerSeq:5,latestAssistantSeq,shown:[]}).ok;
  assert.equal(check(2),true);assert.equal(check(3),false);
  opened.get('s2').kind='tool';assert.equal(check(2),false);
  opened.get('s2').kind='assistant';opened.get('s5').text='继续当前任务';assert.equal(check(2),false);
  opened.delete('s5');assert.equal(check(2),false);
});
