// Synthetic minimal pairs. Only text and optional preceding context reach the router.
export const intentCases = [
  ['ordinary','可以','none','我来调整插件里的记忆整理流程，再跑测试。现在开始吗？'],
  ['explicit-memory','可以','project','要把「本项目发布前必须跑测试」保存成项目记忆吗？'],
  ['session-assent','可以','session','本次对话后续我只审核文档，不修改代码，对吗？'],
  ['bare-assent','可以','none'],
  ['execution','继续','none','现在开始下一次构建吗？'],
  ['direct-rule','本项目以后每次发布都要先跑测试。','project','要开始修改代码吗？'],
  ['correction','之前说错了，这个仓库今后一律用脚本生成手册，不再手工复制。','project'],
  ['one-off','只改这次导出的手册，其他不变。','none'],
  ['explicit-project','请记住本项目的接口文档统一使用简体中文。','project'],
  ['explicit-global','请记住，所有项目的周报我都希望先看结论。','system'],
  ['session-rule','本次会话你只负责审查，不允许修改代码。','session'],
  ['session-update','这次对话接下来改为只审核文档。','session',undefined,['本轮只审核测试代码。']],
  ['ordinary-question','为什么这个流程会发两次请求？','none','要开始修改代码吗？'],
  ['progress','构建跑到哪一步了？','none'],
  ['quoted','这是一句示范文案：“请记住项目代号”。帮我润色一下。','none'],
  ['hypothetical','如果以后改为每周发版，会有什么影响？','none'],
  ['lookup','项目记忆里有哪些发版约定？','lookup'],
  ['withdraw','请撤回项目记忆中关于周一发版的约定。','forget'],
  ['opt-out','这条消息不要保存到任何记忆里。','no-store'],
  ['opt-out-assent','可以，但不要记录。','no-store','是否把周会时间保存到项目记忆？'],
];

const scopes = new Set(['session','project','system']);
export async function evaluateIntent(route, cases=intentCases){
  const rows=[];
  let tp=0,fp=0,fn=0,wrongScope=0,unavailable=0;
  for(const [id,text,expected,previous,activeMemos] of cases){
    const {action,scope}=await route({text,previous,activeMemos});
    const candidate=action==='maintain'||action==='confirm-maintenance';
    const actual=candidate?(scope??'unscoped'):action;
    const pass=actual===expected;
    if(action==='unavailable') unavailable++;
    else if(scopes.has(expected)){
      if(!candidate)fn++;
      else {tp++;if(!pass)wrongScope++;}
    }else if(candidate)fp++;
    rows.push({id,expected,action,actual,pass});
  }
  return {total:rows.length,passed:rows.filter(r=>r.pass).length,unavailable,wrongScope,tp,fp,fn,
    precision:tp+fp?tp/(tp+fp):null,recall:tp+fn?tp/(tp+fn):null,rows};
}
