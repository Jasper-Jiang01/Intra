import type {
  Artifact,
  Evidence,
  Fact,
  Run,
  RuntimeEvent,
  Snapshot,
  Step,
  Task,
} from './types.ts';

export interface IdempotencyRecord {
  principalId: string;
  requestId: string;
  inputHash: string;
  taskId: string;
  runId: string;
}

/**
 * Zero-body delivery audit record (v0.1 Section 4.1 & T20).
 * Stores ONLY task/request ID, timestamp, client label, allowlisted field category names,
 * policy decision, and local evidence reference — NEVER raw error messages, stack traces, URLs, or tokens.
 */
export interface DeliveryAuditRecord {
  id: string;
  requestId: string;
  timestamp: string;
  principalId: string;
  clientLabel: string;
  fieldCategories: string[];
  decision:
    | 'pairing_approved'
    | 'pairing_revoked'
    | 'pairing_scopes_updated'
    | 'paused_for_login'
    | 'approved_locked'
    | 'delivered_once'
    | 'rejected'
    | 'cancelled'
    | 'denied_unauthorized'
    | 'denied_scope_blocked'
    | 'denied_stale_or_switched'
    | 'denied_egress_leak_blocked'
    | 'denied_policy_blocked'
    | 'prompt_injection_flagged'
    | 'kill_switch_frozen'
    | 'kill_switch_resumed';
  sourceAnchorRef: string;
}

/**
 * Pure numeric & error-code funnel diagnostics (Sprint 2.3 & Sprint 5.1).
 * Contains ZERO business text, URLs, record IDs, or user identifiers.
 */
export interface OnboardingFunnelMetrics {
  appInitializedAt: string;
  firstPairedAt?: string;
  firstSourceReadyAt?: string;
  firstDeliveredAt?: string;
  installToPairMs?: number;
  pairToFirstDeliveryMs?: number;
  installToFirstDeliveryMs?: number;
  counters: {
    pairingApprovedCount: number;
    pairingRevokedCount: number;
    readRequestsTotal: number;
    deliveredOnceCount: number;
    rejectedCount: number;
    cancelledCount: number;
    staleBlockedCount: number;
    authWallPausedCount: number;
    extractionErrorCounts: Record<string, number>;
  };
}

export function createInitialFunnelMetrics(nowIso = new Date().toISOString()): OnboardingFunnelMetrics {
  return {
    appInitializedAt: nowIso,
    counters: {
      pairingApprovedCount: 0,
      pairingRevokedCount: 0,
      readRequestsTotal: 0,
      deliveredOnceCount: 0,
      rejectedCount: 0,
      cancelledCount: 0,
      staleBlockedCount: 0,
      authWallPausedCount: 0,
      extractionErrorCounts: {},
    },
  };
}

/**
 * Structured persistence layer for TaskService.
 * Uses clean transactional methods so a SQLite adapter can swap in without changing TaskService.
 */
export class RuntimeStore {
  readonly tasks = new Map<string, Task>();
  readonly runs = new Map<string, Run>();
  readonly steps = new Map<string, Step[]>();
  readonly snapshots = new Map<string, Snapshot>();
  readonly evidences = new Map<string, Evidence>();
  readonly facts = new Map<string, Fact>();
  readonly artifacts = new Map<string, Artifact>();
  readonly events = new Map<string, RuntimeEvent[]>();
  readonly idempotency = new Map<string, IdempotencyRecord>();
  readonly deliveryAudits: DeliveryAuditRecord[] = [];
  protected funnelMetrics: OnboardingFunnelMetrics = createInitialFunnelMetrics();
  private readonly eventListeners = new Set<(event: RuntimeEvent) => void>();

  onEvent(listener: (event: RuntimeEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  saveIdempotency(key: string, record: IdempotencyRecord): void {
    this.idempotency.set(key, structuredClone(record));
  }

  saveTask(task: Task): void {
    this.tasks.set(task.id, structuredClone(task));
  }

  getTask(taskId: string): Task | undefined {
    const t = this.tasks.get(taskId);
    return t ? structuredClone(t) : undefined;
  }

  saveRun(run: Run): void {
    this.runs.set(run.id, structuredClone(run));
  }

  getRun(runId: string): Run | undefined {
    const r = this.runs.get(runId);
    return r ? structuredClone(r) : undefined;
  }

  listRunsForTask(taskId: string): Run[] {
    return [...this.runs.values()]
      .filter((r) => r.taskId === taskId)
      .sort((a, b) => a.version - b.version)
      .map((r) => structuredClone(r));
  }

  saveStep(step: Step): void {
    const list = this.steps.get(step.runId) ?? [];
    const idx = list.findIndex((s) => s.id === step.id);
    if (idx >= 0) {
      list[idx] = structuredClone(step);
    } else {
      list.push(structuredClone(step));
    }
    this.steps.set(step.runId, list);
  }

  getSteps(runId: string): Step[] {
    return (this.steps.get(runId) ?? []).map((s) => structuredClone(s));
  }

  saveSnapshot(snapshot: Snapshot): void {
    this.snapshots.set(snapshot.id, structuredClone(snapshot));
  }

  getLatestSnapshotForSource(taskId: string, sourceId: string): Snapshot | undefined {
    const matches = [...this.snapshots.values()].filter(
      (s) => s.taskId === taskId && s.sourceId === sourceId,
    );
    return matches.at(-1);
  }

  saveEvidence(evidence: Evidence): void {
    this.evidences.set(evidence.id, structuredClone(evidence));
  }

  getEvidence(evidenceId: string): Evidence | undefined {
    const ev = this.evidences.get(evidenceId);
    return ev ? structuredClone(ev) : undefined;
  }

  saveFact(fact: Fact): void {
    this.facts.set(fact.id, structuredClone(fact));
  }

  listFactsForTask(taskId: string): Fact[] {
    return [...this.facts.values()]
      .filter((f) => f.taskId === taskId)
      .map((f) => structuredClone(f));
  }

  saveArtifact(artifact: Artifact): void {
    this.artifacts.set(artifact.id, structuredClone(artifact));
  }

  getArtifact(artifactId: string): Artifact | undefined {
    const a = this.artifacts.get(artifactId);
    return a ? structuredClone(a) : undefined;
  }

  appendEvent(runId: string, type: RuntimeEvent['type'], payload: Record<string, unknown>): RuntimeEvent {
    const list = this.events.get(runId) ?? [];
    const event: RuntimeEvent = {
      runId,
      seq: list.length + 1,
      type,
      timestamp: new Date().toISOString(),
      payload,
    };
    list.push(event);
    this.events.set(runId, list);
    const cloned = structuredClone(event);
    for (const listener of this.eventListeners) {
      try {
        listener(cloned);
      } catch {
        // Ignore listener errors so store writes never fail
      }
    }
    return cloned;
  }

  getEvents(runId: string, afterSeq = 0): RuntimeEvent[] {
    return (this.events.get(runId) ?? [])
      .filter((e) => e.seq > afterSeq)
      .map((e) => structuredClone(e));
  }

  /**
   * Deletes all local snapshots, evidences, facts, artifacts, runs, steps, and events for a task (T12).
   */
  deleteTaskData(taskId: string): void {
    this.tasks.delete(taskId);
    for (const [runId, run] of [...this.runs.entries()]) {
      if (run.taskId === taskId) {
        this.runs.delete(runId);
        this.steps.delete(runId);
        this.events.delete(runId);
      }
    }
    for (const [id, snap] of [...this.snapshots.entries()]) {
      if (snap.taskId === taskId) this.snapshots.delete(id);
    }
    for (const [id, ev] of [...this.evidences.entries()]) {
      if (ev.taskId === taskId) this.evidences.delete(id);
    }
    for (const [id, fact] of [...this.facts.entries()]) {
      if (fact.taskId === taskId) this.facts.delete(id);
    }
    for (const [id, art] of [...this.artifacts.entries()]) {
      if (art.taskId === taskId) this.artifacts.delete(id);
    }
    for (const [key, rec] of [...this.idempotency.entries()]) {
      if (rec.taskId === taskId) this.idempotency.delete(key);
    }
  }

  saveDeliveryAudit(record: DeliveryAuditRecord): void {
    this.deliveryAudits.push(structuredClone(record));
  }

  listDeliveryAudits(): DeliveryAuditRecord[] {
    return this.deliveryAudits.map((r) => structuredClone(r));
  }

  /** Only the local host (null) may inspect receipts from any client. */
  hasDeliveredEvidence(evidenceId: string, principalId: string | null): boolean {
    return this.deliveryAudits.some((record) =>
      record.decision === 'delivered_once' &&
      record.sourceAnchorRef === evidenceId &&
      (principalId === null || record.principalId === principalId),
    );
  }

  clearDeliveryAudits(): void {
    this.deliveryAudits.length = 0;
    this.funnelMetrics = createInitialFunnelMetrics();
  }

  getFunnelMetrics(): OnboardingFunnelMetrics {
    return structuredClone(this.funnelMetrics);
  }

  saveFunnelMetrics(metrics: OnboardingFunnelMetrics): void {
    this.funnelMetrics = structuredClone(metrics);
  }
}
