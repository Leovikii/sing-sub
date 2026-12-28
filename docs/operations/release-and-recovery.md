# 部署和更新 Sing Sub

适用于 3.2.0-beta.9。已有 Sing Sub 实例请先看[工作区升级与回退](./workspace-upgrade.md)。从 3.1 或 v4/v5 升级时，须先经对应过渡版本（如 `3.2.0-beta.8`）迁移到 v6，再更新代码。

## 手动安装

### 1. 准备 GitHub 仓库和 Cloudflare 账号

1. 在 GitHub 打开 [Leovikii/sing-sub](https://github.com/Leovikii/sing-sub)，点击 **Fork → Create fork**。部署目标版本所在的分支，以下以 `main` 为例。
2. 登录 [Cloudflare 控制台](https://dash.cloudflare.com/)，选择部署所在的账号，进入 **R2 Object Storage** 并按提示启用 R2。安装器会创建项目需要的私有桶。
3. 如果 Cloudflare 提示先开通 Zero Trust 或补充账单信息，在同一账号完成提示后继续。已有 Zero Trust 组织和 `workers.dev` 子域名会被复用。

### 2. 创建 Access 安装 Token

1. 在 Cloudflare 右上角打开 **My Profile → API Tokens → Create Token → Create Custom Token**。
2. 在 **Permissions** 中选 **Account → Zero Trust → Write**。在 **Account Resources** 中只包含第 1 步使用的 Cloudflare 账号。
3. 选择 **Token expiration → 7 days**，创建并复制 Token。

### 3. 把 Worker 连接到 GitHub

1. 回到 Cloudflare 账号，打开 **Workers & Pages → Create application → GitHub**，授权 Cloudflare 访问刚才的 fork，并选中它。已有名为 `sing-sub` 的 Worker 可以直接在其 **Settings → Build** 中连接仓库。
2. 检查以下设置。项目根目录保持仓库根目录，部署授权使用 Cloudflare 为 Workers Builds 提供的默认授权。

   | 设置 | 填写 |
   | --- | --- |
   | Worker name | `sing-sub` |
   | Production branch | `main` |
   | Build command | `npm run build` |
   | Deploy command | `npm run deploy:cloudflare` |

3. 展开创建页的构建变量设置。若创建页没有此选项，先完成创建，再打开 **Workers & Pages → sing-sub → Settings → Build → Build variables and secrets**。在生产分支的构建设置中添加下表两项并保存。Worker 页还有一个 **Settings → Variables and Secrets**，那里是运行时设置，安装脚本从 **Build** 读取这些值。

   | 名称 | 类型 | 填写 |
   | --- | --- | --- |
   | `SING_SUB_ADMIN_EMAIL` | Secret | 能收到验证码的管理员邮箱 |
   | `SING_SUB_ACCESS_API_TOKEN` | Secret | 第 2 步创建的 Access Token |

4. 打开 **Deployments → View build history**。如果 Cloudflare 在填写两个 Secret 前就已经开始构建，请重试最新一次构建。安装器会配置登录和 Worker；成功日志会给出访问地址。

如果安装器无法选定账号，在同一个 **Build variables and secrets** 页面加普通变量 `CLOUDFLARE_ACCOUNT_ID`，填 Cloudflare 账号 ID。首次创建 `workers.dev` 子域名时，可用普通变量 `SING_SUB_WORKERS_SUBDOMAIN` 指定名称，也可以让安装器生成。已有手动添加的构建 Secret `CLOUDFLARE_API_TOKEN` 时，确认默认 Workers Builds 授权可用后移除该手动覆盖项。 [Cloudflare 构建设置](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)

### 4. 验证登录与后续更新

1. 在构建日志找 `Access entry protection checked at` 后面的地址，或在 Worker **Overview → Domains & Routes** 找到访问地址。用无痕窗口打开，确认出现 Cloudflare Access 登录页。
2. 输入管理员邮箱，使用邮件验证码登录。首次登录会初始化空工作区。需要 Passkey 时，在 Access 登录页选择 Passkey，跟随注册提示用邮箱验证，再按浏览器或系统提示保存。 [邮箱验证码](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/) · [Passkey](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/passkeys/)
3. 普通升级检查已有部署和运行时 Secret 名称，忽略安装邮箱与 Token。Token 自动过期。仅需重新配置 Access 时，在单次构建设置 `SING_SUB_RECONFIGURE_ACCESS=1`，补齐邮箱与有效短期 Token，完成后移除该开关。已有实例丢失签名密钥时须恢复原值。

## 日常更新

1. 独立副本通过 Pull Request 合入上游变更。使用 fork 时，打开你的 GitHub fork，切到 `main`。没有自己的改动时，用 **Sync fork → Update branch** 同步上游；有自己的改动时，通过 Pull Request 将更新合入 fork 的 `main`。
2. 在 Cloudflare 打开 **Workers & Pages → sing-sub → Deployments → View build history**，核对构建对应刚更新的提交，并等待成功。
3. 打开后台确认可登录。已有订阅时，用 sing-box 客户端刷新原来的订阅链接。日常更新沿用原 Worker、域名、R2 桶、登录策略和订阅密钥。

## 添加管理员邮箱

1. 在 Cloudflare Zero Trust 打开 **Access controls → Applications**，选择 `Sing Sub · sing-sub`，进入 **Policies**。
2. 编辑 `Sing Sub administrator`。在 **Include → Emails** 保留原邮箱并添加新邮箱，保存策略。
3. 请对方打开 Worker 地址，用自己的邮箱验证码登录。两个邮箱进入同一个工作区，均有管理员权限。策略保存后即可使用。显式重新配置时，保留构建设置中配置的邮箱在同一条允许策略里，安装器会保留追加的邮箱。 [Cloudflare Access 策略](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/common-policies/)

## 会话时长与重新登录

新应用与新组织会话均为 720 小时。活动不会重置期限，实际时长受组织和策略限制。保留已有组织、应用和策略时长。共享设备用完请访问本站 `/cdn-cgi/access/logout` 并退出身份提供商。新应用默认关闭 Binding Cookie，已有开关保持不变。若重定向循环，检查自定义域名、路径级应用覆盖、入口可达性和 Cookie 策略，逐项对照后恢复原值。

应用会话到期且没有草稿时，后台会刷新页面尝试利用全局会话续期。正在编辑时，可从提示打开新标签页登录，再回到原页选择「继续编辑」。如果经常需要重新登录，在 Zero Trust 检查组织全局时长、应用时长和管理员策略是否有更短的时长覆盖。

## 常见问题

- **日志提示 `Set SING_SUB_ADMIN_EMAIL`**：打开 Worker **Settings → Build → Build variables and secrets**，核对两个 Secret 的名称、值和生产分支，再从构建历史重试。
- **日志提示 `Access verification failed`**：如果此前已出现 `Deployed sing-sub triggers`，先核对 Worker **Deployments** 中的现行版本。再用无痕窗口打开日志指明的域名，检查后台是否跳转到 Access，并确认已有订阅仍可刷新。已有另一个 Access 应用保护同一域名或路径时，在 Zero Trust **Access controls → Applications** 核对实际匹配的策略。 [Cloudflare Access for Workers](https://developers.cloudflare.com/workers/configuration/cloudflare-access/)
- **Passkey 验证后停在回跳页**。记录故障时间、入口类型和请求 ID，按时间对照 Zero Trust 的 Access 登录事件与 Worker 日志。检查浏览器是否经过团队域名、`/cdn-cgi/access/*`、首页和 `/api/bootstrap`。若未到达 API，Worker 日志无法解释此前的等待。仅记录脱敏路径、状态码、跳转次数与耗时，勿分享 Cookie、完整网址或 HAR。仅在隔离环境对照 Eager Redirect Cookie 开关，测后恢复原值。
- **已有组织的登录页外观不同**：安装器保留已有组织的外观。需要修改时，进入 Zero Trust **Reusable components → Custom pages → Access login page**。这里的外观由同一组织的应用共享。 [登录页定制](https://developers.cloudflare.com/cloudflare-one/reusable-components/custom-pages/access-login-page/)

## 从本地部署

仅支持 Node.js 26.x。遇到 `EBADENGINE` 时，先核对 `node -v`，切换到仓库根目录 `.node-version` 指定的版本后重新运行 `npm ci`。GitHub Actions 与 [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/build-image/) 共用该文件。首次部署无需手填 `NODE_VERSION`。已有构建变量指定旧版时，移除冲突设置。

在仓库根目录运行 `npm ci`，再用 `npx wrangler login` 登录有 Worker 和 R2 权限的 Cloudflare 账号，或在本地终端设置相应的 `CLOUDFLARE_API_TOKEN`。首次部署时另外设置上述两个 `SING_SUB_*` 环境变量，然后依次运行 `npm run build` 和 `npm run deploy`。完成后按第 4 步验证，并清除终端里的临时安装变量。

## 恢复与回滚

- 业务数据见[备份与恢复](./backup.md)。完整工作区恢复先在隔离副本验证 head、修订历史、私有凭据、对象元数据及原签名密钥。
- 代码回滚基线为 `3.0.0`。`3.2.0-beta.9` 已清退 v4/v5 在线迁移与转换脚本；跨 workspace 版本回退须配套处理对应版本代码、Access 策略、R2 head 和备份。保留升级后的新改动，再按[工作区升级与回退](./workspace-upgrade.md)操作。
- Access 配置损坏时核对目标 Worker ID、团队域名和应用 AUD。订阅签名 Secret 丢失或轮换后，需要重新复制订阅链接。
- 从 `3.2.0-alpha.4` 开始，远程订阅链接和自定义 User-Agent 也依赖原签名 Secret。隔离恢复时应同时保留对应的工作区和私有凭据对象。密钥或凭据丢失时，可在编辑器重新输入链接，或切换至本地节点并保存以解除绑定。
- 每日 UTC 03:17（香港时间 11:17）先刷新远程订阅与远程模板，再执行 R2 保留与容量检查。远程节点与远程模板共享最多 10 个自动更新配额，周期为 1、3 或 7 天，允许提前 1 小时判定到期（失败项次日重试）。手动更新数量不限。每轮最多并发 4 项，同域名共用 DNS 校验，外部请求达到 40 次后未完成项留待下次调度。抓取仅接受公网 HTTPS，单次最多 10 秒、三次重定向、2 MiB。下载失败或内容校验不合格时保留原文件。内容未变时仅记录私有检查状态，手动刷新也遵循此规则。排查错误时请勿粘贴含凭据的链接、请求头或响应正文。
- 已连接的 WebDAV 每天在订阅刷新后检查一次。同步异常不阻断后续清理，可按 `webdav.sync` 查看脱敏错误。
- Worker 每天通过 Cron 清理过期 revision，长期保留当前修订和一个手动回滚目标，其他快照至少保留 24 小时。升级前请核对[首次清理范围](./workspace-upgrade.md)。定时容量检查超过阈值时写结构化日志，可在 Worker 日志中按 `workspace.storage` 查找。
- 修改部署或权限前，在隔离实例运行 `npm run verify`，成功后紧接着运行 `npm run worker:check-bundle`。独立预检用 `npm run worker:dry-run`。另验证获准管理员、未登录后台请求、旧订阅和无效订阅。
