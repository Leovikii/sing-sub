# Sing-Sub 全局开发规范

`docs/agent/` 仅保留当前生效文档（旧计划与历史通过 Git 追溯；根目录 README 为用户文档，运维见 [docs/operations](../operations)）：
- **全局规范**：本页 + [架构决策](./decisions.md)
- **本版本进行中**：[3.2.0-beta.9 开发方案](./3.2.0-beta.9-plan.md) + [验收与进度](./progress.md)

---

## 1. 交付流程与设计标准（ADR-094）

1. 动工前必读本页、[decisions.md](./decisions.md) 与 [progress.md](./progress.md)；影响长期架构或数据格式的变更先落盘 ADR。
2. 保持每次提交可构建；机械重构、行为变更与数据迁移分开审查；完成后更新 [progress.md](./progress.md)。
3. 生产部署、Secret 轮换、生产 R2 操作和发版须用户明确授权。`3.0.0` 为回滚基线，预发布版不作为稳定版。
4. Git 提交信息、PR 标题/正文与合并提交统一使用极简英文。
5. **最简且高性能**：先保正确性、安全、一致性、可恢复性与可访问性，再按「删除无用逻辑 → 调数据结构消转换 → 复用已有实现 → 平台原生能力 → 最后才新增抽象/依赖」顺序设计。交付时列出删减/新增逻辑与回归证据，区分理论分析、隔离测试与端到端实测，标明未验证项。

### 临时兼容代码与正式版清退

- 仅在预发布阶段引入过渡兼容，所有分支、调用点、专用模块与测试旁必须标记：`TEMP-COMPAT[任务号][remove-before=目标正式版] 用途；删除条件`（同步登记到 [progress.md](./progress.md) 台账，跨 Beta/RC 全量结转）。
- 旧格式处理集中在迁移边界，新写入只用现行格式。**正式版发布前必须清零**（删除实现、调用点、开关、旧依赖、专用测试与夹具并扫描确认零残留），禁止只删注释或保留关闭开关。

## 2. 架构分层与安全

- **前端**：`index.html` → `src-react/main.tsx`。React 仅经 `src/api` 访问 Worker，功能模块禁直连 R2 或全局 `fetch`。
- **Worker**：`domain` 独立；`application` 仅依赖 `domain`、`shared` 与 `ports`；HTTP 层负责认证、校验、用例调用与响应；跨层用明确 DTO，不传 R2 原始对象或 React 状态。
- **API 契约**：成功 `{ data, meta? }`，失败 `{ error: { code, details?, requestId? } }`；错误码归 `shared`，文案在前端翻译；401 按 ADR-088 区分重新认证与配置异常；409 由用户决定重载、丢弃或显式覆盖。
- **敏感信息红线**：Toast、日志、错误与测试报告严禁泄露口令、Cookie、订阅 URL/Token 或私有正文。

## 3. 前端与 UI 规范

- **Mantine 9 强约束（防凭记忆猜测）**：新增或修改任何 Mantine 组件、样式 API、主题或表单前，**必须先查阅在线索引 https://mantine.dev/llms.txt 并打开对应组件文档**；离线或网络受限时改读 `node_modules/@mantine/*` 类型声明。严禁凭旧版记忆猜测 Mantine 9 props。
- **技术栈**：React 19 + Mantine 9 + Mantine Form/Zod + Zustand（跨页状态）+ CSS Modules（拖拽/编辑器/首帧主题）。禁用 Tailwind、CSS-in-JS、独立动画库与自研控件桥接。
- **编辑器与依赖**：JSON 编辑复用 CodeMirror 6，**仅进入编辑态才懒加载**。新增运行依赖须为 OSI 批准且无密钥/营收/续期限制的开源协议，更新锁文件并通过 `npm run check:licenses`。
- **交互与布局**：中英文 i18n 对齐；暗色首帧无白闪，尊重 reduced motion，过渡 ≤ 150 ms；触控目标 ≥ 44×44 px；320/390/412/768/1440 px 无横向溢出；按钮不嵌套；排序支持键盘、草稿与离开确认。主导航各页共用页宽与标题起点；节点/模板/配置共用卡片与左对齐起点；Modal Header 统一类型/名称/备注/关闭按钮，预览与编辑原位切换。
- **文案**：同语言内概念固定用词，菜单与页标题同名，按钮用「动作 + 对象」，确认按钮写明动作。优先改清标签，省略重复副标题与注释；错误提示一句指出问题和下一步。

## 4. 验证门禁

- **版本与运行环境**：仅使用 Node.js 26.x（`.node-version` + `engine-strict`）。升级 `package.json` 版本时同步更新中英文 README 的 Shields.io 静态徽章（连字符写 `--`，由单元测试离线核对）。升级依赖后核对 `npm ci --strict-peer-deps` 与 `npm audit`。
- **全量验证**：`npm run verify`（lint、license、全量 typecheck、unit、integration、生产 build、gzip 预算、生产 E2E）。改 Worker 入口、配置或部署流程须做预检：源码与产物未变时用 `npm run worker:check-bundle`，独立运行用 `npm run worker:dry-run`。
- **浏览器测试与隔离**：本地最多 4 个并行进程，CI 使用 2 个；单独复查用 `npm run test:e2e -- --workers=1`。测试仅使用隔离 Worker/内存 R2 与测试签名/JWKS，禁止触碰生产数据。
