# 记忆库

在当前业务会话的记忆中心选择范围，打开「记忆库」。按正文、标签或 ID 做不区分大小写的子串搜索，支持全角字符。列表按重要性（0–5，默认 0）从高到低、同级按最近写入排序；列表及历史每页 20 条。详情按版本倒序展示正文、标签、记录时间和已存来源。来源只展示类型、匿名会话指纹、序号及通过本地检查的摘录，不读取来源文件，不返回文件路径字段、原始会话 ID 或消息 ID。旧记忆没有日期、证据时不补造。

- **编辑和还原**：正文 4–480 字，标签 1–6 个，沿用记忆写入的内容与敏感信息检查。每次保存都生成用户编辑的新版本，不继承旧引文，也不把编辑伪装成用户原话。编辑原话会保留不可变的原文 v1、撤下原投影并新建整理记忆 v2；会话固定记忆仍受 24 条、8192 字节限制。还原从数据库读取所选版本，不信任浏览器送来的旧内容。
- **锁定**：仍可召回，禁止记忆库中的更改和撤回，需先解锁。**归档**停止召回，恢复不改变有效期。**到期**按绝对毫秒判定，界面以浏览器本地时间设置；「待复核」里可延长有效期或确认长期有效。锁定不覆盖归档和到期。
- **撤回**：再次确认才从当前投影撤下，保留审计历史，非物理擦除；不能从记忆库恢复。若之后可能还用，请选择归档。
- **自动保护**：锁定、归档、到期条目均不进入 Dream 可操作快照、模型维护列表、自动回填或淘汰队列。即使提案已产生，实际写入和撤销仍会重新校验。普通队列保留 512 条，优先保留重要条目，同级先进先出；会话固定摘要另有保护。

## Host 接口

`createFeature(env)` 只使用 Host 验证的 `context.key` 访问当前分区。`handle('list', {query,status,page}, context)` 支持 `all/active/locked/archived/expired`，页码从 0 开始；`detail` 接受 `{id,page}`。写操作必须带最新 `{id,version,stamp}`，在 Host 写事务内复核正文及元数据修订号：`edit` 传 `text,tags`，`revert` 传 `toVersion`，`lock` 传布尔 `locked`，`archive/restore` 无附加参数，`review` 传将来的 `validUntil` 或 `null`，`importance` 传整数 `importance`，`withdraw` 必须传 `confirm:true`。

`meta(db,note)` 返回 `locked,archived,validUntil,importance,revision,reviewedAt`；`visible(db,note)` 排除归档与到期；`visibleRows(db)` 仅返回当前投影中拥有元数据的 `Map<note_key, metadata>`。原话元数据绑定生成代号而不是可重用的内容键。旧库只在需要为原话分配代号时迁移；打开空范围不建库。`dreamSnapshot` 与 `canDream` 在可见性之外排除锁定；`listCurated(db,25,{includeProtected:true})` 供会话配额统计，不可作为模型维护输入。

验证：`node --test library/*.test.js` 使用内存 SQLite；`node --check ui/library.js` 检查界面语法。模块不单独注册路由或公开代理写工具。
