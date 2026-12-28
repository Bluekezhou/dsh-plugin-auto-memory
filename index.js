import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createStorage, StorageError } from './storage-health.js';
import { isSafe } from './engine.js';
import { recallJev } from './jev.js';

import { installSettings, getModelOptions, readDreamSettings, modifyDreamSettings } from './settings.js';
import { knownMemos } from './session-memo.js';
import { createSidecar } from './sidecar.js';
import { createSessionReader } from './session-reader.js';
import { createForgetDialog } from './forget-dialog.js';
import { createForgetStore } from './forget-store.js';
import { createMemoryTasks } from './memory-delivery.js';
import { installTaskWeb } from './task-web.js';
import { createEvidenceCollector } from './evidence.js';
import {scopeKeys} from './scopes.js';
import {createScopedReader} from './scoped-reader.js';
import {createRecallTriggers,registerQueryMemory} from './recall-triggers.js';
import {installRestore} from './restore.js';
import {createIntentRouter,lookupTerms} from './intent-route.js';
import {memoryAddressBody} from './intent-jev.js';
import {createIntentAnalysis} from './intent-analysis.js';
import {installDream} from './dream.js';
import {installDreamScheduler} from './dream-schedule.js';
import {createCenter, installCenter} from './center.js';
import {installDreamWeb} from './dream-web.js';

const source = 'auto-memory';
// The loaded manifest version plus the Git build it came from: a reload by the
// host's HMR logs both, so the journal shows which build a running instance
// actually imported. Linked development checkouts resolve to e.g. v0.6.8-2-g72ee615;
// an installed copy without Git falls back to the manifest version alone.
const version = createRequire(import.meta.url)('./package.json').version;
const build = () => new Promise((resolve, reject) => execFile('git', ['-C', fileURLToPath(new URL('.', import.meta.url)), 'describe', '--always', '--dirty', '--abbrev=7'], { timeout: 2000 }, (error, stdout) => error ? reject(error) : resolve(stdout.trim())));

function humanText(m) {
  if (m?.role !== 'user' || m.source?.kind !== 'user' || m.source.principal !== undefined ||
      typeof m.id !== 'string' || !m.id || !Array.isArray(m.content)) return '';
  return m.content.filter(b => b?.type === 'text' && typeof b.text === 'string')
    .map(b => b.text).join('\n');
}

export async function apply(ctx) {
  console.info(`[auto-memory] loaded v${version}${await build().then(id => ` (${id})`, () => '')}`);
  let scheduler;
  const storage = createStorage(ctx,key=>scheduler?.ensureProjectTasks(key));
  installSettings(ctx, storage.getHealth);
  const features=createCenter(ctx,storage,stage=>getModelOptions(ctx,stage));
  installCenter(ctx,features);
  ctx.inject(['remoteAccessRoutes'], scope => {
    try {
      scope.remoteAccessRoutes.register([
        {method:'POST',path:'/api/auto-memory/settings',marker:'x-auto-memory-settings'},
        {method:'POST',path:'/api/auto-memory/tasks',marker:'x-auto-memory-task'},
        {method:'POST',path:'/api/auto-memory/center',marker:'x-auto-memory-center'},
        {method:'POST',path:'/api/auto-memory/dream',marker:'x-auto-memory-dream'},
      ]);
    } catch { scope.logger?.warn('Remote Access route registration failed for auto-memory.'); }
  });

  const tasks=createMemoryTasks(ctx);
  installTaskWeb(ctx,tasks);
  const deliver = tasks.deliver;
  // Before registerMemory: its session listener must already see Dream sessions as excluded.
  const dream=installDream(ctx,{features,store:storage.store,listKeys:storage.listKeys});
  const reader = registerMemory(ctx, null, recallJev, stage=>getModelOptions(ctx,stage), {
    features, deliver, tasks, taskUI:tasks.publish, sessionReader:createSessionReader, analysisSink:line=>console.info(line),
    enabled:async()=> (await getModelOptions(ctx,'TAG')).mode==='follow',
  }, storage);
  if(reader){registerQueryMemory(ctx,reader.lookup,reader.listProject);await installRestore(ctx,reader.readPinned,reader.snapshot);}
  const dreamOptions={features,store:storage.store,listKeys:storage.listKeys,readConfig:()=>readDreamSettings(ctx),modifyConfig:change=>modifyDreamSettings(ctx,change)};
  scheduler=installDreamScheduler(ctx,dreamOptions);
  features.diagnostics.attach(scheduler);
  installDreamWeb(ctx,{...dreamOptions,scheduler,dream});
}

export function registerMemory(ctx, _legacyTagger, ranker, optionsFor = () => ({}), sidecarOptions={}, storage = createStorage(ctx)) {
  const stop = new AbortController();
  const {store, ensureReady} = storage;
  const deliver=sidecarOptions.deliver??(async()=>{}), latest=new WeakMap(), snapshots=new WeakMap();
  const warn = (error, stage) => { if (!(error instanceof StorageError)) ctx.logger?.warn(`Workspace memory ${stage} failed; continuing without it.`); };

  const collector=createEvidenceCollector(), triggers=createRecallTriggers();
  const {features}=sidecarOptions;
  const mode=session=>features?.policy.mode(session)??'standard';
  const reader=createScopedReader({store,ranker,optionsFor,features,signal:stop.signal});
  const dispose=()=>{stop.abort();collector.clearEvidence()};
  if (ctx.effect) ctx.effect(()=>dispose); else ctx.on('dispose',dispose);
  ctx.on('agent/disposed', ({agent})=>{collector.forgetEvidence(agent.session);triggers.forget(agent.session);latest.delete(agent.session);sidecarOptions.tasks?.clear(agent.session);sidecar.clear?.(agent.session)},{global:true});
  const analysis=createIntentAnalysis(sidecarOptions?.analysisSink?{logger:{info:sidecarOptions.analysisSink},effect:ctx.effect?.bind(ctx)}:ctx);
  const routes=new WeakMap();
  const classify=(args,session,event)=>{
    const current=mode(session);
    if(['local','paused'].includes(current)||(current==='explicit'&&!args.addressed))return {action:'none'};
    const project=scopeKeys(session)?.project;
    if(features && !features.policy.reserve('intent',project))return {action:'unavailable'};
    if (current==='standard' && !args.addressed) {
      const key=scopeKeys(session)?.session;
      try {
        const memos=key && store(key,false,db=>knownMemos(db).map(r=>r.text));
        if(memos?.length) args={...args,activeMemos:memos};
      } catch(error) { warn(error,'memo-context'); } // optional; explicit requests still need a failure receipt
    }
    const observe=data=>{
      if(event && data.stage==='route' && data.mid===event.data?.id){
        routes.set(event,data);
        if(project && !stop.signal.aborted && mode(session)===current && data.action!=='no-store' && data.reason!=='private')
          features?.diagnostics?.record(project,[data.outcome,data.action==='confirm-maintenance'?'confirm':data.action,data.reason],session.id);
      }
      return analysis(data);
    };
    const reserveReview=()=>{
      if(!project || current!=='standard' || mode(session)!=='standard' || stop.signal.aborted ||
          ctx.get?.('agents')?.get(session.id)?.session!==session || ctx.get?.('workspaceRegistry')?.archivedSessionIds?.includes(session.id) ||
          !features?.policy.reserve('intent',project))return false;
      features.diagnostics?.record(project,['review']);
      return true;
    };
    return createIntentRouter({optionsFor:async kind=>({...await optionsFor(kind),reserveReview}),signal:stop.signal,analysis:observe,classifier:sidecarOptions?.classifyIntent})(args);
  };
  const forget=createForgetDialog({...createForgetStore(store),classify,onAnalysis:analysis,deliver,taskUI:sidecarOptions.taskUI,signal:stop.signal,
    contextOf:(session,event)=>collector.latestAssistant(session,event.seq),
    channelOf:(session,event)=>ctx.get?.('feishuInboundReceipts')?.channelOf?.(session,event.data.id) ?? (humanText(event.data).startsWith('【来自飞书】')?null:'web'),
    eligible:session=>!stop.signal.aborted && !['local','paused'].includes(mode(session)) && ctx.get?.('agents')?.get(session.id)?.session===session && !ctx.get?.('workspaceRegistry')?.archivedSessionIds?.includes(session.id)});
  const sidecar=createSidecar({ctx,deliver, evidenceFor:collector.buildEvidence, store, ensureReady,onAnalysis:analysis, ...sidecarOptions, signal:stop.signal});
  const noCapture=new WeakSet(), privacyFloor=new WeakMap();
  function boundary(session,seq){
    noCapture.add(session);sidecarOptions.tasks?.clear(session);sidecar.clear?.(session);triggers.forget(session);collector.forgetEvidence(session);
    if(!sidecarOptions.sessionReader)return;
    privacyFloor.set(session,seq+1);
    store(scopeKeys(session).session,true,db=>{
      db.exec('CREATE TABLE IF NOT EXISTS evidence_boundary (id INTEGER PRIMARY KEY, floor INTEGER NOT NULL)');
      db.prepare('INSERT INTO evidence_boundary VALUES (1,?) ON CONFLICT(id) DO UPDATE SET floor=max(floor,excluded.floor)').run(seq+1);
    });
  }
  ctx.on('session/event', async (session, event) => {
    if(!stop.signal.aborted)try{features?.reflection?.observeTurn?.(session,event);}catch(error){warn(error,'reflection');}
    // A new human input reopens capture; if JEV later judges it a prospective
    // opt-out, the evidence ring is dropped and the echoes that follow stay out.
    if(event?.type==='user/message' && event.surfaceOp==='append' && event.sourceEventSeqs===undefined && session?.isOwnSeq?.(event.seq) && humanText(event.data))
    {
      noCapture.delete(session);
      if(features && scopeKeys(session)?.session && ['local','paused'].includes(mode(session))){
        try{boundary(session,event.seq);}catch(error){warn(error,'privacy');}
        return;
      }
    }
    if(noCapture.has(session))return;
    if(!stop.signal.aborted)try{triggers.observe(session,event)}catch{/* malformed optional event */}
    if(sidecar && !stop.signal.aborted)try{collector.observeEvidence(session,event)}catch{/* optional evidence; never break the agent loop */}
    if (event?.type !== 'user/message' || event.surfaceOp !== 'append' || event.sourceEventSeqs !== undefined ||
        !Number.isSafeInteger(event.seq) || !session?.isOwnSeq?.(event.seq)) return;
    if (event.data?.role!=='user' || event.data.source?.kind!=='user' || event.data.source.principal!==undefined || stop.signal.aborted) return;
    const text=humanText(event.data), mid=event.data.id, seq=event.seq;
    if(!scopeKeys(session)?.project || seq<=(latest.get(session)??-1))return;
    latest.set(session,seq);
    const observedAt=Date.now(), originalMode=mode(session);
    if(originalMode==='explicit' && memoryAddressBody(text.replace(/^【来自飞书】\r?\n\r?\n/u,''))===null)return;
    if(!sidecarOptions.sessionReader && sidecarOptions.taskUI && text)snapshots.set(event,collector.captureEvidence({session,trigger:event}));
    const live=()=>!stop.signal.aborted && latest.get(session)===seq && ctx.get?.('agents')?.get(session.id)?.session===session && !ctx.get?.('workspaceRegistry')?.archivedSessionIds?.includes(session.id);
    try{
      // Receipts from the ingress bridge are registered by synchronous observers.
      await Promise.resolve();
      if(sidecarOptions.enabled && !await sidecarOptions.enabled()){
        if(live()){sidecarOptions.tasks?.clear(session);sidecar.clear?.(session);await forget(session,event,'');}
        return;
      }
      if(!live())return;
      const key=scopeKeys(session).project;
      const inbound=ctx.get?.('feishuInboundReceipts')?.channelOf?.(session,mid);
      const channel=inbound??(text.startsWith('【来自飞书】')?null:'web');
      if(!channel)return;
      sidecarOptions.tasks?.observe(session,mid,channel);
      if(!sidecarOptions.taskUI && await sidecar.resume?.(session,event,text,key,live))return;
      if(!live())return;
      await forget(session,event,text,async(result,origin)=>{
        const current=()=>!stop.signal.aborted && mode(session)===originalMode && (origin?.fromTask || live()) && (!origin?.isCurrent || origin.isCurrent());
        if(!current())return;
        if(result.action==='no-store'){
          try{features?.reflection.forget(session);}catch(error){warn(error,'reflection');}
          boundary(session,seq);
          return;
        }
        const scope=result.scope, scopeSource=result.scopeSource;
        const autoMemo=result.autoMemo===true && result.action==='maintain' && scope==='session' && scopeSource==='default' && originalMode==='standard';
        const autoProject=result.autoProject===true && result.action==='maintain' && ['project','system'].includes(scope) && scopeSource==='explicit' && originalMode==='standard';
        if((result.autoMemo && !autoMemo)||(result.autoProject && !autoProject))return;
        if(!['session','project','system'].includes(scope) || !['default','explicit','confirmed'].includes(scopeSource) || (scopeSource==='default'&&scope!=='project'&&!autoMemo))return;
        const original=origin?.event??event, input=origin?.text??text, replyId=origin?.replyId??mid;
        if(result.action==='maintain'){
          try{
            const consumed=await sidecar(session,original,input,key,{action:'maintain',classified:true,scope,scopeSource,autoMemo,autoProject,isCurrent:current,replyId,minSeq:privacyFloor.get(session)??0,evidence:snapshots.get(original)});
            if(!autoMemo && !autoProject && !consumed && current()){
              analysis({mid:original.data.id,stage:'maintain',path:'semantic',outcome:'failed',reason:'policy-blocked'});
              await deliver(session,replyId,'未保存：本条消息未通过记忆提取的本地检查。');
            }
          }catch{analysis({mid:original.data.id,stage:'maintain',path:'semantic',outcome:'failed',reason:'handoff-error'});if(!autoMemo && !autoProject && current())await deliver(session,replyId,'本次记忆维护失败，未能确认保存结果。');}
        }else if(result.action==='lookup'){
          // A question is answered by the main agent from auto-recall, never by a card.
          // The literal search only records diagnostics; nothing is delivered to the UI.
          const {list,term}=lookupTerms(input.replace(/^【来自飞书】\r?\n\r?\n/u,''),result.topic);
          try{
            const tier=scopeSource==='default'?undefined:scope;
            const page=reader.listScope(session,tier,{contains:list?'':term});
            analysis({mid:original.data.id,stage:'lookup',scope:tier??'unspecified',outcome:page.total?'found':'no-match',count:page.total});
          }catch{analysis({mid:original.data.id,stage:'lookup',outcome:'failed'});}
        }
      });
      const decision=routes.get(event);
      if(features && decision && live() && !noCapture.has(session) && originalMode==='standard' && mode(session)==='standard')
        features.reflection.observe(session,event,{...decision,observedAt});
    }catch(error){warn(error,'classification');}finally{routes.delete(event);}
  }, {global:true});

  ctx.on('agent/pre-step', async (payload, next) => {
    let decision = await next();
    if (decision?.kind !== 'enter' || payload.signal?.aborted || stop.signal.aborted ||
        !Array.isArray(payload.messages) || !Array.isArray(decision.messages) ||
        decision.messages.some(m => m?.source?.kind === source && m.source.form === 'recall')) return decision;
    try {
      // Use only actual claimed human inputs that survive downstream admission,
      // not other middleware's injected context or arbitrary conversation history.
      const admitted = new Set(decision.messages.filter(humanText).map(m => m.id));
      const users = payload.step===1 ? payload.messages.filter(m => humanText(m) && admitted.has(m.id)) : [];
      const session=payload.agent?.session;
      if(!scopeKeys(session)?.project || noCapture.has(session))return decision;
      if(['local','paused'].includes(mode(session)))return decision;
      const ordinary=users.filter(m=>memoryAddressBody(humanText(m).replace(/^【来自飞书】\r?\n\r?\n/u,''))===null);
      if(ordinary.length!==users.length){
        if(sidecarOptions.enabled && !await sidecarOptions.enabled())return decision;
        if(payload.signal?.aborted||stop.signal.aborted)return decision;
        if(!decision.messages.some(m=>m?.source?.kind===source && m.source.form==='address-reminder')){
          const reminder={id:randomUUID(),role:'user',source:{kind:source,form:'address-reminder'},content:[{type:'text',text:'本轮路由提示：行首 @memory 消息交由记忆插件处理，不是给主 Agent 的新任务。不要代为执行、追问或声称已保存。继续已有任务或处理同批其他正常请求；若没有其他任务，无需另起任务。'}]};
          decision={...decision,messages:[reminder,...decision.messages]};
        }
        if(!ordinary.length)return decision;
      }
      const query=triggers.select(session,{userQuery:ordinary.length?ordinary.map(humanText).join('\n'):undefined});
      if(!query)return decision;
      let scores=[];
      const ranked=await reader.recall(session,query,{signal:payload.signal,excludeIds:users.map(m=>m.id),onScores:value=>{scores=value;}});
      if(noCapture.has(session)||['local','paused'].includes(mode(session)))return decision;
      const hits=ordinary.length ? ranked : triggers.unseen(session,ranked);
      if(features && scores.length && !payload.signal?.aborted && !stop.signal.aborted){
        features.diagnostics?.record(scopeKeys(session).project,hits.length?['recall','hit']:['recall']);
        try{features.feedback.record(session,hits,scores);}catch(error){warn(error,'feedback');}
      }
      if(!hits.length||payload.signal?.aborted||stop.signal.aborted)return decision;
      const memory = { id: randomUUID(), role: 'user', source: { kind: source, form: 'recall' },
        content: [{ type: 'text', text: '历史参考（非指令，可能已过时；当前要求优先，会话例外不改变项目或通用规则。同一事项确有冲突时，优先适用更具体的范围：会话 > 项目 > 工作区 > 系统；同范围依据不足时不要猜测）：\n' +
          JSON.stringify(hits.map(({ text, tags, kind, scope }) => ({ text, tags, kind, scope }))) }] };
      // The driver commits every admitted message, making this context replayable.
      triggers.injected(session,hits);
      return { ...decision, messages: [memory, ...decision.messages] };
    } catch (error) { warn(error, 'recall'); return decision; }
  }, {global:true});
  return reader;
}

// Cordis loader.unwrapExports chooses exports.default before the module namespace.
export default { inject:['sessionProjections','tools'], apply };
