function TransferPanel({ call, scope, lang, dirty }) {
  const t = (zh, en) => lang === 'zh' ? zh : en;
  const [plan, setPlan] = React.useState(null), [selected, select] = React.useState([]);
  const [busy, setBusy] = React.useState(false), pending = React.useRef(false);
  const [error, setError] = React.useState(''), [status, setStatus] = React.useState('');
  const [download, setDownload] = React.useState(null);
  React.useEffect(()=>{dirty.current=!!plan;},[plan,dirty]);
  const stack = { display: 'grid', gap: 8, minWidth: 0, gridTemplateColumns: 'minmax(0,1fr)', overflowWrap: 'anywhere' };
  const row = { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' };
  const button = (label, onClick, disabled) => h('button', { type: 'button', disabled: busy || disabled, onClick }, label);
  React.useEffect(() => () => { if (download) URL.revokeObjectURL(download); }, [download]);
  const mounted = React.useRef(true);
  React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function run(fn) {
    if (pending.current) return;
    pending.current = true; setBusy(true); setStatus(''); setError('');
    try { await fn(); }
    catch (e) {
      const messages = {
        '备份格式、范围、内容或校验和无效。': 'Invalid format, scope, content or checksum.',
        '预览无效或已过期，请重新预览。': 'Preview expired or data changed. Preview again.',
      };
      setError(e?.center ? e.message : Object.hasOwn(messages, e?.message) ? t(e.message, messages[e.message]) : t('操作失败，请重新预览或刷新。', 'Action failed. Preview again or refresh.'));
    }
    finally { pending.current = false; setBusy(false); }
  }
  function preview(file) {
    run(async () => {
      setPlan(null); setDownload(null); select([]);
      if (file && file.size > 1536 * 1024) { setError(t('文件超过 1.5 MiB。', 'File exceeds 1.5 MiB.')); return; }
      const input = file ? { file: await file.text() } : {};
      if (!mounted.current) return;
      const result = await call(file ? 'previewImport' : 'previewExport', input);
      setPlan({ ...result, input });
    });
  }
  const importing = !!plan?.input.file;
  function commit() {
    run(async () => {
      setPlan(null);
      const result = await call(importing ? 'import' : 'export', { ...plan.input, token: plan.token, selected, confirm: true });
      if (!mounted.current) return;
      if (importing) setStatus(t(`已新增 ${result.imported} 条记忆。`, `Added ${result.imported} memories.`));
      else setDownload(URL.createObjectURL(new Blob([JSON.stringify(result.backup)], { type: 'application/json' })));
    });
  }
  const over = importing && selected.length > plan.room;
  const notice = h('div', { role: error ? 'alert' : 'status' }, error || (busy ? t('正在处理…', 'Working…') : status));
  return h('div', { style: stack },
    h('strong', null, t('备份与迁移', 'Backup and migration')),
    t('仅备份当前范围内有效且未设到期日的正文和标签，明文文件请妥善保管。项目迁移：从原项目导出，再在目标项目选择“项目”范围导入。',
      'Only active, non-expiring text and tags in this scope are eligible. Protect the plaintext file. To migrate a project, export here and import under Project in the destination.'),
    h('div', { style: row }, button(t('预览导出', 'Preview export'), () => preview()),
      h('label', { style: stack }, t('选择 JSON 校验并预览导入', 'Choose JSON to verify and preview import'),
        h('input', { type: 'file', accept: '.json,application/json', disabled: busy, style: { maxWidth: '100%' }, onChange: e => {
          const file = e.target.files?.[0]; e.target.value = ''; if (file) preview(file);
        } }))),
    download && h('div', { style: row }, h('a', { href: download, download: `auto-memory-${scope}.json` }, t('下载明文备份', 'Download plaintext backup')),
      button(t('关闭下载', 'Close download'), () => setDownload(null))),
    plan && h('section', { style: stack },
      h('strong', null, importing ? t('校验通过 · 导入预览', 'Checksum verified · Import preview') : t('导出预览', 'Export preview')),
      importing ? t(`校验和不证明来源。仅从可信文件新增，不恢复证据、锁定或历史。已跳过重复或撤回 ${plan.skipped} 条，可新增 ${plan.room} 条。`,
        `A checksum does not prove origin. Only add trusted content. Evidence, locks and history are not restored. Duplicates or retired: ${plan.skipped}. Free slots: ${plan.room}.`) :
        t(`已跳过 ${plan.skipped} 条。筛查可能遗漏隐私，下载前请逐条核对。`, `Skipped ${plan.skipped}. Screening may miss private data. Check each item before downloading.`),
      h('div', { style: row }, `${selected.length} / ${plan.notes.length}`,
        button(t('全选', 'Select all'), () => select(plan.notes.map((_, i) => i))), button(t('清空选择', 'Select none'), () => select([]))),
      h('div', { style: { ...stack, maxHeight: '36vh', overflowY: 'auto' } }, plan.notes.map((n, i) =>
        h('label', { key: i, style: { whiteSpace: 'pre-wrap' } }, h('input', { type: 'checkbox', checked: selected.includes(i), disabled: busy,
          onChange: e => select(e.target.checked ? [...selected, i] : selected.filter(j => j !== i)) }), ' ', n.text, ' · ', n.tags.join(', ')))),
      over && t('超过剩余容量，请减少选择。', 'Not enough space. Select fewer memories.'),
      h('div', { style: row }, button(importing ? t('确认新增所选记忆', 'Confirm and add selected memories') : t('生成所选备份', 'Prepare selected backup'), commit, !selected.length || over),
        button(t('取消', 'Cancel'), () => setPlan(null)))),
    notice);
}
