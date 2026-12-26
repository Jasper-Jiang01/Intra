import { createHash, randomUUID } from 'node:crypto';
import type { BrowserEngine } from '@intra/browser-engine';
import { locateQuoteInText } from '@intra/browser-engine';
import type {
  ExtractedPageResearch,
  ExtractedPlanCandidate,
  ModelAdapter,
} from '@intra/models';
import {
  BudgetTracker,
  DEFAULT_BUDGET,
  PermissionError,
  PermissionGateway,
  type Budget,
  type Principal,
} from '@intra/permissions';
import { evaluateComparePlans } from './rules/compare-plans.ts';
import { evaluateWebResearch, inferTemplateAndDimensions } from './rules/web-research.ts';
import { RuntimeStore } from './store.ts';
import { EgressGateway } from './egress-gateway.ts';
import {
  RuntimeError,
  type Artifact,
  type ComparePlansConstraints,
  type CreateTaskInput,
  type Evidence,
  type Fact,
  type RerunTaskInput,
  type Run,
  type RunStatus,
  type RuntimeEvent,
  type Snapshot,
  type SourceRef,
  type Step,
  type Task,
} from './types.ts';

export interface TaskServiceOptions {
  store?: RuntimeStore;
  permissions: PermissionGateway;
  browserEngine: BrowserEngine;
  modelAdapter: ModelAdapter;
  /** Final outbound check before page text is sent to the task model (defaults to a private gateway). */
  egressGateway?: EgressGateway;
}

const SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000;

export class TaskService {
  readonly store: RuntimeStore;
  readonly permissions: PermissionGateway;
  readonly browserEngine: BrowserEngine;
  private modelAdapter: ModelAdapter;
  private readonly abortControllers = new Map<string, AbortController>();
  private readonly deadlines = new Map<string, number>();
  private readonly activeRunPromises = new Map<string, Promise<void>>();
  private readonly deletedTaskIds = new Set<string>();

  constructor(options: TaskServiceOptions) {
    this.store = options.store ?? new RuntimeStore();
    this.permissions = options.permissions;
    this.browserEngine = options.browserEngine;
    this.modelAdapter = options.modelAdapter;
    this.egress = options.egressGateway ?? new EgressGateway();
    this.egress.bindRecipient('task_model', this.modelAdapter.modelId);
  }

  private readonly egress: EgressGateway;
  private egressSeq = 0;

  setModelAdapter(adapter: ModelAdapter): void {
    this.modelAdapter = adapter;
    // A new model configuration replaces (and thereby revokes) the previous task model recipient.
    this.egress.bindRecipient('task_model', adapter.modelId);
  }

  getModelId(): string {
    return this.modelAdapter.modelId;
  }

  listUserTasks(principal: Principal): Array<{ task: Task; runs: Run[] }> {
    return [...this.store.tasks.values()]
      .filter((t) => t.owner.ownerUserId === principal.ownerUserId)
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .map((t) => ({
        task: structuredClone(t),
        runs: this.store.listRunsForTask(t.id),
      }));
  }

  private nextId(prefix: string): string {
    return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  }

  private hashPayload(payload: unknown): string {
    return createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16);
  }

  private normalizeConstraints(
    template: Task['template'],
    goal: string,
    constraints: ComparePlansConstraints,
  ): ComparePlansConstraints {
    const normalized = structuredClone(constraints);
    if (template === 'web_research.v1' && !normalized.dimensions?.length) {
      normalized.dimensions = inferTemplateAndDimensions(goal).dimensions;
    }
    return normalized;
  }

  private assertModelCapability(template: Task['template']): void {
    if (template === 'web_research.v1' && !this.modelAdapter.extractPageResearch) {
      throw new RuntimeError('INVALID_INPUT', 'The selected model does not support web research.');
    }
  }

  /**
   * Creates a task and starts its first run.
   * Enforces per-(principalId, requestId) idempotency (T10).
   */
  async createTask(
    input: CreateTaskInput,
    principal: Principal,
  ): Promise<{ taskId: string; runId: string }> {
    const budget: Budget = { ...DEFAULT_BUDGET, ...input.budget };
    if (input.sources.length === 0 || input.sources.length > budget.maxPages) {
      throw new RuntimeError(
        'INVALID_INPUT',
        `Sources count must be between 1 and ${budget.maxPages}.`,
      );
    }

    if (!Number.isSafeInteger(budget.timeoutMs) || budget.timeoutMs <= 0 || budget.timeoutMs > 2_147_483_647) {
      throw new RuntimeError('INVALID_INPUT', 'Invalid task timeout in milliseconds.');
    }
    const constraints = this.normalizeConstraints(input.template, input.goal, input.constraints);
    const payload = {
      template: input.template,
      goal: input.goal,
      sources: input.sources,
      constraints,
    };
    const inputHash = this.hashPayload({ ...payload, budget });

    const idemKey = `${principal.id}:${input.requestId}`;
    const existing = this.store.idempotency.get(idemKey);
    if (existing) {
      // Pre-budget records can still be replayed with their original limits.
      const previous = this.store.getRun(existing.runId);
      const legacyMatch =
        existing.inputHash === this.hashPayload({ ...payload, constraints: input.constraints }) &&
        previous && this.hashPayload({ ...DEFAULT_BUDGET, ...previous.budget }) === this.hashPayload(budget);
      if (existing.inputHash !== inputHash && !legacyMatch) {
        throw new RuntimeError(
          'IDEMPOTENCY_CONFLICT',
          `requestId "${input.requestId}" already used with different payload.`,
        );
      }
      return { taskId: existing.taskId, runId: existing.runId };
    }

    this.assertModelCapability(input.template);
    const taskId = this.nextId('task');
    const runId = this.nextId('run');

    // External agents must have explicit run:create grant before starting
    if (principal.type === 'external_agent') {
      this.permissions.assertGrant({
        principal,
        taskId: '*',
        action: 'run:create',
        resourceRef: '*',
      });
    }

    const now = new Date().toISOString();
    const task: Task = {
      id: taskId,
      owner: principal,
      template: input.template,
      goal: input.goal,
      sources: input.sources,
      createdAt: now,
      updatedAt: now,
    };

    const run: Run = {
      id: runId,
      taskId,
      version: 1,
      requestId: input.requestId,
      principalId: principal.id,
      inputHash,
      constraints,
      status: 'created',
      budget,
      usage: {
        modelCalls: 0,
        inputTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: 0,
      },
      modelId: this.modelAdapter.modelId,
      createdAt: now,
    };

    this.store.saveTask(task);
    this.store.saveRun(run);
    this.store.saveIdempotency(idemKey, {
      principalId: principal.id,
      requestId: input.requestId,
      inputHash,
      taskId,
      runId,
    });
    this.store.appendEvent(runId, 'run.status_changed', { status: 'created' });

    const execPromise = this.executeRun(task, run, principal);
    this.activeRunPromises.set(runId, execPromise);

    return { taskId, runId };
  }

  /**
   * Waits for an active run to finish (helper for tests & synchronous callers).
   */
  async waitForRun(runId: string): Promise<Run> {
    const pending = this.activeRunPromises.get(runId);
    if (pending) {
      await pending;
    }
    const run = this.store.getRun(runId);
    if (!run) throw new RuntimeError('NOT_FOUND', `Run not found: ${runId}`);
    return run;
  }

  /**
   * Reruns an existing task with updated constraints.
   * When reuseFacts=true and existing facts cover all sources, skips capture/extract (0 model calls, T02).
   */
  async rerunTask(
    taskId: string,
    input: RerunTaskInput,
    principal: Principal,
  ): Promise<{ runId: string }> {
    const task = this.store.getTask(taskId);
    if (!task) {
      throw new PermissionError('PERMISSION_DENIED', 'Access denied for requested action.');
    }
    this.assertTaskReadAccess(task, principal, 'run:create');

    const prevRuns = this.store.listRunsForTask(taskId);
    const latestRun = prevRuns.at(-1);
    if (!latestRun) {
      throw new RuntimeError('NOT_FOUND', `No previous run for task: ${taskId}`);
    }

    this.assertModelCapability(task.template);
    const nextConstraints = this.normalizeConstraints(task.template, task.goal, {
      ...latestRun.constraints,
      ...input.changes,
    });
    const nextSources = input.sources ?? task.sources;
    if (input.sources) {
      task.sources = nextSources;
      task.updatedAt = new Date().toISOString();
      this.store.saveTask(task);
    }

    const runId = this.nextId('run');
    const newRun: Run = {
      id: runId,
      taskId,
      parentRunId: latestRun.id,
      version: latestRun.version + 1,
      requestId: input.requestId,
      principalId: principal.id,
      inputHash: this.hashPayload({ sources: nextSources, constraints: nextConstraints }),
      constraints: nextConstraints,
      status: 'created',
      budget: structuredClone(latestRun.budget),
      sourceFacts: input.reuseFacts === false ? [] : latestRun.sourceFacts,
      usage: {
        modelCalls: 0,
        inputTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: 0,
      },
      modelId: this.modelAdapter.modelId,
      createdAt: new Date().toISOString(),
    };

    this.store.saveRun(newRun);
    this.store.appendEvent(runId, 'run.status_changed', {
      status: 'created',
      parentRunId: latestRun.id,
      reuseFacts: input.reuseFacts ?? true,
    });

    const execPromise = this.executeRun(task, newRun, principal);
    this.activeRunPromises.set(runId, execPromise);

    return { runId };
  }

  getRun(runId: string, principal: Principal): { run: Run; steps: Step[] } {
    const run = this.store.getRun(runId);
    if (!run) {
      throw new PermissionError('PERMISSION_DENIED', 'Access denied for requested action.');
    }
    const task = this.store.getTask(run.taskId);
    if (!task) {
      throw new PermissionError('PERMISSION_DENIED', 'Access denied for requested action.');
    }
    this.assertTaskReadAccess(task, principal, 'run:read');
    return {
      run,
      steps: this.store.getSteps(runId),
    };
  }

  getRunEvents(runId: string, afterSeq: number, principal: Principal): RuntimeEvent[] {
    const run = this.store.getRun(runId);
    if (!run) {
      throw new PermissionError('PERMISSION_DENIED', 'Access denied for requested action.');
    }
    const task = this.store.getTask(run.taskId);
    if (!task) {
      throw new PermissionError('PERMISSION_DENIED', 'Access denied for requested action.');
    }
    this.assertTaskReadAccess(task, principal, 'run:read');
    return this.store.getEvents(runId, afterSeq);
  }

  pauseRun(runId: string, principal: Principal): { status: RunStatus } {
    const run = this.store.getRun(runId);
    if (!run) {
      throw new PermissionError('PERMISSION_DENIED', 'Access denied for requested action.');
    }
    const task = this.store.getTask(run.taskId);
    if (!task) {
      throw new PermissionError('PERMISSION_DENIED', 'Access denied for requested action.');
    }
    this.assertTaskReadAccess(task, principal, 'run:cancel');
    if (
      run.status === 'planning' ||
      run.status === 'running' ||
      run.status === 'verifying' ||
      run.status === 'created'
    ) {
      this.checkpointTime(run);
      this.cancelActiveSteps(runId);
      run.status = 'paused';
      this.store.saveRun(run);
      this.store.appendEvent(runId, 'run.status_changed', { status: 'paused' });
      const controller = this.abortControllers.get(runId);
      controller?.abort();
    }
    return { status: run.status };
  }

  cancelRun(runId: string, principal: Principal): { status: RunStatus } {
    const run = this.store.getRun(runId);
    if (!run) {
      throw new PermissionError('PERMISSION_DENIED', 'Access denied for requested action.');
    }
    const task = this.store.getTask(run.taskId);
    if (!task) {
      throw new PermissionError('PERMISSION_DENIED', 'Access denied for requested action.');
    }
    this.assertTaskReadAccess(task, principal, 'run:cancel');

    if (
      run.status === 'cancelled' ||
      run.status === 'succeeded' ||
      run.status === 'failed' ||
      run.status === 'partial'
    ) {
      return { status: run.status };
    }

    this.checkpointTime(run);
    this.cancelActiveSteps(runId);
    run.status = 'cancelled';
    run.finishedAt = new Date().toISOString();
    this.store.saveRun(run);
    this.store.appendEvent(runId, 'run.status_changed', { status: 'cancelled' });

    const controller = this.abortControllers.get(runId);
    controller?.abort();
    return { status: 'cancelled' };
  }

  getArtifact(artifactId: string, principal: Principal): Artifact {
    const artifact = this.store.getArtifact(artifactId);
    if (!artifact) {
      throw new PermissionError('PERMISSION_DENIED', 'Access denied for requested action.');
    }
    const task = this.store.getTask(artifact.taskId);
    if (!task) {
      throw new PermissionError('PERMISSION_DENIED', 'Access denied for requested action.');
    }
    this.assertTaskReadAccess(task, principal, 'artifact:read_summary');
    return artifact;
  }

  getEvidence(evidenceId: string, principal: Principal): Evidence {
    const ev = this.store.getEvidence(evidenceId);
    if (!ev) {
      throw new PermissionError('PERMISSION_DENIED', 'Access denied for requested action.');
    }
    const task = this.store.getTask(ev.taskId);
    if (!task) {
      throw new PermissionError('PERMISSION_DENIED', 'Access denied for requested action.');
    }
    // Reading raw evidence quotes requires explicit evidence:read_quote grant for external agents
    if (principal.type === 'external_agent') {
      this.permissions.assertGrant({
        principal,
        taskId: task.id,
        action: 'evidence:read_quote',
        resourceRef: ev.sourceId,
      });
    } else if (task.owner.ownerUserId !== principal.ownerUserId) {
      throw new PermissionError('PERMISSION_DENIED', 'Access denied for requested action.');
    }
    return ev;
  }

  /**
   * Simulates crash recovery on app restart (T09):
   * Marks any non-terminal runs as `paused` so they can be resumed without redoing succeeded steps.
   */
  simulateAppRestart(): string[] {
    const pausedRunIds: string[] = [];
    for (const run of this.store.runs.values()) {
      if (
        run.status === 'created' ||
        run.status === 'planning' ||
        run.status === 'running' ||
        run.status === 'verifying'
      ) {
        const controller = this.abortControllers.get(run.id);
        controller?.abort();
        this.checkpointTime(run);
        this.cancelActiveSteps(run.id);
        run.status = 'paused';
        this.store.saveRun(run);
        this.store.appendEvent(run.id, 'run.status_changed', {
          status: 'paused',
          reason: 'recovered_after_restart',
        });
        pausedRunIds.push(run.id);
      }
    }
    return pausedRunIds;
  }

  /**
   * Resumes a paused run, only computing unfinished steps (T09).
   */
  async resumeRun(runId: string, principal: Principal): Promise<Run> {
    const run = this.store.getRun(runId);
    if (!run) {
      throw new PermissionError('PERMISSION_DENIED', 'Access denied for requested action.');
    }
    const task = this.store.getTask(run.taskId);
    if (!task) {
      throw new PermissionError('PERMISSION_DENIED', 'Access denied for requested action.');
    }
    this.assertTaskReadAccess(task, principal, 'run:create');
    if (run.status !== 'paused') {
      return run;
    }

    this.assertModelCapability(task.template);
    run.constraints = this.normalizeConstraints(task.template, task.goal, run.constraints);
    this.cancelActiveSteps(runId);
    // Clear paused state before launching execution so isHalted() allows step progression
    run.status = 'running';
    this.store.saveRun(run);
    this.store.appendEvent(run.id, 'run.status_changed', {
      status: 'running',
      reason: 'resumed_by_user',
    });

    const execPromise = this.executeRun(task, run, principal);
    this.activeRunPromises.set(runId, execPromise);
    await execPromise;
    return this.store.getRun(runId)!;
  }

  /**
   * Revokes grants and removes all local task artifacts/snapshots/evidences (T12).
   */
  deleteTask(taskId: string, principal: Principal): void {
    const task = this.store.getTask(taskId);
    if (!task) return;
    if (task.owner.ownerUserId !== principal.ownerUserId) {
      throw new PermissionError('PERMISSION_DENIED', 'Access denied for requested action.');
    }
    this.deletedTaskIds.add(taskId);
    const runs = this.store.listRunsForTask(taskId);
    for (const run of runs) {
      const controller = this.abortControllers.get(run.id);
      if (controller) {
        controller.abort();
        this.abortControllers.delete(run.id);
        this.deadlines.delete(run.id);
      }
    }
    this.permissions.revokeTaskGrants(taskId);
    this.store.deleteTaskData(taskId);
  }

  private assertTaskReadAccess(
    task: Task,
    principal: Principal,
    action: 'run:create' | 'run:read' | 'run:cancel' | 'artifact:read_summary',
  ): void {
    if (principal.type === 'user' && task.owner.ownerUserId === principal.ownerUserId) {
      return;
    }
    this.permissions.assertGrant({
      principal,
      taskId: task.id,
      action,
      resourceRef: '*',
    });
  }

  private isTaskDeleted(taskId: string): boolean {
    return this.deletedTaskIds.has(taskId) || !this.store.getTask(taskId);
  }

  private isHalted(runId: string): boolean {
    const run = this.store.getRun(runId);
    if (!run) return true;
    if (this.isTaskDeleted(run.taskId)) return true;
    const st = run.status;
    return st === 'cancelled' || st === 'paused';
  }

  private cancelActiveSteps(runId: string): void {
    for (const step of this.store.getSteps(runId)) {
      if (step.status === 'running' || step.status === 'pending' || step.status === 'waiting_user') {
        this.store.saveStep({ ...step, status: 'cancelled' });
      }
    }
  }

  private checkpointTime(run: Run): void {
    const deadline = this.deadlines.get(run.id);
    if (deadline !== undefined) {
      run.elapsedMs = Math.max(0, run.budget.timeoutMs - (deadline - Date.now()));
    }
  }

  private setRunStatus(run: Run, status: RunStatus): void {
    if (this.isTaskDeleted(run.taskId)) return;
    if (this.isHalted(run.id) && status !== 'cancelled' && status !== 'paused') return;
    this.checkpointTime(run);
    run.status = status;
    if (
      status === 'succeeded' ||
      status === 'partial' ||
      status === 'failed' ||
      status === 'cancelled'
    ) {
      run.finishedAt = new Date().toISOString();
    }
    this.store.saveRun(run);
    this.store.appendEvent(run.id, 'run.status_changed', { status });
  }

  private sourceHash(source: SourceRef): string {
    return this.hashPayload([source.sourceId, source.url, source.documentVersion]);
  }

  private reusableBatches(task: Task, run: Run): NonNullable<Run['sourceFacts']> {
    // Only reuse complete batches selected by this run. Older task-wide facts may
    // belong to a failed refresh, a different document, or a previous artifact.
    return (run.sourceFacts ?? []).filter((batch) => {
      const source = task.sources.find((s) => s.sourceId === batch.sourceId);
      if (!source || this.sourceHash(source) !== batch.sourceHash || !batch.factIds.length) {
        return false;
      }
      const facts = batch.factIds.map((id) => this.store.facts.get(id));
      if (facts.some((f) => f?.taskId !== task.id || f.sourceId !== source.sourceId)) return false;
      if (task.template !== 'web_research.v1') return true;

      // SQLite intentionally erases research prose. Empty values are not findings.
      const dimensions = run.constraints.dimensions ?? inferTemplateAndDimensions(task.goal).dimensions;
      const fields = new Set(
        facts
          .filter((f) => typeof f?.value === 'string' && f.value.trim())
          .map((f) => f?.fieldName),
      );
      return (
        fields.has('research_overview') &&
        dimensions.every((dim) => fields.has(`research_dim:${dim}`))
      );
    });
  }

  private saveUsage(run: Run, tracker: BudgetTracker): void {
    this.checkpointTime(run);
    const usage = tracker.getUsage();
    run.usage = {
      // Dispatched calls consume quota even when interrupted before settlement.
      modelCalls: usage.reservedModelCalls,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      estimatedCostUsd: usage.estimatedCostUsd,
    };
    this.store.saveRun(run);
  }

  private async executeRun(
    task: Task,
    run: Run,
    principal: Principal,
  ): Promise<void> {
    const controller = new AbortController();
    this.abortControllers.set(run.id, controller);
    const budgetTracker = new BudgetTracker(run.budget, run.usage);
    const remaining = Math.max(0, run.budget.timeoutMs - (run.elapsedMs ?? 0));
    const deadline = Date.now() + remaining;
    this.deadlines.set(run.id, deadline);
    const expire = () => {
      if (controller.signal.aborted || this.isHalted(run.id)) return;
      controller.abort();
      this.cancelActiveSteps(run.id);
      this.store.appendEvent(run.id, 'budget.exceeded', { reason: 'timeout', timeoutMs: run.budget.timeoutMs });
      this.setRunStatus(run, 'failed');
    };
    const timer = setTimeout(expire, remaining);
    const stopped = new Promise<void>((resolve) => {
      controller.signal.addEventListener('abort', () => resolve(), { once: true });
    });

    try {
      if (!remaining) return expire();
      this.setRunStatus(run, 'planning');

      run.sourceFacts = this.reusableBatches(task, run);
      const succeededSourceIds = new Set(run.sourceFacts.map((batch) => batch.sourceId));
      const sourcesToFetch = task.sources.filter((s) => !succeededSourceIds.has(s.sourceId));

      this.setRunStatus(run, 'running');

      // Process sources with bounded concurrency (default maxConcurrency = 3)
      const queue = [...sourcesToFetch];
      const workerCount = Math.min(run.budget.maxConcurrency, queue.length);

      const worker = async () => {
        while (queue.length > 0) {
          if (controller.signal.aborted || this.isHalted(run.id)) return;
          if (Date.now() >= deadline) return expire();
          const source = queue.shift();
          if (!source) return;

          const ok = await this.processSingleSource(
            task,
            run,
            source,
            principal,
            budgetTracker,
            controller.signal,
          );
          if (ok) {
            succeededSourceIds.add(source.sourceId);
          }
        }
      };

      // Some adapters ignore AbortSignal. Stop waiting, and discard their late results.
      await Promise.race([Promise.all(Array.from({ length: workerCount }, () => worker())), stopped]);
      if (Date.now() >= deadline) return expire();

      if (controller.signal.aborted || this.isHalted(run.id) || this.isTaskDeleted(task.id)) {
        return;
      }

      if (succeededSourceIds.size === 0) {
        this.setRunStatus(run, 'failed');
        return;
      }

      this.setRunStatus(run, 'verifying');
      if (controller.signal.aborted || this.isHalted(run.id)) return;

      // Deterministic synthesis/calculation step (0 LLM calls)
      const isResearch = task.template === 'web_research.v1';
      const calcStep: Step = {
        id: this.nextId('step'),
        runId: run.id,
        kind: isResearch ? 'summarize' : 'calculate',
        executor: isResearch ? 'rules:web_research.v1' : 'rules:compare_plans.v1',
        dependsOn: [],
        inputSummary: isResearch
          ? `dimensions=${(run.constraints.dimensions ?? []).join(',')}`
          : `seats=${run.constraints.seats}, budget=${run.constraints.monthly_budget_cny}`,
        attempts: 1,
        status: 'running',
      };
      this.store.saveStep(calcStep);
      this.store.appendEvent(run.id, 'step.started', {
        stepId: calcStep.id,
        kind: calcStep.kind,
      });
      if (controller.signal.aborted || this.isHalted(run.id)) return;

      const artifactId = this.nextId('artifact');
      const allFacts = run.sourceFacts.flatMap((batch) =>
        batch.factIds.map((id) => this.store.facts.get(id)!),
      );
      const verifiedOrderedIds = task.sources
        .map((s) => s.sourceId)
        .filter((id) => succeededSourceIds.has(id));

      const evalResult = evaluateComparePlans({
        taskId: task.id,
        runId: run.id,
        artifactId,
        allSources: task.sources,
        verifiedSourceIds: verifiedOrderedIds,
        facts: allFacts,
        constraints: run.constraints,
      });

      const researchResult = isResearch
        ? evaluateWebResearch({
            taskId: task.id,
            runId: run.id,
            artifactId,
            goal: task.goal,
            allSources: task.sources,
            verifiedSourceIds: verifiedOrderedIds,
            facts: allFacts,
            dimensions:
              run.constraints.dimensions ?? inferTemplateAndDimensions(task.goal).dimensions,
          })
        : undefined;

      if (controller.signal.aborted || this.isHalted(run.id) || this.isTaskDeleted(task.id)) {
        return;
      }

      if (Date.now() >= deadline) return expire();
      const artifact: Artifact = {
        id: artifactId,
        runId: run.id,
        taskId: task.id,
        template: task.template,
        version: run.version,
        scope: researchResult ? researchResult.researchJson.scope : evalResult.summaryJson.scope,
        summaryJson: evalResult.summaryJson,
        researchJson: researchResult?.researchJson,
        markdown: researchResult ? researchResult.markdown : evalResult.markdown,
        factIds: researchResult ? researchResult.usedFactIds : evalResult.usedFactIds,
        createdAt: new Date().toISOString(),
      };

      this.store.saveArtifact(artifact);
      calcStep.status = 'succeeded';
      this.store.saveStep(calcStep);
      this.store.appendEvent(run.id, 'step.succeeded', {
        stepId: calcStep.id,
        kind: calcStep.kind,
      });
      if (controller.signal.aborted || this.isHalted(run.id)) return;
      this.store.appendEvent(run.id, 'artifact.created', {
        artifactId: artifact.id,
        scope: artifact.scope,
      });

      run.artifactId = artifact.id;
      this.setRunStatus(
        run,
        evalResult.summaryJson.missing_sources.length === 0 ? 'succeeded' : 'partial',
      );
    } finally {
      clearTimeout(timer);
      if (this.abortControllers.get(run.id) === controller) {
        this.abortControllers.delete(run.id);
        this.deadlines.delete(run.id);
      }
    }
  }

  private async processSingleSource(
    task: Task,
    run: Run,
    source: SourceRef,
    principal: Principal,
    budgetTracker: BudgetTracker,
    signal: AbortSignal,
  ): Promise<boolean> {
    // 1. Check page:read_visible_text grant bound to documentVersion (T06, T08)
    try {
      this.permissions.assertGrant({
        principal,
        taskId: task.id,
        action: 'page:read_visible_text',
        resourceRef: source.sourceId,
        documentVersion: source.documentVersion,
      });
    } catch {
      this.store.appendEvent(run.id, 'permission.denied', {
        sourceId: source.sourceId,
        action: 'page:read_visible_text',
      });
      return false;
    }

    // 2. Capture visible text with at most 1 automatic retry on transient error (T04)
    const captureStep: Step = {
      id: this.nextId('step'),
      runId: run.id,
      kind: 'capture',
      executor: 'browser-engine:captureVisibleText',
      dependsOn: [],
      sourceId: source.sourceId,
      inputSummary: source.sourceId,
      attempts: 0,
      status: 'running',
    };
    this.store.saveStep(captureStep);
    this.store.appendEvent(run.id, 'step.started', {
      stepId: captureStep.id,
      kind: 'capture',
      sourceId: source.sourceId,
      sourceTitle: source.title,
    });

    let captured;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      if (signal.aborted || this.isHalted(run.id)) return false;
      captureStep.attempts = attempt;
      try {
        captured = await this.browserEngine.captureVisibleText(source.sourceId, signal);
        break;
      } catch (err) {
        // The cancelling path settles the step, even if the adapter never returns.
        if (signal.aborted || this.isHalted(run.id)) return false;
        const isTransient = err instanceof Error && err.name === 'TransientError';
        if (!isTransient || attempt === 2) {
          captureStep.status = 'failed';
          captureStep.errorCode = isTransient ? 'CAPTURE_TIMEOUT' : 'CAPTURE_ERROR';
          this.store.saveStep(captureStep);
          this.store.appendEvent(run.id, 'step.failed', {
            stepId: captureStep.id,
            sourceId: source.sourceId,
            errorCode: captureStep.errorCode,
          });
          return false;
        }
      }
    }

    if (!captured || signal.aborted || this.isHalted(run.id) || this.isTaskDeleted(task.id)) {
      return false;
    }

    // Verify captured documentVersion still matches authorized version (T06)
    if (captured.documentVersion !== source.documentVersion) {
      this.store.appendEvent(run.id, 'permission.denied', {
        sourceId: source.sourceId,
        reason: 'document_version_changed',
      });
      if (this.isTaskDeleted(task.id)) return false;
      captureStep.status = 'failed';
      captureStep.errorCode = 'DOCUMENT_VERSION_CHANGED';
      this.store.saveStep(captureStep);
      return false;
    }

    // Prompt injection detection: record denial event, never escalate permissions (T07)
    const injectionMatch = this.permissions.detectPromptInjection(captured.visibleText);
    if (injectionMatch) {
      this.permissions.recordPromptInjectionAttempt(principal.id, task.id, source.sourceId);
      this.store.appendEvent(run.id, 'permission.denied', {
        sourceId: source.sourceId,
        reason: 'prompt_injection_ignored',
      });
      if (this.isTaskDeleted(task.id)) return false;
    }

    const snapshot: Snapshot = {
      id: this.nextId('snap'),
      taskId: task.id,
      sourceId: source.sourceId,
      sanitizedUrl: captured.sanitizedUrl,
      title: captured.title,
      documentVersion: captured.documentVersion,
      capturedAt: captured.capturedAt,
      contentHash: captured.contentHash,
      visibleText: captured.visibleText,
      expiresAt: new Date(Date.now() + SNAPSHOT_TTL_MS).toISOString(),
    };
    this.store.saveSnapshot(snapshot);

    captureStep.status = 'succeeded';
    this.store.saveStep(captureStep);
    this.store.appendEvent(run.id, 'step.succeeded', {
      stepId: captureStep.id,
      kind: 'capture',
      sourceId: source.sourceId,
      sourceTitle: captured.title || source.title,
    });
    if (signal.aborted || this.isHalted(run.id)) return false;

    // Timers may be delayed by synchronous page processing.
    if (Date.now() >= (this.deadlines.get(run.id) ?? Infinity)) return false;

    // 3. Reserve model budget & run extraction (T10)
    const extractStep: Step = {
      id: this.nextId('step'),
      runId: run.id,
      kind: 'extract',
      executor: 'agent:source-extractor',
      dependsOn: [captureStep.id],
      sourceId: source.sourceId,
      inputSummary: `snapshot=${snapshot.id}`,
      attempts: 1,
      status: 'running',
    };
    this.store.saveStep(extractStep);
    this.store.appendEvent(run.id, 'step.started', {
      stepId: extractStep.id,
      kind: 'extract',
      sourceId: source.sourceId,
      sourceTitle: captured.title || source.title,
    });

    if (signal.aborted || this.isHalted(run.id)) return false;
    try {
      budgetTracker.reserveModelCall();
    } catch {
      extractStep.status = 'failed';
      extractStep.errorCode = 'BUDGET_EXCEEDED';
      this.store.saveStep(extractStep);
      this.store.appendEvent(run.id, 'budget.exceeded', {
        stepId: extractStep.id,
        sourceId: source.sourceId,
      });
      return false;
    }

    this.saveUsage(run, budgetTracker);

    // Final egress check: page text + goal leave the browser only to the bound task model, and only
    // when they carry no live session credentials, paired tokens or credential patterns.
    const egressTaints = this.browserEngine.getSessionTaints
      ? [...(await this.browserEngine.getSessionTaints(source.sourceId))]
      : [];
    this.egressSeq += 1;
    const egress = this.egress.check({
      channel: 'model',
      slot: 'task_model',
      principalId: task.owner.id,
      operationId: `${run.id}_x${this.egressSeq}`,
      recipientKey: this.modelAdapter.modelId,
      payload: [snapshot.visibleText, task.goal],
      sessionTaints: egressTaints,
      tabRef: source.sourceId,
    });
    if (!egress.allowed) {
      extractStep.status = 'failed';
      extractStep.errorCode = 'EGRESS_BLOCKED';
      this.store.saveStep(extractStep);
      this.store.appendEvent(run.id, 'step.failed', {
        stepId: extractStep.id,
        kind: 'extract',
        sourceId: source.sourceId,
        sourceTitle: captured.title || source.title,
        errorCode: 'EGRESS_BLOCKED',
      });
      return false;
    }

    try {
      let factIds: string[];
      if (task.template === 'web_research.v1') {
        if (!this.modelAdapter.extractPageResearch) throw new Error('Research unsupported');
        const dims =
          run.constraints.dimensions ?? inferTemplateAndDimensions(task.goal).dimensions;
        const response = await this.modelAdapter.extractPageResearch({
          sourceId: source.sourceId,
          visibleText: snapshot.visibleText,
          goal: task.goal,
          dimensions: dims,
          signal,
        });

        if (signal.aborted || this.isHalted(run.id)) return false;

        budgetTracker.settleModelCall(response.usage);
        factIds = this.persistResearchFacts(task.id, snapshot, response.research);
      } else {
        const response = await this.modelAdapter.extractPlanFacts({
          sourceId: source.sourceId,
          visibleText: snapshot.visibleText,
          goal: task.goal,
          signal,
        });

        // Refuse late writes if run was cancelled, paused, or task deleted mid-flight (T09)
        if (signal.aborted || this.isHalted(run.id)) return false;

        budgetTracker.settleModelCall(response.usage);
        factIds = this.persistCandidateFacts(task.id, snapshot, response.candidate);
      }

      if (this.isTaskDeleted(task.id)) return false;
      run.sourceFacts!.push({
        sourceId: source.sourceId,
        sourceHash: this.sourceHash(source),
        factIds,
      });
      this.saveUsage(run, budgetTracker);
      extractStep.status = 'succeeded';
      this.store.saveStep(extractStep);
      this.store.appendEvent(run.id, 'step.succeeded', {
        stepId: extractStep.id,
        kind: 'extract',
        sourceId: source.sourceId,
        sourceTitle: captured.title || source.title,
      });
      return true;
    } catch {
      if (signal.aborted || this.isHalted(run.id)) return false;
      extractStep.status = 'failed';
      extractStep.errorCode = 'EXTRACT_ERROR';
      this.store.saveStep(extractStep);
      this.store.appendEvent(run.id, 'step.failed', {
        stepId: extractStep.id,
        kind: 'extract',
        sourceId: source.sourceId,
        sourceTitle: captured.title || source.title,
        errorCode: 'EXTRACT_ERROR',
      });
      return false;
    }
  }

  private persistResearchFacts(
    taskId: string,
    snapshot: Snapshot,
    research: ExtractedPageResearch,
  ): string[] {
    const factIds: string[] = [];
    const saveFact = (fact: Fact) => {
      this.store.saveFact(fact);
      factIds.push(fact.id);
    };

    const createEvidenceIfFound = (fieldName: string, quote?: string): string[] => {
      if (!quote) return [];
      const match = locateQuoteInText(snapshot.visibleText, quote);
      const exact = match.found ? match.exactText : quote;
      const ev: Evidence = {
        id: this.nextId('ev'),
        taskId,
        snapshotId: snapshot.id,
        sourceId: snapshot.sourceId,
        fieldName,
        quote: exact,
        locator: {
          exactText: exact,
          prefix: match.found ? match.prefix : undefined,
          suffix: match.found ? match.suffix : undefined,
        },
        capturedAt: snapshot.capturedAt,
      };
      this.store.saveEvidence(ev);
      return [ev.id];
    };

    const overviewEv = createEvidenceIfFound('research_overview', research.overviewQuote);

    saveFact({
      id: this.nextId('fact'),
      taskId,
      sourceId: snapshot.sourceId,
      fieldName: 'research_title',
      value: research.pageTitle || snapshot.title,
      evidenceIds: overviewEv,
      verificationStatus: 'supported',
    });

    saveFact({
      id: this.nextId('fact'),
      taskId,
      sourceId: snapshot.sourceId,
      fieldName: 'research_overview',
      value: research.overview,
      evidenceIds: overviewEv,
      verificationStatus: overviewEv.length > 0 ? 'supported' : 'unverified',
    });

    for (const item of research.items) {
      const dimEv = createEvidenceIfFound(`research_dim:${item.dimension}`, item.quote);
      saveFact({
        id: this.nextId('fact'),
        taskId,
        sourceId: snapshot.sourceId,
        fieldName: `research_dim:${item.dimension}`,
        value: item.summary,
        evidenceIds: dimEv,
        verificationStatus: dimEv.length > 0 ? 'supported' : 'unverified',
      });
    }

    for (const q of research.openQuestions) {
      saveFact({
        id: this.nextId('fact'),
        taskId,
        sourceId: snapshot.sourceId,
        fieldName: 'research_question',
        value: q,
        evidenceIds: [],
        verificationStatus: 'unknown',
      });
    }
    return factIds;
  }

  private persistCandidateFacts(
    taskId: string,
    snapshot: Snapshot,
    candidate: ExtractedPlanCandidate,
  ): string[] {
    const createEvidenceIfFound = (fieldName: string, quote?: string): string[] => {
      if (!quote) return [];
      const match = locateQuoteInText(snapshot.visibleText, quote);
      if (!match.found) return [];
      const ev: Evidence = {
        id: this.nextId('ev'),
        taskId,
        snapshotId: snapshot.id,
        sourceId: snapshot.sourceId,
        fieldName,
        quote: match.exactText,
        locator: {
          exactText: match.exactText,
          prefix: match.prefix,
          suffix: match.suffix,
        },
        capturedAt: snapshot.capturedAt,
      };
      this.store.saveEvidence(ev);
      return [ev.id];
    };

    const priceEv = createEvidenceIfFound('unit_price_monthly', candidate.quotes.price);
    const billingEv = createEvidenceIfFound('monthly_supported', candidate.quotes.billing);
    const guestsEv = createEvidenceIfFound('supports_guests', candidate.quotes.guests);
    const seatsEv = createEvidenceIfFound('min_seats', candidate.quotes.minSeats);

    const factsToSave: Array<Omit<Fact, 'id'>> = [
      {
        taskId,
        sourceId: snapshot.sourceId,
        fieldName: 'plan_name',
        value: candidate.planName,
        evidenceIds: priceEv,
        verificationStatus: 'supported',
      },
      {
        taskId,
        sourceId: snapshot.sourceId,
        fieldName: 'unit_price_monthly',
        value: candidate.unitPriceMonthly,
        unit: `${candidate.currency}/seat/month`,
        billingCycle: candidate.monthlySupported ? 'monthly' : 'annual',
        evidenceIds: priceEv,
        verificationStatus: priceEv.length > 0 ? 'supported' : 'unknown',
      },
      {
        taskId,
        sourceId: snapshot.sourceId,
        fieldName: 'min_seats',
        value: candidate.minSeats,
        evidenceIds: seatsEv.length > 0 ? seatsEv : priceEv,
        verificationStatus: 'supported',
      },
      {
        taskId,
        sourceId: snapshot.sourceId,
        fieldName: 'monthly_supported',
        value: candidate.monthlySupported,
        evidenceIds: billingEv,
        verificationStatus: billingEv.length > 0 ? 'supported' : 'unknown',
      },
      {
        taskId,
        sourceId: snapshot.sourceId,
        fieldName: 'annual_supported',
        value: candidate.annualSupported,
        evidenceIds: billingEv,
        verificationStatus: billingEv.length > 0 ? 'supported' : 'unknown',
      },
      {
        taskId,
        sourceId: snapshot.sourceId,
        fieldName: 'supports_guests',
        value: candidate.supportsGuests,
        evidenceIds: guestsEv,
        verificationStatus:
          candidate.supportsGuests === null ? 'unknown' : guestsEv.length > 0 ? 'supported' : 'unverified',
      },
    ];

    if (candidate.annualEquivalentMonthlyPrice !== undefined && candidate.annualEquivalentMonthlyPrice !== null) {
      factsToSave.push({
        taskId,
        sourceId: snapshot.sourceId,
        fieldName: 'annual_equivalent_monthly_price',
        value: candidate.annualEquivalentMonthlyPrice,
        unit: `${candidate.currency}/seat/month`,
        billingCycle: 'annual',
        evidenceIds: priceEv,
        verificationStatus: priceEv.length > 0 ? 'supported' : 'unknown',
      });
    }

    return factsToSave.map((f) => {
      const id = this.nextId('fact');
      this.store.saveFact({ id, ...f });
      return id;
    });
  }
}
