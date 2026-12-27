import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {registerMemory} from './index.js';
import {createSessionReader} from './session-reader.js';
import {apply as applyOrganizerTools, MEMORY_PRESET_ID} from './memory-tools.js';
import {scopeKeys} from './scopes.js';
import {decision} from './fixtures/unified-model.js';

const message=(seq,text)=>({seq,type:'user/message',surfaceOp:'append',data:{id:`user-${seq}`,role:'user',source:{kind:'user'},content:[{type:'text',text}]}});
test('short persisted read reports structured failure on the same maintenance receipt',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'session-diagnostic-'));t.after(()=>{assert.equal(dirname(dir),tmpdir());rmSync(dir,{recursive:true,force:true});});
  const header={id:'main',cwd:dir},session={id:'main',header,isOwnSeq:()=>true};
  const services={profileContext:{dir},agents:new Map([['main',{session,model:{current:()=>({provider:'mock',model:'worker'})}}]]),
    sessionPersistence:{stat:async()=>({header,location:{kind:'jsonl',path:join(dir,'private')},sizeBytes:10}),open:async()=>({id:'main',header,inheritedEventCount:0,read:async()=>({events:[]}),close:async()=>{}})}};
  const hooks={},lines=[],receipts=[];
  registerMemory({get:k=>services[k],on:(k,f)=>{hooks[k]=f;}},()=>[],async rows=>rows,()=>({}),{sessionReader:createSessionReader,classifyIntent:async()=>decision(),analysisSink:x=>lines.push(x),deliver:async(_s,_m,text)=>receipts.push(text)});
  await hooks['session/event'](session,message(7,'把最后确定的命名规则记下来。'));
  assert.match(receipts.at(-1),/未取得当前会话的可读日志/);
  const row=JSON.parse(lines.at(-1).slice('[memory-intent] '.length));
  assert.equal(row.reason,'no-evidence');assert.deepEqual(row.readerFailure,{step:'read',code:'count-mismatch',requested:8,received:0});
});
for(const prefix of ['', '@memory '])test(`${prefix || 'implicit '}post-restart maintenance commits confirmed B with exact source`,async t=>{
  const dir=mkdtempSync(join(tmpdir(),'session-maintain-'));t.after(()=>{assert.equal(dirname(dir),tmpdir());rmSync(dir,{recursive:true,force:true});});
  const header={id:'main',cwd:dir}, session={id:header.id,header,isOwnSeq:n=>Number.isInteger(n)&&n>=0},agent={session,model:{current:()=>({provider:'mock',model:'worker'})}};
  const A='命名规则先定为英文名称。',B='命名规则最终改为纯中文名称，不再用英文。',body='把最后确定的命名规则记下来。',trigger=prefix+body;
  const history=Array.from({length:161},(_,n)=>message(n,n===3?A:n===9?B:n===160?trigger:'这轮只讨论排期。'));
  const path=join(dir,'opaque.zst'), hooks={},route=[],lifecycle=[],persistenceCalls=[],receipts=[];
  let created;
  applyOrganizerTools({get:()=>({restrict:r=>assert.deepEqual(r,{allow:[]})}),on:(event,cb)=>{assert.equal(event,'agent/created');created=cb;}});
  const services={profileContext:{dir},agents:new Map([[session.id,agent]]),sessions:{flush:async s=>{assert.equal(s,session);persistenceCalls.push('flush');}},
    sessionPersistence:{stat:async id=>{assert.equal(id,session.id);return {header,location:{kind:'jsonl',path},sizeBytes:1024};},open:async(id,access)=>{assert.equal(id,session.id);assert.equal(access,'read');return {id,header,inheritedEventCount:0,read:async(start,len)=>{persistenceCalls.push(['read',start,len]);return {events:history.slice(start,start+len)};},close:async()=>persistenceCalls.push('close')};}},
    subagents:{async startActivation(options){
      const {parent,childId,agentPreset,provider,agentOptions,prompt,signal}=options;
      assert.equal(parent,agent);assert.equal(provider,'spawn');assert.equal(agentPreset,MEMORY_PRESET_ID);assert.equal(options.delivery,'caller');
      assert.deepEqual(agentOptions,{provider:'mock',model:'worker'});const task=JSON.parse(prompt[0].text);
      const {limits,...rest}=task;assert.match(limits,/1-4, each a literal quote of 4-240 characters/u);assert.deepEqual(rest,{request:trigger,known:[],sessionPath:path,triggerSeq:160});lifecycle.push('spawn');
      const defs=new Map(),childHooks={};let guard;
      const tools={restrict:r=>assert.deepEqual(r,{allow:[]}),register:def=>defs.set(def.name,def),getAll:()=>[...defs.values()],guard:f=>{guard=f;}};
      const child={session:{id:childId,header:{origin:'subagent',parentSession:parent.session.id,agentPreset}},ctx:{get:key=>key==='tools'?tools:undefined,on:(key,fn)=>{childHooks[key]=fn;}}};
      created({agent:child});assert.deepEqual([...defs.keys()].sort(),['read_around','search_session','submit_memory_proposal']);
      const invoke=async(name,args)=>{const exec={agent:child,name,signal};assert.equal(guard(exec),undefined);lifecycle.push(name);return defs.get(name).execute(args,exec);};
      const result=(async()=>{
        await childHooks['agent/pre-step']({agent:child},async()=>({kind:'enter'}));
        const near=await invoke('read_around',{seq:task.triggerSeq,before:2,after:0});assert.deepEqual(near.map(r=>r.seq),[158,159,160]);
        const {hits}=await invoke('search_session',{query:'命名规则',beforeSeq:160});assert.deepEqual(hits.map(r=>r.seq),[9,3]);
        const rows=await invoke('read_around',{seq:hits[0].seq,before:6,after:0});assert.equal(rows.find(r=>r.seq===3).text,A);
        const chosen=rows.find(r=>r.text.includes('最终改为'));assert.equal(chosen.text,B);lifecycle.push('result');
        assert.deepEqual(await invoke('submit_memory_proposal',{action:'save',text:chosen.text,tags:['命名规则'],sources:[{id:chosen.id,quote:chosen.text}]}),{final:true,accepted:true});
        return {stopReason:'completed',output:[{type:'text',text:'Done.'}]};
      })();
      return {childId,result,dispose:async()=>{lifecycle.push('dispose');}};
    }}};
  const r=registerMemory({get:k=>services[k],on:(k,f)=>{hooks[k]=f;}},()=>[],async rows=>rows,()=>({}),{sessionReader:createSessionReader,
    classifyIntent:async(text)=>{route.push(text);return decision();},deliver:async(_s,_mid,text)=>receipts.push(text)});
  // Simulate a fresh plugin instance: not one historical event reached session/event.
  await hooks['session/event'](session,history.at(-1));assert.deepEqual(route,[body]);assert.deepEqual(lifecycle,['spawn','read_around','search_session','read_around','result','submit_memory_proposal','dispose'],receipts.join(';'));assert.match(receipts.at(-1),/已新增记忆/);
  assert.deepEqual(persistenceCalls,['flush',['read',0,history.length],'close']);assert.equal(r.listProject(session).total,1);
  const db=new DatabaseSync(join(dir,'auto-memory',`${scopeKeys(session).project}.sqlite`),{readOnly:true});
  try{assert.deepEqual(db.prepare('SELECT text,message_id FROM notes').all().map(x=>[x.text,x.message_id]),[[B,'user-160']]);
    assert.deepEqual(JSON.parse(db.prepare('SELECT sources FROM curated_versions').get().sources),[{sessionId:session.id,seq:9,kind:'user',sha256:createHash('sha256').update(B).digest('hex'),quote:B}]);
  }finally{db.close();}
});
