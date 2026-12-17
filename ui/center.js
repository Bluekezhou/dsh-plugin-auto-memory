const centerCss = `
  .am-center{box-sizing:border-box;min-width:0;color:var(--dsw-alias-label-primary);font:var(--dsw-font-s-14);line-height:1.55;overflow-wrap:anywhere}
  .am-pane{height:100%;overflow:auto;overscroll-behavior:contain;padding:0 16px 24px;scrollbar-gutter:stable}
  .am-center .am-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;justify-content:space-between;margin:14px 0}
  .am-center .am-bar label{display:flex;align-items:center;gap:8px;color:var(--dsw-alias-label-secondary)}
  .am-center .am-tabs{display:flex;flex-wrap:wrap;gap:4px;padding:10px 0;border-bottom:1px solid var(--dsw-alias-border-l2);margin-bottom:14px}
  .am-center :is(button,input,select,textarea){box-sizing:border-box;min-width:0;max-width:100%;color:inherit;font:inherit}
  .am-center button,.am-center :is(input:not([type=checkbox]),select,textarea){min-height:30px;padding:5px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-module-platform)}
  .am-center textarea{resize:vertical;width:100%}
  .am-center button,.am-center summary{cursor:pointer}
  .am-center button{font:var(--dsw-font-xxs-12);line-height:1.4}
  .am-center button:disabled{opacity:.5;cursor:default}
  .am-center .am-tabs button{border:0;background:transparent;padding:6px 9px;color:var(--dsw-alias-label-secondary);font-size:13px}
  .am-center button:enabled:hover,.am-center .am-tabs button[aria-pressed=true]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
  .am-center .am-tabs button[aria-pressed=true]{font-weight:600}
  .am-center :focus-visible,.am-launch:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
  .am-center small,.am-center .am-muted{font:var(--dsw-font-xxs-12);line-height:1.55;color:var(--dsw-alias-label-secondary)}
  .am-center [role=alert]{color:var(--dsw-alias-state-error-primary);display:flex;align-items:center;gap:8px;flex-wrap:wrap}
  .am-center fieldset{margin:0;min-width:0;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:12px}
  .am-center pre{white-space:pre-wrap;overflow-wrap:anywhere}
  .am-center article+article{border-top:1px solid var(--dsw-alias-border-l2)}
  .am-center .am-body{display:grid;gap:12px;min-width:0}
  .am-center .am-body form{border:0;padding:0}
  @media(pointer:coarse){.am-center button,.am-center select{min-height:36px}}
`;
function MemoryIcon({size=20}={}) {
  return h('svg',{width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.65,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},
    h('path',{d:'M12 6a3.5 3.5 0 0 0-7 .4A4.5 4.5 0 0 0 3.8 14 4 4 0 0 0 6 19a3.4 3.4 0 0 0 6-2V6Zm0 0a3.5 3.5 0 0 1 7 .4 4.5 4.5 0 0 1 1.2 7.6 4 4 0 0 1-2.2 5 3.4 3.4 0 0 1-6-2M5 6.4C5 8 6 9 7.5 9M19 6.4C19 8 18 9 16.5 9M6 19c0-2 1-3.5 3-3.5M18 19c0-2-1-3.5-3-3.5'}));
}
function registerCenter(ctx,t) {
  const sidebar=ctx.sidebarRight, kind='auto-memory-center', key='dsh-plugin-auto-memory';
  const header='conversation.session.header.utilities', pane='sidebar.right.pane.tab';
  function Launcher({sessionId}) {
    function open(){
      if(sidebar.mounted.getSnapshot()!==sessionId)return;
      const tab=sidebar.tabsIn(sessionId).find(item=>item.kind===kind);
      sidebar.openTab(kind,tab?{replaceTab:tab.id}:undefined);
    }
    return h(React.Fragment,null,h('style',null,`.am-launch{display:inline-grid;place-items:center;flex:none;width:28px;height:28px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}.am-launch:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}.am-launch:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary)}`),
      h('button',{type:'button',className:'am-launch',title:t('centerTitle'),'aria-label':t('centerTitle'),onClick:open},h(MemoryIcon,{size:18})));
  }
  ctx.effect(()=>ctx.sidebarRightTabs.register({id:key,kind,keepMounted:true,title:()=>t('centerTitle'),guide:[{id:'memory',order:46,title:()=>t('centerTitle'),icon:MemoryIcon}]}));
  ctx.effect(()=>ctx.slots.inject(header,()=>ctx.slots.register({name:header,id:key,order:-8,locale:id},Launcher)));
  ctx.effect(()=>ctx.slots.inject(pane,()=>ctx.slots.register({name:pane,key,locale:id},({sessionId})=>h(MemoryCenter,{key:sessionId,sessionId,t}))));
}
function CenterSettings({current,t}) {
  const sessionId=React.useSyncExternalStore(fn=>current.subscribe(fn),()=>current.getSnapshot().key);
  return h('div',null,h('h3',null,t('centerTitle')),sessionId?h(MemoryCenter,{sessionId,key:sessionId,t,settings:true}):h('p',{className:'hint'},t('centerSession')));
}
function memoryKindLabel(kind, lang, translate) {
  if(kind==='model-summary')return translate('memoSummary');
  if(kind==='explicit')return translate('memoExplicit');
  if(kind==='original')return lang==='zh'?'用户原话':'Original';
  return lang==='zh'?'整理记忆':'Curated';
}
function centerHintKey(page,scope,mode) {
  if(page==='library'&&scope==='system')return 'systemHint';
  if(page!=='library'||scope!=='session')return 'centerHint';
  return mode==='standard'?'memoHint':'memoInactive';
}
function MemoryCenter({sessionId,t,settings=false}) {
  const [page,setPage]=React.useState(settings?'policy':'library');
  const [scope,setScope]=React.useState('project');
  const [info,setInfo]=React.useState(null);
  const [revision,setRevision]=React.useState(0);
  const [failure,setFailure]=React.useState('');
  const lang=t('centerLanguage')==='en'?'en':'zh', zh=lang==='zh';
  const panels=settings?{policy:PolicyPanel,transfer:TransferPanel,evaluation:EvaluationPanel}:
    {library:LibraryPanel,feedback:FeedbackPanel,reflection:ReflectionPanel,diagnostics:DiagnosticsPanel,workspaces:WorkspacesPanel};
  const names=settings?(zh?['隐私与预算','备份与迁移','评测与试跑']:['Privacy & limits','Backups','Evaluation']):
    (zh?['记忆库','召回','学习建议','运行诊断','工作区']:['Library','Recall','Suggestions','Diagnostics','Workspace']);
  const scopes=zh?{session:t('memoScope'),project:'项目',workspace:'工作区',system:'系统'}:{session:t('memoScope'),project:'Project',workspace:'Workspace',system:'System'};
  const modes=zh?{standard:'标准',explicit:'显式维护',local:'仅本地',paused:'暂停'}:{standard:'Standard',explicit:'Explicit',local:'Local only',paused:'Paused'};
  const dirty=React.useRef(false);
  const [target,setTarget]=React.useState(null);
  function navigate(fn){
    if(dirty.current&&!window.confirm(zh?'有未保存的修改，确定放弃？':'Discard unsaved changes?'))return;
    dirty.current=false;setTarget(null);fn();
  }
  const refresh=React.useCallback(()=>{setInfo(null);setScope('project');setRevision(n=>n+1);},[]);
  const send=React.useCallback(async(feature,action,input,scope,signal)=>{
    const fail=message=>Object.assign(new Error(message),{center:true});
    const res=await fetch('/api/auto-memory/center',{method:'POST',mode:'same-origin',signal,cache:'no-store',redirect:'error',credentials:'same-origin',
      headers:{'content-type':'application/json','x-auto-memory-center':'1'},body:JSON.stringify({sessionId,scope,feature,action,input})}).catch(()=>{throw fail(t('centerNetwork'));});
    if(!res.ok){
      const key=({401:'centerLogin',403:'centerDenied',404:'centerSession',409:'centerChanged',413:'centerLarge',503:'centerStorage'})[res.status];
      throw fail(`${t(key??'centerError')} (HTTP ${res.status})`);
    }
    const data=await res.json().catch(()=>{throw fail(t('centerError'));});
    if(data?.error)throw new Error(typeof data.error==='string'?data.error:t('centerError'));
    if(feature==='policy'&&data.settings)setInfo(old=>old&&{...old,mode:data.override??data.settings.mode});
    return data;
  },[sessionId,t]);
  const call=React.useCallback(async(action,input={})=>{
    if((page==='diagnostics' && action==='get') || (page==='reflection' && action==='list')){
      const current=await send('center','open',{},'project');
      setInfo(previous=>previous && {...previous,mode:current.mode});
    }
    return send(page,action,input,scope);
  },[send,page,scope]);
  React.useEffect(()=>{
    const ctrl=new AbortController();setFailure('');
    send('center','open',{},'project',ctrl.signal).then(v=>{if(!ctrl.signal.aborted)setInfo(v);},e=>{if(!ctrl.signal.aborted)setFailure(e.message||t('centerError'));});
    return ()=>ctrl.abort();
  },[revision,send,t]);
  const fixedPages=['policy','reflection','workspaces','diagnostics'];
  const fixed=fixedPages.includes(page);
  return h('section',{className:settings?'am-center':'am-center am-pane','aria-label':t('centerTitle')},h('style',null,centerCss),
    failure?h('p',{role:'alert'},failure,h('button',{type:'button',onClick:refresh},t('retry'))):!info?h('p',{role:'status'},t('centerLoading')):h(React.Fragment,null,
      h('nav',{className:'am-tabs','aria-label':t('centerTitle')},Object.keys(panels).map((name,i)=>h('button',{key:name,type:'button','aria-pressed':name===page,onClick:()=>{if(page!==name)navigate(()=>{if(fixedPages.includes(name))setScope('project');setPage(name);});}},names[i]))),
      h('div',{className:'am-bar'},fixed?h('small',null,page==='policy'?t('centerSessionPolicy'):scopes.project):h('label',null,zh?'范围':'Scope',h('select',{value:scope,onChange:e=>navigate(()=>setScope(e.target.value))},info.scopes.map(k=>h('option',{value:k,key:k},scopes[k])))),h('small',null,modes[info.mode])),
      !settings&&h('p',{className:'am-muted'},page==='library'&&scope==='project'&&info.scopes.includes('session')&&t('memoDiscover')+' ',t(centerHintKey(page,scope,info.mode))),
      h('div',{className:'am-body'},h(panels[page],{key:`${page}:${scope}:${revision}`,call,scope,sessionId,lang,translate:t,refresh,dirty,target,inspect:row=>navigate(()=>{setTarget(row);setPage('library');})}))));
}
