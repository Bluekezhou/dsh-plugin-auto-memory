function FeedbackPanel({call, scope, lang, inspect}) {
  const t = (zh, en) => lang === 'zh' ? zh : en;
  const [data, setData] = React.useState(null);
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const pending = React.useRef(false);
  const labels = {correct:t('正确','Correct'), irrelevant:t('不相关','Irrelevant'), outdated:t('已过时','Outdated'), correction:t('需纠正','Needs correction')};
  const scopeName = {project:t('项目','Project'), session:t('会话','Session'), system:t('跨项目','System'), workspace:t('工作区','Workspace')}[scope];
  async function run(action, input = {}) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try { setData(await call(action, input)); }
    catch { setData(null); setError(t('操作失败或记录已失效，请刷新。','Request failed or record expired. Please refresh.')); }
    finally { pending.current = false; setBusy(false); }
  }
  React.useEffect(() => { run('list'); }, []);
  const line = {display:'flex', flexWrap:'wrap', gap:6, alignItems:'center'};
  const button = (label, onClick, props = {}) => h('button', {type:'button', disabled:busy, onClick, ...props}, label);
  function card(row) {
    const reason = row.hit ? t('已注入','Injected') : row.p < 0.6 ? t('低于相关性门槛','Below relevance threshold') : t('达标，未入选','Eligible, not selected');
    const score = row.p == null ? t('未评分','Unscored') : `JEV ${row.p}`;
    const source = row.kind === 'curated' ? t('整理记忆','Curated') : t('用户原话','Original');
    return h('article', {key:row.ref, style:{paddingBlock:10, overflowWrap:'anywhere'}},
      h('strong', null, [scopeName, source, reason, score].join(' · ')),
      h('div', {style:{whiteSpace:'pre-wrap', marginBlock:4}}, row.text),
      h('small', null, t(`该版本在此范围内：候选 ${row.stats.candidates} 次，注入 ${row.stats.hits} 次`, `This version in this scope: ${row.stats.candidates} candidates, ${row.stats.hits} injections`)),
      h('div', {style:line}, Object.entries(labels).map(([vote, label]) => {
        const selected = row.vote === vote;
        return button(`${selected ? '✓ ' : ''}${label} (${row.stats[vote]})`,
          () => run('vote', {turn:data.turn, ref:row.ref, vote:selected ? null : vote}), {key:vote, 'aria-pressed':selected});
      })),
      row.vote === 'correction' && button(t('在记忆库查看来源并纠正','Review and edit in library'),()=>inspect({id:row.id,version:row.version})));
  }
  const hits = data?.rows.filter(r => r.hit) ?? [];
  const other = data?.rows.filter(r => !r.hit) ?? [];
  return h('section', {'aria-busy':busy},
    h('div', {style:line},
      data?.turns.length > 0 && h('select', {value:data.turn, 'aria-label':t('当前会话的召回轮次','Recall round in this session'), style:{maxWidth:'100%'}, disabled:busy,
        onChange:e => run('list', {turn:e.target.value})}, data.turns.map(({turn, at}, i) =>
          h('option', {key:turn, value:turn}, `${i === 0 ? t('最近','Latest') : t(`前 ${i} 轮`,`${i} rounds ago`)} · ${new Date(at).toLocaleString()}`))),
      button(t('刷新','Refresh'), () => run('list')),
      busy && h('span', {role:'status'}, t('处理中…','Working…'))),
    error && h('p', {role:'alert'}, error),
    data && !data.rows.length && h('p', null, t('当前会话在此范围没有可显示的召回记录。','No visible recall records for this session and scope.')),
    data?.rows.length > 0 && h(React.Fragment, null,
      h('p', null, t('JEV 评估记忆是否有助于回答本轮问题。相关性分数 ≥ 0.6 后，按分数排序，再受条数和字节预算限制。','JEV scores how useful each memory is for the request. Scores ≥ 0.6 qualify; ranking, count and byte limits determine selection.')),
      h('small', null, t('仅显示仍可见的版本。每轮每条可选一项，再点取消。反馈不会修改记忆。','Only visible versions are shown. Select one rating per entry per round; click again to clear. Ratings never edit memory.')),
      h('h4', null, t(`已注入 (${hits.length})`, `Injected (${hits.length})`)), hits.map(card),
      other.length > 0 && h('details', {key:data.turn}, h('summary', null, t(`未入选候选 (${other.length})`,`Other candidates (${other.length})`)), other.map(card))));
}
