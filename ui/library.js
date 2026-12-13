function LibraryPanel({ call, lang, dirty, target, scope, translate }) {
  const t = (zh, en) => lang === 'zh' ? zh : en;
  const memo = scope === 'session';
  const [query, setQuery] = React.useState(''), [status, setStatus] = React.useState('all');
  const [result, setResult] = React.useState(null), [detail, setDetail] = React.useState(null);
  const [busy, setBusy] = React.useState(false), [error, setError] = React.useState(''), [notice, setNotice] = React.useState('');
  const [draft, setDraft] = React.useState(null), [confirm, setConfirm] = React.useState(null);
  const [until, setUntil] = React.useState('');
  const pending = React.useRef(false), n = detail?.note;
  const row = { display:'flex', flexWrap:'wrap', alignItems:'center', gap:8 };
  const stack = { display:'grid', gap:10, minWidth:0, overflowWrap:'anywhere' };
  const box = { ...stack, padding:'10px 0', borderBottom:'1px solid var(--dsw-alias-border-l2)' };
  const button = (label, fn, disabled = false) => h('button', { type:'button', onClick:fn, disabled:busy || disabled }, label);
  const date = value => value == null ? '' : new Date(value).toLocaleString();
  const names = {
    all:t('全部','All'), active:t('有效','Active'), locked:t('已锁定','Locked'), archived:t('已归档','Archived'), expired:t('待复核','Expired'),
    original:t('用户原话','Original'), summary:t('模型摘要','Summary'), owner:t('用户编辑','Owner edit'), import:t('导入','Import'),
    workspace:t('工作区派生','Workspace derivative'), dream:'Dream', user:t('用户','User'), assistant:t('助手','Assistant'), tool:t('工具','Tool'), file:t('文件','File'),
  };
  const badges = item => h('small', null, [memoryKindLabel(item.kind, lang, translate), 'v'+item.version,
    t('重要性 ','Importance ')+item.importance, item.locked && names.locked, item.archived && names.archived,
    item.expired && names.expired, item.validUntil && t('到期 ','Expires ')+date(item.validUntil), ...item.tags.map(s => '#'+s)].filter(Boolean).join(' · '));
  async function run(fn) {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError(''); setNotice('');
    try { await fn(); } catch (e) { setError(e?.message || t('操作失败，请重试。','Request failed. Please retry.')); }
    finally { pending.current = false; setBusy(false); }
  }
  async function list(page = 0, filter = status) {
    const data = await call('list', { query, status:filter, page });
    setResult({ ...data, unfiltered: !query.trim() && filter === 'all' }); setDetail(null); setDraft(null); setConfirm(null);
  }
  async function open(id, page = 0) {
    const d = await call('detail', { id, page });
    setDetail(d); setDraft(null); setConfirm(null); setUntil('');
  }
  React.useEffect(()=>{dirty.current=!!draft||!!until;},[draft,until,dirty]);
  React.useEffect(() => { run(async()=>{
    await list();
    if(target){
      const d=await call('detail',{id:target.id});
      if(d.note.version!==target.version)throw Error(t('记忆版本已变化，请重新核对。','Version changed. Please review again.'));
      setDetail(d);
    }
  }); }, []);
  function change(action, args = {}) {
    run(async () => {
      const data = await call(action, { ...args, id:n.id, version:n.version, stamp:n.stamp });
      setNotice(t('已保存。','Saved.')); setConfirm(null); setDraft(null);
      if (data.withdrawn) await list(result.page); else await open(data.id);
    });
  }
  function pager(data, count, load) {
    if (count <= data.pageSize) return null;
    return h('div', { style:row }, button(t('上一页','Previous'), () => run(() => load(data.page-1)), data.page === 0),
      `${data.page+1} / ${Math.ceil(count/data.pageSize)}`, button(t('下一页','Next'), () => run(() => load(data.page+1)), (data.page+1)*data.pageSize >= count));
  }
  function browse() {
    return h('div', { style:stack }, h('form', { style:row, onSubmit:e => { e.preventDefault(); run(() => list()); } },
      h('input', { type:'search', name:'query', autoComplete:'off', maxLength:256, placeholder:t('搜索正文、标签或 ID…','Search text, tag or ID…'), 'aria-label':t('搜索记忆','Search memories'),
        value:query, onChange:e => setQuery(e.target.value), style:{ flex:'1 1 160px', minWidth:0 } }),
      h('select', { value:status, disabled:busy, 'aria-label':t('状态','Status'), onChange:e => { const s = e.target.value; setStatus(s); run(() => list(0,s)); } },
        ...['all','active','locked','archived','expired'].map(s => h('option', { key:s, value:s }, names[s]))),
      h('button', { type:'submit', disabled:busy }, memo && !query.trim() ? t('刷新','Refresh') : t('搜索','Search'))),
      result && h('small', {role:'status'}, result.total
        ? t(`共 ${result.total} 条，按重要性和新近程度排列`,`${result.total} memories, by importance then recency`)
        : memo && result.unfiltered ? translate('memoEmpty') : t('没有匹配的记忆。','No matching memories.')),
      ...(result?.rows || []).map(item => h('div', { key:item.id, style:box }, h('div', null, item.text), badges(item),
        h('div', { style:row }, button(memo ? translate('memoReview') : t('查看来源与管理','Sources & controls'), () => run(() => open(item.id)))))),
      result && pager(result,result.total,list));
  }
  function manage() {
    const editable = !n.locked && !n.archived && !n.expired;
    return h('div', { style:stack }, h('div', { style:row }, button(t('返回列表','Back'), () => run(() => list(result.page)),!!draft||!!until),
      button(t('重新加载','Reload'), () => run(() => open(n.id)),!!draft||!!until)),
      h('strong', null, n.text), badges(n), h('small', null, n.id, n.reviewedAt && ' · '+t('上次复核 ','Reviewed ')+date(n.reviewedAt)),
      draft ? h('form', { style:stack, onSubmit:e => { e.preventDefault(); change('edit', { text:draft.text.trim(), tags:draft.tags.split(/[,，]/).map(s=>s.trim()).filter(Boolean) }); } },
        h('small', null, t('另存为用户编辑版本；原文与来源留在历史，不作为此次编辑的引文。','Saves an owner edit. Original text and citations remain in history, not as evidence for this edit.')),
        h('textarea', { rows:4, minLength:4, maxLength:480, required:true, 'aria-label':t('正文','Text'), value:draft.text, onChange:e=>setDraft({...draft,text:e.target.value}) }),
        h('label', null, t('标签（逗号分隔）','Tags (comma-separated)'), h('input', { required:true, value:draft.tags, onChange:e=>setDraft({...draft,tags:e.target.value}) })),
        h('div', { style:row }, h('button', { type:'submit',disabled:busy },t('保存新版本','Save version')), button(t('取消','Cancel'),()=>setDraft(null)))) :
      confirm ? h('div', { style:stack }, confirm === 'withdraw' ? t('撤回后不能从此列表恢复，历史记录仍保留。确定撤回？','Withdraw from this list? History is retained, but this cannot be undone here.') :
        t(`将 v${confirm} 内容作为新版本保存？`,`Save v${confirm} as a new version?`),
        h('div', { style:row }, button(t('确认','Confirm'),()=>confirm === 'withdraw' ? change('withdraw',{confirm:true}) : change('revert',{toVersion:confirm})),button(t('取消','Cancel'),()=>setConfirm(null)))) :
      h('div', { style:stack }, h('div', { style:row },
        button(n.locked ? t('解锁','Unlock') : t('锁定','Lock'),()=>change('lock',{locked:!n.locked})),
        button(memo ? t('编辑纠错','Correct memo') : t('编辑','Edit'),()=>setDraft({text:n.text,tags:n.tags.join(', ')}),!editable),
        button(n.archived ? t('恢复','Restore') : t('归档','Archive'),()=>change(n.archived?'restore':'archive'),n.locked),
        button(t('撤回','Withdraw'),()=>setConfirm('withdraw'),n.locked),
        h('label', null, t('重要性 ','Importance '),h('select',{disabled:busy||n.locked,value:n.importance,onChange:e=>change('importance',{importance:Number(e.target.value)})},
          ...[0,1,2,3,4,5].map(i=>h('option',{key:i,value:i},i))))),
        h('small', null, t('锁定阻止改写和淘汰；归档或到期后停止召回。复核后可延长或清除有效期。','Lock to prevent changes and eviction. Archived or expired items are excluded from recall. Review to extend or clear expiry.')),
        !n.locked && h('div',{style:row},h('label',null,t('有效至（本地时间）','Valid until (local time)'), h('input',{type:'datetime-local',value:until,onChange:e=>setUntil(e.target.value)})),
          button(t('确认有效期','Set expiry'),()=>change('review',{validUntil:new Date(until).getTime()}),!until || !(new Date(until).getTime()>Date.now())),
          n.validUntil && button(t('复核为长期有效','Confirm no expiry'),()=>change('review',{validUntil:null})))),
      h('strong',null,t('来源与版本','Sources & versions')),
      ...detail.versions.map(v=>h('div',{key:v.version,style:box},h('small',null,['v'+v.version,names[v.author],date(v.recordedAt)].filter(Boolean).join(' · ')),
        v.hidden ? t('该版本未通过安全检查。','Version hidden by safety check.') : h('div',{style:stack},v.text,h('small',null,v.tags.join(' · ')),
          ...v.sources.map((s,i)=>h('div',{key:i},h('small',null,`${names[s.kind]} · ${s.origin} #${s.seq}`),h('div',null,'“'+s.quote+'”'))),
          editable && v.version<n.version && !draft && !confirm && h('div',{style:row},button(t('还原此版本','Restore version'),()=>setConfirm(v.version)))))),
      !draft && !confirm && !until && pager(detail,n.version,p=>open(n.id,p)));
  }
  return h('section', { style:stack, 'aria-busy':busy }, error && h('div',{role:'alert'},error),
    h('div',{role:'status'},busy ? t('处理中…','Working…') : notice), n ? manage() : browse());
}
