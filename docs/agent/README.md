# Sing-Sub 全局开发规范

`docs/agent/` 仅维护两类文档（旧版本计划与历史记录通过 Git 追溯；根目录 README 为用户文档，长期运维见 [docs/operations](../operations)）：
- **全局开发规范**：本页 + [架构决策](./decisions.md)
- **本版本进行中**：[3.2.0-alpha.4 开发方案](./3.2.0-alpha.4-plan.md) + [当前进度台账](./progress.md)

---

## 1. 任务与交付流程

1. 动工前先读本页、[decisions.md](./decisions.md) 与 [progress.md](./progress.md)；影响长期架构或数据格式的决策先落盘 ADR。
2. 保持每个提交可构建；机械重构、行为变更与数据迁移分开审查；完成后更新 [progress.md](./progress.md)。
3. 生产部署、Secret 轮换、生产 R2 操作和发布须用户明确授权。历史 prerelease 不作为稳定发布，`3.0.0` 为代码回滚基线。
4. Git 提交信息、PR 标题/正文与合并提交统一使用极简英文。

## 2. 架构分层与安全

- **前端入口**：`index.html` → `src-react/main.tsx`。React 仅经 `src/api` typed client 访问 Worker，功能模块不得直连 R2、GitHub 或全局 `fetch`。
- **Worker 分层**：`domain` 独立；`application` 仅依赖 `domain`、`shared` 与 `ports`；HTTP 层负责认证、校验、用例调用与响应；跨层用明确 DTO，不传 R2/GitHub 原始对象或 React 状态。
- **API 契约**：成功 `{ data, meta? }`，失败 `{ error: { code, details?, requestId? } }`；错误码归 `shared`，文案在前端翻译；401 清登录态重认证，409 由用户选择重载、丢弃或显式覆盖。
- **敏感信息红线**：Toast、日志、错误与测试报告严禁泄露口令、PAT、Cookie、订阅 URL/Token 或私有正文。

## 3. 前端与依赖约束

- **技术栈**：React 19 + Mantine 9（改 UI 前查 `docs/agent/vendor/mantine-llms-full.txt` 与类型声明）+ Mantine Form/Zod + Zustand（跨页状态）+ CSS Modules（拖拽/编辑器/首帧主题）。禁用 Tailwind、CSS-in-JS、独立动画库与自研控件桥接。
- **交互与可访问性**：中英文 i18n 对齐；暗色首帧无白闪，尊重 reduced motion，过渡 ≤ 150 ms；触控目标 ≥ 44×44 px；320/390/412/768/1440 px 无横向溢出；按钮不嵌套；排序支持键盘、草稿与离开确认。
- **极简文案规范**：界面文案（菜单、按钮、表单标签、空态与报错）须极简、清晰、直白、不言自明；禁止滥用副标题、辅助说明、冗余注释或重复解释，只在存在不可逆风险或必要格式约束时保留一句短提示。
- **共享布局契约**：配置/资源/同步/设置共用页宽与标题起点；节点/模板/配置共用卡片与左对齐起点（回归须比对单卡与多卡）；Modal Header 统一类型/名称/备注/关闭按钮，预览与编辑原位切换且正文滚动与操作区独立。
- **编辑器与依赖**：JSON 编辑复用官方 CodeMirror 6，**仅进入编辑态才懒加载**。新增运行依赖须为 OSI 批准且无密钥/营收/续期限制的开源协议，更新锁文件并通过许可检查。

## 4. 验证门禁

- **全量验证**：`npm run verify`（lint、license、全量 typecheck、unit、integration、生产 build、三段 gzip 预算、生产 E2E）。改 Worker 入口、配置或部署流程补跑 `npm run worker:dry-run`。
- **隔离原则**：保存、迁移与权限测试使用隔离 Worker/内存 R2 与测试签名/JWKS，禁止触碰生产数据。
