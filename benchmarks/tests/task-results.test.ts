import { readFileSync } from 'node:fs';
import { TaskResults } from '../../packages/runtime/src/task-results.ts';
import { describe, expect, it } from 'vitest';
import { OfflineFixtureBrowserEngine } from '@intra/browser-engine';
import { PermissionGateway } from '@intra/permissions';
import { EphemeralDeliveryBroker, RuntimeStore, SafeBrowserAgentController } from '@intra/runtime';

function setup() {
  const engine = new OfflineFixtureBrowserEngine();
  const page = (sourceId: string, html: string) => engine.registerPage({
    sourceId, url: 'https://example.org/' + sourceId, html, documentVersion: 'v1',
  });
  page('issues', readFileSync(new URL('../fixtures/internal_error_console.html', import.meta.url), 'utf8'));
  page('form', '<main>PRIVATE_BODY<input type="text" aria-label="Draft"><button>Delete</button></main>');
  const options = { permissions: new PermissionGateway(), getBrowserEngine: () => engine };
  const broker = new EphemeralDeliveryBroker({ ...options, store: new RuntimeStore() });
  const controller = new SafeBrowserAgentController({ ...options, isFrozen: () => broker.isFrozen() });
  const [a, b] = ['a', 'b'].map((clientId) => broker.restorePairedClient({
    clientId, label: 'Same name', token: 'PRIVATE_' + clientId, scopes: ['read_airlock', 'browser_actions'],
  }));
  return { broker, controller, page, a: a!, b: b! };
}

describe('Desktop task results', () => {
  it('counts confirmed actions, failed calls, human-only blocks and drafts only in their own grant', async () => {
    const { broker, controller, a, b } = setup();
    broker.assignClientTab(a.id, 'form');
    const grant = broker.authorizeTabAction(a.id, 'form');
    const snap = await controller.observePage(a, 'form', grant);
    const draft = snap.refs.find((entry) => !entry.locked)!;
    expect((await controller.click(a, '@999', snap.stateFingerprint, 'form', grant)).ok).toBe(false);
    expect((await controller.fill(a, draft.ref, 'PRIVATE_VALUE', snap.stateFingerprint, 'form', grant)).ok).toBe(true);
    const current = await controller.observePage(a, 'form', grant);
    const locked = current.refs.find((entry) => entry.locked)!;
    expect((await controller.click(a, locked.ref, current.stateFingerprint, 'form', grant)).code).toBe('REF_LOCKED_HUMAN_ONLY');
    expect(broker.listTaskResults()).toEqual([]);
    expect(broker.endTask(a.id, 'stale')).toBe(false);
    expect(broker.endTask(a.id, grant.taskId)).toBe(true);
    broker.assignClientTab(b.id, 'form');
    broker.assignClientTab(b.id, null);
    broker.assignClientTab(a.id, 'form');
    broker.revokePairedClient(a.id);
    const results = broker.listTaskResults();
    expect(results).toMatchObject([
      { clientId: a.id, status: 'revoked', completed: 0, failed: 0, unfinished: 0, drafts: 0 },
      { clientId: b.id, status: 'ended', completed: 0, failed: 0, unfinished: 0, drafts: 0 },
      { clientId: a.id, taskId: grant.taskId, status: 'ended', completed: 3, failed: 1, unfinished: 1, drafts: 1 },
    ]);
    expect(results[0]).not.toMatchObject({ taskId: grant.taskId });
    expect(JSON.stringify(results)).not.toMatch(/PRIVATE_|Delete|Draft/);
    expect(broker.exportPairedClientsForKeychain()[0]).not.toHaveProperty('progress');
  });

  it('does not attribute late work to a new grant or restore cleared records', () => {
    const { broker, a } = setup();
    const start = () => {
      broker.assignClientTab(a.id, 'form');
      return broker.authorizeTabAction(a.id, 'form').beginOutcome();
    };
    const settle = start();
    broker.assignClientTab(a.id, 'issues');
    settle('draft');
    broker.assignClientTab(a.id, null);
    expect(broker.listTaskResults()).toMatchObject([
      { completed: 0, drafts: 0, unfinished: 0 }, { completed: 0, drafts: 0, unfinished: 1 },
    ]);
    const finishAfterClear = start();
    broker.clearLocalRecords();
    finishAfterClear('draft');
    expect(broker.listTaskResults()).toEqual([]);
    broker.releaseClosedTab('form');
    expect(broker.listTaskResults()).toMatchObject([{ completed: 0, drafts: 0, unfinished: 0 }]);
  });

  it('uses only fixed field categories, bounds history and isolates returned copies', () => {
    const results = new TaskResults();
    for (let id = 0; id < 35; id++) {
      results.delivery({
        requestId: 'req-' + id, clientLabel: 'Client', principalId: 'client', purpose: 'PRIVATE_GOAL',
        requestedFields: ['PRIVATE_KEY'], status: 'approved_ready', createdAt: '', updatedAt: '',
      }, ['errorType', 'PRIVATE_CUSTOM_KEY', '__proto__', 'occurredAt']);
    }
    const rows = results.list();
    expect(rows).toHaveLength(30);
    const row = rows[0]!;
    expect(row).toMatchObject({
      requestId: 'req-34', approvedFields: 4, fieldCategories: ['errorType', 'other', 'occurredAt'],
    });
    if (row.kind === 'delivery') row.fieldCategories.length = 0;
    expect(results.list()[0]).toMatchObject({ fieldCategories: ['errorType', 'other', 'occurredAt'] });
    expect(JSON.stringify(results.list())).not.toMatch(/PRIVATE|__proto__/);
  });

  it('distinguishes approved, denied, cancelled and claimed reads and tracks live source validity', async () => {
    const { broker, page, a, b } = setup();
    const request = async (actor: typeof a) => {
      const { requestId } = await broker.requestRead(actor, { purpose: 'PRIVATE_GOAL', waitTimeoutMs: 0 });
      const preview = await broker.prepareCandidatePreview(requestId, 'issues');
      expect((await broker.approveOnce(requestId, preview.previewHash)).ok).toBe(true);
      return requestId;
    };
    const first = await request(a);
    const other = await request(b);
    expect(broker.listTaskResults()).toMatchObject([
      { clientId: b.id, status: 'approved_ready' }, { clientId: a.id, status: 'approved_ready' },
    ]);
    expect(broker.listTaskResults()[1]).not.toHaveProperty('evidenceId');
    await expect(broker.consumeApprovedResult(b, first)).rejects.toThrow();
    expect(broker.listTaskResults()[1]?.status).toBe('approved_ready');
    broker.rejectOrStopByUser(other, 'cancelled');
    const denied = await broker.requestRead(a, { purpose: 'PRIVATE', waitTimeoutMs: 0 });
    broker.rejectOrStopByUser(denied.requestId, 'rejected');
    const payload = await broker.consumeApprovedResult(a, first);
    const count = payload.fieldItems.length;
    expect(count).toBeGreaterThan(0);
    expect(broker.listTaskResults()).toMatchObject([
      { requestId: first, clientId: a.id, status: 'consumed', approvedFields: count, evidenceId: payload.evidenceId },
      { requestId: denied.requestId, status: 'rejected', approvedFields: 0 },
      { requestId: other, clientId: b.id, status: 'cancelled', approvedFields: count },
    ]);
    expect(broker.hasInMemoryPayload(first)).toBe(false);
    expect(JSON.stringify(broker.listTaskResults())).not.toMatch(/PRIVATE|PaymentService|UpstreamTimeout/);
    expect((await broker.locateEvidence(null, payload.evidenceId)).located).toBe(true);
    broker.releaseClosedTab('issues');
    expect(broker.listTaskResults()[0]).toMatchObject({ stale: true });
    expect(broker.listTaskResults()[2]).not.toHaveProperty('stale');
    // The engine fixture still has the record. A successful live check clears the stale hint.
    expect((await broker.locateEvidence(null, payload.evidenceId)).located).toBe(true);
    expect(broker.listTaskResults()[0]).toMatchObject({ stale: false });
    page('issues', '<main>Another record</main>');
    expect((await broker.locateEvidence(null, payload.evidenceId)).stale).toBe(true);
    expect(broker.listTaskResults()[0]).toMatchObject({ stale: true });
    broker.clearLocalRecords();
    expect(broker.listTaskResults()).toEqual([]);
  });
});
