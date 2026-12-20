# Sing-Sub 当前架构决策（全局生效）

> 历史背景与已退场细节通过 Git 追溯；本页仅保留当前生效的硬性架构约束。

## 存储、修订与元数据（ADR-007/025/027/029/030/067/070/078）
- 单 Worker 单 `primary` 工作区，**R2 私有桶是唯一持久化事实来源**；Cache API 仅存可丢弃的订阅产物（绑定 `revisionId` + Profile）；敏感凭据存独立私有对象 `privateCredentials`。
- **Revision / CAS**：先校验 head 与原 snapshot 的身份、schema 和 hash，写不可变 revision 后用旧 head ETag 条件更新，冲突返回 409。head 切换即保存成功边界；按 ADR-093 保护当前修订、回滚目标及 24h 宽限期内对象，旧同步基线保护按 ADR-090 退役。每日 Cron（`17 3 * * *`）分批（≤ 1,000/批）清理并检查容量。
- **纯正文与元数据分离**：snapshot 内业务正文不含管理字段（`_sing_sub`、`note`）；备注、顺序、实体时间与类型化 `editor` 归 `metadata.entities[path]`。新建/改名/删除与 metadata 原子提交；排序与 no-op 不改实体时间。

## 认证、安全与边缘防护（ADR-032/035/036/075/076）
- **Cloudflare Access**：单 Worker + Static Assets，Access 应用保护全站，仅 `overrides` 开放 `/sub/*/*.json`。管理 API 统一校验 Access JWT（头优先，Cookie 最多验 4 候选；`nbf` 容忍 60s、`exp` 严格、未知 `kid` 限频刷 JWKS、公钥不可用返 503）。会话与登录恢复遵循 ADR-086。
- **安装器隔离**：独立 `SING_SUB_ACCESS_API_TOKEN` 仅用于 Node 部署脚本配置 Access，不进入 Wrangler 子进程或 Worker 运行时。首次安装和显式重新配置时幂等对账，普通升级遵循 ADR-085。
- **订阅鉴权与响应头**：`/sub/*/*.json` 在读快照/缓存前校验确定性短 Token，`head.json` 自定义元数据同步记录 `tokenVersion`；订阅返 `Cache-Control: private, no-store`。静态入口 `_headers` 下发 CSP（`connect-src 'self'`、`img-src` 允许 `data:`），`/` 与 `/index.html` 设 `no-cache`，哈希资源不可变缓存。
- **凭据加密**：`privateCredentials` 中远程订阅 URL/UA 用 `SUBSCRIPTION_SIGNING_SECRET` 经 HKDF 派生密钥做 AES-GCM 加密（每次新 IV，AAD 绑定工作区与目标坐标）。单项编辑见 ADR-091，备份导出见 ADR-089。密钥轮换导致不可解密时允许重绑或解绑。历史加密 PAT 按 ADR-090 处理。

## 订阅构建
- 模板来自工作区资源，预览与订阅共用 `builder.ts`，管理字段不进入配置产物，任意合法业务映射（如 `transport.headers`）同名键原样保留。已移除自建规则集与 SRS，保留 sing-box 原生 `route.rule_set` 与外部规则引用。

## 节点远程订阅、多节点集与兼容退场（ADR-079/080/081）
- **远程订阅（ADR-079）**：Worker 侧纯领域引擎自动嗅探 sing-box JSON / Clash YAML（Worker 侧 `yaml` ISC，禁入前端）/ Base64 URI，转换为符合 **sing-box 1.14** 规范的 `{ inbounds, outbounds }`（剔除 1.13/1.14 移除字段、`tls.ech.config_path` 等本地路径与结构性出站，更新保留原 `inbounds`，无有效节点报错保留原文件）。仅允许公网 `https://` + SSRF/DoH 校验 + 10s/3 跳/2 MiB 限制；普通域名与标准 HTTPS 端口走原生 `fetch()`，公网裸 IP 或非标 HTTPS 端口改走 `cloudflare:sockets`（`secureTransport: 'on'`，仍强制校验 TLS 证书）以绕过 Workers `fetch()` Error 1003 限制。更新周期收敛为 `0 | 24 | 72 | 168`（关闭 / 每天 / 3 天 / 7 天），启用自动更新的订阅硬上限 `10` 个（超限返 `REMOTE_LIMIT`，手动不限）。定时更新合并入每日单条 Cron（`17 3 * * *`，先刷订阅再跑 R2 保留），含 1h 到期宽限、有限并发、同域名 DoH 去重与 40 子请求预算兜底；`outbounds` 不变不写新 revision，有变单次 CAS 提交。
- **多节点集与格式收敛（ADR-080）**：Profile 使用有序去重 `nodesPaths`，构建按顺序合并并按 `tag` 先到先得去重；改名/删除原子更新引用。入站仅读 `inbounds`、出站仅读 `outbounds`；新保存节点校验根对象、非空 `type`/`tag` 及同方向唯一。
- **兼容退场与交互收口（ADR-081/082）**：`3.1.6`/`alpha.1` 历史兼容已退场；`alpha.4` 验收通过后，在 `3.2.0-beta.1` 退出全部 `alpha.3 → alpha.4` 过渡兼容（`nodesPath`/`legacyNodesPath`、裸数组/单对象节点只读、明文 PAT 读与 `credentials.json` `srsCompiler` 剥离），并移除配置编辑页出站分组卡片的 `display.outboundOrder` 排序（严格按模板 `outbounds` 原序展示）。保留 `/rules/*` 与 `/internal/srs-jobs/*` 显式 404 兜底。

## 远程出站重建（ADR-084）
- 三种订阅格式共用一个纯函数，按协议从允许的字段重建最小可连接出站。TLS、传输等子对象逐层提取，HTTP 头按业务映射保留。保留握手、认证和证书校验语义，依赖本地文件或前置代理且不能独立使用的节点跳过。
- DNS 解析和本地拨号策略由模板或运行环境决定。转换器不猜测 DNS 标签，不改手工节点。存量订阅通过正常刷新重建，沿用 ADR-079 的空结果保护和修订语义。
- 构建时校验实际选中节点的解析器标签。多个 DNS 服务器下，域名节点需要显式解析器或有效的模板默认解析器。预览与订阅共用校验，失败不缓存产物。

## 迁移期 v5 读取边界（ADR-083，随 ADR-090 清退）
- 当前 revision 先按原文校验 head 摘要。读取 v5 时只忽略退役的顶层 `migration`、模板 `display` 与实体 `editor.annotations`，不回写旧 revision。本地 v4 转换器只提取实体顺序、备注及远程绑定标识，按清单检查文件与引用。完成旧格式校验后按 ADR-090 转换。

## 首次部署与一次性授权（ADR-085）
- 优先适配 Cloudflare 官方 Deploy to Cloudflare 按钮。用户授权 GitHub 后由平台复制仓库，Worker 和 R2 沿用 Workers Builds 默认部署授权。保留手动部署路径。
- 首次安装只要求用户额外创建一个限定目标账号的短期 `Account → Zero Trust → Write` API Token。用官方模板预填名称和权限，用户选择短期有效期，由 Cloudflare 到期自动失效。管理员邮箱和 Token 仅作为生产分支构建 Secret 传入安装流程。无需手动撤销 Token 或删除构建 Secret，也不申请 Token 管理权限。到期后构建设置仍保留原值。
- 普通升级复用既有 Access 配置和运行时密钥，无需 Zero Trust 管理授权。未来版本确需修改 Access 时，在升级说明中列明变更和重新临时授权步骤，先满足必要的访问控制要求再切换版本。

## Cloudflare Access 原生会话（ADR-086）
- 新建 Sing Sub 应用和新建组织统一使用 `720h`（30 天）固定会话，新管理员策略继承应用时长。保留已有组织全局时长和已有策略的显式时长。普通升级不修改现有 Access 设置。
- 保留邮箱验证码、Passkey 自动提示、HttpOnly 与 SameSite=Lax。排查回跳期间新应用维持 Binding Cookie 默认关闭，已有应用保留原值。关闭时缺少防止单独复用被盗授权 Cookie 的额外保护。长会话适用于符合策略的所有浏览器，会延长凭据暴露窗口和策略重新评估间隔。
- 用户活动不会重置到期时间。由 Access 签发和续发会话，不自建刷新令牌、设备登记或后台保活。可通过重新登录恢复时，无草稿则限频刷新，有草稿则保留现场并引导新标签页登录。其他异常按 ADR-088 处理。

## 提交后清理与读取边界（ADR-087）
- 确认 head 条件写入成功后，旧订阅凭据清理失败不得改变已提交的操作结果。清理按工作区、路径和旧绑定 ID 幂等重试，保护当前绑定与尚未提交的凭据。提交结果不明时先核实状态。
- 同一操作复用已校验的工作区快照、revision 和 head ETag。写入仍须执行条件更新，冲突重试重新读取。配置编辑所需资源来自同一 revision。

## Access 应用匹配与错误恢复（ADR-088）
- Sing Sub 使用同一个 Worker 级 Access 应用保护管理入口。域名或路径级规则优先于 Worker 规则，安装器检测覆盖风险并提示，不改动其他应用。入口重定向检查与真实登录验收分别记录。新组织沿用 Cloudflare 默认登录页，不覆盖已有组织外观。
- Passkey 与邮箱验证由 Access 完成。Static Assets 的内部路由不会向用户 Worker 传递 `ctx.access`，管理 API 继续严格校验 JWT。禁止为兼容其他应用而放宽签发者、受众或签名检查。
- 客户端区分会话失效、部署配置错误、Cloudflare 安全挑战和临时服务故障。认证失败始终阻止访问，只有重新认证可恢复时才自动刷新。初始化读取可有限重试，不自动重放写入。仅保留已知诊断码和请求标识，不展示原始认证响应。

## 单文件备份与范围（ADR-089）
- Beta 3 仅用 `sing-sub.md`（Markdown 分节、标准 JSON 正文）替代 GitHub 业务同步（取代 ADR-021/038/060/061/063/074/077 及 087 的仓库部分）。R2 仍是唯一在线工作区。手动下载、编辑、预览和恢复。Beta 4 的模块范围见 ADR-092。
- **范围原则**：保留用户填写、选择和编写的内容。可重新获取的数据保存来源及参数，可重新计算的数据省略结果。系统内部信息自动维护。新增字段按此规则归类。
- **保留**：配置的模板引用、有序节点集、入站与出站过滤规则，原始模板、完整手动节点、备注与排序。远程订阅保留 URL、自定义 UA、标签前缀、更新周期（含关闭）、自定义入站及其他用户字段。
- **排除**：订阅生成的出站、流量与到期信息、计数、检查时间与错误、构建产物、缓存、内部绑定 ID、哈希及历史。PAT、Cloudflare 凭据、本站订阅访问令牌和签名密钥永不导出。R2 保留最近可用节点，上游失效时仅凭备份无法还原历史节点。
- **备份凭据边界**：备份流程中仅经认证的管理员主动下载时返回明文订阅源与节点凭据，响应 `Cache-Control: private, no-store`。列表、预检和差异不得回显秘密。恢复经 `src/api`，Worker 验证来源并加密保存，不接受外部绑定 ID。确认后按预览版本一次 CAS，冲突重新预览。

## Markdown 模块与顺序（ADR-092，Beta 4）

- 替代 ADR-089 的整份恢复限制。沿用其数据范围、凭据保护和提交边界。只调整备份交换格式，R2 的实体顺序、修订与订阅构建规则不变。
- `sing-sub.md` v2 中一个二级标题对应一个模块，一个三级标题对应一个资源。节点在同一模块中按标题区分远程与本地。各模块内部唯一的排列依据是资源在正文中的出现顺序，不再写入 `nodeOrder`。模块之间的先后无业务含义。
- 全局头仅含格式版本、来源修订及部分备份的模块范围。显式范围防止把残缺文件当作合法的部分备份。范围外保留，范围内按预览覆盖，缺项删除须确认。旧格式只在迁移边界转换，见[转存说明](../operations/backup.md)。

## 远程订阅链接显示（ADR-091，B3-18）
- 管理员编辑单个远程节点集时，直接显示可复制、可修改的完整上游 URL，含路径和查询参数。仅按需解密该项 URL，响应使用 `Cache-Control: private, no-store`。不额外返回自定义 UA。完整链接仅保留在当前编辑草稿，关闭或丢弃时清除。
- 列表、批量读取、预览结果、日志和错误继续隐藏上游链接。R2 加密、备份范围和「设置 → 订阅」中本站订阅 Token 的遮蔽保持不变。

## Beta 一次性迁移与正式版清退（ADR-090）
- 新 head 使用 schema 2，修订位于 `v6/revisions/`。旧 head 仅允许订阅读取和管理员初始化，迁移中用 head 自定义元数据标记待收尾，收尾成功后按 ETag 清除。旧仓库 v4 转换限定为本地工具，避免在 Worker 保留旧接口。
- 迁移前完整独立归档 v5 并验证可恢复。Beta 3 首次通过管理员鉴权的工作区初始化触发一次 v5 → v6 迁移。校验原文摘要与旧格式后新建 v6 历史起点，`previousRevisionId` 与 head 的 `previousRevision` 均为 `null`。用原 head ETag 条件切换，保留 `tokenVersion` 和签名密钥。普通订阅和 Cron 不触发迁移。新装直接创建 v6。
- v6 退役 GitHub 连接、同步状态、基线及专属摘要。远程订阅只保留 `intervalHours` 表示周期，旧 `enabled=false` 或周期为零均映射为零。移除旧 PAT 时按 ETag 单独更新私有对象的 `github` 段，保留订阅密文、路径、绑定 ID 和检查信息。不访问旧仓库，也不代为撤销授权。
- 旧历史不批量改写，不纳入 v6 在线恢复与清理集合。旧版恢复使用独立归档、匹配代码与密钥。清理旧 R2 对象须另行明确授权。正式版仅支持 v6 工作区与现行备份格式，发布前按全局规范清除全部过渡代码，不能用运行时开关保留旧实现。

## 前端与交付（ADR-047–073 汇总）
- B3-17 以 Oxlint 检查静态规则和分层，TypeScript 7 独立检查类型。保留 React Hooks 和 Fast Refresh 关键规则。使用 Mantine 内置同步 schemaResolver，路由直接依赖 react-router。仅支持 Node 26.x，Workers Builds 与 GitHub Actions 共用仓库根目录的 `.node-version`，安装时由 npm 的 `engine-strict` 执行 `engines.node` 限制，不维护旧版回退路径。
- CI 在同一作业中只构建一次，体积检查、生产 E2E 和 Worker 预检共用本次产物。独立 Worker 预检仍先构建。浏览器用例使用独立上下文，并发执行不依赖测试顺序。
- GPL-3.0-only，Catppuccin Mocha Pink 暗色主题，仓库 `Leovikii/sing-sub`。Beta 4 主导航为配置/资源/备份/设置。资源卡近 30 天显示相对时间、其余绝对时间、缺失显示未记录。部署授权与数据恢复解耦。

## 单步回滚与导出记录（ADR-093，Beta 5）

- 保留真实修订链语义，在 head 自定义元数据中原子记录最近一次用户内容修改前的修订及修改时刻。刷新和 Token 重置沿用该目标，回滚按 ADR-089 的业务范围生成新修订，不复活旧令牌或已清理的凭据。
- 取消按数量保留最近 30 个对象，长期保护当前修订和一个回滚目标。保留 24 小时安全宽限、并发保护和迁移隔离。该变化会缩短历史恢复窗口，启用前须验证清理范围和备份。
- 最近完整导出单独记录在 R2，跨设备共享，不写入业务快照。仅表示服务端生成过完整文件，不能证明本地文件仍存在。文件内容继续使用 v2。
