<h1>
  <img src="./public/favicon.svg" width="34" height="34" alt="Sing Sub"> Sing Sub
</h1>

[English](README.md) · [运维](docs/README.md) · [许可证](LICENSE)

![版本](https://img.shields.io/badge/version-3.2.0--beta.7-blue)

Sing Sub 是基于 Cloudflare Workers 和 R2 的自托管控制台，用于编辑和分发 [sing-box](https://sing-box.sagernet.org/) 配置。

## 部署

已有 Sing Sub 实例请先看[升级指南](docs/operations/workspace-upgrade.md)。

### 首次安装

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Leovikii/sing-sub)

1. 点击按钮复制 GitHub 仓库，选择 Cloudflare 账号，按提示开通 R2。确认 Worker 名称为 `sing-sub`，构建和部署分别使用 `npm run build`、`npm run deploy`。若页面只提供默认 Wrangler 部署，改用[手动安装](docs/operations/release-and-recovery.md)。
2. [创建安装 Token](https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=%5B%7B%22key%22%3A%22teams%22%2C%22type%22%3A%22edit%22%7D%5D&name=Sing%20Sub%20Setup)，核对同一账号及唯一权限 **Account → Zero Trust → Write**，选择 **7 days**。
3. 在 **Settings → Build → Build variables and secrets** 添加生产分支构建 Secret。`SING_SUB_ADMIN_EMAIL` 填管理员邮箱，`SING_SUB_ACCESS_API_TOKEN` 填临时 Token。请勿填入 Worker 运行时变量。
4. 首次构建若因缺少 Secret 停止，在 **Deployments → View build history** 重试。打开部署地址，用邮箱验证码登录。安装 Token 到期自动失效。

按钮指向上游默认分支。Beta 5 尚未完成官方创建页实测，特定版本请使用[手动安装](docs/operations/release-and-recovery.md)并选择对应分支。

### 日常更新

独立复制的仓库通过 Pull Request 合入上游更新。使用 fork 时，在 GitHub 打开你的 fork，点击 **Sync fork → Update branch** 更新 `main`。如果 fork 有自己的改动，就通过 Pull Request 把上游更新合入 `main`。回到 Cloudflare 的 **Deployments → View build history**，确认新提交构建成功。已有订阅可以用原链接刷新。

### 添加管理员

在 Cloudflare Zero Trust 打开 **Access controls → Applications → Sing Sub · sing-sub → Policies**。编辑 **Sing Sub administrator**，在 **Include → Emails** 保留原邮箱并添加新邮箱。保存后，新管理员即可用邮箱验证码登录同一个工作区。

本地部署需要 Node.js 26.x。部署步骤、Passkey 注册和构建失败排查见[部署和更新指南](docs/operations/release-and-recovery.md)。

## 使用

在「资源」添加节点和模板，再到「配置」组合为私有订阅。重置订阅 Token 会使现有配置链接失效。

在「备份 → WebDAV」填写已有的公网 HTTPS 父目录和应用专用密码。系统会创建或复用 `sing-sub/`，验证条件写并清理测试文件。首次连接时若无备份，立即上传明文 `sing-sub/sing-sub.md`。每天北京时间 11:17 检查，云端标签变化时下载比较。内容相同自动对齐，有差异时暂停，核对后可拉取或覆盖。详见[备份指南](docs/operations/backup.md)。

在「设置 → 订阅」管理订阅 Token。在「备份」选择模块并下载带时间的 Markdown 文件。可编辑 JSON 或移动整段资源调整顺序。恢复前核对变更，所选模块内缺失的条目将删除，其他模块不变。文件可能含订阅链接和节点凭据，请妥善保管。

原样保存会保留当前版本。恢复时仅新增或内容变化的条目更新修改时间，单独调整列表顺序会保留条目时间。

在「查看变更」中预览并回滚上次手动修改。订阅刷新和 Token 重置不会占用回滚机会。最近完整导出时间仅代表文件生成时间。升级前请独立备份，详见[历史清理与升级说明](docs/operations/workspace-upgrade.md)。

旧版 GitHub 同步用户可按[备份指南](docs/operations/backup.md)在本机转换 v4 仓库。确认恢复成功后，在 GitHub **Developer settings → Personal access tokens** 撤销专用 PAT。
