function PolicyPanel({ call, lang, dirty }) {
  const t = (zh, en) => lang === 'zh' ? zh : en;
  const [data, setData] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [saved, setSaved] = React.useState(false);
  const pending = React.useRef(false);
  async function request(action, input) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true); setSaved(false); setError('');
    try {
      setData(await call(action, input));
      dirty.current=false;
      setSaved(action === 'save');
    } catch (e) {
      setError((e?.center || lang === 'zh') && e?.message ? e.message : t('操作失败，请重试。', 'Request failed. Check settings or reload to get the latest revision.'));
    } finally { pending.current = false; setBusy(false); }
  }
  React.useEffect(() => { void request('get'); }, []);
  const reload = h('button', { type: 'button', disabled: busy, onClick: () => {
    if(!dirty.current || window.confirm(t('放弃未保存的修改？','Discard unsaved changes?')))void request('get');
  } }, t('重新加载并放弃修改', 'Reload and discard edits'));
  const alert = error && h('p', { role: 'alert' }, error);
  if (!data) return h('div', null, alert, error ? reload : t('读取中…', 'Loading…'));
  const s = data.settings;
  const route = s.models.maintain ?? { provider: '', model: '' };
  const modes = {
    standard: t('标准', 'Standard'), explicit: t('显式维护', 'Explicit maintenance'),
    local: t('仅本地', 'Local only'), paused: t('暂停', 'Paused'),
  };
  const names = {
    total: t('合计', 'Total'), intent: t('意图', 'Intent'), recall: t('召回', 'Recall'),
    maintain: t('维护', 'Maintenance'), dream: 'Dream', reflection: t('反思', 'Reflection'),
  };
  const layout = { display: 'grid', gap: 8, minWidth: 0 };
  const columns = { ...layout, gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,12em),1fr))' };
  function change(patch, override = data.override) {
    dirty.current=true;setSaved(false); setError('');
    setData({ ...data, settings: { ...s, ...patch }, override });
  }
  function select(label, value, update, inherit) {
    return h('label', { style: layout }, label, h('select', { value: value ?? '', onChange: e => update(e.target.value || null) },
      inherit && h('option', { value: '' }, t('跟随默认', 'Inherit')),
      Object.entries(modes).map(([key, text]) => h('option', { key, value: key }, text))));
  }
  function submit(e) {
    e.preventDefault();
    const provider = route.provider.trim(), model = route.model.trim();
    if (!!provider !== !!model) { setError(t('请同时填写或清空提供方与模型。', 'Enter both provider and model, or clear both.')); return; }
    const settings = { ...s, models: { maintain: provider ? { provider, model } : null } };
    void request('save', { revision: data.revision, override: data.override, settings,projectLimit:data.projectLimit });
  }
  return h('form', { onSubmit: submit, style: layout },
    h('fieldset', { disabled: busy, style: layout },
      h('legend', null, t('隐私模式', 'Privacy mode')),
      h('div', null, t('更改全局默认值不会清除其他会话的覆盖设置，即使默认改为暂停。项目限额只适用于当前项目。', 'Changing the profile default, even to Paused, preserves overrides in other sessions. The project limit only applies to this project.')),
      h('div', { style: columns }, select(t('配置默认', 'Profile default'), s.mode, mode => change({ mode })),
        select(t('本会话覆盖', 'This session'), data.override, value => change({}, value), true)),
      h('strong', null, t('保存后本会话：', 'After saving: ') + modes[data.override ?? s.mode]),
      h('div', null, t('标准沿用原设置。显式维护只响应行首 @memory，普通输入仍可由 JEV 自动召回。', 'Standard keeps existing behavior. Explicit requires @memory at the start of a line for maintenance; automatic JEV recall remains available.')),
      h('div', null, t('仅本地允许本地查询和会话恢复，不做普通自动召回或调用记忆模型。暂停还会停用查询工具和自动处理。配置默认设为这两种模式时也停用 Dream 和反思。', 'Local allows local lookup and session restore, without ordinary automatic recall or memory model calls. Paused also disables query tools and automatic processing. Either as profile default stops Dream and reflection.'))),
    h('fieldset', { disabled: busy, style: layout },
      h('legend', null, t('每日逻辑操作限额', 'Daily operation limits') + ' · ' + data.day + ' UTC'),
      h('div', null, t('括号为已预留次数。留空不限，0 禁止；合计和分类同时生效。失败不退回，不代表实际请求数或费用。', 'Reserved counts in parentheses. Blank = unlimited, 0 = disabled. Both total and category limits apply. Failures still count. Not actual requests or charges.')),
      h('label',{style:layout},t('当前项目合计','Current project total')+` (${data.projectUsed??0})`,
        h('input',{type:'number',min:0,max:Number.MAX_SAFE_INTEGER,step:1,value:data.projectLimit??'',placeholder:t('不限','Unlimited'),onChange:e=>{
          dirty.current=true;setSaved(false);setData({...data,projectLimit:e.target.value===''?null:Number(e.target.value)});
        }})),
      h('small',null,t('项目限额与下方全局限额同时生效，不含系统 Dream。意图二次判断另计一次。','Project and profile limits both apply. System Dream is excluded from the project cap. A second intent review counts separately.')),
      h('div', { style: columns }, Object.entries(names).map(([key, label]) =>
        h('label', { key, style: layout }, `${label} (${key === 'total' ? data.total : data.counts[key]})`,
          h('input', { type: 'number', min: 0, max: Number.MAX_SAFE_INTEGER, step: 1, value: s.limits[key] ?? '', placeholder: t('不限', 'Unlimited'),
            onChange: e => change({ limits: { ...s.limits, [key]: e.target.value === '' ? null : Number(e.target.value) } }) }))))),
    h('fieldset', { disabled: busy, style: layout },
      h('legend', null, t('维护模型与 Dream', 'Maintenance model and Dream')),
      h('div', null, t('仅填已配置的模型标识，不要填密钥。两项留空跟随会话。Dream 在其会话中切换模型，JEV 沿用原设置。', 'Use configured IDs only, never keys. Leave both blank to follow the session. Switch Dream models in the Dream session. JEV keeps its own settings.')),
      h('div', { style: columns }, ['provider', 'model'].map(key => h('label', { key, style: layout }, key === 'provider' ? t('提供方 ID', 'Provider ID') : t('模型 ID', 'Model ID'),
        h('input', { value: route[key], maxLength: 160, autoComplete: 'off', onChange: e => change({ models: { maintain: { ...route, [key]: e.target.value } } }) })))),
      h('label', { style: layout }, t('每次 Dream 最多提交的操作数（1–12）', 'Operations per Dream submission (1–12)'),
        h('input', { type: 'number', min: 1, max: 12, required: true, value: s.dreamBudget, onChange: e => change({ dreamBudget: e.target.value === '' ? '' : Number(e.target.value) }) })),
      h('label', null, h('input', { type: 'checkbox', checked: s.adaptive, onChange: e => change({ adaptive: e.target.checked }) }),
        t(' 自适应触发：自动 Dream 暂缓零星改动，变化达活跃条目的 10%（最多 10 条）或距上次整理满 7 天后放行。原有触发条件仍须满足。', ' Adaptive scheduling: defer minor edits until 10% of active notes change (up to 10 changes) or 7 days since the last Dream. Existing checks still apply.'))),
    alert, saved && h('div', { role: 'status' }, t('策略已保存。', 'Policy saved.')),
    h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8 } },
      h('button', { type: 'submit', disabled: busy }, busy ? t('处理中…', 'Working…') : t('保存策略', 'Save policy')), reload));
}
