import { fixtureTabGrant } from './fixture-tab-grant.ts';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { OfflineFixtureBrowserEngine } from '@intra/browser-engine';
import { PermissionGateway, type Principal } from '@intra/permissions';
import {
  EphemeralDeliveryBroker,
  RuntimeStore,
  SafeBrowserAgentController,
} from '@intra/runtime';
import { translate } from '../../apps/browser/src/renderer/i18n/core.ts';
import { buildActivity } from '../../apps/browser/src/renderer/lib/agent-activity.ts';

const t = translate.bind(null, 'zh-CN');
const client: Principal = {
  id: 'client_1', type: 'external_agent', ownerUserId: 'user_local', label: 'Codex',
};

function setup() {
  const engine = new OfflineFixtureBrowserEngine();
  engine.registerPage({
    sourceId: 'issues',
    url: 'https://monitor.corp.internal/errors?access_token=private_query#record=E-1842',
    html: readFileSync(new URL('../fixtures/internal_error_console.html', import.meta.url), 'utf8'),
    documentVersion: 'doc_v1',
  });
  const options = { permissions: new PermissionGateway(), getBrowserEngine: () => engine };
  const broker = new EphemeralDeliveryBroker({ ...options, store: new RuntimeStore() });
  const controller = new SafeBrowserAgentController({ ...options, isFrozen: () => broker.isFrozen() });
  return { broker, controller, engine };
}

describe('Local agent activity', () => {
  it('distinguishes approval from consumption and links only delivered evidence', async () => {
    const { broker } = setup();
    const { requestId } = await broker.requestRead(client, { purpose: 'private_goal', waitTimeoutMs: 0 });
    const preview = await broker.prepareCandidatePreview(requestId, 'issues');
    expect((await broker.approveOnce(requestId, preview.previewHash)).ok).toBe(true);
    const before = buildActivity([], '', broker.listActivityFeed(), t);
    expect(before[0]?.title).toContain('已批准');
    expect(before.some((row) => row.canLocate || row.tone === 'delivered')).toBe(false);
    const payload = await broker.consumeApprovedResult(client, requestId);
    const after = buildActivity([], '', broker.listActivityFeed(), t);
    expect(after[0]).toMatchObject({
      title: t('activity.phase.delivered_burned', { count: payload.fieldItems.length }),
      actorKey: 'client:client_1', evidenceId: payload.evidenceId, canLocate: true,
    });
    expect(after.slice(1)).toEqual(before);
    expect(JSON.stringify(after)).not.toMatch(/private_goal|private_query|PaymentService|UpstreamTimeout/);
    expect(broker.hasInMemoryPayload(requestId)).toBe(false);
  });

  it('separates same-label clients and keeps protected controls blocked after handback', async () => {
    const { controller, engine, broker } = setup();
    engine.registerPage({
      sourceId: 'control', url: 'https://example.com/private_query', documentVersion: 'v1',
      html: '<title>private_title</title><p>private_content</p><button>Delete</button>',
    });
    const grant = fixtureTabGrant(engine, client.id, 'control');
    const snap = await controller.observePage(client, 'control', grant);
    const locked = snap.refs.find((entry) => entry.locked)!;
    const outcome = await controller.click(client, locked.ref, snap.stateFingerprint, 'control', grant);
    expect(outcome.code).toBe('REF_LOCKED_HUMAN_ONLY');
    const state = controller.resumeFromTakeover();
    const { requestId } = await broker.requestRead({ ...client, id: 'client_2' }, { purpose: 'read', waitTimeoutMs: 0 });
    broker.rejectOrStopByUser(requestId);
    const rows = buildActivity(state.steps, state.actor, broker.listActivityFeed(), t);
    expect(new Set(rows.map((row) => row.actor)).size).toBe(2);
    expect(rows.find((row) => row.actorKey === 'client:client_2')?.title).toBe('已拒绝读取请求');
    expect(rows.find((row) => row.title.includes(locked.ref))).toMatchObject({
      tone: 'blocked', detail: t('activity.status.humanOnly'),
    });
    expect(rows.at(-1)?.detail).toContain(String(snap.visibleText.length));
    expect(JSON.stringify(rows)).not.toMatch(/private_|Delete/);
  });

  it('shows permission changes for the same client without revealing the pairing token', async () => {
    const { broker } = setup();
    const request = await broker.requestPairing({ clientLabel: 'Cursor', waitTimeoutMs: 0 });
    const grant = broker.confirmPairing(request.pairingId, true);
    expect(grant.token).toBeTruthy();
    broker.updatePairedClientScopes(grant.clientId!, ['read_airlock', 'browser_actions']);
    broker.revokePairedClient(grant.clientId!);
    const feed = broker.listActivityFeed();
    expect(feed.map((step) => step.phase)).toEqual([
      'access_revoked', 'access_actions', 'access_read_only',
    ]);
    expect(feed.every((step) => step.principalId === grant.clientId)).toBe(true);
    expect(JSON.stringify(feed)).not.toContain(grant.token);
  });

  it('orders newest first without forwarding arbitrary titles, input, errors or references', () => {
    const rows = buildActivity([{
      id: '1', action: 'fill', status: 'failed', timestamp: '2026-11-01T11:20:01.000Z',
      title: 'private_title', detail: 'private_value', targetRef: '@1 private_input',
      url: 'https://example.com/private_query',
    }], 'Intra AI', [{
      id: '1', requestId: 'req_1', principalId: client.id, clientLabel: 'Codex',
      timestamp: '2026-11-01T11:20:00.000Z', phase: 'blocked_or_cancelled', reason: 'secret',
      title: 'private_text', detail: 'private_stack', evidenceId: 'private_id', status: 'blocked',
    }], translate.bind(null, 'en'));
    expect(rows.map((row) => row.id)).toEqual(['browser:1', 'read:1']);
    expect(rows[1]?.title).toContain('credentials');
    expect(JSON.stringify(rows)).not.toContain('private_');
  });
});
