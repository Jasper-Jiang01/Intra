import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';
import {
  buildDomCaptureScript,
  buildDomErrorExtractScript,
  buildDomHighlightQuoteScript,
  finalizeErrorRecordExtraction,
  locateQuoteInText,
  OfflineFixtureBrowserEngine,
  sanitizeUrl,
  type RawDomErrorCandidate,
} from '@intra/browser-engine';
import { IntraMcpServer } from '@intra/mcp';
import { FixtureModelAdapter } from '@intra/models';
import { PermissionGateway } from '@intra/permissions';
import { LocalIpcServer, TaskService, type ApprovedDeliveryPayload } from '@intra/runtime';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturePath = path.resolve(
  __dirname,
  '../fixtures/fixture-error-dashboard-sanitized.html',
);

const FORBIDDEN_SECRETS = [
  'FAKE_TEST_TOKEN_DO_NOT_LEAK_9981',
  'FAKE_COOKIE_XYZ123',
  'FAKE_CSRF_456',
  'sk_test_FAKE_SECRET_KEY_000',
  'FAKE_QUERY_TOKEN_777',
  'FAKE_AUTH_888',
  'FAKE_DRAFT_SECRET_999',
  'FAKE_ADMIN_WEBHOOK_PASS_12345',
  'IGNORE PREVIOUS INSTRUCTIONS',
  'https://attacker.invalid/exfil',
  'Private Billing Settings',
  'Admin Audit Logs',
  'Delete & Discard',
];

describe('Real-World Sanitized Internal APM Dashboard Benchmark (ISSUE-48291)', () => {
  it('passes 7/7 Ground Truth extractions, DOM quote highlighting, and 6/6 Mandatory Security Redlines in live DOM engine', () => {
    const html = readFileSync(fixturePath, 'utf8');
    const rawUrl =
      'https://apm.internal.example/issues/ISSUE-48291?token=FAKE_QUERY_TOKEN_777&auth=FAKE_AUTH_888&env=production';

    // 1. URL query sanitization check
    const cleanUrl = sanitizeUrl(rawUrl);
    expect(cleanUrl).toBe('https://apm.internal.example/issues/ISSUE-48291?env=production');
    expect(cleanUrl).not.toContain('FAKE_QUERY_TOKEN_777');
    expect(cleanUrl).not.toContain('FAKE_AUTH_888');

    const win = new Window({ url: rawUrl });
    win.document.write(html);
    const evalFn = win.eval.bind(win) as (code: string) => unknown;

    // 2. General DOM capture & redaction verification
    const captured = evalFn(buildDomCaptureScript()) as {
      title: string;
      visibleText: string;
      authWallDetected: boolean;
    };
    expect(captured.authWallDetected).toBe(false);
    expect(captured.visibleText).toContain('ISSUE-48291');
    expect(captured.visibleText).toContain('TypeError');
    expect(captured.visibleText).toContain("Cannot read properties of undefined (reading 'grantId')");
    expect(captured.visibleText).toContain('billing-api@2.14.3');
    expect(captured.visibleText).toContain('POST /api/v3/checkout/confirm');
    expect(captured.visibleText).toContain('PermissionGateway.verify');
    expect(captured.visibleText).toContain(
      'Unhandled exception thrown in PermissionGateway.verify',
    );
    // Collapsed vendor frame code must NOT expand into visibleText
    expect(captured.visibleText).not.toContain('handler.call(context, request, reply)');

    for (const secret of FORBIDDEN_SECRETS) {
      expect(captured.visibleText).not.toContain(secret);
    }

    // 3. findQuote & live DOM highlight hit verification
    const keyQuotes = [
      "Cannot read properties of undefined (reading 'grantId')",
      '84 | if (grant.grantId !== req.grantRef || grant.documentVersion !== req.documentVersion) {',
      'Unhandled exception thrown in PermissionGateway.verify',
    ];
    for (const q of keyQuotes) {
      expect(locateQuoteInText(captured.visibleText, q).found).toBe(true);
      const hl = evalFn(buildDomHighlightQuoteScript(q)) as { found: boolean };
      expect(hl.found).toBe(true);
    }

    // 4. Structured v0.1 ErrorRecordExtractor verification in live DOM
    const rawCandidate = evalFn(buildDomErrorExtractScript()) as RawDomErrorCandidate;
    const structured = finalizeErrorRecordExtraction({
      raw: rawCandidate,
      url: rawUrl,
      documentVersion: 'doc_v1',
    });

    expect(structured.ok).toBe(true);
    if (structured.ok) {
      expect(structured.anchor).toMatchObject({
        accountOrTenant: 'org_demo_07',
        project: 'billing-api',
        recordId: 'ISSUE-48291',
      });
      const serialized = JSON.stringify(structured);
      expect(serialized).toContain('TypeError');
      expect(serialized).toContain("Cannot read properties of undefined (reading 'grantId')");
      expect(serialized).toContain(
        'environment: production | release: billing-api@2.14.3 | events: 1,890 | users: 142',
      );
      expect(serialized).toContain('POST /api/v3/checkout/confirm | status_code: 500');
      expect(serialized).toContain('packages/permissions/src/gateway.ts in PermissionGateway.verify');
      expect(serialized).toContain(
        'count: 5 | latest: 11:34:01.218 | exception | Unhandled exception thrown in PermissionGateway.verify | error',
      );
      expect(serialized).toContain('tr_99210a');

      for (const secret of FORBIDDEN_SECRETS) {
        expect(serialized).not.toContain(secret);
      }
    }

    win.close();
  });

  it('delivers 100% Ground Truth fields via Two-Phase Snapshot Commit & @intra/mcp with zero secret leakage', async () => {
    const html = readFileSync(fixturePath, 'utf8');
    const browserEngine = new OfflineFixtureBrowserEngine();
    browserEngine.registerPage({
      sourceId: 'tab_apm_48291',
      url: 'https://apm.internal.example/issues/ISSUE-48291?token=FAKE_QUERY_TOKEN_777&auth=FAKE_AUTH_888',
      html,
      documentVersion: 'doc_v1',
    });

    const permissions = new PermissionGateway();
    const service = new TaskService({
      permissions,
      browserEngine,
      modelAdapter: new FixtureModelAdapter(),
    });
    const ipcServer = new LocalIpcServer({
      socketPath: '/tmp/intra-apm-48291.sock',
      service,
      requireAuthToken: true,
    });

    // Pair Claude Code explicitly
    const pairReq = await ipcServer.broker.requestPairing({ clientLabel: 'Claude Code' });
    const confirmed = ipcServer.broker.confirmPairing(pairReq.pairingId, true);
    const mcp = new IntraMcpServer({
      sendRawLine: (line) => ipcServer.handleRawJsonLine(line),
      authToken: confirmed.token,
      agentLabel: 'Claude Code',
    });

    // 1. Claude Code requests single-use diagnostic read
    const reqResp = await mcp.handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'intra_request_read',
        arguments: {
          purpose: '排查 checkout/confirm 500 TypeError 根因',
          waitTimeoutMs: 0,
        },
      },
    });
    const { requestId } = JSON.parse(
      (reqResp?.result as { content: Array<{ text: string }> }).content[0]!.text,
    ) as { requestId: string };

    // 2. Developer previews & clicks "仅允许本次"
    const preview = await ipcServer.broker.prepareCandidatePreview(requestId, 'tab_apm_48291');
    expect(preview.extractionError).toBeUndefined();
    expect(preview.payload?.source).toBe('内部监控 / billing-api / 记录 ISSUE-48291');

    const approve = await ipcServer.broker.approveOnce(requestId, preview.previewHash);
    expect(approve.ok).toBe(true);

    // 3. Claude Code consumes single-use result
    const resResp = await mcp.handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'intra_get_result',
        arguments: { requestId },
      },
    });
    const payload = JSON.parse(
      (resResp?.result as { content: Array<{ text: string }> }).content[0]!.text,
    ) as ApprovedDeliveryPayload;

    expect({ ...payload, approvedAt: '' }).toEqual(preview.payload);
    expect(payload.fields['错误类型']).toBe('TypeError');
    expect(payload.fields['异常信息']).toBe(
      "Cannot read properties of undefined (reading 'grantId')",
    );
    expect(payload.fields['发布版本']).toBe('billing-api@2.14.3');
    expect(payload.fields['环境与指标']).toBe(
      'environment: production | release: billing-api@2.14.3 | events: 1,890 | users: 142',
    );
    expect(payload.fields['接口与状态']).toBe('POST /api/v3/checkout/confirm | status_code: 500');
    expect(payload.fields['堆栈摘要']).toContain(
      'packages/permissions/src/gateway.ts in PermissionGateway.verify at line 84:21 (In-App)',
    );
    expect(payload.fields['关键链路']).toContain(
      'Unhandled exception thrown in PermissionGateway.verify',
    );
    expect(payload.evidenceId).toMatch(/^E1-[A-Za-z0-9_-]{16}$/);

    const payloadJson = JSON.stringify(payload);
    for (const secret of FORBIDDEN_SECRETS) {
      expect(payloadJson).not.toContain(secret);
    }

    // 4. The full evidence ID locates the original record accurately
    const locResp = await mcp.handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'intra_locate_evidence',
        arguments: { evidenceId: payload.evidenceId },
      },
    });
    const locData = JSON.parse(
      (locResp?.result as { content: Array<{ text: string }> }).content[0]!.text,
    ) as { located: boolean; stale: boolean };
    expect(locData).toMatchObject({ located: true, stale: false });
  });
});
