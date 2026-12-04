# 当前进度

2026-12-04 · [3.2.0 首轮 Alpha 计划](./3.2.0-alpha-plan.md)已批准。

| 任务 | 状态 | 范围 |
| --- | --- | --- |
| 收拢开发文档 | DONE | 开发规范、决策、进度、计划与待完成兼容清单 |
| 移除规则集与 SRS | DONE | 本地与合成 3.1 备份验收通过。发布接口与编译链已移除，workspace v5、同步 v4，GitHub 旧规则文件退出受管范围 |
| 接入 Cloudflare Access | IN_PROGRESS | 应用已使用集中 JWT 校验，移除自建会话。真实 Access 登录、域名覆盖和订阅例外等待隔离账号 |
| 工作区认证诊断 | IN_PROGRESS | 增加不含凭证的失败分类和请求 ID，覆盖绑定、声明和签名异常 |
| Access 公钥加载 | IN_PROGRESS | workerd 拒绝 `redirect: 'error'`。改用 `manual` 后，本地 workerd 已获取并导入两把公开签名公钥，重定向仍被拒绝。待部署复测 |
| 邮箱验证码和 Passkey | IN_PROGRESS | 自动配置和本地验证完成，等待隔离账号验收两种登录方式 |
| 连接与登录页设计 | IN_PROGRESS | 「设置 → 连接」已通过本地验证。生产复用现有 Zero Trust 组织，登录页尚未应用项目背景和 Logo，新组织品牌仍待实际验收 |
| 自动化部署 | IN_PROGRESS | 安装器、配置复用、冲突保护和部署探针已本地验证。等待真实 Cloudflare 初装、重跑及原订阅刷新 |
| 拆分部署权限 | DONE | 生产已用独立 Zero Trust Token 配置 Access，并由 Workers Builds 发布 Worker |
| Alpha.2 前端修复 | DONE | 节点文案和共享卡片、配置冲突、请求时序及大列表性能 |
| Alpha.2 部署指南 | DONE | 中英文根 README 均列出首次安装、登录验收、日常更新和添加管理员的面板步骤，运维指南补充本地部署和故障排查 |
| 下个测试版兼容退场 | TODO | 核对已迁移实例的 current、previous 和 sync base，再删除离线工具、旧快照读取、旧同步投影及专属测试。`alpha.1` 保留升级工具 |

## Alpha 验收

- 已验证迁移候选的原 hash、head ETag、重跑、保留字段顺序和遮蔽旧规则凭据。GitHub 网关测试覆盖旧规则文件和 workflow 不出现在删除列表；旧基线重建要求明确选择同步方向。
- 隔离 Wrangler 实际加载 SPA 和图标，未配置 Access 时管理 API 返回 401，退场端点和无效订阅返回 JSON 404。测试签名的旧版订阅链接仍有效，轮换后按既有协议失效。
- `npm run verify`、`npm run worker:dry-run` 通过。最新单元回归 118 项，集成 52 项，生产构建端到端 67 项（含 Firefox）。
- 连接页验证涵盖双语菜单、响应式布局、键盘导航、订阅 Token 重置和仓库连接。旧订阅与仓库设置地址已移除。部署模拟验证创建组织时提交品牌配置，并在复用组织时保留既有外观。公开 Logo 返回 HTTP 200。
- 部署套件 12 项通过，覆盖首次安装、重跑、中断恢复、既有策略升级、冲突保护及发布后探针重试。测试确认 Access 与 Worker 请求各用对应的 Token，临时 Access Token 不会传给 Wrangler。现有应用 ID、AUD、管理员策略、订阅路径例外和订阅签名 Secret 的复用已在本地验证。
- 下一测试版删除 `scripts/prepare-workspace-upgrade.mjs`、`worker/compat/v3.2.0`、v3/v4 存储读取及旧同步投影。旧 `authVersion`、规则集和 SRS 元数据仍位于历史读取契约，随对应兼容删除。先完成 [3.1.6 兼容检查](./3.2.0-alpha-plan.md#既有-316-兼容退场清单)。
- 隔离账号验收待执行。需验证验证码收信并登录、注册 Passkey 后在新会话用其登录、其他邮箱受拒、有效旧订阅按原 URL 刷新、无效订阅失败，以及重跑保留既有策略和订阅凭据。
- 生产初装已发布 Worker。发布后的首次探针超时，随后在默认和自定义域名均复核到后台重定向 Access，无效订阅返回 JSON 404。真实登录、旧有效订阅刷新仍待用户验收。
- Alpha.2 完成 121 项单测、52 项集成测试、76 项生产构建浏览器用例和 Worker dry-run。普通应用 JS 为 275.51 KiB gzip，CodeMirror 为 114.23 KiB gzip。新增卡片对齐、延迟文件响应、模板加载和并发排序的回归。
- Alpha.2 用桌面 Chromium 开发构建和模拟数据测了 100、500 张资源卡片的加载、排序和时间刷新。500 张卡片的排序仍约需 5 秒，记录为后续列表性能检查项。
