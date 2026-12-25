# 系统架构与模块边界

## 1. 总体分层

Intra 将“浏览器的界面与会话管理”和“Agent 任务运行时”彻底解耦。桌面浏览器只是任务服务的第一个消费方，外部 Agent / CLI 通过同一套契约接入。

```mermaid
flowchart TB
  U["人类用户"] --> UI["apps/browser · React 可信界面"]
  X["外部 Agent / 应用"] --> SDK["packages/sdk · 本机受限 IPC"]

  UI --> TS["packages/runtime · 任务服务与事件流"]
  SDK --> TS

  TS --> ORCH["主 Agent · 理解目标 / 拆解 / 验收"]
  ORCH --> DAG["运行时调度器 · 并发 / 重试 / 预算 / 恢复"]
  DAG --> WORKERS["内置 Agent (agents/compare-plans)"]

  WORKERS --> PERM["packages/permissions · 授权与策略网关"]
  PERM --> BE["packages/browser-engine · 受控页面读取与引文定位"]
  PERM --> MOD["packages/models · BYOK 模型适配器"]

  DAG --> DB["SQLite · Task / Run / Step / Evidence / Fact / Event"]
  PERM --> AUDIT["脱敏审计日志"]
  TS --> WP["观测与介入视图 (任务侧栏 / 未来独立 Waypoint)"]
```

---

## 2. Monorepo 模块职责与依赖方向

依赖严格单向流动，禁止循环依赖：

| 包 / 目录 | 职责 | 允许依赖 | 禁止依赖 |
|---|---|---|---|
| `packages/permissions` | `Grant` 校验、预算预留/结算、`DeclarativePolicyEngine`（deny-overrides）、`JsonLinesAuditExporter`、提示注入防线 | 仅基础类型与标准库 | `electron`、`react`、网络 SDK |
| `packages/models` | 模型调用统一抽象（BYOK、结构化输出校验、超时/取消、固定 Mock） | 零依赖 | `electron`、`react`、`runtime` |
| `packages/browser-engine` | 脱敏 DOM/iframe/ARIA 采集、声明式提取、`SiteProfileRegistry`、`PageRefRegistry`、动作脚本与引文定位 | 仅接口层零依赖 | `runtime`、`models`、`electron` |
| `packages/runtime` | `EphemeralDeliveryBroker`、`SafeBrowserAgentController`、`TaskService`、SQLite 零正文落盘存储、`LocalIpcServer` | `permissions`、`models`、`browser-engine` | `electron`、`react` |
| `packages/mcp-server` | 零依赖 stdio MCP 服务（`@intra/mcp`：默认 5 工具 `read_airlock` + 显式开启 5 工具 `browser_actions`）与配对 CLI | 零外部依赖 | `electron`、`react` |
| `packages/sdk` | 面向外部调用方的本地受限 Unix Socket TypeScript 客户端 | `permissions`、`runtime` | `electron` |
| `apps/browser` | Electron 主进程（窗口/会话/Isolated World/IPC 鉴权/托管 `runtime`）+ React 可信 UI | 全部上述包 | — |
| `examples/local-agent-client` / `examples/triage-drill` | 外部 Agent 通过 SDK / MCP 接入 Intra 的可运行演练 | `packages/sdk`、`packages/mcp-server` | `electron` |
| `benchmarks/` | 固定 HTML 样本、`T01–T41` 契约与安全门禁、`benchmarks/eval-harness` 红队与能力评测 | `runtime`、`browser-engine`、`mcp-server` | `electron` |

---

## 3. 进程隔离模型（Desktop）

在 `apps/browser` 中采用两层运行进程 + Isolated World 注入隔离，防止远程网页污染任务系统：

1. **Main Process（主进程）**：管理 `BrowserWindow`、`WebContentsView`、`Session` 分区、系统钥匙串（API Key 与配对客户端列表）与受控本机 IPC 鉴权；当前 `packages/runtime`（`EphemeralDeliveryBroker`、`SafeBrowserAgentController`、`TaskService`、`SqliteRuntimeStore`、`LocalIpcServer`）运行在主进程内。*(注：将 `runtime` 拆分为独立 Worker 进程已列入 [开源演进路线图](open-source-roadmap.md)。)*
2. **Renderer Process（可信 UI）**：加载本地 React 界面（严格 CSP、`sandbox: true`、`contextIsolation: true`），只通过受限 `preload` API 与主进程通信。
3. **Remote WebContentsView & Isolated World (`worldId = 9471`)**：远程网页运行在独立的 `WebContentsView` 沙箱与 `persist:intra-*` 分区中；所有 DOM 采集、脱敏高亮与受控动作脚本均通过 `executeJavaScriptInIsolatedWorld(...)` 注入，免疫主世界原型链污染。

---

## 4. 事件流与 Waypoint 解耦设计

`packages/runtime` 将每一次任务拆解、子 Agent 派发、工具调用、授权等待、暂停/取消与结果产出，统一写入有序、脱敏的 `Event` 流：

- 桌面端的**任务侧栏 / 观测介入视图**仅通过订阅 `Event` 流渲染进度，并通过 `runs.pause / runs.resume / runs.cancel / tasks.rerun` 发送控制指令。
- 未来将观测与介入界面拆分为独立组件包（`Waypoint`）或接入第三方可视化工具时，无需修改 `runtime` 内核。

---

## 5. 多 Agent 编排策略（首版）

- **单页任务 / 仅改约束重算**：不启动多来源并行；已有足够已核实事实时直接走确定性规则计算（零模型调用）。
- **多页选型任务**：按来源拆分并行（首版上限并发 3、总页数 ≤ 5）。每个来源 Agent 只能看见自己被分配的那一份 `Snapshot`，看不到其他来源与账号信息。
- **按需核验**：先用本地规则校验引文是否存在、单位和计费周期是否齐全；仅对存在疑点或决定最终推荐的关键事实触发核验 Agent。
- **禁止无限委派**：首版子 Agent 不允许继续派生子 Agent；单来源失败不影响其他来源交付（进入 `partial` 状态）。
