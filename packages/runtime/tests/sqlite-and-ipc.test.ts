import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { OfflineFixtureBrowserEngine } from '@intra/browser-engine';
import { FixtureModelAdapter } from '@intra/models';
import { PermissionGateway, type Principal } from '@intra/permissions';
import { LocalIpcServer, SqliteRuntimeStore, TaskService, type SourceRef } from '@intra/runtime';
import { IntraIpcClient } from '@intra/sdk';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(__dirname, '../../../benchmarks/fixtures');

describe('SqliteRuntimeStore & LocalIpcServer', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('persists tasks, runs, facts, and artifacts to SQLite and reloads cleanly across restarts', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'intra-sqlite-'));
    tempDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, 'runtime.sqlite');

    const sources: SourceRef[] = [
      { sourceId: 'page_a', url: 'https://a.example/pricing', title: '甲', documentVersion: 'doc_v1' },
      { sourceId: 'page_b', url: 'https://b.example/pricing', title: '乙', documentVersion: 'doc_v1' },
      { sourceId: 'page_c', url: 'https://c.example/pricing', title: '丙', documentVersion: 'doc_v1' },
    ];

    const browserEngine = new OfflineFixtureBrowserEngine();
    for (const s of sources) {
      browserEngine.registerPage({
        ...s,
        html: readFileSync(path.join(fixturesDir, `${s.sourceId}.html`), 'utf8'),
      });
    }

    const user: Principal = { id: 'user_1', type: 'user', ownerUserId: 'user_1' };
    const permissions = new PermissionGateway();
    const expiresAt = new Date(Date.now() + 3600_000).toISOString();
    for (const s of sources) {
      permissions.addGrant({
        id: `g_${s.sourceId}`,
        principalId: user.id,
        taskId: '*',
        resourceRef: s.sourceId,
        documentVersion: s.documentVersion,
        actions: ['page:read_visible_text'],
        purpose: 'test',
        expiresAt,
      });
    }

    const store1 = new SqliteRuntimeStore(dbPath);
    const model1 = new FixtureModelAdapter();
    const service1 = new TaskService({ store: store1, permissions, browserEngine, modelAdapter: model1 });

    const { taskId, runId } = await service1.createTask(
      {
        requestId: 'sql-req-1',
        template: 'compare_plans.v1',
        goal: 'SQLite 持久化验证',
        sources,
        constraints: {
          seats: 12,
          monthly_budget_cny: 1200,
          billing: 'monthly',
          required_features: ['guests'],
        },
      },
      user,
    );
    await service1.waitForRun(runId);
    store1.close();

    // Zero-body invariant: raw page text must NOT appear in SQLite binary file (or WAL)
    const dbBytes = readFileSync(dbPath);
    const walBytes = existsSync(`${dbPath}-wal`) ? readFileSync(`${dbPath}-wal`) : Buffer.alloc(0);
    const combinedDiskText = Buffer.concat([dbBytes, walBytes]).toString('utf8');
    expect(combinedDiskText).not.toContain('每席位 68 元');
    expect(combinedDiskText).not.toContain('协作平台甲');

    // Reopen from disk in a fresh process / store instance and rerun with 0 model calls
    const store2 = new SqliteRuntimeStore(dbPath);
    const model2 = new FixtureModelAdapter();
    const service2 = new TaskService({ store: store2, permissions, browserEngine, modelAdapter: model2 });

    const loaded = service2.listUserTasks(user);
    expect(loaded).toHaveLength(1);
    expect(loaded[0]?.task.id).toBe(taskId);

    const rerun = await service2.rerunTask(
      taskId,
      { requestId: 'sql-req-2', changes: { seats: 13 }, reuseFacts: true },
      user,
    );
    const run2 = await service2.waitForRun(rerun.runId);
    expect(run2.status).toBe('succeeded');
    expect(model2.callCount).toBe(0); // Reused hydrated SQLite facts!
    store2.close();
  });

  it('serves external SDK requests over local Unix socket with interactive approval hook', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'intra-ipc-'));
    tempDirs.push(tmpDir);
    const socketPath = path.join(tmpDir, 'intra.sock');

    const sources: SourceRef[] = [
      { sourceId: 'page_a', url: 'https://a.example/pricing', title: '甲', documentVersion: 'doc_v1' },
      { sourceId: 'page_b', url: 'https://b.example/pricing', title: '乙', documentVersion: 'doc_v1' },
      { sourceId: 'page_c', url: 'https://c.example/pricing', title: '丙', documentVersion: 'doc_v1' },
    ];
    const browserEngine = new OfflineFixtureBrowserEngine();
    for (const s of sources) {
      browserEngine.registerPage({
        ...s,
        html: readFileSync(path.join(fixturesDir, `${s.sourceId}.html`), 'utf8'),
      });
    }

    const permissions = new PermissionGateway();
    const modelAdapter = new FixtureModelAdapter();
    const service = new TaskService({ permissions, browserEngine, modelAdapter });

    let approvalPrompted = false;
    const ipcServer = new LocalIpcServer({
      socketPath,
      service,
      ownerUserId: 'user_local',
      onApprovalRequired: async (req) => {
        approvalPrompted = true;
        expect(req.principal.id).toBe('research-cli-agent');
        return true; // Simulate user clicking "Approve" in Waypoint sidebar
      },
    });

    const ipcClient = new IntraIpcClient({
      sendRawLine: (line) => ipcServer.handleRawJsonLine(line),
      agentId: 'research-cli-agent',
      agentLabel: 'Research CLI Agent',
    });

    const created = await ipcClient.tasks.create({
      requestId: 'ipc-demo-1',
      template: 'compare_plans.v1',
      goal: '通过本地 IPC 协议委托选型',
      sources,
      constraints: {
        seats: 12,
        monthly_budget_cny: 1200,
        billing: 'monthly',
        required_features: ['guests'],
      },
    });
    expect(approvalPrompted).toBe(true);

    const doneRun = await ipcClient.runs.waitForCompletion(created.runId);
    expect(doneRun.status).toBe('succeeded');

    const art = await ipcClient.artifacts.get(doneRun.artifactId!);
    expect(art.summaryJson.recommendation?.source).toBe('page_c');
    expect(art.summaryJson.recommendation?.monthly_cny).toBe(1140);

    // Evidence raw quote still denied without explicit evidence:read_quote grant
    const evId = art.summaryJson.recommendation!.evidence_refs[0]!;
    await expect(ipcClient.evidence.get(evId)).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });
  });
});
