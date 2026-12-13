import {classifyMemoryIntent,isMemoryIntentBlocked,resolvedTier} from './intent-jev.js';
import {isSafe} from './engine.js';

// LOCAL retrieval hints only. Neither scope nor permission to act derives from wording.
export function lookupTerms(input,hint='') {
  const list=/有哪些|有什么记忆|所有记忆|全部记忆|记忆列表|列出.*记忆/u.test(input);
  const concrete=input.match(/(?:验收代号|代号|包管理器|发布流程|命名规则)/u)?.[0];
  const literal=input.match(/[「“]([^「」“”]{1,80})[」”]/u)?.[1] ?? input.match(/(?:查一下|查询|查查|想知道)(.{1,60}?)(?:相关的?|的项目记忆|的记忆|记了什么)/u)?.[1];
  const topic=[literal,concrete,hint].find(t=>t && isSafe(t));
  return {list,topic,term:topic??(isSafe(input)?input:'')};
}
export function createIntentRouter({optionsFor,signal,analysis,classifier=classifyMemoryIntent}){
  const record = data => {
    try { Promise.resolve(analysis?.({policy:'intent-v2',...data})).catch(()=>{}); } catch { /* optional */ }
  };
  return async ({text,topic,mid,previous,activeMemos,addressed=false})=>{
    if(isMemoryIntentBlocked(text)){
      record({mid,stage:'route',outcome:'filtered',action:'none',reason:'local_skip'});
      return {action:'none'};
    }
    let readingSettings=true;
    try{
      signal?.throwIfAborted();
      let metrics={};const opts=await optionsFor('JEV');
      readingSettings=false;
      const {topic:proposed,...result}=await classifier(text,{...opts,signal,...(addressed&&{addressed:true}),...(previous&&{previous}),...(!addressed&&activeMemos?.length&&{activeMemos}),onAnalysis:m=>{metrics=m;}});
      const {action}=result;
      const {scope,scopeSource}=result;
      record({...metrics,action,...(scope&&{scope}),...(scopeSource&&{scopeSource}),...(result.autoMemo===true&&{autoMemo:true}),mid,stage:'route',outcome:'classified'});
      // Implicit revisions never enter withdrawal, confirmation or topic selection.
      if(result.autoMemo===true) return !addressed && action==='maintain' && scope==='session' && scopeSource==='default' ? result : {action:'none'};
      const local=lookupTerms(text,topic);
      const anchored=typeof proposed==='string' && proposed.length<=80 && !isMemoryIntentBlocked(proposed) && (text.includes(proposed)||proposed===topic);
      const subject=anchored?proposed:local.topic, term=subject??local.term;
      if(action==='ambiguous') {
        const scores=metrics.scores;
        const s=metrics.scopeScores;
         // Weak write scores are neither authority to save nor a reason to interrupt.
         if(!scores || metrics.reason!=='close_scores') return {action:'none'};
        const [first,second,third]=['maintain','forget','lookup'].sort((a,b)=>scores[b]-scores[a]);
        // A question is answered by the main agent and auto-recall, never by a prompt:
        // when lookup ranks among the top two there is no write/withdraw pair to clarify.
        if([first,second].includes('lookup')) return {action:'none'};
        if(!(scores[second]>=.70 && scores[second]-Math.max(scores.none,scores[third])>=.10)) return {action:'none'};
        return {action:'clarify-action',choices:[first,second],...resolvedTier(s),...(subject?{topic:subject}:{})};
      }
      if(!['maintain','lookup','forget','scope-clarify'].includes(action)) return result;
      const key=action==='lookup'?term:subject;
      return {...result,...(key?{topic:key}:{})};
    }catch{
      record({mid,stage:'route',outcome:'classified',action:'unavailable',...(addressed&&{addressed:true}),reason:signal?.aborted?'aborted':'service_unavailable',
        diagnostic:{failure:signal?.aborted?'aborted':readingSettings?'configuration':'unknown'}});
      return {action:'unavailable'};
    }
  };
}
