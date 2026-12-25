import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OfflineFixtureBrowserEngine } from '@intra/browser-engine';
import { FixtureModelAdapter } from '@intra/models';
import { PermissionGateway, type Principal } from '@intra/permissions';
import { SqliteRuntimeStore, TaskService, type CreateTaskInput, type SourceRef } from '@intra/runtime';
import { IntraClient } from '@intra/sdk';

const principal: Principal = { id: 'review', type: 'user', ownerUserId: 'review' };
const a = { sourceId: 'page_a', url: 'https://a.example/pricing', title: '甲', documentVersion: 'v1' };
const b = { sourceId: 'page_b', url: 'https://b.example/pricing', title: '乙', documentVersion: 'v1' };
const base: CreateTaskInput = {
  requestId: 'initial',
  template: 'compare_plans.v1',
  goal: '对比月付价格',
  sources: [a, b],
  constraints: { seats: 15, monthly_budget_cny: 1500, billing: 'monthly', required_features: ['guests'] },
};

describe('TaskService run checkpoints via SDK and SQLite', () => {
  let dir: string;
  let permissions: PermissionGateway;
  let browserEngine: OfflineFixtureBrowserEngine;
  let modelAdapter: FixtureModelAdapter;
  let store: SqliteRuntimeStore;
  let service: TaskService;
  let client: IntraClient;

  function register(source: SourceRef, price = 88) {
    const path = new URL(`../../../benchmarks/fixtures/${source.sourceId}.html`, import.meta.url);
    browserEngine.registerPage({
      ...source,
      html: readFileSync(path, 'utf8').replace('88 元', `${price} 元`),
    });
    permissions.addGrant({
      id: `grant_${source.sourceId}_${source.documentVersion}`,
      principalId: principal.id,
      taskId: '*',
      resourceRef: source.sourceId,
      documentVersion: source.documentVersion,
      actions: ['page:read_visible_text'],
      purpose: 'test',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
  }

  function open() {
    store = new SqliteRuntimeStore(join(dir, 'runtime.sqlite'));
    modelAdapter = new FixtureModelAdapter();
    service = new TaskService({ store, permissions, browserEngine, modelAdapter });
    client = new IntraClient({ service, principal });
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'intra-recovery-'));
    permissions = new PermissionGateway();
    browserEngine = new OfflineFixtureBrowserEngine();
    register(a);
    register(b);
    open();
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function result(runId: string) {
    const run = await client.runs.waitForCompletion(runId);
    expect(run.artifactId).toBeDefined();
    return client.artifacts.get(run.artifactId!);
  }

  it('recommends an annual-only offer with the actual annual cost and normalized monthly budget', async () => {
    const { taskId, runId } = await client.tasks.create({
      ...base, sources: [b],
      constraints: { ...base.constraints, seats: 12, billing: 'annual', monthly_budget_cny: 816 },
    });
    const annual = await result(runId);
    expect(annual.summaryJson.candidates[0]?.monthly_cny).toBeNull();
    expect(annual.summaryJson.recommendation).toMatchObject({
      source: b.sourceId, billing: 'annual', annual_cny: 9792, monthly_cny: 816,
      calculation: '12 * 68 * 12 = 9792/year',
    });
    expect(annual.markdown).toContain('年费 9792 元，折合每月 816 元');
    expect(annual.markdown).toContain('9792 元/年');
    store.close();
    open();
    expect(client.artifacts.get(annual.id).summaryJson).toEqual(annual.summaryJson);
    const overBudget = await client.tasks.rerun(taskId, {
      requestId: 'lower-budget', changes: { monthly_budget_cny: 815 },
    });
    expect((await result(overBudget.runId)).summaryJson.recommendation).toBeNull();
    const month = await client.tasks.rerun(taskId, {
      requestId: 'monthly', changes: { billing: 'monthly', monthly_budget_cny: 1200 },
    });
    expect((await result(month.runId)).summaryJson.recommendation).toBeNull();
    expect(modelAdapter.callCount).toBe(0);
  });

  it('ranks dual-cycle offers by the chosen rate and never invents an annual quote', async () => {
    browserEngine.registerPage({
      ...a,
      html: '<p>年付折合每人每月 75 元，实际月付每人每月 55 元，支持按月付款，包含外部访客权限。</p>',
    });
    const { taskId, runId } = await client.tasks.create({
      ...base, constraints: { ...base.constraints, seats: 12, billing: 'annual' },
    });
    const annual = await result(runId);
    expect(annual.summaryJson.recommendation?.source).toBe(b.sourceId);
    expect(annual.markdown).toContain('10800 元/年');
    expect(annual.markdown).not.toContain('660 元/月');
    const either = await client.tasks.rerun(taskId, {
      requestId: 'any', changes: { billing: 'any' },
    });
    expect((await result(either.runId)).summaryJson.recommendation).toMatchObject({
      source: a.sourceId, billing: 'monthly', monthly_cny: 660,
    });
    register(a);
    const unknown = await client.tasks.rerun(taskId, {
      requestId: 'unknown', changes: { billing: 'annual' }, sources: [a], reuseFacts: false,
    });
    const { summaryJson } = await result(unknown.runId);
    expect(summaryJson.recommendation).toBeNull();
    expect(summaryJson.candidates[0]).toMatchObject({ verdict: 'unknown', annual_cny: null });
  });

  it('can choose the annual rate when either cycle is allowed and the budget exactly matches', async () => {
    browserEngine.registerPage({
      ...a,
      html: '<p>年付折合每人每月 68.01 元，实际月付每人每月 80 元，支持按月付款，包含外部访客权限。</p>',
    });
    const { runId } = await client.tasks.create({
      ...base, sources: [a],
      constraints: { ...base.constraints, seats: 12, billing: 'any', monthly_budget_cny: 816.12 },
    });
    const { summaryJson } = await result(runId);
    expect(summaryJson.recommendation).toMatchObject({
      source: a.sourceId, billing: 'annual', annual_cny: 9793.44, monthly_cny: 816.12,
    });
  });

  it('ends the run on deadline even if capture ignores its abort signal', async () => {
    const capture = browserEngine.captureVisibleText.bind(browserEngine);
    let release!: () => void;
    const delayed = new Promise<void>((resolve) => { release = resolve; });
    browserEngine.captureVisibleText = async (id) => {
      if (id === b.sourceId) await delayed;
      return capture(id);
    };
    const { runId } = await client.tasks.create({
      ...base, budget: { timeoutMs: 45, maxConcurrency: 1 },
    });
    const run = await client.runs.waitForCompletion(runId);
    expect(run.status).toBe('failed');
    expect(run.artifactId).toBeUndefined();
    expect(client.runs.events(runId).filter((e) => e.type === 'budget.exceeded')).toHaveLength(1);
    const before = store.getSteps(runId);
    expect(before.every((s) => s.status !== 'running')).toBe(true);
    release();
    await new Promise((resolve) => setImmediate(resolve));
    expect(store.getSteps(runId)).toEqual(before);
    expect(modelAdapter.callCount).toBe(1);
  });

  it('closes the capture step when a cancelled browser returns normally', async () => {
    const capture = browserEngine.captureVisibleText.bind(browserEngine);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    browserEngine.captureVisibleText = async (id) => {
      await pending;
      return capture(id);
    };
    const { runId } = await client.tasks.create({ ...base, sources: [a] });
    client.runs.cancel(runId);
    release();
    await client.runs.waitForCompletion(runId);
    await new Promise((resolve) => setImmediate(resolve));
    store.close();
    open();
    expect(store.getSteps(runId)).toMatchObject([{ kind: 'capture', status: 'cancelled' }]);
    expect(modelAdapter.callCount).toBe(0);
  });

  it.each(['capture', 'extract'] as const)('retires abandoned %s steps before resuming', async (kind) => {
    const { runId } = await client.tasks.create({ ...base, sources: [a] });
    await client.runs.waitForCompletion(runId);
    const previous = store.getSteps(runId).find((step) => step.kind === kind)!;
    store.saveStep({ ...previous, status: 'running' });
    store.saveRun({ ...store.getRun(runId)!, status: 'running', sourceFacts: [], artifactId: undefined });
    store.close();
    open();
    expect(service.simulateAppRestart()).toContain(runId);
    expect((await service.resumeRun(runId, principal)).status).toBe('succeeded');
    store.close();
    open();
    expect(store.getSteps(runId).filter((s) => s.kind === kind).map((s) => s.status))
      .toEqual(['cancelled', 'succeeded']);
  });

  it('normalizes empty research dimensions and rejects a pricing-only adapter', async () => {
    const input = {
      ...base, template: 'web_research.v1' as const, goal: '分析技术架构', sources: [a],
      constraints: { ...base.constraints, dimensions: [] },
    };
    service.setModelAdapter({
      modelId: 'pricing-only',
      extractPlanFacts: modelAdapter.extractPlanFacts.bind(modelAdapter),
    });
    await expect(client.tasks.create(input)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(store.tasks.size).toBe(0);
    service.setModelAdapter(modelAdapter);
    const { runId, taskId } = await client.tasks.create(input);
    const first = await result(runId);
    const findings = first.researchJson!.pages[0]!.findings;
    expect(findings).toHaveLength(3);
    expect(findings.every((f) => f.evidence_refs.length > 0)).toBe(true);
    const retry = await client.tasks.rerun(taskId, { requestId: 'again', changes: { dimensions: [] } });
    expect((await result(retry.runId)).researchJson?.pages[0]?.findings).toEqual(findings);
    expect(modelAdapter.callCount).toBe(1);
  });

  it('does not recommend a plan with unsupported mandatory criteria', async () => {
    const { runId } = await client.tasks.create({
      ...base, sources: [a],
      constraints: { ...base.constraints, required_features: ['guests', 'sso'] },
    });
    const { summaryJson, markdown } = await result(runId);
    expect(summaryJson.recommendation).toBeNull();
    expect(summaryJson.candidates[0]?.verdict).toBe('unknown');
    expect(summaryJson.unresolved.join(' ')).toContain('sso');
    expect(markdown).toContain('sso');
  });

  it('compares effective budgets across retries after SQLite restart', async () => {
    const initial = await client.tasks.create(base);
    await client.runs.waitForCompletion(initial.runId);
    store.close();
    open();
    expect(await client.tasks.create({ ...base, budget: { maxPages: 5 } })).toEqual(initial);
    await expect(client.tasks.create({ ...base, budget: { maxModelCalls: 1 } }))
      .rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect(store.runs.size).toBe(1);
  });

  function assertDeleted(taskId: string, runId: string) {
    expect(store.getTask(taskId)).toBeUndefined();
    expect(store.getRun(runId)).toBeUndefined();
    expect(store.getSteps(runId)).toEqual([]);
    expect(store.getEvents(runId)).toEqual([]);
    expect(store.listFactsForTask(taskId)).toEqual([]);
    expect(store.getLatestSnapshotForSource(taskId, a.sourceId)).toBeUndefined();
    expect(store.evidences.size).toBe(0);
    expect(store.artifacts.size).toBe(0);
    expect(store.idempotency.size).toBe(0);
  }

  it.each(['capture', 'extract'])('drops late %s writes after task deletion', async (phase) => {
    if (phase === 'capture') {
      browserEngine.registerPage({ ...a, html: '<p>定价</p>', delayMs: 1000 });
    } else {
      service.setModelAdapter(new FixtureModelAdapter(1000));
    }
    const started = new Promise<void>((resolve) => {
      store.onEvent(({ type, payload }) => {
        if (type === 'step.started' && payload.kind === phase) resolve();
      });
    });
    const { taskId, runId } = await client.tasks.create({ ...base, sources: [a] });
    await started;
    const settled = client.runs.waitForCompletion(runId);
    service.deleteTask(taskId, principal);
    await expect(settled).rejects.toMatchObject({ code: 'NOT_FOUND' });
    assertDeleted(taskId, runId);
    store.close();
    open();
    assertDeleted(taskId, runId);
  });

  it('does not reinsert a SQLite event when its listener deletes the task', async () => {
    store.onEvent(({ type, payload, runId }) => {
      if (type === 'step.succeeded' && payload.kind === 'capture') {
        service.deleteTask(store.getRun(runId)!.taskId, principal);
      }
    });
    const { taskId, runId } = await client.tasks.create({ ...base, sources: [a] });
    await expect(client.runs.waitForCompletion(runId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    assertDeleted(taskId, runId);
    store.close();
    open();
    assertDeleted(taskId, runId);
  });

  it('keeps the cap and usage through repeated pauses and a process restart', async () => {
    const unsubscribe = store.onEvent(({ runId, type, payload }) => {
      if (type === 'step.started' && payload.kind === 'capture' && payload.sourceId === b.sourceId) {
        service.pauseRun(runId, principal);
      }
    });
    const { runId } = await client.tasks.create({
      ...base, budget: { maxConcurrency: 1, maxModelCalls: 1 },
    });
    const first = await client.runs.waitForCompletion(runId);
    expect(first.status).toBe('paused');
    expect(first.usage).toEqual({
      modelCalls: 1, inputTokens: 320, outputTokens: 120, estimatedCostUsd: 0.0012,
    });
    expect((await service.resumeRun(runId, principal)).status).toBe('paused');
    expect(modelAdapter.callCount).toBe(1);
    unsubscribe();
    store.close();
    open();

    const resumed = await service.resumeRun(runId, principal);
    expect(resumed.status).toBe('partial');
    expect(resumed.usage).toEqual(first.usage);
    expect(modelAdapter.callCount).toBe(0);
    expect(client.runs.events(runId).some((e) => e.type === 'budget.exceeded')).toBe(true);
    expect((await result(runId)).summaryJson.verified_sources).toEqual([a.sourceId]);
  });

  it('charges an interrupted call at dispatch, even if the model never returns usage', async () => {
    modelAdapter.setCustomHandler(a.sourceId, () => {
      service.simulateAppRestart();
      throw new Error('interrupted');
    });
    const { runId } = await client.tasks.create({
      ...base, sources: [a], budget: { maxModelCalls: 1 },
    });
    expect((await client.runs.waitForCompletion(runId)).status).toBe('paused');
    const resumed = await service.resumeRun(runId, principal);
    expect(resumed.status).toBe('failed');
    expect(resumed.usage.modelCalls).toBe(1);
    expect(modelAdapter.callCount).toBe(1);
  });

  it('selects only refreshed prices and evidence, preserving historical artifacts', async () => {
    const { taskId, runId } = await client.tasks.create(base);
    const original = await result(runId);
    expect(original.summaryJson.candidates[0]?.monthly_cny).toBe(1320);
    register(a, 128);
    const forced = await client.tasks.rerun(taskId, {
      requestId: 'refresh', changes: {}, reuseFacts: false,
    });
    const updated = await result(forced.runId);
    expect(updated.summaryJson.candidates[0]).toMatchObject({ monthly_cny: 1920, verdict: 'excluded' });
    expect(updated.factIds.some((id) => original.factIds.includes(id))).toBe(false);
    const quotes = updated.summaryJson.candidates[0]!.evidence_refs.map((id) => client.evidence.get(id).quote);
    expect(quotes.join(' ')).toContain('128 元');
    expect(quotes.join(' ')).not.toContain('88 元');
    store.close();
    open();

    const reused = await client.tasks.rerun(taskId, { requestId: 'reuse', changes: { seats: 16 } });
    expect((await result(reused.runId)).summaryJson.candidates[0]?.monthly_cny).toBe(2048);
    expect(modelAdapter.callCount).toBe(0);
    expect(client.artifacts.get(original.id).summaryJson.candidates[0]?.monthly_cny).toBe(1320);
    const version = { ...a, documentVersion: 'v2' };
    register(version, 150);
    const changed = await client.tasks.rerun(taskId, {
      requestId: 'version', sources: [version, b], changes: {}, reuseFacts: true,
    });
    expect((await result(changed.runId)).summaryJson.candidates[0]?.monthly_cny).toBe(2400);
    expect(modelAdapter.callCount).toBe(1);
  });

  it('resumes a forced refresh only from its own completed sources and adds the remaining usage', async () => {
    const { taskId, runId } = await client.tasks.create({
      ...base, budget: { maxConcurrency: 1, maxModelCalls: 2 },
    });
    await result(runId);
    register(a, 128);
    store.onEvent((event) => {
      if (event.type === 'step.succeeded' && event.payload.kind === 'extract') {
        service.pauseRun(event.runId, principal);
      }
    });
    const forced = await client.tasks.rerun(taskId, {
      requestId: 'refresh', changes: {}, reuseFacts: false,
    });
    expect((await client.runs.waitForCompletion(forced.runId)).status).toBe('paused');
    store.close();
    open();
    const resumed = await service.resumeRun(forced.runId, principal);
    expect(resumed.status).toBe('succeeded');
    expect(modelAdapter.callCount).toBe(1);
    expect(resumed.usage).toEqual({
      modelCalls: 2, inputTokens: 640, outputTokens: 240, estimatedCostUsd: 0.0024,
    });
    expect((await result(forced.runId)).summaryJson.candidates[0]?.monthly_cny).toBe(1920);
  });

  it('never resurrects old prices when a forced refresh fails, including on the next rerun', async () => {
    const { taskId, runId } = await client.tasks.create(base);
    await result(runId);
    modelAdapter.setCustomHandler(a.sourceId, () => { throw new Error('offline'); });
    for (const reuseFacts of [false, true]) {
      const next = await client.tasks.rerun(taskId, {
        requestId: String(reuseFacts), changes: {}, reuseFacts,
      });
      const { summaryJson } = await result(next.runId);
      expect(summaryJson.status).toBe('partial');
      expect(summaryJson.missing_sources).toEqual([a.sourceId]);
      expect(summaryJson.verified_sources).toEqual([b.sourceId]);
    }
  });

  it('re-extracts scrubbed research after restart, reusing only live findings', async () => {
    const { taskId, runId } = await client.tasks.create({
      ...base, template: 'web_research.v1', sources: [a],
      constraints: { ...base.constraints, dimensions: ['价格'] },
    });
    const original = await result(runId);
    expect(original.researchJson?.pages[0]?.findings[0]?.summary).toContain('88 元');
    store.close();
    expect(readFileSync(join(dir, 'runtime.sqlite'), 'utf8')).not.toContain('每人 88 元');
    open();
    expect(store.listFactsForTask(taskId).every((f) => f.value === '')).toBe(true);
    register(a, 128);
    for (const requestId of ['restart', 'live']) {
      const next = await client.tasks.rerun(taskId, { requestId, changes: {}, reuseFacts: true });
      const finding = (await result(next.runId)).researchJson?.pages[0]?.findings[0];
      expect(finding?.summary).toContain('128 元');
      expect(client.evidence.get(finding!.evidence_refs[0]!).quote).toContain('128 元');
      expect(modelAdapter.callCount).toBe(1);
    }
    store.close();
    permissions = new PermissionGateway();
    open();
    const denied = await client.tasks.rerun(taskId, { requestId: 'denied', changes: {}, reuseFacts: true });
    const failed = await client.runs.waitForCompletion(denied.runId);
    expect(failed.status).toBe('failed');
    expect(failed.artifactId).toBeUndefined();
    expect(modelAdapter.callCount).toBe(0);
  });
});
