function ReflectionPanel({call,scope,lang}) {
  const t=(zh,en)=>lang==='zh'?zh:en;
  const [data,setData]=React.useState(null), [busy,setBusy]=React.useState(false);
  const [error,setError]=React.useState(''), [notice,setNotice]=React.useState('');
  const [clearing,setClearing]=React.useState(false);
  const lock=React.useRef(false);
  const status={
    saved:t('已保存到项目记忆。','Saved to project memory.'),duplicate:t('项目记忆中已有相同内容。','Already in project memory.'),
    rejected:t('已拒绝，14 天内不再建议相同内容。','Dismissed. Identical suggestions suppressed for 14 days.'),
    empty:t('暂无新的跨会话信号。','No new cross-session evidence.'),busy:t('正在复核，请稍后刷新。','Review in progress. Refresh shortly.'),
    limited:t('复核额度不足，未发送。','Review budget unavailable. Nothing sent.'),blocked:t('当前策略或归档状态不允许复核。','Review blocked by policy or archive status.'),
    cancelled:t('复核已取消。','Review cancelled.'),disabled:t('项目未开启。','Disabled for this project.'),
    failed:t('复核失败。已发送的批次不会自动重试。','Review failed. Sent batches will not be retried automatically.')
  };
  async function run(action,input={}) {
    if(lock.current)return;
    setClearing(false);lock.current=true;setBusy(true);setError('');setNotice('');
    try {
      if(action!=='list') {
        const result=await call(action,{...input,revision:data.revision});
        if(result.status==='failed')setError(status.failed);
        else if(result.status==='reviewed')setNotice(t(`新增 ${result.added} 条建议。`,`${result.added} new suggestions.`));
        else setNotice(status[result.status]||'');
      }
      setData(await call('list'));
    } catch(e){setError(e.message||t('操作失败，请刷新。','Action failed. Refresh to retry.'));}
    finally {lock.current=false;setBusy(false);}
  }
  React.useEffect(()=>{if(scope==='project')void run('list');},[scope]);
  if(scope!=='project')return h('p',null,t('请选择项目范围以管理跨会话发现。','Select Project to manage cross-session discovery.'));
  const button=(label,action,input)=>h('button',{type:'button',disabled:busy,onClick:()=>run(action,input)},label);
  const row={display:'flex',gap:8,flexWrap:'wrap',alignItems:'center'};
  const enabled=data?.since!=null;
  const categories={preference:t('重复偏好','Repeated preference'),correction:t('明确纠正','Correction'),experience:t('用户报告验证的经验','User-reported successful practice')};
  return h('section',{'aria-busy':busy,style:{overflowWrap:'anywhere'}},
    h('p',null,t('仅采集开启后通过隐私检查的本项目用户短消息，最多保留 96 条、14 天。复核会把不同会话的原文发给 JEV，可能产生费用。不读取旧会话；逐条确认才写入。',
      'Only new, privacy-screened short user messages from this project are collected (up to 96 for 14 days). Review sends original text across sessions to JEV and may incur costs. No history scanning. Only approved items are saved.')),
    h('div',{style:row},data&&(!enabled?button(t('允许本项目采集并发送给 JEV 复核','Allow collection and JEV review for this project'),'configure',{enabled:true}):
        clearing?h('div',{style:row},t('清空项目的未确认信号、建议和拒绝记录，保留已保存记忆。','Clear pending evidence, suggestions and dismissals for this project. Saved memories remain.'),
          button(t('确认关闭并清空','Confirm and clear'),'configure',{enabled:false}),h('button',{type:'button',onClick:()=>setClearing(false)},t('取消','Cancel'))):
        h('button',{type:'button',disabled:busy,onClick:()=>setClearing(true)},t('关闭并清空…','Disable and clear…'))),
      enabled&&button(t('复核新信号','Review new evidence'),'review'),button(t('刷新','Refresh'),'list')),
    h('p',{role:'status'},busy?t('处理中…','Working…'):notice),error&&h('p',{role:'alert'},error),
    enabled&&h('p',null,t(`已采集 ${data.count} 条 · 待确认 ${data.items.length} 条。确认只新增，不替换旧记忆。`,`${data.count} collected · ${data.items.length} pending. Approval adds a note without replacing existing ones.`)),
    enabled&&data.items.map(item=>h('article',{key:item.token,style:{marginBlock:14}},
      h('strong',null,categories[item.kind]),
      h('p',{style:{whiteSpace:'pre-wrap'}},item.text),
      h('details',null,h('summary',null,t('另一会话的原文依据','Earlier evidence from another session')),h('p',{style:{whiteSpace:'pre-wrap'}},item.earlier)),
      h('div',{style:row},button(t('确认写入项目','Save to project'),'accept',{token:item.token}),button(t('拒绝','Dismiss'),'reject',{token:item.token})))));
}
