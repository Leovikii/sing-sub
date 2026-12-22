# 当前进度（3.2.0-beta.7）

[开发方案](./3.2.0-beta.7-plan.md) · [架构决策](./decisions.md) · [全局规范](./README.md)

**专属目录、PROPFIND 和按需业务比较已通过本地全量回归及真实目录探测。** 云端 Worker 预算待验，未部署或发布。

| 任务 | 状态 | 关闭条件 |
| --- | --- | --- |
| B7-01 WebDAV 连接 | 已通过真实目录探测 | 自动创建或复用 `sing-sub/`，不重复嵌套。自动清理本次探测文件。用 PROPFIND 验证目录和强 ETag，验证条件创建与覆盖保护 |
| B7-02 同步与调度 | 已通过隔离测试 | 未变仅一次 Depth 0 PROPFIND，暂停无后台外连。有效 PUT 回执直接记账，换标签后才下载比较，回归并发、断开与提交结果不明 |
| B7-03 恢复与冲突 | 已通过隔离测试 | 预览、确认拉取均核对 GET 前后版本，确认时变化须重审。回归脱敏、回滚、七种手动组合及部分恢复 |
| B7-04 备份页 | 已通过浏览器回归 | 显示最终备份路径，不加模式开关。覆盖、断开及清理失败提示准确，回归中英文、键盘、触摸和五档宽度 |
| B7-05 性能与交付 | 本地通过，云端预算待验 | 分别测未变、上传及按需比较的请求数与整体 Cron 预算，核对 XML 解析安全、依赖与体积。更新使用及升级说明，重跑全量门禁与同产物预检 |

### Beta 7 简化方案验收（2026-12-22）

- Node 26.13.0，`npm ci --strict-peer-deps` 通过。新增 Worker 端 `@xmldom/xmldom@0.9.12`（MIT，无传递依赖），用于按 DAV 命名空间和属性状态解析响应。生产及全量依赖审计均为 0 项漏洞。
- `TEST_WEBKIT=1 npm run verify` 通过，含 320 项单元与集成测试（35 项 WebDAV）。浏览器 97 项通过，移动端跳过仅桌面运行的 500 卡片排序。WebKit 首次回归中连接弹窗未填入地址，单独复测两次通过。增加点击及焦点断言后，完整回归中 Chromium 桌面和移动、Firefox、WebKit 的连接与冲突流程均通过。
- gzip 主应用 285.58 / 285.81 KiB，编辑器 115.31 / 120 KiB，总 JS 400.88 / 405.81 KiB，CSS 39.56 / 40 KiB。同产物 `npm run worker:check-bundle` 通过，Worker gzip 266.78 KiB。未操作生产 R2。
- 本机 Miniflare / workerd 配合内存 R2 和模拟 DNS、DAV 服务验证建目录、探测清理、创建、未变检查、同内容换标签及下一轮未变检查。模拟服务延迟 12 秒，PROPFIND 在约 10.05 秒返回可重试结果。
- 每轮从连接对象取一次加密凭据，活跃时解密一次并复用。按订阅刷新外部请求上限 40 加 DNS 2，未变、正常上传、稳定换标签比较分别合计 43、44、45 次外部请求。读时标签变化再加 2 次，失败复查再加 1 次，合计最多 48 次，此处不计 R2。暂停或未连接仅多读一次连接对象。
- Node 模拟请求和内存 R2，单位为平均墙钟 / 进程 CPU 毫秒。空工作区未变检查 100 次为 0.67 / 0.93，含完整空订阅 Cron 为 0.95 / 1.40。复用快照，模板文本 1 KiB、100 KiB、1 MiB 各 20 次，上传为 0.67 / 1.60、0.83 / 2.35、2.72 / 3.10，同内容换标签比较为 0.76 / 0.80、1.42 / 2.35、5.55 / 6.25。1 MiB 样本上传与比较前后平均堆增量约 924 / 1199 KiB，受 GC 影响，不能推算峰值。进程 CPU 含测试框架开销。真实 Worker 上含订阅刷新的 10 ms CPU 预算与峰值内存仍待测。

### 授权目录补充实测（独立请求，非 Worker 端到端验收）

- 授权目录已有的随机测试文件，未新增写入。HEAD、GET 仍缺少 ETag。两次 `PROPFIND Depth: 0` 返回 207，成功属性中的 `DAV:getetag` 具有强 ETag 语法且两次一致。HEAD、GET 携带错误 If-Match 或匹配的 If-None-Match 仍返回 200，不能依赖读取条件判断版本。
- 后续三轮仅操作新建的随机合成文件。条件创建返回 201，使用 PROPFIND 取得的当前 ETag 做 If-Match 更新返回 204，过期标签与重复创建均返回 412。同大小不同内容可区分。两个请求使用同一版本并发覆盖时，一次 204、一次 423。三个文件均在核对归属后删除并复查 404，未触碰实际备份。
- 连续三次写入后，约 6 秒内多次 PROPFIND 的标签保持不变。首次 GET 后内容正确但标签变化，再次 GET 后标签稳定。曾用变化前的 PUT 回执进行条件更新，返回 412。上传回执可作为当次版本。后续标签变化仅触发业务比较。标签变化的服务端原因未确认。
- Worker 传输模块在 Node 测试中使用授权目录和随机合成文件。专属目录从 404 经 MKCOL 201 到 PROPFIND 207。文件创建 201、更新 204、重复创建与过期覆盖均 412，清理 DELETE 204，复查 404。未访问实际备份。真实超时、其他服务兼容性及隔离 Worker 预算仍待验证。

### 方案参考

- [ServerBox v1.0.2155 的同步基线](https://github.com/lollipopkit/ServerBox/blob/v1.0.2155/lib/core/sync/sync.dart#L421-L448)及其固定版本的 [fl_lib WebDAV 适配器](https://github.com/lollipopkit/fl_lib/blob/998cb72186fffebc3fec9e58035203439a0bb3ee/lib/src/core/sync/webdav.dart#L101-L164)使用独立目录、属性查询和双端版本判断。其主备份调用普通 `writeFile`，ETag 用于跳过未变同步。Sing-Sub 继续要求条件写与人工处理冲突，不照搬自动合并、增量日志或 [12 小时检查点过期](https://github.com/lollipopkit/fl_lib/blob/998cb72186fffebc3fec9e58035203439a0bb3ee/lib/src/core/sync/base.dart#L100-L116)。

### Beta 7 首轮验收证据（调整前，直接写入输入目录）

- 2026-12-22，Node 26.13.0，`TEST_WEBKIT=1 npm run verify` 通过。301 项单元与集成测试（含 16 项 WebDAV），生产构建浏览器 97 项通过，移动端按条件跳过仅桌面运行的 500 卡片排序。WebDAV 在 Chromium 桌面及移动、Firefox、WebKit 均通过，含中英文、五档宽度、键盘、触摸、断网重试与冲突重审。同产物 `npm run worker:check-bundle` 通过（gzip 216.59 KiB）。未部署、未操作生产 R2、未发布。

- 构建对照（gzip level 9，本机 Vite 按各自分块配置重建 Beta 6 与当前产物，按静态导入依赖累计 JS，非网络耗时）：原有分块加入功能后 287.53 KiB，超过预算。合并配置和资源路由共享的校验、编辑界面，保持备份、设置与 CodeEditor 独立懒加载。主应用 285.73 → 285.33 KiB（预算 285.81），入口 200.51 → 201.45 KiB，配置页冷启动 272.07 → 277.25 KiB（5 → 4 个 JS 文件），备份页 247.86 → 249.74 KiB。代价是首次配置页多加载资源操作代码，切换两页无额外路由 JS。总 JS 400.64 / 405.81 KiB，CSS 39.56 / 40 KiB。

- 原生 fetch 与 `webdav@5.12.0`（MIT，仅临时目录）使用相同模拟响应，均传递 If-Match。后者的 customRequest 将 401、412 转异常，未向 fetch 传递手动重定向选项，Node 入口还依赖 http/https Agent。Web 发行文件 gzip 53,469 B（非 Worker 产物）。本机 Node 26.13.0 模拟 10 万次 HEAD，原生 / 客户端 CPU 78 / 751 ms，墙钟 74 / 662 ms，不含网络。保留原生请求、强 ETag 探测和条件写，复用 DNS、流读取、加密密钥派生、备份校验、恢复及回滚。未新增项目依赖、兼容分支或数据迁移。
- 候选客户端临时安装含 14 个直接依赖（@buttercup/fetch、@nodable/entities、base-64、byte-length、entities、fast-xml-parser、hot-patcher、layerr、md5、minimatch、nested-property、node-fetch、url-join、url-parse），19 个间接依赖（@isaacs/nonrecursive-glob-match、anynum、balanced-match、brace-expansion、charenc、crypt、data-uri-to-buffer、fast-xml-builder、fetch-blob、formdata-polyfill、is-buffer、is-unsafe、node-domexception、path-expression-matcher、querystringify、requires-port、strnum、web-streams-polyfill、xml-naming）。
- 2026-12-22 授权目录，仅对随机合成文件操作。HEAD 404，条件创建 201 并返回强 ETag，错误 If-Match 与重复创建均为 412。后续 HEAD、GET 200 均无 ETag，指定 identity 也缺失。只识别到 Cloudflare 代理，上游产品与版本未知。首轮实现因此拒绝连接。未读写实际备份。兼容服务正向联调、真实超时与隔离 Worker 实测待验。
- 单次 Cron 增量：断开或暂停仅 1 次 R2 GET。正常未变读取连接和 head 各 1 次，解密 1 次，A/AAAA 各 1 次加 1 次 HEAD，零正文、导出和写入。推送复用同修订快照，否则另读 1 次正文，每个远程节点集按现有导出流程读 1 次凭据对象，另加 1 次 PUT 与 2 次 R2 条件写（预留、提交），写入不明时最多再核对 1 次 HEAD。订阅刷新外连上限 40，合计最多 45 次外连，不含 R2。未改变每日调度。
- 本机 Node 26.13.0、内存 R2、模拟 HTTP，无远程节点。下表为批次 CPU / 墙钟均值，堆为整批前后差，包含模拟记录与 GC 波动，非峰值。推送使用同修订已校验快照、单模板 ASCII 数据，计入模拟重置基线。不能据此认定 Worker 整体满足 10 ms，尤其大文件和订阅刷新叠加需实测。

| 样本 | 次数 | CPU ms | 墙钟 ms | 堆增量 MiB |
| --- | ---: | ---: | ---: | ---: |
| 未连接 | 500 | 0.032 | 0.001 | 0.70 |
| 未变 HEAD | 200 | 0.465 | 0.392 | 3.36 |
| 未变完整 Cron | 100 | 0.940 | 0.633 | 5.83 |
| 推送 1 KiB | 100 | 0.470 | 0.453 | 1.42 |
| 推送 1 MiB | 20 | 2.350 | 2.247 | 27.29 |
| 推送 7 MiB | 5 | 9.400 | 8.346 | 55.47 |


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
