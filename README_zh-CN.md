<h1>
  <img src="./public/favicon.svg" width="34" height="34" alt="Sing Sub"> Sing Sub
</h1>

[English](README.md) · [运维](docs/README.md) · [许可证](LICENSE)

![开发版本](https://img.shields.io/github/package-json/v/Leovikii/sing-sub/main)

Sing Sub 是基于 Cloudflare Workers 和 R2 的自托管控制台，用于编辑和分发 [sing-box](https://sing-box.sagernet.org/) 配置。

## 部署

已有 Sing Sub 实例请先看[升级指南](docs/operations/workspace-upgrade.md)。

### 首次安装

1. 在 GitHub 点击 **Fork → Create fork**。在 Cloudflare 控制台选择要部署的账号，进入 **R2 Object Storage**，按提示启用 R2。
2. 在 Cloudflare 右上角打开 **My Profile → API Tokens → Create Token → Create Custom Token**。权限选 **Account → Zero Trust → Write**，账号范围只选部署用的账号。创建后复制 Token。
3. 在 Cloudflare 打开 **Workers & Pages → Create application → GitHub**，选择刚才的 fork。保留 Cloudflare 提供的默认构建授权，按下表填写。

   | 设置 | 填写 |
   | --- | --- |
   | Worker name | `sing-sub` |
   | Production branch | `main` |
   | Build command | `npm run build` |
   | Deploy command | `npm run deploy:cloudflare` |

4. 打开 **Workers & Pages → sing-sub → Settings → Build → Build variables and secrets**，为生产分支添加两个 Secret。

   | 名称 | 填写 |
   | --- | --- |
   | `SING_SUB_ADMIN_EMAIL` | 能收到验证码的管理员邮箱 |
   | `SING_SUB_ACCESS_API_TOKEN` | 第 2 步复制的临时 Token |

5. 在 **Deployments → View build history** 查看结果。如果首轮构建在添加 Secret 前就已开始，在这里重试。构建成功后打开日志里的 Worker 地址，用管理员邮箱收到的验证码登录。
6. 登录成功后，回到第 4 步的构建设置，删除这两个安装用 Secret，再到 **My Profile → API Tokens** 撤销临时 Token。

### 日常更新

在 GitHub 打开你的 fork，点击 **Sync fork → Update branch** 更新 `main`。如果 fork 有自己的改动，就通过 Pull Request 把上游更新合入 `main`。回到 Cloudflare 的 **Deployments → View build history**，确认新提交构建成功。已有订阅可以用原链接刷新。

### 添加管理员

在 Cloudflare Zero Trust 打开 **Access controls → Applications → Sing Sub · sing-sub → Policies**。编辑 **Sing Sub administrator**，在 **Include → Emails** 保留原邮箱并添加新邮箱。保存后，新管理员即可用邮箱验证码登录同一个工作区。

本地部署、Passkey 注册和构建失败排查见[部署和更新指南](docs/operations/release-and-recovery.md)。

## 使用

在「资源」添加节点和模板，再到「配置」组合为私有订阅。重置订阅 Token 会使现有配置链接失效。

在「设置 → 连接」管理订阅 Token 和连接私有仓库。同步步骤见 [GitHub 同步指南](docs/operations/github-sync.md)。
