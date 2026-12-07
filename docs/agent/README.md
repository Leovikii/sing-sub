# Sing-Sub 开发规范

每次任务先读本页、[架构决策](./decisions.md)和[当前进度](./progress.md)。当前范围见 [3.2.0-alpha.3 开发计划](./3.2.0-alpha.3-plan.md)（首轮架构计划与兼容退场基线见 [3.2.0 首轮 Alpha 计划](./3.2.0-alpha-plan.md)）。根目录 README 是用户入口，长期运维和恢复写入 [docs/operations](../operations)，旧决策和交付记录通过 Git 追溯。

## 任务流程

1. 在进度表登记具体任务。影响长期架构或数据格式的决策先落文档。
2. 先固定受影响的行为测试。保持每个提交可构建，机械调整、行为变更和数据迁移分别审查。
3. 执行局部验证和全量验证，更新进度、证据、待验证事项及兼容删除清单。
4. 生产部署、Secret 轮换、生产 R2 操作和发布需要用户明确授权。历史 prerelease 不作为稳定发布。`3.0.0` 是代码回滚基线。
5. Git 提交信息、PR 标题和正文、PR 合并提交信息统一使用极简英文。

## 层与接口

- React 经 `src/api` typed client 访问 Worker。功能模块不得直接请求 R2、GitHub 或全局 `fetch`。生产和本地入口均是 `index.html` → `src-react/main.tsx`。
- Worker 的 domain 独立，application 只依赖 domain、shared 与 ports。HTTP 层处理认证、校验、用例调用及响应。跨层使用明确 DTO，不传 R2/GitHub 原始响应和 React 状态。
- typed API 成功使用 `{ data, meta? }`，失败使用 `{ error: { code, details?, requestId? } }`。错误码归 shared，文案在前端翻译。401 清理登录态并重新认证。409 由用户选择重载、丢弃或明确覆盖。
- Toast、日志、错误与测试报告不得泄露口令、PAT、Cookie、订阅凭据、私有正文。

## 前端

- 使用稳定 React 19、Mantine 9 和已锁定 API。改 UI 前查本地官方 Mantine 文档 `docs/agent/vendor/mantine-llms-full.txt` 及类型声明。[Mantine 官方文档](https://mantine.dev/llms-full.txt)
- Mantine 负责基础控件、布局、Modal、焦点管理和通知。使用 Mantine Form 和 Zod；表单草稿留在本地，Zustand 管理跨页业务状态。CSS Modules 用于拖拽、重复列表、编辑器布局和主题首帧。禁用自研控件桥接、Tailwind、CSS-in-JS 和独立动画库。
- 使用双语 i18n，测试中英文词条对齐；同步语言、document language、主题及设备偏好，暗色首帧无白闪。过渡尊重 reduced motion，路由和菜单提示限制在 150 ms 内，避免阻塞挂载和操作。
- 验证可访问名称、Tooltip、表单错误关联、键盘与焦点恢复。触控目标至少 44 × 44 CSS px；320、390、412、768、1440 px 无非业务横向溢出。独立原生按钮负责预览、编辑、复制、拖拽与菜单，避免嵌套。排序保留键盘操作、草稿及离开确认。
- 配置、资源、同步及设置共用页宽和标题起点。分段导航区分父级和选中标签，保留至少 4 px 间距。Modal Header 统一类型、名称、备注和关闭按钮，预览与编辑原位切换并保持最小高度。滚动正文与操作区独立，手机全屏正文填满剩余高度。
- 节点、模板和配置列表使用共享卡片。标题、备注和底部说明使用相同的左侧留白，单张卡片与多张卡片保持相同的文字起点。拖拽手柄按可排序性显示，布局回归需交叉比较单卡和多卡。
- JSON 编辑复用官方 CodeMirror 6，提供行号、高亮、括号匹配、格式化、校验和原生查找替换。仅进入编辑态才加载。UI 运行依赖须具备 OSI 批准许可证，无密钥、营收/人数/融资条件或续期要求，新增依赖记录理由并更新锁文件。

## 验证

- `npm run verify` 包含 lint、许可证、全部类型检查、unit、integration、生产 build、包体积和生产 E2E。改 Worker 入口、配置或部署流程补跑 `npm run worker:dry-run`。
- 维护静态资源回退、typed API、桌面/手机、Firefox、双语、键盘和暗色首帧的既有测试。优先用 role、label 和语义断言；只为稳定布局契约加 test id。CodeMirror 懒加载和三段 gzip 门禁必须通过，阈值以 `scripts/check-bundle-budget.mjs` 为准。
- 保存、迁移和权限变更使用隔离 Worker、私有测试 R2 或本地模拟，并使用独立 state。认证回归使用测试签名和测试 JWKS；真实 Access 策略使用隔离 Worker 验收。
