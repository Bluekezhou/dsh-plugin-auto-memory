import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { scopeKeys } from '../scopes.js';
import { capacity, highWater, reviewInterval, shouldOpen } from './backlog.js';
import { createFeature } from './index.js';

const hour = 3_600_000;

test('review cooldown follows eligible backlog at the exact thresholds', () => {
  for (const [fresh, hours] of [[0,12],[47,12],[48,6],[119,6],[120,3],[239,3],[240,1],[500,1]]) {
    assert.equal(reviewInterval(fresh), hours * hour, `fresh=${fresh}`);
  }
});

test('pressure requires arrivals, while corrections and cross-session activity still open windows', () => {
  const row = { sid:'s', text:'一般说明' };
  const open = (rows, size=rows.length) => shouldOpen(rows, size, /纠正/u);
  assert.equal(capacity, 500);
  assert.equal(highWater, 400);
  assert.equal(open([], 500), false);
  assert.equal(open([row], 399), false);
  assert.equal(open([row], 400), true);
  assert.equal(open(Array(19).fill(row)), false);
  assert.equal(open(Array(20).fill(row)), true);
  assert.equal(open([{...row,text:'纠正这一点'}]), true);
  assert.equal(open(['a','b','c'].map(sid=>({...row,sid}))), true);
});

// Exercise the public feature boundary: real transactions and scheduling, mock
// policy and bound model. Never read a profile, transcript or external service.
async function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE notes(id INTEGER PRIMARY KEY,note_key TEXT UNIQUE,message_id TEXT,text TEXT,tags TEXT)');
  const session = {id:'owner', header:{cwd:process.cwd()}, isOwnSeq:()=>true};
  const keys = scopeKeys(session), key = keys.project;
  const state = {time:1_800_000_000_000, allow:true, reservations:0, batches:[]};
  const services = {
    workspaceRegistry:{archivedSessionIds:[]},
    agents:{get:()=>({model:{current:()=>({provider:'test',model:'batch'})}})},
    llm:{async *stream({messages}) {
      state.batches.push(JSON.parse(messages[0].content[0].text));
      yield {type:'text-delta',text:'[]'};
      yield {type:'finish',reason:{kind:'stop'}};
    }},
  };
  const feature = createFeature({
    ctx:{get:name=>services[name]}, now:()=>state.time,
    store(k, write, operation) {
      assert.equal(k,key);
      if (!write) return operation(db);
      db.exec('BEGIN IMMEDIATE');
      try { const result=operation(db); db.exec('COMMIT'); return result; }
      catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    features:{library:{visible:()=>true}, policy:{mode:()=> 'standard',reserve:(kind,k)=>{
      assert.equal(k,key); assert.equal(kind,'reflection'); state.reservations++; return state.allow;
    }}},
  });
  const handle = (action,input={})=>feature.handle(action,input,{session,key,keys,scope:'project'});
  state.configure = async patch=>{
    const {revision}=await handle('list');
    assert.deepEqual(await handle('configure',{revision,...patch}),{ok:true});
  };
  let seq=0;
  state.add = (n, label='新增')=>{
    for(let i=0;i<n;i++) {
      const mid=`message-${++seq}`;
      const data={id:mid,role:'user',source:{kind:'user'},content:[{type:'text',text:`${label}项目规则示例 ${seq}`}]};
      assert.equal(feature.observe(session,{type:'user/message',surfaceOp:'append',seq,data},{
        mid,action:'none',outcome:'classified',observedAt:++state.time,reason:'accepted',
        guardScores:{private:0,no_store:0},scopeScores:{session:0,system:0},assentScores:{dependent_assent:0},
      }),true);
    }
  };
  state.auto = async()=> (await feature.review(key,{automatic:true})).status;
  await state.configure({enabled:true});
  await state.configure({synthesis:true,route:'test/batch'});
  return state;
}

test('automatic synthesis accelerates an admitted backlog, slows after drain and respects budget',async t=>{
  const f=await fixture(t);
  await f.configure({automatic:true});
  await f.configure({adaptive:true});
  f.add(72);
  assert.equal(await f.auto(),'reviewed');
  assert.equal(f.batches[0].fresh.length,24);
  f.time+=6*hour-1;
  assert.equal(await f.auto(),'empty');
  assert.equal(f.reservations,1);
  f.time++; f.allow=false;
  assert.equal(await f.auto(),'limited');
  assert.equal(f.batches.length,1);
  f.allow=true;
  assert.equal(await f.auto(),'reviewed');
  assert.ok(f.batches[1].fresh.length>=20);
  f.time+=12*hour-1;
  assert.equal(await f.auto(),'empty');
  f.time++;
  assert.equal(await f.auto(),'reviewed');
  assert.ok(f.batches[2].fresh.length>=20);
});

test('high water can trigger one authorized arrival but older messages do not accelerate or leak',async t=>{
  const f=await fixture(t);
  f.add(398,'旧的');
  assert.equal(await f.auto(),'disabled');
  await f.configure({automatic:true});
  await f.configure({adaptive:true});
  f.add(1);
  assert.equal(await f.auto(),'empty');
  assert.equal(f.reservations,0);
  f.add(1);
  assert.equal(await f.auto(),'reviewed');
  assert.equal(f.batches[0].rows.length,2);
  assert.ok(f.batches[0].rows.every(r=>r.text.startsWith('新增')));
  f.add(1); f.time+=6*hour;
  assert.equal(await f.auto(),'empty');
  f.time+=6*hour;
  assert.equal(await f.auto(),'reviewed');
  assert.equal(f.batches[1].fresh.length,1);
  f.time+=12*hour;
  assert.equal(await f.auto(),'empty');
  assert.equal(f.reservations,2);
});

test('existing automatic permissions alone retain a twelve-hour cooldown',async t=>{
  const f=await fixture(t);
  await f.configure({automatic:true});
  f.add(72);
  assert.equal(await f.auto(),'reviewed');
  f.time+=6*hour;
  assert.equal(await f.auto(),'empty');
  f.time+=6*hour;
  assert.equal(await f.auto(),'reviewed');
});

test('heavy backlog uses one-hour then three-hour tiers only while opted in',async t=>{
  const f=await fixture(t);
  await f.configure({automatic:true});
  await f.configure({adaptive:true});
  f.add(264);
  assert.equal(await f.auto(),'reviewed');
  f.time+=hour-1;
  assert.equal(await f.auto(),'empty');
  f.time++;
  assert.equal(await f.auto(),'reviewed');
  f.time+=3*hour-1;
  assert.equal(await f.auto(),'empty');
  f.time++;
  assert.equal(await f.auto(),'reviewed');
  await f.configure({adaptive:false});
  f.time+=3*hour;
  assert.equal(await f.auto(),'empty');
  assert.equal(f.batches.length,3);
});
