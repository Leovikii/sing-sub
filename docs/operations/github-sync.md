# GitHub 可编辑同步

GitHub 是可选的站外备份和 IDE 编辑介质，R2 `primary` workspace 始终是在线唯一真相来源。未连接 GitHub 时仍可管理工作区和使用配置订阅。

## 受管范围

Worker 只管理以下路径：

```text
sing-sub/configs/*.json
sing-sub/nodes/*.json
sing-sub/templates/*.json
sing-sub/metadata.json
sing-sub/manifest.json
```

3.2 的 editable-sync manifest 使用 schema v4，metadata 使用 schema v1。正文位于 configs、nodes 和 templates，备注、排序和时间位于 metadata。metadata 缺失、损坏或缺少现存实体记录时会阻止拉取。旧版本请按对应版本指南经 3.2.0-alpha.1 [完成升级](./workspace-upgrade.md)。

旧 `sing-sub/rulesets/`、编译 workflow 和其他非受管文件在 push 时保留。升级前请在兼容版本确认同步方向并完成 v4 同步。PAT 和订阅凭据仅保存在部署内。

从 `3.2.0-alpha.4` 开始，配置文件使用有序的 `nodesPaths`。旧 `nodesPath` 可读，首次推送可能包含这一格式变化。多份节点文件中同方向同名的节点按选择顺序保留第一项。

远程订阅的节点正文、来源主机和更新设置会进入私有仓库。节点正文可能包含代理密码或 UUID，请限制仓库访问权限。订阅 URL、自定义 User-Agent 和最近检查时间不进入仓库。在另一个工作区拉取后，原凭据不会随之复制。需要更新时，在节点编辑器重新输入订阅链接。改名请在资源页完成，以便同步迁移路径关联的加密凭据。

业务 JSON 保留对象字段与数组顺序，使用两空格缩进、LF 和单个末尾换行。远端文件在比较前先解析并重新规范化，因此只修改缩进或 key 顺序不会产生业务冲突。

拉取保留仓库 metadata 中已有的备注、排序、时间和编辑定义。直接修改正文无需同步修改 metadata 中的 contentHash，也不会因此清空时间或自动修复 metadata。缺失时间显示“未记录”，不查询 Git 历史或用拉取时间代替；后续在本站保存时记录新的修改时间。拉取不会修改 GitHub 文件。

## 连接与权限

`PUT /api/github-sync/connection` 接受 private repository 的 owner、repo 和 fine-grained PAT。Worker 会验证仓库为 private、未 archived/disabled，并确认 token 具有 Contents 读写能力。连接信息保存在 R2 private metadata，API 不返回 PAT。

仅使用可编辑同步时需要：

- Metadata：read-only，GitHub 自动授予。
- Contents：read and write。

`DELETE /api/github-sync/connection` 停止后续 GitHub 访问。断开连接后，R2 数据、GitHub 文件与历史 commit 仍可用于恢复。

## 状态与方向

`GET /api/github-sync` 每次读取 GitHub 当前 branch 和实际受管文件，返回：

- `never`：没有适用于当前仓库的同步基准。
- `synced`：R2 与 GitHub 内容一致。
- `local-ahead`：只有 R2 相对基准变化。
- `remote-ahead`：只有 GitHub 相对基准变化。
- `conflict`：两边相对基准都变化且内容不同。

已连接时可以手动选择推送或拉取；安全方向直接执行，其他方向先确认覆盖目标。取消确认不会发起同步。远端旧格式或无效数据仍不能拉取，需修正远端数据或确认以 R2 覆盖推送。

响应同时提供 local/remote/base revision、内容摘要、文件级 added/modified/deleted、`canPush`、`canPull` 和 `requiresResolution`。时间仅用于审计，不决定哪边覆盖哪边。

普通命令：

```text
POST /api/github-sync/push { expectedRevision, resolution: "safe" }
POST /api/github-sync/pull { expectedRevision, resolution: "safe" }
```

首次内容不同、方向相反或双方变化时返回 `409 SYNC_CONFLICT`。用户检查 diff 后才可提交同一命令并使用 `resolution: "overwrite"`：push 表示 R2 整体覆盖 GitHub 受管树，pull 表示 GitHub 整体覆盖 R2 业务数据。第一版不做逐文件或 JSON 字段级自动合并。

## 原子性与恢复

- Push 重新读取 remote head，创建一次 Git tree 和最多一个 commit，再以 `force: false` 更新 branch ref。远端并发变化返回冲突；可能产生的未引用 Git object 由 GitHub 回收，不进入分支历史。
- Pull 固定一个 remote commit，完整下载并校验路径、UTF-8、数量、大小、JSON schema、文件名和引用后，才以 expected R2 revision 发布完整 workspace。验证失败不会产生部分可见数据。
- Push 覆盖后可从 Git commit history 恢复；Pull 覆盖前的 R2 revision 仍在 retention 历史中，sync base revision 始终受保护。
- 空 private repository 可由首次 overwrite push 直接建立默认分支，不要求用户先手工创建 README commit。
- bucket/account 级恢复先通过 Cloudflare Access 打开后台初始化空工作区，再连接私有仓库并明确执行 pull。pull 固定远端 commit，完成结构校验后登记同步基准。

## API 清单

```text
GET    /api/github-sync
PUT    /api/github-sync/connection
DELETE /api/github-sync/connection
POST   /api/github-sync/push
POST   /api/github-sync/pull
```

所有接口需要 Cloudflare Access。浏览器通过 typed API client 调用，GitHub 凭据保存在 Worker 的私有存储内。
