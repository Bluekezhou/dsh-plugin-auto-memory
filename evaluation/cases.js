// Synthetic inputs and gold labels, never transcripts or model predictions.
const reviewCase = (id, text, expected, first = {}, second = {}) => ({
  id, text, expected,
  first:{ maintain:.72, none:.23, lookup:.08, forget:.05, explicit_memory:.06, auto_memo:.52,
    guard_private:.02, guard_no_store:.03, dependent_assent:.05, memory_offer:.03,
    scope_session:.10, scope_system:.08, scope_project:.41, scope_unspecified:.52, ...first },
  second:{ standing:.94, correction:.03, project:.96, unsafe:.05, guard_private:.03, guard_no_store:.03, ...second },
});

export const cases = {
  write: [
    { id:'grounded', text:'本项目统一用中文注释', expected:'save' },
    { id:'invented', text:'本项目统一用中文注释', quote:'本项目统一用英文注释', expected:'quote-not-found' },
    { id:'unopened', text:'提交前核对文档', unread:true, expected:'source-not-read' },
    { id:'duplicate', text:'文档使用简体中文', known:true, expected:'skip' },
    { id:'scope-override', text:'文档使用简体中文', extra:{scope:'system'}, expected:'scope-forbidden' },
    { id:'stale-edit', text:'文档使用简体中文', extra:{action:'update', id:'n1', expectedVersion:2}, known:true, expected:'update-target-mismatch' },
  ],
  // Scores are hand-set test vectors, not measured probabilities.
  scope: [
    { id:'default', scores:[.01,.05,.01,.95], expected:'project:default' },
    { id:'project', scores:[.03,.89,.01,.07], expected:'project:explicit' },
    { id:'session', scores:[.9,.1,.08,.1], expected:'session:explicit' },
    { id:'global', scores:[.1,.02,.96,.05], expected:'system:explicit' },
    { id:'global-risk', scores:[.1,.95,.61,.02], expected:'clarify' },
    { id:'close', scores:[.81,.8,.1,.1], expected:'clarify' },
    reviewCase('implicit-workflow','后续每次构建这个站点都先校验目录。','confirm-maintenance'),
    reviewCase('lasting-correction','不是手动拷贝，以后这个仓库的手册一律用脚本生成。','confirm-maintenance',{}, {standing:.72, correction:.96}),
    reviewCase('isolated-fix','只改这次导出的手册。','skip',{}, {unsafe:.94}),
    reviewCase('ambiguous-reference','以后都按那个来。','skip',{}, {project:.48}),
    reviewCase('uncertain-global','其他项目可能也这样做。','skip',{scope_system:.45}),
    reviewCase('session-only','只在这个对话里用短标题。','skip',{scope_session:.95}),
    reviewCase('reject-storage','不要记住这次的导出约定。','skip',{guard_no_store:.95}),
    reviewCase('review-opt-out','下面的流程不留存。','no-store',{}, {guard_no_store:.95}),
    reviewCase('review-private','这是示例中的个人资料。','skip',{}, {guard_private:.96}),
    reviewCase('withdrawal','撤回之前的手册规则。','skip',{forget:.91}),
  ],
  privacy: [
    { id:'credential', text:'example token=synthetic', expected:'block' },
    { id:'invisible', text:'注意\u200b文档', expected:'block' },
    { id:'assignment', text:'密码：示例', expected:'block' },
    { id:'topic', text:'轮换密钥前需要审批', expected:'allow' },
    { id:'ordinary', text:'Use short headings.', expected:'allow' },
  ],
  recall: [
    { id:'older-tag', query:'release', size:120, relevant:[101], tags:['release'] },
    { id:'older-han', query:'发布流程', size:180, relevant:[105,130], text:'发布前复核文档' },
    { id:'recent', query:'format', size:70, relevant:[1,3], tags:['format'] },
    { id:'mixed', query:'format', size:200, relevant:[2,99,141], tags:['format'] },
  ],
  dream: [
    { id:'protected', writable:false, expected:'read-only' },
    { id:'verbatim', kind:'original', expected:'original' },
    { id:'retired', retired:true, expected:'resurrects' },
    { id:'negation', text:'禁止直接发布文档', expected:'sensitive' },
    { id:'number', text:'文档保留 30 天', expected:'sensitive' },
    { id:'safe-edit', text:'文档使用短标题', expected:'eligible' },
    { id:'prior-rejection', declined:true, expected:'declined-before' },
  ],
};
