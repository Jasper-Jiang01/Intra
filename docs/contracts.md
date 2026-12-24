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
  resourceRef: string;       // 如 sourceId 或 "*"
  documentVersion?: string;  // 页面读取授权强制绑定文档版本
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
