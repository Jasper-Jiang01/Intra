import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { OfflineFixtureBrowserEngine } from '@intra/browser-engine';
import { IntraMcpServer } from '@intra/mcp';
import { FixtureModelAdapter } from '@intra/models';
import { PermissionGateway } from '@intra/permissions';
import { ActivityEventLog, EgressGateway, LocalIpcServer, TaskService, type ActivityEvent } from '@intra/runtime';
import { translate } from '../../apps/browser/src/renderer/i18n/core.ts';
import { buildOperationTimeline } from '../../apps/browser/src/renderer/lib/activity-timeline.ts';

const fixturesDir = path.resolve(process.cwd(), 'benchmarks/fixtures');
const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
  translate('zh-CN', key, params);

describe('Operation timeline projection of the unified event stream', () => {
  it('shows one agent\u2019s read lifecycle, direct observe/click and egress on cards built only from metadata', async () => {
    const browserEngine = new OfflineFixtureBrowserEngine();
    browserEngine.registerPage({
      sourceId: 'tab_err',
      url: 'https://monitor.corp.internal/errors#record=E-1842',
      html: readFileSync(path.join(fixturesDir, 'internal_error_console.html'), 'utf8'),
      documentVersion: 'doc_v1',
    });
    const activityLog = new ActivityEventLog();
    const service = new TaskService({
      permissions: new PermissionGateway(),
      browserEngine,
      modelAdapter: new FixtureModelAdapter(),
    });
    const ipcServer = new LocalIpcServer({
      socketPath: '/tmp/intra-timeline-unused.sock',
      service,
      requireAuthToken: true,
      activityLog,
    });
    const req = await ipcServer.broker.requestPairing({ clientLabel: 'Claude Code', waitTimeoutMs: 0 });
    const paired = ipcServer.broker.confirmPairing(req.pairingId, true, undefined, {
      scopes: ['read_airlock', 'browser_actions'],
    });
    expect(ipcServer.broker.assignClientTab(paired.clientId!, 'tab_err')).toBe(true);
    const mcp = new IntraMcpServer({
      sendRawLine: (line) => ipcServer.handleRawJsonLine(line),
      authToken: paired.token,
      agentLabel: 'Claude Code',
    });
    const call = async (name: string, args: Record<string, unknown>) => {
      const resp = await mcp.handleJsonRpcMessage({
        jsonrpc: '2.0',
        id: `c_${Math.random()}`,
        method: 'tools/call',
        params: { name, arguments: args },
      });
      const res = resp?.result as { content: Array<{ text: string }> };
      return JSON.parse(res.content[0]!.text) as Record<string, unknown>;
    };

    const requested = await call('intra_request_read', { purpose: '\u6392\u67e5', waitTimeoutMs: 0 });
    const requestId = String(requested['requestId']);
    const preview = await ipcServer.broker.prepareCandidatePreview(requestId, 'tab_err');
    await ipcServer.broker.approveOnce(requestId, preview.previewHash);

    const labels = new Map([[paired.clientId!, 'Claude Code']]);
    const labelFor = (id: string) => labels.get(id) ?? id;

    // Approved but not yet claimed: must NOT read as delivered
    let groups = buildOperationTimeline(activityLog.list().events, labelFor, t);
    expect(groups.find((g) => g.operationId === requestId)?.status).toBe('approved');

    await call('intra_get_result', { requestId });
    const obs = await call('intra_observe_page', { tabId: 'tab_err' });
    const refs = obs['refs'] as Array<{ ref: string; locked: boolean }>;
    await call('intra_click', {
      ref: refs.find((r) => !r.locked)!.ref,
      stateFingerprint: obs['stateFingerprint'],
      tabId: 'tab_err',
    });

    // Built-in model egress on the same log (blocked prompt)
    const gw = new EgressGateway({ activityLog });
    gw.bindRecipient('agent_model', 'byok:https://api.example.com:m1');
    gw.check({
      channel: 'model',
      slot: 'agent_model',
      principalId: 'Intra AI',
      operationId: 'op_model_1',
      recipientKey: 'byok:https://api.example.com:m1',
      payload: 'Bearer AAAAAAAAAAAAAAAAAAAAAAAA',
    });

    groups = buildOperationTimeline(activityLog.list().events, labelFor, t);
    const read = groups.find((g) => g.operationId === requestId)!;
    expect(read).toMatchObject({ actor: 'Claude Code', category: 'read', status: 'released', evidenceId: preview.payload!.evidenceId });
    expect(read.stages[0]!.label).toBe('\u7533\u8bf7\u8bfb\u53d6');
    expect(read.stages.some((s) => s.label.startsWith('\u5df2\u91ca\u653e') && s.label.includes('E1'))).toBe(true);

    expect(groups.find((g) => g.category === 'observe')?.status).toBe('observed');
    const click = groups.find((g) => g.category === 'action')!;
    expect(click.status).toBe('executed');
    expect(click.stages[0]!.label).toMatch(/^\u70b9\u51fb @\d+ \u00b7 \u5df2\u6267\u884c$/);

    const model = groups.find((g) => g.category === 'model')!;
    expect(model).toMatchObject({ actor: 'Intra AI', status: 'withheld' });
    expect(model.stages[0]!.label).toContain('model:api.example.com:m1');
    expect(model.stages[0]!.label).toContain('\u542b\u5bc6\u94a5\u6216\u4ee4\u724c');

    // Newest first, and nothing from the page, the purpose, or the prompt appears anywhere
    expect(groups[0]!.operationId).toBe('op_model_1');
    const rendered = JSON.stringify(groups);
    for (const banned of ['vip_buyer@corp-client.com', 'UpstreamTimeout', '\u6392\u67e5', 'Bearer AAAA', '/errors']) {
      expect(rendered).not.toContain(banned);
    }
  });

  it('attaches guardrails to their source operation, keeps "unknown" results honest, and disambiguates same-name clients', () => {
    const log = new ActivityEventLog();
    log.append({ kind: 'action.failed', principalId: 'client_aaaaaa111111', operationId: 'op_1', tabRef: 'tab_1', action: 'click', targetRef: '@4', effect: 'unknown', reasonCode: 'ACTION_FAILED' });
    log.append({ kind: 'action.executed', principalId: 'client_bbbbbb222222', operationId: 'op_2', tabRef: 'tab_1', action: 'click', targetRef: '@4', effect: 'executed' });
    log.append({ kind: 'guardrail.triggered', principalId: 'client_bbbbbb222222', operationId: 'op_2', tabRef: 'tab_1', ruleId: 'repeat-same-action', reasonCode: 'PAUSED_FOR_HUMAN' });
    log.append({ kind: 'guardrail.triggered', principalId: 'x', operationId: 'op_orphan', ruleId: 'state-oscillation' });

    const sameName = () => 'Cursor';
    const groups = buildOperationTimeline(log.list().events, sameName, t);
    expect(groups).toHaveLength(2); // orphan guardrail without source op is not invented into a card
    const failed = groups.find((g) => g.operationId === 'op_1')!;
    expect(failed.status).toBe('unknown');
    expect(failed.stages[0]!.label).toContain('\u7ed3\u679c\u672a\u786e\u8ba4');
    const guarded = groups.find((g) => g.operationId === 'op_2')!;
    expect(guarded.guardrail).toBe('repeat-same-action');
    expect(guarded.stages.map((s) => s.label)).toContain('\u5b89\u5168\u62a4\u680f\uff1a\u91cd\u590d\u540c\u4e00\u64cd\u4f5c\uff0c\u5df2\u6682\u505c');
    expect(failed.actor).not.toBe(guarded.actor);
    expect(failed.actor).toContain('Cursor');
    const events: ActivityEvent[] = log.list().events;
    expect(events.every((e) => !('title' in e))).toBe(true);
  });
});
