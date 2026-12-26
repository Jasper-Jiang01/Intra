import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { OfflineFixtureBrowserEngine } from '@intra/browser-engine';
import { FixtureModelAdapter } from '@intra/models';
import { PermissionGateway } from '@intra/permissions';
import { LocalIpcServer, TaskService } from '@intra/runtime';
import { checkConnection } from '../../apps/browser/src/main/connection-check.ts';
import { DEMO_CLIENT_ID } from '../../apps/browser/src/shared/ipc-types.ts';

function setup(accept = true) {
  const name = 'intra-' + randomUUID();
  const socketPath = process.platform === 'win32' ? '\\\\.\\pipe\\' + name : join(tmpdir(), name);
  const browserEngine = new OfflineFixtureBrowserEngine();
  browserEngine.registerPage({
    sourceId: 'work', url: 'https://example.org/private', html: '<main>PRIVATE_BODY</main>', documentVersion: 'v1',
  });
  const observe = vi.spyOn(browserEngine, 'observePage');
  const server = new LocalIpcServer({
    service: new TaskService({
      browserEngine, permissions: new PermissionGateway(), modelAdapter: new FixtureModelAdapter(),
    }),
    socketPath, requireAuthToken: true, authorizeSocketPeer: () => accept,
  });
  return { server, broker: server.broker, observe, run: () => checkConnection(socketPath, server) };
}

describe('Desktop connection check', () => {
  it('checks the actual socket without changing pairings, accessing pages or returning credentials', async () => {
    const { server, broker, observe, run } = setup();
    expect(await run()).toMatchObject({ hostOnline: false, reason: 'not_listening' });
    await server.start();
    try {
      broker.restorePairedClient({ clientId: DEMO_CLIENT_ID, label: 'Demo', token: 'demo-only' });
      expect(await run()).toEqual({ hostOnline: true, frozen: false, clients: [] });
      broker.restorePairedClient({
        clientId: 'client', label: 'PRIVATE_LABEL', token: 'private-credential',
        scopes: ['read_airlock', 'browser_actions', 'page_content'],
      });
      expect(broker.assignClientTab('client', 'work')).toBe(true);
      const check = await run();
      expect(check.clients).toEqual([{ clientId: 'client', toolCount: 10, assignedTabId: 'work', pageContent: true }]);
      expect(JSON.stringify(check)).not.toMatch(/private|token|example.org/i);
      broker.updatePairedClientScopes('client', ['read_airlock', 'browser_actions']);
      expect((await run()).clients[0]).toMatchObject({ toolCount: 10, pageContent: false });
      broker.updatePairedClientScopes('client', ['read_airlock']);
      expect((await run()).clients).toEqual([{ clientId: 'client', toolCount: 5, pageContent: false }]);
      broker.setFrozen(true);
      expect(await run()).toMatchObject({ hostOnline: true, frozen: true });
      expect(broker.listPendingPairings()).toHaveLength(0);
      expect(broker.listActiveRequests()).toHaveLength(0);
      expect(observe).not.toHaveBeenCalled();
    } finally {
      await server.stop();
    }
    expect((await run()).hostOnline).toBe(false);
  });

  it('does not report a listening socket as reachable when it rejects the peer', async () => {
    const { server, run } = setup(false);
    await server.start();
    try {
      expect(server.listening).toBe(true);
      expect((await run()).hostOnline).toBe(false);
    } finally {
      await server.stop();
    }
  });

  it('rejects unrelated replies without disclosing the frame or retaining a negative result', async () => {
    const { server, run } = setup();
    vi.spyOn(server, 'handleRawJsonLine')
      .mockResolvedValueOnce(JSON.stringify({ id: 'wrong', ok: false, error: { code: 'PERMISSION_DENIED' } }))
      .mockResolvedValueOnce('PRIVATE'.repeat(200));
    await server.start();
    try {
      for (let i = 0; i < 2; ++i) {
        expect(await run()).toEqual({ hostOnline: false, reason: 'invalid_reply', frozen: false, clients: [] });
      }
      expect((await run()).hostOnline).toBe(true);
    } finally {
      await server.stop();
    }
  });

  it('bounds a stream of incomplete replies and allows a fresh probe after timeout', async () => {
    const { server, run } = setup();
    const accept = vi.spyOn(server, 'attachSocket').mockImplementationOnce((socket) => {
      socket.on('error', () => {});
      socket.resume();
      const timer = setInterval(() => socket.write(' '), 100);
      const stop = setTimeout(() => socket.destroy(), 2600);
      socket.once('close', () => { clearInterval(timer); clearTimeout(stop); });
    });
    await server.start();
    try {
      const [first, concurrent] = await Promise.all([run(), run()]);
      expect(first).toMatchObject({ hostOnline: false, reason: 'socket_timeout' });
      expect(concurrent).toEqual(first);
      expect(accept).toHaveBeenCalledTimes(1);
      expect((await run()).hostOnline).toBe(true);
      expect(accept).toHaveBeenCalledTimes(2);
    } finally {
      await server.stop();
    }
  });
});
