import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { OfflineFixtureBrowserEngine } from '@intra/browser-engine';
import { FixtureModelAdapter } from '@intra/models';
import { PermissionGateway, type Principal } from '@intra/permissions';
import {
  SafeBrowserAgentController,
  SqliteRuntimeStore,
  TaskService,
  ZeroBodyLineageGraph,
  type SourceRef,
} from '@intra/runtime';

const fixturesDir = path.resolve(process.cwd(), 'benchmarks/fixtures');

describe('Second-round architecture & security review regressions', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('P0-1: isolates prior offline page summaries from new LLM requests after switching providers', async () => {
    const engine = new OfflineFixtureBrowserEngine();
    engine.registerPage({
      sourceId: 'tab_a',
      url: 'https://a.example/pricing',
      html: readFileSync(path.join(fixturesDir, 'page_a.html'), 'utf8'),
      documentVersion: 'doc_v1',
    });

    const controller = new SafeBrowserAgentController({
      permissions: new PermissionGateway(),
      getBrowserEngine: () => engine,
      isFrozen: () => false,
    });

    await controller.runChatGoal('查看当前网页', 'tab_a');
    expect(controller.getState().messages.at(-1)?.text).toContain('甲协作');

    let capturedPrompt = '';
    controller.setCallLlmChat(
      async (_sys, user) => {
        capturedPrompt = user;
        return JSON.stringify({ nextAction: { type: 'done' }, reply: 'Hi!' });
      },
      'byok:https://api.openai.com:gpt-4o-mini',
    );

    await controller.runChatGoal('Hi', 'tab_a');
    expect(capturedPrompt).not.toContain('甲协作');
    expect(capturedPrompt).not.toContain('88');
  });

  it('P0-4 & P1 SQLite: enforces zero-body persistence across all tables and preserves/guards user_version', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'intra-r2-sqlite-'));
    tempDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, 'runtime.sqlite');
    const marker = 'SYNTHETIC_INTERNAL_SECRET_BODY_991122';

    const engine = new OfflineFixtureBrowserEngine();
    engine.registerPage({
      sourceId: 'page_r',
      url: 'https://docs.corp.internal/secret',
      html: `<!DOCTYPE html><html><title>Internal Doc</title><body><main><p>${marker}</p></main></body></html>`,
      documentVersion: 'doc_v1',
    });

    const user: Principal = { id: 'user_r2', type: 'user', ownerUserId: 'user_r2' };
    const perms = new PermissionGateway();
    perms.addGrant({
      id: 'g_r2',
      principalId: user.id,
      taskId: '*',
      resourceRef: 'page_r',
      documentVersion: 'doc_v1',
      actions: ['page:read_visible_text'],
      purpose: 'test',
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    });

    const store = new SqliteRuntimeStore(dbPath);
    const service = new TaskService({
      store,
      permissions: perms,
      browserEngine: engine,
      modelAdapter: new FixtureModelAdapter(),
    });
    const { runId } = await service.createTask(
      {
        requestId: 'r2-research-1',
        template: 'web_research.v1',
        goal: '总结内部文档',
        sources: [
          {
            sourceId: 'page_r',
            url: 'https://docs.corp.internal/secret',
            title: 'Internal Doc',
            documentVersion: 'doc_v1',
          },
        ],
        constraints: {
          seats: 1,
          monthly_budget_cny: 100,
          billing: 'any',
          required_features: [],
          dimensions: ['核心内容'],
        },
      },
      user,
    );
    await service.waitForRun(runId);
    store.close();

    // Check every SQLite table JSON directly
    const rawDb = new DatabaseSync(dbPath);
    for (const table of ['snapshots', 'evidences', 'facts', 'artifacts', 'delivery_audits']) {
      const rows = rawDb.prepare(`SELECT json FROM ${table}`).all() as Array<{ json: string }>;
      for (const row of rows) {
        expect(row.json, `marker leaked in table ${table}`).not.toContain(marker);
      }
    }
    const verRow = rawDb.prepare('PRAGMA user_version').get() as { user_version: number };
    expect(verRow.user_version).toBe(2);
    rawDb.close();

    // Also verify raw DB/WAL file bytes do not contain the marker
    const dbBytes = readFileSync(dbPath);
    const walBytes = existsSync(`${dbPath}-wal`) ? readFileSync(`${dbPath}-wal`) : Buffer.alloc(0);
    expect(Buffer.concat([dbBytes, walBytes]).toString('utf8')).not.toContain(marker);

    // Reopening a v2 database preserves user_version = 2
    const reopened = new SqliteRuntimeStore(dbPath);
    reopened.close();
    const checkDb = new DatabaseSync(dbPath);
    expect((checkDb.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(2);
    // Simulate a future schema version (99) -> fail closed without mutating user_version
    checkDb.exec('PRAGMA user_version = 99;');
    checkDb.close();
    expect(() => new SqliteRuntimeStore(dbPath)).toThrow(/Unsupported newer SQLite schema version 99/);
    const verifyDb = new DatabaseSync(dbPath);
    expect((verifyDb.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(99);
    verifyDb.close();
  });

  it('Legacy P0: uses collision-free UUIDs across restarts and prevents ghost writes after in-flight deleteTask', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'intra-r2-id-'));
    tempDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, 'ids.sqlite');

    const sources: SourceRef[] = [
      { sourceId: 'page_a', url: 'https://a.example/pricing', title: '甲', documentVersion: 'doc_v1' },
    ];
    const engine = new OfflineFixtureBrowserEngine();
    engine.registerPage({
      sourceId: 'page_a',
      url: 'https://a.example/pricing',
      html: readFileSync(path.join(fixturesDir, 'page_a.html'), 'utf8'),
      documentVersion: 'doc_v1',
    });

    const user: Principal = { id: 'user_id', type: 'user', ownerUserId: 'user_id' };
    const perms = new PermissionGateway();
    perms.addGrant({
      id: 'g_a',
      principalId: user.id,
      taskId: '*',
      resourceRef: 'page_a',
      documentVersion: 'doc_v1',
      actions: ['page:read_visible_text'],
      purpose: 'test',
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    });

    const store1 = new SqliteRuntimeStore(dbPath);
    const service1 = new TaskService({
      store: store1,
      permissions: perms,
      browserEngine: engine,
      modelAdapter: new FixtureModelAdapter(),
    });
    for (let i = 0; i < 6; i += 1) {
      const { runId } = await service1.createTask(
        {
          requestId: `req-${i}`,
          template: 'compare_plans.v1',
          goal: `Task ${i}`,
          sources,
          constraints: { seats: 10, monthly_budget_cny: 1000, billing: 'monthly', required_features: [] },
        },
        user,
      );
      await service1.waitForRun(runId);
    }
    const factsBefore = store1.facts.size;
    store1.close();

    // Reopen and create 7th task -> IDs must not collide or overwrite prior facts
    const store2 = new SqliteRuntimeStore(dbPath);
    const service2 = new TaskService({
      store: store2,
      permissions: perms,
      browserEngine: engine,
      modelAdapter: new FixtureModelAdapter(),
    });
    const { runId: run7 } = await service2.createTask(
      {
        requestId: 'req-7',
        template: 'compare_plans.v1',
        goal: 'Task 7',
        sources,
        constraints: { seats: 10, monthly_budget_cny: 1000, billing: 'monthly', required_features: [] },
      },
      user,
    );
    await service2.waitForRun(run7);
    expect(store2.facts.size).toBeGreaterThan(factsBefore);

    // Deleting an in-flight task must abort it and leave zero ghost rows after reopen
    const slowModel = new FixtureModelAdapter(80);
    service2.setModelAdapter(slowModel);
    const { taskId: inflightTaskId, runId: inflightRunId } = await service2.createTask(
      {
        requestId: 'req-inflight',
        template: 'compare_plans.v1',
        goal: 'In-flight delete',
        sources,
        constraints: { seats: 10, monthly_budget_cny: 1000, billing: 'monthly', required_features: [] },
      },
      user,
    );
    service2.deleteTask(inflightTaskId, user);
    await new Promise((r) => setTimeout(r, 140));
    store2.close();

    const checkDb = new DatabaseSync(dbPath);
    expect(checkDb.prepare('SELECT id FROM tasks WHERE id = ?').all(inflightTaskId)).toHaveLength(0);
    expect(checkDb.prepare('SELECT id FROM runs WHERE id = ?').all(inflightRunId)).toHaveLength(0);
    expect(checkDb.prepare('SELECT id FROM facts WHERE task_id = ?').all(inflightTaskId)).toHaveLength(0);
    checkDb.close();
  });

  it('P1 agent-session: settles standalone observePage to completed and drops late observe after clearChat', async () => {
    const engine = new OfflineFixtureBrowserEngine();
    engine.registerPage({
      sourceId: 'tab_obs',
      url: 'https://example.com',
      html: '<!DOCTYPE html><html><title>Obs</title><body><button>Ok</button></body></html>',
      documentVersion: 'doc_v1',
    });

    const controller = new SafeBrowserAgentController({
      permissions: new PermissionGateway(),
      getBrowserEngine: () => engine,
      isFrozen: () => false,
    });

    await controller.runChatGoal('查看当前网页', 'tab_obs');
    expect(controller.getState().status).toBe('completed');
    expect(controller.getState().goal.length).toBeGreaterThan(0);

    // Standalone observe after a chat run must return to 'completed', never stick on 'running'
    await controller.observePage('Claude Code', 'tab_obs');
    expect(controller.getState().status).toBe('completed');

    // Late observePage returning after clearChat must NOT pollute empty session state
    const origObserve = engine.observePage.bind(engine);
    let resolveDelayed!: (val: Awaited<ReturnType<typeof origObserve>>) => void;
    engine.observePage = async () =>
      new Promise((resolve) => {
        resolveDelayed = resolve;
      });

    const pendingObs = controller.observePage('Cursor', 'tab_obs');
    await new Promise((r) => setTimeout(r, 5));
    controller.clearChat();
    resolveDelayed({
      tabId: 'tab_obs',
      title: 'Stale',
      sanitizedUrl: 'https://example.com/stale',
      stateFingerprint: 'doc_v9:stalehash',
      visibleText: 'stale',
      refs: [],
      authWallDetected: false,
    });
    await pendingObs;

    const cleared = controller.getState();
    expect(cleared.steps).toHaveLength(0);
    expect(cleared.lastStateFingerprint).toBeUndefined();
    expect(cleared.status).toBe('idle');
  });

  it('P2 lineage-graph: removes incident edges when evicting the oldest node', () => {
    const graph = new ZeroBodyLineageGraph({ maxNodes: 2, maxEdges: 10 });
    graph.upsertNode({ id: 'A', kind: 'principal', label: 'A' });
    graph.upsertNode({ id: 'B', kind: 'resource', label: 'B' });
    graph.addEdge({ from: 'A', to: 'B', kind: 'extracted_from' });
    expect(graph.getSummary()).toEqual({ nodeCount: 2, edgeCount: 1 });

    graph.upsertNode({ id: 'C', kind: 'snapshot', label: 'C' });
    const snap = graph.getSnapshot();
    expect(snap.nodes.map((n) => n.id)).toEqual(['B', 'C']);
    expect(snap.edges).toHaveLength(0);
  });
});
