import test from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';import {scopeKeys} from './scopes.js';import {createScopedReader} from './scoped-reader.js';import {registerQueryMemory} from './recall-triggers.js';
test('explicit project inventory and literal lookup bypass JEV; autonomous recall still ranks',async t=>{
 const session={id:'origin',header:{cwd:process.cwd()}},keys=scopeKeys(session),dbs=new Map(),calls=[];
 for(const scope of ['project','system','session']){const db=new DatabaseSync(':memory:');t.after(()=>db.close());dbs.set(keys[scope],db);db.exec('create table notes(id integer primary key,note_key text,message_id text,text text,tags text)');const put=db.prepare('insert into notes(note_key,message_id,text,tags)values(?,?,?,?)');for(let i=0;i<(scope==='project'?21:1);i++)put.run('n'+i,'m'+i,`${scope} 第${i}条${i===0?'：火车站':''}`,JSON.stringify(['测试']));}
 const r=createScopedReader({store:(k,w,op)=>{assert.equal(w,false);return op(dbs.get(k))},signal:new AbortController().signal,optionsFor:()=>({}),ranker:async(rows,q)=>{calls.push(q);return []}});
 const exec={agent:{session}};
 let tools;
 registerQueryMemory({inject(_,fn){fn({on(){},agents:{list:()=>[exec.agent],get:id=>id===session.id?exec.agent:undefined},
   tools:{include(registry){tools=Object.fromEntries(registry.getAll(exec.agent).map(d=>[d.name,d]));}}});}},r.lookup,r.listProject);
 const list=args=>tools.list_project_memories.execute(args,exec);
 const page=await list({});assert.equal(page.total,21);assert.equal(page.rows.length,20);assert.ok(page.rows.every(x=>x.scope==='project'));assert.equal((await list({offset:page.nextOffset})).nextOffset,null);
 assert.equal((await list({contains:'火车站'})).rows[0].text,'project 第0条：火车站');assert.equal((await tools.query_memory.execute({query:'火车站'},exec)).length,3);assert.deepEqual(calls,[]);
 assert.deepEqual(await r.recall(session,'火车站'),[]);assert.deepEqual(await r.lookup(session,'不存在的词'),[]);assert.equal(calls.length,2);await assert.rejects(list({cwd:'/'}));
});
