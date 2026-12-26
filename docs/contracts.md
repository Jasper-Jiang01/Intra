# 核心技术契约与 SDK 协议

本文档定义 `packages/runtime`、`apps/browser` 与 `packages/sdk` 共享的最小数据模型、状态机与调用契约。所有实现以 TypeScript 严格类型为唯一事实来源。

---

## 1. 核心对象模型

```ts
export type PrincipalType = 'user' | 'builtin' | 'external_agent';

export interface Principal {
  id: string;
  type: PrincipalType;
  ownerUserId: string;
  label?: string;
}

export interface SourceRef {
  sourceId: string;          // 任务内稳定标识，如 "page_a"
  url: string;               // 清理敏感查询参数后的 URL
  title: string;
  tabId?: string;
  documentVersion: string;   // 页面导航/重载即变化，用于绑定授权
}

export interface Task {
  id: string;
  owner: Principal;
  template: 'compare_plans.v1';
  goal: string;
  sources: SourceRef[];
  createdAt: string;
  updatedAt: string;
}

export type RunStatus =
  | 'created'
  | 'planning'
  | 'running'
  | 'verifying'
  | 'waiting_user'
  | 'paused'
  | 'succeeded'
  | 'partial'
  | 'failed'
  | 'cancelled';

export interface Budget {
  maxPages: number;          // 默认 5
  maxConcurrency: number;    // 默认 3
  maxModelCalls: number;     // 默认 10（含重试）
  maxCostUsd?: number;
  timeoutMs: number;         // 默认 120_000（waiting_user 期间暂停计时）
}

export interface Run {
  id: string;
  taskId: string;
  parentRunId?: string;      // 重跑时指向原 Run
  version: number;
  inputHash: string;
  constraints: Record<string, unknown>;
  status: RunStatus;
  budget: Budget;
  usage: {
    modelCalls: number;
    inputTokens: number;
    outputTokens: number;
    estimatedCostUsd: number;
  };
  modelId?: string;
  createdAt: string;
  finishedAt?: string;
}

export type StepStatus =
  | 'pending'
  | 'running'
  | 'waiting_user'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

export interface Step {
  id: string;
  runId: string;
  kind: 'capture' | 'extract' | 'verify' | 'calculate' | 'summarize';
  executor: string;          // Agent 或工具 ID
  dependsOn: string[];
  sourceId?: string;
  inputSummary: string;
  attempts: number;
  status: StepStatus;
  errorCode?: string;
}

export type GrantAction =
  | 'page:read_visible_text'
  | 'page:open_tab'
  | 'page:highlight_quote'
  | 'page:request_takeover'
  | 'model:send_excerpts'
  | 'run:create'
  | 'run:read'
  | 'run:cancel'
  | 'artifact:read_summary'
  | 'evidence:read_quote';

export interface Grant {
  id: string;
  principalId: string;
  taskId: string;
  resourceRef: string;       // 向后兼容标识，如 sourceId / tabId 或 "*"
  resourceUri?: string;      // 多 Adapter 统一资源 URI，如 "browser://tab_1" / "db://prod_ro/orders"
  documentVersion?: string;  // 向后兼容网页文档版本
  stateFingerprint?: string; // 通用资源状态指纹（网页为 doc_vN，草稿为 payloadHash，跳转/变更即失效）
  actions: GrantAction[];
  purpose: string;
  expiresAt: string;
  revokedAt?: string;
}

export interface Snapshot {
  id: string;
  sourceId: string;
  sanitizedUrl: string;
  documentVersion: string;
  capturedAt: string;
  contentHash: string;
  visibleText: string;       // 清理后的正文与表格文本
  expiresAt: string;         // 默认 24 小时后清理
}

export interface Evidence {
  id: string;
  snapshotId: string;
  sourceId: string;
  fieldName: string;
  quote: string;             // 页面原文片段
  locator: {
    exactText: string;
    prefix?: string;
    suffix?: string;
  };
  capturedAt: string;
}

export type VerificationStatus = 'unverified' | 'supported' | 'contradicted' | 'unknown';

export interface Fact {
  id: string;
  sourceId: string;
  fieldName: string;         // 如 unit_price_monthly / min_seats / supports_guests
  value: string | number | boolean | null;
  unit?: string;             // 如 "CNY/seat/month"
  billingCycle?: 'monthly' | 'annual' | 'one_time' | 'unknown';
  conditions?: string[];     // 如 ["min_15_seats", "annual_only"]
  evidenceIds: string[];
  verificationStatus: VerificationStatus;
  verificationNote?: string;
}

export interface Artifact {
  id: string;
  runId: string;
  taskId: string;
  version: number;
  scope: 'all_selected_sources' | 'verified_sources_only';
  summaryJson: Record<string, unknown>;
  markdown: string;
  factIds: string[];
  createdAt: string;
}

export interface RuntimeEvent {
  runId: string;
  seq: number;               // 单调递增，支持断线续读
  type:
    | 'run.status_changed'
    | 'step.started'
    | 'step.succeeded'
    | 'step.failed'
    | 'permission.required'
    | 'permission.denied'
    | 'budget.exceeded'
    | 'artifact.created';
  timestamp: string;
  payload: Record<string, unknown>; // 严格脱敏，不含完整网页与密钥
}
```

---

## 2. 状态机与恢复规则

```text
created → planning → running → verifying → succeeded
                  ↘         ↘            ↘ partial
                   waiting_user / paused   failed
                         ↓
                    回到暂停前的步骤

任一非终态 → cancelled
终态后重跑 → 新建 Run（关联 parentRunId）
```

- **事务一致性**：步骤结果、`Step.status` 与完成 `RuntimeEvent` 必须在同一 SQLite 事务内提交。
- **取消语义**：`cancelled` 向执行器传播 `AbortSignal`，取消后到达的迟到模型/采集结果一律拒绝写入。
- **重启恢复**：应用重启时将所有未终结 `Run` 标记为 `paused`；用户恢复时重新校验 `Grant`、检查快照有效期与剩余预算，仅补算未完成步骤。
- **条件变更复用（T02）**：仅修改 `seats` / `monthly_budget_cny` 等约束且现有 `Fact` 已覆盖所需字段时，跳过 `capture` 与 `extract`，直接执行 `calculate` 并生成新版本 `Run` 与 `Artifact`（新增模型调用为 0）。

---

## 3. 本机受限 IPC / `@intra/sdk` 协议（Experimental）

桌面 UI 与本机外部试验客户端共用同一组方法。调用方身份由本机连接鉴别，`grant_ref` 仅作引用，权限以服务端存储的 `Grant` 为准。

| 方法 | 参数 | 返回 | 关键语义 |
|---|---|---|---|
| `tasks.create` | `{ requestId, template, goal, sources, constraints, grantRef, output }` | `{ taskId, runId }` | 按 `(principalId, requestId)` 幂等：同内容返回原运行，不同内容报 `IDEMPOTENCY_CONFLICT` |
| `runs.get` | `{ runId }` | `{ run, steps }` | 校验 `run:read`，越权统一返回 `PERMISSION_DENIED` 且不泄露任务名 |
| `runs.events` | `{ runId, afterSeq }` | `{ events: RuntimeEvent[] }` | 按 `seq` 增量续读，权限不足时下发 `permission.required` |
| `runs.pause` / `runs.resume` | `{ runId }` | `{ status }` | 暂停禁止派发新步骤并保留已完成结果 |
| `runs.cancel` | `{ runId }` | `{ status: 'cancelled' }` | 幂等，重复取消无副作用 |
| `artifacts.get` | `{ artifactId }` | `{ artifact }` | 默认仅返回结构化摘要与 `evidence_refs`，读取原文另需 `evidence:read_quote` |
| `tasks.rerun` | `{ taskId, changes, reuseFacts }` | `{ runId }` | 创建新版本 `Run`，保留旧版历史并重查授权 |

---

## 4. Zero-LLM 受控浏览器直通原语与 MCP 协议（v0.1 Control Plane）

针对自带推理大脑的外部 AI Agent（Claude Code、Cursor、Codex、自研 MCP 客户端），`LocalIpcServer` 与 `@intra/mcp` 默认提供**免内置模型调用（Zero-LLM）、强制配对鉴权（Pairing Token）**的受控浏览器容器原语：

### 4.1 进程配对鉴权（Agent Pairing Token）
- 开启鉴权模式（`requireAuthToken: true`）后，所有外部 IPC 请求必须携带宿主签发的 `authToken`（由 `INTRA_AGENT_TOKEN` 传入 `@intra/mcp`）。
- 服务端通过令牌反查已绑定的 `Principal`，**忽略客户端自报身份**，阻断本机未授权脚本冒用其他 Agent 的 `Grant`。
- 预留 `PolicyEngine` 与 `AuditExporter` 扩展接口，开源版默认执行本地弹窗审批与本地审计，商业版可无分叉挂载团队级 Policy-as-Code。

### 4.2 Zero-LLM 直通 IPC 方法与 MCP Tools 映射

工具、作用域和输入参数由 `INTRA_TOOL_SCHEMA` 定义，IPC 方法从 MCP 实际分发路径提取。修改工具后运行 `pnpm docs:sync`，再用 `pnpm docs:check` 检查中英文说明和契约。持续集成通过 `pnpm verify:security` 执行同一检查。

<!-- intra:mcp:start -->
默认配对可发现 5 个工具，启用 `browser_actions` 后共 10 个。额外授予 `page_content` 只影响观察结果，不增加工具。

| 授权范围 | MCP 工具 | IPC 方法 | 必填参数 | 可选参数 |
|---|---|---|---|---|
| `read_airlock` | `intra_request_read` | `delivery.requestRead` | `purpose` | `requestedFields`、`waitTimeoutMs` |
| `read_airlock` | `intra_get_status` | `delivery.getStatus` | `requestId` | `waitTimeoutMs` |
| `read_airlock` | `intra_get_result` | `delivery.getResult` | `requestId` | — |
| `read_airlock` | `intra_cancel_request` | `delivery.cancel` | `requestId` | — |
| `read_airlock` | `intra_locate_evidence` | `delivery.locateEvidence` | `evidenceId` | — |
| `browser_actions` | `intra_observe_page` | `browser.observePage` | — | `region`、`sinceFingerprint`、`handoffTask`、`tabId` |
| `browser_actions` | `intra_navigate` | `browser.navigate` | `url` | `tabId` |
| `browser_actions` | `intra_click` | `browser.clickRef` | `ref`、`stateFingerprint` | `tabId` |
| `browser_actions` | `intra_fill` | `browser.fillRef` | `ref`、`value`、`stateFingerprint` | `tabId` |
| `browser_actions` | `intra_scroll` | `browser.scrollPage` | — | `direction`、`amount`、`tabId` |
<!-- intra:mcp:end -->

### 4.3 局部观察与增量合并

1. 调用 `intra_observe_page({ "region": "main" })` 获取主体区域。默认 `full`，也可指定 `viewport`、`dialog` 或 `form`。地标必须唯一且可见。视口模式可能略去部分行在屏幕外的长文本。局部观察与交接提议需分开调用。
2. 在同一任务、同一页面和同一区域，用最近一次返回的 `stateFingerprint` 作为 `sinceFingerprint`。每个授权只保留最近一次观察。先移除 `delta.removed`，再按全局 `@N` 合并返回的新增和变更控件，后续操作统一使用新的指纹。
3. 仅在授予 `page_content` 且 `delta.textChanged` 为真时，用本次 `visibleText` 替换原正文，包括正文变为空串的情况。权限变更时清空客户端缓存。
4. `REGION_UNAVAILABLE` 表示未找到唯一可用的区域。`STALE_OBSERVATION` 表示需丢弃旧基线，不带 `sinceFingerprint` 重新观察。`SOURCE_STATE_CHANGED` 表示应先停下，请用户核验页面和账号。

### 4.4 协议协商与任务控制

- stdio 的 `initialize` 支持 `2024-11-05`、`2025-03-26`、`2025-06-18` 和 `2025-11-25` 的工具子集。支持的版本按请求返回，未知版本返回 `2025-11-25`，省略版本兼容 `2024-11-05`。空白或非字符串版本返回 `-32602`。客户端无法使用协商版本时应断开。工具可见性仍由实时配对权限决定。
- 任务在 `ready`、`running`、`paused_human` 间转换。仅就绪任务可发起已核验的交接。人工接管与交还均更换引用，冻结保留人工暂停和待接收约束。结束、撤权、转交均注销旧授权。
- Electron 点击和填写前检查目标绑定、可见性、禁用或只读状态、连续两次位置采样及命中测试。预览后最多等待 1 秒让布局稳定，发出操作前再次检查权限、身份和控件。遮挡、不可编辑、超时等情况直接阻止操作。
- 填写后在隔离世界核对草稿，点击后检查控件状态、网址或新窗口信号。观察到变化仅代表浏览器侧效果，无法保证服务端的业务结果。无法确认时返回 `ACTION_OUTCOME_UNKNOWN`，使引用失效并暂停给人核对。客户端不得重放操作。
- 桌面策略模拟以已配对身份、标签页和文档版本为输入，检查 `resource:read` 在标签页 URI 与脱敏网址上的命中，拒绝优先。模拟不会发放权限、读取页面或产生交付，MCP 客户端无法调用。
