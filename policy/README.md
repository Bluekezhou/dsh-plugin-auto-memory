# 隐私和预算

先选中业务会话，再打开设置 → 工作区记忆 → 隐私与预算。仅所有者可保存；本页不随记忆库分区变化。会话覆盖持续到手动选择「跟随默认」，优先于 profile 默认值。profile 默认改为暂停并不会清除已有会话覆盖。

- `standard` 标准（默认）：维持原开关及路径，并不自动开启 Dream、反思等可选功能。
- `explicit` 显式维护：只有行首 `@memory` 触发维护；普通输入仍可触发 JEV 召回，不等于本地模式。
- `local` 仅本地：保留本地查询与会话恢复，关闭记忆模型和普通自动召回。不是整个 DSH 会话的离线保证；进入会话上下文的内容仍可能由会话模型处理。
- `paused` 暂停：不自动处理、不提供查询工具，不删除已有数据。profile 默认为 `local` 或 `paused` 时也停止 Dream 和反思。

每日以 UTC 零点为界，整个 profile 共享合计与各分类限额，两者均有余额才能预留。留空不限，0 禁止。调整策略不会重置计数。一次预留对应一个逻辑操作，不等同于网络请求、token 数、模型用量或费用；失败不退回，操作内部重试不重复计数。默认不设限。维护模型只接受已配置的提供方 ID 和模型 ID，不填密钥或 URL；两项都留空则跟随会话。这里只检查标识格式，不探测模型可用性。JEV 仍使用原设置，Dream 在专属会话切换模型。

单次 Dream 提交上限为 1–12 个操作，默认 12；不是模型请求上限。自适应触发默认关闭，只给自动 Dream 的既有门槛增加条件：首次、未完成续批、失败重试放行；否则变化计数达到活跃条数的 10%（向上取整，最多 10）或存在变化且距上次整理至少 7 天才放行。不会自行唤醒任务。

当前项目可另设每日合计上限（默认不限）。项目键只从会话工作目录派生；与全局合计、分类同时检查并原子预留。项目记账包括该项目中发生的意图、二判（另计一次）、召回、维护、项目 Dream、跨会话复核，不含系统 Dream。项目上限与当日用量保存在 system 库 `memory_project_budget`，每个项目一行，次日首次预留时重置。旧客户端未提交项目限额时保持原值。

## Host 契约

`createFeature({store,now})` 的以下接口均同步；需由调用方在各业务入口执行，并在异步任务真正读写或调用模型前复核权限。

- `mode(session)` 从可信 `session.id` 派生会话键；`mode()` 只读 profile。存储/格式异常返回 `paused`。
- `reserve(kind,project)` 在实际启动一个允许的逻辑操作前调用一次，分类 `intent | recall | maintain | dream | reflection`。超额、无效分类或存储失败返回 `false`。`remaining(kind,project)` 仅预检，不预留。两者都不代替模式判断。
- `model('maintain')` 返回 `{provider,model}` 或 `undefined`；其他分类一律 `undefined`。返回空值不代表有权发起调用。
- `dreamBudget()` 返回上限（异常 `0`）；`shouldDream(state)` 接收 `readState` 的快照，作为自动触发的附加判断（异常 `false`）。

`handle('get', {}, {session})` 返回 `{revision,settings,override,day,counts,total}`。`handle('save', {revision,settings,override}, {session})` 全量校验后原子保存；过期修订拒绝，不可修改计数。`override` 为模式或 `null`。`settings` 包含 `mode`、`limits`（五类及 `total`，非负整数或 `null`）、`models.maintain`（模型对或 `null`）、`dreamBudget`、`adaptive`。本模块只接受这两个管理动作，无代理授权工具。

数据在私有 system SQLite 的 `memory_policy`（profile 和会话 ID 哈希）与 `memory_daily`（按 UTC 日汇总，预留成功时清理超过 30 日的计数）。不记录消息、文件路径或密钥；不修改 profile 配置文件。测试：`node --test policy/policy.test.js`，使用内存 SQLite。
