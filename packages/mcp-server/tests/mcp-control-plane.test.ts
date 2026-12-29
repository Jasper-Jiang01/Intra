import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OfflineFixtureBrowserEngine } from '@intra/browser-engine';
import {
  buildMcpServerConfigEntry,
  discoverIntraSocketPath,
  installMcpConfig,
  IntraMcpServer,
  renderCliHelp,
  runIntraCliCommand,
  sendRawUnixSocketRpc,
} from '@intra/mcp';
import { FixtureModelAdapter } from '@intra/models';
import { PermissionGateway } from '@intra/permissions';
import { LocalIpcServer, TaskService } from '@intra/runtime';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(__dirname, '../../../benchmarks/fixtures');

async function createPairedFixture() {
  const browserEngine = new OfflineFixtureBrowserEngine();
  browserEngine.registerPage({
    sourceId: 'tab_internal_err',
    url: 'https://monitor.corp.internal/errors#record=E-1842',
    html: readFileSync(path.join(fixturesDir, 'internal_error_console.html'), 'utf8'),
    documentVersion: 'doc_v1',
  });
  const modelAdapter = new FixtureModelAdapter();
  const service = new TaskService({ permissions: new PermissionGateway(), browserEngine, modelAdapter });
  const ipcServer = new LocalIpcServer({
    socketPath: '/tmp/intra-mcp-test.sock',
    service,
    requireAuthToken: true,
  });
  const { broker } = ipcServer;
  const pairReq = await broker.requestPairing({ clientLabel: 'Claude Code' });
  const pairDone = broker.confirmPairing(pairReq.pairingId, true);
  expect(pairDone.approved).toBe(true);

  const mcp = new IntraMcpServer({
    sendRawLine: (line) => ipcServer.handleRawJsonLine(line),
    authToken: pairDone.token,
    agentLabel: 'Claude Code',
  });
  let id = 0;
  async function call(name: string, args: Record<string, unknown>) {
    const response = await mcp.handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: ++id,
      method: 'tools/call',
      params: { name, arguments: args },
    });
    expect(response?.error).toBeUndefined();
    const result = response?.result as { content: Array<{ text: string }>; isError?: boolean };
    return {
      isError: result.isError ?? false,
      data: JSON.parse(result.content[0]!.text) as Record<string, unknown>,
    };
  }
  return { broker, browserEngine, modelAdapter, call };
}

describe('Converged 5-Tool @intra/mcp Protocol & Long-Poll Handshake', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('publishes all four boolean behavior hints for exactly five tools via tools/list', async () => {
    const response = await new IntraMcpServer({}).handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 'list',
      method: 'tools/list',
    });
    const { tools } = response?.result as { tools: Array<{ name: string; annotations: unknown }> };
    expect(tools).toHaveLength(5);
    expect(Object.fromEntries(tools.map(({ name, annotations }) => [name, annotations]))).toEqual({
      intra_request_read: {
        readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true,
      },
      intra_get_status: {
        readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false,
      },
      intra_get_result: {
        readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false,
      },
      intra_cancel_request: {
        readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false,
      },
      intra_locate_evidence: {
        readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true,
      },
    });
  });

  it('long-polls for approval, consumes the snapshot once and focuses only fresh evidence', async () => {
    const { broker, browserEngine, modelAdapter, call } = await createPairedFixture();
    const readPromise = call('intra_request_read', {
      purpose: '结合报错记录与本地代码排查支付超时',
      waitTimeoutMs: 2000,
    });

    await vi.waitFor(() => expect(broker.listActiveRequests()).toHaveLength(1));
    const { requestId } = broker.listActiveRequests()[0]!;
    const preview = await broker.prepareCandidatePreview(requestId, 'tab_internal_err');
    const lock = await broker.approveOnce(requestId, preview.previewHash);
    expect(lock.ok).toBe(true);
    expect(await readPromise).toMatchObject({
      isError: false,
      data: { requestId, status: 'approved_ready' },
    });

    const ready = { isError: false, data: { requestId, status: 'approved_ready' } };
    expect(await call('intra_get_status', { requestId })).toEqual(ready);
    expect(await call('intra_get_status', { requestId })).toEqual(ready);
    const result = await call('intra_get_result', { requestId });
    expect(result).toMatchObject({
      isError: false,
      data: {
        source: '内部监控 / 支付服务 / 记录 E-1842',
        evidenceId: expect.stringMatching(/^E1-[A-Za-z0-9_-]{16}$/),
        fields: { '发布版本': 'pay-api 2.8.4' },
      },
    });
    expect(await call('intra_get_status', { requestId })).toEqual({
      isError: false, data: { requestId, status: 'consumed' },
    });
    expect(await call('intra_get_result', { requestId })).toMatchObject({
      isError: true, data: { error: 'PERMISSION_DENIED' },
    });

    expect(result.data.evidenceId).toBe(preview.payload?.evidenceId);
    const evidence = { evidenceId: result.data.evidenceId };
    expect(await call('intra_locate_evidence', evidence)).toMatchObject({
      isError: false, data: { located: true, stale: false },
    });
    expect(browserEngine.focusedHistory).toMatchObject([{ sourceId: 'tab_internal_err' }]);
    browserEngine.updatePage('tab_internal_err', '<html>Record unavailable</html>', 'doc_v2');
    expect(await call('intra_locate_evidence', evidence)).toMatchObject({
      isError: false, data: { located: false, stale: true },
    });
    expect(browserEngine.focusedHistory).toHaveLength(1);
    expect(modelAdapter.callCount).toBe(0);
  });

  it('creates distinct requests and cancels only the selected single-use snapshot', async () => {
    const { broker, call } = await createPairedFixture();
    const args = { purpose: '排查支付超时', waitTimeoutMs: 0 };
    const first = await call('intra_request_read', args);
    const second = await call('intra_request_read', args);
    const { requestId } = first.data;
    if (typeof requestId !== 'string') throw new Error('Expected a request ID');
    expect(requestId).not.toBe(second.data.requestId);
    const preview = await broker.prepareCandidatePreview(requestId, 'tab_internal_err');
    expect((await broker.approveOnce(requestId, preview.previewHash)).ok).toBe(true);
    const cancelled = { isError: false, data: { requestId, status: 'cancelled' } };
    expect(await call('intra_cancel_request', { requestId })).toEqual(cancelled);
    expect(await call('intra_cancel_request', { requestId })).toEqual(cancelled);
    expect(broker.hasInMemoryPayload(requestId)).toBe(false);
    expect(broker.getFunnelMetrics().counters.cancelledCount).toBe(1);
    expect(broker.listDeliveryAudits().filter((row) => row.decision === 'cancelled')).toHaveLength(1);
    expect(await call('intra_get_status', { requestId })).toEqual(cancelled);
    expect(await call('intra_get_result', { requestId })).toMatchObject({
      isError: true, data: { error: 'PERMISSION_DENIED' },
    });
    expect(await call('intra_get_status', { requestId: second.data.requestId })).toEqual({
      isError: false,
      data: { requestId: second.data.requestId, status: 'waiting_user', handoffReason: 'awaiting_approval' },
    });
  });

  it('merges paired MCP config into Claude Code and Cursor config files without clobbering existing servers', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'intra-mcp-cfg-'));
    tempDirs.push(tmpDir);
    const claudeCfg = path.join(tmpDir, '.claude.json');
    mkdirSync(path.dirname(claudeCfg), { recursive: true });
    writeFileSync(
      claudeCfg,
      JSON.stringify({ mcpServers: { github: { command: 'npx', args: ['gh-mcp'] } } }),
      'utf8',
    );

    installMcpConfig({
      target: 'claude',
      configFilePath: claudeCfg,
      cliScriptPath: '/Users/dev/intra/packages/mcp-server/src/cli.ts',
      socketPath: '/Users/dev/Library/Application Support/Intra/intra-runtime.sock',
      authToken: 'intra_pair_verified_token',
    });

    const merged = JSON.parse(readFileSync(claudeCfg, 'utf8')) as {
      mcpServers: Record<string, { env?: Record<string, string> }>;
    };
    expect(merged.mcpServers['github']).toBeDefined();
    expect(merged.mcpServers['intra']?.env?.['INTRA_AGENT_TOKEN']).toBe(
      'intra_pair_verified_token',
    );

    const agyCfg = path.join(tmpDir, 'mcp_config.json');
    writeFileSync(
      agyCfg,
      JSON.stringify({ mcpServers: { existing: { command: 'node', args: ['x.js'] } } }),
      'utf8',
    );
    installMcpConfig({
      target: 'antigravity',
      configFilePath: agyCfg,
      cliScriptPath: '/Users/dev/intra/packages/mcp-server/dist/cli.js',
      socketPath: '/Users/dev/Library/Application Support/@intra/browser/intra-runtime.sock',
      authToken: 'intra_pair_agy_token',
    });
    const mergedAgy = JSON.parse(readFileSync(agyCfg, 'utf8')) as {
      mcpServers: Record<string, { env?: Record<string, string> }>;
    };
    expect(mergedAgy.mcpServers['existing']).toBeDefined();
    expect(mergedAgy.mcpServers['intra']?.env?.['INTRA_AGENT_TOKEN']).toBe('intra_pair_agy_token');
    expect(mergedAgy.mcpServers['intra']?.env?.['INTRA_AGENT_LABEL']).toBe('Antigravity');
  });

  it('omits --experimental-strip-types for compiled .js CLI entrypoints and retains it for .ts dev paths', () => {
    const jsEntry = buildMcpServerConfigEntry({
      cliScriptPath: '/Applications/Intra.app/Contents/Resources/mcp-server/dist/cli.js',
      socketPath: '/tmp/intra.sock',
      authToken: 'intra_pair_tok_1',
      agentLabel: 'Claude Code',
    });
    expect(jsEntry.command).toBe('node');
    expect(jsEntry.args).toEqual([
      '/Applications/Intra.app/Contents/Resources/mcp-server/dist/cli.js',
    ]);

    const tsEntry = buildMcpServerConfigEntry({
      cliScriptPath: '/Users/dev/intra/packages/mcp-server/src/cli.ts',
      socketPath: '/tmp/intra.sock',
      authToken: 'intra_pair_tok_2',
      agentLabel: 'Cursor',
    });
    expect(tsEntry.args).toEqual([
      '--experimental-strip-types',
      '/Users/dev/intra/packages/mcp-server/src/cli.ts',
    ]);
  });

  it('shows only baseline tools without a token or a positive capability response', async () => {
    const legacy = async () => JSON.stringify({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    const invalid = async () => JSON.stringify({ ok: true, result: { browserActions: 'true' } });
    const offline = async () => { throw new Error('offline'); };
    const noToken = new IntraMcpServer({});
    for (const mcp of [
      noToken,
      ...[legacy, invalid, offline].map((sendRawLine) =>
        new IntraMcpServer({ authToken: 'local-fixture', sendRawLine }),
      ),
    ]) {
      const response = await mcp.handleJsonRpcMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      const tools = (response?.result as { tools: Array<{ name: string }> }).tools;
      expect(tools).toHaveLength(5);
      expect(tools.map((tool) => tool.name)).not.toContain('intra_observe_page');
    }
  });

  it('clearly separates default read_airlock (5) and opt-in browser_actions (5) in CLI help', () => {
    const help = renderCliHelp();
    expect(help).not.toContain('Converged read-only MCP tools (10)');
    expect(help).toContain('Default read_airlock tools (5, read-only):');
    expect(help).toContain('Opt-in browser_actions tools (5, requires explicit scope):');
    expect(help).toContain('intra_request_read');
    expect(help).toContain('intra_navigate');
    expect(help).toContain('read --purpose');
    expect(help).toContain('observe [--tab');
  });

  it('runs controlled zero-trust intra CLI commands with strict pairing, single-use burn, locate, cancel, and scope checks', async () => {
    const browserEngine = new OfflineFixtureBrowserEngine();
    browserEngine.registerPage({
      sourceId: 'tab_cli_err',
      url: 'https://monitor.corp.internal/errors#record=E-1842',
      html: readFileSync(path.join(fixturesDir, 'internal_error_console.html'), 'utf8'),
      documentVersion: 'doc_v1',
    });

    const permissions = new PermissionGateway();
    const service = new TaskService({
      permissions,
      browserEngine,
      modelAdapter: new FixtureModelAdapter(),
    });
    const ipcServer = new LocalIpcServer({
      socketPath: '/tmp/intra-cli-test.sock',
      service,
      requireAuthToken: true,
    });
    const sendRawLine = (line: string) => ipcServer.handleRawJsonLine(line);

    // 1. Fails closed without pairing token
    const unauthRes = await runIntraCliCommand(['read', '--purpose', 'unauth probe'], {
      env: {},
      sendRawLine,
    });
    expect(unauthRes.exitCode).toBe(1);
    expect(unauthRes.stderr).toContain('Missing pairing token');

    // 2. Default read_airlock paired client: read -> approve -> auto consume-and-burn -> replay rejected
    const pairRead = await ipcServer.broker.requestPairing({ clientLabel: 'CLI ReadOnly' });
    const confirmedRead = ipcServer.broker.confirmPairing(pairRead.pairingId, true);
    expect(confirmedRead.token).toBeTruthy();

    const readPromise = runIntraCliCommand(
      ['read', '--purpose', 'CLI 排查支付超时', '--wait', '2000'],
      {
        env: { INTRA_AGENT_TOKEN: confirmedRead.token },
        sendRawLine,
      },
    );

    await new Promise((r) => setTimeout(r, 20));
    const waiting = ipcServer.broker.listActiveRequests()[0]!;
    const preview = await ipcServer.broker.prepareCandidatePreview(
      waiting.requestId,
      'tab_cli_err',
    );
    const lock = await ipcServer.broker.approveOnce(waiting.requestId, preview.previewHash);
    expect(lock.ok).toBe(true);

    const readRes = await readPromise;
    expect(readRes.exitCode).toBe(0);
    const payload = JSON.parse(readRes.stdout) as {
      source: string;
      evidenceId: string;
      fields: Record<string, string>;
    };
    expect(payload.source).toBe('内部监控 / 支付服务 / 记录 E-1842');
    expect(payload.evidenceId).toBe(preview.payload?.evidenceId);

    // Replay must be rejected because snapshot was burned on consume
    const replayRes = await runIntraCliCommand(['result', '--request', waiting.requestId], {
      env: { INTRA_AGENT_TOKEN: confirmedRead.token },
      sendRawLine,
    });
    expect(replayRes.exitCode).toBe(1);

    // 3. Locate evidence works via CLI
    const locateRes = await runIntraCliCommand(['locate', '--evidence', payload.evidenceId], {
      env: { INTRA_AGENT_TOKEN: confirmedRead.token },
      sendRawLine,
    });
    expect(locateRes.exitCode).toBe(0);
    expect(JSON.parse(locateRes.stdout)).toMatchObject({ located: true, stale: false });

    // 4. Cancel works for pending request
    const noConsumeRes = await runIntraCliCommand(
      ['read', '--purpose', 'cancel test', '--wait', '0', '--no-consume'],
      {
        env: { INTRA_AGENT_TOKEN: confirmedRead.token },
        sendRawLine,
      },
    );
    expect(noConsumeRes.exitCode).toBe(0);
    const pendingReq = JSON.parse(noConsumeRes.stdout) as { requestId: string; status: string };
    expect(pendingReq.status).toBe('waiting_user');

    const cancelRes = await runIntraCliCommand(['cancel', '--request', pendingReq.requestId], {
      env: { INTRA_AGENT_TOKEN: confirmedRead.token },
      sendRawLine,
    });
    expect(cancelRes.exitCode).toBe(0);

    // 5. observe is denied for default read_airlock scope, allowed only with opt-in browser_actions
    const deniedObserve = await runIntraCliCommand(['observe'], {
      env: { INTRA_AGENT_TOKEN: confirmedRead.token },
      sendRawLine,
    });
    expect(deniedObserve.exitCode).toBe(1);
    expect(deniedObserve.stderr).toContain('SCOPE_DENIED');

    const pairActions = await ipcServer.broker.requestPairing({ clientLabel: 'CLI Actions' });
    const confirmedActions = ipcServer.broker.confirmPairing(
      pairActions.pairingId,
      true,
      'CLI Actions',
      { scopes: ['read_airlock', 'browser_actions'] },
    );
    expect(ipcServer.broker.assignClientTab(confirmedActions.clientId!, 'tab_cli_err')).toBe(true);
    const allowedObserve = await runIntraCliCommand(['observe', '--tab', 'tab_cli_err'], {
      env: { INTRA_AGENT_TOKEN: confirmedActions.token },
      sendRawLine,
    });
    expect(allowedObserve.exitCode).toBe(0);
    expect(JSON.parse(allowedObserve.stdout)).toHaveProperty('stateFingerprint');
  });

  it('rejects immediately instead of hanging when the Unix socket closes without a response', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'intra-sock-close-'));
    tempDirs.push(tmpDir);
    const sockPath = path.join(tmpDir, 'closing.sock');
    const server = net.createServer((socket) => {
      socket.on('data', () => socket.end());
    });
    await new Promise<void>((resolve) => server.listen(sockPath, resolve));
    try {
      await sendRawUnixSocketRpc(sockPath, '{"id":"1"}\n', 2000);
      throw new Error('Expected sendRawUnixSocketRpc to reject');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('EPERM')) {
        // Sandboxed CI runners may block AF_UNIX connect()
        return;
      }
      expect(msg).toMatch(/closed before returning a response/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('discovers per-user Windows Named Pipe on win32 and respects INTRA_SOCKET_PATH override', () => {
    expect(discoverIntraSocketPath({ USERNAME: 'Alice.Dev@Corp' }, 'win32')).toBe(
      '\\\\.\\pipe\\intra-runtime-Alice_Dev_Corp',
    );
    expect(
      discoverIntraSocketPath(
        { USERNAME: 'Alice', INTRA_SOCKET_PATH: '\\\\.\\pipe\\custom-intra' },
        'win32',
      ),
    ).toBe('\\\\.\\pipe\\custom-intra');
    expect(
      discoverIntraSocketPath({ INTRA_SOCKET_PATH: '/tmp/custom-intra.sock' }, 'darwin'),
    ).toBe('/tmp/custom-intra.sock');
  });
});
