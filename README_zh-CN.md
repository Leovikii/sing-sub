<h1>
  <img src="./public/favicon.svg" width="34" height="34" alt="Sing Sub"> Sing Sub
</h1>

[English](README.md) · [运维](docs/README.md) · [许可证](LICENSE)

**开发版本 3.2.0-alpha.1**

Sing Sub 是基于 Cloudflare Workers 和 R2 的自托管控制台，用于编辑和分发 [sing-box](https://sing-box.sagernet.org/) 配置。

## 部署

1. 在 Cloudflare 账号启用 R2。设置限定账号的 `CLOUDFLARE_API_TOKEN` 和管理员邮箱 `SING_SUB_ADMIN_EMAIL`。
2. 运行 `npm ci` 和 `npm run deploy`。安装器会为 Sing-Sub 自动启用 Cloudflare Access 邮箱验证码和 Passkey，并且只允许所填邮箱进入后台。该邮箱无需成为 Cloudflare 账号成员。
3. 打开安装器给出的地址，使用邮箱验证码登录，或在 Access 登录页注册 Passkey。已有 Sing-Sub Access 安装可使用原管理员邮箱重跑 `npm run deploy`，启用两种登录方式。
4. 如需自动更新，在 Worker 的 **Settings → Builds** 连接 fork，构建和部署命令分别填 `npm run build` 和 `npm run deploy:cloudflare`。

令牌权限见[部署指南](docs/operations/release-and-recovery.md)，已有实例按[升级指南](docs/operations/workspace-upgrade.md)处理。

## 使用

在「资源」添加节点集和模板，再到「配置」组合为私有订阅。重置订阅 Token 会使现有配置链接失效。

在「设置 → 连接」管理订阅 Token 和连接私有仓库。同步步骤见 [GitHub 同步指南](docs/operations/github-sync.md)。
