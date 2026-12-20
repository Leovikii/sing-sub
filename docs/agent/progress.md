# 当前进度（3.2.0-beta.7）

[开发方案](./3.2.0-beta.7-plan.md) · [架构决策](./decisions.md) · [全局规范](./README.md)

**方向已确认，尚未实施。** 每日检查一次、随时手动推送、仅公网 HTTPS。云端变化暂停，管理员决定拉取或覆盖。保留手动完整及部分模块备份。

| 任务 | 状态 | 关闭条件 |
| --- | --- | --- |
| B7-01 WebDAV 连接 | 待选型 | 对照原生 fetch 与客户端。记录许可、体积、CPU、条件请求和错误处理。隔离服务实测强 ETag、条件创建和覆盖保护，确认凭据安全 |
| B7-02 同步与调度 | 待开发 | 每日与手动共用判断。验证首次连接、暂停与恢复、云端删除、并发及提交结果不明。未变仅 HEAD，暂停无后台外连 |
| B7-03 恢复与冲突 | 待开发 | 复用完整 MD v2、脱敏差异、确认恢复和回滚。双端版本变化均重审。七种手动组合与部分恢复回归通过 |
| B7-04 备份页 | 待开发 | 两张卡片状态独立。验证连接、同步、冲突处理、重试、断开，中英文、键盘、触摸和五档宽度 |
| B7-05 性能与交付 | 待验证 | 记录增量读写和整体 Cron 预算，确认刷新、清理与同步故障隔离。交付依赖和代码取舍、隔离实测、全量验证、预检与升级说明 |

**外部验证待办**：尚无已验证的 WebDAV 服务及隔离 Worker 数据。用测试目录和合成备份记录服务版本、条件写响应、失败保护和实际 CPU。原生方案预期零新增依赖，客户端方案需列出直接及传递依赖，尚未选定。若新增过渡逻辑，登记任务号、路径、符号、退出条件和验证状态。

## Beta 6 交接

[PR #84](https://github.com/Leovikii/sing-sub/pull/84) 已合并，[CI 通过](https://github.com/Leovikii/sing-sub/actions/runs/50621290719)。[预发布版 v3.2.0-beta.6](https://github.com/Leovikii/sing-sub/releases/tag/v3.2.0-beta.6) 指向 main 的 `84bd472`，与 dev 的 `761d67f` 内容一致。[原计划与验收明细](https://github.com/Leovikii/sing-sub/tree/84bd472/docs/agent)可追溯。285 项单元及集成测试、93 项浏览器测试通过，1 项按条件跳过，Worker dry-run 通过。未核实生产自动部署。

继续使用 v6、MD v2 与单步回滚。原样保存零写入，手动导出状态查询两次 GET。主应用 gzip 285.74 / 285.81 KiB，新增连接界面须复测首屏及总体积。Beta 6 未新增兼容分支。从 Beta 4 或更早版本升级前仍须核对独立归档与首次清理范围。

## 结转 Beta 7 · 外部实测待验

以下缺少对应隔离实例、归档或真机。分别记录脱敏证据，不以 CI 和模拟结果代替。

| 来源 | 关闭条件 |
| --- | --- |
| B3-01/17 安装与升级 | 按[部署指南](../operations/release-and-recovery.md)核对官方创建页、命令和构建 Secret。隔离账号实测初装、授权失败安全重试、短期授权到期后升级，确认入口保护、订阅例外与原链接可用 |
| B3-02/03 登录回跳 | 邮箱、Passkey 回访与取消回退，核对有效会话与草稿恢复。固定浏览器和网络，对照自定义域名单入口及与 workers.dev 并存、单入口不可达，分别对照 Binding Cookie 和 Eager Redirect。记录跳转至初始化的时间线，根因未定，保留现有开关和 60 秒 JWKS 缓存 |
| B3-13/14 浏览器 | Safari 真机核对下载、编辑、选择文件、预览、删除确认、取消和恢复，覆盖断网与失效来源 |
| B3-15 迁移与回退 | 按[升级指南](../operations/workspace-upgrade.md)先验证完整 v5 独立归档与匹配代码、密钥可回退，再验目标实例唯一 v6 起点、私有收尾、内容与元数据、原订阅、手动与定时刷新、备份往返、保存及历史恢复与保留。回退前另存新修改，生产操作另需明确授权 |

## 3.2.0 正式版清退台账

登记格式为 `TEMP-COMPAT[任务号][remove-before=3.2.0]`。以下路径以仓库根目录为准，R2 模块位于 `worker/infrastructure/r2/`。每次切换 Beta / RC 必须结转未清项。清退后登记验证结果和对应提交。

| 任务 | 过渡逻辑及定位 | 清退条件 | 状态 |
| --- | --- | --- | --- |
| B3-15 | `legacy-v5.ts` 整体、`worker/lib/workspace-metadata.ts` 的 stripRetiredMetadata 与专用 isRecord | v5 及退役字段完成转换 | 已标记，隔离验证通过 |
| B3-15 | `r2-object-keys.ts` legacyRevision、`r2-workspace-store.ts` 的 MigrationPendingError、LoadedHead、bootstrap、readHead/readCurrent、loadHead/loadRevisionDocument 过渡分支，`worker/routes/auth.ts` 初始化与 `worker/index.ts` Cron 保护 | 确认 v6 起点与归档回退 | 已标记，内存副本验证通过 |
| B3-15 | `r2-private-metadata-store.ts` finishMigration、`tests/integration/v5-migration.test.ts` 含内联夹具 | 目标实例私有对象清理、订阅与刷新验收 | 已标记，模拟并发与中断重试通过 |
| B3-15 | `scripts/convert-v4.mjs`、`shared/schemas/sync-manifest.schema.ts`、`tests/unit/convert-v4.test.ts` 含内联夹具 | 完成旧仓库导出与恢复 | 已标记，本地转换测试通过 |
| B3-16 | 旧设置接口 | 旧请求安全拒绝 | 未引入，已验证 |
| B4-02 | `TEMP-COMPAT[B4-02][remove-before=3.2.0]`，`shared/backup.ts` 的 parseBackup 旧头、章节、类型与排序分支，`tests/unit/backup.test.ts` 的 converts v1 与 `tests/integration/remote-nodes.test.ts` 的 restores mixed v1 内联样例 | 旧文件转存、混排与恢复验收后，与 B3-15 一并清退 v1 读取、排序适配、调用点、专用测试和夹具，保留未知版本拒绝测试 | 已标记，默认及混合顺序转换、隔离恢复后重新导出 v2 通过。存量文件转存待确认 |

- [ ] 完整归档已在隔离环境验证恢复，目标工作区迁移和收尾已验收。
- [ ] 过渡实现、调用点、开关、专用测试和夹具已清除，以上各项已核销或确认未引入。
- [ ] 正式版标记扫描零残留，复查旧入口和构建产物，现行格式回归、全量验证及 Worker dry-run 通过。
