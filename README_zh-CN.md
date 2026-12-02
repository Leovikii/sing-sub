<h1>
  <img src="./public/favicon.svg" width="34" height="34" alt="Sing Sub"> Sing Sub
</h1>

[English](README.md) · [运维](docs/README.md) · [许可证](LICENSE)

![版本 3.1.9](https://img.shields.io/badge/version-3.1.9-e64980)

Sing Sub 是基于 Cloudflare Workers 和 R2 的自托管控制台，用于编辑和分发 [sing-box](https://sing-box.sagernet.org/) 配置。

## 部署

1. 在 Cloudflare 启用 Workers 和 R2，然后 fork 本仓库。
2. 在 Worker 的 **Settings → Builds** 连接 fork，将生产分支设为 `main`。
3. Build command 填写 `npm run build`，Deploy command 填写 `npm run deploy:cloudflare`。
4. 添加加密构建变量 `SING_SUB_ADMIN_PASSWORD`，至少 12 个 UTF-8 字节。部署后打开 Worker 地址，用该口令登录。

仍使用 v2 工作区格式的安装须[先经过 3.1.2 升级](docs/operations/workspace-upgrade.md)。

## 使用

在「资源」添加节点集和模板，再到「配置」组合为私有订阅。规则集链接公开可读，重置订阅 Token 会使现有配置链接失效。

如需使用 [GitHub 同步](docs/operations/github-sync.md)或 [SRS 编译](docs/operations/srs-compiler.md)，可在「设置 → 仓库」连接私有仓库。
