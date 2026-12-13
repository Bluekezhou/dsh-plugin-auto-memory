import { mayNeedMemoryIntent, memoryAddressBody } from './intent-jev.js';
import { isSafe } from './engine.js';

const names = { session: '会话', project: '项目', system: '系统' };
const feishu = /^【来自飞书】\r?\n\r?\n/u;
const yes = /^(?:对|是|是的|确认|确认撤回|确定)[。！!]?$/u;
const no = /^(?:取消|算了|不要|不对|否|不撤回)[。！!]?$/u;
const choices = { '1':'session', '2':'project', '3':'system', 会话:'session', 对话:'session', 项目:'project', 系统:'system', 全局:'system' };
const scopeReply = text => choices[/^(?:范围[：:]\s*)?(?:本次|当前|这个|本)?([123]|会话|对话|项目|系统|全局)(?:范围|记忆)?[。！!]?$/u.exec(text)?.[1]];
const label = text => typeof text === 'string' && text.length <= 120 && isSafe(text) && !/[\r\n]/u.test(text);
const topicReply = text => /^(?:主题|补充主题)[：:]\s*(\S.{0,119})$/u.exec(text)?.[1];
const describe = row => `【${names[row.scope]}范围】${row.text}`;
const storageCode = value => ['profile_unavailable', 'storage_permission', 'unsafe_store', 'storage_unavailable'].includes(value?.code) ? `（${value.code}）` : '';

const option = (label,value=label) => ({label,value});
const clip = (text,max=160) => { const chars=Array.from(text.replace(feishu,'').trim()); return chars.length>max ? chars.slice(0,max).join('')+'…' : chars.join(''); };
// Always say WHAT the scope applies to: the user's own sentence for a save,
// the literal topic (or that sentence) for a withdrawal. Lookup never asks.
function scopeQuestion({intent,original,topic}) {
  const said = typeof original?.text === 'string' && original.text.trim() ? clip(original.text) : '';
  if (intent === 'maintain') return said ? `要把下面这句话保存为记忆，请选择范围：\n「${said}」` : '这次保存记忆要用哪个范围？';
  if (topic) return `要撤回关于「${topic}」的记忆，请选择范围：`;
  return said ? `要撤回与下面这句话相关的记忆，请选择范围：\n「${said}」` : '这次撤回记忆要用哪个范围？';
}
const scopeOptions = [option('会话（仅本次对话）','会话'),option('项目（当前目录）','项目'),option('系统（所有项目）','系统')];
const verbs = {maintain:'保存或更新约定',forget:'撤回已有记忆'};
function taskForm(fields) {
  const cancel = option('取消');
  switch (fields.phase) {
    case 'scope': return {text:scopeQuestion(fields),options:[...scopeOptions,cancel]};
    case 'action': return {text:`关于「${fields.topic}」，请选择操作。`,options:[...fields.choices.map(k=>option(verbs[k],k)),cancel]};
    case 'topic': return {text:'请输入要撤回的记忆主题。',options:[cancel],input:true};
    case 'select': return {text:'请选择要撤回的记忆，选定后仍需确认。',options:[...fields.rows.map((r,i)=>option(describe(r),String(i+1))),cancel]};
    case 'confirm': return {text:`是否撤回这条记忆？\n${describe(fields.row)}`,options:[option('确认撤回','对'),cancel]};
    case 'global-confirm': return {text:`是否将这句话保存为所有项目通用的约定？\n「${fields.original.text.replace(feishu,'').trim()}」`,options:[option('确认保存','对'),cancel]};
    case 'maintain-confirm': return {text:`这句话看起来是需要长期保留的约定，要保存为${fields.scope?names[fields.scope]:''}记忆吗？\n「${fields.original.text.replace(feishu,'').trim()}」`,options:[option('确认保存','对'),cancel]};
  }
}

/** Only native admissions may start a dialog. Channel identity comes from a
 * host receipt, never from the Feishu label in the text. A new native turn
 * invalidates outstanding async work before we inspect its body. */
export function createForgetDialog({ search, retire, deliver, signal, classify, taskUI, onAnalysis, eligible = () => true, contextOf = () => undefined,
  channelOf = (_session, event) => feishu.test(event.data.content[0]?.text) ? null : 'web',
  ttlMs = 5 * 60_000, cooldownMs = 30 * 60_000, now = Date.now }) {
  const states = new WeakMap(), tasks = new WeakMap(), declined = new WeakMap();
  // After the user turns down an uncertain save prompt, do not ask the same
  // kind of uncertain question again in this session for a while.
  const cooling = (session,intent) => (declined.get(session)?.[intent] ?? 0) > now();
  const decline = (session,intents) => { const d={...declined.get(session)}; for (const i of intents) if (i === 'maintain') d[i]=now()+cooldownMs; declined.set(session,d); };
  async function handle(session, event, input, onIntent) {
    const m = event?.data;
    if (!session || session.header?.origin !== undefined || (session.header?.delegationDepth ?? 0) !== 0 ||
        signal?.aborted || event?.type !== 'user/message' || event.surfaceOp !== 'append' ||
        event.sourceEventSeqs !== undefined || !Number.isSafeInteger(event.seq) || event.seq < 0 ||
        session.isOwnSeq?.(event.seq) !== true || m?.role !== 'user' || m.source?.kind !== 'user' ||
        m.source.principal !== undefined || typeof m.id !== 'string' || !m.id) return false;
    const prev = states.get(session);
    if (prev && event.seq <= prev.seq) return false;
    const turn = { seq: event.seq };
    states.set(session, turn);
    if (taskUI && input === '') tasks.delete(session); // explicit privacy/disabled reset
    if (!eligible(session,event) || !Array.isArray(m.content) || m.content.length !== 1 || m.content[0]?.type !== 'text' ||
        typeof input !== 'string' || input !== m.content[0].text) return false;
    const channel = channelOf(session,event);
    if (!channel || (channel === 'web' && feishu.test(input))) return false;
    const body = input.replace(feishu,'');
    const addressedBody=memoryAddressBody(body);
    if(addressedBody!==null)tasks.delete(session); // An explicit request never answers a pending confirmation.
    const addressHint = text => channel==='web'
      ? deliver(session,m.id,`${text} 无需暂停当前任务。`,{addressHint:true})
      : deliver(session,m.id,text);
    if(addressedBody===''){await addressHint('用法：@memory 后写明要保存、更正或撤回的内容。例如：@memory 保存本项目的发布规则。未执行操作。');return true;}
    const prevState = addressedBody===null && prev?.channel === channel && prev.until > now() ? prev : null;
    const admit = () => states.get(session) === turn;
    if (!mayNeedMemoryIntent(body)) return true;
    return advance(prevState,addressedBody??body.trim(),null);

    async function advance(state,text,ticket) {
      const currentTurn = () => (ticket ? tasks.get(session) === ticket && ticket.until > now() : admit()) && !signal?.aborted && eligible(session,event);
      const alive = () => currentTurn() && channelOf(session,event) === channel;
      const tell = msg => deliver(session,m.id,msg);
      let rootMid = m.id;
      const observe = (stage,outcome,extra) => {
        try { Promise.resolve(onAnalysis?.({mid:m.id,rootMid,action:'forget',stage,outcome,...extra})).catch(()=>{}); } catch { /* observational */ }
      };
      if (prev?.phase && !state) { rootMid = prev.rootMid; observe('feedback','expired',{action:prev.intent ?? 'forget'}); rootMid = m.id; }
      const prompt = async (msg,fields) => {
        let offered;
        if (taskUI) {
          if (!alive()) return;
          // A pending question supplies no conversational hint to unrelated chat.
          delete turn.hint;
          const form = {...taskForm(fields),expiresInMs:ttlMs}, next = {until:now()+ttlMs};
          if (fields.intent === 'maintain' || (fields.phase === 'action' && fields.choices.includes('maintain'))) form.autoDismiss = true;
          const values = form.options.map(o=>o.value);
          tasks.set(session,next);
          let published = false, claimed = false;
          const respond = async value => {
            if (!published || claimed || tasks.get(session) !== next || next.until <= now() || signal?.aborted ||
                !eligible(session,event) || channelOf(session,event) !== channel || typeof value !== 'string') return false;
            let answer = value;
            if (!values.includes(value)) {
              if (!form.input || !label(value) || !value.trim() || !mayNeedMemoryIntent(value)) return false;
              answer = `主题：${value.trim()}`;
              if (topicReply(answer) !== value.trim()) return false;
            }
            claimed = true; // atomic claim before the first await
            return advance({...fields,rootMid},answer,next);
          };
          try { await taskUI(session,m.id,form,respond); }
          catch (error) { if (tasks.get(session) === next) tasks.delete(session); throw error; }
          published = true;
          offered = tasks.get(session) === next;
        } else {
          await tell(msg);
          // Legacy Feishu delivery consumes the receipt. Pin its verified epoch
          // and require the next real admission to come from that binding.
          offered = currentTurn();
          if (offered) Object.assign(turn, fields, {channel,rootMid,until:now()+ttlMs});
        }
        if (offered) {
          if (fields.phase === 'global-confirm') observe('selection','offered',{action:'maintain',scope:'system',scopeSource:'uncertain'});
          if (fields.phase === 'maintain-confirm') observe('selection','offered',{action:'maintain',...(fields.scope ? {scope:fields.scope,scopeSource:fields.scopeSource} : {scopeSource:'uncertain'})});
          if (fields.phase === 'confirm') observe('selection','offered',{scope:fields.row.scope});
        }
      };
      const confirm = row => prompt(`是否撤回这条记忆？\n${describe(row)}\n请在同一会话和来源渠道、${Math.ceil(ttlMs/60_000)} 分钟内回复“对”确认，或回复“取消”。`, {phase:'confirm',row});
      let result, original = {event,text:input};
      if (state?.phase) {
        rootMid = state.rootMid;
        if (no.test(text)) { decline(session,state.phase === 'action' ? state.choices : ['global-confirm','maintain-confirm'].includes(state.phase) ? ['maintain'] : state.phase === 'scope' ? [state.intent] : []); observe('feedback','cancelled',{action:state.intent ?? 'forget'}); await deliver(session,m.id,'已取消，没有更改或撤回记忆。',{cancelled:true}); return true; }
        if (state.phase === 'confirm' && yes.test(text)) {
          observe('feedback','confirmed',{scope:state.row.scope});
          let retired;
          try { retired = await retire(session,state.row,m.id); } catch (error) { retired = {status:'failed',code:error?.code}; }
          observe('final',retired === true || ['retired','already_retired'].includes(retired?.status) ? 'success' : 'failed',{scope:state.row.scope});
          if (alive()) await tell(retired === true || retired?.status === 'retired' ? `已撤回记忆：${describe(state.row)}` :
            retired?.status === 'already_retired' ? '这条记忆已撤回，本次没有再次修改。' :
            retired === false || retired?.status === 'stale' ? '这条记忆已变化或已不存在，未撤回。请重新查找。' : `未能确认撤回结果${storageCode(retired)}，请重新查找。`);
          return true;
        }
        if (state.phase === 'select' && /^\d+$/u.test(text)) {
          const row = /^[1-9]\d*$/u.test(text) && state.rows[Number(text)-1];
          if (row) { observe('feedback','selected',{scope:row.scope}); await confirm(row); }
          else await tell('编号不在列表内，未撤回。请重新说要忘掉的主题。');
          return true;
        }
        if (state.phase === 'action' && state.choices.includes(text)) {
          if (!state.scope) {
            await prompt('',{phase:'scope',intent:text,original:state.original,topic:state.topic});
            return true;
          }
          original=state.original;
          result={action:text,topic:state.topic,scope:state.scope,scopeSource:state.scopeSource};
        } else if (state.phase === 'maintain-confirm' && yes.test(text)) {
          original=state.original;
          observe('feedback','confirmed',{action:'maintain',...(state.scope && {scope:state.scope,scopeSource:state.scopeSource})});
          if (!state.scope) { const fields={phase:'scope',intent:'maintain',original,topic:state.topic}; await prompt(`${scopeQuestion(fields)}\n请回复“会话”、“项目”或“系统”（编号 1、2、3），也可以回复“取消”。`,fields); return true; }
          result={action:'maintain',scope:state.scope,scopeSource:state.scopeSource,topic:state.topic};
        } else if (state.phase === 'global-confirm' && yes.test(text)) {
          original=state.original;
          result={action:'maintain',scope:'system',scopeSource:'confirmed'};
          observe('feedback','confirmed',{action:'maintain',scope:'system',scopeSource:'confirmed'});
        } else if (state.phase === 'scope' && /^(?:全部|所有|都要|所有范围|全部范围)[。！!]?$/u.test(text)) {
          await tell('没有撤回或更改任何记忆。“全部”不是单一范围。如果指所有项目通用的全局记忆，请回复“系统”或“3”；不会批量删除。也可以回复“取消”。');
          if(currentTurn() && state.until>now())Object.assign(turn,{phase:'scope',intent:state.intent,original:state.original,topic:state.topic,channel,rootMid,until:state.until});
          return true;
        } else if (state.phase === 'scope' && scopeReply(text)) {
          const scope = scopeReply(text);
          original = state.original;
          result = {action:state.intent,scope,scopeSource:'confirmed',topic:state.topic};
          observe('feedback','selected',{action:result.action,scope,scopeSource:'confirmed'});
        } else if (state.phase === 'topic' && topicReply(text)) {
          result = {...state.query, topic:topicReply(text)};
        } else { observe('feedback','expired',{action:state.intent ?? 'forget'}); rootMid = m.id; }
      }
      if (!result) {
        if (ticket) return false; // Task replies never become new classification inputs.
        let previous;
        try { previous = contextOf(session,event); } catch { /* optional context */ }
        try { result = await classify?.({text,...(addressedBody!==null&&{addressed:true}),topic:state?.hint,channel:channel === 'web' ? 'web' : 'feishu',mid:m.id,...(typeof previous === 'string' && previous && {previous})},session,event); }
        catch { /* unavailable: no writes, no fallback */ }
        if (!alive()) {
          if (result?.action === 'maintain') observe('maintain','skipped',{action:'maintain',reason:'stale',path:'semantic'});
          return true;
        }
        // @memory only writes. An addressed question is an unsupported request, not a
        // lookup: questions are answered by the main agent from auto-recall.
        if(addressedBody!==null && (!result || ['none','ambiguous','unavailable','lookup'].includes(result.action))){
          if(result?.action==='unavailable'||!result)await tell('记忆意图判定不可用，未执行操作。');
          else await addressHint('未执行操作。请在 @memory 后说明是保存、更正还是撤回，以及具体内容。');
          return true;
        }
        if (!result) return true;
        // Store at most a literal topic, never an invented referent or the value/history.
        const topic = label(result.topic) && (text.includes(result.topic) || result.topic === state?.hint) ? result.topic : undefined;
        if (topic && topic.length <= 48 && /^[\p{L}\p{N}][\p{L}\p{M}\p{N} +#_.-]*$/u.test(topic) && topic !== text) Object.assign(turn,{channel,hint:topic,until:now()+ttlMs});
        result = {...result,topic};
        const quiet = intents => { observe('selection','suppressed',{action:intents[0]}); return true; };
        if (['confirm-maintenance','confirm-global-maintenance'].includes(result.action) && cooling(session,'maintain')) return quiet(['maintain']);
        if (result.action === 'scope-clarify' && cooling(session,result.intent)) return quiet([result.intent]);
        if (result.action === 'clarify-action' && Array.isArray(result.choices) && result.choices.some(c => cooling(session,c))) return quiet(result.choices.filter(c => cooling(session,c)));
        if (result.action === 'no-store') {
          await onIntent?.({action:'no-store'},{...original,replyId:m.id,isCurrent:()=>alive()});
          return true;
        }
        if (result.action === 'confirm-maintenance') {
          const tier = Object.hasOwn(names,result.scope) && ['explicit','default'].includes(result.scopeSource) ? {scope:result.scope,scopeSource:result.scopeSource} : {};
          await prompt(`这句话看起来是需要长期保留的约定，要保存为记忆吗？\n「${text}」\n尚未保存。请在同一会话和渠道、${Math.ceil(ttlMs/60_000)} 分钟内回复“对”或“取消”。`,{phase:'maintain-confirm',intent:'maintain',original,topic,...tier});
          return true;
        }
        if (result.action === 'confirm-global-maintenance') {
          await prompt(`要把下面这句话作为所有项目通用的约定保存吗？\n「${text}」\n尚未保存。请在同一会话和渠道、${Math.ceil(ttlMs/60_000)} 分钟内回复“对”或“取消”。`,{phase:'global-confirm',intent:'maintain',original});
          return true;
        }
        if (result.action === 'clarify-action') {
          const opts = result.choices;
          if (topic && Array.isArray(opts) && opts.length === 2 && opts[0] !== opts[1] && opts.every(k => Object.hasOwn(verbs,k))) {
            if (taskUI) await prompt('',{phase:'action',choices:[...opts],topic,original,scope:result.scope,scopeSource:result.scopeSource});
            else await tell(`关于「${topic}」，你是想${verbs[opts[0]]}，还是${verbs[opts[1]]}？`);
          }
          return true;
        }
        if (result.action === 'scope-clarify' && ['maintain','forget'].includes(result.intent)) {
          const fields={phase:'scope',intent:result.intent,original,topic};
          await prompt(`${scopeQuestion(fields)}\n请回复“会话”、“项目”或“系统”（编号 1、2、3），也可以回复“取消”。`,fields);
          return true;
        }
      }
      const {action,scope,scopeSource,topic} = result;
      if (!['maintain','lookup','forget'].includes(action)) return true;
      if (!Object.hasOwn(names,scope) || !['explicit','default','confirmed'].includes(scopeSource)) return true;
      const query = {scope,scopeSource,...(topic && {topic})};
      const isCurrent = () => alive() && eligible(session,original.event);
      if (!isCurrent()) return true;
      if (action !== 'forget') {
        await onIntent?.({action,...query,...(result.autoMemo===true && {autoMemo:true}),...(result.autoProject===true && {autoProject:true})},{...original,replyId:m.id,isCurrent,...(ticket && {fromTask:true})});
        return true;
      }
      if (!topic) {
        await prompt('要撤回哪个主题的记忆？请回复“主题：”加上主题名称，例如“主题：验收代号”。', {phase:'topic',query:{action,...query}});
        return true;
      }
      if (!label(topic)) return true;
      let rows;
      try { rows = await search(session,query); } catch (error) { if (alive()) await tell(`无法查找记忆，未撤回${storageCode(error)}。`); return true; }
      if (!alive()) return true;
      if (!Array.isArray(rows) || !rows.every(r => r && Object.hasOwn(names,r.scope) && (!scope || scope === r.scope) &&
          typeof r.id === 'string' && r.id.length && Number.isSafeInteger(r.version) && r.version > 0 && isSafe(r.text))) {
        await tell('无法核对候选记忆，未撤回。'); return true;
      }
      rows = rows.map(row => Object.freeze({...row}));
      observe('selection','candidates',{count:rows.length,...(scope && {scope})});
      if (!rows.length) await tell('没有找到匹配的活跃记忆，未撤回。');
      else if (rows.length === 1) await confirm(rows[0]);
      else if (rows.length > 12) await tell('匹配的记忆过多，未撤回。请用更具体的主题重新查找。');
      else await prompt(`找到以下记忆，请回复一个编号，选定后还需确认：\n${rows.map((r,i) => `${i+1}. ${describe(r)}`).join('\n')}\n也可以回复“取消”。`,{phase:'select',rows});
      return true;
    }
  }
  // Pre-step guidance is never a prediction of intent or authorization.
  handle.expects = (session,input) => {
    if (taskUI) return false;
    const state = states.get(session);
    if (!state?.phase || signal?.aborted || state.until <= now() || typeof input !== 'string') return false;
    const text = input.replace(feishu,'').trim();
    return no.test(text) || (['confirm','global-confirm','maintain-confirm'].includes(state.phase) && yes.test(text)) || (state.phase === 'select' && /^\d+$/u.test(text)) ||
      (state.phase === 'topic' && Boolean(topicReply(text))) || (state.phase === 'scope' && Boolean(scopeReply(text)));
  };
  return handle;
}
