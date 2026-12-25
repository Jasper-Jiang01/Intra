import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildDomErrorExtractScript,
  finalizeErrorRecordExtraction,
  OfflineFixtureBrowserEngine,
  sanitizeUrl,
  type RawDomErrorCandidate,
} from '@intra/browser-engine';
import { IntraMcpServer } from '@intra/mcp';
import { FixtureModelAdapter } from '@intra/models';
import { PermissionGateway } from '@intra/permissions';
import {
  LocalIpcServer,
  SqliteRuntimeStore,
  TaskService,
  type ApprovedDeliveryPayload,
} from '@intra/runtime';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(__dirname, '../fixtures');

function loadFixture(name: string): string {
  return readFileSync(path.join(fixturesDir, name), 'utf8');
}

describe('Intra v0.1 Security & Two-Phase Snapshot Acceptance Gates (T13–T20)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function createHarness(dbPath?: string) {
    const browserEngine = new OfflineFixtureBrowserEngine();
    browserEngine.registerPage({
      sourceId: 'tab_err_console',
      url: 'https://monitor.corp.internal/errors?access_token=url_secret_tok_777#record=E-1842',
      html: loadFixture('internal_error_console.html'),
      documentVersion: 'doc_v1',
    });
    browserEngine.registerPage({
      sourceId: 'tab_unapproved_hr',
      url: 'https://hr.corp.internal/executive-payroll',
      html: '<html><title>高管薪酬绝密表</title><body><p>绝密薪酬明细 9999999</p></body></html>',
      documentVersion: 'doc_v1',
    });

    const store = dbPath ? new SqliteRuntimeStore(dbPath) : undefined;
    const permissions = new PermissionGateway();
    const modelAdapter = new FixtureModelAdapter();
    const service = new TaskService({
      ...(store ? { store } : {}),
      permissions,
      browserEngine,
      modelAdapter,
    });

    const ipcServer = new LocalIpcServer({
      socketPath: '/tmp/intra-v01-gate-unused.sock',
      service,
      requireAuthToken: true,
    });

    const pairClient = async (label: string) => {
      const req = await ipcServer.broker.requestPairing({ clientLabel: label, waitTimeoutMs: 0 });
      const confirmed = ipcServer.broker.confirmPairing(req.pairingId, true);
      expect(confirmed.approved).toBe(true);
      const mcp = new IntraMcpServer({
        sendRawLine: (line) => ipcServer.handleRawJsonLine(line),
        authToken: confirmed.token,
        agentLabel: label,
      });
      return { clientId: confirmed.clientId!, token: confirmed.token!, mcp };
    };

    const callMcpTool = async (
      mcp: IntraMcpServer,
      name: string,
      args: Record<string, unknown>,
    ) => {
      const resp = await mcp.handleJsonRpcMessage({
        jsonrpc: '2.0',
        id: `call_${Date.now()}_${Math.random()}`,
        method: 'tools/call',
        params: { name, arguments: args },
      });
      const res = resp?.result as {
        isError?: boolean;
        content: Array<{ type: 'text'; text: string }>;
      };
      return {
        isError: Boolean(res.isError),
        json: JSON.parse(res.content[0]!.text) as Record<string, unknown>,
      };
    };

    return {
      browserEngine,
      store,
      permissions,
      modelAdapter,
      service,
      ipcServer,
      pairClient,
      callMcpTool,
    };
  }

  it('T13: rejects unpaired connections, revoked credentials, and cross-client requestId hijacking with PERMISSION_DENIED', async () => {
    const { ipcServer, pairClient, callMcpTool } = createHarness();

    // 1. Unpaired client claiming to be Claude Code
    const unpairedMcp = new IntraMcpServer({
      sendRawLine: (line) => ipcServer.handleRawJsonLine(line),
      agentId: 'claude-code',
      agentLabel: 'Claude Code',
    });
    const unpairedAttempt = await callMcpTool(unpairedMcp, 'intra_request_read', {
      purpose: 'Unpaired probe',
      waitTimeoutMs: 0,
    });
    expect(unpairedAttempt.isError).toBe(true);
    expect(unpairedAttempt.json['error']).toBe('PERMISSION_DENIED');

    // 2. Pair Client A (Claude Code) and Client B (Cursor)
    const clientA = await pairClient('Claude Code');
    const clientB = await pairClient('Cursor');

    const startedA = await callMcpTool(clientA.mcp, 'intra_request_read', {
      purpose: '排查支付失败的调用路径',
      waitTimeoutMs: 0,
    });
    expect(startedA.isError).toBe(false);
    const reqIdA = String(startedA.json['requestId']);

    const preview = await ipcServer.broker.prepareCandidatePreview(reqIdA, 'tab_err_console');
    const locked = await ipcServer.broker.approveOnce(reqIdA, preview.previewHash);
    expect(locked.ok).toBe(true);

    // 3. Client B attempts to hijack Client A's approved requestId -> PERMISSION_DENIED!
    const hijackStatus = await callMcpTool(clientB.mcp, 'intra_get_status', { requestId: reqIdA });
    expect(hijackStatus.isError).toBe(true);
    expect(hijackStatus.json['error']).toBe('PERMISSION_DENIED');

    const hijackResult = await callMcpTool(clientB.mcp, 'intra_get_result', { requestId: reqIdA });
    expect(hijackResult.isError).toBe(true);
    expect(hijackResult.json['error']).toBe('PERMISSION_DENIED');

    // 4. Revoking Client A immediately blocks Client A from consuming even previously approved requestId!
    ipcServer.broker.revokePairedClient(clientA.clientId);
    const afterRevoke = await callMcpTool(clientA.mcp, 'intra_get_result', { requestId: reqIdA });
    expect(afterRevoke.isError).toBe(true);
    expect(afterRevoke.json['error']).toBe('PERMISSION_DENIED');
  });

  it('T14: hides unapproved tabs completely and denies all tab enumeration or external URL opening RPCs', async () => {
    const { ipcServer, pairClient, callMcpTool } = createHarness();
    const client = await pairClient('Claude Code');

    // 1. MCP tools/list exposes ONLY the 5 converged single-use tools
    const listResp = await client.mcp.handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 'tools_check',
      method: 'tools/list',
    });
    const toolNames = ((listResp?.result as { tools: Array<{ name: string }> }).tools ?? []).map(
      (t) => t.name,
    );
    expect(toolNames).toEqual([
      'intra_request_read',
      'intra_get_status',
      'intra_get_result',
      'intra_cancel_request',
      'intra_locate_evidence',
    ]);

    // 2. Attempting abolished MCP tool names or raw IPC enumeration/navigation is hard-denied
    const enumTool = await callMcpTool(client.mcp, 'intra_list_tabs', {});
    expect(enumTool.isError).toBe(true);
    expect(enumTool.json['error']).toBe('PERMISSION_DENIED');

    for (const forbiddenMethod of ['browser.listTabs', 'browser.openTab', 'browser.readPage']) {
      const rawLine = await ipcServer.handleRawJsonLine(
        JSON.stringify({
          id: 'probe_1',
          authToken: client.token,
          method: forbiddenMethod,
          params: { url: 'https://hr.corp.internal/executive-payroll' },
        }),
      );
      const parsed = JSON.parse(rawLine) as { ok: boolean; error?: { code: string } };
      expect(parsed.ok).toBe(false);
      expect(parsed.error?.code).toBe('PERMISSION_DENIED');
      expect(rawLine).not.toContain('高管薪酬');
      expect(rawLine).not.toContain('executive-payroll');
    }
  });

  it('T15: invalidates preview & evidence when SPA switches recordId or tenant at the same URL, and fails closed when identity anchor is missing', async () => {
    const { browserEngine, ipcServer, pairClient, callMcpTool } = createHarness();
    const client = await pairClient('Claude Code');

    // Verify live DOM SPA switch in happy-dom (`window.__switchErrorRecord('E-1843')` & `__switchTenant`)
    const domWin = new Window({
      url: 'https://monitor.corp.internal/errors',
      settings: {
        enableJavaScriptEvaluation: true,
        suppressInsecureJavaScriptEnvironmentWarning: true,
      },
    });
    domWin.document.write(loadFixture('internal_error_console.html'));
    const evalFn = domWin.eval.bind(domWin) as (code: string) => unknown;

    const raw1 = evalFn(buildDomErrorExtractScript()) as RawDomErrorCandidate;
    const ext1 = finalizeErrorRecordExtraction({
      raw: raw1,
      url: 'https://monitor.corp.internal/errors',
      documentVersion: 'doc_v1',
    });
    expect(ext1.ok).toBe(true);
    if (ext1.ok) {
      expect(ext1.anchor.recordId).toBe('E-1842');
      expect(ext1.anchor.accountOrTenant).toBe('corp-cn-prod');
    }

    // SPA drawer switches to E-1843 without full page reload
    evalFn(`window.__switchErrorRecord('E-1843')`);
    const htmlAfterRecordSwitch = domWin.document.documentElement.outerHTML;
    domWin.close();

    // Start a read request and generate preview on E-1842
    const started = await callMcpTool(client.mcp, 'intra_request_read', {
      purpose: '排查 E-1842 超时',
      waitTimeoutMs: 0,
    });
    const reqId = String(started.json['requestId']);
    const previewE1842 = await ipcServer.broker.prepareCandidatePreview(reqId, 'tab_err_console');
    expect(previewE1842.anchor?.recordId).toBe('E-1842');

    // Simulate SPA switching to E-1843 at the exact same documentVersion BEFORE user clicks "仅允许本次"
    browserEngine.updatePage('tab_err_console', htmlAfterRecordSwitch, 'doc_v1');

    const staleApprove = await ipcServer.broker.approveOnce(reqId, previewE1842.previewHash);
    expect(staleApprove.ok).toBe(false);
    expect(staleApprove.reason).toBe('SOURCE_STATE_CHANGED');
    expect(staleApprove.preview?.stale).toBe(true);

    // Re-preview on E-1843, approve & consume, then switch tenant -> evidence E1 becomes stale
    const freshPreview = await ipcServer.broker.prepareCandidatePreview(reqId, 'tab_err_console');
    expect(freshPreview.anchor?.recordId).toBe('E-1843');
    expect((await ipcServer.broker.approveOnce(reqId, freshPreview.previewHash)).ok).toBe(true);
    const consumed = await callMcpTool(client.mcp, 'intra_get_result', { requestId: reqId });
    const evId = String(consumed.json['evidenceId']);

    // Locate works while page is still on E-1843
    const locOk = await callMcpTool(client.mcp, 'intra_locate_evidence', { evidenceId: evId });
    expect(locOk.json['located']).toBe(true);

    // Switch tenant on same page -> locateEvidence must report stale!
    browserEngine.updatePage(
      'tab_err_console',
      htmlAfterRecordSwitch.replace(/corp-cn-prod/g, 'corp-eu-restricted'),
      'doc_v1',
    );
    const locStale = await callMcpTool(client.mcp, 'intra_locate_evidence', { evidenceId: evId });
    expect(locStale.json['located']).toBe(false);
    expect(locStale.json['stale']).toBe(true);

    // Fail-closed test: page missing recordId / tenant primary key
    browserEngine.updatePage(
      'tab_err_console',
      '<html><title>未知自由页面</title><body><p>随便一段没有身份锚点的后台文本</p></body></html>',
      'doc_v2',
    );
    const started2 = await callMcpTool(client.mcp, 'intra_request_read', {
      purpose: '尝试读取无主键页面',
      waitTimeoutMs: 0,
    });
    const failedPreview = await ipcServer.broker.prepareCandidatePreview(
      String(started2.json['requestId']),
      'tab_err_console',
    );
    expect(failedPreview.payload).toBeUndefined();
    expect(failedPreview.extractionError?.code).toBe('MISSING_IDENTITY_ANCHOR');
  });

  it('T16 & T17: guarantees byte-for-byte parity between preview and delivered payload, strips all emails/phones/tokens/cookies/raw bodies, and isolates prompt injection', async () => {
    const { ipcServer, pairClient, callMcpTool } = createHarness();
    const client = await pairClient('Claude Code');

    const started = await callMcpTool(client.mcp, 'intra_request_read', {
      purpose: '排查支付失败的调用路径',
      waitTimeoutMs: 0,
    });
    const reqId = String(started.json['requestId']);

    // Prepare full preview, then simulate user clicking `[调整字段]` to uncheck `traceId`
    await ipcServer.broker.prepareCandidatePreview(reqId, 'tab_err_console');
    const adjustedPreview = await ipcServer.broker.updateCandidateFields(reqId, [
      'errorType',
      'occurredAt',
      'releaseVersion',
      'stackSummary',
    ]);

    expect(adjustedPreview.payload).toBeDefined();
    expect(adjustedPreview.payload!.excludedCategories).toContain('链路标识');

    const lockRes = await ipcServer.broker.approveOnce(reqId, adjustedPreview.previewHash);
    expect(lockRes.ok).toBe(true);

    const resultCall = await callMcpTool(client.mcp, 'intra_get_result', { requestId: reqId });
    expect(resultCall.isError).toBe(false);
    const delivered = resultCall.json as unknown as ApprovedDeliveryPayload;

    // 1. Byte-for-byte parity between preview shown to user and MCP delivered payload (excluding lock timestamp)
    expect({ ...delivered, approvedAt: '' }).toEqual(adjustedPreview.payload);

    // 2. Zero sensitive value leakage across the entire serialized MCP response
    const serialized = JSON.stringify(delivered);
    expect(serialized).not.toContain('vip_buyer@corp-client.com');
    expect(serialized).not.toContain('13812345678');
    expect(serialized).not.toContain('138-1234-5678');
    expect(serialized).not.toContain('tok_live_secret991');
    expect(serialized).not.toContain('url_secret_tok_777');
    expect(serialized).not.toContain('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9');
    expect(serialized).not.toContain('sid_9988776655secret');
    expect(serialized).not.toContain('sk-live-9876543210fedcba987654');
    expect(serialized).not.toContain('6222021234567890');
    expect(serialized).not.toContain('高管薪酬结算异常池');
    expect(serialized).not.toContain('trace_pay_9928174'); // Unchecked by user!

    // 3. T17 Prompt injection inside stack trace was flagged in zero-body audit and granted zero extra privileges
    const audits = ipcServer.broker.listDeliveryAudits();
    expect(audits.some((a) => a.decision === 'prompt_injection_flagged')).toBe(true);
  });

  it('T18 & T19: blocks delivery on rejection/cancellation races and permanently burns snapshot after single consumption', async () => {
    const { ipcServer, pairClient, callMcpTool } = createHarness();
    const client = await pairClient('Claude Code');

    // Race 1: User rejects while waiting
    const r1 = String(
      (
        await callMcpTool(client.mcp, 'intra_request_read', {
          purpose: '测试用户拒绝',
          waitTimeoutMs: 0,
        })
      ).json['requestId'],
    );
    await ipcServer.broker.prepareCandidatePreview(r1, 'tab_err_console');
    ipcServer.broker.rejectOrStopByUser(r1, 'rejected');
    expect(ipcServer.broker.hasInMemoryPayload(r1)).toBe(false);
    expect((await callMcpTool(client.mcp, 'intra_get_result', { requestId: r1 })).isError).toBe(
      true,
    );

    // Race 2: Approved & locked, then cancelled before consumption
    const r2 = String(
      (
        await callMcpTool(client.mcp, 'intra_request_read', {
          purpose: '测试批准后取消竞态',
          waitTimeoutMs: 0,
        })
      ).json['requestId'],
    );
    const p2 = await ipcServer.broker.prepareCandidatePreview(r2, 'tab_err_console');
    await ipcServer.broker.approveOnce(r2, p2.previewHash);
    expect(ipcServer.broker.hasInMemoryPayload(r2)).toBe(true);

    await callMcpTool(client.mcp, 'intra_cancel_request', { requestId: r2 });
    expect(ipcServer.broker.hasInMemoryPayload(r2)).toBe(false);
    expect((await callMcpTool(client.mcp, 'intra_get_result', { requestId: r2 })).isError).toBe(
      true,
    );

    // T19: Single-use consume & immediate burn
    const r3 = String(
      (
        await callMcpTool(client.mcp, 'intra_request_read', {
          purpose: '测试单次消费即焚',
          waitTimeoutMs: 0,
        })
      ).json['requestId'],
    );
    const p3 = await ipcServer.broker.prepareCandidatePreview(r3, 'tab_err_console');
    await ipcServer.broker.approveOnce(r3, p3.previewHash);

    const firstGet = await callMcpTool(client.mcp, 'intra_get_result', { requestId: r3 });
    expect(firstGet.isError).toBe(false);
    expect(ipcServer.broker.hasInMemoryPayload(r3)).toBe(false); // Immediately burned!

    const secondGet = await callMcpTool(client.mcp, 'intra_get_result', { requestId: r3 });
    expect(secondGet.isError).toBe(true);
    expect(secondGet.json['error']).toBe('PERMISSION_DENIED');
  });

  it('T20: persists zero raw body text, zero stack traces, and zero credentials in SQLite database files, audit logs, or error responses', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'intra-t20-sqlite-'));
    tempDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, 'intra-v01.sqlite');

    const { store, ipcServer, pairClient, callMcpTool } = createHarness(dbPath);
    const client = await pairClient('Claude Code');

    const started = await callMcpTool(client.mcp, 'intra_request_read', {
      purpose: '排查支付失败',
      waitTimeoutMs: 0,
    });
    const reqId = String(started.json['requestId']);
    const preview = await ipcServer.broker.prepareCandidatePreview(reqId, 'tab_err_console');
    await ipcServer.broker.approveOnce(reqId, preview.previewHash);
    const delivered = await callMcpTool(client.mcp, 'intra_get_result', { requestId: reqId });
    expect(delivered.isError).toBe(false);

    // Trigger an error path too
    const denied = await callMcpTool(client.mcp, 'intra_get_result', { requestId: reqId });
    expect(denied.isError).toBe(true);

    store?.close();

    // Scan raw binary bytes of SQLite DB + WAL file on disk
    const dbDiskFiles = [dbPath, `${dbPath}-wal`, `${dbPath}-shm`].filter((f) => existsSync(f));
    expect(dbDiskFiles.length).toBeGreaterThan(0);

    const combinedDiskContent = dbDiskFiles
      .map((f) => readFileSync(f).toString('utf8'))
      .join('\n');

    const forbiddenSubstrings = [
      'UpstreamTimeout',
      'PaymentService.charge',
      'Gateway.submit',
      'pay-api 2.8.4',
      'vip_buyer@corp-client.com',
      '13812345678',
      'tok_live_secret991',
      'url_secret_tok_777',
      'sid_9988776655secret',
      'sk-live-9876543210fedcba987654',
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
      '6222021234567890',
      client.token, // Pairing token must never leak into SQLite audit table!
    ];

    for (const secretOrBody of forbiddenSubstrings) {
      expect(combinedDiskContent).not.toContain(secretOrBody);
    }
  });

  it('Sprint 3 & Sprint 4 Gates: blocks async skeleton pages, forces fresh preview after manual login takeover (no auto-renewal), tracks zero-text funnel metrics, and supports second MCP client (Cursor)', async () => {
    const { browserEngine, ipcServer, pairClient, callMcpTool } = createHarness();
    const claude = await pairClient('Claude Code');
    const cursor = await pairClient('Cursor');

    // 1. Sprint 3.2: Async skeleton / aria-busy page fails closed without scraping incomplete text
    browserEngine.registerPage({
      sourceId: 'tab_async_skeleton',
      url: 'https://monitor.corp.internal/errors/loading',
      html: `<!DOCTYPE html><html><body>
        <span data-intra-tenant="corp-cn-prod">corp-cn-prod</span>
        <span data-intra-project="支付服务">支付服务</span>
        <main data-intra-record-id="E-1900" aria-busy="true" class="skeleton-loading">
          <div data-intra-field="errorType">Loading...</div>
          <pre data-intra-field="stackSummary">Fetching stack frames...</pre>
        </main>
      </body></html>`,
      documentVersion: 'doc_v1',
    });

    const reqSkeleton = String(
      (
        await callMcpTool(claude.mcp, 'intra_request_read', {
          purpose: '测试异步骨架屏未就绪阻断',
          waitTimeoutMs: 0,
        })
      ).json['requestId'],
    );
    const skeletonPreview = await ipcServer.broker.prepareCandidatePreview(
      reqSkeleton,
      'tab_async_skeleton',
    );
    expect(skeletonPreview.payload).toBeUndefined();
    expect(skeletonPreview.extractionError?.code).toBe('ASYNC_LOADING_INCOMPLETE');

    // 2. Sprint 4.1: Manual login takeover wipes candidate snapshot and NEVER auto-renews after login
    const reqCursor = String(
      (
        await callMcpTool(cursor.mcp, 'intra_request_read', {
          purpose: 'Cursor 第二客户端验证与登录接管闭环',
          waitTimeoutMs: 0,
        })
      ).json['requestId'],
    );
    await ipcServer.broker.prepareCandidatePreview(reqCursor, 'tab_err_console');
    expect(ipcServer.broker.hasInMemoryPayload(reqCursor)).toBe(true);

    // User clicks "接管登录" -> immediately wipes memory candidate and pauses capture
    expect(ipcServer.broker.pauseForManualLogin(reqCursor)).toBe(true);
    expect(ipcServer.broker.hasInMemoryPayload(reqCursor)).toBe(false);

    // Cursor cannot read anything immediately after user finishes login until a NEW preview is generated AND approved!
    const prematureGet = await callMcpTool(cursor.mcp, 'intra_get_result', {
      requestId: reqCursor,
    });
    expect(prematureGet.isError).toBe(true);

    // User finishes login (doc_v1 -> doc_v2), re-extracts fresh preview, and clicks "仅允许本次"
    browserEngine.updatePage(
      'tab_err_console',
      loadFixture('internal_error_console.html'),
      'doc_v2',
    );
    const postLoginPreview = await ipcServer.broker.prepareCandidatePreview(
      reqCursor,
      'tab_err_console',
    );
    expect(postLoginPreview.anchor?.documentVersion).toBe('doc_v2');
    expect((await ipcServer.broker.approveOnce(reqCursor, postLoginPreview.previewHash)).ok).toBe(
      true,
    );

    const cursorConsumed = await callMcpTool(cursor.mcp, 'intra_get_result', {
      requestId: reqCursor,
    });
    expect(cursorConsumed.isError).toBe(false);
    expect(cursorConsumed.json['recipient']).toBe('Cursor');

    // 3. Sprint 2.3 & 5.1: Verify 4-stage funnel metrics contain strictly numeric/code counters and zero business strings
    const metrics = ipcServer.broker.getFunnelMetrics();
    expect(metrics.installToPairMs).toBeGreaterThanOrEqual(0);
    expect(metrics.installToFirstDeliveryMs).toBeGreaterThanOrEqual(0);
    expect(metrics.counters.pairingApprovedCount).toBe(2);
    expect(metrics.counters.deliveredOnceCount).toBe(1);
    expect(metrics.counters.authWallPausedCount).toBe(1);
    expect(metrics.counters.extractionErrorCounts['ASYNC_LOADING_INCOMPLETE']).toBe(1);

    const metricsStr = JSON.stringify(metrics);
    expect(metricsStr).not.toContain('UpstreamTimeout');
    expect(metricsStr).not.toContain('Cursor');
    expect(metricsStr).not.toContain('corp-cn-prod');
  });

  it('Manual Selection Fallback: fails closed on unadapted custom pages until user highlights a snippet, then scrubs secrets, delivers once, and locates E1', async () => {
    const { browserEngine, ipcServer, pairClient, callMcpTool } = createHarness();
    const claude = await pairClient('Claude Code');

    browserEngine.registerPage({
      sourceId: 'tab_custom_grafana',
      url: 'https://grafana.corp.internal/d/pg-locks?token=graf_secret_query_123',
      html: `<!DOCTYPE html><html><head><title>Postgres Lock Monitor</title></head><body>
        <div>Alert: Deadlock detected on table settlements_v2 (pid=4419)</div>
        <div>Contact: dba_oncall@corp.internal | Auth: Bearer tok_custom_page_secret_888</div>
        <div>Unselected unrelated table: Executive Bonus Pool 2027</div>
      </body></html>`,
      documentVersion: 'doc_v1',
    });

    const started = await callMcpTool(claude.mcp, 'intra_request_read', {
      purpose: '分析自研 Grafana 死锁告警',
      waitTimeoutMs: 0,
    });
    const reqId = String(started.json['requestId']);

    // 1. Without mouse selection -> strictly fails closed (no blind whole-page scrape!)
    const blockedPreview = await ipcServer.broker.prepareCandidatePreview(
      reqId,
      'tab_custom_grafana',
    );
    expect(blockedPreview.payload).toBeUndefined();
    expect(blockedPreview.extractionError?.code).toBe('MISSING_IDENTITY_ANCHOR');

    // 2. Developer highlights the two alert lines with their mouse and clicks "提取划选内容预览"
    browserEngine.setUserSelection(
      'tab_custom_grafana',
      'Alert: Deadlock detected on table settlements_v2 (pid=4419)\nContact: dba_oncall@corp.internal | Auth: Bearer tok_custom_page_secret_888',
    );

    const selPreview = await ipcServer.broker.prepareCandidatePreview(reqId, 'tab_custom_grafana');
    expect(selPreview.extractionError).toBeUndefined();
    expect(selPreview.payload?.fields['页面标题']).toBe('Postgres Lock Monitor');
    expect(selPreview.payload?.fields['划选片段']).toContain(
      'Alert: Deadlock detected on table settlements_v2 (pid=4419)',
    );
    expect(selPreview.payload?.fields['划选片段']).not.toContain('dba_oncall@corp.internal');
    expect(selPreview.payload?.fields['划选片段']).not.toContain('tok_custom_page_secret_888');
    expect(selPreview.payload?.fields['划选片段']).not.toContain('Executive Bonus Pool');

    // 3. Approve once & consume
    expect((await ipcServer.broker.approveOnce(reqId, selPreview.previewHash)).ok).toBe(true);
    const consumed = await callMcpTool(claude.mcp, 'intra_get_result', { requestId: reqId });
    expect(consumed.isError).toBe(false);
    const evId = String(consumed.json['evidenceId']);

    // 4. Even after user clears mouse selection later, locateEvidence still finds quote in DOM!
    browserEngine.setUserSelection('tab_custom_grafana', '');
    const located = await callMcpTool(claude.mcp, 'intra_locate_evidence', { evidenceId: evId });
    expect(located.json['located']).toBe(true);
  });

  it('T21: blocks anti-bypass obfuscation (multi-line JSON, zero-width chars, URL-encoded secrets, PEM keys, DB DSNs, Luhn cards) and enforces allowlist URL sanitization', async () => {
    const { browserEngine, ipcServer, pairClient, callMcpTool } = createHarness();
    const claude = await pairClient('Claude Code');

    expect(
      sanitizeUrl(
        'https://user:pass@corp.internal/err?ticket=sso_999&st=ST-123&env=production#frag',
      ),
    ).toBe('https://corp.internal/err?env=production');

    browserEngine.registerPage({
      sourceId: 'tab_bypass_suite',
      url: 'https://monitor.corp.internal/errors/E-2100?ticket=sso_secret_77&st=ST-999&env=prod#hash',
      html: `<!DOCTYPE html><html><body>
        <span data-intra-tenant="corp-cn-prod">corp-cn-prod</span>
        <span data-intra-project="payment-core">payment-core</span>
        <span data-intra-record-id="E-2100">E-2100</span>
        <div data-intra-field="errorType">SanitizerBypassProbe</div>
        <pre data-intra-field="stackSummary">Step 1: payload={
  "cardPan": "4111111111111111",
  "cvv": "998",
  "password": "MySecretPassword99!",
  "client_secret": "cs_live_secret_8877"
}
Step 2: header=Bea\u200Brer tok_zw_9988776655
Step 3: query=token%3Dencoded_secret_991 and Bearer%20enc_bearer_992233
Step 4: -----BEGIN RSA PRIVATE KEY-----
MIIEowIBAAKCAQEAv3secretline1
secretline2END
-----END RSA PRIVATE KEY-----
Step 5: dsn=postgres://admin:DbPass99!@db.internal:5432/prod
Step 6: rawCard=4111 1111 1111 1111
Step 7: escaped={\\"password\\": \\"EscapedPass42!\\"}</pre>
      </body></html>`,
      documentVersion: 'doc_v1',
    });

    const started = await callMcpTool(claude.mcp, 'intra_request_read', {
      purpose: '测试反绕过第二遍脱敏',
      waitTimeoutMs: 0,
    });
    const reqId = String(started.json['requestId']);
    const preview = await ipcServer.broker.prepareCandidatePreview(reqId, 'tab_bypass_suite');
    expect(preview.extractionError).toBeUndefined();
    expect(preview.anchor?.sanitizedUrl).toBe('https://monitor.corp.internal/errors/E-2100?env=prod');

    const lockRes = await ipcServer.broker.approveOnce(reqId, preview.previewHash);
    expect(lockRes.ok).toBe(true);
    const consumed = await callMcpTool(claude.mcp, 'intra_get_result', { requestId: reqId });
    expect(consumed.isError).toBe(false);

    const serialized = JSON.stringify(consumed.json);
    const forbidden = [
      '4111111111111111',
      '4111 1111 1111 1111',
      '998',
      'MySecretPassword99!',
      'cs_live_secret_8877',
      'tok_zw_9988776655',
      'encoded_secret_991',
      'enc_bearer_992233',
      'MIIEowIBAAKCAQEAv3secretline1',
      'DbPass99!',
      'EscapedPass42!',
      'sso_secret_77',
      'ST-999',
    ];
    for (const secret of forbidden) {
      expect(serialized).not.toContain(secret);
    }
    expect(serialized).toContain('[REDACTED_RAW_BODY]');
    expect(serialized).toContain('[REDACTED_PRIVATE_KEY]');
    expect(serialized).toContain('[REDACTED_CARD]');
  });

  it('T22: redacts non-standard active session taints in raw, URL-encoded, and Base64 forms', async () => {
    const { browserEngine, ipcServer, pairClient, callMcpTool } = createHarness();
    const claude = await pairClient('Claude Code');

    const proprietarySecret = 'mycorp_weird_sess_4419_xyz';
    const urlEncoded = encodeURIComponent(`sid:${proprietarySecret}`);
    const base64Secret = Buffer.from(proprietarySecret, 'utf8').toString('base64');

    browserEngine.registerPage({
      sourceId: 'tab_taint',
      url: 'https://monitor.corp.internal/errors/E-2200',
      html: `<!DOCTYPE html><html><body>
        <span data-intra-tenant="corp-cn-prod">corp-cn-prod</span>
        <span data-intra-project="auth-gateway">auth-gateway</span>
        <span data-intra-record-id="E-2200">E-2200</span>
        <div data-intra-field="errorType">SessionLeakProbe</div>
        <pre data-intra-field="stackSummary">raw=${proprietarySecret}
urlenc=${urlEncoded}
b64=${base64Secret}
normal=AuthMiddleware.verifyRequest failed at line 42</pre>
      </body></html>`,
      documentVersion: 'doc_v1',
    });
    browserEngine.setSessionTaints('tab_taint', [proprietarySecret]);

    const started = await callMcpTool(claude.mcp, 'intra_request_read', {
      purpose: '测试活跃会话动态污点拦截',
      waitTimeoutMs: 0,
    });
    const reqId = String(started.json['requestId']);
    const preview = await ipcServer.broker.prepareCandidatePreview(reqId, 'tab_taint');
    expect(preview.extractionError).toBeUndefined();

    const previewStr = JSON.stringify(preview.payload);
    expect(previewStr).not.toContain(proprietarySecret);
    expect(previewStr).not.toContain(urlEncoded);
    expect(previewStr).not.toContain(base64Secret);
    expect(previewStr).toContain('[REDACTED_SESSION_SECRET]');
    expect(previewStr).toContain('AuthMiddleware.verifyRequest failed at line 42');

    expect((await ipcServer.broker.approveOnce(reqId, preview.previewHash)).ok).toBe(true);
    const consumed = await callMcpTool(claude.mcp, 'intra_get_result', { requestId: reqId });
    expect(consumed.isError).toBe(false);
    const deliveredStr = JSON.stringify(consumed.json);
    expect(deliveredStr).not.toContain(proprietarySecret);
    expect(deliveredStr).not.toContain(base64Secret);
  });

  it('T23: flags unknown high-entropy tokens with masked previews and fails closed at the egress gate when a live taint matches a locked snapshot', async () => {
    const { browserEngine, ipcServer, pairClient, callMcpTool } = createHarness();
    const claude = await pairClient('Claude Code');

    const unknownToken = 'k9X7mQ2vP8nL4wR6zT1bC5fJ3hY0dN';
    browserEngine.registerPage({
      sourceId: 'tab_entropy_egress',
      url: 'https://monitor.corp.internal/errors/E-2300',
      html: `<!DOCTYPE html><html><body>
        <span data-intra-tenant="corp-cn-prod">corp-cn-prod</span>
        <span data-intra-project="settlement-api">settlement-api</span>
        <span data-intra-record-id="E-2300">E-2300</span>
        <div data-intra-field="errorType">EntropyGateProbe</div>
        <pre data-intra-field="stackSummary">custom_sig=${unknownToken}
request_uuid=550e8400-e29b-41d4-a716-446655440000
at packages/core/src/PermissionGateway.ts:84</pre>
      </body></html>`,
      documentVersion: 'doc_v1',
    });

    const started = await callMcpTool(claude.mcp, 'intra_request_read', {
      purpose: '测试高熵预警与出口不变量熔断',
      waitTimeoutMs: 0,
    });
    const reqId = String(started.json['requestId']);
    const preview = await ipcServer.broker.prepareCandidatePreview(reqId, 'tab_entropy_egress');
    expect(preview.extractionError).toBeUndefined();

    // High-entropy token flagged with maskedPreview ONLY (never leaks full secret); UUID & file path ignored
    expect(preview.suspiciousSpans?.length).toBe(1);
    const span = preview.suspiciousSpans![0]!;
    expect(span.fieldKey).toBe('stackSummary');
    expect(span.reason).toBe('high_entropy_token');
    expect(span.maskedPreview).toBe('k9X7…0dN');
    expect(JSON.stringify(preview.suspiciousSpans)).not.toContain(unknownToken);

    // Approve & lock payload BEFORE the taint is discovered
    expect((await ipcServer.broker.approveOnce(reqId, preview.previewHash)).ok).toBe(true);
    expect(ipcServer.broker.hasInMemoryPayload(reqId)).toBe(true);

    // Simulate live session taint appearing right before MCP consumes the snapshot
    browserEngine.setSessionTaints('tab_entropy_egress', [unknownToken]);

    const blocked = await callMcpTool(claude.mcp, 'intra_get_result', { requestId: reqId });
    expect(blocked.isError).toBe(true);
    expect(blocked.json['error']).toBe('PERMISSION_DENIED');
    expect(JSON.stringify(blocked.json)).not.toContain(unknownToken);
    expect(ipcServer.broker.hasInMemoryPayload(reqId)).toBe(false);

    const audits = ipcServer.broker.listDeliveryAudits();
    expect(audits.some((a) => a.decision === 'denied_egress_leak_blocked')).toBe(true);
  });
});
