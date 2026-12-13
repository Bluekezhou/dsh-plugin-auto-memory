import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createIntentAnalysis, PREFIX, validRecord } from './intent-analysis.js';
import { intentReport } from './intent-report.js';
import { createIntentRouter } from './intent-route.js';

function harness() {
  const lines = []; let dispose;
  const log = createIntentAnalysis({ logger: { info: line => lines.push(line) }, effect: start => { dispose = start(); } });
  return { log, lines, dispose };
}
test('no-evidence receipt carries only validated reader diagnostics', () => {
  const {log,lines}=harness(), event={mid:'example',stage:'maintain',outcome:'failed',reason:'no-evidence'};
  const readerFailure={step:'read',code:'count-mismatch',requested:8,received:3};
  log({...event,readerFailure}); log({...event,readerFailure:{...readerFailure,path:'/private'}}); log({...event,reason:'storage-failed',readerFailure});
  const [ok,unsafe,other]=lines.map(parse);
  assert.deepEqual(ok.readerFailure,readerFailure); assert.ok(validRecord(ok));
  assert.equal(unsafe.readerFailure,undefined); assert.equal(other.readerFailure,undefined);
  assert.equal(validRecord({...ok,readerFailure:{...readerFailure,path:'/private'}}),false);
  assert.equal(validRecord({...other,readerFailure}),false);
});
const parse = line => JSON.parse(line.slice(PREFIX.length));
const scores = { maintain:.8, forget:.65, lookup:.3, none:.01 };
const scopeScores = {session:.05, project:.8, system:.59, unspecified:.1};

test('only closed fields, codes and opaque per-instance references leave the logger', () => {
  const a = harness(), b = harness();
  const event = { mid:'session-secret', rootMid:'/root/private', stage:'route', outcome:'classified', action:'maintain', reason:'accepted',
    path:'/root/private', scope:'my project', policy:'api-key-private', scores:{ ...scores, modelAnswer:'private' }, scopeScores:{...scopeScores, private:'private'}, scopeSource:'private', count:'100', elapsedMs:8.3,
    raw:'sensitive text', error:new Error('private'), get chat() { throw Error('must not inspect'); } };
  a.log(event); b.log(event); a.log({...{stage:'maintain',outcome:'saved'},mid:'next',rootMid:'session-secret'});
  const one = parse(a.lines[0]), two = parse(a.lines[1]);
  assert.equal(two.root, one.ref); assert.notEqual(parse(b.lines[0]).ref, one.ref);
  assert.match(one.ref,/^[a-f0-9]{24}$/); assert.equal(one.policy,'intent-v2'); assert.equal(one.v,2); assert.deepEqual(one.scopeScores,scopeScores); assert.equal(one.path,'semantic');
  assert.equal(one.elapsedMs,8); assert.ok(!('count' in one)); assert.ok(!('scope' in one));
  assert.deepEqual(one.scores,scores); assert.ok(validRecord(one)); assert.doesNotMatch(a.lines.join(''),/private|sensitive text|session-secret|modelAnswer|error/);
  for (const stage of ['x','__proto__','constructor']) a.log({stage, outcome:'saved', mid:'id'});
  a.log({stage:'maintain', outcome:'saved', mid:{toString(){throw Error('never convert');}}}); assert.equal(a.lines.length,2);
});

test('local skips use bounded anonymous batches and flush tail on disposal', async () => {
  const {log,lines,dispose} = harness();
  for (let i=0;i<129;i++) log({stage:'route',outcome:'filtered',mid:i,raw:'secret'});
  assert.equal(lines.length,1); dispose();
  assert.deepEqual(lines.map(l => parse(l).samples),[128,1]);
  assert.equal(parse(lines[0]).ref,undefined);
  const r = await intentReport([lines.join('\n')]); assert.equal(r.events,129); assert.equal(r.records,2);
});

test('report joins offers across messages; duplicate, orphan, expiry and conflict are not feedback labels', async () => {
  const {log,lines} = harness(); const offer = mid => log({mid,stage:'selection',outcome:'offered'});
  const respond = (id,outcome) => log({mid:`reply-${id}`,rootMid:id,stage:'feedback',outcome});
  for(const id of ['a','b','c','d','e']) offer(id); offer('a');
  respond('a','confirmed'); respond('a','confirmed'); respond('b','cancelled'); respond('c','expired');
  respond('e','confirmed'); respond('e','cancelled'); respond('outsider','cancelled');
  const r = await intentReport([lines.join('\n')]); const f = r.feedback;
  assert.deepEqual([f.offered,f.confirmed,f.cancelled,f.noFeedback,f.expired,f.conflicts,f.missingOffer],[5,1,1,2,1,1,1]);
  assert.equal(f.confirmationRateOfOffers,.2); assert.equal(f.cancelledAmongResponded,.5); assert.doesNotMatch(JSON.stringify(r),/falsePositive|reply-/);
});

test('CLI: histograms, exact small latencies, near thresholds, clean output on polluted input', () => {
  const {log,lines} = harness();
  for (let i=1;i<=20;i++) log({mid:i,stage:'route',outcome:'classified',action:'maintain',reason:'accepted',scores,scopeScores,elapsedMs:i});
  log({mid:'selection',stage:'selection',outcome:'candidates',count:3});
  const poison = {...parse(lines[0]), reason:'\x1b[31mSECRET'};
  const payload = [lines.join('\n'),PREFIX+JSON.stringify(poison),PREFIX+'not JSON',
    PREFIX+JSON.stringify({...parse(lines[0]),scores:{...scores, extra:'SECRET'}}), 'x'.repeat(17000),
    `user transcript: ${lines[0]}`, `[I] auto-memory ${lines[0]}`].join('\n');
  const proc = spawnSync(process.execPath,[fileURLToPath(new URL('./intent-report.js',import.meta.url))],{input:payload,encoding:'utf8'});
  assert.equal(proc.status,0,proc.stderr); assert.doesNotMatch(proc.stdout,/SECRET|\u001b/);
  const r = JSON.parse(proc.stdout); assert.equal(r.invalidRecords,3); assert.equal(r.oversizedLinesSkipped,1); assert.equal(r.events,22);
  assert.deepEqual(r.latency.route,{samples:21,p50UpperMs:10,p95UpperMs:19});
  const {action,scope,scored} = r.byPolicy['intent-v2']; assert.equal(scored,21);
  assert.equal(action.boundaries.topMinusMinimum['maintain/within_0.05'],21); assert.equal(action.boundaries.leadMinusMargin['maintain/within_0.05'],21);
  assert.equal(scope.boundaries.systemMinusConcern['within_0.05'],21); assert.equal(scope.histogram.project[8],21);
  assert.equal(action.histogram.maintain[8],21); assert.equal(r.candidates['selection/candidates'].total,3);
});

test('one fourteen-question router transaction produces one scored and sanitized decision', async t => {
  const {log,lines} = harness();
  const guardScores = {private:.05,no_store:.04};
  const memoScores = {explicit_memory:.03,auto_memo:.96};
  const all = {...memoScores,dependent_assent:.02,memory_offer:.01,...scores, ...Object.fromEntries(Object.entries(scopeScores).map(([k,v])=>['scope_'+k,v])), ...Object.fromEntries(Object.entries(guardScores).map(([k,v])=>['guard_'+k,v]))};
  const fetch = t.mock.method(globalThis,'fetch', async (_url, {body}) => {
    assert.deepEqual(Object.keys(JSON.parse(body).questions).sort(),Object.keys(all).sort());
    return Response.json({answers:Object.fromEntries(Object.entries(all).map(([k,noul])=>[k,{type:'noul',noul}]))});
  });
  const route = createIntentRouter({analysis:log,optionsFor:async()=>({apiKey:'redacted-key'})});
  const decision = await route({mid:'unredacted-id',text:'以后项目代号统一用青杉。'});
  assert.equal(fetch.mock.callCount(),1); assert.equal(lines.length,1); assert.equal(decision.action,'maintain');
  const record = parse(lines[0]); assert.ok(validRecord(record)); assert.equal(record.scopeSource,'default'); assert.equal(record.scope,'session');
  assert.equal(record.autoMemo,true); assert.deepEqual(record.memoScores,memoScores);
  for (const fields of [{autoMemo:1},{action:'forget'},{scope:'project'},{addressed:true},{memoScores:{...memoScores,raw:'text'}},{memoScores:{...memoScores,auto_memo:1.1}}])
    assert.equal(validRecord({...record,...fields}),false);
  assert.deepEqual(record.scores,scores); assert.deepEqual(record.scopeScores,scopeScores); assert.deepEqual(record.guardScores,guardScores);
  assert.equal(validRecord({...record,guardScores:{...guardScores,extra:1}}),false); assert.doesNotMatch(lines[0],/redacted|青杉|代号/);
  assert.deepEqual(record.assentScores,{dependent_assent:.02,memory_offer:.01}); assert.ok(!('addressed' in record) && !('operationScores' in record));
});

test('an explicit @memory classification logs its operation axes and is summarized separately', async () => {
  const {log,lines} = harness();
  const base = {mid:'m1',stage:'route',outcome:'classified',action:'none',reason:'close_scores',addressed:true,scores,scopeScores,
    guardScores:{private:.05,no_store:.04},assentScores:{dependent_assent:.08,memory_offer:.11},operationScores:{save:.72,withdraw:.03,read_only:.59},
    text:'青杉',raw:{secret:1}};
  log(base); log({...base,mid:'m2',addressed:false,operationScores:{save:.9,withdraw:.1,read_only:.1}});
  log({...base,mid:'m3',stage:'selection',outcome:'offered',addressed:true});
  const [a,b,c] = lines.map(parse);
  assert.ok(validRecord(a) && validRecord(b) && validRecord(c)); assert.equal(a.addressed,true);
  assert.deepEqual(a.operationScores,{save:.72,withdraw:.03,read_only:.59}); assert.deepEqual(a.assentScores,{dependent_assent:.08,memory_offer:.11});
  assert.ok(!('addressed' in b) && !('operationScores' in b) && !('addressed' in c)); assert.doesNotMatch(lines.join('\n'),/青杉|secret/);
  assert.equal(validRecord({...a,addressed:'yes'}),false); assert.equal(validRecord({...b,operationScores:a.operationScores}),false);
  assert.equal(validRecord({...a,operationScores:{...a.operationScores,extra:1}}),false);
  const report = await intentReport([lines.join('\n')]);
  assert.equal(report.addressed.classified,1); assert.equal(report.addressed.byReason.close_scores,1); assert.equal(report.addressed.byAction.none,1);
  assert.equal(report.addressed.operationHistogram.save[7],1); assert.equal(report.assentHistogram.memory_offer[1],2);
});

test('JEV failure reaches the journal and report without request or response secrets', async t => {
  const {log,lines} = harness();
  const previous=process.env.DSH_AUTO_MEMORY_INTENT_TIMEOUT_MS;
  process.env.DSH_AUTO_MEMORY_INTENT_TIMEOUT_MS='6500';
  t.after(()=>{if(previous===undefined)delete process.env.DSH_AUTO_MEMORY_INTENT_TIMEOUT_MS; else process.env.DSH_AUTO_MEMORY_INTENT_TIMEOUT_MS=previous;});
  t.mock.method(globalThis,'fetch',async()=>new Response('private-upstream-detail',{status:429}));
  const route=createIntentRouter({analysis:log,optionsFor:async()=>({apiKey:'private-key',model:'jev-paid',baseUrl:'https://example.org/private-path'})});
  await route({mid:'private-id',text:'请记住项目默认使用 pnpm'});
  const r=parse(lines[0]); assert.ok(validRecord(r)); assert.equal(r.reason,'service_unavailable');
  assert.deepEqual(r.diagnostic,{failure:'http',model:'jev-paid',host:'example.org',timeoutMs:6500,httpStatus:429});
  assert.doesNotMatch(lines[0],/private-|pnpm/);
  const report=await intentReport(lines); assert.equal(report.byJevFailure.http,1); assert.equal(report.byJevHttpStatus[429],1);
  for (const unsafe of [{raw:'private'}, {failure:'private'}, {model:'bad?token=private'}, {host:'user@example.org'}, {httpStatus:'429'}]) {
    const d={...r.diagnostic,...unsafe}; assert.equal(validRecord({...r,diagnostic:d}),false);
    log({...r,mid:'a',diagnostic:d}); assert.equal(parse(lines.at(-1)).diagnostic,undefined);
  }
});

test('mixed replay keeps policy versions and independent score families separate', async () => {
  const {log,lines} = harness();
  const event = {mid:'private-topic', stage:'route', outcome:'classified', scores, scopeScores};
  log({...event, action:'scope-clarify', intent:'maintain', reason:'ambiguous_scope', scopeSource:'uncertain'});
  log({...event, mid:'reply',rootMid:'private-topic', stage:'feedback',outcome:'selected', action:'maintain',scope:'system',scopeSource:'confirmed'});
  log({...event, action:'lookup', scope:'project', scopeSource:'default', scopeScores:{...scopeScores,unspecified:1}});
  log({...event, action:'forget', scope:'session', scopeSource:'explicit'});
  assert.equal(parse(lines[1]).scores,undefined); assert.equal(parse(lines[1]).scopeScores,undefined);
  const old = {v:1,policy:'intent-v1',stage:'route',outcome:'classified',ref:'1'.repeat(24),action:'lookup',scores:{...scores,lookup:.99}};
  const current = parse(lines[0]);
  const bad = [{...old,v:2},{...current,policy:'intent-v1'},{...old,scopeSource:'explicit'},
    {...old,scopeScores},{...current,scopeScores:{...scopeScores,raw:'secret'}}, {...current,scopeScores:undefined},
    {...current,scopeScores:{...scopeScores,system:-1}}, {...current,scopeScores:{...scopeScores,session:'0'}}, {...current,scopeSource:'secret'}];
  const report = await intentReport([[...lines,PREFIX+JSON.stringify(old),...bad.map(row=>PREFIX+JSON.stringify(row))].join('\n')]);
  const legacy = report.byPolicy['intent-v1'], unified = report.byPolicy['intent-v2'];
  assert.equal(legacy.scored,1); assert.equal(legacy.action.histogram.lookup[9],1); assert.equal(legacy.scope,undefined);
  assert.equal(unified.scored,3); assert.equal(unified.action.histogram.lookup[3],3); assert.equal(unified.scope.histogram.system[5],3);
  assert.equal(unified.scope.boundaries.minimum.system,.9); assert.equal(unified.scope.boundaries.margin.session,.15);
  assert.deepEqual({...unified.decisions},{'route/classified/maintain/undecided/uncertain':1,'feedback/selected/maintain/system/confirmed':1,
    'route/classified/lookup/project/default':1,'route/classified/forget/session/explicit':1});
  assert.equal(report.invalidRecords,bad.length); assert.equal(report.events,5); assert.doesNotMatch(JSON.stringify(report),/private-topic|secret/);
});

test('bounded report discards giant unterminated lines and discloses truncation of the feedback cohort', async () => {
  async function* stream() {
    const chunk = Buffer.alloc(65536,65); for(let i=0;i<64;i++) yield chunk;
    yield Buffer.from('\n');
    for(let i=0;i<8200;i++) yield PREFIX+JSON.stringify({v:1,policy:'intent-v1',stage:'selection',outcome:'offered',ref:i.toString(16).padStart(24,'0')})+'\n';
  }
  const r = await intentReport(stream()); assert.equal(r.events,8200); assert.equal(r.feedback.untrackedEvents,8);
  assert.equal(r.feedback.noFeedback,8192); assert.equal(r.oversizedLinesSkipped,1);
});

test('maintain failures carry a whitelisted code and extraction stats into the journal and report',async()=>{
  const lines=[],log=createIntentAnalysis({logger:{info:s=>lines.push(s)}});
  log({mid:'m1',stage:'maintain',outcome:'failed',reason:'model-unavailable',code:'timeout',elapsedMs:300004,steps:9,calls:16});
  log({mid:'m2',stage:'maintain',outcome:'failed',reason:'model-unavailable',code:'secret text'});
  log({mid:'m3',stage:'maintain',outcome:'saved',reason:'committed',code:'timeout',elapsedMs:12000,steps:4,calls:5});
  const [a,b,c]=lines.map(s=>JSON.parse(s.slice(PREFIX.length)));
  assert.equal(a.code,'timeout');assert.deepEqual([a.elapsedMs,a.steps,a.calls],[300004,9,16]);assert.ok(validRecord(a));
  assert.equal(b.code,undefined);assert.equal(c.code,undefined);assert.ok(validRecord(c));
  assert.equal(validRecord({...a,code:'nope'}),false);assert.equal(validRecord({...c,code:'timeout'}),false);assert.equal(validRecord({...a,steps:-1}),false);
  const r=await intentReport([lines.join('\n')]);assert.equal(r.byMaintainCode.timeout,1);assert.ok(r.latency.maintain.samples===2);
});
