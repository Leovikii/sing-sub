# Sing-Sub 全局开发规范

`docs/agent/` 仅维护两类文档（旧版本计划与历史记录通过 Git 追溯；根目录 README 为用户文档，长期运维见 [docs/operations](../operations)）：
- **全局开发规范**：本页 + [架构决策](./decisions.md)
- **本版本进行中**：[3.2.0-beta.3 开发方案](./3.2.0-beta.3-plan.md) + [当前进度台账](./progress.md)

---

## 1. 任务与交付流程

1. 动工前先读本页、[decisions.md](./decisions.md) 与 [progress.md](./progress.md)；影响长期架构或数据格式的决策先落盘 ADR。
2. 保持每个提交可构建；机械重构、行为变更与数据迁移分开审查；完成后更新 [progress.md](./progress.md)。
3. 生产部署、Secret 轮换、生产 R2 操作和发布须用户明确授权。历史 prerelease 不作为稳定发布，`3.0.0` 为代码回滚基线。
4. Git 提交信息、PR 标题/正文与合并提交统一使用极简英文。

### 临时兼容代码与正式版清退

- 只在预发布阶段引入旧数据、旧接口和旧客户端的过渡逻辑。引入或发现时，在每个临时分支、调用点、专用模块及测试旁标记 `TEMP-COMPAT[任务号][remove-before=目标正式版] 用途；删除条件`。例如 `// TEMP-COMPAT[B3-15][remove-before=3.2.0] 读取 v5，迁移验收后删除`。专用文件可在文件头统一标记。不能写注释的夹具在加载处标记并登记路径。
- 同一变更在 [progress.md](./progress.md) 登记标记、路径与符号、退出条件和验证状态。跨 Beta / RC 切换计划时结转全部未清项。旧格式处理集中在迁移边界，新写入只用现行格式。
- **正式版发布前必须清零**。验收迁移后删除过渡实现、调用点、旧依赖、开关、专用测试与夹具。检查标记、旧格式入口和构建产物，逐项核销后重跑全量门禁。禁止只删注释、保留关闭的旧路径或延期到正式版后。条件未满足时继续预发布验证。
- 此规则针对版本迁移。现行浏览器能力适配、无效输入拒绝和安全防护属于正式功能。

## 2. 架构分层与安全

- **前端入口**：`index.html` → `src-react/main.tsx`。React 仅经 `src/api` typed client 访问 Worker，功能模块不得直连 R2、GitHub 或全局 `fetch`。
- **Worker 分层**：`domain` 独立；`application` 仅依赖 `domain`、`shared` 与 `ports`；HTTP 层负责认证、校验、用例调用与响应；跨层用明确 DTO，不传 R2/GitHub 原始对象或 React 状态。
- **API 契约**：成功 `{ data, meta? }`，失败 `{ error: { code, details?, requestId? } }`；错误码归 `shared`，文案在前端翻译；401 使当前会话失效，按 ADR-088 区分重新认证与配置异常；409 由用户选择重载、丢弃或显式覆盖。
- **敏感信息红线**：Toast、日志、错误与测试报告严禁泄露口令、PAT、Cookie、订阅 URL/Token 或私有正文。

## 3. 前端与依赖约束

- **技术栈**：React 19 + Mantine 9（改 UI 前查 `docs/agent/vendor/mantine-llms-full.txt` 与类型声明）+ Mantine Form/Zod + Zustand（跨页状态）+ CSS Modules（拖拽/编辑器/首帧主题）。禁用 Tailwind、CSS-in-JS、独立动画库与自研控件桥接。
- **交互与可访问性**：中英文 i18n 对齐；暗色首帧无白闪，尊重 reduced motion，过渡 ≤ 150 ms；触控目标 ≥ 44×44 px；320/390/412/768/1440 px 无横向溢出；按钮不嵌套；排序支持键盘、草稿与离开确认。
- **界面文案**：各语言内同一概念固定用词，菜单与页标题同名，按钮用「动作 + 对象」，确认按钮写明动作。优先改清标签，省略副标题、注释和重复说明。必要格式、风险或纠错提示按需显示一句，指出问题和下一步。
- **共享布局契约**：主导航各页共用页宽与标题起点。节点/模板/配置共用卡片与左对齐起点（比对单卡与多卡）。Modal Header 统一类型/名称/备注/关闭按钮，预览与编辑原位切换，正文与操作区独立滚动。
- **编辑器与依赖**：JSON 编辑复用官方 CodeMirror 6，**仅进入编辑态才懒加载**。新增运行依赖须为 OSI 批准且无密钥/营收/续期限制的开源协议，更新锁文件并通过许可检查。

## 4. 验证门禁

- **版本徽章**：升级 `package.json` 版本时，同步更新中英文 README 的 Shields.io 静态徽章。版本写入图片路径，连字符写成 `--`，让各分支和历史提交显示各自版本。单元测试离线核对两份徽章。
- **工具版本**：仅使用 Node.js 26.x。CI 从 `.node-version` 读取版本，npm 安装时严格检查版本。升级依赖后核对 `npm ci --strict-peer-deps`、生产与全量 `npm audit`，并为 Playwright 安装匹配的浏览器。
- **全量验证**：`npm run verify`（lint、license、全量 typecheck、unit、integration、生产 build、gzip 预算、生产 E2E）。改 Worker 入口、配置或部署流程须做 dry-run。刚通过验证且源码与产物未变时用 `npm run worker:check-bundle`，独立运行用 `npm run worker:dry-run`。
- **浏览器测试**：本地最多 4 个并行进程，CI 使用 2 个。单独复查时可用 `npm run test:e2e -- --workers=1`。CI 首次重试时录制 trace，本地保留失败用例的 trace。
- **隔离原则**：保存、迁移与权限测试使用隔离 Worker/内存 R2 与测试签名/JWKS，禁止触碰生产数据。
