# Intra

> **An open-source, agent-native browser and runtime for humans and AI agents.**
>
> 一个为人类和 AI Agent 共同设计的开源浏览器与智能体运行时。

Intra 不是“帮人盲点网页的黑盒自动浏览器”，而是一个**可编排、可观测、可随时介入的本地总调度台与 Agent 基础设施**：

- **面向人类**：把正在浏览的一组网页交给 Intra，说明目标与约束。主 Agent 拆分任务、按来源并行查证、校验事实、用确定性规则计算并交付带原文证据的结论；改条件可直接复用已有事实重算。
- **面向 AI Agent**：浏览器外壳之下是独立的本地任务运行时（`Intra Runtime`）。外部 Agent 或应用可通过同一套任务接口（`@intra/sdk` / 本机受限 IPC）委托 Intra 完成跨网页研究与结构化交付，同时全程受用户在浏览器内的授权与介入控制。

---

## 核心原则

1. **编排、透明、可介入**：拆解步骤、派活对象、执行进度与阻塞状态通过统一事件流实时可见，随时可暂停、修改条件、接管或取消。
2. **证据优先，计算确定**：网页原文与结构化事实通过 `Snapshot` 与 `Evidence` 绑定；价格、席位、预算等判断由确定性本地规则计算，不允许模型凭空臆断。
3. **默认最小权限**：逐页显式授权，授权绑定页面文档版本；网页内容仅被视为不可信数据，绝不能反向扩权或触发外部动作。
4. **Runtime 与 UI 严格解耦**：运行时不依赖 Electron 或 React，可离线回归测试，也可被桌面端、CLI 与外部 Agent 共享。

---

## 开源与 Open Core 边界

Intra 采用 **Open Core** 模式，开源版本拥有独立、完整的本地使用价值（支持 BYOK，自由接入自己的模型密钥）：

- **开源层（本仓库）**：`Intra Browser`、`Intra Runtime`、`Intra Permissions`、`Intra Browser Engine`、`Intra Models`、`Intra SDK`、官方基础 Agent 与评测基准。
- **商业层（未来 Intra Cloud）**：云端执行环境、24 小时后台任务、云端浏览器实例、多设备同步、团队共享与企业级权限审计。

---

## 快速开始（Quick Start）

环境要求：macOS、Node.js `>= 22.5`（内置 `node:sqlite`）、`pnpm >= 10`。

```bash
# 1. 安装依赖
pnpm install

# 2. 启动 Intra 桌面浏览器（默认预载 3 张基准定价页，无需 API Key 即可跑通完整选型与回跳高亮）
pnpm dev

# 3. 运行全量验收测试（T01–T12 核心契约回归 + SQLite/IPC 持久化 + 10 类定价页 DOM 采集与高亮定位）
pnpm test

# 4. 运行类型检查与生产构建
pnpm typecheck
pnpm build

# 5. 运行本地外部 Agent (@intra/sdk) 调用样例（验证改 12→13 人零模型调用重算）
pnpm demo:client
```

在桌面浏览器右上角点击 `⚙` 即可从内置离线引擎切换至 **BYOK 模式**（支持任何 OpenAI 兼容接口：OpenAI、Gemini、DeepSeek、OpenRouter 或本地 Ollama，API Key 通过 macOS 系统钥匙串加密存储）。

---

## 仓库结构（当前 v0.1）

首版优先落地最小可用模块，其余目录随版本演进逐步点亮：

```text
intra/
├── apps/
│   └── browser/            # Electron (WebContentsView + Session) + React 可信 UI
├── packages/
│   ├── runtime/            # 核心契约、DAG 调度、规则计算、事件流与 SQLite 持久化
│   ├── permissions/        # 授权校验、预算预留、防提示注入边界与脱敏审计
│   ├── browser-engine/     # captureVisibleText / findQuote / focusSource 适配器
│   ├── models/             # 模型适配层（BYOK、结构化输出、超时取消、Mock 响应）
│   └── sdk/                # 实验性 @intra/sdk（首版走本机受限 IPC）
├── agents/
│   └── compare-plans/      # 首版「跨网页选型」主 Agent + 来源 Agent + 核验 Agent
├── examples/
│   └── local-agent-client/ # 本地外部 Agent 调用样例，验证多入口复用同一运行时
├── benchmarks/
│   └── fixtures/           # 离线基准定价页与 T01–T12 验收回归用例
└── docs/
    ├── architecture.md     # 系统分层、依赖方向与事件流解耦设计
    ├── contracts.md        # 核心对象模型、状态机与 IPC/SDK 协议
    └── security-and-permissions.md # 信任边界、Electron 安全红线与预算治理
```

---

## 路线图

- **v0.1（当前 MVP）**：macOS 本地桌面浏览器 + 跨网页方案选型闭环 + 原文证据溯源 + 改条件零模型调用重算 + 本机外部 Agent 调用样例。
- **v0.2**：受控外部行动（只读日历、邮件草稿、单次确认发送与回执校验）。
- **v0.3**：稳定 SDK、任务模板、项目级上下文与 MCP / A2A 外部能力接入。
- **v0.5+**：第三方 Agent 声明与隔离执行、开放生态与云端基础设施（Intra Cloud）。

---

## 文档导航

- [系统架构与模块边界](docs/architecture.md)
- [核心技术契约与 SDK 协议](docs/contracts.md)
- [信任边界、权限与成本治理](docs/security-and-permissions.md)
- [贡献指南](CONTRIBUTING.md)

## 许可证

本项目暂定采用 [Apache License 2.0](LICENSE)（正式发布前将结合核心依赖许可证完成最终合规审查）。
