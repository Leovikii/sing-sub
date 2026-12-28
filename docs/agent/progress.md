# 当前进度（3.2.0-beta.9）

[开发方案](./3.2.0-beta.9-plan.md) · [架构决策](./decisions.md) · [全局规范](./README.md)

**3.2.0-beta.9 开发与本地验收已关闭（`3.2.0` 正式版前最终测试版）。** 远程模板拉取（仅备份元数据参数）、前后端全面审计修复与性能优化、UI/可访问性统一与克制 GPU 动画、以及 `TEMP-COMPAT[B3-15]` 与遗留代码清退均已通过本地全量构建、单元/集成测试、Chromium 桌面/移动及 Firefox 桌面生产 E2E 与同产物 Worker 预检。云端 Worker 预算及外部真机项待验，未部署或发布。

| 任务 | 状态 | 关闭条件 |
| --- | --- | --- |
| B9-01 远程模板拉取（后端/契约/备份） | 已通过单元与集成回归 | 模板复用 `editor.remoteSubscription`（共享 10 个自动刷新配额，禁节点专用字段），路由收敛为 `/api/assets/remote*`，新增 `worker/domain/subscription/template.ts` 与 `REMOTE_INVALID`（标准 JSON + 轻量 sing-box 结构校验，原样保留），JSON v3 `templates` 对称支持 `type: 'local' \| 'remote'` 且仅备份元数据参数（缺省兼容 `'local'`） |
| B9-02 后端审计修复与性能优化 | 已通过单元与集成回归 | 完成 HKDF 密钥缓存与 `sourceLoader` 懒加载批读、`change()` 无变更跳过写入、`updatedAt` 更新、`retryCleanup` 清理孤立 `remote-checks` 与激活标记、DNS 缓存失败剔除与独立超时信号、IPv4 格式校验、`socketGet` 超时 rejection 与 chunk hex `.trim()`、Clash `hysteria2` `ports` 映射、`bindRemote` URL 校验、资产/配置体上限（2 MiB / 8 MiB）、`builder.ts` 标签去重与多规则、WebDAV 异常暂停与 CSP 清理；落地订阅缓存前置、`strict-json` 流式扫描、O(1) 资产查找与恢复 4 并发池 |
| B9-03 前端审计修复与远程模板 UI | 已通过生产 E2E 回归 | 抽离 `UnsavedLeaveGuard` 补齐编辑器离开守卫，修复安全 `JSON.parse`、409 冲突、`busyRef` 并发锁与按按钮 loading、模板/节点加载解耦与 `AbortController`、无 body 请求省略 `Content-Type`；抽离 `ResourceEditorModal`，节点与模板统一远程源表单/预览缓存/刷新/解绑、卡片底栏错误徽章与备份说明 |
| B9-04 UI 统一、体积优化与平衡动画 | 已通过生产 E2E 与体积预算 | 在 `theme.ts`/`App.tsx` 集中配置 `120ms`/`44px`/`centered` 默认值并补齐全部触控目标、移动端全屏 flex 布局与 `CodeEditor` `latte` 亮色主题；补齐 ≤ 150ms GPU 动画（路由/子 Tab、卡片悬停轻抬与点击轻压、排序 140ms、编辑/预览淡入、刷新图标旋转、`Collapse`、拖入高亮）并适配 `prefers-reduced-motion`；保持原预算阈值直接通过 |
| B9-05 清退临时兼容与遗留代码 | 已清退，零残留 | 删除 5 个 `TEMP-COMPAT[B3-15]` 文件及全部过渡分支，合并 `readHead`/`loadHead`，更新 retention 测试并补充拒绝 v5/v1 head 测试，清理未标记遗留配置/错误码/冗余路由；代码、脚本与测试扫描 `TEMP-COMPAT` 零残留 |
| B9-06 文档、版本升级与全量验收 | 本地通过，云端预算待验 | 升级 `3.2.0-beta.9`，同步双语 README 与运维文档，新增远程模板生产 E2E，通过 `verify:build`、Chromium/Firefox 生产 E2E 与同产物 `worker:check-bundle` |

### Beta 9 验收证据（2026-12-28）

- 删减长期逻辑：删除 5 个 `TEMP-COMPAT[B3-15]` 文件（`worker/infrastructure/r2/legacy-v5.ts`、`scripts/convert-v4.mjs`、`shared/schemas/sync-manifest.schema.ts`、`tests/integration/v5-migration.test.ts`、`tests/unit/convert-v4.test.ts`），移除 `r2-object-keys.ts` 的 `legacyRevision`、`r2-workspace-store.ts` 的 `MigrationPendingError`/`bootstrap`/`legacy`/`pending`、`r2-private-metadata-store.ts` 的 `finishMigration`、`workspace-metadata.ts` 的 `stripRetiredMetadata`/`isRecord` 及 `worker/routes/auth.ts`、`worker/index.ts` 过渡分支；清理 `tsconfig.worker.json` 失效路径、`vitest.config.ts` 无用 YAML 插件、`STORAGE_LIMIT_EXCEEDED` 未使用错误码、`router.tsx` 冗余 `about` 路由与 `public/_headers` CSP 遗留 `avatars.githubusercontent.com`。`git grep -n "TEMP-COMPAT" -- worker shared src src-react scripts tests` 零匹配。
- 静态与自动化验证：Node 26.13.0，`npm run verify:build` 通过——`oxlint` 0 警告 0 错误（156 文件）、`check:licenses` 通过、三端 `tsc` 0 错误、32 个测试文件共 320 项单元与集成测试全部通过（含远程模板全生命周期/锁/备份 v3/孤立检查清理、订阅缓存前置跳过快照读取、`builder.ts` 标签去重与多规则、DNS 缓存剔除、`socketGet` 超时与 chunk trim、Clash `hysteria2` 端口跳跃、v1 head 与 v5 快照拒绝）。
- 浏览器生产 E2E：Chromium 桌面与移动 77 项通过（含新增远程模板创建/预览/错误徽章/解绑用例；首次跑 3 条因 120ms 路由动画时机、`EntityEditorChrome` 320px 换行及 `SegmentedControl` 点击标签修复后复验全部通过；移动端按条件跳过仅桌面运行的 500 卡片排序），Firefox 桌面 16 项全部通过（沙箱外执行，因沙箱内 Firefox 启动挂起），合计 **93 项通过**。未跑 WebKit 独立回归。
- 体积对照（gzip level 9，对比 Beta 8，未放宽任何前端阈值）：
  - 主应用 JS：284.03 → **285.70 KiB**（预算 285.81 KiB，+1.67 KiB）
  - CodeEditor：115.25 → **115.35 KiB**（预算 120.00 KiB，+0.10 KiB）
  - 总 JS：399.27 → **401.05 KiB**（预算 405.81 KiB，+1.78 KiB）
  - CSS：39.56 → **39.94 KiB**（预算 40.00 KiB，+0.38 KiB）
  - 同产物 `npm run worker:check-bundle` 通过，Worker 上传体积 gzip 265.78 → **266.67 KiB**（+0.89 KiB，含远程模板与审计加固，已扣除 B3-15 退场收益）。未操作生产 R2，未部署或发布。

### Beta 9 补充修复 · WebDAV 通用兼容与非标 HTTPS 端口（2026-12-28）

- 统一以正文 SHA-256 指纹（`sha256:<hex>`，超限或无效 UTF-8 返回 `invalid:unreadable`）替代强 ETag 与 `If-Match`/`If-None-Match` 探测（`docs/agent/decisions.md` 已同步）；连接实测改用异长合法 JSON 闭环，`PUT` 前执行新鲜 `GET` 冲突核对、`PUT` 后执行回读校验（异常置 `uncertain` 暂停），旧 ETag 基线在下次同步通过业务比较自动迁移。
- 泛化 `socketRequest`（动态 chunk 缓冲、任意方法/请求头与体、严格 HTTPS 与 CRLF 拦截），使非标 HTTPS 端口与公网裸 IP WebDAV 复用 `cloudflare:sockets`（`secureTransport: 'on'`）。
- 仅 `GET` 安全跟随最多 3 跳 `301/302/303/307/308` 重定向（逐跳 `publicTarget` + `checkDNS` 且剥离 `Authorization`）；放宽 `Depth: 0` `href` 反代前缀与 `%XX` 解码校验；`DOMParser` 仅阻断 `error`/`fatalError`；`MKCOL 409` 报 `invalid`；失败分支接入 `logEvent` 脱敏诊断。
- 验证通过（`3.2.0-beta.9` 保持开放，未部署）：`npm.cmd run verify:build`（`oxlint` 0 警告 0 错误、`check:licenses`、三端 `tsc`、32 个测试文件共 320 项单测/集成测试通过，App JS 285.69/285.81 KiB、CSS 39.94/40.00 KiB），`worker:check-bundle` gzip **267.45 KiB**。已用真实 OpenList WebDAV（Google Drive 后端）通过 `probe()` 读写删全闭环与只读 `version()` 实测（`PROPFIND 404 → MKCOL 201 → PROPFIND 207 → PUT 201 → GET 200 → PUT 204 → GET 200 → GET 200 → DELETE 204 → GET 404`，`probe` 12.4s、`version` 0.18s，未写入真实备份文件、未记录凭据/URL）；非标 HTTPS 端口真机待验。

## 结转待验 · 外部实测

以下缺少对应隔离实例、归档或真机。分别记录脱敏证据，不以 CI 和模拟结果代替。

| 来源 | 关闭条件 |
| --- | --- |
| B3-01/17 安装与升级 | 按[部署指南](../operations/release-and-recovery.md)核对官方创建页、命令和构建 Secret。隔离账号实测初装、授权失败安全重试、短期授权到期后升级，确认入口保护、订阅例外与原链接可用 |
| B3-02/03 登录回跳 | 邮箱、Passkey 回访与取消回退，核对有效会话与草稿恢复。固定浏览器和网络，对照自定义域名单入口及与 workers.dev 并存、单入口不可达，分别对照 Binding Cookie 和 Eager Redirect |
| B3-13/14 浏览器 | Safari 真机核对下载、编辑、选择文件、预览、删除确认、取消和恢复，覆盖断网与失效来源 |
| B3-15 迁移与回退 | 按[升级指南](../operations/workspace-upgrade.md)先验证完整 v5 独立归档与匹配代码、密钥可回退（须经 `3.2.0-beta.8` 迁移），再验目标实例唯一 v6 起点、私有收尾、内容与元数据、原订阅、手动与定时刷新、备份往返、保存及历史恢复与保留。回退前另存新修改，生产操作另需明确授权 |
| B7-05 云端预算 | 隔离 Cloudflare Worker 实测含订阅刷新、远程模板与 WebDAV 同步的 10 ms CPU 预算、峰值内存与真实超时 |

## 3.2.0 正式版清退台账

登记格式为 `TEMP-COMPAT[任务号][remove-before=3.2.0]`。以下路径以仓库根目录为准，R2 模块位于 `worker/infrastructure/r2/`。每次切换 Beta / RC 必须结转未清项。清退后登记验证结果和对应提交。

| 任务 | 过渡逻辑及定位 | 清退条件 | 状态 |
| --- | --- | --- | --- |
| B3-15 | `legacy-v5.ts` 整体、`worker/lib/workspace-metadata.ts` 的 stripRetiredMetadata 与专用 isRecord | v5 及退役字段完成转换 | **已清退（Beta 9）**，文件与导出已删除，扫描零残留 |
| B3-15 | `r2-object-keys.ts` legacyRevision、`r2-workspace-store.ts` 的 MigrationPendingError、LoadedHead、bootstrap、readHead/readCurrent、loadHead/loadRevisionDocument 过渡分支，`worker/routes/auth.ts` 初始化与 `worker/index.ts` Cron 保护 | 确认 v6 起点与归档回退 | **已清退（Beta 9）**，合并 `readHead`，补充 v1 head / v5 快照拒绝测试 |
| B3-15 | `r2-private-metadata-store.ts` finishMigration、`tests/integration/v5-migration.test.ts` 含内联夹具 | 目标实例私有对象清理、订阅与刷新验收 | **已清退（Beta 9）**，方法与测试文件已删除 |
| B3-15 | `scripts/convert-v4.mjs`、`shared/schemas/sync-manifest.schema.ts`、`tests/unit/convert-v4.test.ts` 含内联夹具 | 完成旧仓库导出与恢复 | **已清退（Beta 9）**，脚本/Schema/测试已删除，运维文档已指引经 Beta 8 过渡 |
| B3-16 | 旧设置接口 | 旧请求安全拒绝 | 未引入，已验证 |
| B4-02 | `TEMP-COMPAT[B4-02][remove-before=3.2.0]`（原 MD v1 读取、排序适配及专用测试夹具） | 切换 JSON v3 时一并清退 | **已清退（Beta 8）**，全仓扫描零残留，保留未知版本拒绝测试 |

- [ ] 完整归档已在隔离环境验证恢复，目标工作区迁移和收尾已验收（外部实例实测项）。
- [x] 过渡实现、调用点、开关、专用测试和夹具已清除，以上各项已核销或确认未引入。
- [x] 正式版标记扫描零残留，复查旧入口和构建产物，现行格式回归、全量验证及 Worker dry-run 通过。

- [ ] 完整归档已在隔离环境验证恢复，目标工作区迁移和收尾已验收。
- [ ] 过渡实现、调用点、开关、专用测试和夹具已清除，以上各项已核销或确认未引入。
- [ ] 正式版标记扫描零残留，复查旧入口和构建产物，现行格式回归、全量验证及 Worker dry-run 通过。
