# Sing-Sub 当前架构决策（全局生效）

> 历史背景与已退场细节通过 Git 追溯；本页仅保留当前生效的硬性架构约束。

## 备份格式、范围与 WebDAV 同步（ADR-089/092/096/097）

- **唯一在线工作区**：R2 是唯一持久化事实来源。WebDAV 仅同步一个完整 JSON v3 文件（`sing-sub/sing-sub.json`），连接配置、加密凭据与同步基线留在独立 R2 私有对象 `private/webdav.json`，不保存独立手动导出记录（`last-export.json` 与 `/api/backup/status` 已移除）。`GET /api/backup/webdav` 复用已读 `head` 一并返回 `undoAt`。备份页采用统一状态源：主卡承载日常同步与本地导出/导入/撤销，独立副卡承载低频 WebDAV 目标路径与连接设置，变更预览使用直接展开的独立滚动弹窗。
- **JSON v3 格式与范围**：顶层含 `version: 3`、`sourceRevision`、可选 `modules`（仅部分备份写入，防止残缺文件被误认）及与有效模块一一对应的 `configs`、`nodes`、`templates` 数组（数组顺序即实体顺序）。条目统一为 `{ name, note?, content }`，`nodes` 额外带 `type: 'local' | 'remote'`；解析复用 `parseStrictJson` 与严格结构校验，不保留旧 `.md` 兼容。本地保留按模块导出/恢复（7 种组合）；WebDAV 固定同步完整工作区。
- **数据边界与脱敏**：保留用户配置、模板、手动节点、备注、排序及远程订阅输入（URL、自定义 UA、前缀、周期、自定义入站与额外字段）；排除生成出站、运行统计、构建缓存、内部绑定 ID、历史与本站令牌/密钥。仅认证管理员主动下载或 WebDAV 推送时含明文凭据（响应 `Cache-Control: private, no-store`）；预览与差异始终脱敏。恢复按预览版本一次 CAS，冲突重审。
- **WebDAV 传输与条件写**：仅由 Worker 访问公网 HTTPS 目标（拒绝 HTTP、私网、URL 凭据与重定向，复用 DNS 校验与 8 MiB 上限）。用户提供已有父目录，Worker 自动创建或复用 `sing-sub/`，连接时仅用随机 `sing-sub-test-*.json` 实测 `PROPFIND`（`Depth: 0` + `DAV:getetag`）强 ETag、`If-Match` 与 `If-None-Match: *` 并自动清理；无法保证条件写安全则拒绝连接。
- **同步与冲突策略**：每日 Cron（`17 3 * * *` 订阅刷新后）与手动「立即同步」共用判断；编辑保存不触发同步。条件 PUT 返回有效新强 ETag 直接记账，结果不明则暂停不重传。远端 ETag 变化时下载完整 JSON（前后 PROPFIND 核对版本）并做业务比较：业务一致自动对齐基线，有差异或文件缺失则暂停，仅由管理员确认拉取或覆盖。断开清除本地凭据并写入随机版本空记录，保留远端文件。

## 性能与工作区写入语义（ADR-094/095）

- 所有设计按[全局规范](./README.md)评估全链路复杂度与目标负载性能；新增持久化格式、缓存或抽象须说明现有瓶颈与更简方案的不足。
- 保留 v6 按名称查找、独立元数据与紧凑 JSON。编辑只复制改动容器；原样保存返回当前修订零写入；重排只推进修订与回滚点，仅调模板键序保留回滚点；批量恢复仅更新新增或内容变化条目的修改时间。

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

## 订阅构建与远程节点（ADR-079/080/084）

- **构建与多节点集**：预览与订阅共用 `builder.ts`，管理字段不进入产物，业务映射同名键原样保留。已移除自建规则集与 SRS（`/rules/*` 与 `/internal/srs-jobs/*` 显式 404），保留 sing-box 原生 `route.rule_set`。Profile 使用有序去重 `nodesPaths`，按顺序合并并按 `tag` 先到先得去重；出站分组严格按模板原序；改名/删除原子更新引用。
- **远程订阅转换**：Worker 纯领域引擎自动嗅探 sing-box JSON / Clash YAML（Worker 侧 `yaml` 禁入前端）/ Base64 URI，按协议白名单重建符合 **sing-box 1.14** 的最小可连接 `{ inbounds, outbounds }`（跳过依赖本地文件或前置代理的节点，保留原 `inbounds`，无有效节点报错保留原文件）。构建时校验选中节点的解析器标签。
- **拉取与调度**：仅允许公网 `https://` + SSRF/DoH 校验 + 10s/3 跳/2 MiB 限制；公网裸 IP 或非标 HTTPS 端口改走 `cloudflare:sockets`（`secureTransport: 'on'`）。更新周期为 `0 | 24 | 72 | 168`，自动订阅硬上限 `10` 个（超限返 `REMOTE_LIMIT`）。每日 Cron 含 1h 到期宽限、有限并发、同域名 DoH 去重与 40 子请求上限；`outbounds` 不变不写新修订。

## Beta 迁移边界（ADR-083/090，`TEMP-COMPAT[B3-15]`）

- Beta 3+ 首次管理员初始化触发一次性 v5 → v6 迁移（校验原文摘要、忽略退役顶层 `migration`/模板 `display`/`editor.annotations`，新建 `previousRevisionId = null` 的 v6 起点并按 ETag 清理私有对象旧 `github` 段与 `enabled` 字段）。旧仓库 v4 转换限定本地脚本 `scripts/convert-v4.mjs`。3.2.0 正式版发布前按清退台账全部移除。

## 前端工程与交付（ADR-047–073）

- Oxlint 做静态与分层检查，TypeScript 7 独立类型检查，Mantine 同步 `schemaResolver`，`react-router` 路由。仅支持 Node 26.x。CI 单次构建复用产物，浏览器用例独立上下文并发执行。
- GPL-3.0-only，Catppuccin Mocha Pink 暗色主题，仓库 `Leovikii/sing-sub`。主导航为配置/资源/备份/设置；资源卡近 30 天显示相对时间、其余绝对时间、缺失显示未记录。
