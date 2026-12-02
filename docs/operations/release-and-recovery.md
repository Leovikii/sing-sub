# Cloudflare 部署、更新与恢复

适用版本：`v3.1.9`；代码回滚基线：`v3.0.0`。

部署前必须保留上一可用 Worker version，并完成本文的发布前检查。现有 workspace schema v2 必须先通过 3.1.2 完成自动迁移，再更新至本版本，详见 [工作区升级路径](./workspace-upgrade.md)。

## 兼容范围

- Worker `compatibility_date` 为 `2026-07-15`。
- 运行时只需要 `WORKSPACE_BUCKET` R2 binding 和 `ADMIN_PASSWORD`、`SESSION_SIGNING_SECRET`、`SUBSCRIPTION_SIGNING_SECRET`。
- Workers observability 与 Turnstile 暂不启用。
- 3.1.6 新写 workspace v4，临时兼容读 v3；v2 current 不转换。head schema v1 不变，GitHub sync manifest v3 加单一 metadata schema v1，旧同步 v2 只用于本次兼容。后续删除兼容前须完成活跃引用检查，详见升级说明。
- 私有配置订阅 Token 为 `s2.<22-char-tag>`；旧格式不兼容。
- 规则集公开 JSON/SRS URL、GitHub editable sync 与 SRS compiler 均不属于网站部署初始化。

## 部署

新安装与 Workers Builds 配置见 [README 的部署步骤](../../README_zh-CN.md#部署)。更新既有安装时复用同一个 Worker、R2 bucket 和运行时 Secret；不要重复创建或清空资源。

## 更新

- 维护者：官方 `main` 新 commit 自动触发 Cloudflare Build。
- 普通用户：在 GitHub fork 点击 `Sync fork`；fork 的 `main` 更新后自动触发 Cloudflare Build。
- Build 失败不会替换当前生产版本。不要通过清空 R2、删除 Worker 或重新 Fork 模拟升级。
- Cloudflare Build Secret 与 Worker runtime secret 是不同作用域；普通代码更新不应重新提供或生成 signing secrets。

## 发布前检查

```powershell
npm ci
npm run verify
npm run worker:dry-run
npx wrangler whoami
npx wrangler r2 bucket info sing-sub-data --json
npx wrangler secret list --format json
```

最后两个命令只验证资源和 Secret 名称；不得列出、下载或打印 R2 私有对象及 Secret 值。生产 deploy 是独立操作，不属于只读检查。

## 数据恢复

Workspace revision 是 immutable snapshot。恢复旧 revision 时必须把旧内容发布为新 revision，并使用 current head 作为 `expectedRevision`；禁止把 head 直接倒退到旧 revision ID。

恢复后确认：

- current revision 是新 revision；
- `previousRevisionId` 指向恢复前的 current revision；
- 目标旧 revision 和恢复前 revision 仍可读取；
- Profile、资产、sync metadata 和 SRS `activeArtifact` 指针来自选定 revision；
- stale `expectedRevision` 被 CAS 拒绝且不产生可见 revision。

SRS binary artifact 是 immutable R2 object。workspace restore 只切换 pointer；目标 artifact 已被 retention 删除时应重新编译，不得伪造 pointer。

GitHub 站外恢复使用显式 pull，并先完成 diff、schema/name/reference 校验，再以单个新 R2 revision 发布。不得用恢复演练覆盖真实私有仓库。

## 代码回滚

跨 workspace v2/v3/v4 的回滚必须同时处理数据格式，不能仅切换 Worker；详见 [工作区升级与回退](./workspace-upgrade.md)。

1. 优先 revert 错误的源码 commit，让 `main` 的新 commit 触发可审计的 Cloudflare Build。
2. Cloudflare 账户提供 Worker version rollback 入口时，可选择已验证版本重新部署。
3. 相同数据格式内，只有业务数据确实错误时才单独执行 workspace revision restore；跨 v2/v3/v4 必须按升级文档配套转换数据。
4. 不删除或清空 R2，不使用 GitHub force push 模拟数据回滚。
5. 回滚后检查登录、Profile 预览、私有订阅、公开规则集和可选 GitHub sync。

## Secret 恢复

- 删除/轮换 `SESSION_SIGNING_SECRET`：现有会话和 SRS ticket 失效，重新登录即可。
- 删除/轮换 `SUBSCRIPTION_SIGNING_SECRET`：旧私有订阅链接失效，从 WebUI 重新复制。
- 删除 `ADMIN_PASSWORD`：在 Cloudflare Builds 添加加密 `SING_SUB_ADMIN_PASSWORD` 后重新触发 Build，或直接在 Worker Variables & Secrets 中恢复 runtime secret。
- Worker 被删除但 R2 保留时，可重新连接 fork 并生成新 Secrets；业务数据保留，但会话和订阅链接必须更新。

## 安全边界

- 部署初始化器不输出管理员口令或 signing secret，不把值作为命令参数。
- 临时 secret file 使用 OS 临时目录和仅当前进程可读权限，并在成功或失败后删除。
- R2 只在明确 not-found 时创建；任何认证、网络或未知 API 错误都会在部署前中止。
- 不记录 Cookie、Authorization、PAT、ticket、请求体或完整私有 JSON。
- Turnstile/专用 Rate Limiting 暂不启用；如公开域名出现持续撞库，再作为独立运维增强处理。
