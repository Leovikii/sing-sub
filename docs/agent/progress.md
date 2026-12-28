# 当前进度（3.2.0-beta.8）

[开发方案](./3.2.0-beta.8-plan.md) · [架构决策](./decisions.md) · [全局规范](./README.md)

**3.2.0-beta.8 开发与本地验收已关闭。** JSON v3 单文件备份、R2 独立导出状态移除、备份页分层重构（同步主卡 + WebDAV 配置副卡 + 直接展开的变更预览弹窗）、左图标紧凑时间与开发文档压缩加固均已通过本地全量构建、单元/集成测试、完整生产 E2E 及同产物 Worker 预检。云端 Worker 预算待验，未部署或发布。

| 任务 | 状态 | 关闭条件 |
| --- | --- | --- |
| B8-01 JSON v3 备份格式 | 已通过单元与集成回归 | `shared/backup.ts` 切换为 `version: 3` 标准 JSON，保留 7 种模块按需导出/恢复，移除 Markdown 解析及 `TEMP-COMPAT[B4-02]`，`convert-v4.mjs` 同步输出 `sing-sub.json` |
| B8-02 Worker 与 R2 简化 | 已通过隔离测试 | WebDAV 切换为 `sing-sub.json` 与 `application/json`，移除 `private/last-export.json`、`GET /api/backup/status` 与 `recordFailed`，`GET /api/backup/webdav` 附带 `undoAt` |
| B8-03 备份页整合与交互 | 已通过浏览器回归 | 移除 `DavCard.tsx` 与 `Accordion` 折叠态，拆分为日常同步主卡与低频 WebDAV 配置副卡，同步时间采用 `<Clock />` + `ResourceTime compact`，变更预览改为直接展开的独立滚动弹窗，回归中英文、五档宽度、键盘与触摸 |
| B8-04 验收与交付 | 本地通过，云端预算待验 | 升级 `3.2.0-beta.8`，更新双语徽章与运维文档，通过 `verify:build`、生产 E2E 与同产物 `worker:check-bundle` |

### Beta 8 验收证据（2026-12-28）

- 删减长期逻辑：删除 `shared/backup.ts` 自定义 Markdown 围栏/标题/转义词法解析及 `TEMP-COMPAT[B4-02]`（MD v1 兼容分支与专用夹具），删除 `src-react/features/backup/DavCard.tsx`、变更预览 `Accordion` 折叠态、`GET /api/backup/status`、R2 `private/last-export.json` 读写、`BackupStatus` 类型与本地 `docs/agent/vendor/mantine-llms-full.txt`；审计压缩 `docs/agent/` 文档体积 52% 并加固 Mantine 9 在线文档查阅约束；备份页初始化由 2 次状态请求（2 次 `readHead` + 2 次私有对象 GET）收敛为 1 次 `GET /api/backup/webdav`（1 次 `readHead` + 1 次 `webdav.json` GET）。
- 静态与自动化验证：Node 26.13.0，`npm run verify:build` 通过——`oxlint` 0 错误、`check:licenses` 通过、三端 `tsc` 0 错误、34 个测试文件共 317 项单元与集成测试全部通过（含 35 项 WebDAV、30 项远程节点/按模块恢复/撤销、20 项 JSON v3 备份格式、1 项 v4 转换）。
- 浏览器生产 E2E：Chromium 桌面与移动 75 项通过（移动端按条件跳过仅桌面运行的 500 卡片排序），Firefox 桌面 16 项全部通过，合计 91 项通过，覆盖 `.json` 按模块导出/导入、单步撤销、WebDAV 连接/冲突/离线重试/断开、中英文与五档宽度（320/390/412/768/1440 px）。未跑 WebKit 独立回归。
- 体积对照（gzip level 9，对比 Beta 7）：
  - 主应用 JS：285.58 → **284.03 KiB**（预算 285.81 KiB，-1.55 KiB）
  - CodeEditor：115.31 → **115.25 KiB**（预算 120.00 KiB）
  - 总 JS：400.88 → **399.27 KiB**（预算 405.81 KiB，-1.61 KiB）
  - CSS：39.56 → **39.56 KiB**（预算 40.00 KiB）
  - 同产物 `npm run worker:check-bundle` 通过，Worker 上传体积 gzip 266.78 → **265.78 KiB**（-1.00 KiB）。未操作生产 R2，未部署或发布。

## 结转待验 · 外部实测

以下缺少对应隔离实例、归档或真机。分别记录脱敏证据，不以 CI 和模拟结果代替。

| 来源 | 关闭条件 |
| --- | --- |
| B3-01/17 安装与升级 | 按[部署指南](../operations/release-and-recovery.md)核对官方创建页、命令和构建 Secret。隔离账号实测初装、授权失败安全重试、短期授权到期后升级，确认入口保护、订阅例外与原链接可用 |
| B3-02/03 登录回跳 | 邮箱、Passkey 回访与取消回退，核对有效会话与草稿恢复。固定浏览器和网络，对照自定义域名单入口及与 workers.dev 并存、单入口不可达，分别对照 Binding Cookie 和 Eager Redirect |
| B3-13/14 浏览器 | Safari 真机核对下载、编辑、选择文件、预览、删除确认、取消和恢复，覆盖断网与失效来源 |
| B3-15 迁移与回退 | 按[升级指南](../operations/workspace-upgrade.md)先验证完整 v5 独立归档与匹配代码、密钥可回退，再验目标实例唯一 v6 起点、私有收尾、内容与元数据、原订阅、手动与定时刷新、备份往返、保存及历史恢复与保留。回退前另存新修改，生产操作另需明确授权 |
| B7-05 云端预算 | 隔离 Cloudflare Worker 实测含订阅刷新与 WebDAV 同步的 10 ms CPU 预算、峰值内存与真实超时 |

## 3.2.0 正式版清退台账

登记格式为 `TEMP-COMPAT[任务号][remove-before=3.2.0]`。以下路径以仓库根目录为准，R2 模块位于 `worker/infrastructure/r2/`。每次切换 Beta / RC 必须结转未清项。清退后登记验证结果和对应提交。

| 任务 | 过渡逻辑及定位 | 清退条件 | 状态 |
| --- | --- | --- | --- |
| B3-15 | `legacy-v5.ts` 整体、`worker/lib/workspace-metadata.ts` 的 stripRetiredMetadata 与专用 isRecord | v5 及退役字段完成转换 | 已标记，隔离验证通过 |
| B3-15 | `r2-object-keys.ts` legacyRevision、`r2-workspace-store.ts` 的 MigrationPendingError、LoadedHead、bootstrap、readHead/readCurrent、loadHead/loadRevisionDocument 过渡分支，`worker/routes/auth.ts` 初始化与 `worker/index.ts` Cron 保护 | 确认 v6 起点与归档回退 | 已标记，内存副本验证通过 |
| B3-15 | `r2-private-metadata-store.ts` finishMigration、`tests/integration/v5-migration.test.ts` 含内联夹具 | 目标实例私有对象清理、订阅与刷新验收 | 已标记，模拟并发与中断重试通过 |
| B3-15 | `scripts/convert-v4.mjs`、`shared/schemas/sync-manifest.schema.ts`、`tests/unit/convert-v4.test.ts` 含内联夹具 | 完成旧仓库导出与恢复 | 已标记，本地转换测试（输出 `sing-sub.json`）通过 |
| B3-16 | 旧设置接口 | 旧请求安全拒绝 | 未引入，已验证 |
| B4-02 | `TEMP-COMPAT[B4-02][remove-before=3.2.0]`（原 MD v1 读取、排序适配及专用测试夹具） | 切换 JSON v3 时一并清退 | **已清退（Beta 8）**，全仓扫描零残留，保留未知版本拒绝测试 |

- [ ] 完整归档已在隔离环境验证恢复，目标工作区迁移和收尾已验收。
- [ ] 过渡实现、调用点、开关、专用测试和夹具已清除，以上各项已核销或确认未引入。
- [ ] 正式版标记扫描零残留，复查旧入口和构建产物，现行格式回归、全量验证及 Worker dry-run 通过。
