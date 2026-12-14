# 当前进度台账（3.2.0-alpha.4）

方案见 [3.2.0-alpha.4-plan.md](./3.2.0-alpha.4-plan.md) · 规范见 [README.md](./README.md) & [decisions.md](./decisions.md)（历史里程碑通过 Git 追溯）。

---

## 1. 进度总览

| 领域 | 状态 | 说明 |
| --- | --- | --- |
| 远程订阅、sing-box 1.14 转换、多节点集与审计修复（`A4-01`–`A4-17`） | LOCAL_VERIFIED | 主功能与 7 项审计修复全部落地并通过单测/集成/构建/包体积验证 |
| `3.1.6` / `alpha.1` 兼容退场（`A4-18`–`A4-20`，ADR-081） | LOCAL_VERIFIED | 仅支持 workspace v5 与 sync v4，保留 alpha.3 到 alpha.4 过渡读取和旧路由 404 |
| UI 极简文案与交互收口（`A4-21`） | LOCAL_VERIFIED | 精简双语提示、卡片与弹窗，窄屏缩短远程快捷入口以保留编辑器懒加载 |
| 每日 Cron 收敛与自动更新上限（`A4-24`） | LOCAL_VERIFIED | 合并单条每日 Cron、周期改 `24/72/168h`、自动更新上限 10 个 + 并发/DoH 去重/40 子请求兜底 |
| 全量门禁（`A4-22` / `A4-25`） | LOCAL_VERIFIED | 全量验证与 Worker 打包预检通过 |
| 生产验收（`A4-23`） | PENDING | 合并 main 后核验生产构建与匿名响应，真实订阅由用户确认 |

---

## 2. 本版本台账

- [x] **A4-18 删除离线迁移与 compat 目录**：移除 `scripts/prepare-workspace-upgrade.mjs`、`worker/compat/v3.1.6/`、`worker/compat/v3.2.0/`、`tests/integration/ruleset-upgrade.test.ts` 并精简运维文档。
- [x] **A4-19 收口 shared 与 Worker 旧兼容分支**：删 `shared/contracts/rulesets.ts`；清理 `workspace/metadata/sync-manifest` schema、`r2-workspace-store.ts`、`workspace-metadata.ts` 与 `worker/application/sync/` 中的 v3/v4、规则集/SRS、v2/v3 同步及 `compareLegacyKeys` 分支与专属测试（保留 `alpha.3 → alpha.4` 过渡兼容与 `/rules/*` 显式 404）。
- [x] **A4-20 移除前端 `LegacyOrderImport`**：删 `src-react/components/LegacyOrderImport.tsx` 及 `ProfilesPage`/`ResourcesPage` 引用、双语词条与测试。
- [x] **A4-21 UI 极简文案与交互收口**：修 `RepositorySettings` 断开弹窗文案并删常驻副标题；删 `SubscriptionSettings` 常驻 `rotateHint`、`EntityList` 排序可见说明与“无备注”文字；精简 `ResourcesPage` 顶部新建入口、`RemoteSummary` 与 `remote.keep`（移入 `placeholder`）；压缩冗长报错/提示词条、删 `profiles.description` 并同步中英文与 E2E 断言。
- [x] **A4-22 全量门禁复验**：运行 `npm run verify`（含生产 E2E）与 `npm run worker:dry-run`，更新下方验证基线。
- [x] **A4-24 每日 Cron 收敛、自动更新上限与 CI 精简**：`wrangler.toml`、`worker/index.ts`、`metadata.schema.ts`、`errors.ts`、`bind.ts`、`refresh.ts`、`fetch.ts`、`ResourcesPage.tsx`、`.github/workflows/ci.yml` — 合并为单条 `17 3 * * *` Cron；周期改 `0|24|72|168`；自动更新上限 10 个（`REMOTE_LIMIT`）；加 1h 到期宽限、并发抓取、单次 DoH 去重与 40 子请求预算兜底；CI 去掉 `push: [main]` 仅留 `pull_request: [main]` + `workflow_dispatch`，同步更新测试。
- [x] **A4-25 最终门禁复验**：`A4-24` 完成后重跑 `npm run verify` 与 `npm run worker:dry-run` 并更新验证基线。
- [ ] **A4-23 生产验收（待用户确认）**：alpha.3 生产验收已完成。上线后由用户实测 alpha.4 真实远程订阅抓取及每日 Cron。

### 已完成（2026-12-14）
- [x] **A4-01–A4-10**：多节点集 `nodesPaths` 与入站/出站隔离、节点结构校验、sing-box 1.14 转换引擎、SSRF/DoH、R2 加密凭据、订阅定时刷新与本地/远程前端交互。
- [x] **A4-11–A4-17**：修复 `hy2`/`trojan`/`anytls` `user:pass` 与缺省 443、`hy2` `obfs=none` 与多单位速率、粘贴导入追加防覆盖、无密码 TUIC v5、新建远程 `dirty`、弹窗刷新状态同步、`tls.ech.config_path` 拦截与 `AAAA` 容错。

---

## 3. 最新本地验证基线（2026-12-14）

- **测试与构建**：`npm run verify` 通过，172 单测、72 集成、93 项生产构建 E2E 通过，1 项桌面专属测试在移动端按配置跳过。`npm run worker:dry-run` 通过，Worker gzip 178.70 KiB。主线阶段 `sing-box 1.14.9 check` 已通过 9 协议 11 样例。
- **每日任务**：隔离测试覆盖 10 个自动名额与手动绑定、24 小时周期提前 1 小时的到期边界、并发上限 4、同域名 DNS 批内复用、40 次请求截断与延后补拉、CAS 冲突复用结果、刷新异常后保留及容量检查。
- **前端包体积**：普通应用 JS `273.23 / 285.81 KiB`、CodeMirror `114.46 / 120.00 KiB`、总 JS `387.69 / 405.81 KiB`、CSS `34.17 / 40.00 KiB` gzip。
