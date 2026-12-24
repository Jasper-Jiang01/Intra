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

| IPC 方法 | MCP Tool 名称 | 关键安全与交互语义 |
|---|---|---|
| `browser.listTabs` | `intra_list_tabs` | 列出当前容器内受控标签页的 `tabId`、`title`、脱敏 `url`、`stateFingerprint`（`documentVersion`）及当前 Agent 对该页是否已获 `granted` 授权（绝不返回未授权页正文或敏感 URL 参数） |
| `browser.openTab` | `intra_open_tab` | 受控打开或聚焦指定 `http(s)://` 标签页（阻断 `javascript:` / `file:` 等危险协议），新开标签页默认未获正文读取授权，仍需走 `readPage` 授权闸门 |
| `browser.readPage` | `intra_read_page` | 校验 `(principalId, tabId, stateFingerprint)` 的 `page:read_visible_text` 授权；若无授权则挂起触发浏览器逐页审批。通过后执行脱敏采集（剥离隐藏节点、输入框、Authorization/Cookie/Secret 凭证文本与侧栏越界导航），落盘 `Snapshot` 并检测记录 Prompt Injection 审计告警 |
| `browser.highlightQuote` | `intra_highlight_quote` | 在真实 `WebContentsView` 中滚动定位并高亮展示指定原文证据片段（让人类实时“看得见” Agent 正在依据哪段原文下结论） |
| `browser.requestTakeover` | `intra_request_human_takeover` | 当页面遇到 SSO 登录过期、2FA 验证码或人工确认节点时挂起任务并提示用户接管鼠标；支持 `waitTimeoutMs`（默认 25s，防止 MCP 60s 调用断连），超时未完成返回 `{ status: 'waiting_user', takeoverId }` 供后续查询，用户点击「已完成接管并授权当前页」后原子签发跳转后最新 `stateFingerprint` 的只读授权 |
| `browser.getTakeoverStatus` | `intra_check_takeover` | 查询 `takeoverId` 的最新状态（`waiting_user` / `completed` / `cancelled`）以及登录跳转完成后的最新 `stateFingerprint` |
| `grants.list` / `grants.revoke` | —（宿主控制面） | 列出或单页即时撤销已签发给外部 Agent 的有效 `Grant` |
