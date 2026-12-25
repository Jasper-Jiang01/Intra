import type { Budget, Principal } from '@intra/permissions';

export interface SourceRef {
  sourceId: string;
  url: string;
  title: string;
  tabId?: string;
  documentVersion: string;
}

export type TaskTemplate = 'compare_plans.v1' | 'web_research.v1';

export interface ComparePlansConstraints {
  seats: number;
  monthly_budget_cny: number;
  billing: 'monthly' | 'annual' | 'any';
  required_features: string[];
  dimensions?: string[];
}

export interface Task {
  id: string;
  owner: Principal;
  template: TaskTemplate;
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

export interface Run {
  id: string;
  taskId: string;
  parentRunId?: string;
  version: number;
  requestId: string;
  principalId: string;
  inputHash: string;
  constraints: ComparePlansConstraints;
  status: RunStatus;
  budget: Budget;
  /** Active execution time at the last checkpoint. Excludes paused time. */
  elapsedMs?: number;
  /** Completed source batches for this run, without page text. Older runs may lack checkpoints. */
  sourceFacts?: Array<{ sourceId: string; sourceHash: string; factIds: string[] }>;
  usage: {
    modelCalls: number;
    inputTokens: number;
    outputTokens: number;
    estimatedCostUsd: number;
  };
  modelId?: string;
  artifactId?: string;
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
  executor: string;
  dependsOn: string[];
  sourceId?: string;
  inputSummary: string;
  attempts: number;
  status: StepStatus;
  errorCode?: string;
}

export interface Snapshot {
  id: string;
  taskId: string;
  sourceId: string;
  sanitizedUrl: string;
  title: string;
  documentVersion: string;
  capturedAt: string;
  contentHash: string;
  visibleText: string;
  expiresAt: string;
}

export interface Evidence {
  id: string;
  taskId: string;
  snapshotId: string;
  sourceId: string;
  fieldName: string;
  quote: string;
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
  taskId: string;
  sourceId: string;
  fieldName: string;
  value: string | number | boolean | null;
  unit?: string;
  billingCycle?: 'monthly' | 'annual' | 'one_time' | 'unknown';
  conditions?: string[];
  evidenceIds: string[];
  verificationStatus: VerificationStatus;
  verificationNote?: string;
}

export interface ComparisonSummaryJson {
  task_id: string;
  run_id: string;
  status: 'succeeded' | 'partial';
  artifact_id: string;
  scope: 'all_selected_sources' | 'verified_sources_only';
  verified_sources: string[];
  missing_sources: string[];
  recommendation: {
    source: string;
    billing?: 'monthly' | 'annual';
    /** Normalized monthly cost for the selected cycle, including annual subscriptions. */
    monthly_cny: number;
    annual_cny?: number;
    calculation: string;
    evidence_refs: string[];
  } | null;
  candidates: Array<{
    source: string;
    plan_name: string;
    effective_seats: number;
    monthly_cny: number | null;
    annual_cny: number | null;
    selected_billing?: 'monthly' | 'annual';
    billing_supported: 'monthly_and_annual' | 'monthly_only' | 'annual_only' | 'unknown';
    supports_guests: boolean | null;
    verdict: 'eligible' | 'excluded' | 'unknown';
    reason: string;
    calculation: string;
    evidence_refs: string[];
  }>;
  excluded: Array<{
    source: string;
    reason: string;
  }>;
  unresolved: string[];
}

export interface WebResearchSummaryJson {
  task_id: string;
  run_id: string;
  status: 'succeeded' | 'partial';
  artifact_id: string;
  scope: 'all_selected_sources' | 'verified_sources_only';
  verified_sources: string[];
  missing_sources: string[];
  headline: string;
  dimensions: string[];
  pages: Array<{
    source: string;
    title: string;
    url: string;
    overview: string;
    overview_evidence_refs: string[];
    findings: Array<{
      dimension: string;
      summary: string;
      evidence_refs: string[];
    }>;
  }>;
  unresolved: string[];
}

export interface Artifact {
  id: string;
  runId: string;
  taskId: string;
  template?: TaskTemplate;
  version: number;
  scope: 'all_selected_sources' | 'verified_sources_only';
  summaryJson: ComparisonSummaryJson;
  researchJson?: WebResearchSummaryJson;
  markdown: string;
  factIds: string[];
  createdAt: string;
}

export type RuntimeEventType =
  | 'run.status_changed'
  | 'step.started'
  | 'step.succeeded'
  | 'step.failed'
  | 'permission.required'
  | 'permission.denied'
  | 'budget.exceeded'
  | 'artifact.created';

export interface RuntimeEvent {
  runId: string;
  seq: number;
  type: RuntimeEventType;
  timestamp: string;
  payload: Record<string, unknown>;
}

export interface CreateTaskInput {
  requestId: string;
  template: TaskTemplate;
  goal: string;
  sources: SourceRef[];
  constraints: ComparePlansConstraints;
  grantRef?: string;
  budget?: Partial<Budget>;
  output?: Array<'comparison_json' | 'markdown'>;
}

export interface RerunTaskInput {
  requestId: string;
  changes: Partial<ComparePlansConstraints>;
  reuseFacts?: boolean;
  sources?: SourceRef[];
}

export class RuntimeError extends Error {
  readonly code:
    | 'IDEMPOTENCY_CONFLICT'
    | 'NOT_FOUND'
    | 'INVALID_INPUT'
    | 'BUDGET_EXCEEDED'
    | 'CANCELLED';

  constructor(
    code:
      | 'IDEMPOTENCY_CONFLICT'
      | 'NOT_FOUND'
      | 'INVALID_INPUT'
      | 'BUDGET_EXCEEDED'
      | 'CANCELLED',
    message: string,
  ) {
    super(message);
    this.name = 'RuntimeError';
    this.code = code;
  }
}
