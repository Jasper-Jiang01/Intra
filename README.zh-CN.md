# Intra

[English](README.md) | [简体中文](README.zh-CN.md)

> **`v0.1.0-alpha` · 开源 Agent 基础设施早期预览版（Open-Source Agent Infrastructure Preview）**
>
> **面向 AI Agent 的开源零信任浏览器运行时与访问控制平面（Browser Runtime & Access Control Plane）。**
>
> 让任何外部 AI Agent（Claude Code、Cursor、Codex、LangGraph 或基于 MCP / SDK 的自研智能体工作流）安全接入人类已登录的私有 Web 系统——无需裸开危险的 Chrome CDP 调试端口，绝不泄露 Cookie、密钥或未授权的整页 DOM。

![Intra 架构图：面向 AI Agent 的零信任浏览器控制面与运行时](docs/hero-demo.svg)

---

## 为什么需要这层基础设施（The Infrastructure Gap）？

企业与个人 80% 的高价值上下文都锁在需要登录态的私有网页里（内网运营后台、飞书/Notion 私有文档、云控制台、B 端 SaaS）。但今天让外部 AI Agent 触达浏览器，面临着明显的基础设施断层：

| 现有路线 | 工作方式 | 基础设施层面的结构性缺陷 |
|---|---|---|
| **裸开 Chrome CDP / 整页抓取类 MCP** | 让外部 Agent 直连日常主力浏览器或直接倾倒整页 DOM | **爆炸半径失控**：页面里的 `Authorization` 头、`Cookie`、客户隐私、侧边栏其他机密文档链接乃至相邻标签页，只差一次 Prompt Injection 就会被整锅吸进云端上下文 |
| **云端无头浏览器（Cloud Headless Infra）** | 在公有云拉起空白的远程 Chromium 容器 | **脱离真实身份会话**：直接被企业内网网络边界、SSO 单点登录与手机/硬件 2FA 挡在门外 |
| **封闭消费级 AI 浏览器** | 把自家聊天框捆绑进日常浏览器替代 Chrome | **生态封闭**：外部专业 Agent 与研发自动化流水线无法通过标准协议调用受控、可核验的结构化事实 |
| **Intra（本地零信任控制面与运行时）** | **隔离会话容器 + 零信任脱敏闸门 + 可验证证据运行时** | 外部 Agent 通过 `@intra/mcp` 或 `@intra/sdk` 统一接入，**仅能获取经策略清洗、人类所见即所发确认、且绑定原文证据锚点（`E1`）的受控数据**，本地磁盘零原始正文残留 |

---

## 三大核心基础设施原语

Intra 在代码架构上将**无头可测试的运行时核心（Runtime & Permissions）**与**隔离的 Electron（`WebContentsView`）宿主容器**严格解耦：

### 1. 隔离登录态会话容器与人机无缝接力（Session Container & HITL）
* **独立持久化认证分区**：在 Intra 独立沙箱会话中保留企业 SSO/2FA 登录态，与个人日常 Chrome 物理隔离。
* **默认隐藏未授权表面（`T14`）**：外部 Agent 无法枚举当前打开了哪些标签页标题或 URL，禁止任意 JS 执行（`eval`），禁止外部随意驱动页面跳转。
* **登录墙实时暂停与人工接管**：遇到会话过期或二次验证时自动冻结采集，由人类接管完成登录；登录后强制重新核验上下文身份，绝不静默沿用旧授权。

### 2. 零信任能力闸门与两阶段单次快照锁（Capability Gate & Two-Phase Commit）
* **统一资源与状态指纹模型（`resourceUri + stateFingerprint`）**：权限绑定 `(客户端配对凭据, 租户/工作区, 项目, 记录主键, 文档版本, DOM 哈希)`。哪怕 URL 不变，只要 SPA 抽屉切换了记录或切换了租户，旧状态立即作废（`T15`）。
* **二次值级敏感清洗引擎（`PayloadSanitizer`）**：在进入预览前自动剥离 `Authorization` / `Bearer` 令牌、`Cookie`、`X-API-Key`、JWT、URL 敏感参数、邮箱、手机号、隐藏注入节点与侧栏跨文档目录树。
* **所见即所发、单次消费即焚与零正文落盘（`T16`, `T19`, `T20`）**：待交付载荷在内存锁定并与预览逐字节一致，客户端读取 1 次立即从内存清零；本地 SQLite 审计表仅记录脱敏元数据，二进制磁盘零正文残留。
* **Open Core 策略扩展插槽**：内置 `PolicyEngine` 与 `AuditExporter` 标准接口，支持未来无分叉挂载组织级 Policy-as-Code 与企业 SIEM 合规审计。

### 3. 可验证 DOM 证据锚点与确定性运行时（Verifiable Evidence & Deterministic Runtime）
* **跨复杂 DOM 证据回跳定位（`E1`）**：穿透同源 `<iframe>`、Shadow DOM 与 ARIA 数据表（如飞书/Notion Database），支持一键回跳原网页滚动高亮核验结论依据。
* **多源并行 DAG 与零幻觉规则引擎（`@intra/runtime` + `@intra/sdk`）**：将大模型非结构化提取与本地确定性规则计算分离，修改约束条件重算时 **新增模型调用为 0**。

---

## 仓库模块化架构

```text
Intra/
├── packages/
│   ├── permissions/      # 零信任能力网关 (resourceUri + stateFingerprint)、防注入检测与 PolicyEngine/AuditExporter 插槽
│   ├── browser-engine/   # 脱敏 DOM/iframe/ARIA 采集器、声明式模板提取器、任意网页鼠标划选兜底与原文高亮定位
│   ├── runtime/          # 两阶段纯内存快照协调器、多页并行 DAG 调度、确定性规则引擎与 SQLite 状态存储
│   ├── mcp-server/       # 零外部依赖的标准 stdio MCP 服务 (@intra/mcp) + 交互式配对 CLI
│   ├── sdk/              # 基于本机受限 Unix Domain Socket 的编程接入 SDK (@intra/sdk)
│   └── models/           # 可选 BYOK 模型适配层（支持 OpenAI 兼容接口 / 本地 Ollama / 离线确定性引擎）
├── apps/
│   └── browser/          # macOS 桌面与菜单栏控制面（隔离 WebContentsView、密钥链 safeStorage 配对与全展开审批视图）
├── benchmarks/           # T01–T20 核心契约与安全攻防回归测试集 + 真实网页脱敏 DOM 靶场
└── examples/
    ├── triage-drill/     # 双客户端 (Claude Code + Cursor) 零信任配对、脱敏预览与单次销毁演练
    └── local-agent-client/ # @intra/sdk 多页确定性核验与零 Token 重算演练
```

---

## 基于 Intra 可以承载的典型 Agent 场景

1. **私有文档与企业知识库受控读取**（*飞书云文档 / Notion / 内部 Wiki*）  
   向外部 Agent 交付当前技术方案或 ARIA 接口表，同时在宿主层硬隔离左侧目录树，防止顺藤摸瓜读取其他机密文档。
2. **企业 B 端运营与管理后台核验**（*内部 Admin / 工单系统 / CRM*）  
   跨表格、抽屉（Drawer）与同源 `<iframe>` 提取业务状态，同页切换工单立即使旧快照失效。
3. **云控制台与内部监控排障上下文交付**（*云部署日志 / 内部 APM*）  
   为编程 Agent 提供报错堆栈与环境指标，自动剔除请求头凭证、环境变量密钥框与危险写操作按钮。
4. **多源严肃比选与确定性重算**（*通过 `@intra/sdk` 编程调用*）  
   并行采集多页事实、绑定原文引文，并用本地确定性规则完成零幻觉核算（`pnpm demo:client`）。

> **通用适配机制**：高频内部系统可通过声明式 `ErrorExtractorProfile` 实现结构化白名单提取；对于任意未预设模板的私有网页，只需**用鼠标划选目标区域**，即可走完全相同的自动脱敏、所见即所发预览与单次消费即焚管道（严禁整页盲抓）。

---

## 3 分钟快速启动（macOS）

环境要求：**macOS**、**Node.js `>= 22.5`**（使用内置 `node:sqlite`）、**`pnpm >= 10`**。

```bash
# 1. 克隆并安装依赖
git clone https://github.com/Jasper-Jiang01/Intra.git
cd Intra
pnpm install

# 2. 启动 Intra 本地控制面（桌面窗口 + macOS 顶部菜单栏常驻）
pnpm dev
```

### 通过 MCP 接入外部 Agent（Claude Code / Cursor）

在第二个终端发起交互式客户端配对（在 Intra 弹窗点击 **「确认配对」** 将签发系统钥匙串加密凭据，Intra 内部无需配置任何大模型 API Key）：

```bash
# 配对并自动配置 Claude Code (~/.claude.json)
pnpm mcp:pair

# 或配对并自动配置 Cursor (~/.cursor/mcp.json)
node --experimental-strip-types packages/mcp-server/src/cli.ts pair --target cursor
```

### 直接在终端运行无头基础设施演练与安全门禁

```bash
# 1. 运行双客户端 (Claude Code + Cursor) 配对隔离、脱敏快照与读完即焚演练
pnpm demo:triage

# 2. 运行 @intra/sdk 多页确定性提取与零模型调用重算演练
pnpm demo:client

# 3. 运行 T01–T20 全套契约与对抗安全门禁（8 个测试集 / 34 项单测）
pnpm test && pnpm verify:security
```

---

## 架构演进路线（迈向通用 Agent 受控执行平面）

* **第一阶段（当前 · `v0.1`）**：只读零信任浏览器容器与受控证据控制面（`@intra/mcp` & `@intra/sdk`）。
* **第二阶段（`v0.2`）**：基于无障碍树（AXTree）的受控网页草稿填充（Agent 仅填草稿并高亮目标，终局提交必须由人类点击）。
* **第三阶段（`v0.3+`）**：1Password 式跨应用凭据代持连接器（密钥锁在 Intra 容器内不外露，受控代理外部 Agent 访问只读数据库、企业 IM 与内网 API）。

### 明确的 Non-Goals
Intra 是 **AI Agent 的底层安全控制基础设施**，不是日常主力浏览器的替代品：不做书签云同步、密码填充管家、Chrome 扩展商店，也不向 Agent 开放裸 CDP 或任意 `eval` 执行。

---

## 文档与治理

* [系统分层与模块边界](docs/architecture.md)
* [核心技术契约与 MCP/SDK 协议](docs/contracts.md)
* [3 分钟 MCP 接入指南](docs/v01-quickstart-3min.md) · [已知限制与安全边界](docs/v01-known-limitations.md)
* [安全策略与私密漏洞上报](SECURITY.md) · [贡献指南](CONTRIBUTING.md)

## 许可证

基于 [Apache License, Version 2.0](LICENSE) 开源。
