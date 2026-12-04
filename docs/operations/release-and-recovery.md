# Cloudflare 部署、更新与恢复

适用版本 `3.2.0-alpha.1`。代码回滚基线为 `3.0.0`，已有实例先看[工作区升级与回退](./workspace-upgrade.md)。

## 首次安装

按 [README 的面板步骤](../../README_zh-CN.md#部署)配置 Workers Builds。已有实例在 **Cloudflare 控制台 → Workers & Pages → sing-sub → Settings → Build → Build variables and secrets** 填写初装配置，再到 **Deployments → View build history** 重试构建。**Settings → Variables and Secrets** 是 Worker 的运行时设置，部署脚本使用 **Build variables and secrets**。

如果日志显示 `Install Access first by setting SING_SUB_ADMIN_EMAIL`，先确认邮箱和临时 Token 均已保存到生产分支的构建设置。带有「保存版本」和「部署」按钮的密钥弹窗属于 Worker 运行时设置。

如果日志在 `Deployed sing-sub triggers` 之后报告 `Access verification failed`，Worker 版本已发布。按日志中的失败路径核对后台重定向和订阅响应，再决定是否重跑。

Workers Builds 的部署 Token 默认由 Cloudflare 创建，继续用于 Worker 和 R2。另建一个只授权目标账号的临时 Token，授予 `Zero Trust Write`，将它保存为构建 Secret `SING_SUB_ACCESS_API_TOKEN`，并将管理员邮箱保存为构建 Secret `SING_SUB_ADMIN_EMAIL`。也可以用 `Access: Organizations, Identity Providers, and Groups Write` 与 `Access: Apps and Policies Write` 代替 `Zero Trust Write`。如果面板里已有手动添加的 `CLOUDFLARE_API_TOKEN` 安装 Secret，请移除它，以便继续使用 Workers Builds 原有授权。安装器无法自动选定账号时，再添加 `CLOUDFLARE_ACCOUNT_ID` 构建变量。[Cloudflare 构建配置](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)

已有 `workers.dev` 子域名和 Zero Trust 组织会复用。新账号可用 `SING_SUB_WORKERS_SUBDOMAIN` 指定子域名，省略时由安装器生成。如果 Cloudflare 要求开通 Zero Trust 或完善账单资料，先在面板完成。首次成功登录后会创建空工作区。

从本地安装时，先运行 `npm ci`，再执行 `npx wrangler login` 或通过 `CLOUDFLARE_API_TOKEN` 提供 Worker 和 R2 部署授权。设置上面的两个初装变量后，运行 `npm run deploy`。

安装器先确保私有桶及 Worker 记录存在，再为 Worker 绑定 Access 应用。它自动创建或复用团队级 One-time PIN 和 Passkeys 提供方，Sing-Sub 仅启用这两种登录方式并仅授权 `SING_SUB_ADMIN_EMAIL`。通常无需在控制台手动配置登录方式。团队中设为接受所有身份提供方的其他 Access 应用，也可能显示此次新增的登录方式。

打开安装器给出的 URL，输入管理员邮箱并使用收到的验证码登录。要注册 Passkey，在 Access 登录页选择 Passkey 登录并进入设置，按提示用邮箱验证身份，再通过浏览器或系统保存。此后可选择 Passkey 登录，也可继续使用邮箱验证码。管理员邮箱无需加入 Cloudflare 账号。

安装器新建 Zero Trust 组织时，会设置深色背景、Sing Sub 名称和粉色 Logo。登录页外观在组织内共用，已有组织继续使用当前外观。组织管理员可在 Zero Trust 的 **Reusable components → Custom pages → Access login page** 中调整共用外观。[Cloudflare 登录页定制](https://developers.cloudflare.com/cloudflare-one/reusable-components/custom-pages/access-login-page/)

已有受管 Access 安装使用原管理员邮箱和具备上述权限的 Token 重跑安装命令，即可原地启用两种登录方式。后台页面、静态文件和管理 API 都需 Access。例外限定为 `/sub/*/*.json`，订阅依旧验证原有链接凭据。现有实例继续使用原 Worker、域名、R2 桶和 `SUBSCRIPTION_SIGNING_SECRET`。安装器从匿名客户端验证默认域名和已识别的自定义域名，随后可用浏览器验证两种登录，再用 sing-box 验证原有链接可刷新。

若脚本发现已有 Access 应用或管理员策略与预期不一致，会报告冲突。已有安装若存在另一个路径或域名级 Access 应用，需核对策略优先级；旧策略可能盖过 Worker 级策略。按 Cloudflare 控制台实际生效结果处理。

[Cloudflare Access for Workers](https://developers.cloudflare.com/workers/configuration/cloudflare-access/) · [邮箱验证码](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/) · [Passkey 注册与登录](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/passkeys/)

## 日常更新

首次登录验收通过后，移除安装用的两个构建 Secret 并撤销安装 Token。后续推送生产分支时，Workers Builds 使用日常部署授权，并复用 Worker 的 `ACCESS_ISSUER`、`ACCESS_AUDIENCE` 和 `SUBSCRIPTION_SIGNING_SECRET`。

## 恢复与回滚

- 同格式恢复用 `restore()` 把旧内容发布为新 revision，使用当前 head 做 CAS；校验 current、previous、Profile、资源和同步基线。R2 丢失时从私有 GitHub 仓库选择明确的拉取方向恢复，先审核差异。
- 跨 workspace v4/v5 回滚要配套处理 Worker 版本、Access 策略、旧 R2 head 和对应同步基线。保留升级后的新改动，再按[工作区升级与回退](./workspace-upgrade.md)操作。
- Access 配置损坏时核对目标 Workspace 的 Worker ID、团队域名和应用 AUD。订阅签名 Secret 丢失或轮换后，原链接失效，需要重新复制。
- 修改部署或权限前，在隔离实例执行 `npm run verify`、`npm run worker:dry-run`，并验证获准管理员、未登录后台请求、旧订阅和无效订阅。
