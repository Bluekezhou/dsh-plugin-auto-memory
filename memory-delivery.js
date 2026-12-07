import {randomUUID} from 'node:crypto';

// UI-only state: no session.append, agent.inject, followup, or tool registration.
// Records and callback capabilities are scoped to one live session instance and origin.
// After the user answers a card, later results on that task are shown briefly and then
// hidden, and the POST is acknowledged without waiting for a slow model extraction.
export const RESULT_MS=8000, ACK_MS=1500;
export function createMemoryTasks(ctx,{now=Date.now,ttl=15*60_000,ackMs=ACK_MS}={}) {
  const tasks=new Map(), sessions=new WeakMap(); let stopped=false;
  const agents=()=>ctx.get?.('agents');
  const live=s=>!stopped && !!s && agents()?.get(s.id)?.session===s && !ctx.get?.('workspaceRegistry')?.archivedSessionIds?.includes(s.id);
  const service=()=>ctx.get?.('feishuInboundReceipts');
  const valid=r=>live(r.session) && tasks.get(r.id)===r && r.until>now() && (r.channel==='web'||service()?.channelOf?.(r.session,r.mid)===r.channel);
  function drop(r){tasks.delete(r.id);sessions.get(r.session)?.delete(r.mid);r.fn=null;try{r.remote?.close?.()}catch{/* authority removed locally */}}
  function prune(){for(const r of tasks.values())if(r.until<=now()||!live(r.session))drop(r);while(tasks.size>512)drop(tasks.values().next().value)}
  const timer=setInterval(prune,60000);timer.unref();
  function observe(session,mid,channel){
    if(!live(session)||!channel||typeof mid!=='string'||!mid)return;
    let m=sessions.get(session);if(!m)sessions.set(session,m=new Map());
    if(m.has(mid))return;
    const r={id:randomUUID(),mid,session,channel,version:0,fn:null,until:now()+ttl,card:null,queue:Promise.resolve()};tasks.set(r.id,r);m.set(mid,r);prune();
  }
  async function publish(session,mid,body,fn){
    const r=sessions.get(session)?.get(mid);
    if(!r || !valid(r)||r.done)throw Error('Memory task unavailable');
    if(typeof body?.text!=='string'||!body.text.trim()||body.text.length>16000||!Array.isArray(body.options)||body.options.length>20||
      body.options.some(o=>typeof o?.label!=='string'||typeof o.value!=='string'||!o.value||o.value.length>256||!o.label||o.label.length>300)||new Set(body.options.map(o=>o.value)).size!==body.options.length)throw Error('Invalid memory task');
    const interactive=body.options.length>0||body.input===true;
    if(interactive && typeof fn!=='function')throw Error('Missing memory task handler');
    // One live question per session: a newer question retires older web cards
    // (from other messages) that the dialog can no longer answer anyway.
    if(interactive && r.channel==='web')for(const other of sessions.get(session)?.values()??[])
      if(other!==r && other.channel==='web' && other.card && !other.done){other.fn=null;other.card=null;other.version++;}
    r.fn=null;const version=++r.version,card={id:r.id,version,text:body.text,options:body.options.map(({label,value})=>({label,value})),input:body.input===true};
    if(r.channel==='web' && interactive && body.autoDismiss===true)card.autoDismiss=true;
    const addressHint=r.channel==='web' && !interactive && body.addressHint===true;
    if(addressHint)for(const other of sessions.get(session).values())if(other!==r && other.addressHint)drop(other);
    r.addressHint=addressHint;
    const cancelled=r.channel==='web' && !interactive && body.cancelled===true;
    // An acknowledgement of an answer is not a result: it stays until the handler's
    // own receipt replaces it, and keeps the task open so that receipt is accepted.
    const accepted=body.accepted===true && !interactive;
    const settled=r.channel==='web' && !interactive && r.answered===true && !accepted;
    const transient=addressHint || cancelled || settled;
    // A card never outlives the dialog step that can answer it.
    const life=transient?Math.min(ttl,addressHint?6000:cancelled?4000:RESULT_MS):Number.isSafeInteger(body.expiresInMs)&&body.expiresInMs>0?Math.min(ttl,body.expiresInMs):ttl;
    r.card=card;r.until=now()+life;r.done=!interactive && !accepted;
    r.transient=transient;
    const handle=value=>act(session.id,r.id,version,value,r.channel);
    const write=async()=>{
      if(!valid(r)||version!==r.version)return;
      if(r.channel!=='web'){
        if(r.remote)await r.remote.update(card,interactive?handle:undefined);
        else {const remote=await service()?.task?.(session,mid,card,interactive?handle:undefined);if(!remote)throw Error('Memory card unavailable');r.remote=remote;if(!tasks.has(r.id)){remote.close();return;}}
      }
      if(version===r.version&&valid(r))r.fn=interactive?fn:null;
    };
    r.queue=r.queue.catch(()=>{}).then(write);
    await r.queue;
  }
  async function act(sid,id,version,value,channel){
    const r=tasks.get(id);if(!r||r.session.id!==sid||!valid(r)||r.channel!==channel||r.version!==version||!r.fn||typeof value!=='string'||!value.trim()||value.length>2000)return false;
    if(!r.card.input&&!r.card.options.some(o=>o.value===value))return false;
    const fn=r.fn;r.fn=null; // reserve before the first await; duplicate clicks lose
    r.answered=true;
    // The answered question is never served again while the handler works in the
    // background: a poll must not bring its buttons back. The acknowledgement keeps
    // the task open for the handler's own receipt, which replaces it.
    const accepted=publish(r.session,r.mid,{text:'已收到，正在处理…',options:[],accepted:true}).catch(()=>{});
    const shown=r.version; // the acknowledgement's version, set synchronously by publish
    const run=(async()=>{
      try{
        const ok=await fn(value);
        if(valid(r)&&r.version===shown)await publish(r.session,r.mid,{text:ok===false?'这个提示已过期或已被新的提示替代，没有执行任何操作。':'此操作已处理。',options:[]});
        return ok!==false;
      }
      catch{if(valid(r)&&r.version===shown)await publish(r.session,r.mid,{text:'未能确认操作结果，请重新核对记忆状态。',options:[]}).catch(()=>{});return false;}
    })();
    // A handler that rejects does so synchronously; one still running has claimed the
    // answer, so acknowledge it and let its result card arrive on the next refresh.
    let timer;const ack=new Promise(resolve=>{timer=setTimeout(resolve,ackMs,true);timer.unref?.();});
    try{return await Promise.race([run,ack]);}finally{clearTimeout(timer);}
  }
  function list(sid){const s=agents()?.get(sid)?.session;if(!live(s))return [];return [...(sessions.get(s)?.values()??[])].filter(r=>r.channel==='web'&&valid(r)&&r.card).slice(-12).map(r=>({...structuredClone(r.card),...(r.transient && {remainingMs:Math.max(0,r.until-now())})}));}
  function clear(s){for(const r of sessions.get(s)?.values()??[])drop(r)}
  function close(){stopped=true;clearInterval(timer);for(const r of tasks.values())drop(r)}
  ctx.effect?.(()=>close);
  return {observe,publish,act,list,clear,close,deliver:(s,id,text,{cancelled=false,addressHint=false}={})=>publish(s,id,{text,options:[],cancelled,addressHint})};
}
