import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { OfflineFixtureBrowserEngine } from '@intra/browser-engine';
import { installMcpConfig, IntraMcpServer } from '@intra/mcp';
import { FixtureModelAdapter } from '@intra/models';
import { PermissionGateway } from '@intra/permissions';
import { LocalIpcServer, TaskService } from '@intra/runtime';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(__dirname, '../../../benchmarks/fixtures');

describe('Converged 5-Tool @intra/mcp Protocol & Long-Poll Handshake', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('completes long-polled intra_request_read -> human 3.3 preview approval -> intra_get_result single-use loop with 0 internal LLM calls', async () => {
    const browserEngine = new OfflineFixtureBrowserEngine();
    browserEngine.registerPage({
      sourceId: 'tab_internal_err',
      url: 'https://monitor.corp.internal/errors#record=E-1842',
      html: readFileSync(path.join(fixturesDir, 'internal_error_console.html'), 'utf8'),
      documentVersion: 'doc_v1',
    });

    const permissions = new PermissionGateway();
    const modelAdapter = new FixtureModelAdapter();
    const service = new TaskService({ permissions, browserEngine, modelAdapter });
    const ipcServer = new LocalIpcServer({
      socketPath: '/tmp/intra-mcp-test.sock',
      service,
      requireAuthToken: true,
    });

    // User confirms pairing in Intra UI
    const pairReq = await ipcServer.broker.requestPairing({ clientLabel: 'Claude Code' });
    const pairDone = ipcServer.broker.confirmPairing(pairReq.pairingId, true);
    expect(pairDone.approved).toBe(true);

    const mcp = new IntraMcpServer({
      sendRawLine: (line) => ipcServer.handleRawJsonLine(line),
      authToken: pairDone.token,
      agentLabel: 'Claude Code',
    });

    // Launch long-polling `intra_request_read` (waits up to 2s while human reviews & clicks "仅允许本次")
    const readPromise = mcp.handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 'req-long-poll',
      method: 'tools/call',
      params: {
        name: 'intra_request_read',
        arguments: {
          purpose: '结合报错记录与本地代码排查支付超时',
          waitTimeoutMs: 2000,
        },
      },
    });

    // Human previews & clicks "仅允许本次" 20ms later
    await new Promise((r) => setTimeout(r, 20));
    const active = ipcServer.broker.listActiveRequests()[0]!;
    const preview = await ipcServer.broker.prepareCandidatePreview(
      active.requestId,
      'tab_internal_err',
    );
    const lock = await ipcServer.broker.approveOnce(active.requestId, preview.previewHash);
    expect(lock.ok).toBe(true);

    // Long-polled `intra_request_read` resolves immediately with `approved_ready`!
    const readResp = await readPromise;
    const readStatus = JSON.parse(
      (readResp?.result as { content: Array<{ text: string }> }).content[0]!.text,
    ) as { requestId: string; status: string };
    expect(readStatus.status).toBe('approved_ready');

    // Agent consumes single-use result
    const resultResp = await mcp.handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 'get-res-1',
      method: 'tools/call',
      params: {
        name: 'intra_get_result',
        arguments: { requestId: readStatus.requestId },
      },
    });
    const payload = JSON.parse(
      (resultResp?.result as { content: Array<{ text: string }> }).content[0]!.text,
    ) as {
      source: string;
      evidenceId: string;
      fields: Record<string, string>;
    };
    expect(payload.source).toBe('内部监控 / 支付服务 / 记录 E-1842');
    expect(payload.evidenceId).toBe('E1');
    expect(payload.fields['发布版本']).toBe('pay-api 2.8.4');
    expect(modelAdapter.callCount).toBe(0);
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
  });
});
