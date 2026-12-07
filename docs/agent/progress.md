# 当前进度

2026-12-07 · 进入 `3.2.0-alpha.3` 开发，当前计划见 [3.2.0-alpha.3 开发计划](./3.2.0-alpha.3-plan.md)（首轮计划见 [3.2.0 首轮 Alpha 计划](./3.2.0-alpha-plan.md)）。

## 3.2.0-alpha.3 进度台账

| 编号 | 优先级 | 任务 | 状态 | 追踪范围与验收要点 |
| --- | --- | --- | --- | --- |
| A3-00 | P0 | 版本切入与审计立项 | DONE | `package.json`/`package-lock.json`/E2E 版本升级至 `3.2.0-alpha.3`，审计计划与进度台账收敛于 `docs/agent/`（根 README 保持纯粹面向用户，不写开发版本与进度） |
| A3-01 | P0 | Zero Trust 登录持久化与续期 UX | TODO | 支持常驻 `SING_SUB_ADMIN_EMAIL` + `SING_SUB_ACCESS_API_TOKEN` 自动对账、分层会话（应用默认 `24h` + 组织全局 `168h` 只升不降，均支持调至 `720h`）、Cookie 属性固化（不覆写既有 `enable_binding_cookie: true`）、已有 Passkey 自动开启唤起、多管理员策略兼容、`nbf` 容差/`exp` 零宽限/JWKS 刷新/503/多 Cookie、SPA 静默续期与草稿保护 |
| A3-02 | P0 | 静态入口安全头与凭据加固 | TODO | 新增 `public/_headers`、收紧 `connect-src`、`redactPath` 脱敏、订阅前置校验防 R2 放大、`private, no-store`、修正 `Profile-Update-Interval`、PAT 应用层加密、`subToken` 遮罩 |
| A3-03 | P0 | Worker/同步/构建正确性修复 | TODO | `Object.hasOwn` 判存、`note`/`editor` 清空修复、大小写重名与新建覆盖拦截、资产改名/删除原子更新 Profile、`builder` 防 `null`/游标/缺模板静默空输出、v2 Pull 版本修复、GitHub 非 GET 不重试与含 `/` 分支、`canonicalJson` 排序确定性、`saveProfiles`/`saveMetadata`/`updateSettings` 修复 |
| A3-04 | P1 | R2 生命周期与后端性能优化 | TODO | `R2RetentionService` 千条分批与生产调度、`listRevisions` 全量分页排序、写/同步路由消除冗余 R2 读与哈希、118–128 字符订阅缓存修复、`waitUntil` 异步写缓存与 TTL 提升、HMAC 密钥缓存、GitHub Sync 子请求/内存与双解析优化 |
| A3-05 | P1 | 前端编辑器/同步/渲染修复 | TODO | `urltest` 规则保留与过滤语义统一、Zod 报错本地化、CodeMirror 去失焦格式化与浅色高亮、JSON 根/重名校验与防抖、同步页状态自动失效与状态映射修复、仓库设置防闪烁、`i18n` `localStorage` 异常保护、列表与导航性能优化 |
| A3-06 | P2 | 脚本/CI 加固与清理文档 | TODO | 读 `wrangler.toml`、R2 REST API 建桶、信号清理与 Windows 入口修复、升级/E2E/许可证/预算脚本加固、CI 增 `push: [main]` 与 `worker:dry-run`、死代码清理与分层收敛、Zero Trust 会话文档同步 |
| A3-07 | P2 | 隔离账号验收与兼容退场 | TODO | 隔离账号实测全新组织/OTP/Passkey/长会话/多管理员/旧订阅刷新/重跑幂等性；完成 3.1.6 兼容检查后移除离线升级工具、旧格式兼容读取与专属测试 |

### 3.2.0-alpha.3 子项明细追踪

#### A3-01 Zero Trust 登录持久化、Worker 容错校验与前端无感续期
- [ ] `scripts/configure-cloudflare-access.mjs`：支持常驻 `SING_SUB_ADMIN_EMAIL` + `SING_SUB_ACCESS_API_TOKEN` 每次部署自动幂等对账；采用分层会话（应用默认 `24h`，组织全局默认 `168h`，均支持环境变量配置至 `720h`），新建组织传 `name: 'Sing Sub'` 与全局 `session_duration`（并兼容未初始化组织错误码），复用既有组织仅当缺失或更短时执行保留原字段的“只升不降” `PUT` 更新
- [ ] `scripts/configure-cloudflare-access.mjs`：Access 应用显式配置并校验 `session_duration`、`same_site_cookie_attribute: 'lax'`、`http_only_cookie_attribute: true`（仅新建设 `enable_binding_cookie: false`，更新保留既有 `true`）；内联策略省略 `session_duration` 并检查既有策略短时长覆盖；`readAdministratorPolicy` 兼容多管理员邮箱；保持仅 `/sub/*/*.json` 公网例外
- [ ] `scripts/configure-cloudflare-access.mjs`：新建及既有 Passkeys 提供方自动开启 `login_page_auto_prompt: true`（原地 `PUT` 对齐），评估替换 `raw.githubusercontent.com` 外链登录页 Logo，统一 `auth_domain` 正则
- [ ] `worker/infrastructure/security/cloudflare-access.ts`、`worker/http/authenticate.ts`：`nbf` 增加 60s 时钟偏差容忍（`exp` 零宽限）；未知 `kid` 限频强制刷新 JWKS 且失败不删有效缓存；`ACCESS_KEYS_UNAVAILABLE` 返回 `503 SERVICE_UNAVAILABLE`；`accessCookie` 兼容多 `CF_Authorization` Cookie 候选（上限 4 个，先筛 `iss`/`aud`/`exp` 再验签）
- [ ] `src/api/client.ts`、`src-react/app/session.ts`、`src-react/stores/session.ts`、`src-react/app/BootstrapBoundary.tsx`：区分 `'unauthorized'` 与 `'failed'`、`clearApplicationSession` 调用 `modals.closeAll()`、静默 `AbortError`/401 Toast、非 JSON 401 归类 `NOT_AUTHENTICATED`、无草稿防循环顶层静默续期、有草稿提示新标签页重登（启用 `errors.unauthorized`）

#### A3-02 静态入口安全头与后端/前端安全加固
- [ ] 新增 `public/_headers` 为 `/*` 下发 CSP、`X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`、`Referrer-Policy`、`Permissions-Policy`；收紧 `worker/lib/security.ts` `connect-src 'self'`
- [ ] `worker/lib/logging.ts`：`redactPath` 无条件脱敏 `/sub/:token` 与 `/rules/:token` 第二路径段
- [ ] `worker/routes/sub.ts`、`worker/application/auth/subscription-access.ts`、`worker/infrastructure/r2/r2-workspace-store.ts`：R2 前置正则校验 `^s2\.[a-zA-Z0-9_-]{22}$` 与 128 字符名上限；`head.json` 冗余 `tokenVersion` 实现验签前置；响应头改为 `Cache-Control: private, no-store`；不再把 R2/Secret 异常掩盖为 `404`；修正 `Profile-Update-Interval` 单位；`handlePreview` 仅透传受控业务错误
- [ ] `worker/infrastructure/r2/r2-private-metadata-store.ts`、`src-react/features/settings/SubscriptionSettings.tsx`、`RepositorySettings.tsx`：落地 `github.pat` 应用层加密（HKDF + AES-GCM）；`subToken` 改用 `<PasswordInput readOnly />`；取消编辑时 `form.reset()`

#### A3-03 Worker 正确性、原子引用一致性与同步/构建 Bug 修复
- [ ] `worker/routes/assets.ts`、`worker/application/commands/assets/mutate-asset.ts`、`shared/schemas/profile.schema.ts`：统一用 `Object.hasOwn` 判存；`handlePutFile` 传 `metadata` 时显式覆写 `note`/`editor`；拦截新建同名与大小写不敏感重名冲突（含 `stateDataSchema`）；资产重命名/删除原子更新 `profiles` 引用
- [ ] `worker/lib/builder.ts`、`worker/lib/workspace-builder.ts`：过滤无 `tag` 节点避免输出 `null`；`inboundRules` `splice` 后平移 `insertionCursors`；防御数组 `null`/非对象元素；`localAsset` 按资产类型查找且缺失模板显式抛错
- [ ] `worker/application/sync/sync-workspace.ts`、`import-sync-tree.ts`、`github-sync-gateway.ts`：Pull/Align 写入实际 `formatVersion`；`githubFetch` 异常仅限 `GET` 重试；分支名按 `/` 分段编码；统一引用大小写与资产类型校验并校验 `manifest.json` 版本；对齐 `expectedRemoteRevision` 空仓库语义
- [ ] `worker/application/commands/profiles/save-profiles.ts`、`save-metadata.ts`、`settings/update-settings.ts`、`worker/domain/revisions/canonical-json.ts`：`saveProfiles` 遍历前快照 `metadata.entities`；`saveMetadata` 校验 `Array.isArray(content.outbounds)`；`updateWorkspaceSettings` 跳过 no-op revision；码点排序替换 `localeCompare`（含既有 R2 hash 兼容评估）

#### A3-04 R2 生命周期、订阅缓存与读写性能优化
- [ ] `worker/infrastructure/r2/r2-retention-service.ts`、`r2-usage-budget.ts`、`r2-workspace-store.ts`、`wrangler.toml`：`delete()` 按 1,000 条分批；接入 Cron Trigger 或低频受控生产清理；`listRevisions` 全量分页后排序截断
- [ ] `worker/routes/*`、`execute-workspace-command.ts`、`r2-workspace-store.ts`：非预读路由改用 `requireAccess`；`read()` 返回 `headEtag` 复用至 `publish()`；消除 `handlePutSettings` 第 3 次 `readRevision` 与 `splitAsset` 重复执行；`updateAssetMetadata` 改 O(1) 定位
- [ ] `worker/routes/sub.ts`、`cache-api-response-cache.ts`、`workspace-builder.ts`、`web-crypto-auth-token-service.ts`：版本前缀移至缓存 URL 路径修复 118–128 字符配置名缓存失效；移除 `localAsset` 重复 `structuredClone`；缓存命中直出 `Uint8Array`、`ctx.waitUntil` 异步写缓存且不可变 revision TTL 提至 `86400`；模块级缓存 HMAC `CryptoKey`
- [ ] `worker/infrastructure/github/github-sync-gateway.ts`、`import-sync-tree.ts`、`export-workspace.ts`、`sync-workspace.ts`：按 `blob.sha`/GraphQL 优化子请求数（避开 Free 档 50 限制）与 `push` 复用远端 `sha`；`DOWNLOAD_CONCURRENCY` 降至 `3` 并复用编解码器；消除二次 `parseStrictJson`、`O(N²)` 查找与重复 `hashSyncFiles`

#### A3-05 前端编辑器、表单校验、同步状态与渲染性能优化
- [ ] `src-react/features/profiles/ProfilesPage.tsx`：`selectorGroups` 纳入 `urltest`；前后端共享 `applyFilters` 交集语义并兼容数组/单对象节点集与多条过滤规则；本地化 Zod 校验报错（启用 `profiles.invalidName`）；预览延后拉取资源且移除 `t` 依赖；修复中文逗号无障碍标签、重复 key、加载态与 `encodeURIComponent`
- [ ] `src-react/features/resources/ResourcesPage.tsx`、`CodeEditor.tsx`：移除失焦自动格式化、全改函数式 `setEditor`；浅色模式补 `syntaxHighlighting(defaultHighlightStyle)`；前端补重名/JSON 根对象/非数组模板/128 字符名校验与 `hasValidJson` 防抖；区分重命名 409 与多端冲突；确认弹窗实时读 `revision`；补 `useBeforeUnload` 防误关丢稿；消除 `CodeEditor` 冗余 reconfigure 与回声 `onChange`
- [ ] `src-react/features/sync/SyncPage.tsx`、`stores/sync.ts`、`RepositorySettings.tsx`：`workspace.revision` 推进自动失效同步缓存；修复 `failed`/`running` 状态、全部文件校验提示与禁用 Pull；刷新/409 后自动同步状态；`RepositorySettings` 补 `.trim()`、去闪烁与映射 `403` 错误；启用 `workspace.copyFailed` 提示
- [ ] `src-react/i18n/index.ts`、`EntityList.tsx`、`use-resource-clock.ts`、`ResourceTime.tsx`、`AppShell.tsx`、`router.tsx`：`localStorage` 加 `try/catch`；稳定 `OrderContext`、补卸载清理与单卡左内边距修正；`useResourceClock` 消除多余首帧渲染并在 `full` 模式跳过订阅；修复移动端 Drawer 缩放与断点、`RouteTransition` 挂载延迟、`/settings/*` 重定向；持续跟踪 500 卡排序性能

#### A3-06 部署脚本健壮性、CI 加固、代码清理与文档同步
- [ ] `scripts/configure-cloudflare-access.mjs`、`deploy-cloudflare.mjs`：读取 `wrangler.toml` 名称；改用 R2 REST API 建桶；`withTemporarySecrets` 增加信号清理；修复 Windows `isDirectExecution`、`CLOUDFLARE_API_TOKEN.trim()`、无邮箱却残留 `SING_SUB_ACCESS_API_TOKEN` 告警、`list()` 上限与 `workerCustomOrigins` 分页、脱敏保留报错详情、首次部署自定义域名与 `./dist` 校验
- [ ] `scripts/prepare-workspace-upgrade.mjs`、`run-e2e.mjs`、`check-ui-licenses.mjs`、`check-bundle-budget.mjs`、`.github/workflows/ci.yml`、`package.json`、`tsconfig.node.json`、`wrangler.toml`：修复升级脚本报错与 `0o600`/`0o700` 权限、E2E `server.close()`、许可证空锁拦截、CSS gzip 预算；CI 增 `push: [main]`、`timeout-minutes`、`worker:dry-run`、Playwright 缓存与 trace 上传；对齐 Node 版本与纳入 `scripts/*.mjs` 类型检查；评估启用 `[observability]`
- [ ] 代码清理与分层：删除死代码（`worker/lib/github.ts`、`legacy-managed-path.ts`、`legacy-source-reader.ts`、`request.schema.ts`、`useWorkspaceStore.dirty`、`api.getSettings`/`getPreview` 等）；下沉 `SyncFile` 与同步路径常量至 `worker/domain/sync/`；`manage-sync-connection.ts` 保留其他可选凭据字段；收敛 `basename`/`SAFE_ENTITY_NAME`/409 弹窗与 `metadataCommandSchema`
- [ ] 文档同步：`docs/operations/release-and-recovery.md` 补充 Zero Trust 会话时长与掉登录排查指引；清理 `docs/operations/workspace-upgrade.md` 过时 SRS 步骤（全部开发/运维文档收敛至 `docs/`，根 README 保持纯粹面向用户）

#### A3-07 隔离账号验收与 3.1 兼容退场（承接项）
- [ ] 隔离账号完成全新组织、OTP/Passkey、分层长会话（应用 `24h` + 全局 `168h`/静默续期）、多管理员、旧订阅刷新、自定义域名与重跑幂等性实测
- [ ] 核对 [3.1.6 兼容退场清单](./3.2.0-alpha-plan.md#既有-316-兼容退场清单) 后，删除 `scripts/prepare-workspace-upgrade.mjs`、`worker/compat/v3.2.0`、`worker/compat/v3.1.6`、v3/v4 存储兼容读取、旧同步投影、`LegacyOrderImport` 及对应测试

## 3.2.0-alpha.1 / alpha.2 历史进度

2026-12-04 · [3.2.0 首轮 Alpha 计划](./3.2.0-alpha-plan.md)已批准。

| 任务 | 状态 | 范围 |
| --- | --- | --- |
| 收拢开发文档 | DONE | 开发规范、决策、进度、计划与待完成兼容清单 |
| 移除规则集与 SRS | DONE | 本地与合成 3.1 备份验收通过。发布接口与编译链已移除，workspace v5、同步 v4，GitHub 旧规则文件退出受管范围 |
| 接入 Cloudflare Access | IN_PROGRESS | 应用已使用集中 JWT 校验，移除自建会话。真实 Access 登录、域名覆盖和订阅例外等待隔离账号 |
| 工作区认证诊断 | DONE | 增加不含凭证的失败分类和请求 ID，覆盖绑定、声明和签名异常 |
| Access 公钥加载 | DONE | 改用 workerd 支持的 `manual` 并拒绝重定向。生产构建通过，登录后的初始化接口和配置页面已复测 |
| 邮箱验证码和 Passkey | IN_PROGRESS | 自动配置和本地验证完成，等待隔离账号验收两种登录方式 |
| 连接与登录页设计 | IN_PROGRESS | 「设置 → 连接」已通过本地验证。生产复用现有 Zero Trust 组织，登录页尚未应用项目背景和 Logo，新组织品牌仍待实际验收 |
| 自动化部署 | IN_PROGRESS | 安装器、配置复用、冲突保护和部署探针已本地验证。等待真实 Cloudflare 初装、重跑及原订阅刷新 |
| 拆分部署权限 | DONE | 生产已用独立 Zero Trust Token 配置 Access，并由 Workers Builds 发布 Worker |
| Alpha.2 前端修复 | DONE | 节点文案和共享卡片、配置冲突、请求时序及大列表性能 |
| Alpha.2 部署指南 | DONE | 中英文根 README 均列出首次安装、登录验收、日常更新和添加管理员的面板步骤，运维指南补充本地部署和故障排查 |
| Alpha.2 单卡布局 | DONE | 统一单卡和多卡的共享左边距，已通过桌面、手机和 Firefox 布局回归 |
| 下个测试版兼容退场 | TODO | 已并入 `3.2.0-alpha.3` 台账 `A3-07`：核对已迁移实例的 current、previous 和 sync base，再删除离线工具、旧快照读取、旧同步投影及专属测试。`alpha.1` 保留升级工具 |

## 历史验收记录（alpha.1 / alpha.2）

- 已验证迁移候选的原 hash、head ETag、重跑、保留字段顺序和遮蔽旧规则凭据。GitHub 网关测试覆盖旧规则文件和 workflow 不出现在删除列表；旧基线重建要求明确选择同步方向。
- 隔离 Wrangler 实际加载 SPA 和图标，未配置 Access 时管理 API 返回 401，退场端点和无效订阅返回 JSON 404。测试签名的旧版订阅链接仍有效，轮换后按既有协议失效。
- `npm run verify`、`npm run worker:dry-run` 通过。最新单元回归 118 项，集成 52 项，生产构建端到端 67 项（含 Firefox）。
- 连接页验证涵盖双语菜单、响应式布局、键盘导航、订阅 Token 重置和仓库连接。旧订阅与仓库设置地址已移除。部署模拟验证创建组织时提交品牌配置，并在复用组织时保留既有外观。公开 Logo 返回 HTTP 200。
- 部署套件 12 项通过，覆盖首次安装、重跑、中断恢复、既有策略升级、冲突保护及发布后探针重试。测试确认 Access 与 Worker 请求各用对应的 Token，临时 Access Token 不会传给 Wrangler。现有应用 ID、AUD、管理员策略、订阅路径例外和订阅签名 Secret 的复用已在本地验证。
- 下一测试版删除 `scripts/prepare-workspace-upgrade.mjs`、`worker/compat/v3.2.0`、v3/v4 存储读取及旧同步投影。旧 `authVersion`、规则集和 SRS 元数据仍位于历史读取契约，随对应兼容删除。先完成 [3.1.6 兼容检查](./3.2.0-alpha-plan.md#既有-316-兼容退场清单)。
- 隔离账号验收待执行。需验证验证码收信并登录、注册 Passkey 后在新会话用其登录、其他邮箱受拒、有效旧订阅按原 URL 刷新、无效订阅失败，以及重跑保留既有策略和订阅凭据。
- 生产初装已发布 Worker。发布后的首次探针超时，随后在默认和自定义域名均复核到后台重定向 Access，无效订阅返回 JSON 404。真实登录、旧有效订阅刷新仍待用户验收。
- Alpha.2 完成 121 项单测、52 项集成测试、76 项生产构建浏览器用例和 Worker dry-run。普通应用 JS 为 275.51 KiB gzip，CodeMirror 为 114.23 KiB gzip。新增卡片对齐、延迟文件响应、模板加载和并发排序的回归。
- Alpha.2 用桌面 Chromium 开发构建和模拟数据测了 100、500 张资源卡片的加载、排序和时间刷新。500 张卡片的排序仍约需 5 秒，记录为后续列表性能检查项。
- 单卡布局修复前，端到端测试复现 32 px 的文字偏移。修复后，单张节点卡、多张模板卡和配置卡对齐，`npm run verify` 通过，含 76 项生产构建浏览器用例。
