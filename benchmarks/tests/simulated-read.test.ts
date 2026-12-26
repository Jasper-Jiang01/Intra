import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { OfflineFixtureBrowserEngine } from '@intra/browser-engine';
import { FixtureModelAdapter } from '@intra/models';
import { PermissionGateway } from '@intra/permissions';
import { LocalIpcServer, TaskService } from '@intra/runtime';
import { createReadDemo } from '../../apps/browser/src/main/simulated-read.ts';
import { DEMO_CLIENT_ID } from '../../apps/browser/src/shared/ipc-types.ts';

function setup() {
  const browserEngine = new OfflineFixtureBrowserEngine();
  browserEngine.registerPage({
    sourceId: 'tab_1',
    url: 'https://monitor.corp.internal/errors/ISSUE-48291',
    documentVersion: 'v1',
    html: readFileSync(new URL('../fixtures/fixture-error-dashboard-sanitized.html', import.meta.url), 'utf8'),
  });
  const server = new LocalIpcServer({
    socketPath: 'unused',
    requireAuthToken: true,
    service: new TaskService({
      browserEngine,
      permissions: new PermissionGateway(),
      modelAdapter: new FixtureModelAdapter(),
    }),
  });
  const { broker } = server;
  const preview = async (requestId: string) => {
    const result = await broker.prepareCandidatePreview(requestId, 'tab_1');
    expect(result.payload?.fieldItems.length).toBeGreaterThan(0);
    return result.previewHash;
  };
  const status = (id: string) => broker.listActiveRequests().find((r) => r.requestId === id)?.status;
  return { broker, browserEngine, demo: createReadDemo(server), preview, status };
}

describe('desktop simulated read', () => {
  it('does not expand unavailable field requests and reports partial misses', async () => {
    const { broker, browserEngine } = setup();
    browserEngine.registerPage({
      sourceId: 'console', url: 'https://monitor.corp.internal/errors/E-1842', documentVersion: 'v1',
      html: readFileSync(new URL('../fixtures/internal_error_console.html', import.meta.url), 'utf8'),
    });
    const principal = broker.restorePairedClient({
      clientId: 'fields', label: 'test', token: 'field-test',
    });
    for (const available of [[], ['releaseVersion']]) {
      const { requestId } = await broker.requestRead(principal, {
        purpose: 'test', requestedFields: ['endpointStatus', ...available], waitTimeoutMs: 0,
      });
      const view = await broker.prepareCandidatePreview(requestId, 'console');
      expect(view.selectedFieldKeys).toEqual(available);
      expect(view.payload?.missingFields).toContain('endpointStatus');
      expect(view.payload?.fieldItems.map((item) => item.key)).toEqual(available);
      const approval = await broker.approveOnce(requestId, view.previewHash);
      expect(approval.ok).toBe(available.length > 0);
      if (!approval.ok) expect(approval.reason).toBe('NO_FIELDS_SELECTED');
    }
  });

  it('burns locked results and pending previews when a renderer exits', async () => {
    const { broker, preview } = setup();
    const principal = broker.restorePairedClient({ clientId: 'test', label: 'test', token: 'crash-test' });
    const read = () => broker.requestRead(principal, { purpose: 'test', waitTimeoutMs: 0 });
    const { requestId } = await read();
    await broker.approveOnce(requestId, await preview(requestId));
    const pending = await read();
    const hash = await preview(pending.requestId);
    const unrelated = await read();
    broker.releaseClosedTab('tab_1', true);
    expect((await broker.getStatus(principal, requestId)).status).toBe('cancelled');
    expect((await broker.getStatus(principal, pending.requestId)).status).toBe('cancelled');
    expect((await broker.getStatus(principal, unrelated.requestId)).status).toBe('waiting_user');
    expect(broker.hasInMemoryPayload(requestId)).toBe(false);
    expect((await broker.approveOnce(pending.requestId, hash)).ok).toBe(false);
    await expect(broker.consumeApprovedResult(principal, requestId))
      .rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });

  it('clears locked results and notifies pending readers without resurrecting requests', async () => {
    const { broker, preview } = setup();
    const principal = broker.restorePairedClient({ clientId: 'test', label: 'test', token: 'clear-test' });
    const { requestId } = await broker.requestRead(principal, { purpose: 'test', waitTimeoutMs: 0 });
    await broker.approveOnce(requestId, await preview(requestId));
    const waiting = broker.requestRead(principal, { purpose: 'pending', waitTimeoutMs: 2000 });
    broker.clearLocalRecords();
    expect((await waiting).status).toBe('cancelled');
    expect(broker.hasInMemoryPayload(requestId)).toBe(false);
    expect((await broker.getStatus(principal, requestId)).status).toBe('cancelled');
    await expect(broker.consumeApprovedResult(principal, requestId))
      .rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });

  it('counts a repeated cancellation exactly once', async () => {
    const { broker } = setup();
    const principal = broker.restorePairedClient({ clientId: 'test', label: 'test', token: 'cancel-test' });
    const { requestId } = await broker.requestRead(principal, { purpose: 'test', waitTimeoutMs: 0 });
    for (let i = 0; i < 2; i++) expect(broker.cancelByClient(principal, requestId).status).toBe('cancelled');
    expect(broker.getFunnelMetrics().counters.cancelledCount).toBe(1);
    expect(broker.listDeliveryAudits().filter((a) => a.decision === 'cancelled')).toHaveLength(1);
  });

  it('discards pending previews when the window hides or manual login starts', async () => {
    const { broker, demo } = setup();
    const { requestId } = await demo.request();
    for (const hide of [true, false]) {
      const preview = broker.prepareCandidatePreview(requestId, 'tab_1');
      if (hide) broker.wipeUnapprovedCandidates();
      else broker.pauseForManualLogin(requestId);
      expect((await preview).payload).toBeUndefined();
      expect(broker.hasInMemoryPayload(requestId)).toBe(false);
    }
    expect((await broker.prepareCandidatePreview(requestId, 'tab_1')).payload).toBeDefined();
  });

  it('consumes the approved request once and returns only a receipt to the UI', async () => {
    const { broker, demo, preview, status } = setup();
    const { requestId } = await demo.request();
    const hash = await preview(requestId);
    expect(await demo.approveOnce(requestId, hash)).toEqual({ ok: true, simulatedRead: true });
    expect(status(requestId)).toBe('consumed');
    expect(broker.hasInMemoryPayload(requestId)).toBe(false);
    expect((await demo.approveOnce(requestId, hash)).ok).toBe(false);
    expect(status(requestId)).toBe('consumed');
  });

  it('leaves a separate client with the same label in control of its own result', async () => {
    const { broker, demo, preview, status } = setup();
    const local = await demo.request();
    const external = broker.restorePairedClient({
      clientId: 'other', label: 'Claude Code (Demo)', token: 'test-only-different-identity',
    });
    const { requestId } = await broker.requestRead(external, { purpose: 'test', waitTimeoutMs: 0 });
    expect(await demo.approveOnce(requestId, await preview(requestId))).toEqual({ ok: true });
    expect(status(requestId)).toBe('approved_ready');
    expect(status(local.requestId)).toBe('waiting_user');
    await broker.consumeApprovedResult(external, requestId);
    expect(status(requestId)).toBe('consumed');
  });

  it('does not deliver a stale or rejected preview and supports a fresh request afterwards', async () => {
    const { broker, demo, preview, status } = setup();
    const { requestId } = await demo.request();
    const hash = await preview(requestId);
    expect((await demo.approveOnce(requestId, 'outdated')).ok).toBe(false);
    expect(status(requestId)).toBe('waiting_user');
    broker.rejectOrStopByUser(requestId);
    expect((await demo.approveOnce(requestId, hash)).ok).toBe(false);
    expect(status(requestId)).toBe('rejected');
    expect(broker.hasInMemoryPayload(requestId)).toBe(false);
    broker.revokePairedClient(DEMO_CLIENT_ID);
    const next = await demo.request();
    await demo.approveOnce(next.requestId, await preview(next.requestId));
    expect(status(next.requestId)).toBe('consumed');
  });
});
