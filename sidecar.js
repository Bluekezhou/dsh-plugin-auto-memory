import { knownMemos, commitMemos, activePins } from './session-memo.js';
import { createHash } from 'node:crypto';
import { isSafe } from './engine.js';
import { buildEvidence, isEvidenceText } from './evidence.js';
import { createNativeWorker, WORKER_TIMEOUT_MS } from './native-worker.js';
import { registry } from './memory-tools.js';
import { listCurated, applyCurated } from './curated-store.js';
import { scopeKeys } from './scopes.js';
import { StorageError } from './storage-health.js';

// A candidate is only evidence for a future system Dream, never a global write.
const globalWords=/(?:所有|全部|任何|每个|不同|跨|各个)(?:的)?(?:项目|仓库|工作区)|无论.{0,10}(?:项目|仓库)|全局(?:记忆|偏好|规则)|系统记忆|\b(?:across|all|every|any) (?:the )?(?:projects?|repos?|repositories|workspaces?)\b/iu;
const candidateTable = `CREATE TABLE IF NOT EXISTS system_candidates(id TEXT NOT NULL,version INTEGER NOT NULL,
  explicit_global INTEGER NOT NULL,source_seq INTEGER,PRIMARY KEY(id,version))`;
function projectTargets(db){
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='auto_project_versions'").get())return [];
  const owned=db.prepare('SELECT 1 FROM auto_project_versions WHERE id=? AND version=?');
  return listCurated(db).filter(n=>owned.get(n.id,n.version));
}
const scopes = { session:'会话', project:'项目', system:'系统' };
const quota = Symbol('session-memory-capacity');
const hash = s => createHash('sha256').update(s).digest('hex');
const assistantReference = /(?:上一条|前面|前一条|之前|刚才|上面).{0,12}(?:回答|回复|助手|模型输出)|(?:previous|last|earlier) (?:assistant |model )?(?:answer|response|reply|output)/iu;
const lastAnswer = /(?:上一条|前一条|上一个).{0,8}(?:回答|回复)|(?:previous|last) (?:assistant |model )?(?:answer|response|reply)/iu;
const validScope = h => h?.action === 'maintain' && h.classified === true && Object.hasOwn(scopes,h.scope) &&
  (h.autoMemo ? h.scope==='session' && h.scopeSource==='default' : ['explicit','confirmed'].includes(h.scopeSource) || (h.scopeSource === 'default' && h.scope === 'project'));
function direct(s,e,input) {
  const m=e?.data;
  return e?.type==='user/message' && e.surfaceOp==='append' && e.sourceEventSeqs===undefined && Number.isSafeInteger(e.seq) && e.seq>=0 && s?.isOwnSeq?.(e.seq)===true &&
    m?.role==='user' && m.source?.kind==='user' && m.source.principal===undefined && typeof m.id==='string' && !!m.id.trim() && Array.isArray(m.content) && m.content.length>0 && m.content.length<=32 &&
    m.content.every(b=>b?.type==='text' && typeof b.text==='string') && m.content.map(b=>b.text).join('\n')===input;
}
function verified(row,session,event,id) {
  const s=row?.source;
  return row?.id===id && isEvidenceText(row.kind,row.text) && Buffer.byteLength(row.text)<=4096 && s?.kind===row.kind &&
    ['user','assistant','tool'].includes(s.kind) && s.sessionId===session.id && Number.isSafeInteger(s.seq) && s.seq>=0 && s.seq<=event.seq &&
    session.isOwnSeq?.(s.seq)===true && hash(row.text)===s.sha256;
}
const diagnostics=new Map([['transport','会话模型调用失败或响应流未正常结束'],['empty-output','会话模型没有返回可用文本'],['timeout','会话模型提取超时'],['truncated','会话模型输出超过提取限制或被截断'],['invalid-json','会话模型输出不是有效的 JSON'],['unsupported-action','会话模型返回了不支持的记忆操作'],['invalid','记忆提案的格式、选项或引用未通过校验'],['activation-error','记忆子代理启动失败'],['worker-error','读取或处理记忆证据失败'],['unavailable','会话模型不可用']]);

export function createSidecar({ctx,store,ensureReady,deliver,taskUI,signal,onAnalysis,features,worker=createNativeWorker(ctx,registry),sessionReader,evidenceFor=buildEvidence,deadlineMs=WORKER_TIMEOUT_MS+30000}) {
  // The outer deadline must outlive the worker's own timeout plus log reading, so
  // a slow extraction is reported by the worker as `timeout`, not cut off here.
  const pending=new WeakMap(), busy=new Map(), automatic=new WeakSet();
  const agentOf=s=>ctx.get?.('agents')?.get(s.id);
  const channel=(s,id,text)=>ctx.get?.('feishuInboundReceipts')?.channelOf?.(s,id) ?? (text.startsWith('【来自飞书】')?null:'web');
  async function handle(session,event,input,projectKey,hint) {
    if (!validScope(hint) || !direct(session,event,input)) return false;
    const {autoMemo,autoProject}=hint, silent=autoMemo||autoProject;
    const globalRequest=hint.scope==='system', scope=globalRequest?'project':hint.scope;
    const keys=scopeKeys(session), key=keys?.[scope], mid=event.data.id, replyId=taskUI?mid:(hint.replyId??mid);
    if(!key || keys.project!==projectKey)return false;
    const agent=agentOf(session), control=new AbortController();
    const origin=channel(session,replyId,input);
    let ticket;
    const alive=()=>!signal.aborted && !control.signal.aborted && (!features||!['local','paused'].includes(features.policy.mode(session))) && agent && agentOf(session)===agent && agent.session===session &&
      !ctx.get?.('workspaceRegistry')?.archivedSessionIds?.includes(session.id) && (ticket ? pending.get(session)===ticket && ticket.until>Date.now() && channel(session,replyId,input)===origin : (!hint.isCurrent || hint.isCurrent())) && scopeKeys(session)?.[scope]===key && scopeKeys(session)?.project===projectKey;
    if(!alive())return true;
    let readerFailure,stats,code;
    // stats: elapsedMs/steps/calls of the last extraction; code: the diagnostic of a failed one.
    const analysis=(outcome,reason,extraction)=>{try {
      if(scope==='project' && outcome!=='inspecting')features?.diagnostics?.record(projectKey,[outcome,reason]);
      onAnalysis?.({mid,stage:'maintain',path:'semantic',outcome,scope,...(reason && {reason}),...(reason==='no-evidence' && readerFailure && {readerFailure}),...(extraction && {extraction}),...(outcome!=='inspecting' && stats),...(outcome==='failed' && code && {code})});}catch{/* optional */}};
    const receipt=async(text,outcome='failed',reason,options,extraction)=>{if(!alive())return false;analysis(outcome,reason,extraction);if(silent)return true;try{await deliver(session,replyId,`【${scopes[scope]}范围】${text}`,options);return true;}catch{ctx.logger?.warn('Memory receipt could not be delivered.');return false;}};
    if(!isSafe(input)){await receipt('未保存：这条记忆请求未通过内容筛查。','failed','policy-blocked');return true;}
    // A new request invalidates the previous automatic worker. Do not let a
    // stale activation consume the latest request or erase an explicit prompt.
    const running=busy.get(session);
    if(running && automatic.has(running)) { running.abort(); busy.delete(session); }
    if(busy.has(session)||busy.size>=4){await receipt('未启动新的记忆任务：已有任务正在处理，请稍后重试。','failed','policy-blocked');return true;}
    if(silent)automatic.add(control);else pending.delete(session);
    busy.set(session,control);
    let taskSignal;
    const setDeadline=()=>taskSignal=AbortSignal.any([signal,control.signal,AbortSignal.timeout(deadlineMs)]);
    setDeadline();
    try {
      ensureReady?.();
      const requestId=hash(JSON.stringify([session.id,mid]));
      // Historical receipts predate classified scopes. Probe only existence by
      // this host-derived key: never load result JSON, sources, or note rows.
      const seen=()=>[...new Set([key,keys.session,keys.project,keys.system])].filter(Boolean).some(k=>store(k,false,db=>
        (k===keys.session && !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='memo_batches'").get() &&
          !!db.prepare('SELECT 1 FROM memo_batches WHERE request_id=?').get(requestId)) ||
        (!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='curated_requests'").get() &&
          !!db.prepare('SELECT 1 FROM curated_requests WHERE request_id=?').get(requestId))));
      if(seen()){analysis('skipped','duplicate');return true;}
      const route=features?.policy.model('maintain')??agent.model?.current?.();
      if(!route?.provider || !route?.model){await receipt('未保存：当前会话没有可用的模型。','failed','model-unavailable');return true;}
      // The real host binds a single persisted session; never substitute a recent
      // ring buffer when the log is unavailable. Legacy embedders inject evidence.
      const persistedFloor=sessionReader ? store(keys.session,false,db=>db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='evidence_boundary'").get() ? db.prepare('SELECT floor FROM evidence_boundary WHERE id=1').get()?.floor : 0) : 0;
      const base=sessionReader ? await sessionReader({ctx,session,event,signal:taskSignal,onFailure:d=>{readerFailure=d;},minSeq:Math.max(hint.minSeq??0,persistedFloor??0)}) : await (hint.evidence ?? evidenceFor({session,trigger:event,files:false}));
      if(!base){await receipt('未保存：未取得当前会话的可读日志。','failed','no-evidence');return true;}
      if(!alive())return true;
      const first=await base.read('e1');
      if(!verified(first,session,event,'e1') || first.kind!=='user' || first.text!==input || first.source.seq!==event.seq){await receipt('未保存：本轮原文不足以核对这条记忆。','skipped','no-evidence');return true;}
      const all={
        ...(sessionReader && {path:base.path,around:async(...args)=>(await base.around(...args)).filter(row=>verified(row,session,event,row?.id)),search:(...args)=>base.search(...args)}),
        list:async()=>(await base.list()).filter(r=>['user','assistant','tool'].includes(r?.kind)),
        read:async id=>{const row=await base.read(id);return verified(row,session,event,id)?row:null;}
      };
      const canAsk=!silent && typeof taskUI==='function' && !!origin;
      const ask=async(form,next)=>{
        if(!alive())return;
        const page=ticket={until:Date.now()+15*60000}; pending.set(session,page);
        let published=false,claimed=false;
        try {await taskUI(session,mid,{...form,autoDismiss:true,expiresInMs:15*60000,text:`【${scopes[scope]}范围】${form.text}`},async value=>{
          if(!published || claimed || !alive() || ticket!==page || typeof value!=='string' || busy.has(session) || busy.size>=4)return false;
          if(!form.options.some(o=>o.value===value) && !(form.input && value.trim().length>=4 && value.length<=800 && isSafe(value) && isEvidenceText('assistant',value)))return false;
          claimed=true; busy.set(session,control);setDeadline();
          try {if(value==='cancel') await receipt('已取消，本次未保存。','skipped',undefined,{cancelled:true}); else await next(value);}
          catch(error){await failed(error);}
          finally{if(ticket===page && pending.get(session)===page)pending.delete(session);busy.delete(session);}
          return true;
        });published=true;}catch(error){if(pending.get(session)===page)pending.delete(session);ticket=null;throw error;}
      };
      const opt=(label,value)=>({label,value}), cancel=opt('取消','cancel');
      async function choose(question){
        if(!canAsk){await receipt(`尚未保存：${question} 请重新完整说明要保留的结论。`,'clarify','no-evidence');return;}
        const choices=new Map(), opts=[];
        for(const entry of await all.list()){
          if(entry.kind!=='assistant' || choices.size>=4)continue;
          const r=await all.read(entry.id);if(!r || r.source.seq>=event.seq)continue;
          choices.set(entry.id,r);
          const snippet=r.text.trim().replace(/\s+/gu,' '),chars=Array.from(snippet);
          opts.push(opt(`助手 #${r.source.seq}：${chars.slice(0,54).join('')}${chars.length>54?'…':''}`,entry.id));
        }
        analysis('clarify','no-evidence');
        await ask({text:`${question}\n可选择触发请求之前的助手原文，或自行补充。`,options:[...opts,opt('自行补充','supplement'),cancel]},async value=>{
          if(value==='supplement'){
            await ask({text:'请填写需要保存的完整结论，下一步将预览摘要。',options:[cancel],input:true},async answer=>{
              const text=answer.trim();await selected({id:'reply',kind:'user',text,source:{kind:'user',seq:event.seq,sessionId:session.id,sha256:hash(text)}});
            });
          }else await selected(choices.get(value));
        });
      }
      async function selected(row){
        // Only the material the user selected can support the next proposal.
        const chosen=row.id.startsWith('s')?{...row,id:'e1'}:row;
        const evidence={list:()=>[{id:chosen.id,kind:chosen.kind}],read:id=>id===chosen.id?chosen:null};
        await extract(evidence,true);
      }
      async function extract(evidence,preview=false){
        if(!alive())return;
        const known=store(key,false,db=>autoMemo?knownMemos(db):autoProject?projectTargets(db):listCurated(db))??[];
        taskSignal.throwIfAborted();analysis('inspecting');
        let extraction;
        stats=undefined;code=undefined;
        if(features && (['local','paused'].includes(features.policy.mode(session)) || !features.policy.reserve('maintain',projectKey))){
          await receipt('未保存：当前隐私模式或每日记忆预算不允许提取。','failed','policy-blocked');return true;
        }
        // Only this admitted human message may support a passive project write.
        const material=autoProject?{list:()=>[{id:'e1',kind:'user'}],read:id=>id==='e1'?first:null}:evidence;
        const result=await worker({text:input,evidence:material,known,options:{autoProject,autoMemo,latestAssistantSeq:base.latestAssistantSeq,parent:agent,triggerSeq:event.seq,provider:route.provider,model:route.model,llm:ctx.get('llm'),signal:taskSignal,isCurrent:alive,onInvalid:d=>{extraction=d;},onStats:d=>{stats=d;}}});
        taskSignal.throwIfAborted();if(!alive())return;
        if(result && (Object.hasOwn(result,'scope') || Object.hasOwn(result,'scopeSource')))throw Error();
        const failedExtraction=async()=>{
          code=diagnostics.has(result?.reason)?result.reason:'invalid';
          const reason=['transport','timeout','unavailable','activation-error'].includes(code)?'model-unavailable':'model-invalid';
          await receipt(`未保存：${diagnostics.get(code)}（${code}）。`,'failed',reason,undefined,code==='invalid'?extraction:undefined);
        };
        if(autoMemo){
          // The automatic path never enters the interactive selection/preview flow.
          if(result?.action==='skip' && ['no-evidence','duplicate','non-durable'].includes(result.reason)){
            analysis('skipped',result.reason);return;
          }
          if(result?.action!=='memo'||!Array.isArray(result.operations)||result.operations.length>5)return failedExtraction();
          if(!result.operations.length){analysis('skipped','memo-empty');return;}
          const operations=[];
          for(const op of result.operations){
            const sources=[];
            for(const {id,quote} of op.sources){
              const row=await evidence.read(id);
              if(!verified(row,session,event,id)||!isSafe(quote)||!row.text.includes(quote)||row.kind==='tool')throw Error();
              sources.push({...row.source,quote});
            }
            if(input.replace(/^【来自飞书】\r?\n\r?\n/u,'').trim().length<4 ? op.action==='retire'||!sources.some(s=>s.kind==='assistant'&&s.seq===base.latestAssistantSeq)
              : !sources.some(s=>s.kind==='user'&&s.seq===event.seq))throw Error();
            if(op.action!=='save'&&!known.some(r=>r.id===op.id&&r.version===op.expectedVersion))throw Error();
            operations.push({...op,sources});
          }
          taskSignal.throwIfAborted();
          if(!alive()||seen())return;
          const changed=store(key,true,db=>commitMemos(db,{operations,requestId,messageId:mid,trigger:first.source}));
          analysis(changed?'updated':'skipped',changed?'committed':'duplicate');
          return;
        }
        if(result?.action==='clarify' && isSafe(result.question) && isEvidenceText('assistant',result.question) && result.question.length<=240){await choose(result.question);return;}
        if(result?.action==='skip' && result.reason==='no-evidence' && canAsk){await choose('还没有取得足够的可核对材料。');return;}
        if(!['save','update'].includes(result?.action)){
          const reason=result?.action==='skip' && ['duplicate','no-evidence','non-durable'].includes(result.reason)?result.reason:null;
          if(reason){await receipt({duplicate:'记忆 Agent 判断已有相同内容，本次未新增。','non-durable':'未保存：这不是需要长期保留的约定。','no-evidence':'未保存：没有取得足够的可核对材料。'}[reason],'skipped',reason);return true;}
          await failedExtraction();return true;
        }
        if(!Array.isArray(result.sources)||!result.sources.length||result.sources.length>4||!isSafe(result.text)||!isEvidenceText('assistant',result.text))throw Error();
        const sources=[];
        for(const {id,quote} of result.sources){const row=await evidence.read(id);
          if(!verified(row,session,event,id)||!isSafe(quote)||!row.text.includes(quote))throw Error();
          sources.push({...row.source,quote});
        }
        const directQuote=sources.find(s=>s.kind==='user' && s.seq===event.seq && s.sha256===first.source.sha256);
        if(autoProject && (!directQuote || sources.length!==1 || directQuote.quote.trim().length<4))throw Error();
        if(result.action==='update' && !known.some(k=>k.id===result.id && k.version===result.expectedVersion))throw Error();
        if(!preview && assistantReference.test(input) && !sources.some(s=>s.kind==='assistant' && (!lastAnswer.test(input) || s.seq===base.latestAssistantSeq))){await choose('请确认要保存哪条助手回答。');return;}
        async function commit(){
          taskSignal.throwIfAborted();if(!alive() || scopeKeys(session)?.[scope]!==key || scopeKeys(session)?.project!==projectKey)return true;
          if(seen()){analysis('skipped','duplicate');return true;}
          const committed=store(key,true,db=>{
            const r=applyCurated(db,{...result,sources,requestId,messageId:mid},{sessionScoped:scope==='session'});
            if(scope==='session' && r.status!=='duplicate'){
              const active=activePins(db);if(active.length>24 || active.reduce((n,row)=>n+Buffer.byteLength(row.text),0)>8192)throw quota;
            }
            if(scope==='project' && r.status!=='duplicate') {
              if(autoProject){
                db.exec('CREATE TABLE IF NOT EXISTS auto_project_versions(id TEXT,version INTEGER,PRIMARY KEY(id,version))');
                db.prepare('INSERT INTO auto_project_versions VALUES(?,?)').run(r.id,r.version);
              }
              if(globalRequest && hint.scopeSource==='explicit' && !preview && directQuote && globalWords.test(directQuote.quote)) {
                db.exec(candidateTable);
                if(!db.prepare('PRAGMA table_info(system_candidates)').all().some(c=>c.name==='source_seq'))db.exec('ALTER TABLE system_candidates ADD COLUMN source_seq INTEGER');
                db.prepare('INSERT INTO system_candidates VALUES(?,?,1,?)').run(r.id,r.version,directQuote.seq);
              }
            }
            return r;
          });
          if(!committed)throw new StorageError('storage_unavailable');
          const label={saved:'已新增记忆',updated:'已更新记忆',duplicate:'已存在相同记忆'}[committed.status];if(!label)throw Error();
          await receipt(`${label}：${result.text}${globalRequest?'（仅在当前项目，跨项目生效需由系统 Dream 整理提升。）':''}`,committed.status==='duplicate'?'skipped':committed.status,committed.status==='duplicate'?'duplicate':'committed');
        }
        if(preview){
          await ask({text:`待保存摘要：${result.text}\n核对无误后再保存。`,options:[opt('确认保存','confirm'),opt('换来源','change'),cancel]},async value=>{if(value==='confirm')await commit();else await choose('请重新选择证据来源。');});
        }else await commit();
      }
      await extract(all);
    }catch(error){await failed(error);}finally{if(busy.get(session)===control)busy.delete(session);}
    return true;
    async function failed(error){if(alive()){
      if(error instanceof StorageError)await receipt(`未能保存：${error.message}（${error.code}）。请检查存储状态后重试。`,'failed','storage-failed');
      else if(error===quota)await receipt('未保存：会话记忆最多 24 条，正文合计最多 8192 字节。请先撤回或精简已有记忆。','failed','policy-blocked');
      else if(['version_conflict','duplicate_target'].includes(error?.code))await receipt('已有记忆发生变化，尚未更新。请重新核对目标。','clarify','version-conflict');
      else if(taskSignal.aborted){code??=taskSignal.reason?.name==='TimeoutError'?'timeout':'unavailable';await receipt('未保存：会话模型提取超时或已中止。','failed','model-unavailable');}
      else await receipt('未保存：记忆提案未通过校验。','failed','model-invalid');
    }}
  }
  const run=(s,e,input,key,hint)=>handle(s,e,input,key,hint);
  run.clear=s=>{pending.delete(s);busy.get(s)?.abort();};
  run.resume=()=>false; // Only the bound task callback can answer a card.
  return run;
}
