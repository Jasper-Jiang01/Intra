import { randomBytes } from 'node:crypto';
import type { LocalIpcServer } from '@intra/runtime';
import { IntraIpcClient } from '@intra/sdk';
import { DEMO_CLIENT_ID } from '../shared/ipc-types.ts';

/** The local demo uses the normal authenticated read and single-use delivery path. */
export function createReadDemo(server: LocalIpcServer) {
  const { broker } = server;
  const token = `intra_pair_demo_${randomBytes(20).toString('hex')}`;
  const client = new IntraIpcClient({
    sendRawLine: (line) => server.handleRawJsonLine(line),
    authToken: token,
    agentId: DEMO_CLIENT_ID,
    agentLabel: 'Claude Code (Demo)',
  });

  return {
    request() {
      if (!broker.listPairedClients().some((c) => c.clientId === DEMO_CLIENT_ID)) {
        broker.restorePairedClient({
          clientId: DEMO_CLIENT_ID,
          label: 'Claude Code (Demo)',
          token,
          scopes: ['read_airlock'],
        });
      }
      return client.delivery.requestRead({ purpose: '排查当前报错的调用路径', waitTimeoutMs: 0 });
    },

    async approveOnce(requestId: string, previewHash: string) {
      const result = await broker.approveOnce(requestId, previewHash);
      if (!result.ok) return result;
      // Labels can be shared by real clients. Only consume the local principal's own request.
      const request = broker.listActiveRequests().find((req) => req.requestId === requestId);
      if (request?.principalId !== DEMO_CLIENT_ID) return result;
      try {
        await client.delivery.getResult(requestId);
        return { ok: true, simulatedRead: true };
      } catch {
        broker.rejectOrStopByUser(requestId, 'cancelled');
        return { ok: false, reason: 'DEMO_DELIVERY_FAILED' };
      }
    },
  };
}
