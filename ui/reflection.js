function ReflectionHistory({data,t,categories}) {
  const history=data.history??[];
  const outcomes={reviewed:t('复核成功','Reviewed'),failed:t('复核失败','Failed'),running:t('复核中','Running'),
    cancelled:t('已取消','Cancelled'),unknown:t('未收到完成记录','Completion unknown'),limited:t('额度不足，未发送','Budget exhausted; not sent')};
  const errors={configuration:t('配置不可用','Configuration unavailable'),timeout:t('请求超时','Timeout'),http:t('服务返回 HTTP 错误','HTTP error'),
    network:t('网络错误','Network error'),invalid_response:t('返回格式或评分无效','Invalid response'),storage:t('本地处理或存储失败','Local processing or storage error'),aborted:t('请求中止','Request aborted')};
  const reasons={below:t('三项均未达标','Below threshold'),ambiguous:t('多个类别同时达标','Multiple matches'),stale:t('证据已失效','Evidence expired'),
    dismissed:t('近期已拒绝','Recently dismissed'),conflict:t('与现有候选冲突','Candidate conflict'),duplicate:t('已有相同建议','Already suggested'),
    supported:t('补充了独立证据','Added evidence'),added:t('生成建议','New suggestion')};
  const decisions={saved:t('已确认写入','Saved'),duplicate:t('已存在','Already saved'),rejected:t('已拒绝','Dismissed')};
  const ref=([s,m])=>t(`会话${s}·消息${m}`,`S${s}·M${m}`);
  return h('div',null,
    h('p',{className:'am-muted'},t('保留近 14 天内最近 30 批，不另存原文。编号仅在本批有效。JEV 逐对复核仅在一项评分 ≥ 0.90 时才可能生成建议；批量归纳不做配对评分。',
      'Last 30 batches within 14 days. History stores no message text. Numbers are batch-local. JEV requires exactly one score of at least 0.90. Batch synthesis has no pair scores.')),
    !history.length&&h('p',null,t('暂无批次记录。升级前的复核没有保存评分，无法补录。','No batches recorded. Earlier reviews did not retain scores.')),
    ...history.map(batch=>h('article',{key:batch.batchId,style:{paddingBlock:10}},
      h('small',null,new Date(batch.started).toLocaleString(),' · ',batch.automatic?t('自动','Automatic'):t('手动','Manual'),
        ' · ',batch.synthesis?t('模型批量归纳','Model synthesis'):t('JEV 逐对复核','JEV pair review'),batch.elapsed!=null?` · ${batch.elapsed} ms`:''),
      h('div',null,h('strong',null,outcomes[batch.status]),batch.status==='reviewed'?t(` · 新增 ${batch.added} 条建议`,` · ${batch.added} new suggestions`):null,
        batch.failure&&` · ${errors[batch.failure]??t('未知错误','Unknown error')}`),
      h('small',null,batch.synthesis?t(`本批选取 ${batch.messages} 条消息，来自 ${batch.sessions} 个会话。`,`${batch.messages} messages from ${batch.sessions} sessions.`):t(`本批选取 ${batch.messages} 条消息，来自 ${batch.sessions} 个会话，共 ${batch.pairs.length} 对。`,
        `${batch.messages} messages from ${batch.sessions} sessions, ${batch.pairs.length} pairs selected.`)),
      batch.status==='limited'&&h('p',null,t('请检查「设置 → 工作区记忆 → 隐私与预算」。','Check Settings → Workspace memory → Privacy & limits.')),
      batch.status==='failed'&&h('p',null,batch.synthesis?t('请检查开启时绑定的会话模型和网络。已发送的批次不会自动重试。','Check the bound session model and connectivity. Sent batches are not retried automatically.'):t('请检查工作区记忆的 JEV 配置和网络。已发送的批次不会自动重试。','Check JEV settings and connectivity. Sent batches are not retried automatically.')),
      batch.status==='unknown'&&h('p',null,t('请刷新核对；缺少结果不代表没有建议。','Refresh to check for suggestions. A missing result is inconclusive.')),
      !batch.synthesis&&batch.status==='reviewed'&&h('details',null,h('summary',null,t('查看配对、评分与结果','View pairs, scores and results')),
        ...batch.pairs.map((p,j)=>h('div',{key:j,style:{marginBlock:10}},
          h('small',null,p.refs.map(ref).join(' → ')),
          h('div',null,h('strong',null,reasons[p.reason]),p.kind&&` · ${categories[p.kind]}`),
          p.values&&Object.entries(categories).map(([kind,label])=>h('div',{key:kind,style:{display:'flex',justifyContent:'space-between',gap:8}},
            label,h('span',null,p.values[kind]>=.9?'✓ ':'',p.values[kind].toString()))),
          p.resolution&&h('small',null,decisions[p.resolution]),
          p.kind&&!p.resolution&&(data.items[p.candidate]?
            h('details',null,h('summary',null,t(`查看待确认建议 ${p.candidate+1} 的原文`,`Show pending suggestion ${p.candidate+1}`)),h('p',null,data.items[p.candidate].text)):
            h('small',null,t('该建议当前不可用','Suggestion no longer available')))))))));
}

function ReflectionPanel({call,scope,lang}) {
  const t=(zh,en)=>lang==='zh'?zh:en;
  const [data,setData]=React.useState(null), [busy,setBusy]=React.useState(false);
  const [error,setError]=React.useState(''), [notice,setNotice]=React.useState('');
  const [clearing,setClearing]=React.useState(false);
  const [history,setHistory]=React.useState(false);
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
    let configured=false;
    try {
      if(action!=='list') {
        const result=await call(action,{...input,revision:data.revision});
        configured=action==='configure' && result.ok===true;
        if(configured && input.enabled===false)setHistory(false);
        setData(null);
        if(result.status==='failed')setError(status.failed);
        else if(result.reason==='no-new-signals')setNotice(t('没有新的可用消息，未调用模型。已归纳的消息仍计入采集总数。','No new eligible messages. No model call made. Previously reviewed messages still count toward the total.'));
        else if(result.status==='reviewed')setNotice(t(`新增 ${result.added} 条建议。`,`${result.added} new suggestions.`));
        else setNotice(status[result.status]||'');
      }
      setData(await call('list'));
    } catch(e){
      setData(null);
      setError(configured?t('设置已生效，状态刷新失败，请刷新核对。','Settings saved, but status failed to load. Refresh to verify.'):
        e.message||t('无法确认当前状态，请刷新。','Status unavailable. Refresh to verify.'));
    }
    finally {lock.current=false;setBusy(false);}
  }
  React.useEffect(()=>{if(scope==='project')void run('list');},[scope]);
  if(scope!=='project')return h('p',null,t('请选择项目范围以管理跨会话发现。','Select Project to manage cross-session discovery.'));
  const button=(label,action,input)=>h('button',{type:'button',disabled:busy,onClick:()=>run(action,input)},label);
  const row={display:'flex',gap:8,flexWrap:'wrap',alignItems:'center'};
  const enabled=data?.since!=null, synthesis=data?.synthesis===true;
  const adaptive=data?.automatic===true && data.adaptive===true;
  const capacity=data?.capacity??500, highWater=data?.highWater??400;
  const progress=enabled && Number.isInteger(data.processed) && data.processed>=0 && data.processed<=data.count;
  const pairCategories={preference:t('重复偏好','Repeated preference'),correction:t('明确纠正','Correction'),experience:t('用户报告验证的经验','User-reported successful practice')};
  const categories={...pairCategories,business:t('业务规则','Business rule'),architecture:t('架构决策','Architecture decision'),
    design:t('设计决策','Design decision'),knowledge:t('项目知识','Project knowledge'),workflow:t('工作流程','Workflow')};
  const context=data?.context===true;
  const tabs=(enabled||history)&&h('div',{className:'am-tabs'},
    h('button',{type:'button','aria-pressed':!history,disabled:busy,onClick:()=>setHistory(false)},t('待确认','Pending'),data&&` (${data.items.length})`),
    h('button',{type:'button','aria-pressed':history,disabled:busy,onClick:()=>{setHistory(true);setClearing(false);void run('list');}},t('学习历史','Review history')));
  if(history)return h('section',{'aria-busy':busy},tabs,
    h('div',{className:'am-bar'},button(t('刷新','Refresh'),'list'),busy&&h('small',{role:'status'},t('读取中…','Loading…'))),
    error?h('p',{role:'alert'},t('学习历史刷新失败：','History refresh failed: '),error):enabled?h(ReflectionHistory,{data,t,categories:pairCategories}):data&&h('p',null,status.disabled));
  return h('section',{'aria-busy':busy,style:{overflowWrap:'anywhere'}},
    tabs,
    h('p',null,t(`仅采集开启后通过隐私检查的用户短消息，每项目最多 ${capacity} 条、30 天。满额优先移出已处理的消息，待确认依据独立保留，自原消息采集起最长 30 天。不回读旧会话。默认由 JEV 跨会话逐对复核，模型调用可能计费。`,
      `Up to ${capacity} privacy-screened messages per project for 30 days. Processed messages are evicted first. Pending evidence is kept separately for up to 30 days from original collection. No history scanning. JEV reviews pairs across sessions by default. Model calls may incur costs.`)),
    enabled&&h('div',null,
      h('strong',null,t(`已采集 ${data.count} / ${capacity} 条 · 待确认 ${data.items.length} 条`,`${data.count} / ${capacity} collected · ${data.items.length} pending approval`)),
      progress&&h('div',null,t(`已${synthesis?'归纳':'复核'} ${data.processed} 条 · 待${synthesis?'归纳':'复核'} ${data.count-data.processed} 条`,`${data.processed} processed · ${data.count-data.processed} unprocessed`)),
      data.count>=highWater&&h('div',{role:'status'},data.count>=capacity?t('采集池已满，仍会继续采集并淘汰旧消息。','Pool full. New messages will continue to replace older ones.'):t('采集池已使用 80% 以上。','The pool is at least 80% full.')),
      h('small',{className:'am-muted'},t('按当前模式统计，已发送但失败的批次计入已处理。确认只新增，不替换旧记忆。','Counts use the current mode and include failed submissions as processed. Approval adds a note without replacing existing ones.'))),
    data&&h('strong',null,!enabled?t('采集关闭。开启后仅手动复核会发送原文，自动复核需另行授权。','Collection off. Only manual review sends text unless you separately enable automatic review.'):
      data.automatic?t('采集已开启 · 自动复核已开启','Collection on · Automatic review on'):t('采集已开启 · 仅手动复核','Collection on · Manual review only')),
    h('div',{style:row},data&&(!enabled?button(t('允许本项目采集，手动复核','Allow collection for manual review'),'configure',{enabled:true}):
        clearing?h('div',{style:row},t('清空项目的未确认信号、建议、学习历史和拒绝记录，保留已保存记忆。','Clear evidence, suggestions, review history and dismissals. Saved memories remain.'),
          button(t('确认关闭并清空','Confirm and clear'),'configure',{enabled:false}),h('button',{type:'button',onClick:()=>setClearing(false)},t('取消','Cancel'))):
        h('button',{type:'button',disabled:busy,onClick:()=>setClearing(true)},t('关闭并清空…','Disable and clear…'))),
      button(t('刷新','Refresh'),'list')),
    enabled&&h('article',{style:{marginBlock:14}},
      h('strong',null,synthesis?t('批量归纳已开启','Batch synthesis on'):t('批量归纳已关闭 · JEV 逐对复核','Batch synthesis off · JEV pair review')),
      h('p',null,synthesis?t('已绑定模型：','Bound model: '):t('开启将绑定当前会话模型：','Enabling binds the current session model: '),data.route||t('不可用，请选择模型后刷新。','Unavailable. Select a model and refresh.')),
      h('p',{className:'am-muted'},t('用批量归纳替代 JEV 逐对评分。每批向绑定模型发送最多 24 条短消息原文和 40 条活跃项目记忆正文，由模型归纳、去重并排除冲突。建议仍需逐条确认。',
        'Batch synthesis replaces JEV pair scoring. Each batch sends up to 24 original short messages and the text of up to 40 active project memories to the bound model. It summarizes patterns and filters duplicates and conflicts. Each suggestion still needs your approval.')),
      h('p',{className:'am-muted'},t('同一会话也能归纳。1 条用户消息明确了项目决策，就可按原话提议；习惯、经验等仍需 2–4 条用户消息支持。手动可使用已采集消息，自动仅使用批量归纳和自动复核都开启后采集的消息。',
        'Messages can come from one session. A single explicit project decision can be suggested verbatim. Habits, practices and other patterns require 2–4 user messages. Manual synthesis can use collected messages. Automatic synthesis only uses messages collected after both synthesis and automatic review are on.')),
      synthesis&&h('p',null,t('关闭将清除未确认的归纳建议，并同时关闭自动复核。之后仅手动复核会发送原文给 JEV；自动复核需重新授权。','Turning this off clears pending synthesized suggestions and disables automatic review. Only manual review will send messages to JEV until you authorize automatic review again.')),
      h('div',{style:row},h('button',{type:'button',disabled:busy||(!synthesis&&!data.route),onClick:()=>run('configure',synthesis?{synthesis:false}:{synthesis:true,route:data.route})},
        synthesis?t('关闭批量归纳并清除归纳建议','Disable synthesis and clear pending summaries'):
          data.automatic?t('允许手动和自动批量归纳','Allow manual and automatic synthesis'):t('允许批量归纳','Allow batch synthesis')),
        button(synthesis?t('手动归纳已采集消息','Synthesize collected messages'):t('复核新信号','Review new evidence'),'review'))),
    enabled&&synthesis&&h('article',{style:{marginBlock:14}},
      h('strong',null,context?t('相关上下文已开启','Related context on'):t('相关上下文已关闭（默认）','Related context off (default)')),
      h('p',null,t('仅为开启后采集的合格用户消息暂存同轮助手的最终纯文本回复。超过 600 字符的回复整条跳过，不回读历史。手动归纳或已授权的自动归纳会将回复发送给已绑定模型，可能产生费用。回复仅供参考，不作为证据。',
        'Only eligible user messages collected after opt-in can include the assistant’s final plain-text reply from the same turn. Replies over 600 characters are skipped entirely. No history is read. Manual synthesis and any authorized automatic synthesis send these replies to the bound model and may incur costs. Replies are context, not evidence.')),
      context&&h('p',null,t('关闭将清除暂存的回复及依赖这些回复的待确认建议。','Turning this off clears stored replies and pending suggestions that depend on them.')),
      button(context?t('关闭并清除相关上下文','Disable and clear related context'):t('允许使用相关上下文','Allow related context'),'configure',{context:!context})),
    enabled&&h('p',null,t(`自动复核仅处理授权后采集的消息。新增 20 条、来自 3 个会话、出现纠正线索，或已采集达 ${highWater} 条（80%）且有可用新消息时，可在业务轮次结束或项目 Dream 开始时触发。默认每 12 小时最多一批，受预算限制。`,
      `Automatic review only uses messages collected after opt-in. At turn end or project Dream start, check for 20 new messages, 3 sessions, corrections, or ${highWater} collected (80%) with eligible new messages. By default, at most one batch per 12 hours, subject to budget.`)),
    enabled&&button(data.automatic?t('关闭自动复核','Disable automatic review'):synthesis?t('允许自动复核并批量归纳','Allow automatic review with synthesis'):t('允许自动发送给 JEV 复核','Allow automatic JEV review'),'configure',{automatic:!data.automatic}),
    enabled&&data.automatic&&typeof data.adaptive==='boolean'&&h('article',{style:{marginBlock:14}},
      h('strong',null,adaptive?t('积压加速已开启','Backlog acceleration on'):t('积压加速已关闭','Backlog acceleration off')),
      h('p',{className:'am-muted'},t('按可自动处理的积压量调整最短间隔：不足 48 条为 12 小时，48–119 条为 6 小时，120–239 条为 3 小时，240 条起为 1 小时。仍需满足触发和预算条件，可能增加模型费用。',
        'Minimum interval by eligible backlog: under 48 messages, 12 hours; 48–119, 6 hours; 120–239, 3 hours; 240 or more, 1 hour. Triggers and budgets still apply. This may increase model costs.')),
      button(adaptive?t('关闭积压加速','Disable backlog acceleration'):t('允许积压加速','Allow backlog acceleration'),'configure',{adaptive:!adaptive})),
    enabled&&data.lastAutomaticAt&&h('p',null,t('上次自动复核：','Last automatic review: '),new Date(data.lastAutomaticAt).toLocaleString()),
    h('p',{role:'status'},busy?t('处理中…','Working…'):notice),error&&h('p',{role:'alert'},error),
    enabled&&data.items.map(item=>h('article',{key:item.token,style:{marginBlock:14}},
      h('strong',null,item.synthesized&&t('模型归纳 · ','Model synthesis · '),categories[item.kind]),
      h('p',{style:{whiteSpace:'pre-wrap'}},item.text),
      h('details',null,h('summary',null,item.synthesized?t(`原文依据 · ${item.evidence.length} 条用户消息`,`Evidence · ${item.evidence.length} user message${item.evidence.length===1?'':'s'}`):t(`原文依据 · ${item.evidence.length} 个独立会话`,`Evidence · ${item.evidence.length} distinct sessions`)),
        item.evidence.map((ref,i)=>h('div',{key:i,style:{whiteSpace:'pre-wrap'}},
          h('p',null,new Date(ref.at).toLocaleString(),h('br'),ref.text),
          ref.context&&h('aside',{className:'am-muted'},h('strong',null,t('助手回复（仅供参考，非证据）','Assistant reply (context only, not evidence)')),h('br'),ref.context)))),
      h('div',{style:row},button(t('确认写入项目','Save to project'),'accept',{token:item.token}),button(t('拒绝','Dismiss'),'reject',{token:item.token})))));
}
