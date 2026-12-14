# 当前进度台账（3.2.0-beta.1）

方案见 [3.2.0-beta.1-plan.md](./3.2.0-beta.1-plan.md) · 规范见 [README.md](./README.md) & [decisions.md](./decisions.md)（`3.2.0-alpha.4` 已生产验收关闭，历史记录通过 Git 追溯）。

---

## 1. 进度总览

| 领域 | 状态 | 说明 |
| --- | --- | --- |
| 退出 `alpha.3 → alpha.4` 过渡兼容（`B1-01`） | DONE | 移除 `nodesPath`/`legacyNodesPath`、旧节点结构只读兼容、明文 PAT 与 `srsCompiler` 剥离 |
| 删除后端死路由、死字段与闲置恢复代码（`B1-02`） | DONE | 删 `GET /api/settings`、`GET /api/preview/:name`、`annotations`、`migration`、多余 `PublicUserSettings` 字段与 `recoverHead`、`restore`、`listRevisions` |
| 前端出站排序删除、交互优化与死词条清理（`B1-03`） | DONE | 删 `display.outboundOrder` 前后端、优化远程预览加载与底栏布局、改规则「清空」并删 6 条死词条 |
| 版本切换与全量门禁（`B1-04`） | DONE | 切至 `3.2.0-beta.1` 并通过 `npm run verify` 与 `npm run worker:dry-run` |

---

## 2. 本版本任务台账

- [x] **B1-01 退出 `alpha.3 → alpha.4` 过渡兼容**：移除 `normalizeNodePaths`、`legacyNodesPath`、裸数组/单对象节点只读兼容、明文 PAT 读取与 `credentials.json` `srsCompiler` 剥离及专属测试（保留 `base = null` 通用容错与 `/rules/*` 显式 404）。
- [x] **B1-02 删除后端死代码与多余字段**：删 `GET /api/settings`、`GET /api/preview/:name`、`entityMetadataSchema.editor.annotations`、`migrationMetadataSchema`/`migration`（按 ADR-083 先验原始摘要，再忽略退役字段）、`R2WorkspaceStore.recoverHead`；`PublicUserSettings` 收敛为 `{ subToken }`（保留 R2 快照旧 settings 字段兼容读）。
- [x] **B1-03 前端多余设计删除与交互优化**：删 `ProfilesPage.tsx` 的 `OutboundFilterList`/`filterOrderDirty` 与后端 `operation: 'display'`/`metadata.display`；优化 `ResourcesPage.tsx` 远程「预览」加载 `<Loader />` 与「立即更新」移至底栏左侧；`ProfilesPage.tsx` 规则删除按钮改为中性「清空」；删 6 条死 i18n 词条并同步测试。
- [x] **B1-04 切版本与全量门禁**：更新 `package.json`/`package-lock.json` 为 `3.2.0-beta.1`，跑通 `npm run verify`（含生产 E2E 与包体积检查）与 `npm run worker:dry-run`，更新下方验证基线。

---

## 3. 验证基线（2026-12-14，`3.2.0-beta.1` 本地验收通过）

- `npm run verify` 通过。Lint、许可、全量类型检查、182 项单测、74 项集成、生产构建及体积检查均通过。生产构建 E2E 通过 93 项，按既有配置跳过移动端 500 卡片用例，桌面 Chromium 已覆盖。
- gzip 体积为普通应用 JS `272.94 / 285.81 KiB`、CodeMirror `114.46 / 120.00 KiB`、总 JS `387.40 / 405.81 KiB`、CSS `34.16 / 40.00 KiB`。
- `npm run worker:dry-run` 通过，Worker gzip `178.57 KiB`。未部署、发布或操作生产 R2。
