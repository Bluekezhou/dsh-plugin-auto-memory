function EvaluationPanel({ call, lang }) {
  const t = (zh, en) => lang === 'zh' ? zh : en;
  const [busy, setBusy] = React.useState('');
  const [error, setError] = React.useState(false);
  const [report, setReport] = React.useState(null);
  const [preview, setPreview] = React.useState(null);
  const inFlight = React.useRef(false);
  async function run(action) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(action); setError(false);
    if (action === 'compare') setReport(null); else setPreview(null);
    try {
      const data = await call(action);
      if (action === 'compare') setReport(data); else setPreview({ ...data, demo:action === 'demo' });
    } catch { setError(true); }
    finally { inFlight.current = false; setBusy(''); }
  }
  const button = (action, label) => h('button', { type:'button', disabled:!!busy, onClick:() => run(action) },
    busy === action ? t('试跑中…','Running…') : label);
  const names = { write:t('写入校验','Write checks'), scope:t('作用域','Scope'), privacy:t('本地隐私拦截','Local privacy'),
    recall:t('候选全命中','Full shortlist hits'), dream:t('Dream 保护','Dream safeguards') };
  const metrics = { precision:t('精确率','Precision'), recall:t('召回率','Recall'), reciprocalRank:t('平均倒数排名','MRR') };
  const percent = n => (100 * n).toFixed(2) + '%';
  return h('div', { style:{ overflowWrap:'anywhere' } },
    h('p', null, t('仅在本地计算，不写入、不外发、不调用模型。','Local only. No writes, outbound requests or model calls.')),
    error && h('p', { role:'alert' }, t('试跑失败，请重试。','Run failed. Please try again.')),
    h('h4', null, t('Dream 去重试跑','Dream duplicate preview')),
    h('p', null, t('在所选范围的隔离快照中，模拟移除正文和标签完全重复的后续条目。仅显示快照序号，不代表实际 Dream 决策。',
      'Simulate retiring later copies with identical text and tags in an isolated snapshot of this scope. Numbers are snapshot positions, not actual Dream decisions.')),
    h('div', { style:{ display:'flex', flexWrap:'wrap', gap:8 } }, button('dryRun', t('试跑当前范围','Preview this scope')), button('demo', t('试跑示例','Try sample'))),
    preview && h('div', { role:'status' },
      h('p', null, preview.demo ? t('合成示例','Synthetic sample') : t('当前范围','Current scope'), `: ${preview.before} → ${preview.after} · `,
        t(`保护 ${preview.skipped.protected}，不安全 ${preview.skipped.unsafe}，已拒绝 ${preview.skipped.suppressed}，未通过 ${preview.skipped.rejected}，超出批次 ${preview.remaining}`,
          `Protected ${preview.skipped.protected}, unsafe ${preview.skipped.unsafe}, declined ${preview.skipped.suppressed}, invalid ${preview.skipped.rejected}, beyond batch ${preview.remaining}`)),
      preview.changes.length ? h('ul', null, preview.changes.map(c => h('li', { key:c.retire },
        t(`模拟移除 #${c.retire}，保留 #${c.keep}`, `Would retire #${c.retire}, keep #${c.keep}`)))) : h('p', null, t('本批没有可模拟移除的重复项。','No eligible duplicates in this batch.'))),
    h('h4', null, t('离线质量评测','Offline quality checks')),
    h('p', null, t('使用合成标注集，比较最近 60 条与当前候选策略；其他校验共用当前规则。指标不代表模型排序或实际写入质量。',
      'Compare the newest 60 with the current shortlist on synthetic labels. Other checks share current rules. This does not measure model ranking or actual writes.')),
    button('compare', t('运行离线评测','Run offline checks')),
    report && h('div', { role:'status' },
      h('p', null, `${report.baseline.policy} → ${report.current.policy}`),
      h('ul', null, Object.entries(report.current.groups).map(([key, group]) => {
        const failures = group.rows.filter(row => !row.pass).map(row => row.id);
        return h('li', { key }, `${names[key]}: ${report.baseline.groups[key].passed}/${group.total} → ${group.passed}/${group.total}`,
          failures.length ? ` · ${t('失败','Failed')}: ${failures.join(', ')}` : null);
      })),
      h('ul', null, Object.entries(metrics).map(([key, label]) => h('li', { key },
        `${label}@60: ${percent(report.baseline.groups.recall[key])} → ${percent(report.current.groups.recall[key])}`)))));
}
