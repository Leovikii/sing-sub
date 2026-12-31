# Sing-Sub 当前架构决策（全局生效）

> 历史背景与已退场细节通过 Git 追溯；本页仅保留当前生效的硬性架构约束。

## 备份格式、范围与 WebDAV 同步（ADR-089/092/096/097/098）

- **唯一在线工作区**：R2 是唯一持久化事实来源。WebDAV 仅同步一个完整 JSON v3 文件（`sing-sub/sing-sub.json`），连接配置、加密凭据与同步基线留在独立 R2 私有对象 `private/webdav.json`，不保存独立手动导出记录（`last-export.json` 与 `/api/backup/status` 已移除）。`GET /api/backup/webdav` 复用已读 `head` 一并返回 `undoAt`。备份页采用统一状态源：主卡承载日常同步与本地导出/导入/撤销，独立副卡承载低频 WebDAV 目标路径与连接设置，变更预览使用直接展开的独立滚动弹窗。
- **JSON v3 格式与范围**：顶层含 `version: 3`、`sourceRevision`、可选 `modules`（仅部分备份写入，防止残缺文件被误认）及与有效模块一一对应的 `configs`、`nodes`、`templates` 数组（数组顺序即实体顺序）。条目统一为 `{ name, note?, content }`，`nodes` 与 `templates` 对称携带 `type: 'local' | 'remote'`（导出时显式写入；解析时 `templates` 缺省 `type` 默认为 `'local'`，兼容既有 Beta 8 文件）；解析复用 `parseStrictJson` 与严格结构校验，不保留旧 `.md` 兼容。本地保留按模块导出/恢复（7 种组合）；WebDAV 固定同步完整工作区。
- **数据边界与脱敏**：保留用户配置、本地模板、手动节点、备注、排序及远程资源输入（URL、自定义 UA、周期，以及节点独有的前缀、自定义入站与额外字段）；排除远程节点生成出站、远程模板完整 JSON 正文、运行统计、构建缓存、内部绑定 ID、历史与本站令牌/密钥。仅认证管理员主动下载或 WebDAV 推送时含明文凭据（响应 `Cache-Control: private, no-store`）；预览与差异始终脱敏。恢复按预览版本一次 CAS，冲突重审。
- **WebDAV 传输与内容指纹**：仅由 Worker 访问公网 HTTPS 目标（拒绝 HTTP、私网、URL 凭据与查询/锚点，复用 DNS 校验与 8 MiB 上限）。非标 HTTPS 端口与公网裸 IP 复用 `cloudflare:sockets`（`secureTransport: 'on'`）。仅 `GET` 安全跟随最多 3 跳 `301/302/303/307/308` 重定向（逐跳 `publicTarget` + `checkDNS` 且剥离 `Authorization`）；`PROPFIND`/`MKCOL`/`PUT`/`DELETE` 禁止重定向。用户提供已有父目录，Worker 自动创建或复用 `sing-sub/`，连接时仅用随机 `sing-sub-test-*.json` 实测创建 → 读取 → 异长合法 JSON 覆盖 → 读取 → 归属核对删除 → 确认已删的读写闭环，不要求强 ETag 或条件写响应头。
- **同步与冲突策略**：每日 Cron（`17 3 * * *` 订阅刷新后）与手动「立即同步」共用判断；编辑保存不触发同步。统一以远端文件正文 SHA-256 指纹（`sha256:<hex>`）作为版本基线（无法读取或超限时返回 `invalid:unreadable` 哨兵以便暂停与人工覆盖；单实例内复用已读正文避免重复下载）。写入前先执行一次新鲜 `GET` 核对（与预期不一致则按 `changed` 暂停不覆盖），`PUT` 后立即回读并校验 SHA-256 与推送正文一致（不一致或失败则暂停为 `uncertain`）。旧 ETag 基线在下次同步时通过业务比较自动迁移为 `sha256:<hex>`：业务一致自动对齐，有差异或文件缺失则暂停，仅由管理员确认拉取或覆盖。断开清除本地凭据并写入随机版本空记录，保留远端文件。

## 性能与工作区写入语义（ADR-094/095/098）

- 所有设计按[全局规范](./README.md)评估全链路复杂度与目标负载性能；新增持久化格式、缓存或抽象须说明现有瓶颈与更简方案的不足。
- 保留 v6 按名称查找、独立元数据与紧凑 JSON。编辑只复制改动容器；原样保存返回当前修订零写入；重排只推进修订与回滚点，仅调模板键序保留回滚点；批量恢复仅更新新增或内容变化条目的修改时间。
- **订阅缓存前置与私有凭据批读（ADR-098）**：`/sub/*/*.json` 先从 `head.json` 校验 `tokenVersion` 并查 Cache API，仅缓存未命中时读取并校验完整修订快照；`R2PrivateMetadataStore` 缓存派生 HKDF 密钥并提供单次 `sources(workspaceId)` 批读接口，避免 Cron 与导出循环重复读 R2。

## 存储、修订、单步回滚与清理（ADR-007–078/093）

- 单 Worker 单 `primary` 工作区，R2 私有桶为唯一事实来源；Cache API 仅存可丢弃的订阅产物（绑定 `revisionId` + Profile）；敏感凭据存 `private/credentials.json`。
- **Revision / CAS**：先校验 head 与原 snapshot 的身份、schema 和 hash，写不可变 `v6/revisions/<id>.json` 后按旧 head ETag 条件更新，冲突返 409。
- **纯正文与元数据分离**：业务正文不含管理字段（`_sing_sub`、`note`）；备注、顺序、实体时间与 `editor` 归 `metadata.entities[path]`。
- **单步回滚与保留**：head 自定义元数据原子记录最近一次用户内容修改前的修订与时刻（订阅刷新和 Token 重置沿用该目标）。回滚按业务范围生成新修订，不复活已失效令牌或已清理凭据。每日 Cron 分批（≤ 1,000/批）清理，长期保护当前修订、回滚目标及 24h 宽限期内对象。

## 认证、安全与边缘防护（ADR-032–076/085/086/088/091）

- **Cloudflare Access**：单 Worker + Static Assets，单一 Worker 级 Access 应用保护全站，仅 `overrides` 开放 `/sub/*/*.json`。管理 API 严格校验 Access JWT（头优先，Cookie 最多 4 候选；`nbf` 容忍 60s、`exp` 严格、未知 `kid` 限频刷 JWKS、公钥不可用返 503）。静态入口 `_headers` 下发 CSP（`connect-src 'self'`、`img-src` 允许 `data:`），`/` 与 `/index.html` 设 `no-cache`，哈希资源不可变缓存。
- **会话与恢复（ADR-086/088）**：新建应用默认 `720h` 固定会话，不自建刷新令牌或后台保活。客户端区分会话失效、配置错误、安全挑战与临时故障：仅可重新认证恢复时无草稿限频刷新、有草稿保留现场并引导新标签页登录。
- **安装器隔离（ADR-085）**：优先适配 Deploy to Cloudflare 按钮并保留手动路径。首次安装仅用短期 `Account → Zero Trust → Write` Token（构建 Secret 传入，不进 Worker 运行时），普通升级复用既有 Access 与密钥。
- **订阅鉴权与凭据加密（ADR-087/091）**：`/sub/*/*.json` 读快照/缓存前校验确定性短 Token（`head.json` 元数据记录 `tokenVersion`），响应 `Cache-Control: private, no-store`。远程订阅 URL/UA 用 `SUBSCRIPTION_SIGNING_SECRET` 经 HKDF 派生 AES-GCM 密钥加密（每次新 IV，AAD 绑定工作区与坐标）；仅单项编辑按需解密回显 URL，密钥轮换失效时允许重绑或解绑。头写入成功后旧凭据清理失败不回滚已提交结果，按绑定 ID 幂等重试。

## 订阅构建与远程资源（ADR-079/080/084/098/099）

- **构建与多节点集**：预览与订阅共用 `builder.ts`，管理字段不进入产物，业务映射同名键原样保留。已移除自建规则集与 SRS（`/rules/*` 与 `/internal/srs-jobs/*` 显式 404），保留 sing-box 原生 `route.rule_set`。Profile 使用有序去重 `nodesPaths`，按顺序合并并按 `tag` 先到先得去重；出站分组严格按模板原序；改名/删除原子更新引用。
- **远程订阅与远程模板（ADR-098）**：模板与节点复用 `editor.remoteSubscription`（模板禁止携带 `tagPrefix`、`nodeCount`、`skippedCount`、`subscriptionInfo`），统一通过 `/api/assets/remote*`（`/preview`、`/refresh`、`PUT`、`DELETE`）管理。节点侧自动嗅探 sing-box JSON / Clash YAML（Worker 侧 `yaml` 禁入前端）/ Base64 URI 并按协议白名单重建符合 **sing-box 1.14** 的最小可连接 `{ inbounds, outbounds }`（跳过依赖本地文件或前置代理的节点，保留原 `inbounds`，无有效节点报错保留原文件）；模板侧采用标准 JSON（`parseStrictJson` 去可选 BOM）+ `isPureAssetContent` + 轻量 sing-box 结构校验（至少包含一个核心顶层段、已存在已知段基础类型正确、允许 `$schema` 等未知顶层键透传，不合格返回 `REMOTE_INVALID` 并保留原内容），**原样保留模板内容而不自动剥离节点**；绑定期间锁定模板正文。组合逻辑保持既有 `builder.ts` 增量插入不变（仅补充 `tag` 去重与同分组多规则处理）。构建时校验选中节点的解析器标签。
- **拉取、调度与批量手动更新（ADR-099）**：仅允许公网 `https://` + SSRF/DoH 校验 + 10s/3 跳/2 MiB 限制；公网裸 IP 或非标 HTTPS 端口改走 `cloudflare:sockets`（`secureTransport: 'on'`）。更新周期为 `0 | 24 | 72 | 168`，远程节点与模板共享自动订阅硬上限 `10` 个（超限返 `REMOTE_LIMIT`）。每日 Cron 含 1h 到期宽限、有限并发、同域名 DoH 去重与 40 子请求上限；内容不变不写新修订。`POST /api/assets/remote/refresh` 除单资产 `{ path, expectedRevision }` 外，支持按类型批量手动更新 `{ kind: 'nodes' | 'templates', expectedRevision }`（覆盖该类型全部远程绑定项，含手动周期项）：复用 4 并发拉取与单次 CAS 提交，单项失败不回滚已成功项并写入 `lastErrorCode`，返回 `{ revision, summary: { total, updated, unchanged, failed, deferred } }`。

## 前端交互（ADR-100，RC2 修订）

- 密度随输入能力切换。默认及任一粗指针使用触控尺寸，只有精细指针、支持悬停且无粗指针时启用紧凑尺寸。宽度独立控制布局。分段控件的视觉选中块内缩，整段保留点击区域。备份提示按实际勾选合并，导出协议不变。

- 配置、节点、模板共用容器自适应的一列或两列。卡片操作常显，空间不足时换行。桌面表单按内容收缩，正文超限滚动，编辑与预览分别定高，切换时保持顶部与宽度稳定。普通保存直接执行，仅对实际丢失风险确认一次。每次只激活一个对话框，配置和资源的编辑、预览共用取消与保存。RC2 起，已有窗口的确认采用固定操作栏，保留正文、窗口位置、尺寸及两个按钮的几何位置。废止隐藏正文、收窄并居中的步骤切换。复杂冲突、导入与会话恢复在原窗口内处理，保留草稿和焦点，保护敏感字段。无父窗口时可独立确认。执行细则见[全局规范](./README.md)。保存冻结提交范围，重试读取不重放写入。错误仅展示本地化映射，敏感输入不写浏览器存储。

## 前端工程与交付（ADR-047–073）

- Oxlint 做静态与分层检查，TypeScript 7 独立类型检查，Mantine 同步 `schemaResolver`，`react-router` 路由。仅支持 Node 26.x。CI 单次构建复用产物，浏览器用例独立上下文并发执行。
- GPL-3.0-only，Catppuccin Mocha Pink 暗色主题，仓库 `Leovikii/sing-sub`。主导航为配置/资源/备份/设置；资源卡近 30 天显示相对时间、其余绝对时间、缺失显示未记录。
