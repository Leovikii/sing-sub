# Cloudflare 部署、更新与恢复

适用版本 `3.2.0-alpha.1`。代码回滚基线为 `3.0.0`，已有实例先看[工作区升级与回退](./workspace-upgrade.md)。

## 首次安装

1. 启用账号的 R2。已有 Zero Trust 组织会复用。账号具备开通条件时安装器会创建组织；如果 Cloudflare 要求开通订阅或完善账单资料，先在 Cloudflare 完成该步骤。
2. 为部署使用限定账号的 API Token。需要 Workers Scripts 和 Workers R2 Storage 的写入权限，以及 Access 组织和应用策略的读写权限。可用 `Zero Trust Write`，或组合 `Access: Organizations, Identity Providers, and Groups Write` 和 `Access: Apps and Policies Write`。使用 `CLOUDFLARE_ACCOUNT_ID` 直接选账号。省略时安装器会尝试列出账号，只有一个账号时自动选用。
3. 设置 `CLOUDFLARE_API_TOKEN` 和 `SING_SUB_ADMIN_EMAIL`，执行 `npm ci`、`npm run deploy`。已有 `workers.dev` 子域名会复用。新账号可用 `SING_SUB_WORKERS_SUBDOMAIN` 指定，省略时按账号生成默认值。
4. 用获准邮箱登录输出的站点。首次成功打开后台时创建空工作区。自带规则链接已在 3.2 退场，模板可继续使用外部 sing-box 规则源。

安装器先确保私有桶及 Worker 记录存在，再为 Worker 绑定 Access 应用。它自动创建或复用团队级 One-time PIN 和 Passkeys 提供方，Sing-Sub 仅启用这两种登录方式并仅授权 `SING_SUB_ADMIN_EMAIL`。通常无需在控制台手动配置登录方式。团队中设为接受所有身份提供方的其他 Access 应用，也可能显示此次新增的登录方式。

打开安装器给出的 URL，输入管理员邮箱并使用收到的验证码登录。要注册 Passkey，在 Access 登录页选择 Passkey 登录并进入设置，按提示用邮箱验证身份，再通过浏览器或系统保存。此后可选择 Passkey 登录，也可继续使用邮箱验证码。管理员邮箱无需加入 Cloudflare 账号。

安装器新建 Zero Trust 组织时，会设置深色背景、Sing Sub 名称和粉色 Logo。登录页外观在组织内共用，已有组织继续使用当前外观。组织管理员可在 Zero Trust 的 **Reusable components → Custom pages → Access login page** 中调整共用外观。[Cloudflare 登录页定制](https://developers.cloudflare.com/cloudflare-one/reusable-components/custom-pages/access-login-page/)

已有受管 Access 安装使用原管理员邮箱和具备上述权限的 Token 重跑安装命令，即可原地启用两种登录方式。后台页面、静态文件和管理 API 都需 Access。例外限定为 `/sub/*/*.json`，订阅依旧验证原有链接凭据。现有实例继续使用原 Worker、域名、R2 桶和 `SUBSCRIPTION_SIGNING_SECRET`。安装器从匿名客户端验证默认域名和已识别的自定义域名，随后可用浏览器验证两种登录，再用 sing-box 验证原有链接可刷新。

若脚本发现已有 Access 应用或管理员策略与预期不一致，会报告冲突。已有安装若存在另一个路径或域名级 Access 应用，需核对策略优先级；旧策略可能盖过 Worker 级策略。按 Cloudflare 控制台实际生效结果处理。

[Cloudflare Access for Workers](https://developers.cloudflare.com/workers/configuration/cloudflare-access/) · [邮箱验证码](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/) · [Passkey 注册与登录](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/passkeys/)

## 日常更新

在 Workers Builds 授权连接 fork，选择要部署的分支，构建命令为 `npm run build`，部署命令为 `npm run deploy:cloudflare`。普通更新复用 `ACCESS_ISSUER`、`ACCESS_AUDIENCE` 和 `SUBSCRIPTION_SIGNING_SECRET`，无需在构建环境填写 `SING_SUB_ADMIN_EMAIL` 或初装所用的 Access 写入令牌。更新保留生产预览入口关闭的设置。

## 恢复与回滚

- 同格式恢复用 `restore()` 把旧内容发布为新 revision，使用当前 head 做 CAS；校验 current、previous、Profile、资源和同步基线。R2 丢失时从私有 GitHub 仓库选择明确的拉取方向恢复，先审核差异。
- 跨 workspace v4/v5 回滚要配套处理 Worker 版本、Access 策略、旧 R2 head 和对应同步基线。保留升级后的新改动，再按[工作区升级与回退](./workspace-upgrade.md)操作。
- Access 配置损坏时核对目标 Workspace 的 Worker ID、团队域名和应用 AUD。订阅签名 Secret 丢失或轮换后，原链接失效，需要重新复制。
- 修改部署或权限前，在隔离实例执行 `npm run verify`、`npm run worker:dry-run`，并验证获准管理员、未登录后台请求、旧订阅和无效订阅。
