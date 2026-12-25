import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { OfflineFixtureBrowserEngine } from '@intra/browser-engine';
import { FixtureModelAdapter } from '@intra/models';
import {
  DeclarativePolicyEngine,
  PermissionGateway,
  SecurityAlertEngine,
  type SecurityAlertEvent,
} from '@intra/permissions';
import {
  enhanceAuditMetadata,
  LocalIpcServer,
  TaskService,
} from '@intra/runtime';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixtureHtml = readFileSync(
  path.resolve(__dirname, '../fixtures/internal_error_console.html'),
  'utf8',
);

describe('Skydive-Inspired Security Alert Engine, Metadata Enhancer & Zero-Body Lineage Graph', () => {
  it('fires sliding-window alerts accurately, expires stale events, and emits immediate egress leak alerts', () => {
    const engine = new SecurityAlertEngine();
    const seen: SecurityAlertEvent[] = [];
    engine.onAlert((a) => seen.push(a));

    const t0 = 1_700_000_000_000;
    // 1st event at t0 (expires before t0 + 6 min)
    expect(
      engine.recordDecision({ principalId: 'agent_a', decision: 'prompt_injection_flagged', nowMs: t0 }),
    ).toEqual([]);
    // 2nd & 3rd events 6 minutes later -> only 2 inside 5-min window (no alert yet)
    expect(
      engine.recordDecision({
        principalId: 'agent_a',
        decision: 'prompt_injection_flagged',
        nowMs: t0 + 6 * 60_000,
      }),
    ).toEqual([]);
    expect(
      engine.recordDecision({
        principalId: 'agent_a',
        decision: 'prompt_injection_flagged',
        nowMs: t0 + 6 * 60_000 + 1000,
      }),
    ).toEqual([]);
    // 4th event within the same 5-min window -> threshold 3 reached, fires critical autoFreeze alert
    const fired = engine.recordDecision({
      principalId: 'agent_a',
      decision: 'prompt_injection_flagged',
      nowMs: t0 + 6 * 60_000 + 2000,
    });
    expect(fired).toHaveLength(1);
    expect(fired[0]?.ruleId).toBe('burst-prompt-injection');
    expect(fired[0]?.severity).toBe('critical');
    expect(fired[0]?.autoFreeze).toBe(true);

    // Immediate alert on egress secret leak attempt (threshold: 1)
    const leakAlerts = engine.recordDecision({
      principalId: 'agent_b',
      decision: 'denied_egress_leak_blocked',
      nowMs: t0 + 7 * 60_000,
    });
    expect(leakAlerts).toHaveLength(1);
    expect(leakAlerts[0]?.ruleId).toBe('egress-secret-leak-attempt');
    expect(seen).toHaveLength(2);
  });

  it('auto-freezes broker Kill Switch, wipes pending payloads, and records triggered_alert lineage edge on repeated prompt injections', async () => {
    const browserEngine = new OfflineFixtureBrowserEngine();
    browserEngine.registerPage({
      sourceId: 'tab_inj',
      url: 'https://monitor.corp.internal/errors/E-1842',
      html: fixtureHtml,
      documentVersion: 'doc_v1',
    });

    const service = new TaskService({
      permissions: new PermissionGateway(),
      browserEngine,
      modelAdapter: new FixtureModelAdapter(),
    });
    const alerts: SecurityAlertEvent[] = [];
    const ipcServer = new LocalIpcServer({
      socketPath: '/tmp/intra-skydive-unused.sock',
      service,
      requireAuthToken: true,
      autoFreezeOnAlert: true,
      onSecurityAlert: (a) => alerts.push(a),
    });

    const pairReq = await ipcServer.broker.requestPairing({
      clientLabel: 'Claude Code',
      waitTimeoutMs: 0,
    });
    const confirmed = ipcServer.broker.confirmPairing(pairReq.pairingId, true);
    const principal = ipcServer.broker.authenticateToken(confirmed.token);

    // fixtureHtml embeds a visible prompt injection string -> 3 previews trigger burst-prompt-injection auto-freeze
    const requestIds: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const read = await ipcServer.broker.requestRead(principal, {
        purpose: `probe ${i + 1}`,
        waitTimeoutMs: 0,
      });
      requestIds.push(read.requestId);
      await ipcServer.broker.prepareCandidatePreview(read.requestId, 'tab_inj');
    }

    expect(alerts.length).toBeGreaterThanOrEqual(1);
    expect(alerts[0]?.ruleId).toBe('burst-prompt-injection');
    expect(ipcServer.broker.isFrozen()).toBe(true);
    // P0-3: Auto-freeze must guarantee ZERO in-memory candidate payloads remain (no post-freeze writeback)
    for (const reqId of requestIds) {
      expect(ipcServer.broker.hasInMemoryPayload(reqId)).toBe(false);
    }

    const graph = ipcServer.broker.getLineageGraph();
    expect(graph.edges.some((e) => e.kind === 'triggered_alert')).toBe(true);
    expect(graph.nodes.some((n) => n.kind === 'alert' && n.label === 'burst-prompt-injection')).toBe(
      true,
    );

    // Zero-body invariant: no raw stack trace or email/token in alerts or lineage graph
    const serialized = JSON.stringify({ alerts, graph });
    expect(serialized).not.toContain('UpstreamTimeout');
    expect(serialized).not.toContain('PaymentService.charge');
    expect(serialized).not.toContain('vip_buyer@corp-client.com');
    expect(serialized).not.toContain(confirmed.token!);
  });

  it('retains queryable zero-body lineage graph after single-use burn and enriches metadata tags', async () => {
    const meta = enhanceAuditMetadata({
      decision: 'denied_policy_blocked',
      partition: 'persist:intra-prod',
      profileId: 'internal_error_console.v1',
      excludedCategories: ['用户邮箱', 'Cookie'],
      evidenceId: 'E1',
      requestId: 'req_1',
    });
    expect(meta.riskTier).toBe('L2_blocked');
    expect(meta.redactedCategoryCount).toBe(2);
    expect(meta.partition).toBe('persist:intra-prod');

    const policy = new DeclarativePolicyEngine([
      {
        id: 'deny-hr',
        effect: 'deny',
        resourceUriPrefixes: ['https://hr.corp.internal/'],
      },
    ]);
    const browserEngine = new OfflineFixtureBrowserEngine();
    browserEngine.registerPage({
      sourceId: 'tab_err',
      url: 'https://monitor.corp.internal/errors/E-1842',
      html: fixtureHtml,
      documentVersion: 'doc_v1',
    });
    browserEngine.registerPage({
      sourceId: 'tab_hr',
      url: 'https://hr.corp.internal/payroll',
      html: '<html><body>payroll</body></html>',
      documentVersion: 'doc_v1',
    });

    const service = new TaskService({
      permissions: new PermissionGateway({ policyEngine: policy }),
      browserEngine,
      modelAdapter: new FixtureModelAdapter(),
    });
    const ipcServer = new LocalIpcServer({
      socketPath: '/tmp/intra-skydive-lineage-unused.sock',
      service,
      requireAuthToken: true,
    });

    const pairReq = await ipcServer.broker.requestPairing({
      clientLabel: 'Cursor',
      waitTimeoutMs: 0,
    });
    const confirmed = ipcServer.broker.confirmPairing(pairReq.pairingId, true);
    const principal = ipcServer.broker.authenticateToken(confirmed.token);

    // 1. Policy deny adds blocked_by_policy edge
    const deniedReq = await ipcServer.broker.requestRead(principal, {
      purpose: 'try hr',
      waitTimeoutMs: 0,
    });
    await ipcServer.broker.prepareCandidatePreview(deniedReq.requestId, 'tab_hr');

    // 2. Full extract -> approve -> consume & burn flow
    const read = await ipcServer.broker.requestRead(principal, {
      purpose: 'triage E-1842',
      waitTimeoutMs: 0,
    });
    const preview = await ipcServer.broker.prepareCandidatePreview(read.requestId, 'tab_err');
    const locked = await ipcServer.broker.approveOnce(read.requestId, preview.previewHash);
    expect(locked.ok).toBe(true);

    const payload = await ipcServer.broker.consumeApprovedResult(principal, read.requestId);
    expect(ipcServer.broker.hasInMemoryPayload(read.requestId)).toBe(false);

    const evLineage = ipcServer.broker.getLineageForEvidence(payload.evidenceId);
    const edgeKinds = evLineage.edges.map((e) => e.kind);
    expect(edgeKinds).toContain('extracted_from');
    expect(edgeKinds).toContain('approved_by_human');
    expect(edgeKinds).toContain('consumed_once_by');
    expect(edgeKinds).toContain('burned');

    const snapNode = evLineage.nodes.find((n) => n.id === `snapshot:${payload.evidenceId}`);
    expect(snapNode?.metadata?.['burned']).toBe(true);
    expect(typeof snapNode?.metadata?.['redactedCategoryCount']).toBe('number');

    const fullGraph = ipcServer.broker.getLineageGraph();
    expect(fullGraph.edges.some((e) => e.kind === 'blocked_by_policy')).toBe(true);

    const serialized = JSON.stringify(fullGraph);
    expect(serialized).not.toContain('UpstreamTimeout');
    expect(serialized).not.toContain('PaymentService.charge');
    expect(serialized).not.toContain('tok_live_secret991');
    expect(serialized).not.toContain(confirmed.token!);

    // Clearing local records wipes both alerts and lineage graph
    ipcServer.broker.clearLocalRecords();
    expect(ipcServer.broker.getLineageSummary()).toEqual({ nodeCount: 0, edgeCount: 0 });
    expect(ipcServer.broker.listSecurityAlerts()).toEqual([]);
  });
});
