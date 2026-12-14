# 当前进度台账（3.2.0-alpha.4）

方案见 [3.2.0-alpha.4-plan.md](./3.2.0-alpha.4-plan.md) · 规范见 [README.md](./README.md) & [decisions.md](./decisions.md)（历史里程碑通过 Git 追溯）。

---

## 1. 进度总览

| 领域 | 状态 | 说明 |
| --- | --- | --- |
| 远程订阅、sing-box 1.14 转换、多节点集与审计修复（`A4-01`–`A4-17`） | LOCAL_VERIFIED | 主功能与 7 项审计修复全部落地并通过单测/集成/构建/包体积验证 |
| `3.1.6` / `alpha.1` 兼容退场（`A4-18`–`A4-20`，ADR-081） | LOCAL_VERIFIED | 仅支持 workspace v5 与 sync v4，保留 alpha.3 到 alpha.4 过渡读取和旧路由 404 |
| UI 极简文案与交互收口（`A4-21`） | LOCAL_VERIFIED | 精简双语提示、卡片与弹窗，远程快捷入口已由 A4-27 统一为单一新建按钮 |
| 每日 Cron 收敛与自动更新上限（`A4-24`） | LOCAL_VERIFIED | 合并单条每日 Cron、周期改 `24/72/168h`、自动更新上限 10 个 + 并发/DoH 去重/40 子请求兜底 |
| 生产修复与交互统一（`A4-26`–`A4-30`） | LOCAL_VERIFIED | `cloudflare:sockets` 支持公网裸 IP/非标端口、统一新建/预览试转换/弹窗导入/明文链接框、README 版本徽章、凭据/旧基线一次性过渡修复 |
| 全量门禁（`A4-22` / `A4-25` / `A4-29`） | LOCAL_VERIFIED | 本轮全量验证与 Worker 打包预检通过 |
| 生产验收（`A4-23`） | PENDING | 合并 main 后复测公网 IP 示例链接与每日 Cron |

---

## 2. 本版本台账

- [x] **A4-18 删除离线迁移与 compat 目录**：移除 `scripts/prepare-workspace-upgrade.mjs`、`worker/compat/v3.1.6/`、`worker/compat/v3.2.0/`、`tests/integration/ruleset-upgrade.test.ts` 并精简运维文档。
- [x] **A4-19 收口 shared 与 Worker 旧兼容分支**：删 `shared/contracts/rulesets.ts`；清理 `workspace/metadata/sync-manifest` schema、`r2-workspace-store.ts`、`workspace-metadata.ts` 与 `worker/application/sync/` 中的 v3/v4、规则集/SRS、v2/v3 同步及 `compareLegacyKeys` 分支与专属测试（保留 `alpha.3 → alpha.4` 过渡兼容与 `/rules/*` 显式 404）。
- [x] **A4-20 移除前端 `LegacyOrderImport`**：删 `src-react/components/LegacyOrderImport.tsx` 及 `ProfilesPage`/`ResourcesPage` 引用、双语词条与测试。
- [x] **A4-21 UI 极简文案与交互收口**：修 `RepositorySettings` 断开弹窗文案并删常驻副标题；删 `SubscriptionSettings` 常驻 `rotateHint`、`EntityList` 排序可见说明与“无备注”文字；精简 `ResourcesPage` 顶部新建入口、`RemoteSummary` 与 `remote.keep`（移入 `placeholder`）；压缩冗长报错/提示词条、删 `profiles.description` 并同步中英文与 E2E 断言。
- [x] **A4-22 全量门禁复验**：运行 `npm run verify`（含生产 E2E）与 `npm run worker:dry-run`，更新下方验证基线。
- [x] **A4-24 每日 Cron 收敛、自动更新上限与 CI 精简**：`wrangler.toml`、`worker/index.ts`、`metadata.schema.ts`、`errors.ts`、`bind.ts`、`refresh.ts`、`fetch.ts`、`ResourcesPage.tsx`、`.github/workflows/ci.yml` — 合并为单条 `17 3 * * *` Cron；周期改 `0|24|72|168`；自动更新上限 10 个（`REMOTE_LIMIT`）；加 1h 到期宽限、并发抓取、单次 DoH 去重与 40 子请求预算兜底；CI 去掉 `push: [main]` 仅留 `pull_request: [main]` + `workflow_dispatch`，同步更新测试。
- [x] **A4-25 最终门禁复验**：`A4-24` 完成后重跑 `npm run verify` 与 `npm run worker:dry-run` 并更新验证基线。
- [x] **A4-26 公网裸 IP 与非标端口抓取**：`worker/infrastructure/subscription/fetch.ts`、`tests/unit/subscription-fetch.test.ts` — 对公网裸 IP 或非标 HTTPS 端口改走 `cloudflare:sockets`（`secureTransport: 'on'`）发送最小 HTTP/1.1 GET（支持 `Content-Length`/`chunked`/重定向/`Subscription-Userinfo`，保持 TLS 校验、SSRF、超时、体积与 40 次预算）并补单测。
- [x] **A4-27 节点页与 Modal 交互统一**：`src-react/features/resources/ResourcesPage.tsx`、`src/i18n/messages/`、`tests/e2e/react.smoke.spec.ts` — 删除独立「新建远程订阅」按钮仅留统一「新建」；订阅链接改 `type="url"` 明文输入框；删除独立「试转换」按钮并融入「预览」标签自动触发；「粘贴导入」改为独立轻量次级 Modal；同步词条与 E2E。
- [x] **A4-28 主 README 版本联动**：`README.md`、`README_zh-CN.md` — 替换为 Shields.io `github/package-json/v/Leovikii/sing-sub/main` 动态版本徽章。
- [x] **A4-30 凭据与旧基线一次性过渡修复（下版退场）**：`worker/infrastructure/r2/r2-private-metadata-store.ts`、`worker/application/sync/sync-workspace.ts` — 读 `credentials.json` 剥离遗留 `srsCompiler`（带 `shortcut:` 标记）；旧 `baseWorkspaceRevision` 不可读或摘要不匹配时降级 `base = null` 引导推送/拉取重建并补集成测试。
- [x] **A4-29 全量门禁复验**：`A4-26`–`A4-30` 完成后重跑 `npm run verify` 与 `npm run worker:dry-run` 并更新验证基线。
- [ ] **A4-23 生产验收（待用户确认）**：alpha.3 生产验收已完成。上线后由用户复测公网 IP 示例订阅抓取与每日 Cron。

### 已完成（2026-12-14）
- [x] **A4-01–A4-10**：多节点集 `nodesPaths` 与入站/出站隔离、节点结构校验、sing-box 1.14 转换引擎、SSRF/DoH、R2 加密凭据、订阅定时刷新与本地/远程前端交互。
- [x] **A4-11–A4-17**：修复 `hy2`/`trojan`/`anytls` `user:pass` 与缺省 443、`hy2` `obfs=none` 与多单位速率、粘贴导入追加防覆盖、无密码 TUIC v5、新建远程 `dirty`、弹窗刷新状态同步、`tls.ech.config_path` 拦截与 `AAAA` 容错。

---

## 3. 最新本地验证基线（2026-12-14）

- **测试与构建**：`npm run verify` 通过，183 单测、77 集成、93 项生产构建 E2E 通过，1 项桌面专属测试在移动端按配置跳过。`npm run worker:dry-run` 通过，Worker gzip 180.16 KiB。主线阶段 `sing-box 1.14.9 check` 已通过 9 协议 11 样例。
- **本轮验收**：本地 workerd 加载 `cloudflare:sockets`，通过模拟连接验证 TLS 选项、请求写入、分块解码与关闭。实际公网 IP 连接、证书匹配与每日 Cron 留待生产复测。凭据和同步使用内存 R2，覆盖旧字段清理、基线丢失及摘要不符时显式推送和拉取。桌面与移动端验证了预览失败保留输入、未改动时复用已保存 JSON 及独立导入弹窗。双语 README 徽章实测返回 HTTP 200，显示 `v3.2.0-alpha.4`。
- **每日任务**：隔离测试覆盖 10 个自动名额与手动绑定、24 小时周期提前 1 小时的到期边界、并发上限 4、同域名 DNS 批内复用、40 次请求截断与延后补拉、CAS 冲突复用结果、刷新异常后保留及容量检查。
- **前端包体积**：普通应用 JS `273.31 / 285.81 KiB`、CodeMirror `114.45 / 120.00 KiB`、总 JS `387.76 / 405.81 KiB`、CSS `34.17 / 40.00 KiB` gzip。
