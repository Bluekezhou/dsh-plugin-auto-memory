window.__ModuleLoader__.load({
  id: 'dsh-plugin-auto-memory',
  factory(require) {
    const { createElement: h, useState, useRef, useEffect } = require('react');
    const id = 'auto-memory';
    const copy = {
      zh: {
        mentionDescription: '保存、更正或撤回记忆',
        title: '工作区记忆', intro: '要保存记忆，包括明确要求“记住”，必须启用意图识别并配置可用的 JEV 密钥。JEV 判断动作及范围；写入时由当前会话模型提取内容。',
        TAG: 'JEV 消息意图识别', JEV: 'JEV 判定与召回服务', tagHint: '关闭后不再向 JEV 提交消息判定动作，也不新增、更新或撤回记忆。已有记忆仍可查询和召回。旧版已关闭的“被动标签提取”保持关闭。',
        enable: '启用 JEV 消息意图识别',
        jevHint: '开启识别后，每条通过筛查、可送审的直接消息（包括普通聊天）都会发给此服务，不发送完整历史。筛查可能漏过私人信息；每次判定都可能计费。召回时还会发送查询和候选记忆。请仅配置你信任的 /systemone 服务。',
        url: '服务地址', model: '模型 ID', key: 'API 密钥', configured: '密钥已配置', absent: '密钥未配置',
        keep: '留空保留现有密钥。', changed: '地址已更改。若新地址需要密钥，请重新输入；旧密钥不会沿用。',
        clear: '清除已配置的密钥', save: '保存', saving: '正在保存…', saved: '已保存。',
        SESSION_REQUIRED: '固定示例没有会话上下文，无法测试“跟随会话”。请在会话中使用。', BUSY: '已有测试在运行', NOT_CONFIGURED: '尚未配置模型', AUTH_FAILED: '认证失败', RATE_LIMITED: '请求频率受限', TIMEOUT: '请求超时', NO_MATCH: '未匹配测试结果', UPSTREAM_ERROR: '模型服务出错', INVALID_RESPONSE: '模型响应无效', SETTINGS_UNAVAILABLE: '无法读取已保存的配置',
        test: '测试已保存的 JEV 连接', testing: '正在测试…', passed: '测试成功', failed: '测试失败', dirty: '有未保存的更改。测试只使用已保存的配置。',
        storageReady: '记忆存储：就绪。', storageUnknown: '记忆存储：无法确认。宿主未提供可识别的存储状态。',
        profile_unavailable: '记忆存储：未就绪。DSH 配置目录缺失或无效。请检查宿主的配置目录设置。',
        unsafe_store: '记忆存储：未就绪。存储目录或文件未通过安全检查。请检查其类型、所有者和访问权限。',
        storage_permission: '记忆存储：未就绪。宿主没有读写存储目录或数据库的权限。请检查访问权限，以及存储是否为只读。',
        storage_unavailable: '记忆存储：未就绪。无法读写记忆数据库。请检查可用空间、数据库锁及数据库是否损坏。',
        loading: '正在读取设置…', retry: '重新读取', loadError: '未能读取设置。请检查连接后重试。',
        denied: '当前连接无权管理工作区记忆设置。', invalid: '未能保存。请检查地址、模型 ID 和密钥格式。',
        saveError: '未能确认保存结果。请检查连接后重试。',
        submitting: '正在提交…', taskTitle: '记忆任务', offline: '暂时无法读取任务，已暂停提交。连接恢复后会自动刷新。', supplement: '补充说明', submitText: '提交说明', stale: '任务已更新或关闭，请查看最新状态。', taskError: '未能确认提交结果，请查看最新任务后重试。', dismiss: '关闭提示', countdown: '{n} 秒后自动隐藏',
      },
      en: {
        mentionDescription: 'Save, correct or withdraw a memory',
        title: 'Workspace memory', intro: 'Saving memory, even an explicit “remember” request, requires intent recognition and a working JEV API key. JEV determines the action and scope; the conversation model extracts the content.',
        TAG: 'JEV message intent recognition', JEV: 'JEV classification and recall service', tagHint: 'When off, messages are not submitted for action classification, and memories cannot be added, updated or withdrawn. Existing memories remain available for lookup and recall. If passive tagging was off before the upgrade, this switch stays off.',
        enable: 'Enable JEV message intent recognition',
        jevHint: 'When recognition is on, every eligible direct message, including ordinary chat, is sent to this service after screening. The full chat history is not sent. Screening can miss private information, and each classification may incur a charge. Recall also sends the query and candidate memories. Use only a trusted /systemone service.',
        url: 'Service URL', model: 'Model ID', key: 'API key', configured: 'Key configured', absent: 'No key configured',
        keep: 'Leave blank to keep the existing key.', changed: 'The address has changed. Enter a new key if required; the old key will not be reused.',
        clear: 'Clear the configured key', save: 'Save', saving: 'Saving…', saved: 'Saved.',
        SESSION_REQUIRED: 'This fixed example has no conversation model to follow. Use tagging in a conversation.', BUSY: 'Another test is running', NOT_CONFIGURED: 'No model configured', AUTH_FAILED: 'Authentication failed', RATE_LIMITED: 'Rate limited', TIMEOUT: 'Request timed out', NO_MATCH: 'Test result did not match', UPSTREAM_ERROR: 'Model service error', INVALID_RESPONSE: 'Invalid model response', SETTINGS_UNAVAILABLE: 'Saved settings unavailable',
        test: 'Test saved JEV connection', testing: 'Testing…', passed: 'Test succeeded', failed: 'Test failed', dirty: 'You have unsaved changes. The test uses only the saved configuration.',
        storageReady: 'Memory storage: ready.', storageUnknown: 'Memory storage: cannot confirm. The host did not report a recognized storage status.',
        profile_unavailable: 'Memory storage: not ready. The DSH profile directory is missing or invalid. Check the host’s profile configuration.',
        unsafe_store: 'Memory storage: not ready. Its directory or files failed a safety check. Check their type, ownership and permissions.',
        storage_permission: 'Memory storage: not ready. The host lacks read or write access to the storage directory or database. Check access permissions and whether the storage is read-only.',
        storage_unavailable: 'Memory storage: not ready. The memory database cannot be read or written. Check free space, database locks and database integrity.',
        loading: 'Loading settings…', retry: 'Reload settings', loadError: 'Could not load settings. Check the connection and try again.',
        denied: 'This connection cannot manage workspace memory settings.', invalid: 'Could not save. Check the URL, model ID and API key format.',
        saveError: 'Could not confirm the save. Check the connection and try again.',
        submitting: 'Submitting…', taskTitle: 'Memory tasks', offline: 'Tasks are unavailable. Submission is paused until the next refresh.', supplement: 'Additional details', submitText: 'Submit details', stale: 'This task changed or closed. Check the latest state.', taskError: 'Submission could not be confirmed. Check the latest tasks before retrying.', dismiss: 'Dismiss notice', countdown: 'Hides in {n}s',
      },
    };
    const css = `
      .dsh-memory-settings{display:grid;gap:24px;min-width:0;font:var(--dsw-font-s-14);color:var(--dsw-alias-label-primary)}
      .dsh-memory-settings :is(h3,p){margin:0}.dsh-memory-settings h3{font:var(--dsw-font-base-strong-16)}
      .dsh-memory-settings form{display:grid;gap:12px;padding-block-start:16px;border-top:1px solid var(--dsw-alias-border-l2)}
      .dsh-memory-settings header,.dsh-memory-settings footer{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
      .dsh-memory-settings label:not(.dsh-memory-check){display:grid;gap:4px}.dsh-memory-check{display:flex;align-items:center;gap:6px}
      .dsh-memory-settings small,.dsh-memory-settings .hint{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary)}
      .dsh-memory-settings input:not([type=checkbox]),.dsh-memory-settings button{box-sizing:border-box;min-height:32px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-module-platform);padding:5px 10px;color:inherit;font:inherit}
      .dsh-memory-settings label:not(.dsh-memory-check){min-width:0}.dsh-memory-settings input:not([type=checkbox]){width:100%;min-width:0}.dsh-memory-settings button{justify-self:start;cursor:pointer}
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
          !(ok ? code === 'OK' : ['SESSION_REQUIRED', 'BUSY', 'NOT_CONFIGURED', 'AUTH_FAILED', 'RATE_LIMITED', 'TIMEOUT', 'NO_MATCH', 'UPSTREAM_ERROR', 'INVALID_RESPONSE', 'SETTINGS_UNAVAILABLE'].includes(code))) invalid();
        return { ok, stage, elapsedMs, code };
      }
      function manual({ baseUrl, model, hasApiKey } = {}) {
        if (typeof baseUrl !== 'string' || typeof model !== 'string' || typeof hasApiKey !== 'boolean') invalid();
        return { baseUrl, model, hasApiKey };
      }
      if (!['follow', 'off'].includes(raw?.TAG?.mode) || !raw.JEV) invalid();
      const { ready, code } = raw.storage ?? {};
      const knownHealth = (ready === true && code === 'ready') || (ready === false &&
        ['profile_unavailable', 'unsafe_store', 'storage_permission', 'storage_unavailable'].includes(code));
      return { TAG: { mode: raw.TAG.mode }, JEV: manual(raw.JEV),
        ...(knownHealth && { storage: { ready, code } }) };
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
          stage === 'JEV' && h('button', { type: 'button', disabled: busy, onClick: probe }, t('test')),
          dirty && h('small', null, t('dirty')),
          h('span', { role: 'status' }, status ? t(status) : result?.code === 'SESSION_REQUIRED' ? t(result.code) : result && `${t(result.ok ? 'passed' : 'failed')}${result.ok ? '' : ` · ${t(result.code)}`} · ${result.elapsedMs} ms`),
          error && h('p', { role: 'alert' }, t(error)));
      }
      return { active, busy, setStatus, setError, edited, actions };
    }
    function TagSettings({ initial, t, call }) {
      const [saved, setSaved] = useState(initial.mode), [mode, setMode] = useState(initial.mode);
      const { active, busy, setStatus, setError, edited, actions } = useStageActions('TAG', call, t);
      async function submit(event) {
        event.preventDefault();
        if (active.current || mode === saved) return;
        const c = new AbortController(); active.current = c; edited(); setStatus('saving');
        try {
          const result = await call({ stage: 'TAG', mode }, c.signal);
          if (c.signal.aborted) return;
          setSaved(result.TAG.mode); setMode(result.TAG.mode); setStatus('saved');
        } catch (e) {
          if (!c.signal.aborted) { setError(e?.message === 'denied' ? 'denied' : 'saveError'); setStatus(''); }
        } finally { active.current = null; }
      }
      return h('form', { onSubmit: submit, 'aria-label': t('TAG') }, h('h3', null, t('TAG')), h('p', { className: 'hint' }, t('tagHint')),
        h('label', { className: 'dsh-memory-check' }, h('input', { type: 'checkbox', disabled: busy, checked: mode === 'follow',
          onChange: e => { setMode(e.target.checked ? 'follow' : 'off'); edited(); } }), t('enable')),
        actions(mode !== saved, mode === saved));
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
    const taskCss = `
      .dsh-memory-tasks{box-sizing:border-box;margin-inline:auto;width:calc(100% - 2 * var(--dsh-composer-side-clearance,16px));max-width:var(--dsh-chat-content-width,920px);min-width:0;max-height:min(36vh,18rem);overflow:auto;color:var(--dsw-alias-label-primary);font:var(--dsw-font-s-14)}
      .dsh-memory-tasks article,.dsh-memory-tasks aside{display:grid;gap:8px;margin:4px 0;padding:10px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-module-platform)}
      .dsh-memory-tasks p{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}.dsh-memory-tasks .choices{display:flex;flex-wrap:wrap;gap:6px}
      .dsh-memory-tasks label{display:grid;gap:4px;min-width:0}.dsh-memory-tasks textarea{resize:vertical;box-sizing:border-box;width:100%;min-width:0;font:inherit;color:inherit;background:transparent;border:1px solid var(--dsw-alias-border-l2);border-radius:6px}
      .dsh-memory-tasks button{justify-self:start;max-width:100%;overflow-wrap:anywhere;color:inherit;font:inherit;background:transparent;border:1px solid var(--dsw-alias-border-l2);padding:6px 12px;border-radius:8px;cursor:pointer}.dsh-memory-tasks button:disabled{opacity:.6;cursor:default}
      @media(hover:hover){.dsh-memory-tasks button:enabled:hover{background:var(--dsw-alias-interactive-bg-hover);border-color:var(--dsw-alias-label-secondary)}}
      .dsh-memory-tasks button:focus-visible{outline:2px solid currentColor;outline-offset:2px}
      .dsh-memory-tasks button:enabled:active,.dsh-memory-tasks button[data-pending]{background:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-module-platform)}
      .dsh-memory-tasks button[data-pending]{opacity:1;cursor:progress}
      @media(pointer:coarse){.dsh-memory-tasks textarea{font-size:16px}.dsh-memory-tasks button{min-height:44px}}
    `;
    // Countdown deadlines outlive one dock instance: switching sessions or a dock
    // re-render must not resurrect a prompt that already hid. Expired (0) entries
    // are also kept in sessionStorage so a page reload does not show them again.
    const sharedDeadlines = new Map(), dismissedKey = 'dsh-auto-memory:dismissed';
    const storage = (() => { try { return window.sessionStorage || null; } catch { return null; } })();
    try { const saved = JSON.parse(storage?.getItem(dismissedKey) || '[]'); if (Array.isArray(saved)) for (const k of saved) if (typeof k === 'string') sharedDeadlines.set(k, 0); } catch { /* no persisted tombstones */ }
    function bury(k) {
      sharedDeadlines.delete(k); sharedDeadlines.set(k, 0);
      while (sharedDeadlines.size > 600) sharedDeadlines.delete(sharedDeadlines.keys().next().value);
      try { storage?.setItem(dismissedKey, JSON.stringify([...sharedDeadlines].filter(([, v]) => v === 0).map(([key]) => key).slice(-300))); } catch { /* storage full or blocked */ }
    }
    function TaskCard({ card, seconds, protect, busy, pendingKey, submit, t }) {
      const [text, setText] = useState('');
      const button = (label, value, key) => h('button', { type: 'button', key, disabled: busy || !value.trim(),
        'data-pending': pendingKey === key ? '' : undefined, onClick: () => submit(card, value, key) }, label);
      return h('article', null, h('p', { role: card.remainingMs != null ? 'status' : undefined }, card.text),
        seconds > 0 && h('small', {role:'timer'}, t('countdown').replace('{n}', seconds)),
        !!card.options.length && h('div', { className: 'choices' }, card.options.map(o => button(o.label, o.value, `option:${o.value}`))),
        card.input && h('label', null, t('supplement'), h('textarea', { rows: 2, maxLength: 2048, value: text, disabled: busy,
          onFocus: () => protect(card), onChange: e => { protect(card); setText(e.target.value); }, onKeyDown: e => e.stopPropagation() })),
        card.input && button(t('submitText'), text.trim(), 'input'),
        h('span', { role: 'status', hidden: !pendingKey }, pendingKey ? t('submitting') : ''));
    }
    function TaskDock({ sessionId, t }) {
      const [cards, setCards] = useState([]), [message, setMessage] = useState(''), [pending, setPending] = useState(null);
      const [offline, setOffline] = useState(false), action = useRef(null), protect = useRef(null);
      const [, redraw] = useState(0), clocks = useRef(sharedDeadlines);
      const cardKey = c => JSON.stringify([c.id,c.version]);
      useEffect(() => {
        const url = `/api/auto-memory/tasks?sessionId=${encodeURIComponent(sessionId)}`;
        const base = { mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store' };
        let read, write, timer, notice, stopped = false, expiryTimers = [];
        // Submission notices are informational; they leave on their own like result cards.
        const tell = key => { clearTimeout(notice); setMessage(key); if (key) notice = setTimeout(() => { if (!stopped) setMessage(''); }, 8000); };
        // Finite deadlines count down; Infinity protects a draft/submission, 0 is a tombstone.
        const deadlines = clocks.current;
        let tick, visible = [];
        function updateClocks() {
          clearTimeout(tick);
          const now = performance.now(); let next = Infinity;
          for (const card of visible) {
            if (card.autoDismiss !== true) continue;
            const k = cardKey(card), end = deadlines.get(k);
            if (!end || end === Infinity) continue;
            if (end <= now) bury(k);
            else next = Math.min(next, (end-now)%1000 || 1000);
          }
          redraw(n=>n+1);
          if (Number.isFinite(next)) tick = setTimeout(updateClocks,Math.ceil(next));
        }
        protect.current = card => {
          const k = cardKey(card);
          if (card.autoDismiss === true && deadlines.get(k) > 0) { deadlines.set(k,Infinity); updateClocks(); }
        };
        function clearExpiry() { expiryTimers.forEach(clearTimeout); expiryTimers = []; }
        const readable = () => !stopped && !document.hidden;
        async function refresh() {
          clearTimeout(timer);
          if (!readable() || read || write) return;
          const c = new AbortController(); read = c;
          const timeout = setTimeout(() => c.abort(), 12000);
          let delay = 4000;
          try {
            const r = await fetch(url, { ...base, method: 'GET', signal: c.signal });
            if (!r.ok) {
              const denied = [401, 403].includes(r.status); delay = denied ? 60000 : 15000;
              if (denied && !stopped && read === c) setCards([]);
              throw new Error();
            }
            const data = await r.json();
            if (!Array.isArray(data) || !data.every(card => typeof card?.id === 'string' && Number.isSafeInteger(card.version) &&
                typeof card.text === 'string' && Array.isArray(card.options) && card.options.every(o => typeof o?.label === 'string' && typeof o.value === 'string'))) throw new Error();
            if (!c.signal.aborted && !stopped) {
              clearExpiry(); visible = data;
              for (const card of data) if (card.autoDismiss === true && !deadlines.has(cardKey(card))) deadlines.set(cardKey(card),performance.now()+10000);
              updateClocks(); setCards(data); setOffline(false);
              for (const card of data) if (Number.isFinite(card.remainingMs)) {
                expiryTimers.push(setTimeout(() => setCards(prev => prev.filter(other => other.id !== card.id || other.version !== card.version)), card.remainingMs));
              }
            }
          } catch { if (!stopped && read === c) setOffline(true); }
          finally {
            clearTimeout(timeout);
            if (read === c) { read = null; if (readable() && !write) timer = setTimeout(refresh, delay); }
          }
        }
        action.current = async (card, value, key) => {
          const {id,version} = card;
          if (write || stopped || (card.autoDismiss === true && deadlines.get(cardKey(card)) <= performance.now())) return;
          protect.current(card);
          clearTimeout(timer); read?.abort(); read = null;
          const c = new AbortController(); write = c; setPending({ id, version, key }); tell('');
          const timeout = setTimeout(() => c.abort(), 30000);
          try {
            const r = await fetch('/api/auto-memory/tasks', { ...base, method: 'POST', signal: c.signal,
              headers: { 'Content-Type': 'application/json', 'X-Auto-Memory-Task': '1' }, body: JSON.stringify({ sessionId, id, version, value }) });
            if (!stopped && !r.ok) tell(r.status === 409 ? 'stale' : 'taskError');
            if (!stopped && [401, 403].includes(r.status)) setCards([]);
            // The server retired this version when it took the answer; a poll that
            // still returns it must not bring its buttons back.
            else if (!stopped && (r.ok || r.status === 409)) { bury(cardKey(card)); setCards(prev => prev.filter(c => c.id !== id)); }
          } catch { if (!stopped) tell('taskError'); }
          finally { clearTimeout(timeout); write = null; if (!stopped) { setPending(null); setOffline(true); void refresh(); } }
        };
        void refresh(); document.addEventListener('visibilitychange', refresh);
        return () => { stopped = true; clearTimeout(tick); clearTimeout(notice); protect.current=null; clearExpiry(); clearTimeout(timer); read?.abort(); write?.abort(); action.current = null; document.removeEventListener('visibilitychange', refresh); };
      }, [sessionId]);
      const now = performance.now();
      // A tombstone (0) is a prompt that hid or was answered: it never comes back.
      const shown = cards.filter(c => clocks.current.get(cardKey(c)) !== 0 && (c.autoDismiss !== true || clocks.current.get(cardKey(c)) > now));
      return shown.length || message ? h('section', { className: 'dsh-memory-tasks', 'aria-label': t('taskTitle') }, h('style', null, taskCss),
        message && h('aside', null, h('p', { role: 'status' }, t(message)), h('button', { type: 'button', onClick: () => setMessage('') }, t('dismiss'))),
        offline && !!shown.length && h('p', { role: 'status' }, t('offline')),
        shown.map(card => h(TaskCard, { seconds: card.autoDismiss === true && Number.isFinite(clocks.current.get(cardKey(card))) ? Math.ceil((clocks.current.get(cardKey(card))-now)/1000) : null,
          protect: c=>protect.current?.(c), key: `${card.id}:${card.version}`, card, busy: !!pending || offline,
          pendingKey: pending?.id === card.id && pending.version === card.version ? pending.key : null, submit: (...args) => action.current?.(...args), t }))) : null;
    }
    function Page({ t, call }) {
      const [initial, setInitial] = useState(null), [error, setError] = useState(''), [attempt, setAttempt] = useState(0);
      useEffect(() => {
        const c = new AbortController();
        call(null, c.signal).then(value => { if (!c.signal.aborted) setInitial(value); }, e => { if (!c.signal.aborted) setError(e?.message === 'denied' ? 'denied' : 'loadError'); });
        return () => c.abort();
      }, [call, attempt]);
      async function callStage(payload, signal) {
        const snapshot = await call(payload, signal);
        // A probe tests only the model route. Only settings snapshots describe storage.
        if (!signal.aborted && payload.action !== 'test') setInitial(snapshot);
        return snapshot;
      }
      return h('section', { className: 'dsh-memory-settings', 'aria-label': t('title') }, h('style', null, css),
        initial && (initial.storage?.ready === false ? h('p', { role: 'alert' }, t(initial.storage.code)) :
          h('p', { role: 'status' }, t(initial.storage?.ready === true ? 'storageReady' : 'storageUnknown'))), h('p', null, t('intro')),
        initial ? [h(TagSettings, { key: 'TAG', initial: initial.TAG, t, call: callStage }), h(JevSettings, { key: 'JEV', initial: initial.JEV, t, call: callStage })] : error ? h('div', null,
          h('p', { role: 'alert' }, t(error)), h('button', { type: 'button', onClick: () => { setError(''); setAttempt(v => v + 1); } }, t('retry'))) : h('p', { role: 'status' }, t('loading')));
    }
    return {
      inject: ['slots', 'locale', 'inputTriggers'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(id, copy));
        const t = ctx.locale.bind(id);
        ctx.effect(() => ctx.inputTriggers.registerSource({
          trigger: '@', name: 'auto-memory', order: -10, showGroupTitle: false,
          async candidates(_session, { query, quoted, drilled, position, signal }) {
            if (signal.aborted || position !== 'leading' || quoted || drilled || !'memory'.startsWith(query)) return [];
            return [{ name: 'memory', label: '@memory', description: t('mentionDescription') }];
          },
          onPick({ candidate, position }) {
            if (position === 'leading' && candidate.name === 'memory') return { text: '@memory ' };
          },
        }));
        // Strict session slots receive binding.sessionId from uiSession's runtime
        // provider (also for embedded sessions); never consult global selection or inbox.
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({ name: 'conversation.input.dock', id: 'auto-memory.tasks', order: 60 },
          ({ sessionId }) => typeof sessionId === 'string' && sessionId ? h(TaskDock, { key: sessionId, sessionId, t }) : null));
        ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id, order: 67, label: () => t('title'), inject: () => ({ t, call: request }) }, Page));
      },
    };
  },
});
