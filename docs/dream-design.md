# DSH 工作区记忆 · 记忆整理（Dream）设计方案

> 状态：第一、二期已实现并随 v0.7.0 发布；与设计稿的差异和实测记录见第 13 节。
> 依据：dsh-plugin-auto-memory v0.6.8（a4cd5e8）、DSH 0.2.2-rc.5 已安装包源码（npm 安装，`~/.local/share/dsh/node_modules/@deepseek-ai/*`）。

## 1. 参照：Claude 的 Dream

| 来源 | 要点 |
| --- | --- |
| Claude Code Auto Dream（社区逆向的提示词） | 后台对记忆做反思式整理：**Orient**（读现有记忆）→ **Gather**（找漂移的旧记忆，按需窄搜转录）→ **Consolidate**（并入已有主题、相对日期改绝对日期、删除被推翻的事实）→ **Prune**（移除过时条目、解决矛盾）。结束给一段摘要，无变化也说明。 |
| 触发 | 距上次 ≥ 24 小时 **且** 期间 ≥ 5 个会话；锁防并发；失败回滚以便重试；可手动触发。 |
| Managed Agents Dreams API | 输入记忆库 + 会话，输出新库；输入不改，可审阅后采用或丢弃。 |

共识：增量写入必然积累重复、矛盾、过时条目，需要**周期性、全局视角、可回退**的整理。

## 2. 现状差距

已有：JEV 语义判定写入、带逐字引文的模型总结、按版本更新、规范化后完全相同才去重、512 条 FIFO、会话级 24 条/8 KiB 配额、需确认的撤回。

缺：

1. **无全局视角**：整理子代理只为单条请求工作，`known` 最多 64 条，只能 save/update 一条。
2. **近似重复与矛盾无法消解**；**跨范围重复**（项目里重复了系统规则、多个项目各存一份同一偏好）完全看不到。
3. **过时无判断**：FIFO 淘汰只看先后。
4. **无时间信息**：`curated_versions` 没有写入时间，相对日期无从换算。

当前数据很小（最大项目库 10 条、系统库 4 条），越早落地越便宜。

## 3. 设计原则

1. **不凭空造记忆**：只对已有记忆合并、改写、撤回；产出必须携带被处理条目**已核对过的原引文**。不从转录新增记忆（新信号见第 10 节三期，且只走既有 JEV + 确认流程）。
2. **写入不跨范围**：每次整理只改一个分区；跨范围只读参考，涉及范围迁移只给建议。
3. **全部可回退**：不物理删除，旧版本进审计表；每次整理是一个可整体撤销的 run。
4. **宿主核对，模型只提案**：工具调用即门禁，被拒以工具错误回到同一 agent 改正。
5. **可观测**：执行、调度、历史、成本都落在 DSH 已有的自动化任务页与会话里，不另造后台黑箱。
6. **隐私边界不放宽**：不读已撤回内容；一、二期不读转录。

## 4. 架构：定时任务 + 专属整理会话

```
                    ┌──────── 自动化任务页（DSH 自带）────────┐
                    │ 整理记忆 · 项目A   每周日 04:00  [立即运行] │
                    │ 整理记忆 · 系统    每周日 04:30  [暂停]     │
                    └──────────────┬───────────────────────────┘
业务会话 turn/end ──门槛满足──▶ schedule.run({id})      │ 定时兜底
                                   ▼                     ▼
                 「整理记忆 · 项目A」会话（new_once，preset auto-memory-dreamer，cwd = 项目目录）
                   收到 source.kind = 'schedule' 的指令 → agent/pre-step 轻门槛
                   dream_status → read_memory … → dream_apply（门禁、单事务落库）→ 摘要
```

### 4.1 每个分区一条任务

插件通过 `ctx.get('schedule').create(...)`（Host 级任务，不传 actorSessionId）为每个分区建一条：

```json
{ "title": "整理记忆 · <工作区标题>",
  "prompt": "执行一次记忆整理（Dream）。范围：project。",
  "timing": { "kind": "weekly", "weekly": { "weekdays": [7], "time": "04:00", "time_zone": "<本机时区>" } },
  "target": { "kind": "new_once", "create": { "cwd": "<项目目录>", "agentPreset": "auto-memory-dreamer" } } }
```

- **项目**：每个有 ≥ 2 条活跃记忆的项目一条，cwd 取该项目的创建目录（从 `workspaceRegistry` 按分区键反查）。
- **系统**：一条，cwd 用 Host 项目目录（省略 `create.cwd`），prompt 写明 `范围：system`。
- **会话分区**不建任务（≤ 24 条且随会话结束），后续可在整理会话里用对话方式手动整理。
- 任务 id 与分区键的对应关系存在插件 credentials 记录 `payload.DREAM.tasks`，避免重复建任务；任务被用户在页面删除时（`schedule/changed` 后核对）不自动重建，直到在设置页重新开启。

### 4.2 触发：事件驱动为主，定时兜底

| 触发 | 条件 | 动作 |
| --- | --- | --- |
| **事件驱动（主）** | 业务会话（顶层、非整理会话）`turn/end` 时，对其项目分区和系统分区分别检查：距 `last_dream_at` ≥ 24h、期间新建顶层业务会话 ≥ 5、期间有记忆变更、活跃 ≥ 2 条；同分区 10 分钟内只扫一次 | 调 `schedule.run({id})`；返回 `schedule_execution_pending` 说明已在跑，忽略 |
| **定时兜底** | 每周一次（默认周日 04:00） | 照常投递；只受轻门槛约束 |
| **手动** | 自动化任务页「立即运行」，或直接在整理会话里说「整理一下」 | 照常投递；只受轻门槛约束 |

**轻门槛**（在整理会话的 `agent/pre-step` 判断，所有投递都适用）：自上次整理后分区**有变更**，或存在未完成的回填/上次失败需重试。不满足时返回 `{kind:'reject'}`——本轮直接以 `blocked` 结束、**不调用模型**；由于被拒的提醒不进入会话历史，插件同时在该会话发一张卡片说明跳过原因：「未到整理条件：上次整理后没有记忆变化（上次 2026-12-01 04:00）」。手动在会话里输入的普通用户消息不受轻门槛约束。

> **第 0 期运行时验证（2026-12-09，DSH 0.2.2-rc.5，临时插件 dsh-plugin-dream-probe）**
>
> | 项 | 结果 |
> | --- | --- |
> | 插件建 Host 任务 | ✅ `ctx.inject(['schedule'])` 内 `schedule.create` 成功；`new_once` 带 `cwd` + `agentPreset`，首次投递时创建顶层会话（`origin` 空、depth 0、preset 正确），标题自动取任务名。时间须写 `HH:mm:ss`。 |
> | 事件驱动 `run()` | ✅ 立即投递。**同一任务两次投递至少间隔 60 秒**（`MIN_DELIVERY_INTERVAL_MS`），间隔内返回 `schedule_execution_pending`；事件驱动按此忽略即可。 |
> | 暂停的任务立即运行 | ✅ 投递成功，任务仍为 `paused`。 |
> | 轻门槛 `reject` | ✅ 本轮 `turn/end` 为 `blocked`，无 `step/start`、无模型请求。**被拒的提醒消息从收件箱移除且不写入会话历史**——会话里看不到这次投递，因此跳过原因必须由插件另行展示（卡片或 append 一条说明）。 |
> | 工具隔离 | ✅ 主条目在 `agent/created` 中 `restrict({allow:[]})` + `register` + `guard` 后，模型请求里只有插件工具；Host 级提示片段（如 sudo、present 说明）仍会进入系统提示，无害。 |
> | 模型 | 未指定时使用 DSH 默认模型（本次 fluxa / claude-opus-5-5）。 |
> | **新发现** | 任务被编辑（暂停、改时间等）时，schedule 会向目标会话的收件箱插入一条 `[SCHEDULE CHANGE]` 通知（`source.kind` 同为 `schedule`），它会在下一次投递时一并进入模型。轻门槛与指令识别须按正文前缀区分 `[SCHEDULE REMINDER]` 与 `[SCHEDULE CHANGE]`，后者不触发整理。 |
> | 被拒轮次的界面显示 | 显示为一条「已完成，用时 1 秒」，没有消息内容，也看不出被跳过——与「blocked」实际语义不符。确认了：跳过原因必须由插件写入会话（第 4.2 节）。 |
> | 清理 | 探针任务已删除；临时插件已卸载、目录已删除（预设定义随下次 DSH 重启消失）；探针会话已归档（registry 中归属 dsh-plugins 工作区，确认 `new_once` 的 `cwd` 会让会话加入对应工作区）。 |

**统计口径**：「新建会话」来自 `sessionPersistence.list()`，过滤 `origin === undefined && !delegationDepth && header.agentPreset !== 'auto-memory-dreamer' && header.createdAt > last_dream_at`；项目分区再按 `realpath(header.cwd)` 哈希等于分区键。列表结果进程内缓存 10 分钟。

### 4.3 整理会话的隔离

- `header.agentPreset === 'auto-memory-dreamer'` 的会话：不计入新会话数；`index.js` 的记忆判定、取证、召回、压缩恢复全部跳过（`scopeKeys` 前置判断）。
- 预设只保留记忆工具：`restrict({allow:[]})` 后注册 `dream_status`、`read_memory`、`dream_apply`、`dream_confirm`、`dream_undo`，并用 guard 拒绝其他工具，沿用 `memory-tools.js` 的做法。
- 工具定义与门禁放在**主条目**侧，在 `agent/created` 中按 `header.agentPreset` 挂到该 agent 的 tools 上（同 `installGate`），这样 HMR 可替换；`memory-tools.js` 只需在白名单里加工具名（改动需重启 DSH 一次）。
- 模型：预设默认模型 / DSH 默认模型；设置页可指定。不借用业务会话的模型。
- 已知代价：侧边栏多出若干「整理记忆」会话；活跃任务指向的会话**不能直接归档**（schedule 的归档准入），需先在任务页暂停或删除任务。

### 4.4 并发与租约

每个分区库新建：

```sql
CREATE TABLE IF NOT EXISTS dream_state (id INTEGER PRIMARY KEY CHECK (id = 1),
  last_dream_at INTEGER, retry_after INTEGER, changes_since INTEGER NOT NULL DEFAULT 0,
  lease_owner TEXT, lease_until INTEGER);
```

- `dream_status` 调用时在 `BEGIN IMMEDIATE` 内取租约（`lease_until < now` 才可取，租期 10 分钟，每次工具调用续期），`dream_apply` 落库前校验 `lease_owner`。SQLite 锁跨进程有效，进程崩溃后租约过期自动可抢。
- `changes_since` 在 `applyCurated`、撤回、Dream 落库的写事务里递增。
- 失败不更新 `last_dream_at`，写 `retry_after = now + 6h`，事件驱动在此之前不再触发。

## 5. 整理流程（会话内可见）

### 5.1 `dream_status`（Orient）

返回：分区与范围、`now`、门槛状态（上次整理时间、新会话数、变更数）、全部活跃条目（`id/version/kind/recordedAt/text/tags/sourceCount`，≤ 200 条，超出分批）、`limits`、`maxOperations`（12）。

**跨范围只读参考**：整理项目分区时附带系统分区条目（标记 `readonly: true`）；整理系统分区时附带「在 ≥ 2 个项目中规范化文本相近」的项目条目摘要（只给文本与出现的项目数，不给项目路径）。

### 5.2 `read_memory({id})`（Gather）

返回该条全部版本（text、tags、recordedAt）与当前版本引文（`q1…q4`：`kind`、`quote`、`recordedAt`）。预算 24 次/run。

### 5.3 `dream_apply({summary, operations})`（Consolidate / Prune）

| 操作 | 含义 | 落库 |
| --- | --- | --- |
| `merge` | 2–6 条同一主题的记忆并为一条；矛盾时以较新者为准 | 新建模型总结（新 id，v1），引文复制自被合并条目（≤ 4 条，保留原 sessionId/seq/sha256/quote）；原条目写入 `forget_history`（`retired_by = dream:<runId>`）并移出投影 |
| `rewrite` | 相对时间改绝对日期、压缩表述、规范标签；不改含义 | `applyCurated` 的 `update`（版本 +1），引文沿用 |
| `retire` | `duplicate`（被另一条覆盖，可指向只读的系统条目）、`superseded`（被更新的约定推翻，`by` 必填）、`stale`（明确只在过去有效） | 同既有撤回 |
| `suggest` | 范围调整建议，如「这条项目记忆应为系统级」「三个项目都有同一偏好」 | 不落库，只记录在 run 中并出确认卡（见 6.2） |

**门禁校验**（`dream-proposal.js`，被拒时作为工具错误返回，最多纠正 3 次）：

- 结构：字段白名单；`operations` ≤ 12；每个目标 id 全清单最多出现一次；版本等于快照。
- 文本：复用 `noteIssue`（4–480 字、无命令/凭据/私密文件）；标签同既有规则。
- `merge`：≥ 2 个可写目标；引文只能取自被合并条目且至少覆盖 2 个不同目标；结果不得与其他活跃条目或任何已撤回文本规范化相同（防复活）。
- `rewrite`：目标须为模型总结；文本须有变化；`absolute-date` 须包含明确日期，且目标 `recordedAt` 已知。
- `retire superseded`：`by` 为活跃条目、不在本清单被撤回、`recordedAt` 晚于目标。
- 「用户原话」条目：只能作为 `merge` 目标或 `retire duplicate`。只读条目不能作为任何操作的目标。
- 会话分区落库后仍须满足 24 条 / 8 KiB。

**落库方式按范围区分**（设置页可改，见第 7 节）：

| 范围 | 默认 | `dream_apply` 的行为 |
| --- | --- | --- |
| 项目 | 直接生效 | 校验通过即落库，可撤销 |
| 系统 | 先确认 | 校验通过后存为待确认清单（`dream_runs.status = 'pending'`），不改 `notes`；确认流程见 6.3 |
| `suggest`（范围调整） | 始终确认 | 只记录在 run 中，进入待确认清单 |

**直接生效时**：单个写事务；逐条乐观版本检查，期间被改过的目标只丢弃相关操作，其余照常；结果逐条返回（`applied` / `dropped: changed`），模型据此写摘要。待确认时返回 `pending`，模型摘要须写明「等待确认」。

```sql
CREATE TABLE IF NOT EXISTS dream_runs (id TEXT PRIMARY KEY, trigger TEXT NOT NULL,
  session_id TEXT NOT NULL, message_id TEXT, started_at INTEGER NOT NULL, finished_at INTEGER,
  status TEXT NOT NULL, provider TEXT, model TEXT, summary TEXT,
  operations TEXT NOT NULL DEFAULT '[]', undone_at INTEGER);
```

成功后 `last_dream_at = now`、`changes_since = 0`、释放租约。没有调用 `dream_apply` 就结束本轮时，视为「无变化」，同样更新 `last_dream_at` 并释放租约（`agent/turn-stopping` 处理）。

### 5.4 记录时间

- `curated_versions` 新增 `created_at INTEGER`（`ALTER TABLE ADD COLUMN`），今后每次写入填当前时间。
- 旧版本回填：第一条引文的 `sessionId + seq` → `sessionPersistence.open(id,'read')` 读该事件 `time`；会话已不存在用 `header.createdAt`；仍未知则为 `null`，模型不得据此换算日期。回填在 `dream_status` 首次调用时进行。

## 6. 可观测性

### 6.1 对照表

| 要看的 | 位置 |
| --- | --- |
| 有哪些整理任务、下次运行时间、暂停/恢复、改周期、删除、立即运行 | 自动化任务页（DSH 自带） |
| 每次投递时间与目标会话 | 任务投递记录（DSH 自带，默认 30 天 / 200 条） |
| 读了哪些记忆、提交了哪些操作、哪些被门禁退回及原因、落库结果、摘要 | 整理会话的工具调用与回复 |
| 被轻门槛跳过的原因 | 整理会话中的插件卡片 + journal |
| 模型与花费 | 会话本身；`dsh-plugin-chat-reply-metrics` 按模型统计 |
| 全部整理记录（跨分区）与撤销入口 | 设置页「记忆整理」区块（读 `dream_runs`） |
| 运维诊断 | journal `[memory-intent]` `stage:'dream'`：`outcome`（skipped/committed/no-change/failed/undone）、`trigger`（event/schedule/manual）、`scope`、`gate`、`elapsedMs/steps/calls/rejections`、操作计数、`dropped`；不记正文与会话 ID。`intent-report.js` 增加 `dream` 汇总 |

### 6.2 撤销与建议

- **撤销**：在整理会话里调用 `dream_undo({runId})`（用户说「撤销刚才的整理」即可），或在设置页点撤销。7 天内有效；逐项检查自整理后是否被再次修改，被改过的不撤销并说明。恢复方式：从 `forget_history` 取回原 `note_key` 与版本重新写入 `notes`/`curated_heads` 并删除对应历史行（绕过 `forget_replay` 触发器）；撤回 merge 新条目；`rewrite` 回退为内容等于旧版的新版本。
- **业务会话提示（可选）**：整理有变化时，在对应项目下一个活跃业务会话的输入框上方显示一次「项目记忆已整理：合并 2、改写 1、撤回 1 · 查看」，点击跳到整理会话；8 秒自动收起。
- **范围建议**：`suggest` 并入待确认清单，确认流程见 6.3。

### 6.3 系统范围的确认

系统记忆对所有项目生效，误改影响面最大，因此系统分区的整理结果与所有范围建议默认先进入**待确认清单**，确认后才写入。

**待确认清单**

- 每个 run 产出至多一份；同一时间只保留一份系统清单。新整理产生新清单时，旧清单作废，未处理项在新一轮中重新评估。
- 有效期 7 天；过期视为放弃，什么都不改，下次整理若问题仍在会重新提出。
- 每项含：操作类型、原文 → 新文、理由、涉及的范围与项目数。

**三个确认入口（同一份清单）**

1. **业务会话输入框上方（主入口）**：用户在任意项目业务会话发消息时，复用 `memory-delivery.js` 任务卡显示「系统记忆整理有 N 项待确认 · 查看」。展开后逐条显示原文 → 新文与理由，可勾选；按钮「应用所选」「全部放弃」「稍后」。「稍后」24 小时后再提醒。仅在用户主动发消息的业务会话出现，整理会话内与后台不提醒。
2. **飞书**（已加载飞书会话插件并绑定时）：一张汇总卡，按钮只有「全部应用」「全部放弃」「在网页查看」，不在飞书逐条勾选。
3. **设置页「记忆整理 → 待确认」**：不依赖会话，随时处理；同时列出已过期和已处理的清单。

整理会话中同样展示清单，用户可直接用对话确认（如「第 2 条不要，其余应用」），由 `dream_confirm({runId, accept:[…], reject:[…]})` 工具执行。

**确认时的落库**

- **系统分区的 merge / rewrite / retire**：确认时逐条做乐观版本检查，自整理后被改过的跳过并告知；其余单事务写入；与直接生效一样 7 天内可撤销。
- **升为系统记忆（`suggest: promote`）**：先在系统分区写入新的模型总结（引文复制自源条目），再逐个撤回各项目中的副本。跨库不是原子操作：系统写入失败则整项不做；某项目撤回失败只会多留一份重复，回执写明哪个项目未撤回，下次整理再处理。
- **被拒绝的项**：在 `dream_suppressions`（系统分区）记录规范化指纹，30 天内不再提出相同建议。

```sql
CREATE TABLE IF NOT EXISTS dream_suppressions (fingerprint TEXT PRIMARY KEY, until INTEGER NOT NULL);
```

- journal `stage:'dream'` 增加 `outcome: 'pending' | 'confirmed' | 'partially-confirmed' | 'discarded' | 'expired'` 与 `channel`（web/feishu/settings/session）。

## 7. 设置

「工作区记忆」设置页新增「记忆整理」区块，配置写入 credentials 记录的 `payload.DREAM`：

- 自动整理开关（默认开）：开启时为符合条件的分区建任务；关闭时暂停全部整理任务（不删除）。
- 事件触发门槛：最少间隔小时（默认 24，6–168）、最少新会话数（默认 5，1–50）。
- 兜底周期：每周 / 每天 / 关闭。
- 整理模型：跟随默认 / 指定 provider+model。
- 生效方式：项目范围「直接生效」（默认）/「先确认」；系统范围「先确认」（默认）/「直接生效」。范围调整建议始终需要确认，不提供开关。
- 待确认：当前系统待确认清单，逐条应用或放弃（见 6.3）。
- 整理记录：最近 20 次，展开明细，撤销。

## 8. 成本

事件驱动每分区每天至多一次，兜底每周一次且无变化时被轻门槛拦下（不调模型）。一次整理通常 3–8 次模型调用（`dream_status` 一次拿全量，按需读几条，提交一次）。

## 9. 数据与隐私

- 整理会话的转录会保留记忆原文；之后撤回某条记忆不会擦除该会话中已有文字（与 README「撤回不是擦除已进入聊天的文字」一致）。
- 系统整理时会把跨项目相近条目的文本发给整理模型；设置页单独说明，可关闭该参考（默认开）。

## 10. 分期实施

| 期 | 内容 | 主要文件 |
| --- | --- | --- |
| **0：运行时验证** | 用最小实现确认：插件建 Host 任务（`new_once` + cwd + preset）、`run()` 唤醒、整理会话里 pre-step `reject` 的显示与不计费、整理会话工具挂载与隔离 | `dream.js` 原型 |
| **一：整理核心** | schema 迁移与回填；`auto-memory-dreamer` 预设；五个工具与门禁；落库、待确认清单（含跨库升级）、撤销；整理会话隔离；轻门槛；journal；测试 | 新增 `dream.js`、`dream-tools.js`、`dream-proposal.js`、`dream-store.js`；改 `cordis.patch.yml`、`memory-tools.js`（白名单）、`curated-store.js`、`retire.js`、`index.js`、`scopes.js` |
| **二：任务与触发** | 任务创建/对账；事件驱动门槛、节流、退避；设置页区块（生效方式、待确认、整理记录）；业务会话待确认提醒与飞书汇总卡；`intent-report.js` | `dream.js`、`settings.js`、`client.js`、`intent-report.js`、`README.md` |
| **三（可选）：漂移与新信号** | `dream_status` 之外增加 `search_sessions`：按需窄搜本项目近期业务会话（跳过 no-store 边界后与已归档会话），矛盾 → `rewrite/retire`；未保存的长期约定 → 只出「是否保存」卡，复用 JEV 判定与取证 | `dream-tools.js`、`session-reader.js` |

一、二期作为一批新功能发布，升 minor（0.7.0），发版说明注明需重启 DSH 一次（`memory-tools.js` 白名单）。

## 11. 测试

- 单元：门禁各检查点（重复目标、跨目标引文、复活已撤回、`by` 时序、原话与只读限制、配额）；租约获取/续期/过期抢占；门槛计算；`created_at` 迁移与回填；撤销各分支；待确认清单的替换、过期、部分确认、30 天抑制；升级为系统记忆时项目撤回失败的回执。
- 集成：假模型跑完整 run（合并 + 改写 + 撤回 + 建议）→ 召回变化 → 撤销恢复；Dream 期间 `@memory` 改同一条 → 该操作被丢弃；两连接抢租约；整理会话不触发记忆判定/召回、不计入会话数；轻门槛 reject 不产生模型请求。
- 回归：现有 `npm test` 全绿；重启后加载日志版本核对。

## 12. 风险与对策

| 风险 | 对策 |
| --- | --- |
| 合并改变原意或引入新事实 | 引文只取被合并条目已核对原文；单条 480 字；会话里逐条可见；7 天撤销 |
| 误删仍需要的规则 | 不物理删除；`stale` 限明确时效；`superseded` 须指向更新条目；撤销 |
| 并发写同一条 | 分区租约 + 逐条乐观版本检查 |
| 后台花费 | 双门槛 + 变更门槛 + 节流 + 失败退避；轻门槛 reject 不调模型；可关闭 |
| 整理会话占侧边栏、不能直接归档 | 每分区仅一个；说明先暂停任务再归档 |
| 任务服务或创建提供方未就绪 | `ctx.inject(['schedule'])` 延迟启用；不可用时设置页显示原因，记忆其他功能不受影响 |

## 13. 第一期实现记录（与上文的差异）

| 项 | 实现 |
| --- | --- |
| 模块 | `dream-store.js`（表结构、快照、租约、落库、撤销、待确认）、`dream-proposal.js`（`dream_apply` 校验与提示）、`dream.js`（工具注册、轻门槛、轮次结束、跨库升级、日期回填）；`scopes.js` 增加 `DREAM_PRESET`、`isDreamSession`、`projectKey`，`scopeKeys` 与取证/召回的主会话判断排除整理会话 |
| 预设 | `cordis.patch.yml` 新增 `auto-memory-dreamer`（persona + native executor）。工具与 guard 由主条目在 `agent/created` 时挂到该 agent，**未改动 `memory-tools.js`**，因此除新增预设需要重启一次外，后续修改可热重载 |
| 工具参数 | `targets` 只传记忆 id，版本由宿主按 `dream_status` 快照绑定；引文写作 `{note, quote: "q1"}`；只读参考的 id 带前缀（项目整理中的系统记忆 `sys:m_…`，系统整理中的项目记忆 `p<n>:m_…`）。`dream_confirm` 参数为 `accept` / `decline` 序号数组 |
| 用户原话条目 | 第一期只允许 `retire duplicate`（没有已核对的引文，不能作为合并来源） |
| 系统整理的跨项目参考 | 给出其他项目的全部模型总结（最近 200 条、带工作区标题），由模型判断共同偏好；不做本地相似度预筛 |
| 生效方式 | 第一期固定：项目直接生效，系统与升级先确认（第 7 节的切换开关在第二期设置页提供） |
| 整理会话的识别（实测修正） | 会话头只记录**创建时**的预设；在空白会话上于界面选择预设，只会追加 `agent-preset/selected` 事件并把该 agent 原地重组（`agentPresets.select` → `recompose`），**不会重新触发 `agent/created`**。因此以 `agentPresets.presetForSession()`（回落到会话头）为准：主条目在 `agent/created`、选择事件和每个会话对象的首个事件上同步标记（`scopes.js` 的 `markDreamSession`），并在同一时刻把整理工具挂到该 agent 自己的作用域；切到别的预设或插件卸载时撤下。`installDream` 先于 `registerMemory` 注册，保证其他监听器判断会话之前标记已就位。预设层另加 `dream-tools.js`（`restrict({allow:[]})`）屏蔽全部继承工具，即使主条目未及时挂载，整理会话也拿不到 sudo 等宿主工具 |
| 热重载的边界（实测） | HMR 的规则：被改动的模块，若其引用方一路连到「不在 Loader 条目下运行」的插件，就保持旧版不动（pending）。整理子代理预设里的 `memory-tools.js` 正是这种插件，它引用 `evidence.js`，后者引用 `scopes.js`。所以改 `scopes.js` 后直接停用→启用主插件，主条目导入失败（缺少新导出），插件停摆约 3 分钟；先停用预设条目 `preset-auto-memory-organizer`，主条目在下一次重组时导入成功，再启用该预设即恢复，无需重启。今后凡改到这三个模块都按此顺序操作 |
| 确认与撤销的授权 | 对话中的 `dream_confirm` / `dream_undo` 只在**本轮含有用户在该整理会话亲手输入的消息**（`source.kind === 'user'` 且无 `principal`）时可用；定时提醒、`[SCHEDULE CHANGE]` 通知、其他会话转来的消息（`source.kind === 'session-link'`）一律拒绝。原因：`schedule` 的 `session` 目标可向任何未归档的顶层会话投递任意提示词，若不设此门，系统范围的「先确认」可被其他会话的 Agent 绕过。设置页、网页卡片与飞书卡片将直接调用宿主侧的 `confirm()` / `undo()`，不经过模型 |
| 只能提交一次 | 每次整理（run）只接受一次成功的 `dream_apply`；被拒 3 次后第 4 次失败即结束本次整理并记 `failed` |
| 变化计数 | 每个库在写事务中安装 `notes` 的插入/删除触发器累加 `changes_since`；首次安装时以现有条数为初值，使从未整理过的库可通过门槛 |
| 跳过说明 | 轻门槛拒绝时，向整理会话 `append` 一条 `source.kind='auto-memory', form='dream-skip'` 的消息写明原因（与压缩恢复同一机制），待第二期在真实会话中核对显示效果 |
| 日志 | 独立前缀 `[memory-dream]`，不进入 `[memory-intent]` 的白名单记录；`intent-report.js` 汇总留到第二期 |
| 真实模型实测（2026-12-10） | 临时项目里放 7 条测试记忆，用户在界面新建会话、选预设、发一句「整理记忆」（会话模型 glm-5.4）。结果：模型请求里只有 5 个整理工具；`dream_status` → 7 次 `read_memory` → `dream_apply`，3 条无写入时间的记忆从原会话事件补回了日期；「昨天」按记录日期换算成 2026-12-08；与系统记忆重复的条目、被新约定取代的旧条目均被撤回。实测暴露两处并已修正：① 两条记忆引用同一句原话时合并被丢（存储拒绝重复来源）→ 合并前按行去重；② 合并结果与其中一条原文相同时，原先仍新建一条并把日期变成当天 → 现在保留那条记忆及其日期，只撤回其余；真正新建的合并条目继承各来源中最晚的日期。另给工具结果加了被丢操作的解释。两次整理的撤销由宿主侧脚本执行，7 条全部恢复原样。尚未经真实模型验证：对话中的确认/撤销、定时触发、系统范围 |
| 第二期实现（与上文的差异） | **自动整理默认关闭**：开启会花模型额度并直接改项目记忆，且第一次开启后每个范围会在下一次对话结束时立刻整理，所以改为由用户在设置页开启（设计稿写的是默认开）。任务只给「活跃记忆 ≥ 2 条」的范围建立；门槛检查在业务会话 `turn/end`（`completed`）时做，每个范围 10 分钟一次，会话列表缓存 10 分钟；「新会话数」统计创建时间晚于上次整理的顶层会话，排除整理会话、子代理和已归档会话。任务、设置和任务登记都放在原有凭据记录的 `payload.DREAM`（`dream-settings.js`），`settings.js` 只增加读写入口。**飞书只有文字**：飞书插件对外只提供 `feishuOwnerMessenger.sendOwnerText`，没有卡片按钮接口，所以系统有待确认项时只发一条文字提醒（设计稿里的「全部应用 / 全部放弃」按钮没有做），确认在网页或整理会话完成。**没有做整理模型的设置项**：整理会话的模型可在该会话里切换并保留。设置页与业务会话的卡片走插件自有的 owner-only 路由 `/api/auto-memory/dream`（与现有任务路由同一套校验），没有用 `ctx.remote.commands`；确认与撤销是用户专属操作，模型没有对应入口，对话内的 `dream_confirm` / `dream_undo` 另受「本轮须有用户本人消息」限制 |
| 第二期模块 | `dream-settings.js`（默认值、校验）、`dream-schedule.js`（任务登记与对账、事件触发、`triggerGate`）、`dream-web.js`（路由：设置快照、会话卡片数据、配置/确认/撤销/已读/稍后/立即整理/恢复任务）、`client.js`（设置页「记忆整理」区块、`conversation.input.dock` 上的待确认与结果卡）、`intent-report.js`（`dream` 汇总） |
| 测试 | `dream.test.js`（14 项另含 1 个子测试：合并/改写/撤回与撤销、期间变化只丢弃该项、多次退回失败与重试退避、轻门槛、租约互斥、系统确认与拒绝抑制、跨库升级及撤销、工具隔离、日期回填）、`dream-proposal.test.js`（4 项校验分支）；全量 272 项通过 |
