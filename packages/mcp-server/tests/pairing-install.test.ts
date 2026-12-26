import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OfflineFixtureBrowserEngine } from '@intra/browser-engine';
import { FixtureModelAdapter } from '@intra/models';
import { PermissionGateway } from '@intra/permissions';
import { LocalIpcServer, TaskService } from '@intra/runtime';
import { IntraIpcClient } from '@intra/sdk';
import { sendRawUnixSocketRpc } from '@intra/mcp';

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

describe('CLI pairing over a live socket', () => {
  let host: LocalIpcServer;
  let dir: string;
  let config: string;
  let socketPath: string;

  beforeEach(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'intra-pair-'));
    config = path.join(dir, 'client.json');
    socketPath = process.platform === 'win32'
      ? '\\\\.\\pipe\\' + path.basename(dir)
      : path.join(dir, 'p.sock');
    host = new LocalIpcServer({
      socketPath,
      service: new TaskService({
        browserEngine: new OfflineFixtureBrowserEngine(),
        modelAdapter: new FixtureModelAdapter(),
        permissions: new PermissionGateway(),
      }),
    });
    await host.start();
  });

  afterEach(async () => {
    await host.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  it.each(['end', 'timeout'])('settles SDK requests on socket %s', async (mode) => {
    const address = socketPath + '-sdk';
    const server = net.createServer((socket) => {
      socket.on('data', () => { if (mode === 'end') socket.end(); });
    });
    server.listen(address);
    await once(server, 'listening');
    try {
      const sdk = new IntraIpcClient({ socketPath: address, agentId: 'client', requestTimeoutMs: 250 });
      await expect(sdk.pairing.request({ waitTimeoutMs: 100 })).rejects.toThrow(
        mode === 'end' ? /connection closed/ : /timed out/,
      );
    } finally {
      server.close();
      await once(server, 'close');
    }
  });

  it('retires abandoned first reads but preserves requests after the ID was returned', async () => {
    const token = 'test-only-read-token';
    host.broker.restorePairedClient({ clientId: 'reader', label: 'reader', token });
    const sendAndDisconnect = async (method: string, params: object, ready: () => void) => {
      const socket = net.createConnection(socketPath);
      await once(socket, 'connect');
      socket.write(JSON.stringify({ id: 'test', method, params, authToken: token }) + '\n');
      try { await vi.waitFor(ready); } finally { socket.destroy(); }
    };
    await sendAndDisconnect('delivery.requestRead', { purpose: 'blocked', waitTimeoutMs: 2000 }, () =>
      expect(host.broker.listActiveRequests()[0]?.status).toBe('waiting_user'));
    await vi.waitFor(() => expect(host.broker.listActiveRequests()[0]?.status).toBe('cancelled'));
    const sdk = new IntraIpcClient({ socketPath, agentId: 'reader', authToken: token });
    const { requestId } = await sdk.delivery.requestRead({ purpose: 'poll', waitTimeoutMs: 0 });
    await sendAndDisconnect('delivery.getStatus', { requestId, waitTimeoutMs: 300 }, () =>
      expect(host.broker.getFunnelMetrics().counters.readRequestsTotal).toBe(2));
    expect((await sdk.delivery.getStatus(requestId)).status).toBe('waiting_user');
    expect((await sdk.delivery.cancel(requestId)).status).toBe('cancelled');
  });

  it('cancels a blocking read when the CLI exits before receiving its request ID', async () => {
    const token = 'local-read-test';
    host.broker.restorePairedClient({ clientId: 'qa-cli', label: 'QA CLI', token });
    const child = spawn(process.execPath, [
      '--experimental-strip-types', cli, 'read', '--purpose', 'abandoned', '--wait', '3000',
    ], { cwd: dir, env: {
      HOME: dir, PATH: process.env.PATH, INTRA_AGENT_TOKEN: token, INTRA_SOCKET_PATH: socketPath,
    } });
    const closed = once(child, 'close');
    try {
      await vi.waitFor(() => expect(host.broker.listActiveRequests()[0]?.status).toBe('waiting_user'));
    } finally {
      child.kill();
      await closed;
    }
    await vi.waitFor(() => expect(host.broker.listActiveRequests()[0]?.status).toBe('cancelled'));
    const sdk = new IntraIpcClient({ socketPath, agentId: 'qa-cli', authToken: token });
    const next = await sdk.delivery.requestRead({ purpose: 'abandoned', waitTimeoutMs: 0 });
    expect(host.broker.listActiveRequests().filter((r) => r.status === 'waiting_user'))
      .toMatchObject([{ requestId: next.requestId }]);
    await sdk.delivery.cancel(next.requestId);
  });

  function pair() {
    const child = spawn(process.execPath, [
      '--experimental-strip-types', cli, 'pair', '--socket', socketPath, '--config', config,
    ], { cwd: dir, env: { HOME: dir, PATH: process.env.PATH } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const done = once(child, 'close').then(([code]) => ({ code, stdout, stderr }));
    return { child, done };
  }

  async function waitForRequest() {
    await vi.waitFor(() => expect(host.broker.listPendingPairings()).toHaveLength(1));
    return host.broker.listPendingPairings()[0]!.pairingId;
  }

  it('activates the configured token only after successful install and preserves existing servers', async () => {
    writeFileSync(config, '{"mcpServers":{"existing":{"command":"example"}}}');
    const { done } = pair();
    const decision = host.broker.confirmPairing(await waitForRequest(), true);
    expect(decision.approved).toBe(false);
    expect(host.broker.exportPairedClientsForKeychain()).toHaveLength(0);
    const installed = await decision.pendingInstall;
    expect(installed?.approved).toBe(true);
    expect((await done).code).toBe(0);
    const servers = JSON.parse(readFileSync(config, 'utf8')).mcpServers;
    expect(servers.existing.command).toBe('example');
    expect(host.broker.authenticateToken(servers.intra.env.INTRA_AGENT_TOKEN).id).toBe(installed?.clientId);
    if (process.platform !== 'win32') expect(statSync(config).mode & 0o777).toBe(0o600);
  });

  it.each([false, true])('refreshes tools over stdio with browser_actions=%s and after revocation', async (actions) => {
    const { done } = pair();
    const decision = host.broker.confirmPairing(await waitForRequest(), true, undefined, {
      scopes: actions ? ['read_airlock', 'browser_actions'] : ['read_airlock'],
    });
    const installed = await decision.pendingInstall;
    expect((await done).code).toBe(0);
    const entry = JSON.parse(readFileSync(config, 'utf8')).mcpServers.intra;
    const mcp = spawn(process.execPath, entry.args, {
      cwd: dir,
      env: { HOME: dir, PATH: process.env.PATH, ...entry.env },
    });
    const closed = once(mcp, 'close');
    const lines = createInterface({ input: mcp.stdout });
    let id = 0;
    const rpc = async (method: string, params = {}) => {
      const response = once(lines, 'line');
      mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
      const [line] = await response;
      expect(line).not.toContain('intra_pair_');
      return JSON.parse(line).result;
    };
    try {
      await rpc('initialize');
      const listing = await rpc('tools/list');
      expect(listing.tools).toHaveLength(actions ? 10 : 5);
      const capabilities = await sendRawUnixSocketRpc(socketPath, JSON.stringify({
        id: 'capabilities', method: 'pairing.getCapabilities', authToken: entry.env.INTRA_AGENT_TOKEN,
      }));
      expect(JSON.parse(capabilities)).toEqual({
        id: 'capabilities', ok: true, result: { browserActions: actions, pageContent: false },
      });
      expect(host.broker.revokePairedClient(installed!.clientId!)).toBe(true);
      expect((await rpc('tools/list')).tools).toHaveLength(5);
      const denied = await rpc('tools/call', { name: 'intra_request_read', arguments: { purpose: 'test' } });
      expect(denied.isError).toBe(true);
      expect(JSON.parse(denied.content[0].text).error).toBe('PERMISSION_DENIED');
    } finally {
      mcp.stdin.end();
      await closed;
    }
  });

  it('rejects a failed install without granting access or corrupting the existing file', async () => {
    const invalid = 'invalid-config-data';
    writeFileSync(config, invalid);
    const { done } = pair();
    const id = await waitForRequest();
    const decision = host.broker.confirmPairing(id, true);
    const result = await done;
    expect(result.code).toBe(1);
    expect(result.stdout).not.toContain('Paired successfully');
    expect(result.stderr).not.toContain(invalid);
    expect(await decision.pendingInstall).toEqual({ approved: false });
    expect(host.broker.getPairingStatus(id).status).toBe('rejected');
    expect(host.broker.exportPairedClientsForKeychain()).toHaveLength(0);
    expect(readFileSync(config, 'utf8')).toBe(invalid);
  });

  it('does not pair when the config directory cannot be created', async () => {
    const occupied = path.join(dir, 'occupied');
    writeFileSync(occupied, 'existing file');
    config = path.join(occupied, 'client.json');
    const { done } = pair();
    const decision = host.broker.confirmPairing(await waitForRequest(), true);
    expect((await done).code).toBe(1);
    expect(await decision.pendingInstall).toEqual({ approved: false });
    expect(host.broker.listPairedClients()).toHaveLength(0);
    expect(readFileSync(occupied, 'utf8')).toBe('existing file');
  });

  it('continues to install on older hosts with a single pairing response', async () => {
    await host.stop();
    const legacy = net.createServer((socket) => {
      socket.once('data', (data) => {
        const { id, params } = JSON.parse(String(data));
        expect(params.waitTimeoutMs).toBe(45_000);
        socket.end(JSON.stringify({
          id, ok: true, result: { status: 'paired', clientId: 'legacy', authToken: 'test-token' },
        }) + '\n');
      });
    });
    legacy.listen(socketPath);
    await once(legacy, 'listening');
    try {
      expect((await pair().done).code).toBe(0);
      const servers = JSON.parse(readFileSync(config, 'utf8')).mcpServers;
      expect(servers.intra.env.INTRA_AGENT_TOKEN).toBe('test-token');
    } finally {
      await new Promise<void>((resolve) => legacy.close(() => resolve()));
    }
  });

  it('withdraws an abandoned request before a late decision', async () => {
    const { child, done } = pair();
    const id = await waitForRequest();
    child.kill();
    await done;
    await vi.waitFor(() => expect(host.broker.listPendingPairings()).toHaveLength(0));
    expect(host.broker.confirmPairing(id, true).approved).toBe(false);
    expect(host.broker.listPairedClients()).toHaveLength(0);
  });

  it('expires a blocking request but preserves the separate wait=0 polling flow', async () => {
    const request = (waitTimeoutMs: number) => sendRawUnixSocketRpc(socketPath, JSON.stringify({
      id: 'pair', method: 'pairing.request', params: { waitTimeoutMs },
    }));
    const expired = JSON.parse(await request(30)).result;
    expect(expired).toMatchObject({ status: 'rejected', reason: 'timeout' });
    expect(host.broker.confirmPairing(expired.pairingId, true).approved).toBe(false);
    const polling = JSON.parse(await request(0)).result;
    expect(host.broker.confirmPairing(polling.pairingId, true).approved).toBe(true);
    expect(host.broker.getPairingStatus(polling.pairingId).authToken).toBeTruthy();
    expect(host.broker.getPairingStatus(polling.pairingId).authToken).toBeUndefined();
  });

  it('discards a provisional token if its socket disconnects without confirming installation', async () => {
    const socket = net.createConnection(socketPath);
    const response = once(socket, 'data');
    socket.write(JSON.stringify({
      id: 'pair', method: 'pairing.request', params: { waitTimeoutMs: 2000, confirmInstall: true },
    }) + '\n');
    const id = await waitForRequest();
    const decision = host.broker.confirmPairing(id, true);
    const provisional = JSON.parse(String((await response)[0])).result;
    socket.destroy();
    expect(provisional.status).toBe('install_required');
    expect(await decision.pendingInstall).toEqual({ approved: false });
    expect(host.broker.listPairedClients()).toHaveLength(0);
    expect(host.broker.getPairingStatus(id).authToken).toBeUndefined();
  });
});
