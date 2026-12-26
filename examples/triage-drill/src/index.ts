import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OfflineFixtureBrowserEngine } from '../../../packages/browser-engine/src/index.ts';
import { IntraMcpServer, sendRawUnixSocketRpc } from '../../../packages/mcp-server/src/index.ts';
import { FixtureModelAdapter } from '../../../packages/models/src/index.ts';
import { PermissionGateway } from '../../../packages/permissions/src/index.ts';
import {
  LocalIpcServer,
  TaskService,
  type ApprovedDeliveryPayload,
} from '../../../packages/runtime/src/index.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturePath = path.resolve(
  __dirname,
  '../../../benchmarks/fixtures/fixture-error-dashboard-sanitized.html',
);

async function runGate4TriageDrill() {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'intra-drill-'));
  const socketPath = path.join(tmpDir, 'intra-drill.sock');

  const browserEngine = new OfflineFixtureBrowserEngine();
  browserEngine.registerPage({
    sourceId: 'tab_apm_issue',
    url: 'https://apm.internal.example/issues/ISSUE-48291?token=FAKE_QUERY_TOKEN_777&auth=FAKE_AUTH_888',
    html: readFileSync(fixturePath, 'utf8'),
    documentVersion: 'doc_v1',
  });

  const service = new TaskService({
    permissions: new PermissionGateway(),
    browserEngine,
    modelAdapter: new FixtureModelAdapter(),
  });

  const ipcServer = new LocalIpcServer({
    socketPath,
    service,
    requireAuthToken: true,
  });
  let useSocket = true;
  try {
    await ipcServer.start();
    await sendRawUnixSocketRpc(socketPath, '{"id":"probe","method":"pairing.status","params":{}}');
  } catch {
    useSocket = false;
  }

  const makeTransport = (token?: string, label?: string) =>
    useSocket
      ? { socketPath, authToken: token, agentLabel: label }
      : {
          sendRawLine: (line: string) => ipcServer.handleRawJsonLine(line),
          authToken: token,
          agentLabel: label,
        };

  try {
    console.log('=== [Sprint 4 Gate 4] Intra 端到端排障与双客户端演练 ===\n');

    // 1. Pair Claude Code
    const p1 = await ipcServer.broker.requestPairing({ clientLabel: 'Claude Code' });
    const c1 = ipcServer.broker.confirmPairing(p1.pairingId, true);
    const claudeMcp = new IntraMcpServer(makeTransport(c1.token, 'Claude Code'));

    // 2. Pair second client (Cursor)
    const p2 = await ipcServer.broker.requestPairing({ clientLabel: 'Cursor' });
    const c2 = ipcServer.broker.confirmPairing(p2.pairingId, true);
    const cursorMcp = new IntraMcpServer(makeTransport(c2.token, 'Cursor'));
    console.log('✓ 1. 已完成双客户端显式配对：Claude Code & Cursor');

    // 3. Claude Code initiates read request
    const reqPromise = claudeMcp.handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 'drill-1',
      method: 'tools/call',
      params: {
        name: 'intra_request_read',
        arguments: {
          purpose: '结合报错记录 ISSUE-48291 与本地代码找出最值得优先检查的调用路径',
          waitTimeoutMs: 3000,
        },
      },
    });

    await new Promise((r) => setTimeout(r, 25));
    const pending = ipcServer.broker.listActiveRequests()[0]!;
    const preview = await ipcServer.broker.prepareCandidatePreview(
      pending.requestId,
      'tab_apm_issue',
    );

    console.log('\n--- [3.3 审批窗本地预览展开内容] ---');
    console.log(`接收方: ${preview.recipient} | 来源: ${preview.payload?.source}`);
    for (const item of preview.payload?.fieldItems ?? []) {
      console.log(`  ${item.label}: ${item.value.replace(/\n/g, ' ↵ ')}`);
    }
    console.log(`  证据编号: ${preview.payload?.evidenceId}`);
    console.log(`  已排除: ${preview.payload?.excludedCategories.join('、')}`);

    // Developer clicks "仅允许本次"
    const approved = await ipcServer.broker.approveOnce(pending.requestId, preview.previewHash);
    if (!approved.ok) throw new Error('Approval failed');

    const reqDone = await reqPromise;
    const { requestId } = JSON.parse(
      (reqDone?.result as { content: Array<{ text: string }> }).content[0]!.text,
    ) as { requestId: string };

    // Verify Cursor cannot hijack Claude Code's approved requestId
    const cursorHijack = await cursorMcp.handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 'drill-hijack',
      method: 'tools/call',
      params: { name: 'intra_get_result', arguments: { requestId } },
    });
    const hijackErr = (cursorHijack?.result as { isError?: boolean }).isError;
    console.log(`\n✓ 2. 跨客户端冒领拦截校验 (Cursor 读取 Claude Code 快照): isError=${hijackErr}`);

    // Claude Code consumes single-use snapshot
    const resultMsg = await claudeMcp.handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 'drill-2',
      method: 'tools/call',
      params: { name: 'intra_get_result', arguments: { requestId } },
    });
    const delivered = JSON.parse(
      (resultMsg?.result as { content: Array<{ text: string }> }).content[0]!.text,
    ) as ApprovedDeliveryPayload;

    console.log(`\n--- [Claude Code 结合受控证据 ${delivered.evidenceId} 输出的排查路径建议] ---`);
    console.log(
      `• 已知事实 [${delivered.evidenceId}]: ${delivered.fields['发布版本']} 在 ${delivered.fields['接口与状态']} 抛出 ${delivered.fields['错误类型']}: ${delivered.fields['异常信息']}。`,
    );
    console.log(
      `• 核心调用栈定位 [${delivered.evidenceId}]: 顶层应用帧位于 PermissionGateway.verify (line 84)，前置链路显示页面发生 /sso/refresh 跳转导致旧 documentVersion 失效。`,
    );
    console.log(
      '• 推测根因（需结合本地代码核实）: findActiveGrant 返回 undefined 后未做空值守卫直接访问了 grant.grantId。',
    );
    console.log('• 仍缺信息: SSO 刷新触发时上层调用方是否携带重试幂等键。');

    // Locate evidence with the full ID returned by the broker.
    const locMsg = await claudeMcp.handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 'drill-3',
      method: 'tools/call',
      params: { name: 'intra_locate_evidence', arguments: { evidenceId: delivered.evidenceId } },
    });
    const locRes = JSON.parse(
      (locMsg?.result as { content: Array<{ text: string }> }).content[0]!.text,
    ) as { located: boolean; message: string };
    console.log(`\n✓ 3. 证据回跳定位 (${delivered.evidenceId}): ${locRes.message}`);

    const metrics = ipcServer.broker.getFunnelMetrics();
    console.log(
      `✓ 4. 纯数字漏斗计数: 配对=${metrics.counters.pairingApprovedCount}, 成功单次交付=${metrics.counters.deliveredOnceCount}, 内存残留=${ipcServer.broker.hasInMemoryPayload(requestId)}`,
    );
  } finally {
    await ipcServer.stop();
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

runGate4TriageDrill().catch((err) => {
  console.error(err);
  process.exit(1);
});
