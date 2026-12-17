function DiagnosticsPanel({call,lang}) {
  const t=(zh,en)=>lang==='zh'?zh:en;
  const [data,setData]=React.useState(null), [error,setError]=React.useState(''), [revision,reload]=React.useState(0);
  React.useEffect(()=>{
    let live=true;
    setData(null);setError('');
    call('get').then(value=>{if(live)setData(value);},err=>{if(live)setError(err.message);});
    return ()=>{live=false;};
  },[call,revision]);
  const refresh=h('button',{type:'button',onClick:()=>reload(n=>n+1)},t('刷新','Refresh'));
  if(error)return h('div',{role:'alert'},error,refresh);
  if(!data)return h('div',{role:'status'},t('读取诊断中…','Loading diagnostics…'));
  const {gate:g,runs,counts:c}=data;
  const time=value=>value?new Date(value).toLocaleString():t('暂无','None');
  const reasons={
    disabled:t('自动整理未开启','Automatic Dream is off'), 'too-few':t('可整理的记忆不足 2 条','Fewer than two eligible memories'),
    lease:t('正在整理','Running'), 'retry-later':t('失败后冷却中','Waiting to retry'), pending:t('等待确认旧建议','Pending confirmation'),
    'too-soon':t('未达到最小间隔','Minimum interval not reached'), 'no-change':t('没有待整理的变化','No changes to process'),
    'few-sessions':t('新会话数量不足','Not enough new sessions'),policy:t('隐私模式已阻止','Blocked by privacy policy'),
    adaptive:t('自适应策略暂缓整理','Deferred by adaptive policy'), awaiting:t('等待上次唤醒响应','Awaiting last delivery'),
    removed:t('任务已删除，请在设置中恢复','Task removed; restore in settings'),budget:t('项目或全局额度不足，按 UTC 日重置。请检查「隐私与预算」。','Check project and profile limits in Privacy & limits. Daily caps reset at UTC midnight.'),
    eligible:t('满足事件门槛，等待业务轮次检查','Eligible at the next business turn check'),unavailable:t('暂时无法检查调度','Schedule unavailable')
  };
  const statuses={committed:'已应用',confirmed:'已确认',suppressed:'已拦截','no-change':'无变化',pending:'待确认',failed:'失败',
    incomplete:'未完成','partially-applied':'部分应用','all-dropped':'全部跳过',declined:'已拒绝',expired:'已过期',undone:'已撤销',other:'其他'};
  const row=(label,value)=>h('div',{key:label,style:{display:'flex',justifyContent:'space-between',gap:8,flexWrap:'wrap'}},h('span',null,label),h('strong',null,value));
  return h(React.Fragment,null,
    h('fieldset',null,h('legend',null,t('项目整理 · Dream','Project Dream')),
      h('div',{className:'am-bar'},h('strong',null,reasons[g?.reason]??reasons.unavailable),refresh),
      row(t('可整理记忆','Eligible memories'),data.active),row(t('累计变更事件','Change events'),data.changes),
      g&&row(t('新会话 / 门槛','New sessions / required'),`${g.fresh??'—'} / ${g.minSessions}`),
      row(t('上次整理','Last attempt'),time(data.lastAttempt)),row(t('上次生效','Last applied'),time(data.lastApplied)),
      g&&row(t('最小间隔','Minimum interval'),`${g.minHours} h`),
      g?.reason==='too-soon'&&row(t('间隔到期','Interval ends'),time(g.earliest)),
      g&&row(t('下次定时唤醒','Next scheduled wake-up'),time(g.next)),
      g&&h('small',null,t(`首次整理后，累计 ${g.batch} 次增删或有未完成批次可替代会话数要求。会话统计缓存最多 10 分钟。`,`After the first run, ${g.batch} insert/delete events or an unfinished batch can replace the session threshold. Counts may lag by 10 min.`))),
    h('fieldset',null,h('legend',null,t('近 7 个 UTC 日 · 本项目','Project · last 7 UTC days')),
      h('small',null,t('自启用统计起，仅含计数，不回读对话。维护结果只计项目范围。','Counters since instrumentation began, without reading old messages. Write outcomes cover project memory only.')),
      row(t('分类 / 二次判断','Classified / reviewed'),`${c.classified??0} / ${c.review??0}`),
      row(t('维护意图 / 请求确认','Maintain / confirmation'),`${c.maintain??0} / ${c.confirm??0}`),
      row(t('新增 / 更新','Saved / updated'),`${c.saved??0} / ${c.updated??0}`),
      row(t('跳过 / 失败','Skipped / failed'),`${c.skipped??0} / ${c.failed??0}`),
      row(t('召回命中 / 评分批次','Hits / scored batches'),`${c.hit??0} / ${c.recall??0}`),
      h('details',null,h('summary',null,t('分类和维护原因','Classification and write reasons')),
        ...Object.entries({insufficient_signal:t('信号不足','Insufficient signal'),dependent_assent:t('仅附和','Dependent assent'),below_threshold:t('低于阈值','Below threshold'),unavailable:t('分类不可用','Classifier unavailable'),'no-evidence':t('证据不足','Missing evidence'),duplicate:t('重复','Duplicate')}).map(([key,label])=>row(label,c[key]??0)))),
    h('fieldset',null,h('legend',null,t('最近 10 次整理','Last 10 Dream runs')),
      !runs.length&&h('p',null,t('暂无整理记录。','No runs yet.')),
      ...runs.map((run,i)=>h('article',{key:i,style:{paddingBlock:8}},
        row(time(run.startedAt),lang==='zh'?statuses[run.status]:run.status),
        h('small',null,run.trigger==='manual'?t('手动','Manual'):run.trigger==='event'?t('业务轮次触发','Business turn'):t('任务投递','Task delivery'),run.undone?t(' · 已撤销',' · Undone'):''),
        row(t('生效 / 提议','Applied / proposed'),`${run.applied} / ${run.total}`),
        run.guards.constraint>0&&row(t('约束措辞受保护','Protected constraint'),run.guards.constraint),
        run.guards.literal>0&&row(t('数字、路径或代码变化','Changed number, path or code'),run.guards.literal),
        run.guards.unread>0&&row(t('未核对原文','Not inspected'),run.guards.unread),
        run.guards.unknown>0&&row(t('保护拦截，未细分','Unspecified protection'),run.guards.unknown),
        run.retries>0&&row(t('重新提交','Resubmissions'),run.retries),
        run.unresolved>0&&row(t('未解决','Unresolved'),run.unresolved)))));
}
