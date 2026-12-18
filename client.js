window.__ModuleLoader__.load({
  id: 'dsh-plugin-auto-memory',
  factory(require) {
    const React = require('react');
    const { createElement: h, useState, useRef, useEffect } = React;
    const id = 'auto-memory';
    const copy = {
      zh: {
        centerLanguage: 'zh', centerLoading:'正在读取记忆…', centerError:'记忆中心暂不可用，请刷新页面。', centerNetwork:'连接中断，请检查网络后重试。', centerHint:'隐私、预算、备份和评测在「设置 → 工作区记忆」。', centerTitle: '记忆中心', centerSession: '请先打开一个未归档的普通会话，再查看记忆。', centerLogin:'登录已过期，请重新登录。', centerDenied:'没有访问权限，请使用所有者账户并从原站点打开。', centerStorage:'记忆库暂不可用，请检查存储状态后重试。', centerLarge:'请求内容过大，请减少选择。', centerChanged:'工作区关联已变更，请重新读取。', centerSessionPolicy:'全局默认与本会话例外',
        memoDiscover:'在「范围」中选择「会话备忘」，查看或纠正本次对话的备忘。',
        systemHint:'系统记忆可跨项目召回。Dream 根据证据从项目记忆中提升条目。',
        memoScope:'会话备忘', memoHint:'备忘仅用于当前会话。标准模式下，开启意图识别且 JEV、维护模型和预算可用时，系统可自动维护备忘。可按「自动备忘」或「约束」等标签搜索。',
        memoInactive:'当前模式不自动维护会话备忘。你仍可查看已有备忘、纠错或查阅历史。',
        memoReview:'查看来源、纠错与历史', memoEmpty:'本会话暂无备忘。', memoExplicit:'显式记录', memoSummary:'模型摘要',
        mentionDescription: '保存、更正或撤回记忆',
        title: '工作区记忆', intro: '通过对话保存记忆（包括明确要求“记住”）需要启用意图识别并配置 JEV 密钥。日常保存不弹出确认框。跨项目偏好先记在项目中，由 Dream 根据证据提升为系统记忆。',
        TAG: 'JEV 消息意图识别', JEV: 'JEV 判定与召回服务', tagHint: '关闭后，普通对话不再通过 JEV 判定记忆操作。自动整理需在下方单独关闭。已有记忆仍可查询和召回。旧版已关闭的“被动标签提取”保持关闭。',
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
        dreamTitle: '记忆整理', dreamIntro: 'Dream 自动应用合并、改写、撤回和有证据支持的系统记忆提升。7 天内可在原整理会话中撤销未被再次修改的内容。在「记忆中心 → 记忆库」锁定不希望改动的条目。',
        dreamEnable: '启用自动整理', dreamHint: '系统 Dream 会跨项目读取记忆摘要和引文，模型可能计费。首次整理后，累计 5 次增删或有未完成批次可替代新会话数要求，仍需满足最少间隔。定时兜底独立检查。',
        dreamHours: '最少间隔（小时）', dreamSessions: '期间最少新会话数', dreamCadence: '定时兜底', cadenceWeekly: '每周日 04:00', cadenceDaily: '每天 04:00', cadenceOff: '关闭：只在满足条件或手动时整理',
        dreamTasks: '整理任务', dreamPending: '历史待确认项', dreamEmpty: '暂无整理任务。',
        dreamRunNow: '立即整理', dreamRestore: '恢复任务', dreamTaskRemoved: '任务已在自动化任务页删除', dreamTaskActive: '定时运行中', dreamTaskPaused: '已暂停', dreamLast: '上次整理 {t}', dreamNever: '从未整理', dreamNext: '下次 {t}', dreamMemories: '{n} 条记忆',
        dreamApply: '应用所选并放弃其余项', dreamDiscard: '全部放弃', dreamView: '查看整理会话', dreamUndo: '撤销本次整理',
        dreamMerge: '合并', dreamRewrite: '改写', dreamRetire: '撤回', dreamPromote: '升为系统记忆',
        reasonAbsoluteDate: '写明日期', reasonTighten: '精简表述', reasonRetag: '规范标签', reasonDuplicate: '重复', reasonSuperseded: '被新约定取代', reasonStale: '已过时',
        dreamPendingTitle: '{scope}整理有 {n} 项待确认', dreamSystem: '系统记忆', dreamProject: '项目记忆', dreamPendingUntil: '{t} 前有效；过期视为放弃，不会改动任何记忆。',
        dreamNoticeTitle: '合并 {merge}、改写 {rewrite}、撤回 {retire}、提升 {promote}、补充证据 {reinforce}', dreamTriggerEvent: '对话结束触发', dreamTriggerSchedule: '定时触发', dreamTriggerManual: '手动',
        dreamUndoKept: '部分改动无法撤销，已保留。请查看记忆库中的最新版本。', dreamStarted: '整理请求已提交。', dreamRefresh: '刷新整理记录', dreamRefreshed: '整理记录已刷新。',
        dreamCommitted: '已应用', dreamPartial: '部分应用', dreamNoChange: '无变化', dreamDropped: '未应用', dreamFailed: '失败', dreamIncomplete: '未完成', dreamUndone: '已撤销', dreamExpired: '已过期', dreamDiscarded: '已放弃', dreamSuperseded: '已被取代',
        dreamWorking: '正在处理…', dreamLoadError: '未能读取整理信息，请刷新后重试。', dreamSaved: '已保存。', dreamActionError: '操作未能完成，请刷新后重试。',
        submitting: '正在提交…', taskTitle: '记忆任务', offline: '暂时无法读取任务，已暂停提交。连接恢复后会自动刷新。', supplement: '补充说明', submitText: '提交说明', stale: '任务已更新或关闭，请查看最新状态。', taskError: '未能确认提交结果，请查看最新任务后重试。', dismiss: '关闭提示', countdown: '{n} 秒后自动隐藏',
      },
      en: {
        centerLanguage: 'en', centerLoading:'Loading memory…', centerError:'Memory center unavailable. Refresh the page.', centerNetwork:'Connection interrupted. Check your network and retry.', centerHint:'For privacy, limits, backups and evaluation, see Settings → Workspace memory.', centerTitle: 'Memory center', centerSession:'Open an unarchived main conversation to view memory.', centerLogin:'Please sign in again.', centerDenied:'Use the owner account on the original site.', centerStorage:'Memory storage unavailable. Check storage and retry.', centerLarge:'Request too large. Select fewer items.', centerChanged:'Workspace membership changed. Reload to continue.', centerSessionPolicy:'Profile and session override',
        memoDiscover:'Choose “Session memos” under Scope to review or correct notes for this conversation.',
        systemHint:'System memories can be recalled across projects. Dream promotes project memories based on evidence.',
        memoScope:'Session memos', memoHint:'Memos apply only to this session. In Standard mode, automatic updates require intent recognition, available JEV and maintenance models, and sufficient budget. Search by tags such as “自动备忘” (automatic memo) or “约束” (constraint).',
        memoInactive:'This mode disables automatic memo updates. You can still review and correct existing session memos and view their history.',
        memoReview:'Sources, corrections & history', memoEmpty:'No memos in this session yet.', memoExplicit:'Explicit entry', memoSummary:'Model summary',
        mentionDescription: 'Save, correct or withdraw a memory',
        title: 'Workspace memory', intro: 'Saving a memory in chat, even with an explicit “remember” request, requires intent recognition and a working JEV key. Routine saves need no prompt. Cross-project preferences start in project memory. Dream promotes them to system memory based on evidence.',
        TAG: 'JEV message intent recognition', JEV: 'JEV classification and recall service', tagHint: 'When off, chat messages are not submitted to JEV for action classification. Turn off automatic dreams separately below. Existing memories remain available for lookup and recall. If passive tagging was off before the upgrade, this switch stays off.',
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
        dreamTitle: 'Memory dreams', dreamIntro: 'Dream automatically applies merges, rewrites, retirements and evidence-backed promotions to system memory. You can undo unchanged results in the original Dream session for 7 days. Lock notes in Memory center → Library to protect them.',
        dreamEnable: 'Enable automatic dreams', dreamHint: 'System Dreams read summaries and quotations across projects and may incur charges. After the first run, five insert/delete events or an unfinished batch can replace the session threshold, not the minimum interval. Scheduled checks run separately.',
        dreamHours: 'Minimum hours since the last dream', dreamSessions: 'Minimum new conversations', dreamCadence: 'Scheduled fallback', cadenceWeekly: 'Sundays at 04:00', cadenceDaily: 'Every day at 04:00', cadenceOff: 'Off: only when due, or by hand',
        dreamTasks: 'Dream tasks', dreamPending: 'Pending items from earlier dreams', dreamEmpty: 'No Dream tasks available.',
        dreamRunNow: 'Dream now', dreamRestore: 'Restore task', dreamTaskRemoved: 'The task was deleted on the Automation tasks page', dreamTaskActive: 'Scheduled', dreamTaskPaused: 'Paused', dreamLast: 'Last dream {t}', dreamNever: 'Never dreamed', dreamNext: 'Next {t}', dreamMemories: '{n} memories',
        dreamApply: 'Apply selected and discard the rest', dreamDiscard: 'Discard all', dreamView: 'Open the dream conversation', dreamUndo: 'Undo this dream',
        dreamMerge: 'Merge', dreamRewrite: 'Rewrite', dreamRetire: 'Retire', dreamPromote: 'Promote to system',
        reasonAbsoluteDate: 'explicit date', reasonTighten: 'tightened', reasonRetag: 'retagged', reasonDuplicate: 'duplicate', reasonSuperseded: 'superseded', reasonStale: 'stale',
        dreamPendingTitle: '{scope} dream has {n} items waiting', dreamSystem: 'System memory', dreamProject: 'Project memory', dreamPendingUntil: 'Valid until {t}; an expired list is dropped and changes nothing.',
        dreamNoticeTitle: '{merge} merged, {rewrite} rewritten, {retire} retired, {promote} promoted, {reinforce} reinforced', dreamTriggerEvent: 'after a conversation', dreamTriggerSchedule: 'scheduled', dreamTriggerManual: 'by hand',
        dreamUndoKept: 'Some changes could not be undone. Check the latest versions in the library.', dreamStarted: 'Dream requested.', dreamRefresh: 'Refresh history', dreamRefreshed: 'History refreshed.',
        dreamCommitted: 'Applied', dreamPartial: 'Partially applied', dreamNoChange: 'No changes', dreamDropped: 'Not applied', dreamFailed: 'Failed', dreamIncomplete: 'Incomplete', dreamUndone: 'Undone', dreamExpired: 'Expired', dreamDiscarded: 'Discarded', dreamSuperseded: 'Superseded',
        dreamWorking: 'Working…', dreamLoadError: 'Could not read the dream state. Refresh and try again.', dreamSaved: 'Saved.', dreamActionError: 'The action did not complete. Refresh and try again.',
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
      .dsh-memory-settings input:not([type=checkbox]),.dsh-memory-settings select,.dsh-memory-settings button{box-sizing:border-box;min-height:32px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-module-platform);padding:5px 10px;color:inherit;font:inherit}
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
    // Dream activity stays in settings, including decisions on legacy runs.
    async function dreamCall(payload, signal) {
      const opts = { method: 'GET', mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal, headers: { Accept: 'application/json' } };
      if (payload) { opts.method = 'POST'; opts.headers['Content-Type'] = 'application/json'; opts.headers['X-Auto-Memory-Dream'] = '1'; opts.body = JSON.stringify(payload); }
      const res = await fetch('/api/auto-memory/dream', opts);
      if (!res.ok) throw new Error([401, 403].includes(res.status) ? 'denied' : 'failed');
      const raw = await res.json();
      if (!raw || typeof raw !== 'object' || Array.isArray(raw) || (!payload && (typeof raw.config?.enabled !== 'boolean' || !Array.isArray(raw.tasks) || !Array.isArray(raw.pending) || !Array.isArray(raw.runs)))) throw new Error('failed');
      return raw;
    }
    const OPS = { merge: 'dreamMerge', rewrite: 'dreamRewrite', retire: 'dreamRetire', promote: 'dreamPromote' };
    const REASONS = { 'absolute-date': 'reasonAbsoluteDate', tighten: 'reasonTighten', retag: 'reasonRetag', duplicate: 'reasonDuplicate', superseded: 'reasonSuperseded', stale: 'reasonStale' };
    const itemText = (t, item) => `${t(OPS[item.op] ?? 'dreamRewrite')}：${item.before.join('；')}${item.op === 'retire' ? '' : ` → ${item.text}`}${item.reason && REASONS[item.reason] ? `（${t(REASONS[item.reason])}）` : ''}`;
    const dreamCss = `
      .dsh-memory-dream{display:grid;gap:8px;min-width:0}.dsh-memory-dream-list{display:grid;gap:6px}.dsh-memory-dream-list label{display:grid;grid-template-columns:auto 1fr;gap:8px;align-items:start}
      .dsh-memory-dream footer{display:flex;flex-wrap:wrap;gap:6px;align-items:center}.dsh-memory-dream-task{display:flex;flex-wrap:wrap;gap:8px;align-items:center;min-width:0}
      .dsh-memory-dream-task select{flex:1 1 14em;width:100%}.dsh-memory-dream-task button{white-space:nowrap}
      .dsh-memory-dream :is(small,p,li,span){overflow-wrap:anywhere}.dsh-memory-dream select{min-width:0;max-width:100%}
      .dsh-memory-dream :focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
      .dsh-memory-dream :is(button,input,select):disabled{opacity:.6;cursor:default}
    `;
    const scopeName = (t, scope) => t(scope === 'system' ? 'dreamSystem' : 'dreamProject');
    /** A list that waits for the owner: pick items, apply them and decline the rest, or decline all. */
    function PendingList({ list, t, act, busy, open }) {
      const [picked, setPicked] = useState(list.items.map(i => i.index));
      return h('div', { className: 'dsh-memory-dream-list' },
        h('strong', null, t('dreamPendingTitle').replace('{scope}', scopeName(t, list.scope)).replace('{n}', list.items.length)),
        list.expiresAt && h('small', null, t('dreamPendingUntil').replace('{t}', list.expiresAt)),
        list.items.map(i => h('label', { key: i.index, className: 'dsh-memory-check' }, h('input', { type: 'checkbox', disabled: busy, checked: picked.includes(i.index),
          onChange: () => setPicked(cur => (cur.includes(i.index) ? cur.filter(x => x !== i.index) : [...cur, i.index])) }), h('span', null, itemText(t, i)))),
        h('footer', null,
          h('button', { type: 'button', disabled: busy || !picked.length, onClick: () => act({ action: 'confirm', key: list.key, runId: list.runId, accept: picked, decline: list.items.map(i => i.index).filter(i => !picked.includes(i)) }) }, t('dreamApply')),
          h('button', { type: 'button', disabled: busy, onClick: () => act({ action: 'confirm', key: list.key, runId: list.runId, decline: list.items.map(i => i.index) }) }, t('dreamDiscard')),
          open && list.sessionId && h('button', { type: 'button', disabled: busy, onClick: () => open(list.sessionId) }, t('dreamView'))));
    }
    function DreamSettings({ t, call, open }) {
      const [data, setData] = useState(null), [form, setForm] = useState(null), [error, setError] = useState(''), [busy, setBusy] = useState(''), [note, setNote] = useState('');
      const [taskKey, setTaskKey] = useState('');
      const task = data?.tasks.find(x => x.key === taskKey) ?? data?.tasks[0];
      const alive = useRef(null);
      const load = async (signal, edits = {}) => { const d = await call(null, signal); if (!signal.aborted) { setData(d); setForm({ ...d.config, ...edits }); } };
      useEffect(() => {
        const c = new AbortController(); alive.current = c;
        load(c.signal).catch(e => { if (!c.signal.aborted) setError(e?.message === 'denied' ? 'denied' : 'dreamLoadError'); });
        return () => c.abort();
      }, []);
      async function act(payload, label, message) {
        const c = alive.current;
        if (!c || busy) return;
        setBusy(label); setNote(''); setError('');
        try {
          const result = payload && await call(payload, c.signal);
          if (!c.signal.aborted) {
            await load(c.signal, label === 'config' ? {} : edits);
            if (c.signal.aborted) return;
            if (result?.ok === false) setError('dreamActionError');
            else if (message) setNote(message);
          }
        }
        catch (e) { if (!c.signal.aborted) setError(e?.message === 'denied' ? 'denied' : 'dreamActionError'); }
        finally { if (!c.signal.aborted) setBusy(''); }
      }
      const at = ms => (Number.isSafeInteger(ms) && ms > 0 ? new Date(ms).toLocaleString() : '');
      // Only send changed, supported fields. Editing a threshold must not re-enable Dream.
      const edits = Object.fromEntries(['enabled', 'minHours', 'minSessions', 'cadence']
        .filter(key => form && form[key] !== data.config[key]).map(key => [key, form[key]]));
      const change = patch => { setForm({ ...form, ...patch }); setNote(''); };
      const button = (label, onClick, disabled, key) => h('button', { key, type: 'button', disabled: disabled || !!busy, onClick }, label);
      return h('form', { className: 'dsh-memory-dream', 'aria-label': t('dreamTitle'), onSubmit: e => {
        e.preventDefault();
        if (Object.keys(edits).length) return act({ action: 'config', ...edits }, 'config', 'dreamSaved');
      } }, h('style', null, dreamCss),
        h('h3', null, t('dreamTitle')), h('p', { className: 'hint' }, t('dreamIntro')), error && h('p', { role: 'alert' }, t(error)),
        form && [
          h('label', { className: 'dsh-memory-check', key: 'on' }, h('input', { type: 'checkbox', name: 'enabled', 'aria-describedby': 'dsh-memory-dream-access', disabled: !!busy, checked: form.enabled, onChange: e => change({ enabled: e.target.checked }) }), t('dreamEnable')),
          h('p', { className: 'hint', key: 'hint', id: 'dsh-memory-dream-access' }, t('dreamHint')),
          h('label', { key: 'h' }, t('dreamHours'), h('input', { type: 'number', min: 6, max: 168, name: 'minHours', autoComplete: 'off', disabled: !!busy, value: form.minHours, onChange: e => change({ minHours: Number(e.target.value) }) })),
          h('label', { key: 's' }, t('dreamSessions'), h('input', { type: 'number', min: 1, max: 50, name: 'minSessions', autoComplete: 'off', disabled: !!busy, value: form.minSessions, onChange: e => change({ minSessions: Number(e.target.value) }) })),
          h('label', { key: 'c' }, t('dreamCadence'), h('select', { name: 'cadence', autoComplete: 'off', disabled: !!busy, value: form.cadence, onChange: e => change({ cadence: e.target.value }) },
            [['weekly', 'cadenceWeekly'], ['daily', 'cadenceDaily'], ['off', 'cadenceOff']].map(([value, key]) => h('option', { key, value }, t(key))))),
          h('footer', { key: 'f' }, h('button', { type: 'submit', disabled: !!busy || !Object.keys(edits).length }, t('save')), h('span', { role: 'status' }, busy ? t('dreamWorking') : note && t(note)))],
        data && h('section', { key: 'tasks' },
          h('h3', null, h('label', { htmlFor: 'dsh-memory-dream-task' }, t('dreamTasks'))),
          task ? h('div', { className: 'dsh-memory-dream-task' },
            h('select', { id: 'dsh-memory-dream-task', name: 'dreamTask', value: task.key, disabled: !!busy,
              'aria-describedby': 'dsh-memory-dream-status', onChange: e => { setTaskKey(e.target.value); setNote(''); setError(''); } },
              data.tasks.map(x => h('option', { key: x.key, value: x.key }, [x.title || `${scopeName(t, x.scope)} · ${x.key.slice(0, 8)}`, x.removed ? t('dreamTaskRemoved') : x.status === 'paused' ? t('dreamTaskPaused') : ''].filter(Boolean).join(' · ')))),
            task.managed && !task.removed && task.status && button(t('dreamRunNow'), () => act({ action: 'run', key: task.key }, 'run', 'dreamStarted'), false, 'run'),
            task.removed && button(t('dreamRestore'), () => act({ action: 'restore', key: task.key }, 'restore'), false, 'restore'))
            : h('p', { className: 'hint' }, t('dreamEmpty')),
          task && h('p', { id: 'dsh-memory-dream-status', className: 'hint', role: 'status' },
            [t('dreamMemories').replace('{n}', task.active), task.removed ? t('dreamTaskRemoved') : task.status === 'active' ? t('dreamTaskActive') : task.status === 'paused' ? t('dreamTaskPaused') : '',
              !task.removed && task.status === 'active' && task.next && t('dreamNext').replace('{t}', task.next),
              task.lastDreamAt ? t('dreamLast').replace('{t}', at(task.lastDreamAt)) : t('dreamNever')].filter(Boolean).join(' · '))),
        data?.pending?.length > 0 && h('section', { key: 'pending' }, h('h3', null, t('dreamPending')), data.pending.map(list => h('div', { key: list.runId }, h('strong', null, data.tasks.find(x => x.key === list.key)?.title), h(PendingList, { list, t, open, busy: !!busy, act: payload => act(payload, 'confirm') })))));
    }
    // BEGIN memory center (generated: node build-client.mjs)
    // ui/center.js
    const centerCss = `
      .am-center{box-sizing:border-box;min-width:0;color:var(--dsw-alias-label-primary);font:var(--dsw-font-s-14);line-height:1.55;overflow-wrap:anywhere}
      .am-pane{height:100%;overflow:auto;overscroll-behavior:contain;padding:0 16px 24px;scrollbar-gutter:stable}
      .am-center .am-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;justify-content:space-between;margin:14px 0}
      .am-center .am-bar label{display:flex;align-items:center;gap:8px;color:var(--dsw-alias-label-secondary)}
      .am-center .am-tabs{display:flex;flex-wrap:wrap;gap:4px;padding:10px 0;border-bottom:1px solid var(--dsw-alias-border-l2);margin-bottom:14px}
      .am-center :is(button,input,select,textarea){box-sizing:border-box;min-width:0;max-width:100%;color:inherit;font:inherit}
      .am-center button,.am-center :is(input:not([type=checkbox]),select,textarea){min-height:30px;padding:5px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-module-platform)}
      .am-center textarea{resize:vertical;width:100%}
      .am-center button,.am-center summary{cursor:pointer}
      .am-center button{font:var(--dsw-font-xxs-12);line-height:1.4}
      .am-center button:disabled{opacity:.5;cursor:default}
      .am-center .am-tabs button{border:0;background:transparent;padding:6px 9px;color:var(--dsw-alias-label-secondary);font-size:13px}
      .am-center button:enabled:hover,.am-center .am-tabs button[aria-pressed=true]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
      .am-center .am-tabs button[aria-pressed=true]{font-weight:600}
      .am-center :focus-visible,.am-launch:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
      .am-center small,.am-center .am-muted{font:var(--dsw-font-xxs-12);line-height:1.55;color:var(--dsw-alias-label-secondary)}
      .am-center [role=alert]{color:var(--dsw-alias-state-error-primary);display:flex;align-items:center;gap:8px;flex-wrap:wrap}
      .am-center fieldset{margin:0;min-width:0;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:12px}
      .am-center pre{white-space:pre-wrap;overflow-wrap:anywhere}
      .am-center article+article{border-top:1px solid var(--dsw-alias-border-l2)}
      .am-center .am-body{display:grid;gap:12px;min-width:0}
      .am-center .am-body form{border:0;padding:0}
      @media(pointer:coarse){.am-center button,.am-center select{min-height:36px}}
    `;
    function MemoryIcon({size=20}={}) {
      return h('svg',{width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.65,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},
        h('path',{d:'M12 6a3.5 3.5 0 0 0-7 .4A4.5 4.5 0 0 0 3.8 14 4 4 0 0 0 6 19a3.4 3.4 0 0 0 6-2V6Zm0 0a3.5 3.5 0 0 1 7 .4 4.5 4.5 0 0 1 1.2 7.6 4 4 0 0 1-2.2 5 3.4 3.4 0 0 1-6-2M5 6.4C5 8 6 9 7.5 9M19 6.4C19 8 18 9 16.5 9M6 19c0-2 1-3.5 3-3.5M18 19c0-2-1-3.5-3-3.5'}));
    }
    function registerCenter(ctx,t) {
      const sidebar=ctx.sidebarRight, kind='auto-memory-center', key='dsh-plugin-auto-memory';
      const header='conversation.session.header.utilities', pane='sidebar.right.pane.tab';
      function Launcher({sessionId}) {
        function open(){
          if(sidebar.mounted.getSnapshot()!==sessionId)return;
          const tab=sidebar.tabsIn(sessionId).find(item=>item.kind===kind);
          sidebar.openTab(kind,tab?{replaceTab:tab.id}:undefined);
        }
        return h(React.Fragment,null,h('style',null,`.am-launch{display:inline-grid;place-items:center;flex:none;width:28px;height:28px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}.am-launch:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}.am-launch:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary)}`),
          h('button',{type:'button',className:'am-launch',title:t('centerTitle'),'aria-label':t('centerTitle'),onClick:open},h(MemoryIcon,{size:18})));
      }
      ctx.effect(()=>ctx.sidebarRightTabs.register({id:key,kind,keepMounted:true,title:()=>t('centerTitle'),guide:[{id:'memory',order:46,title:()=>t('centerTitle'),icon:MemoryIcon}]}));
      ctx.effect(()=>ctx.slots.inject(header,()=>ctx.slots.register({name:header,id:key,order:-8,locale:id},Launcher)));
      ctx.effect(()=>ctx.slots.inject(pane,()=>ctx.slots.register({name:pane,key,locale:id},({sessionId})=>h(MemoryCenter,{key:sessionId,sessionId,t}))));
    }
    function CenterSettings({current,t}) {
      const sessionId=React.useSyncExternalStore(fn=>current.subscribe(fn),()=>current.getSnapshot().key);
      return h('div',null,h('h3',null,t('centerTitle')),sessionId?h(MemoryCenter,{sessionId,key:sessionId,t,settings:true}):h('p',{className:'hint'},t('centerSession')));
    }
    function memoryKindLabel(kind, lang, translate) {
      if(kind==='model-summary')return translate('memoSummary');
      if(kind==='explicit')return translate('memoExplicit');
      if(kind==='original')return lang==='zh'?'用户原话':'Original';
      return lang==='zh'?'整理记忆':'Curated';
    }
    function centerHintKey(page,scope,mode) {
      if(page==='library'&&scope==='system')return 'systemHint';
      if(page!=='library'||scope!=='session')return 'centerHint';
      return mode==='standard'?'memoHint':'memoInactive';
    }
    function MemoryCenter({sessionId,t,settings=false}) {
      const [page,setPage]=React.useState(settings?'policy':'library');
      const [scope,setScope]=React.useState('project');
      const [info,setInfo]=React.useState(null);
      const [revision,setRevision]=React.useState(0);
      const [failure,setFailure]=React.useState('');
      const lang=t('centerLanguage')==='en'?'en':'zh', zh=lang==='zh';
      const panels=settings?{policy:PolicyPanel,transfer:TransferPanel,evaluation:EvaluationPanel}:
        {library:LibraryPanel,feedback:FeedbackPanel,reflection:ReflectionPanel,diagnostics:DiagnosticsPanel,workspaces:WorkspacesPanel};
      const names=settings?(zh?['隐私与预算','备份与迁移','评测与试跑']:['Privacy & limits','Backups','Evaluation']):
        (zh?['记忆库','召回','学习建议','运行诊断','工作区']:['Library','Recall','Suggestions','Diagnostics','Workspace']);
      const scopes=zh?{session:t('memoScope'),project:'项目',workspace:'工作区',system:'系统'}:{session:t('memoScope'),project:'Project',workspace:'Workspace',system:'System'};
      const modes=zh?{standard:'标准',explicit:'显式维护',local:'仅本地',paused:'暂停'}:{standard:'Standard',explicit:'Explicit',local:'Local only',paused:'Paused'};
      const dirty=React.useRef(false);
      const [target,setTarget]=React.useState(null);
      function navigate(fn){
        if(dirty.current&&!window.confirm(zh?'有未保存的修改，确定放弃？':'Discard unsaved changes?'))return;
        dirty.current=false;setTarget(null);fn();
      }
      const refresh=React.useCallback(()=>{setInfo(null);setScope('project');setRevision(n=>n+1);},[]);
      const send=React.useCallback(async(feature,action,input,scope,signal)=>{
        const fail=message=>Object.assign(new Error(message),{center:true});
        const res=await fetch('/api/auto-memory/center',{method:'POST',mode:'same-origin',signal,cache:'no-store',redirect:'error',credentials:'same-origin',
          headers:{'content-type':'application/json','x-auto-memory-center':'1'},body:JSON.stringify({sessionId,scope,feature,action,input})}).catch(()=>{throw fail(t('centerNetwork'));});
        if(!res.ok){
          const key=({401:'centerLogin',403:'centerDenied',404:'centerSession',409:'centerChanged',413:'centerLarge',503:'centerStorage'})[res.status];
          throw fail(`${t(key??'centerError')} (HTTP ${res.status})`);
        }
        const data=await res.json().catch(()=>{throw fail(t('centerError'));});
        if(data?.error)throw new Error(typeof data.error==='string'?data.error:t('centerError'));
        if(feature==='policy'&&data.settings)setInfo(old=>old&&{...old,mode:data.override??data.settings.mode});
        return data;
      },[sessionId,t]);
      const call=React.useCallback(async(action,input={})=>{
        if((page==='diagnostics' && action==='get') || (page==='reflection' && action==='list')){
          const current=await send('center','open',{},'project');
          setInfo(previous=>previous && {...previous,mode:current.mode});
        }
        return send(page,action,input,scope);
      },[send,page,scope]);
      React.useEffect(()=>{
        const ctrl=new AbortController();setFailure('');
        send('center','open',{},'project',ctrl.signal).then(v=>{if(!ctrl.signal.aborted)setInfo(v);},e=>{if(!ctrl.signal.aborted)setFailure(e.message||t('centerError'));});
        return ()=>ctrl.abort();
      },[revision,send,t]);
      const fixedPages=['policy','reflection','workspaces','diagnostics'];
      const fixed=fixedPages.includes(page);
      return h('section',{className:settings?'am-center':'am-center am-pane','aria-label':t('centerTitle')},h('style',null,centerCss),
        failure?h('p',{role:'alert'},failure,h('button',{type:'button',onClick:refresh},t('retry'))):!info?h('p',{role:'status'},t('centerLoading')):h(React.Fragment,null,
          h('nav',{className:'am-tabs','aria-label':t('centerTitle')},Object.keys(panels).map((name,i)=>h('button',{key:name,type:'button','aria-pressed':name===page,onClick:()=>{if(page!==name)navigate(()=>{if(fixedPages.includes(name))setScope('project');setPage(name);});}},names[i]))),
          h('div',{className:'am-bar'},fixed?h('small',null,page==='policy'?t('centerSessionPolicy'):scopes.project):h('label',null,zh?'范围':'Scope',h('select',{value:scope,onChange:e=>navigate(()=>setScope(e.target.value))},info.scopes.map(k=>h('option',{value:k,key:k},scopes[k])))),h('small',null,modes[info.mode])),
          !settings&&h('p',{className:'am-muted'},page==='library'&&scope==='project'&&info.scopes.includes('session')&&t('memoDiscover')+' ',t(centerHintKey(page,scope,info.mode))),
          h('div',{className:'am-body'},h(panels[page],{key:`${page}:${scope}:${revision}`,call,scope,sessionId,lang,translate:t,refresh,dirty,target,inspect:row=>navigate(()=>{setTarget(row);setPage('library');})}))));
    }

    // ui/library.js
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

    // ui/workspaces.js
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

    // ui/policy.js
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

    // ui/reflection.js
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
        h('p',{className:'am-muted'},t('保留近 14 天内最近 30 批。编号仅在本批有效；仅一项评分 ≥ 0.90 时才可能生成建议。历史不另存原文。',
          'Last 30 batches within 14 days. Numbers are batch-local. Exactly one score must reach 0.90. History stores no message text.')),
        !history.length&&h('p',null,t('暂无批次记录。升级前的复核没有保存评分，无法补录。','No batches recorded. Earlier reviews did not retain scores.')),
        ...history.map(batch=>h('article',{key:batch.batchId,style:{paddingBlock:10}},
          h('small',null,new Date(batch.started).toLocaleString(),' · ',batch.automatic?t('自动','Automatic'):t('手动','Manual'),
            batch.elapsed!==null?` · ${batch.elapsed} ms`:''),
          h('div',null,h('strong',null,outcomes[batch.status]),batch.status==='reviewed'?t(` · 新增 ${batch.added} 条建议`,` · ${batch.added} new suggestions`):null,
            batch.failure&&` · ${errors[batch.failure]??t('未知错误','Unknown error')}`),
          h('small',null,t(`本批选取 ${batch.messages} 条消息，来自 ${batch.sessions} 个会话，共 ${batch.pairs.length} 对。`,
            `${batch.messages} messages from ${batch.sessions} sessions, ${batch.pairs.length} pairs selected.`)),
          batch.status==='limited'&&h('p',null,t('请检查「设置 → 工作区记忆 → 隐私与预算」。','Check Settings → Workspace memory → Privacy & limits.')),
          batch.status==='failed'&&h('p',null,t('请检查工作区记忆的 JEV 配置和网络。已发送的批次不会自动重试。','Check JEV settings and connectivity. Sent batches are not retried automatically.')),
          batch.status==='unknown'&&h('p',null,t('请刷新核对；缺少结果不代表没有建议。','Refresh to check. A missing result is not a zero score.')),
          batch.status==='reviewed'&&h('details',null,h('summary',null,t('查看配对、评分与结果','View pairs, scores and results')),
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
      const enabled=data?.since!=null;
      const categories={preference:t('重复偏好','Repeated preference'),correction:t('明确纠正','Correction'),experience:t('用户报告验证的经验','User-reported successful practice')};
      const tabs=(enabled||history)&&h('div',{className:'am-tabs'},
        h('button',{type:'button','aria-pressed':!history,disabled:busy,onClick:()=>setHistory(false)},t('待确认','Pending'),data&&` (${data.items.length})`),
        h('button',{type:'button','aria-pressed':history,disabled:busy,onClick:()=>{setHistory(true);setClearing(false);void run('list');}},t('学习历史','Review history')));
      if(history)return h('section',{'aria-busy':busy},tabs,
        h('div',{className:'am-bar'},button(t('刷新','Refresh'),'list'),busy&&h('small',{role:'status'},t('读取中…','Loading…'))),
        error?h('p',{role:'alert'},t('学习历史刷新失败：','History refresh failed: '),error):enabled?h(ReflectionHistory,{data,t,categories}):data&&h('p',null,status.disabled));
      return h('section',{'aria-busy':busy,style:{overflowWrap:'anywhere'}},
        tabs,
        h('p',null,t('仅采集开启后通过隐私检查的本项目用户短消息，最多保留 96 条、14 天。复核会把不同会话的原文发给 JEV，可能产生费用。不读取旧会话；逐条确认才写入。',
          'Only new, privacy-screened short user messages from this project are collected (up to 96 for 14 days). Review sends original text across sessions to JEV and may incur costs. No history scanning. Only approved items are saved.')),
        data&&h('strong',null,!enabled?t('采集关闭。开启后仅手动复核会发送原文，自动复核需另行授权。','Collection off. Only manual review sends text unless you separately enable automatic review.'):
          data.automatic?t('采集已开启 · 自动复核已开启','Collection on · Automatic review on'):t('采集已开启 · 仅手动复核','Collection on · Manual review only')),
        h('div',{style:row},data&&(!enabled?button(t('允许本项目采集，手动复核','Allow collection for manual review'),'configure',{enabled:true}):
            clearing?h('div',{style:row},t('清空项目的未确认信号、建议、学习历史和拒绝记录，保留已保存记忆。','Clear evidence, suggestions, review history and dismissals. Saved memories remain.'),
              button(t('确认关闭并清空','Confirm and clear'),'configure',{enabled:false}),h('button',{type:'button',onClick:()=>setClearing(false)},t('取消','Cancel'))):
            h('button',{type:'button',disabled:busy,onClick:()=>setClearing(true)},t('关闭并清空…','Disable and clear…'))),
          enabled&&button(t('复核新信号','Review new evidence'),'review'),button(t('刷新','Refresh'),'list')),
        enabled&&h('p',null,t('自动复核单独授权，不依赖 Dream。仅发送开启自动复核后采集的原文。新增 20 条、新信号来自 3 个会话或发现纠正线索时，在业务轮次结束或项目 Dream 开始时分批复核，每 12 小时最多一批。关闭自动复核不清空信号，仍可手动复核。',
          'Automatic review is independent of Dream and only sends messages collected after you enable it. At turn end or project Dream start, 20 new signals, signals from 3 sessions, or a possible correction open a review window. At most one batch per 12 hours. Turning it off keeps signals for manual review.')),
        enabled&&button(data.automatic?t('关闭自动复核','Disable automatic review'):t('允许自动发送给 JEV 复核','Allow automatic JEV review'),'configure',{automatic:!data.automatic}),
        enabled&&data.lastAutomaticAt&&h('p',null,t('上次自动复核：','Last automatic review: '),new Date(data.lastAutomaticAt).toLocaleString()),
        h('p',{role:'status'},busy?t('处理中…','Working…'):notice),error&&h('p',{role:'alert'},error),
        enabled&&h('p',null,t(`已采集 ${data.count} 条 · 待确认 ${data.items.length} 条。确认只新增，不替换旧记忆。`,`${data.count} collected · ${data.items.length} pending. Approval adds a note without replacing existing ones.`)),
        enabled&&data.items.map(item=>h('article',{key:item.token,style:{marginBlock:14}},
          h('strong',null,categories[item.kind]),
          h('p',{style:{whiteSpace:'pre-wrap'}},item.text),
          h('details',null,h('summary',null,t(`原文依据 · ${item.evidence.length} 个独立会话`,`Evidence · ${item.evidence.length} distinct sessions`)),
            item.evidence.map((ref,i)=>h('p',{key:i,style:{whiteSpace:'pre-wrap'}},new Date(ref.at).toLocaleString(),h('br'),ref.text))),
          h('div',{style:row},button(t('确认写入项目','Save to project'),'accept',{token:item.token}),button(t('拒绝','Dismiss'),'reject',{token:item.token})))));
    }

    // ui/feedback.js
    function FeedbackPanel({call, scope, lang, translate, inspect}) {
      const t = (zh, en) => lang === 'zh' ? zh : en;
      const [data, setData] = React.useState(null);
      const [error, setError] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const pending = React.useRef(false);
      const labels = {correct:t('正确','Correct'), irrelevant:t('不相关','Irrelevant'), outdated:t('已过时','Outdated'), correction:t('需纠正','Needs correction')};
      const scopeName = {project:t('项目','Project'), session:translate('memoScope'), system:t('跨项目','System'), workspace:t('工作区','Workspace')}[scope];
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
        const source = memoryKindLabel(row.kind, lang, translate);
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

    // ui/transfer.js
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

    // ui/evaluation.js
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

    // ui/diagnostics.js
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
    // END memory center
    function Page({ t, call, open, current }) {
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
        current && h(CenterSettings,{key:'CENTER',current,t}),
        initial && (initial.storage?.ready === false ? h('p', { role: 'alert' }, t(initial.storage.code)) :
          h('p', { role: 'status' }, t(initial.storage?.ready === true ? 'storageReady' : 'storageUnknown'))), h('p', null, t('intro')),
        initial ? [h(TagSettings, { key: 'TAG', initial: initial.TAG, t, call: callStage }), h(JevSettings, { key: 'JEV', initial: initial.JEV, t, call: callStage }), h(DreamSettings, { key: 'DREAM', t, call: dreamCall, open })] : error ? h('div', null,
          h('p', { role: 'alert' }, t(error)), h('button', { type: 'button', onClick: () => { setError(''); setAttempt(v => v + 1); } }, t('retry'))) : h('p', { role: 'status' }, t('loading')));
    }
    return {
      inject: ['slots', 'locale', 'inputTriggers', 'uiWorkspace', 'uiSession', 'sidebarRight', 'sidebarRightTabs'],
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
        // Opening the dream conversation is navigation only; it fails softly when the service is absent.
        const open = sessionId => { try { ctx.uiWorkspace?.openSession(sessionId); } catch { /* history stays usable */ } };
        if(ctx.sidebarRightTabs && ctx.sidebarRight)registerCenter(ctx,t);
        // Strict session slots receive binding.sessionId from uiSession's runtime
        // provider (also for embedded sessions); never consult global selection or inbox.
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({ name: 'conversation.input.dock', id: 'auto-memory.tasks', order: 60 },
          ({ sessionId }) => typeof sessionId === 'string' && sessionId ? h(TaskDock, { key: sessionId, sessionId, t }) : null));
        ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id, order: 67, label: () => t('title'), inject: () => ({ t, call: request, open, current:ctx.uiSession?.adapter.current }) }, Page));
      },
    };
  },
});
