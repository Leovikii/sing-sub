# Sing-Sub 当前架构决策（全局生效）

> 历史背景与已退场细节通过 Git 追溯；本页仅保留当前生效的硬性架构约束。

## 存储、修订与元数据（ADR-007/025/027/029/030/067/070/078）
- 单 Worker 单 `primary` 工作区，**R2 私有桶是唯一持久化事实来源**；Cache API 仅存可丢弃的订阅产物（绑定 `revisionId` + Profile）；敏感凭据存独立私有对象 `privateCredentials`。
- **Revision / CAS**：先校验 head 与原 snapshot 的身份、schema 和 hash，写不可变 revision 后用旧 head ETag 条件更新，冲突返回 409。head 切换即保存成功边界；保留最近 30 个 revision、current、previous、sync base 及 24h 宽限期内对象，由每日 Cron（`17 3 * * *`）分批（≤ 1,000/批）清理并检查容量。
- **纯正文与元数据分离**：snapshot 内业务正文不含管理字段（`_sing_sub`、`note`）；备注、顺序、实体时间与类型化 `editor` 归 `metadata.entities[path]`。新建/改名/删除与 metadata 原子提交；排序与 no-op 不改实体时间。

## 认证、安全与边缘防护（ADR-032/035/036/075/076）
- **Cloudflare Access**：单 Worker + Static Assets，Access 应用保护全站，仅 `overrides` 开放 `/sub/*/*.json`。管理 API 统一校验 Access JWT（头优先，Cookie 最多验 4 候选；`nbf` 容忍 60s、`exp` 严格、未知 `kid` 限频刷 JWKS、公钥不可用返 503）。会话默认应用 24h / 全局 168h（上限 720h，已有组织只升不降，单独 `PATCH session_duration`）；无草稿限频自动续期，有草稿保留现场引导新标签重登。
- **安装器隔离**：独立 `SING_SUB_ACCESS_API_TOKEN` 仅用于 Node 部署脚本配置 Access，不进入 Wrangler 子进程或 Worker 运行时；Workers Builds 配置邮箱与 Access Token 时幂等对账。
- **订阅鉴权与响应头**：`/sub/*/*.json` 在读快照/缓存前校验确定性短 Token，`head.json` 自定义元数据同步记录 `tokenVersion`；订阅返 `Cache-Control: private, no-store`。静态入口 `_headers` 下发 CSP（`connect-src 'self'`、`img-src` 允许 `data:`），`/` 与 `/index.html` 设 `no-cache`，哈希资源不可变缓存。
- **凭据加密**：`privateCredentials` 中 `github.pat` 与 `remoteSubscriptions` URL/UA 均用 `SUBSCRIPTION_SIGNING_SECRET` 经 HKDF 派生密钥做 AES-GCM 加密（每次新 IV，AAD 绑定工作区与目标坐标），不同步 GitHub；密钥轮换导致不可解密时允许重连/重绑或断开/解绑覆写。

## GitHub 同步与构建（ADR-021/038/060/061/063/074/077）
- GitHub 私有仓库仅作主动同步与站外备份；用 base/local/remote 语义摘要（按 Unicode 码点排序，正文保留原键/数组顺序）判断安全方向，冲突或无基线时要求用户明确覆盖方向；push 守受管路径边界，pull 走 workspace CAS；拉取记录实际 `formatVersion`。
- 模板来自工作区资源，预览与订阅共用 `builder.ts`，管理字段不进入配置产物，任意合法业务映射（如 `transport.headers`）同名键原样保留。已移除自建规则集与 SRS，保留 sing-box 原生 `route.rule_set` 与外部规则引用。

## 节点远程订阅、多节点集与兼容退场（ADR-079/080/081）
- **远程订阅（ADR-079）**：Worker 侧纯领域引擎自动嗅探 sing-box JSON / Clash YAML（Worker 侧 `yaml` ISC，禁入前端）/ Base64 URI，转换为符合 **sing-box 1.14** 规范的 `{ inbounds, outbounds }`（剔除 1.13/1.14 移除字段、`tls.ech.config_path` 等本地路径与结构性出站，更新保留原 `inbounds`，无有效节点报错保留原文件）。仅允许公网 `https://` + SSRF/DoH 校验 + 10s/3 跳/2 MiB 限制；普通域名与标准 HTTPS 端口走原生 `fetch()`，公网裸 IP 或非标 HTTPS 端口改走 `cloudflare:sockets`（`secureTransport: 'on'`，仍强制校验 TLS 证书）以绕过 Workers `fetch()` Error 1003 限制。更新周期收敛为 `0 | 24 | 72 | 168`（关闭 / 每天 / 3 天 / 7 天），启用自动更新的订阅硬上限 `10` 个（超限返 `REMOTE_LIMIT`，手动不限）。定时更新合并入每日单条 Cron（`17 3 * * *`，先刷订阅再跑 R2 保留），含 1h 到期宽限、有限并发、同域名 DoH 去重与 40 子请求预算兜底；`outbounds` 不变不写新 revision，有变单次 CAS 提交。
- **多节点集与格式收敛（ADR-080）**：Profile 使用有序去重 `nodesPaths`，构建按顺序合并并按 `tag` 先到先得去重；改名/删除原子更新引用。入站仅读 `inbounds`、出站仅读 `outbounds`；新保存节点校验根对象、非空 `type`/`tag` 及同方向唯一。
- **兼容退场与交互收口（ADR-081/082）**：`3.1.6`/`alpha.1` 历史兼容已退场；`alpha.4` 验收通过后，在 `3.2.0-beta.1` 退出全部 `alpha.3 → alpha.4` 过渡兼容（`nodesPath`/`legacyNodesPath`、裸数组/单对象节点只读、明文 PAT 读与 `credentials.json` `srsCompiler` 剥离），并移除配置编辑页出站分组卡片的 `display.outboundOrder` 排序（严格按模板 `outbounds` 原序展示）。保留 `/rules/*` 与 `/internal/srs-jobs/*` 显式 404 兜底，及失效同步基线降级 `base = null` 通用防 500 容错。

## 远程出站重建（ADR-084）
- 三种订阅格式共用一个纯函数，按协议从允许的字段重建最小可连接出站。TLS、传输等子对象逐层提取，HTTP 头按业务映射保留。保留握手、认证和证书校验语义，依赖本地文件或前置代理且不能独立使用的节点跳过。
- DNS 解析和本地拨号策略由模板或运行环境决定。转换器不猜测 DNS 标签，不改手工节点。存量订阅通过正常刷新重建，沿用 ADR-079 的空结果保护和修订语义。
- 构建时校验实际选中节点的解析器标签。多个 DNS 服务器下，域名节点需要显式解析器或有效的模板默认解析器。预览与订阅共用校验，失败不缓存产物。

## v5 读取边界（ADR-083）
- 当前 revision 先按原文校验 head 摘要。读取 v5 时只忽略退役的顶层 `migration`、模板 `display` 与实体 `editor.annotations`，不回写旧 revision。同步 v4 导入同样忽略退役的实体字段，其他字段继续严格校验，后续保存与导出只写现行结构。

## 前端与交付（ADR-047–073 汇总）
- GPL-3.0-only，Catppuccin Mocha Pink 暗色主题，仓库 `Leovikii/sing-sub`，主导航为配置/资源/同步/设置。资源卡近 30 天显示相对时间、其余绝对时间、缺失显示未记录。部署授权与数据恢复解耦。
