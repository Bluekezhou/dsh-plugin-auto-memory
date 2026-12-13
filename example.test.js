import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { registerMemory } from './index.js';
import { recallJev } from './jev.js';
import { scopeKeys } from './scopes.js';
import {projectEvidence} from './dream-evidence.js';
import {createStorage} from './storage-health.js';
import { saveCurrent } from './fixtures/unified-model.js';

const dimensions=['auto_memo','explicit_memory','maintain','forget','lookup','none','scope_session','scope_project','scope_system','scope_unspecified','dependent_assent','memory_offer','guard_private','guard_no_store'];
async function fixture(t,{apiKey='fixture'}={}) {
  const root=mkdtempSync(join(tmpdir(),'dsh-memory-wire-')), store=join(root,'auto-memory');
  for(const name of ['first','second'])mkdirSync(join(root,name));
  t.after(()=>{assert.equal(dirname(root),tmpdir());rmSync(root,{recursive:true,force:true});});
  const passive=[],calls=[], replies=new Map(), workers=[], notices=[], hooks={}, agents=new Map();
  const server=createServer(async(req,res)=>{
    let raw=''; for await(const part of req)raw+=part;
    const body=JSON.parse(raw); calls.push({method:req.method,path:req.url,...body});
    const classifier=Object.hasOwn(body.questions,'maintain');
    const scores=classifier?replies.get(body.state.user_message):{};
    // A missing entry simulates an unavailable classifier (no retry/fallback).
    if(!scores){res.writeHead(503);res.end();return;}
    const answers=Object.fromEntries(Object.keys(body.questions).map(key=>[key,{type:'noul',noul:classifier?(scores[key]??.01):.97}]));
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({answers}));
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const options={baseUrl:`http://127.0.0.1:${server.address().port}/v1`,apiKey,model:'fixture-jev'};
  const ctx={on:(name,fn)=>hooks[name]=fn,get:key=>({agents,profileContext:{dir:root}})[key]};
  const reader=registerMemory(ctx,text=>{passive.push(text);return [{text,tags:['unexpected']}];},recallJev,stage=>{assert.equal(stage,'JEV');return options;},{
    worker:async args=>{workers.push(args.text);return saveCurrent(args);},deliver:async(s,id,text)=>notices.push({s,id,text}),
  });
  function session(id,dir){const s={id,header:{cwd:join(root,dir)},isOwnSeq:()=>true};agents.set(id,{session:s,model:{current:()=>({provider:'fixture',model:'worker'})}});return s;}
  let seq=0;
  async function say(s,text,scores){if(scores)replies.set(text,scores);const before=calls.length;
    await hooks['session/event'](s,{type:'user/message',seq:++seq,surfaceOp:'append',data:{id:'m'+seq,role:'user',source:{kind:'user'},content:[{type:'text',text}]}});
    return calls.slice(before);
  }
  const files=()=>readdirSync(store).filter(name=>name.endsWith('.sqlite')).sort();
  function rows(s,domain){const name=scopeKeys(s)[domain]+'.sqlite';if(!files().includes(name))return [];
    const db=new DatabaseSync(join(store,name),{readOnly:true});try{return db.prepare('SELECT text FROM notes ORDER BY id').all().map(r=>r.text);}finally{db.close();}}
  t.after(()=>assert.deepEqual(passive,[],'tagger must never run as a fallback'));
  const reply=(s,text)=>hooks['session/event'](s,{type:'assistant/message',seq:++seq,surfaceOp:'append',data:{message:{id:'a'+seq,role:'assistant',source:{kind:'model'},content:[{type:'text',text}]}}});
  const storage=createStorage(ctx);
  return {candidates:()=>projectEvidence(storage.store,storage.listKeys,Date.now()),calls,workers,notices,reader,say,reply,files,rows,a:session('writer','first'),b:session('sibling','first'),c:session('new-project','second')};
}
function checkTurn(batch,text){assert.equal(batch.length,1,'one classifier request per new human turn');const [req]=batch;
  assert.equal(req.method,'POST');assert.equal(req.path,'/v1/systemone');assert.deepEqual(Object.keys(req.questions).sort(),[...dimensions].sort());
  assert.deepEqual(req.state,{user_message:text});
}
test('one HTTP decision for action and destination; SQLite and fresh-session recall honor all three domains',async t=>{
  const h=await fixture(t);
  const global='无论是什么项目，开发都需要注意函数名需要规范一点',sessionOnly='所有项目都采用圆点标记，但这条只保存在本次会话。',local='我们的验收代号定为青杉。';
  for(const [text,dest] of [[global,'system'],[sessionOnly,'session'],[local,'unspecified']]){
    checkTurn(await h.say(h.a,text,{maintain:.98,explicit_memory:.97,['scope_'+dest]:.97}),text);
  }
  assert.deepEqual(h.workers,[global,sessionOnly,local]);assert.deepEqual(h.rows(h.a,'system'),[]);assert.deepEqual(h.rows(h.a,'session'),[sessionOnly]);assert.deepEqual(h.rows(h.a,'project'),[global,local]);
  for(const [s,visible] of [[h.a,[global,sessionOnly,local]],[h.b,[global,local]],[h.c,[]]]){
    const before=h.calls.length,rows=await h.reader.recall(s,'之前的约定是什么？');
    assert.deepEqual(rows.map(r=>r.text).sort(),[...visible].sort());
    if(!visible.length){assert.equal(h.calls.length,before);continue;}
    const [req]=h.calls.slice(before);assert.equal(req.path,'/v1/systemone');assert.equal(Object.keys(req.questions).length,visible.length);
    for(const text of [global,sessionOnly,local])assert.equal(JSON.stringify(req.questions).includes(text),visible.includes(text));
  }
});
test('classifier service unavailable leaves no SQLite file and never hands off to extraction',async t=>{
  const h=await fixture(t),text='记住所有项目的发布规矩：保留审查记录。';
  checkTurn(await h.say(h.a,text),text);assert.deepEqual(h.files(),[]);assert.deepEqual(h.workers,[]);
});
test('missing JEV configuration never sends a request or creates a database',async t=>{
  const h=await fixture(t,{apiKey:''});await h.say(h.a,'记住：发布前要签名。');
  assert.deepEqual(h.calls,[]);assert.deepEqual(h.files(),[]);assert.deepEqual(h.workers,[]);
});
test('ambiguous destination waits for same-session clarification without writing the default DB',async t=>{
  const h=await fixture(t),text='记住发布时需要双人确认，范围还没有定。';
  checkTurn(await h.say(h.a,text,{maintain:.99,explicit_memory:.97,scope_project:.85,scope_system:.84}),text);
  assert.deepEqual(h.files(),[]);assert.deepEqual(h.workers,[]);assert.match(h.notices.at(-1).text,/会话/);assert.match(h.notices.at(-1).text,/项目/);
  const reply='本次会话';await h.say(h.b,reply,{none:.98,scope_session:.97});assert.deepEqual(h.files(),[]);assert.deepEqual(h.workers,[]);
  assert.deepEqual(await h.say(h.a,reply),[],'an answer to the live scope prompt is not a new classification');
  assert.deepEqual(h.rows(h.a,'session'),[text]);assert.deepEqual(h.rows(h.a,'project'),[]);assert.deepEqual(h.rows(h.a,'system'),[]);
});

test('an implicit decision replying to the assistant reaches JEV with that reply as context',async t=>{
  const h=await fixture(t),proposal='方案 A 用 npm；方案 B 用 pnpm。',text='就按 B 来，后面都这样';
  await h.say(h.a,'依赖用哪个工具装？',{none:.97});await h.reply(h.a,proposal);
  const [req]=await h.say(h.a,text,{maintain:.95,explicit_memory:.97,scope_unspecified:.95});
  assert.deepEqual(req.state,{user_message:text,previous_assistant_message:proposal});
  assert.deepEqual(h.workers,[text]);
});

test('same assent: ordinary implementation offer is silent; an affirmed memory offer can proceed',async t=>{
  const h=await fixture(t),text='可以';
  // Hold the action/scope scores constant: even an over-optimistic maintain score
  // must not turn a normal approval into either a write or a confirmation card.
  const scores={maintain:.62,none:.42,scope_project:.97,dependent_assent:.97};
  for(const [s,prior,offer] of [[h.a,'我来改记忆插件的代码并运行测试，现在开始吗？',.09],[h.b,'要把本项目发布前跑测试这条约定保存成项目记忆吗？',.95]]) {
    await h.reply(s,prior);const [r]=await h.say(s,text,{...scores,memory_offer:offer});
    assert.deepEqual(r.state,{user_message:text,previous_assistant_message:prior});
    if(offer<.5){assert.deepEqual(h.notices,[]);assert.deepEqual(h.workers,[]);}
  }
  assert.deepEqual(h.workers,[text]);
});

test('ordinary project writes are silent; global candidates need both scope and a matching current human quote',async t=>{
  const h=await fixture(t);
  const scores={maintain:.98,explicit_memory:.02,auto_memo:.02};
  const local='本仓库约定使用中文标题。',unproven='标题默认采用中文。',global='所有项目都先给出结论。';
  await h.say(h.a,local,{...scores,scope_project:.96});
  await h.say(h.a,unproven,{...scores,scope_system:.96});
  assert.equal(h.candidates().eligible,false);
  await h.say(h.a,global,{...scores,scope_system:.97});
  assert.deepEqual(h.rows(h.a,'project'),[local,unproven,global]);
  assert.deepEqual(h.rows(h.a,'system'),[]);assert.deepEqual(h.notices,[]);
  assert.deepEqual(h.candidates().refs.filter(n=>n.explicit>=0).map(n=>n.text),[global]);
  assert.equal(h.candidates().eligible,true);
  await h.say(h.a,'也许项目用英文？',{...scores,scope_project:.96,maintain:.62});
  assert.deepEqual(h.notices,[]);assert.equal(h.workers.length,3);
});
