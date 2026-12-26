import type { BrowserEngine } from '@intra/browser-engine';
import { PermissionGateway } from '@intra/permissions';
import { EphemeralDeliveryBroker, RuntimeStore } from '@intra/runtime';

/** Controller-level tests use a real host grant without launching the socket server. */
export function fixtureTabGrant(engine: BrowserEngine, clientId: string, tabId: string) {
  const broker = new EphemeralDeliveryBroker({
    store: new RuntimeStore(), permissions: new PermissionGateway(), getBrowserEngine: () => engine,
  });
  broker.restorePairedClient({
    clientId, label: 'Test client', token: 'fixture-only',
    scopes: ['read_airlock', 'browser_actions', 'page_content'],
  });
  if (!broker.assignClientTab(clientId, tabId)) throw new Error('Invalid test tab');
  return broker.authorizeTabAction(clientId, tabId);
}
