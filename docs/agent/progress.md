# 当前进度

当前版本：`3.2.0-alpha.3` · 计划见 [3.2.0-alpha.3 开发计划](./3.2.0-alpha.3-plan.md) · 架构决策见 [decisions.md](./decisions.md)。

---

## 1. 领域进度总览

| 领域 | 状态 | 当前进展 | 剩余缺口 |
| --- | --- | --- | --- |
| 认证与会话（Access & Auth） | IN_PROGRESS | 分层会话、常驻对账、JWT 容错、续期提示与草稿设置保留已落地，并发 JWKS 刷新测试通过 | 隔离账号实测 |
| 安全与边缘防护（Security & Edge） | LOCAL_VERIFIED | PAT 重连和断开恢复、GitHub 树 SHA 校验、静态 CSP 与缓存响应头已通过本地验证 | 隔离环境复核 |
| 存储、同步与构建（Storage & Sync） | LOCAL_VERIFIED | 原子引用、构建器、码点哈希、R2 Cron、GraphQL 重试与单 Blob 回退已通过本地验证 | 隔离环境复核 |
| 前端与编辑器（Frontend & Editor） | LOCAL_VERIFIED | `urltest`、共享过滤、CodeMirror 高亮与防抖、连接页随 revision 刷新已通过本地验证 | 持续跟踪 500 卡排序性能 |
| 交付、脚本与 CI（Delivery & CI） | LOCAL_VERIFIED | 脚本读 `wrangler.toml` / R2 API / 信号清理、CSS 40 KiB 预算、CI 与死代码清理已过本地门禁 | 真实 Cloudflare 部署验收 |
| 隔离验收与兼容退场（Retirement） | IN_PROGRESS | 合成旧工作区、3.1.6/alpha.1 历史恢复与离线 CLI 回归均通过 | 隔离账号实测 + 真实迁移副本复核后删除 3.1.6/alpha.1 兼容 |

---

## 2. 发布前待办清单（单一追踪源）

### P0 · 合入/部署前必改
- [x] **#1 密钥轮换解锁 GitHub 同步**：`worker/infrastructure/r2/r2-private-metadata-store.ts`、`manage-sync-connection.ts` — `read()` 增加允许不可解密 PAT 的读取模式（返回 `etag` 与非 PAT 字段），供重连/断开覆写使用
- [x] **#2 修复连接页重置 Token 误显未连接**：`src-react/features/settings/RepositorySettings.tsx`、`stores/sync.ts` — 订阅 `workspace.revision` 重拉同步状态，重拉期间保留上一次连接态或加载态
- [x] **#3 修复 CSP 拦截 CodeMirror 错误波浪线**：`public/_headers` — `img-src` 增加 `data:` 放行 `@codemirror/lint` 内联 SVG
- [x] **#4 修复 SPA 根路径缓存头**：`public/_headers` — 补充 `/` 路径设置 `Cache-Control: no-cache`

### P1 · 建议本轮一并完成
- [x] **#5 恢复 GraphQL 批量拉取瞬时重试**：`worker/infrastructure/github/github-sync-gateway.ts` — `githubFetch` 将只读 `POST /graphql` 纳入 `429/502/503/504` 与超时重试
- [x] **#6 补齐草稿弹窗重登失败提示**：`src-react/app/BootstrapBoundary.tsx` — `resume()` 仅静默 `AbortError`，未登录时提示 `NOT_AUTHENTICATED`
- [x] **#7 加固真实 Cloudflare Access API 兼容**：`scripts/configure-cloudflare-access.mjs` — 组织 `PUT` 剔除只读字段；`readAdministratorPolicy` 同步放行 `same_as_app`
- [x] **#8 补齐 4 处高风险新分支测试**：`worker/index.ts` `scheduled` Cron、`cloudflare-access.ts` 并发强制刷新、`github-sync-gateway.ts` GraphQL 回退 `readBlob`、`stores/sync.ts` revision 自动失效

### P2 · 收尾与真实环境验收
- [x] **#9** `src-react/stores/session.ts`：`preservingDraft` 期间 `clear()` 保留 `settings`
- [x] **#10** `github-sync-gateway.ts` `readTree` 校验 `entry.sha` 为 `/^[a-f0-9]{40,64}$/`；`src-react/app/session.ts` 末尾 `import` 移回顶部
- [x] **生产部署修复**：`2674489` 构建完成，组织 `PUT` 返回 `400 / 12062`。`b5a6b33` 改用仅更新 `session_duration` 的 `PATCH`，回读确认并通过幂等回归。Cloudflare 生产构建成功。匿名实测 `ss.vkio.org` 首页、静态图标及后台 API 均跳转 Access，无效订阅返回 `404 NOT_FOUND` 并带有 Alpha.3 的同源 CSP。真实管理员登录与既有订阅刷新待实测。
- [ ] **隔离账号实测**：验证全新组织、OTP + Passkey 自动唤起、分层长会话、多管理员、旧订阅刷新、自定义域名与常驻重跑幂等性
- [ ] **兼容代码退场**：核对真实迁移副本与 [3.1.6 兼容退场清单](./3.2.0-alpha-plan.md#既有-316-兼容退场清单) 后，删除 `scripts/prepare-workspace-upgrade.mjs`、`worker/compat/v3.2.0`、`worker/compat/v3.1.6`、旧快照/同步兼容与 `LegacyOrderImport`

---

## 3. 最新本地验证基线（2026-12-08）

- **测试与检查**：`lint`、`check:licenses`、全量 `typecheck`、138 项单测、64 项集成测试、`npm run worker:dry-run`（Worker 118.75 KiB gzip）均通过。生产构建 E2E 共 85 项通过，1 项按现有配置仅在桌面运行。连接页新增用例调整移动端入口后在两个 Chromium 项目复跑通过，Firefox 因沙箱注册表限制在沙箱外复跑 10 项通过。
- **静态响应头**：本地 Workerd 读取生产静态文件，确认 `/` 返回 200、`/index.html` 返回 307 到 `/`，两者均返回 `Cache-Control: no-cache`。哈希 JS 响应保留一年不可变缓存，CSP 允许 `img-src` 的 `data:`，`connect-src` 仍限同源。
- **客户端包体积**：普通应用 JS `279.22 / 285.81 KiB`、CodeMirror `114.46 / 120.00 KiB`、总 JS `393.68 / 405.81 KiB`、CSS `34.17 / 40.00 KiB` gzip。
- **历史恢复与基准**：3.1.6（20 项）与 alpha.1（21 项）历史恢复测试及合成 v3 订阅兼容性在内存 R2 复验通过；桌面 Chromium 500 卡排序至发出保存耗时 `6.88s`（持续关注）。
- **未覆盖项**：真实 Cloudflare Zero Trust、隔离 R2 和真实迁移副本待复核。完成隔离验收后再执行兼容代码退场。

---

## 4. 历史里程碑归档（alpha.1 / alpha.2）

| 里程碑 | 状态 | 交付摘要 |
| --- | --- | --- |
| `3.2.0-alpha.1`（2026-12-04） | DONE（隔离实测转入 `alpha.3`） | 完成规则集/SRS 退场、workspace v5 / sync v4、Cloudflare Access JWT 鉴权、独立 Zero Trust Token 自动化部署与离线升级工具；118 单测 / 52 集成 / 67 E2E 通过 |
| `3.2.0-alpha.2`（2026-12-04） | DONE | 修复共享卡片单卡/多卡对齐、配置冲突与请求时序、双语部署与运维文档；121 单测 / 52 集成 / 76 E2E 通过 |
