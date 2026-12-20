# 当前进度（3.2.0-beta.4）

[开发方案](./3.2.0-beta.4-plan.md) · [架构决策](./decisions.md) · [全局规范](./README.md)

**本版开发与本地验收完成**。包版本和徽章已更新至 3.2.0-beta.4。B4-01 入口「备份」、B4-02 模块备份、B4-03 节点卡和 B4-04 差异预览已实现。

B4-02 按 ADR-092 导出 [v2 单文件](../operations/backup.md)，仅预发布阶段读取 v1。未选节点时不读取私有来源，范围外引用失效阻止恢复。

## Beta 4 验收 · 2026-12-20

- Node 26.13.1，`TEST_WEBKIT=1` 下 `npm run verify` 通过。lint、许可与全量类型检查通过，32 个文件共 267 项单元及集成测试通过。生产构建 E2E 87 项通过，移动端按计划跳过桌面 500 卡排序 1 项。覆盖 Chromium、移动模拟、Firefox 和 Playwright WebKit。
- B4-01/03 覆盖双语导航、单卡与混排、类型图标、资源修改时间与检查时间区分、刷新和五档宽度。移动端键盘排序首轮偶发失败，测试等待初始位置播报和拖拽测量后连续 12 次通过，保留原移动与保存断言。
- B4-02 验证七种组合、损坏文件拒绝、空节清空、跨模块引用、未选凭据零读取、纯排序保留修改时间与绑定、并发冲突、上游失败及隔离 v1 恢复再导出。方案示例用实际解析器往返通过。
- B4-04 验证首尾和间隔 6/7 行、脱敏、万行模板长插入与删除、五档宽度和编辑器懒加载。另用固定种子检查 3000 组变更，确认省略区间只含相同行。
- gzip 普通应用 284.65 / 285.81 KiB，编辑器 115.30 / 120.00 KiB，总 JS 399.95 / 405.81 KiB，CSS 39.64 / 40.00 KiB。复用同一产物执行 `npm run worker:check-bundle` 通过，Worker gzip 212.90 KiB，确认 WORKSPACE_BUCKET 绑定。未部署、发布或操作生产数据。
- 已核对 14 个临时兼容文件与清退台账。外部验收与 3.2.0 正式版前清退单独跟踪，见下表。

## Beta 3 验收 · 2026-12-20

- 基线 `0b2ad28`，旧计划与逐项记录见该提交。B3-05/10/11 随 GitHub 业务同步退役取消。其余本地或模拟验收通过。[托管 CI](https://github.com/Leovikii/sing-sub/actions/runs/50434757257) 已核实成功，B3-17 的 CI 项关闭。
- Node 26.13.1，按锁安装后以 TEST_WEBKIT=1 重跑 `npm run verify` 通过。251 项单元及集成测试，83 项生产构建 E2E 通过，移动端跳过桌面 500 卡排序 1 项。覆盖 Chromium、移动模拟、Firefox 与 Playwright WebKit。
- gzip 普通应用 281.43 KiB、编辑器 115.31 KiB、总 JS 396.73 KiB、CSS 39.64 KiB。同产物 `npm run worker:check-bundle` 通过，Worker gzip 212.25 KiB，确认 WORKSPACE_BUCKET 绑定。仅 dry-run。

## 结转 Beta 4 · 外部实测待验

以下缺少对应隔离实例、归档或真机。分别记录脱敏证据，不以 CI 和模拟结果代替。

| 来源 | 关闭条件 |
| --- | --- |
| B3-01/17 安装与升级 | 按[部署指南](../operations/release-and-recovery.md)核对官方创建页、命令和构建 Secret。隔离账号实测初装、授权失败安全重试、短期授权到期后升级，确认入口保护、订阅例外与原链接可用 |
| B3-02/03 登录回跳 | 邮箱、Passkey 回访与取消回退，核对有效会话与草稿恢复。固定浏览器和网络，对照自定义域名单入口及与 workers.dev 并存、单入口不可达，分别对照 Binding Cookie 和 Eager Redirect。记录跳转至初始化的时间线，根因未定，保留现有开关和 60 秒 JWKS 缓存 |
| B3-13/14 浏览器 | Safari 真机核对下载、编辑、选择文件、预览、删除确认、取消和恢复，覆盖断网与失效来源 |
| B3-15 迁移与回退 | 按[升级指南](../operations/workspace-upgrade.md)先验证完整 v5 独立归档与匹配代码、密钥可回退，再验目标实例唯一 v6 起点、私有收尾、内容与元数据、原订阅、手动与定时刷新、备份往返、保存及历史恢复与保留。回退前另存新修改，生产操作另需明确授权 |

## 3.2.0 正式版清退台账

登记格式为 `TEMP-COMPAT[任务号][remove-before=3.2.0]`。以下路径以仓库根目录为准，R2 模块位于 `worker/infrastructure/r2/`。每次切换 Beta / RC 必须结转未清项。清退后登记验证结果和对应提交。

| 任务 | 过渡逻辑及定位 | 清退条件 | 状态 |
| --- | --- | --- | --- |
| B3-15 | `legacy-v5.ts` 整体、`worker/lib/workspace-metadata.ts` 的 stripRetiredMetadata 与专用 isRecord | v5 及退役字段完成转换 | 已标记，隔离验证通过 |
| B3-15 | `r2-object-keys.ts` legacyRevision、`r2-workspace-store.ts` 的 MigrationPendingError、LoadedHead、bootstrap、read/readCurrent、loadHead/loadRevisionDocument、publish 过渡分支，`worker/routes/auth.ts` 初始化与 `worker/index.ts` Cron 保护 | 确认 v6 起点与归档回退 | 已标记，内存副本验证通过 |
| B3-15 | `r2-private-metadata-store.ts` finishMigration、`tests/integration/v5-migration.test.ts` 含内联夹具 | 目标实例私有对象清理、订阅与刷新验收 | 已标记，模拟并发与中断重试通过 |
| B3-15 | `scripts/convert-v4.mjs`、`shared/schemas/sync-manifest.schema.ts`、`tests/unit/convert-v4.test.ts` 含内联夹具 | 完成旧仓库导出与恢复 | 已标记，本地转换测试通过 |
| B3-16 | 旧设置接口 | 旧请求安全拒绝 | 未引入，已验证 |
| B4-02 | `TEMP-COMPAT[B4-02][remove-before=3.2.0]`，`shared/backup.ts` 的 parseBackup 旧头、章节、类型与排序分支，`tests/unit/backup.test.ts` 的 converts v1 与 `tests/integration/remote-nodes.test.ts` 的 restores mixed v1 内联样例 | 旧文件转存、混排与恢复验收后，与 B3-15 一并清退 v1 读取、排序适配、调用点、专用测试和夹具，保留未知版本拒绝测试 | 已标记，默认及混合顺序转换、隔离恢复后重新导出 v2 通过。存量文件转存待确认 |

- [ ] 完整归档已在隔离环境验证恢复，目标工作区迁移和收尾已验收。
- [ ] 过渡实现、调用点、开关、专用测试和夹具已清除，以上各项已核销或确认未引入。
- [ ] 正式版标记扫描零残留，复查旧入口和构建产物，现行格式回归、全量验证及 Worker dry-run 通过。
