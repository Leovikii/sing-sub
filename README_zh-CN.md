<h1>
  <img src="./public/favicon.svg" width="34" height="34" alt="Sing Sub"> Sing Sub
</h1>

[English](README.md) · [运维](docs/README.md) · [许可证](LICENSE)

**开发版本 3.2.0-alpha.2**

Sing Sub 是基于 Cloudflare Workers 和 R2 的自托管控制台，用于编辑和分发 [sing-box](https://sing-box.sagernet.org/) 配置。

## 部署

首次部署请按[部署和更新指南](docs/operations/release-and-recovery.md#首次安装)配置 GitHub fork、连接 Cloudflare Worker 并验证登录。指南也列出了[日常更新](docs/operations/release-and-recovery.md#日常更新)和[添加管理员邮箱](docs/operations/release-and-recovery.md#添加管理员邮箱)的面板操作。已有实例请先看[升级指南](docs/operations/workspace-upgrade.md)。

## 使用

在「资源」添加节点和模板，再到「配置」组合为私有订阅。重置订阅 Token 会使现有配置链接失效。

在「设置 → 连接」管理订阅 Token 和连接私有仓库。同步步骤见 [GitHub 同步指南](docs/operations/github-sync.md)。
