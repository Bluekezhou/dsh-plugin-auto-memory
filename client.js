window.__ModuleLoader__.load({
  id: 'dsh-plugin-auto-memory',
  factory(require) {
    const { createElement: h, useState, useRef, useEffect } = require('react');
    const id = 'auto-memory';
    const copy = {
      zh: {
        title: '工作区记忆', intro: '标签模型写入记忆，JEV 模型负责召回。两项配置分别保存，不会更改会话模型。',
        TAG: '标签模型', JEV: 'JEV 召回模型', tagHint: '选择已配置的聊天模型，从用户消息中提取长期偏好和项目约定。无需另填地址或密钥。',
        choice: '提供商 / 模型', off: '停用标签提取', legacy: '当前自定义配置', missing: '当前模型不在目录中', empty: '没有可选的聊天模型。请先在模型提供商设置中添加模型，再重新打开本页。', invalidTag: '未能保存所选模型。请重新打开本页，确认模型仍在目录中。',
        jevHint: 'JEV 使用独立的 /systemone 接口，不使用上面的聊天模型。请仅填写你信任的服务地址；清空地址和模型 ID 并保存可停用召回。',
        url: '服务地址', model: '模型 ID', key: 'API 密钥', configured: '密钥已配置', absent: '密钥未配置',
        keep: '留空保留现有密钥。', changed: '地址已更改。若新地址需要密钥，请重新输入；旧密钥不会沿用。',
        clear: '清除已配置的密钥', save: '保存', saving: '正在保存…', saved: '已保存。',
        BUSY: '已有测试在运行', NOT_CONFIGURED: '尚未配置模型', AUTH_FAILED: '认证失败', RATE_LIMITED: '请求频率受限', TIMEOUT: '请求超时', NO_MATCH: '未匹配测试结果', UPSTREAM_ERROR: '模型服务出错', INVALID_RESPONSE: '模型响应无效', SETTINGS_UNAVAILABLE: '无法读取已保存的配置',
        test: '测试已保存配置', testing: '正在测试…', passed: '测试成功', failed: '测试失败', dirty: '有未保存的更改。测试只使用已保存的配置。',
        loading: '正在读取设置…', retry: '重新读取', loadError: '未能读取设置。请检查连接后重试。',
        denied: '当前连接无权管理工作区记忆设置。', invalid: '未能保存。请检查地址、模型 ID 和密钥格式。',
        saveError: '未能确认保存结果。请检查连接后重试。',
      },
      en: {
        title: 'Workspace memory', intro: 'The tagging model writes memories; JEV recalls them. Each setting is saved separately and does not change the conversation model.',
        TAG: 'Tagging model', JEV: 'JEV recall model', tagHint: 'Choose a configured chat model to extract preferences and project conventions from user messages. No separate URL or key is needed.',
        choice: 'Provider / model', off: 'Disable tagging', legacy: 'Current custom configuration', missing: 'Current model is not in the catalog', empty: 'No chat models available. Add a model in provider settings, then reopen this page.', invalidTag: 'Could not save the selected model. Reopen this page to check that the model is still available.',
        jevHint: 'JEV needs its own /systemone endpoint, not the chat model above. Use only a service you trust. Clear the URL and model ID and save to disable recall.',
        url: 'Service URL', model: 'Model ID', key: 'API key', configured: 'Key configured', absent: 'No key configured',
        keep: 'Leave blank to keep the existing key.', changed: 'The address has changed. Enter a new key if required; the old key will not be reused.',
        clear: 'Clear the configured key', save: 'Save', saving: 'Saving…', saved: 'Saved.',
        BUSY: 'Another test is running', NOT_CONFIGURED: 'No model configured', AUTH_FAILED: 'Authentication failed', RATE_LIMITED: 'Rate limited', TIMEOUT: 'Request timed out', NO_MATCH: 'Test result did not match', UPSTREAM_ERROR: 'Model service error', INVALID_RESPONSE: 'Invalid model response', SETTINGS_UNAVAILABLE: 'Saved settings unavailable',
        test: 'Test saved configuration', testing: 'Testing…', passed: 'Test succeeded', failed: 'Test failed', dirty: 'You have unsaved changes. The test uses only the saved configuration.',
        loading: 'Loading settings…', retry: 'Reload settings', loadError: 'Could not load settings. Check the connection and try again.',
        denied: 'This connection cannot manage workspace memory settings.', invalid: 'Could not save. Check the URL, model ID and API key format.',
        saveError: 'Could not confirm the save. Check the connection and try again.',
      },
    };
    const css = `
      .dsh-memory-settings{display:grid;gap:24px;min-width:0;font:var(--dsw-font-s-14);color:var(--dsw-alias-label-primary)}
      .dsh-memory-settings :is(h3,p){margin:0}.dsh-memory-settings h3{font:var(--dsw-font-base-strong-16)}
      .dsh-memory-settings form{display:grid;gap:12px;padding-block-start:16px;border-top:1px solid var(--dsw-alias-border-l2)}
      .dsh-memory-settings header,.dsh-memory-settings footer{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
      .dsh-memory-settings label:not(.dsh-memory-check){display:grid;gap:4px}.dsh-memory-check{display:flex;align-items:center;gap:6px}
      .dsh-memory-settings small,.dsh-memory-settings .hint{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary)}
      .dsh-memory-settings input:not([type=checkbox]),.dsh-memory-settings select,.dsh-memory-settings button{box-sizing:border-box;min-height:32px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-module-platform);padding:5px 10px;color:inherit;font:inherit}
      .dsh-memory-settings label:not(.dsh-memory-check){min-width:0}.dsh-memory-settings select,.dsh-memory-settings input:not([type=checkbox]){width:100%;min-width:0}.dsh-memory-settings button{justify-self:start;cursor:pointer}
      .dsh-memory-settings button:enabled:hover{background:var(--dsw-alias-interactive-bg-hover)}.dsh-memory-settings :disabled{opacity:.6;cursor:default}
      .dsh-memory-settings [role=alert]{color:var(--dsw-alias-state-error-primary)}
    `;
    async function request(payload, signal) {
      const opts = { method: 'GET', mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal, headers: { Accept: 'application/json' } };
      if (payload) {
        opts.method = 'POST'; opts.headers['Content-Type'] = 'application/json'; opts.headers['X-Auto-Memory-Settings'] = '1';
        opts.body = JSON.stringify(payload.action === 'test' ? { action: 'test', stage: payload.stage } : payload);
      }
      const res = await fetch('/api/auto-memory/settings', opts);
      if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? 'denied' : payload && [400, 422].includes(res.status) ? 'invalid' : 'unavailable');
      const raw = await res.json();
      const invalid = () => { throw new Error('unavailable'); };
      if (payload?.action === 'test') {
        const { ok, stage, elapsedMs, code } = raw || {};
        if (stage !== payload.stage || typeof ok !== 'boolean' || !Number.isSafeInteger(elapsedMs) || elapsedMs < 0 ||
          !(ok ? code === 'OK' : ['BUSY', 'NOT_CONFIGURED', 'AUTH_FAILED', 'RATE_LIMITED', 'TIMEOUT', 'NO_MATCH', 'UPSTREAM_ERROR', 'INVALID_RESPONSE', 'SETTINGS_UNAVAILABLE'].includes(code))) invalid();
        return { ok, stage, elapsedMs, code };
      }
      function manual({ baseUrl, model, hasApiKey } = {}) {
        if (typeof baseUrl !== 'string' || typeof model !== 'string' || typeof hasApiKey !== 'boolean') invalid();
        return { baseUrl, model, hasApiKey };
      }
      function named(item) {
        if (!item || typeof item.id !== 'string' || !item.id || typeof item.name !== 'string') invalid();
        return { id: item.id, name: item.name || item.id };
      }
      if (!Array.isArray(raw?.providers) || !raw.TAG || !raw.JEV) invalid();
      const { provider, model } = raw.TAG;
      if (provider !== undefined && (typeof provider !== 'string' || typeof model !== 'string' || Boolean(provider) !== Boolean(model))) invalid();
      const providers = raw.providers.map(p => {
        if (!Array.isArray(p?.models)) invalid();
        return { ...named(p), models: p.models.map(named) };
      });
      return { TAG: provider === undefined ? manual(raw.TAG) : { provider, model }, JEV: manual(raw.JEV), providers };
    }
    function useStageActions(stage, call, t) {
      const [status, setStatus] = useState(''), [error, setError] = useState(''), [result, setResult] = useState(null);
      const active = useRef(null), busy = status === 'saving' || status === 'testing';
      useEffect(() => () => active.current?.abort(), []);
      function edited() { setStatus(''); setError(''); setResult(null); }
      async function probe() {
        if (active.current) return;
        const controller = new AbortController(); active.current = controller;
        edited(); setStatus('testing');
        try {
          const value = await call({ action: 'test', stage }, controller.signal);
          if (!controller.signal.aborted) setResult(value);
        } catch (e) {
          if (!controller.signal.aborted) setError(e?.message === 'denied' ? 'denied' : 'failed');
        } finally {
          if (!controller.signal.aborted) setStatus('');
          active.current = null;
        }
      }
      function actions(dirty, saveDisabled = false) {
        return h('footer', null,
          h('button', { type: 'submit', disabled: busy || saveDisabled }, t('save')),
          h('button', { type: 'button', disabled: busy, onClick: probe }, t('test')),
          dirty && h('small', null, t('dirty')),
          h('span', { role: 'status' }, status ? t(status) : result && `${t(result.ok ? 'passed' : 'failed')}${result.ok ? '' : ` · ${t(result.code)}`} · ${result.elapsedMs} ms`),
          error && h('p', { role: 'alert' }, t(error)));
      }
      return { active, busy, setStatus, setError, edited, actions };
    }
    const route = (provider, model) => JSON.stringify([provider, model]);
    function currentRoute(tag) {
      if (tag.provider) return route(tag.provider, tag.model);
      return tag.baseUrl || tag.model ? 'legacy' : 'off';
    }
    function TagPicker({ initial, providers: initialProviders, t, call }) {
      const [saved, setSaved] = useState(initial), [providers, setProviders] = useState(initialProviders);
      const current = currentRoute(saved), [choice, setChoice] = useState(current);
      const { active, busy, setStatus, setError, edited, actions } = useStageActions('TAG', call, t);
      const groups = providers.filter(p => p.models.length);
      const available = groups.some(p => p.id === saved.provider && p.models.some(m => m.id === saved.model));
      const unavailable = current !== 'off' && !available;
      async function submit(event) {
        event.preventDefault();
        if (active.current || choice === current) return;
        const [provider, model] = choice === 'off' ? ['', ''] : JSON.parse(choice);
        const c = new AbortController(); active.current = c; edited(); setStatus('saving');
        try {
          const result = await call({ stage: 'TAG', provider, model }, c.signal);
          if (c.signal.aborted) return;
          setSaved(result.TAG); setChoice(currentRoute(result.TAG)); setProviders(result.providers); setStatus('saved');
        } catch (e) {
          if (!c.signal.aborted) { setError(e?.message === 'invalid' ? 'invalidTag' : e?.message === 'denied' ? 'denied' : 'saveError'); setStatus(''); }
        } finally { active.current = null; }
      }
      return h('form', { onSubmit: submit, 'aria-label': t('TAG') }, h('h3', null, t('TAG')), h('p', { className: 'hint' }, t('tagHint')),
        h('label', null, t('choice'), h('select', { disabled: busy, value: choice, onChange: e => { setChoice(e.target.value); edited(); } },
          h('option', { value: 'off' }, t('off')),
          unavailable && h('option', { value: current, disabled: true }, `${t(current === 'legacy' ? 'legacy' : 'missing')} · ${[saved.provider, saved.model].filter(Boolean).join(' / ')}`),
          groups.map(p => h('optgroup', { key: p.id, label: p.name }, p.models.map(m => h('option', { key: m.id, value: route(p.id, m.id) }, `${p.name} / ${m.name}`)))))),
        !groups.length && h('small', null, t('empty')),
        actions(choice !== current, choice === current));
    }
    function JevSettings({ initial, t, call }) {
      const stage = 'JEV';
      const [saved, setSaved] = useState(initial), [url, setUrl] = useState(initial.baseUrl), [model, setModel] = useState(initial.model);
      const [clear, setClear] = useState(false), [keyEntered, setKeyEntered] = useState(false);
      const key = useRef(null);
      const { active, busy, setStatus, setError, edited, actions } = useStageActions(stage, call, t);
      async function submit(event) {
        event.preventDefault();
        if (active.current) return;
        const controller = new AbortController(); active.current = controller;
        edited(); setStatus('saving');
        try {
          const payload = { stage, baseUrl: url.trim(), model: model.trim() };
          if (clear) payload.apiKey = null; else if (key.current.value) payload.apiKey = key.current.value;
          const result = (await call(payload, controller.signal))[stage];
          if (controller.signal.aborted) return;
          key.current.value = ''; setKeyEntered(false); setClear(false); setSaved(result); setUrl(result.baseUrl); setModel(result.model); setStatus('saved');
        } catch (e) {
          if (!controller.signal.aborted) { setError(['denied', 'invalid'].includes(e?.message) ? e.message : 'saveError'); setStatus(''); }
        } finally { active.current = null; }
      }
      const attrs = { disabled: busy, spellCheck: false, autoCapitalize: 'none' };
      const keyHint = saved.hasApiKey && (url.trim() !== saved.baseUrl ? 'changed' : !clear && 'keep');
      return h('form', { onSubmit: submit, 'aria-label': t(stage) },
        h('header', null, h('h3', null, t(stage)), h('small', null, t(saved.hasApiKey ? 'configured' : 'absent'))),
        h('p', { className: 'hint' }, t('jevHint')),
        h('label', null, t('url'), h('input', { ...attrs, type: 'url', value: url, onChange: e => { setUrl(e.target.value); edited(); } })),
        h('label', null, t('model'), h('input', { ...attrs, type: 'text', value: model, onChange: e => { setModel(e.target.value); edited(); } })),
        h('label', null, t('key'), h('input', { ...attrs, disabled: busy || clear, ref: key, type: 'password', autoComplete: 'new-password', onChange: e => { setKeyEntered(Boolean(e.target.value)); edited(); }, 'aria-describedby': keyHint ? `dsh-memory-key-${stage}` : undefined })),
        keyHint && h('small', { id: `dsh-memory-key-${stage}` }, t(keyHint)),
        saved.hasApiKey && h('label', { className: 'dsh-memory-check' }, h('input', { type: 'checkbox', checked: clear, disabled: busy, onChange: e => { key.current.value = ''; setKeyEntered(false); setClear(e.target.checked); edited(); } }), t('clear')),
        actions(url !== saved.baseUrl || model !== saved.model || clear || keyEntered));
    }
    function Page({ t, call }) {
      const [initial, setInitial] = useState(null), [error, setError] = useState(''), [attempt, setAttempt] = useState(0);
      useEffect(() => {
        const c = new AbortController();
        call(null, c.signal).then(value => { if (!c.signal.aborted) setInitial(value); }, e => { if (!c.signal.aborted) setError(e?.message === 'denied' ? 'denied' : 'loadError'); });
        return () => c.abort();
      }, [call, attempt]);
      return h('section', { className: 'dsh-memory-settings', 'aria-label': t('title') }, h('style', null, css), h('p', null, t('intro')),
        initial ? [h(TagPicker, { key: 'TAG', initial: initial.TAG, providers: initial.providers, t, call }), h(JevSettings, { key: 'JEV', initial: initial.JEV, t, call })] : error ? h('div', null,
          h('p', { role: 'alert' }, t(error)), h('button', { type: 'button', onClick: () => { setError(''); setAttempt(v => v + 1); } }, t('retry'))) : h('p', { role: 'status' }, t('loading')));
    }
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(id, copy));
        const t = ctx.locale.bind(id);
        ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id, order: 67, label: () => t('title'), inject: () => ({ t, call: request }) }, Page));
      },
    };
  },
});
