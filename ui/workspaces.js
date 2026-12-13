function WorkspacesPanel({ call, lang, refresh }) {
  const t = (zh, en) => lang === 'zh' ? zh : en;
  const [data, setData] = React.useState(null);
  const [name, setName] = React.useState('');
  const [choice, setChoice] = React.useState('');
  const [items, setItems] = React.useState(null);
  const [pending, setPending] = React.useState('');
  const [status, setStatus] = React.useState('');
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(true);
  const mounted = React.useRef(false);
  React.useEffect(() => {
    mounted.current = true;
    let active = true;
    call('overview').then(result => { if (active) setData(result); })
      .catch(e => { if (active) setError(e.message); })
      .finally(() => { if (active) setBusy(false); });
    return () => { mounted.current = false; active = false; };
  }, []);
  async function run(action, input) {
    if (busy) return;
    setBusy(true); setError(''); setStatus(''); setPending('');
    try {
      const result = await call(action, input);
      if (!mounted.current) return;
      if (action === 'create') {
        setData(await call('overview'));
        setChoice(result.id); setName(''); setItems(null);
        setStatus(t('已创建，尚未关联。', 'Created. Not linked yet.'));
      } else if (action === 'suggest') setItems(result.suggestions);
      else if (action === 'promote') {
        setItems(items.filter(item => item.id !== input.id));
        setStatus(t('已复制到工作区，项目原条目保留。', 'Copied to the workspace. Project originals retained.'));
      } else refresh();
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }
  const row = { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' };
  const button = (text, onClick, disabled = false) => h('button', { type: 'button', disabled: busy || disabled, onClick }, text);
  const active = data?.spaces.find(w => w.id === data.link?.workspace);
  return h('section', { style: { display: 'grid', gap: 12, minWidth: 0, overflowWrap: 'anywhere' } },
    error && h('div', { role: 'alert' }, error, ' ', button(t('刷新', 'Reload'), refresh)),
    h('div', { role: 'status' }, busy ? t('处理中…', 'Working…') : status),
    data && h(React.Fragment, null,
      h('strong', null, t('当前项目', 'Current project'), ' · ', data.project, active ? ` → ${active.name} (${active.members})` : ''),
      h('small', null, t('以会话启动目录为准。每个 worktree 单独关联，不读取父目录。关联后可召回共享约定，并可比较成员项目的偏好。',
        'Uses this session’s starting directory. Link each worktree separately; no parent directories are read. Linking enables shared recall and preference comparisons.')),
      h('div', { style: row },
        h('input', { value: name, maxLength: 64, style: { minWidth: 0, maxWidth: '100%' }, placeholder: t('新工作区名称', 'New workspace name'),
          'aria-label': t('新工作区名称', 'New workspace name'), disabled: busy, onChange: e => setName(e.target.value) }),
        button(t('创建工作区', 'Create workspace'), () => run('create', { name }), !name.trim())),
      data.link && h('small', null, t('解除关联会停止共享召回，不删除工作区约定。', 'Unlinking stops shared recall without deleting workspace conventions.')),
      data.link ? h('div', { style: row },
        button(t('解除当前项目关联', 'Unlink current project'), () => run('unlink', { revision: data.link.revision })),
        button(t('比较共性偏好', 'Compare preferences'), () => run('suggest', { revision: data.link.revision }), !active)) :
        h('div', { style: row },
          h('select', { value: choice, style: { maxWidth: '100%' }, disabled: busy, 'aria-label': t('选择工作区', 'Select workspace'), onChange: e => setChoice(e.target.value) },
            h('option', { value: '' }, t('选择工作区', 'Select workspace')),
            data.spaces.map(w => h('option', { key: w.id, value: w.id }, `${w.name} (${w.members})`))),
          button(t('关联当前项目', 'Link current project'), () => run('link', { id: choice }), !choice)),
      items && !items.length && h('small', null, t('没有可提升的共性偏好。', 'No shared preferences to promote.')),
      items?.map(item => h('div', { key: item.id },
        h('strong', null, item.text),
        h('details', null, h('summary', null, `${item.evidence.length} ${t('个项目的证据', 'projects · evidence')}`),
          item.evidence.map(ref => h('p', { key: ref.project }, `${ref.project} · ${ref.id} v${ref.version} — ${ref.text}`))),
        pending === item.id ? h('div', { style: row },
          h('span', null, t(`复制到「${active.name}」，所有关联项目均可召回。保留原条目，不继承到期时间。`, `Copy into “${active.name}” for recall by all linked projects. Originals stay; expiry dates do not carry over.`)),
          button(t('确认提升', 'Confirm promotion'), () => run('promote', { id: item.id, confirm: true })),
          button(t('取消', 'Cancel'), () => setPending(''))) : button(t('提升为工作区约定…', 'Promote to workspace…'), () => setPending(item.id)))),
      h('strong', null, `${t('项目知识画像', 'Project knowledge profile')} · ${data.profile.total}`),
      h('small', null, t('仅统计当前项目可用的安全记忆。按标签展示前 12 个主题，各列最多 3 条证据。',
        'Visible, safe memories from this project only. Top 12 tags with up to 3 evidence items each.')),
      data.profile.topics.map(topic => h('details', { key: topic.tag }, h('summary', null, `${topic.tag} (${topic.count})`),
        topic.evidence.map(ref => h('p', { key: ref.id }, `${ref.id} v${ref.version} — ${ref.text}`))))));
}
