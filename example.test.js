import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { registerMemory } from './index.js';
import { captureModel } from './engine.js';
import { recallJev } from './jev.js';

test('two sessions: actual HTTP tagger → SQLite → actual JEV wire → admitted memory', async t => {
  const note = '锁文件由 pnpm 维护。', query = '新同事装环境该选哪套？', calls = [];
  const server = createServer(async (req,res) => {
    let raw=''; for await (const part of req) raw+=part;
    const body=JSON.parse(raw); calls.push({url:req.url,body});
    const response = req.url.endsWith('/chat/completions') ? { choices:[{message:{content:JSON.stringify([{text:note,tags:['依赖管理']}])}}] } : {answers:Object.fromEntries(Object.keys(body.questions).map(id=>[id,{type:'noul',noul:0.97}]))};
    res.writeHead(200, {'Content-Type':'application/json'}); res.end(JSON.stringify(response));
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close()});
  const root=mkdtempSync(join(tmpdir(),'dsh-memory-wire-')), cwd=join(root,'project');mkdirSync(cwd);
  t.after(()=>{assert.equal(dirname(root),tmpdir());rmSync(root,{recursive:true,force:true})});
  const url=`http://127.0.0.1:${server.address().port}/v1`;
  for (const [key,val] of Object.entries({DSH_PROFILE_DIR:root})) {
    const old=process.env[key]; process.env[key]=val;
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old});
  }
  const host=()=>{const e={};registerMemory({on:(name,fn)=>{e[name]=fn}},captureModel,recallJev,stage=>({baseUrl:url,model:stage==='TAG'?'fixture-tag':'jev-1.13-free',apiKey:'fixture'}));return e};
  const session=()=>({header:{cwd},isOwnSeq:()=>true}), msg=(id,text)=>({id,role:'user',source:{kind:'user'},content:[{type:'text',text}]});
  await host()['session/event'](session(),{type:'user/message',seq:0,surfaceOp:'append',data:msg('a',note)});
  const messages=[msg('b',query)];
  const result=await host()['agent/pre-step']({agent:{session:session()},step:1,messages},async()=>({kind:'enter',messages}));
  assert.deepEqual(calls.map(c=>c.url),['/v1/chat/completions','/v1/systemone']);
  assert.equal(result.messages[0].source.form,'recall');assert.ok(result.messages[0].content[0].text.includes(note));
});
