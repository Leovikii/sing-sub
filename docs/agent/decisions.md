# 当前架构决策

## 数据与同步

- **ADR-007/010/025/027/029/030** 每个 Worker 使用一个 `primary` 工作区，R2 Standard 私有桶是唯一持久化事实来源。Cache API 只保存可丢弃的订阅产物。保持 R2-only，凭据使用单独的私有对象。约 32 MiB 的单工作区或明显更高的并发写入才触发存储架构复审。
- **Revision/CAS** 先校验 head 与原始 snapshot 的身份、schema 和 hash。写不可变 revision 后用旧 head ETag 条件更新，冲突返回 409。head 切换是保存成功的边界。restore 发布新 revision；跨格式恢复联合核对 current、previous、sync base 和对应 Git commit。保留最近 30 个 revision 以及 current、previous 和 sync base，orphan 按保留期限及重新检查 head 后处理。
- **ADR-067/070 元数据** 一个不可变 snapshot 包含纯业务正文及按实体路径组织的 metadata。GitHub 同步使用一个 `sing-sub/metadata.json` 与独立 manifest。备注、同类顺序、已知实体时间、模板 display 和类型化 editor 归 metadata，凭据、同步基线、派生状态和设备偏好归各自边界。新建、改名与删除和 metadata 一并提交。排序与显示调整及 no-op 不改实体时间；同步保留已记录时间及既有 contentHash，不据正文变化补写或清空，缺失继续显示未记录。恢复时正文和 metadata 一并处理。
- **ADR-021/038/060/063 GitHub 同步** GitHub private repo 仅用于主动同步和站外备份。用 base/local/remote 语义摘要判断安全方向，表示指纹识别纯字段顺序变化。业务导出保留键和数组顺序，超限或缺少实体元数据阻断导入，孤立记录不重建实体。manifest 无权覆盖实际远端树。有冲突或无基线时要求明确覆盖方向，push 遵守远端 commit 并发和受管路径边界，pull 使用 workspace CAS。保存原远端摘要及有差异时的本地基线摘要，按基线格式校验。
- **ADR-032/035/036/061 订阅与产物** 配置从 current revision 动态组装，缓存身份绑定 revision 与 Profile。私有订阅继续校验确定性短 Token 和既有版本，授权发生在缓存读取前。模板来源为工作区资源，预览与订阅共用 builder，管理字段不进入配置产物，任意合法业务映射中的同名键原样保留。

## [ADR-074] 3.2 规则集与 SRS 退场

2026-12-04 用户批准。先移除规则集/SRS 的页面、CRUD、公开 URL、编译工作流和回调，保留 sing-box 模板中原生规则配置和外部引用。此决策在实现完成后取代 ADR-019/020/024/037/068 及 ADR-032 的自建规则分发部分。3.1 的数据与运行协议见 3.1 对应 Git 版本和 [运维升级说明](../operations/workspace-upgrade.md)。

新工作区和同步只写无规则集格式。用一次性迁移完成旧格式预检、原 hash 校验和转换，保留历史及远端规则文件。旧同步基线需显示差异并明确重建，保留 CAS 和写入方向确认。临时读取兼容如果确有必要，按 [Alpha 计划](./3.2.0-alpha-plan.md#旧实例迁移与兼容代码退场) 登记并在下个测试版完成迁移验证后删除。

## [ADR-075] 3.2 后台使用 Cloudflare Access

2026-12-04 用户批准。在 ADR-074 后移除自建后台登录、会话及相关 Secret 依赖，由 Access 认证。保留单 Worker 和 Static Assets。一个 Access 应用绑定 Worker ID，在目标 `overrides` 中仅开放 `/sub/*/*.json`，订阅继续校验原有 URL 凭据。管理 API 统一校验 Access JWT，失败时拒绝访问。后台初始化在首个获准的 bootstrap 完成。

首次部署由 Node 脚本通过 Cloudflare API 取得 Worker ID、配置 Access，再使用 Wrangler 发布版本。新装先创建 Worker 记录，Access 应用生效后才上传并发布代码。普通更新继续用 Workers Builds 复用应用配置和订阅 Secret。配置复用、权限和账号开户前置条件以隔离部署验证为准。

首次安装使用独立的 `SING_SUB_ACCESS_API_TOKEN` 配置 Access。Worker、R2 和账号查询沿用 Wrangler 的部署授权。Access Token 不进入 Wrangler 子进程或 Worker 运行时。

Worker 优先校验 Access 注入的 JWT 请求头。请求头缺失时，可以校验浏览器的 Cloudflare `CF_Authorization` Cookie。两种来源都必须通过同样的签名、签发方、应用和有效期校验。

后台登录使用 Cloudflare 原生邮箱验证码和 Passkey。安装器创建或复用团队级提供方，并为 Sing-Sub 应用明确指定这两种登录方式和单一管理员邮箱。已有受管应用更新登录方式时保留应用 ID、AUD、访问策略和订阅例外。注册 Passkey 由用户在 Access 登录页完成。

新建 Zero Trust 组织时，安装器使用 Sing Sub 品牌名称、公开 Logo 和后台暗色主题配色设置组织的 Access 登录页。复用组织时保留现有的共用登录页。登录表单沿用 Cloudflare 原生组件。

2026-12-07 用户确认 A3-01。Workers Builds 同时配置 `SING_SUB_ADMIN_EMAIL` 和 `SING_SUB_ACCESS_API_TOKEN` 时，每次部署幂等对账，Access Token 继续与 Wrangler 和 Worker 运行时隔离。应用会话默认 `24h`，组织全局默认 `168h`，分别通过 `SING_SUB_ACCESS_SESSION_DURATION` 和 `SING_SUB_ACCESS_GLOBAL_SESSION_DURATION` 配置，最高 `720h`。已有组织的时长只升不降，保留其余设置。应用使用 `SameSite=Lax`、`HttpOnly`，已有绑定 Cookie 设置保持原值。新建内联管理员策略继承应用时长，冲突策略由管理员处理。保留已有管理员及唯一的 `/sub/*/*.json` 公网例外，Passkey 提供方自动唤起。

Worker 对 `nbf` 容忍 60 秒，严格执行 `exp`，限制未知 `kid` 触发的 JWKS 刷新。公钥不可用时返回 `503`。请求头优先，Cookie 回退最多验证四个候选。浏览器会话失效时，无草稿的页面限频自动顶层续期。有草稿时保留编辑状态并引导在新标签页重新登录。

2026-12-08 生产部署修复 · 已有 Zero Trust 组织的会话时长通过 `PATCH` 单独更新 `session_duration`，并回读确认。全量回写会重新校验组织内与会话无关的字段，生产构建曾因此在组织配置阶段收到 `400 / 12062`。

## [ADR-076] 静态入口、订阅鉴权与 PAT 存储

2026-12-07 · 静态入口通过 Cloudflare Static Assets 的 `_headers` 下发安全头，API 和页面的 CSP 连接范围限同源。订阅在读取快照及产物缓存前校验 Token。新写入的 `head.json` 对象通过 R2 自定义元数据同步记录 `tokenVersion`，沿用同一次 CAS，JSON 正文和 revision hash 保持原格式。已有 head 缺少该元数据时读取其当前 revision 验证，正常写入后自动退出回退路径。有元数据时，读取快照后检查两处版本一致。

R2 私有凭据的 `github.pat` 写为带版本的 AES-GCM 密文。用现有 `SUBSCRIPTION_SIGNING_SECRET` 作 HKDF 输入，通过固定用途和工作区隔离派生密钥。每次写入使用新 IV，并将工作区及仓库坐标作为附加认证数据。旧明文凭据仍可读取，在下一次凭据正常更新时用原 CAS 写为密文。隔离备份和恢复须保留匹配的 Worker Secret，包含 PAT 密文时更换根密钥前要先处理凭据。

2026-12-08 复审 · 普通同步读取仍在 PAT 解密失败时拒绝访问。重连或断开可丢弃不可解密的旧 GitHub 凭据，并用原 ETag 和其余有效字段进行 CAS 覆写。静态入口 `/` 与 `/index.html` 均须重新验证缓存，哈希资源保持不可变缓存。静态 CSP 的 `img-src` 允许 CodeMirror lint 使用的 `data:` 图像。

## [ADR-077] 同步基线记录实际远端格式

2026-12-07 · 拉取与对齐记录实际导入的远端格式。首次按当前流程明确拉取旧格式后，记录该基线由当前本地投影验证。历史旧格式基线缺少这个标记时，仍需用户明确重建方向。推送写出当前格式后记录 v4 和实际远端提交。

新 revision 和同步摘要按 Unicode 码点比较键与路径，业务 JSON 继续按原有顺序序列化。读取旧 R2 head 和离线升级预检可用既有排序摘要验证，当前 head 下一次写入采用新排序。同步基线记录摘要版本。已有基线用旧摘要校验保留的本地 revision，并在比较远端变化时兼容旧摘要，确保预览差异和覆盖决策可继续使用。

## [ADR-078] R2 定时保留与容量检查

2026-12-07 · 由 Cloudflare Cron 每天运行一次 R2 保留和容量检查，日常写入不承担列表扫描。保留最近 30 个 revision、当前和上一 revision、同步基线，以及 24 小时宽限期内的对象。删除前确认当前 revision 与 head 摘要一致，并在每批最多 1,000 个对象删除前复核 head ETag。定时任务只在发布启用此 Cron 的 Worker 配置后生效。

## 前端与交付

- **ADR-049/050/051/053/058** GPL-3.0-only，React/Mantine 单入口，CodeMirror 保持编辑态独立懒加载。运行依赖许可、包体积和例行验证见[开发规范](./README.md)。
- **ADR-054/064/066/071/072/073** 统一实体卡片、编辑器、排序和响应式导航。资源卡显示实际修改时间，近 30 天用相对时间，其余显示绝对时间，缺失显示未记录。排序和复制的业务行为与展示状态分离。使用 Catppuccin Mocha Pink 暗色主题，项目链接为 `Leovikii/sing-sub`，主导航为配置、资源、同步、设置。
- **ADR-047/048/057/065** 部署授权与数据恢复分开。代码回滚与跨格式数据恢复各自验证。公开 README 聚焦安装与使用，版本历史由 Git 或 Release 保存。
