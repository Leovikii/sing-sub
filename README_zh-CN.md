<h1>
  <img src="./public/favicon.svg" width="34" height="34" alt="Sing Sub"> Sing Sub
</h1>

[English](README.md) · [运维](docs/README.md) · [许可证](LICENSE)

**开发版本 3.2.0-alpha.1**

Sing Sub 是基于 Cloudflare Workers 和 R2 的自托管控制台，用于编辑和分发 [sing-box](https://sing-box.sagernet.org/) 配置。

## 部署

1. Fork 本仓库并在 Cloudflare 启用 R2。进入 **Workers & Pages → Create application → GitHub**，选择 fork，将 Worker 命名为 `sing-sub`。
2. 生产分支选择 `main`，构建命令填 `npm run build`，部署命令填 `npm run deploy:cloudflare`。
3. 保留 Cloudflare 默认的 Workers Builds 部署授权。在 **Cloudflare 控制台 → Workers & Pages → sing-sub → Settings → Build → Build variables and secrets** 添加以下初装配置。

   | 名称 | 类型 | 值 |
   | --- | --- | --- |
   | `CLOUDFLARE_ACCOUNT_ID` | 普通变量 | 可选。安装器无法自动选定账号时填写 |
   | `SING_SUB_ADMIN_EMAIL` | Secret | 可收信的管理员邮箱 |
   | `SING_SUB_ACCESS_API_TOKEN` | Secret | [仅授予目标账号 Zero Trust Write 的临时 Token](docs/operations/release-and-recovery.md#首次安装) |

4. 部署后打开 Worker 地址，用邮箱验证码登录。需要 Passkey 时，在 Access 登录页注册。
5. 确认可以登录后，从构建设置移除两个初装 Secret，并撤销临时 Zero Trust Token。以后推送 `main` 即会自动部署。

已有实例请先看[升级指南](docs/operations/workspace-upgrade.md)。

## 使用

在「资源」添加节点集和模板，再到「配置」组合为私有订阅。重置订阅 Token 会使现有配置链接失效。

在「设置 → 连接」管理订阅 Token 和连接私有仓库。同步步骤见 [GitHub 同步指南](docs/operations/github-sync.md)。
