# 当前进度（3.2.0-beta.5）

[开发方案](./3.2.0-beta.5-plan.md) · [架构决策](./decisions.md) · [全局规范](./README.md)

**已按 ADR-093 实施，本地全量验收通过。** 未访问生产数据。Beta 5 未新增临时兼容分支。

- Node 26.13.1 下 `npm run verify` 通过。单元与集成测试 281 项通过，生产构建浏览器测试 91 项通过、1 项按桌面 Chromium 限定跳过。许可、静态检查、类型、体积预算与同产物 Worker dry-run 通过。
- 审计删除无引用的 `SyncManifest` 类型、`orderedPrettyJson` 和 11 组双语词条。保留转换脚本使用的 schema 和回滚使用的 `readRevision`。
- 上线前核实独立归档。首次清理不再按数量保护旧修订，升级前无回滚目标的工作区尤其需要注意。外部实测见下表。

| 任务 | 状态与验收重点 |
| --- | --- |
| B5-01 文件命名 | 已实现。七种选择、本地跨日、改名后导入通过 |
| B5-02 最近完整导出 | 已实现。工作区共享完整导出记录，部分下载不覆盖，记录写入失败仍可下载 |
| B5-03 单步回滚 | 已实现。连续编辑、手动与定时刷新、重置令牌、凭据清退、上游失败、冲突重审和清理后撤销回滚通过 |
| B5-04 保留策略与精简审计 | 内存 R2 首次清理演练通过。复用工作区读取和摘要校验，取消数量参数与时间排序，保留 24 小时宽限、分页及每批删除前的 ETag 检查 |

## Beta 4 交接

[PR #82](https://github.com/Leovikii/sing-sub/pull/82) 已合并，[CI 通过](https://github.com/Leovikii/sing-sub/actions/runs/50595217996)。预发布版 `v3.2.0-beta.4` 指向 `7cfbdc3`，与 dev 的 `2a594df` 内容一致。上版完整方案和验收记录见该提交。267 项单元及集成测试、87 项 E2E 通过，1 项按计划跳过，同产物 Worker dry-run 通过。未核实生产自动部署。

## 结转 Beta 5 · 外部实测待验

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
| B3-15 | `r2-object-keys.ts` legacyRevision、`r2-workspace-store.ts` 的 MigrationPendingError、LoadedHead、bootstrap、read/readCurrent、loadHead/loadRevisionDocument、publish 过渡分支，`worker/routes/auth.ts` 初始化与 `worker/index.ts` Cron 保护 | 确认 v6 起点与归档回退 | 已标记，内存副本验证通过 |
| B3-15 | `r2-private-metadata-store.ts` finishMigration、`tests/integration/v5-migration.test.ts` 含内联夹具 | 目标实例私有对象清理、订阅与刷新验收 | 已标记，模拟并发与中断重试通过 |
| B3-15 | `scripts/convert-v4.mjs`、`shared/schemas/sync-manifest.schema.ts`、`tests/unit/convert-v4.test.ts` 含内联夹具 | 完成旧仓库导出与恢复 | 已标记，本地转换测试通过 |
| B3-16 | 旧设置接口 | 旧请求安全拒绝 | 未引入，已验证 |
| B4-02 | `TEMP-COMPAT[B4-02][remove-before=3.2.0]`，`shared/backup.ts` 的 parseBackup 旧头、章节、类型与排序分支，`tests/unit/backup.test.ts` 的 converts v1 与 `tests/integration/remote-nodes.test.ts` 的 restores mixed v1 内联样例 | 旧文件转存、混排与恢复验收后，与 B3-15 一并清退 v1 读取、排序适配、调用点、专用测试和夹具，保留未知版本拒绝测试 | 已标记，默认及混合顺序转换、隔离恢复后重新导出 v2 通过。存量文件转存待确认 |

- [ ] 完整归档已在隔离环境验证恢复，目标工作区迁移和收尾已验收。
- [ ] 过渡实现、调用点、开关、专用测试和夹具已清除，以上各项已核销或确认未引入。
- [ ] 正式版标记扫描零残留，复查旧入口和构建产物，现行格式回归、全量验证及 Worker dry-run 通过。
