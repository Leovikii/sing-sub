# 当前进度（3.2.0）

[开发方案](./3.2.0-plan.md) · [架构决策](./decisions.md) · [全局规范](./README.md)

**3.2.0 本地开发与验收完成，GA-04 采用方案 A。** 本地版本与徽章已从 `3.2.0-rc.2`（`bef0e3f`）切换至 `3.2.0`，生产部署与正式发版待单独授权，回滚基线为 `3.0.0`。

| 任务 | 状态 | 关闭条件 |
| --- | --- | --- |
| GA-01 旧版与预发布兼容代码清零 | 本地通过 | 清除 `/rules/*` 与 `/internal/srs-jobs/*`、Beta 8 缺省 `type`、WebDAV 旧 ETag 宽松校验、`head.json` 缺省 `tokenVersion` 回退与 `locations` Map，全仓扫描零残留 |
| GA-02 缺陷修复、冗余 I/O 与死代码清理 | 本地通过 | 修复部分恢复漏算自动订阅数（避免 500）、统一 `768px`（`< 48em`）断点、移除 WebDAV `pull` 冗余 `GET` 及未用代码/文案并补回归测试 |
| GA-03 前端设计规范细节收口 | 本地通过 | 折叠侧栏图标居中、订阅设置复制按钮对齐、弹窗底栏提示统一 `sm` 字号、冲突弹窗取消按钮统一 `default`、浅色首帧背景对齐 `#ffffff` |
| GA-04 桌面端侧栏与顶部栏控件尺寸优化 | 本地通过 | 保持移动端 `44/44/48 px` 不变，按确认方案优化桌面端顶栏与侧栏比例，通过 CSS 预算与 E2E 回归 |
| GA-05 3.2.0 正式版文档、版本号与发版门禁 | 本地通过 | 清理过时预发布描述与兼容说明，升级版本号与双语徽章至 `3.2.0`，通过 `npm run verify` 与 `npm run worker:dry-run` |
| GA-06 备份页双列布局重组 | 本地通过 | 按业务域重组为「本地备份 + WebDAV」双列卡片（窄屏单列），收拢 WebDAV 状态/路径/操作并修正按钮层级，不新增 CSS 规则 |

## 3.2.0 本地验收

- Node.js 26.13.1 下 `npm run verify` 通过。静态检查、依赖许可、全量类型检查、生产构建通过。32 个测试文件共 318 项通过，生产构建浏览器测试 119 项通过，1 项按项目配置跳过（500 张卡片排序仅在桌面 Chromium 执行并通过）。
- gzip（KiB）为 App JS 289.47 / 290.00、CodeEditor 115.60 / 120.00、总 JS 405.07 / 405.81、CSS 40.24 / 40.25。GA-05 的 `npm run worker:dry-run` 通过，Worker gzip 267.47 KiB，未部署。
- 已扫描源码、配置、测试和前端产物，未发现清退标记或旧路由。严格校验资源类型、同步指纹和头元数据，缺失令牌版本时不读快照。拉取后记录失败仅一次 GET。部分恢复合计 10 项可预览，11 项返回 `limit`，确认提交返回 400。
- 已检查 390 / 1440 px 截图，浏览器断言覆盖折叠导航居中、顶栏按钮尺寸、768 px 弹窗及浅色首帧。未增加依赖或修改全局密度。早期 Beta 连接升级前须按[升级指南](../operations/workspace-upgrade.md)核对。

- GA-06 使用 Mantine SimpleGrid 分离本地备份与 WebDAV，未新增 CSS 规则。已复核 390 / 1440 px 截图，320、390、412、768、992、1440 px 布局及英文徽章完整性通过。覆盖仅本地卡接收拖放、无撤销项、断网重试、同步按钮层级及全部暂停状态。远端文件缺失时不可预览，仍可复查或确认重建。未改 Worker 或备份协议。

## 预发布已关闭（RC2 / RC1）

- **3.2.0-rc.2（[bef0e3f](https://github.com/Leovikii/sing-sub/commit/bef0e3f4b66f917c517a13ff376944af55c6fec3)）**：RC2-01～07 完成并通过本地验收（324 项单元及集成测试、116 项浏览器测试、Worker dry-run 通过；gzip 基线：App JS `289.37 / 290.00`、CodeEditor `115.60 / 120.00`、总 JS `404.97 / 405.81`、CSS `40.24 / 40.25`、Worker `267.68` KiB）。Git 归档：[RC2 方案](https://github.com/Leovikii/sing-sub/blob/bef0e3f4b66f917c517a13ff376944af55c6fec3/docs/agent/3.2.0-rc.2-plan.md) · [合并时台账](https://github.com/Leovikii/sing-sub/blob/bef0e3f4b66f917c517a13ff376944af55c6fec3/docs/agent/progress.md)。
- **3.2.0-rc.1（[PR #88](https://github.com/Leovikii/sing-sub/pull/88) / [e933334](https://github.com/Leovikii/sing-sub/commit/e93333463d6839dd5007c30ce0e3fb0ced3271b5)）**：RC1-01～17 完成并上线生产。Git 归档：[RC1 方案](https://github.com/Leovikii/sing-sub/blob/e93333463d6839dd5007c30ce0e3fb0ced3271b5/docs/agent/3.2.0-rc.1-plan.md) · [审计](https://github.com/Leovikii/sing-sub/blob/e93333463d6839dd5007c30ce0e3fb0ced3271b5/docs/agent/3.2.0-rc.1-ui-audit.md) · [合并时台账](https://github.com/Leovikii/sing-sub/blob/e93333463d6839dd5007c30ce0e3fb0ced3271b5/docs/agent/progress.md)。

## 结转待验 · 外部实测

以下缺少对应隔离实例、归档或真机。分别记录脱敏证据，不以 CI 和模拟结果代替。

| 来源 | 关闭条件 |
| --- | --- |
| B3-01/17 安装与升级 | 按[部署指南](../operations/release-and-recovery.md)核对官方创建页、命令和构建 Secret。隔离账号实测初装、授权失败安全重试、短期授权到期后升级，确认入口保护、订阅例外与原链接可用 |
| B3-02/03 登录回跳 | 邮箱、Passkey 回访与取消回退，核对有效会话与草稿恢复。固定浏览器和网络，对照自定义域名单入口及与 workers.dev 并存、单入口不可达，分别对照 Binding Cookie 和 Eager Redirect |
| B3-13/14 浏览器 | Safari 真机核对下载、编辑、选择文件、预览、删除确认、取消和恢复，覆盖断网与失效来源 |
| B3-15 迁移与回退 | 按[升级指南](../operations/workspace-upgrade.md)先验证完整 v5 独立归档与匹配代码、密钥可回退（须经 `3.2.0-beta.8` 迁移），再验目标实例唯一 v6 起点、私有收尾、内容与元数据、原订阅、手动与定时刷新、备份往返、保存及历史恢复与保留。回退前另存新修改，生产操作另需明确授权 |
| B7-05 云端预算 | 隔离 Cloudflare Worker 实测含订阅刷新、远程模板与 WebDAV 同步的 10 ms CPU 预算、峰值内存与真实超时 |
| B9 WebDAV 非标端口 | 实测非标 HTTPS 端口 WebDAV 经 `cloudflare:sockets` 完成读写删闭环与同步 |

## 3.2.0 正式版清退台账

登记格式为 `TEMP-COMPAT[任务号][remove-before=3.2.0]`。Beta 期间登记的 `B3-15`（v4/v5 迁移与转换脚本）、`B3-16`（旧设置接口，未引入）与 `B4-02`（MD v1 兼容）已于 Beta 8–9 核销；正式版全仓审计新增检出 5 项未登记残留，纳入 `GA-01` 统一清退：

| 任务号 | 位置 | 残留内容 | 状态 |
| --- | --- | --- | --- |
| GA-01-1 | `wrangler.toml:13`、`worker/index.ts:107-108`、`worker/lib/logging.ts:13-17` | 已下线 `/rules/*` 与 `/internal/srs-jobs/*` 路由、404 分支与日志脱敏 | 已清退 |
| GA-01-2 | `shared/backup.ts:118-120` | Beta 8 备份 `templates` 缺省 `type` 默认为 `local` | 已清退 |
| GA-01-3 | `worker/routes/webdav.ts:26` | WebDAV `baseline.tag` 宽松校验放行旧引号 ETag 基线 | 已清退 |
| GA-01-4 | `worker/infrastructure/r2/r2-workspace-store.ts:60,99-103,122-136,149` | `head.json` 缺少 `customMetadata.tokenVersion` 时回退读取整份快照 | 已清退 |
| GA-01-5 | `shared/backup.ts:59-61,128`、`worker/application/backup.ts:128-173` | 旧 Markdown 备份遗留的硬编码行号 `locations` Map | 已清退 |

- [ ] 完整归档已在隔离环境验证恢复，目标工作区迁移和收尾已验收（外部实例实测项）。
- [x] `GA-01-1`～`GA-01-5` 过渡实现、调用点、开关、专用测试、夹具与文档说明已全部清除。
- [x] 正式版标记扫描零残留，复查旧入口和构建产物，现行格式回归、`npm run verify` 及 `npm run worker:dry-run` 通过。
