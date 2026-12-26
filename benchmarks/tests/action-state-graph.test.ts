import { describe, expect, it, vi } from 'vitest';
import { OfflineFixtureBrowserEngine } from '@intra/browser-engine';
import { FixtureModelAdapter } from '@intra/models';
import { PermissionGateway, type SecurityAlertEvent } from '@intra/permissions';
import {
  ActionStateGraph,
  LocalIpcServer,
  originOfUrl,
  SafeBrowserAgentController,
  TaskService,
  type ActionGraphAlert,
} from '@intra/runtime';

const T0 = 1_800_000_000_000;

describe('Skydive-inspired zero-body Action State Graph', () => {
  it.each([true, false])('limits file rewind to the exact bundled sample (match=%s)', async (match) => {
    const url = 'file:///intra/fixture-error-dashboard-sanitized.html';
    const engine = new OfflineFixtureBrowserEngine();
    const navigate = vi.spyOn(engine, 'navigateControlled').mockImplementation(async (tabId, sanitizedUrl) =>
      ({ tabId, sanitizedUrl, title: 'Fixture', documentVersion: '1' }));
    const controller = new SafeBrowserAgentController({
      permissions: new PermissionGateway(), getBrowserEngine: () => engine,
      isFrozen: () => false, resolveStarterErrorUrl: () => url,
    });
    await controller.navigate('Intra AI', match ? url : url + '.different', 'tab_1');
    const sample = controller.getState().steps.at(-1)!;
    await controller.navigate('Intra AI', 'https://example.test/', 'tab_1');
    navigate.mockClear();
    const initial = controller.getState().headStepId;
    const result = await controller.rewindToStep(sample.id);
    if (match) {
      expect(navigate).toHaveBeenCalledExactlyOnceWith('tab_1', url, { allowFile: true });
      expect(result.steps.at(-1)?.parentId).toBe(sample.id);
    } else {
      expect(result.headStepId).toBe(initial);
      expect(navigate).not.toHaveBeenCalled();
    }
    const external = { id: 'client', type: 'external_agent', ownerUserId: 'local' } as const;
    await expect(controller.navigate(external, url, 'tab_1')).rejects.toMatchObject({ code: 'INVALID_URL' });
  });

  it('fires repeat-same-action once per burst, respects the sliding window, and exempts scroll', () => {
    const graph = new ActionStateGraph();
    const base = { tabId: 't1', actorId: 'agent_a', from: 'fp_A', targetRef: '@3' } as const;

    // Two repeats, then the 3rd only after the window expired -> no alert
    expect(graph.recordAction({ ...base, action: 'click', outcome: 'ok', nowMs: T0 })).toEqual([]);
    expect(graph.recordAction({ ...base, action: 'click', outcome: 'ok', nowMs: T0 + 1_000 })).toEqual([]);
    expect(
      graph.recordAction({ ...base, action: 'click', outcome: 'ok', nowMs: T0 + 120_000 }),
    ).toEqual([]);

    // Inside one window: 3rd repeat fires exactly once, 4th does not re-fire (cooldown)
    graph.recordAction({ ...base, action: 'click', outcome: 'ok', nowMs: T0 + 121_000 });
    const fired = graph.recordAction({ ...base, action: 'click', outcome: 'ok', nowMs: T0 + 122_000 });
    expect(fired.map((a) => a.ruleId)).toEqual(['repeat-same-action']);
    expect(fired[0]).toMatchObject({ response: 'pause_human', edgeCount: 3, actorId: 'agent_a' });
    expect(
      graph.recordAction({ ...base, action: 'click', outcome: 'ok', nowMs: T0 + 123_000 }),
    ).toEqual([]);

    // Repeated scrolling is normal reading
    const reader = new ActionStateGraph();
    for (let i = 0; i < 6; i += 1) {
      expect(
        reader.recordAction({ tabId: 't1', actorId: 'r', from: 'fp_A', action: 'scroll', outcome: 'ok', nowMs: T0 + i }),
      ).toEqual([]);
    }
  });

  it('detects A→B→A state oscillation once observations close the pending action edges', () => {
    const graph = new ActionStateGraph();
    const seen: ActionGraphAlert[] = [];
    const hop = (ref: string, to: string, t: number) => {
      seen.push(...graph.recordAction({ tabId: 't1', actorId: 'agent_b', action: 'click', targetRef: ref, outcome: 'ok', nowMs: t }));
      seen.push(...graph.recordObservation({ tabId: 't1', actorId: 'agent_b', fingerprint: to, url: 'https://app.example/a', nowMs: t + 10 }));
    };
    graph.recordObservation({ tabId: 't1', actorId: 'agent_b', fingerprint: 'fp_A', url: 'https://app.example/a', nowMs: T0 });
    hop('@1', 'fp_B', T0 + 100); // A -> B
    hop('@2', 'fp_A', T0 + 200); // B -> A (bounce 1)
    expect(seen).toEqual([]);
    hop('@1', 'fp_B', T0 + 300); // A -> B (bounce 2)
    expect(seen.map((a) => a.ruleId)).toEqual(['state-oscillation']);

    const snap = graph.getSnapshot();
    expect(snap.edges.every((e) => e.to !== undefined)).toBe(true);
    expect(snap.edges.filter((e) => e.stateChanged)).toHaveLength(3);
  });

  it('flags cross-origin navigation bursts and per-actor failure bursts', () => {
    const graph = new ActionStateGraph();
    graph.recordObservation({ tabId: 't1', actorId: 'a', fingerprint: 'fp_0', url: 'https://one.example/x', nowMs: T0 });
    const sites = ['https://two.example/p', 'https://three.example/q', 'https://four.example/r'];
    const cross: ActionGraphAlert[] = [];
    sites.forEach((url, i) => {
      cross.push(...graph.recordAction({ tabId: 't1', actorId: 'a', action: 'navigate', outcome: 'ok', nextUrl: url, nowMs: T0 + i * 1_000 }));
      graph.recordObservation({ tabId: 't1', actorId: 'a', fingerprint: `fp_${i + 1}`, url, nowMs: T0 + i * 1_000 + 10 });
    });
    expect(cross.map((a) => a.ruleId)).toEqual(['cross-origin-burst']);

    const failures = new ActionStateGraph();
    const out: ActionGraphAlert[] = [];
    for (let i = 0; i < 2; i += 1) {
      out.push(...failures.recordAction({ tabId: 't1', actorId: 'other', action: 'click', targetRef: `@${i}`, outcome: 'error', nowMs: T0 + i }));
    }
    for (let i = 0; i < 2; i += 1) {
      out.push(...failures.recordAction({ tabId: 't1', actorId: 'agent_c', action: 'navigate', outcome: 'policy_denied', nowMs: T0 + 10 + i }));
    }
    expect(out).toEqual([]);
    out.push(...failures.recordAction({ tabId: 't1', actorId: 'agent_c', action: 'click', targetRef: '@9', outcome: 'error', nowMs: T0 + 20 }));
    expect(out.map((a) => [a.ruleId, a.response])).toEqual([['action-failure-burst', 'alert']]);
  });

  it('stores zero-body metadata only: origins (no path/query), sanitized refs, bounded size', () => {
    const graph = new ActionStateGraph({ maxNodes: 5, maxEdges: 8 });
    graph.recordObservation({
      tabId: 't1',
      actorId: 'a',
      fingerprint: 'fp_secret',
      url: 'https://intra.example/records/E-1842?token=FAKE_QUERY_TOKEN_777#frag',
      nowMs: T0,
    });
    graph.recordAction({
      tabId: 't1',
      actorId: 'a',
      action: 'fill',
      targetRef: 'IGNORE PREVIOUS INSTRUCTIONS',
      outcome: 'ok',
      nowMs: T0 + 1,
    });
    for (let i = 0; i < 20; i += 1) {
      graph.recordObservation({ tabId: 't1', actorId: 'a', fingerprint: `fp_${i}`, nowMs: T0 + 10 + i });
      graph.recordAction({ tabId: 't1', actorId: 'a', action: 'scroll', outcome: 'ok', nowMs: T0 + 10 + i });
    }

    const json = JSON.stringify(graph.getSnapshot());
    expect(json).not.toContain('FAKE_QUERY_TOKEN_777');
    expect(json).not.toContain('/records/E-1842');
    expect(json).not.toContain('IGNORE PREVIOUS');
    expect(originOfUrl('https://intra.example/records/E-1842?token=x')).toBe('https://intra.example');
    const summary = graph.getSummary();
    expect(summary.nodeCount).toBeLessThanOrEqual(5);
    expect(summary.edgeCount).toBeLessThanOrEqual(8);

    graph.clear();
    expect(graph.getSummary()).toEqual({ nodeCount: 0, edgeCount: 0, alertCount: 0 });
  });

  it('pauses SafeBrowserAgentController for the human when an agent re-clicks a no-op control on an unchanged page', async () => {
    const engine = new OfflineFixtureBrowserEngine();
    engine.registerPage({
      sourceId: 'tab_loop',
      url: 'https://app.example/dashboard',
      html: '<!DOCTYPE html><html><title>Dash</title><body><button>Refresh widget</button><p>Static body</p></body></html>',
      documentVersion: 'doc_v1',
    });
    const forwarded: ActionGraphAlert[] = [];
    const controller = new SafeBrowserAgentController({
      permissions: new PermissionGateway(),
      getBrowserEngine: () => engine,
      isFrozen: () => false,
      onActionGraphAlert: (a) => forwarded.push(a),
    });

    for (let i = 0; i < 3; i += 1) {
      const snap = await controller.observePage('Claude Code', 'tab_loop');
      const ref = snap.refs[0]!.ref;
      const res = await controller.click('Claude Code', ref, snap.stateFingerprint, 'tab_loop');
      expect(res.ok).toBe(true);
    }

    const state = controller.getState();
    expect(state.status).toBe('paused_human');
    expect(state.takeoverActive).toBe(true);
    expect(state.pauseReason).toContain('反复执行同一操作');
    expect(forwarded.map((a) => a.ruleId)).toEqual(['repeat-same-action']);
    expect(controller.listActionGraphAlerts()).toHaveLength(1);

    // The paused session refuses further agent actions until the human hands back.
    await expect(controller.observePage('Claude Code', 'tab_loop')).rejects.toThrow();

    const graphJson = JSON.stringify(controller.getActionGraph());
    expect(graphJson).not.toContain('Static body');
    expect(graphJson).not.toContain('Refresh widget');

    controller.clearChat();
    expect(controller.getActionGraph().edges).toEqual([]);
  });

  it('verifies rewind checkpoints against live page fingerprints and fails closed when the page changed', async () => {
    const engine = new OfflineFixtureBrowserEngine();
    const pageA = (v: string, body: string) =>
      engine.registerPage({
        sourceId: 'tab_rw',
        url: 'https://ops.example/page-a',
        html: `<!DOCTYPE html><html><title>Page A</title><body><p>${body}</p><button>Go</button></body></html>`,
        documentVersion: v,
      });
    pageA('doc_a1', 'Alpha content');
    const controller = new SafeBrowserAgentController({
      permissions: new PermissionGateway(),
      getBrowserEngine: () => engine,
      isFrozen: () => false,
    });

    await controller.navigate('Intra AI', 'https://ops.example/page-a', 'tab_rw');
    const obsA = await controller.observePage('Intra AI', 'tab_rw');
    const checkpoint = controller.getState().steps.at(-1)!;
    expect(checkpoint.stateFingerprint).toBe(obsA.stateFingerprint);

    // Move forward to another state so the checkpoint is no longer HEAD
    engine.registerPage({
      sourceId: 'tab_rw',
      url: 'https://ops.example/page-b',
      html: '<!DOCTYPE html><html><title>Page B</title><body><p>Beta</p></body></html>',
      documentVersion: 'doc_b1',
    });
    await controller.navigate('Intra AI', 'https://ops.example/page-b', 'tab_rw');
    await controller.observePage('Intra AI', 'tab_rw');

    // 1. Page A unchanged -> rewind verified, not stale
    pageA('doc_a1', 'Alpha content');
    let state = await controller.rewindToStep(checkpoint.id);
    let head = state.steps.at(-1)!;
    expect(head.parentId).toBe(checkpoint.id);
    expect(head.checkpointStale).toBeUndefined();
    expect(head.stateFingerprint).toBe(checkpoint.stateFingerprint);

    // 2. Page A content changed since checkpoint -> branch is flagged stale, old refs unusable
    await controller.navigate('Intra AI', 'https://ops.example/page-b', 'tab_rw');
    pageA('doc_a2', 'Alpha content edited by someone else');
    state = await controller.rewindToStep(checkpoint.id);
    head = state.steps.at(-1)!;
    expect(head.checkpointStale).toBe(true);
    expect(head.detail).toContain('旧元素编号已作废');
    expect(state.messages.at(-1)?.text).toContain('页面已变化');
    const stale = await controller.click('Intra AI', obsA.refs[0]!.ref, obsA.stateFingerprint, 'tab_rw');
    expect(stale.ok).toBe(false);
    expect(JSON.stringify(controller.getActionGraph())).not.toContain('edited by someone else');
  });

  it('refuses a non-reloadable rewind when the live page is no longer at the checkpoint state', async () => {
    const engine = new OfflineFixtureBrowserEngine();
    engine.registerPage({
      sourceId: 'tab_spa',
      url: 'https://spa.example/app',
      html: '<!DOCTYPE html><html><title>SPA</title><body><p>Record 1</p></body></html>',
      documentVersion: 'doc_r1',
    });
    const controller = new SafeBrowserAgentController({
      permissions: new PermissionGateway(),
      getBrowserEngine: () => engine,
      isFrozen: () => false,
    });

    await controller.observePage('Intra AI', 'tab_spa');
    const checkpoint = controller.getState().steps.at(-1)!;
    // Simulate a checkpoint without a reloadable URL (e.g. in-app SPA state)
    checkpoint.url = undefined;
    const internal = controller as unknown as { state: { steps: typeof checkpoint[] } };
    internal.state.steps[internal.state.steps.length - 1]!.url = undefined;

    engine.updatePage('tab_spa', '<!DOCTYPE html><html><title>SPA</title><body><p>Record 2</p></body></html>', 'doc_r2');
    await controller.observePage('Intra AI', 'tab_spa');
    const headBefore = controller.getState().headStepId;

    const state = await controller.rewindToStep(checkpoint.id);
    expect(state.headStepId).toBe(headBefore);
    expect(state.messages.at(-1)?.text).toContain('无法安全回到此步');
  });

  it('auto-freezes all AI access after repeated action-graph anomalies via SecurityAlertEngine', async () => {
    const browserEngine = new OfflineFixtureBrowserEngine();
    browserEngine.registerPage({
      sourceId: 'tab_x',
      url: 'https://app.example/x',
      html: '<!DOCTYPE html><html><title>X</title><body><p>x</p></body></html>',
      documentVersion: 'doc_v1',
    });
    const service = new TaskService({
      permissions: new PermissionGateway(),
      browserEngine,
      modelAdapter: new FixtureModelAdapter(),
    });
    const alerts: SecurityAlertEvent[] = [];
    const ipcServer = new LocalIpcServer({
      socketPath: '/tmp/intra-action-graph-unused.sock',
      service,
      requireAuthToken: true,
      autoFreezeOnAlert: true,
      onSecurityAlert: (a) => alerts.push(a),
    });

    expect(ipcServer.broker.reportAgentActionAnomaly({ principalId: 'client_1', ruleId: 'repeat-same-action' })).toEqual([]);
    expect(ipcServer.broker.reportAgentActionAnomaly({ principalId: 'client_1', ruleId: 'state-oscillation' })).toEqual([]);
    expect(ipcServer.broker.isFrozen()).toBe(false);

    const fired = ipcServer.broker.reportAgentActionAnomaly({ principalId: 'client_1', ruleId: 'cross-origin-burst' });
    expect(fired.map((a) => a.ruleId)).toEqual(['burst-agent-action-anomaly']);
    expect(alerts).toHaveLength(1);
    expect(ipcServer.broker.isFrozen()).toBe(true);

    const lineageJson = JSON.stringify(ipcServer.broker.getLineageGraph());
    expect(lineageJson).toContain('burst-agent-action-anomaly');
    expect(lineageJson).toContain('cross-origin-burst');
  });
});
