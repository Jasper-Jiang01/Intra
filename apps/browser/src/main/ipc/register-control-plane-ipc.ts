import { writeFileSync } from 'node:fs';
import { dialog } from 'electron';
import { buildMcpClientConfigSnippet } from '@intra/mcp';
import type { ClientScope } from '@intra/runtime';
import { createReadDemo } from '../simulated-read.ts';
import { saveEncryptedPairedClients } from '../storage.ts';
import type { MainIpcContext } from './types.ts';

export function registerControlPlaneIpc(ctx: MainIpcContext): void {
  const {
    handleTrusted,
    assertTrustedSender,
    mainWindow,
    tabManager,
    ipcServer,
    agentSession,
    pairedClientsPath,
    socketPath,
    mcpCliScriptPath,
    resolveFixtureUrl,
    buildAccessControlState,
    broadcastAccessControl,
  } = ctx;

  const demo = createReadDemo(ipcServer);
  handleTrusted('ac:getState', (e) => {
    assertTrustedSender(e);
    return buildAccessControlState();
  });

  handleTrusted(
    'ac:confirmPairing',
    async (e, pairingId: string, approved: boolean, scopes?: ClientScope[]) => {
      assertTrustedSender(e);
      const decision = ipcServer.broker.confirmPairing(
        pairingId,
        approved,
        undefined,
        scopes ? { scopes } : undefined,
      );
      // A CLI approval is provisional until that same client finishes installing its config.
      const res = decision.pendingInstall ? await decision.pendingInstall : decision;
      if (res.approved && res.token) {
        saveEncryptedPairedClients(
          pairedClientsPath,
          ipcServer.broker.exportPairedClientsForKeychain(),
        );
        ctx.setLastPairedConfigJson(
          buildMcpClientConfigSnippet({
            cliScriptPath: mcpCliScriptPath,
            socketPath,
            authToken: res.token,
            agentLabel: res.label ?? 'Claude Code',
          }),
        );
      }
      broadcastAccessControl();
      return {
        approved: res.approved,
        mcpConfigJson: res.approved && res.token ? ctx.getLastPairedConfigJson() : undefined,
      };
    },
  );

  handleTrusted('ac:revokeClient', (e, clientId: string) => {
    assertTrustedSender(e);
    const ok = ipcServer.broker.revokePairedClient(clientId);
    saveEncryptedPairedClients(
      pairedClientsPath,
      ipcServer.broker.exportPairedClientsForKeychain(),
    );
    broadcastAccessControl();
    return ok;
  });

  handleTrusted(
    'ac:preparePreview',
    async (e, requestId: string, tabId: string, mode?: 'auto' | 'landmark') => {
      assertTrustedSender(e);
      const preview = await ipcServer.broker.prepareCandidatePreview(requestId, tabId, undefined, {
        extractionMode: mode ?? 'auto',
      });
      if (preview.payload) {
        void tabManager.setAirlockOverlay(
          tabId,
          mode === 'landmark' ? 'landmark' : 'auto',
          undefined,
          preview.recipient,
        );
      } else {
        void tabManager.setAirlockOverlay(tabId, 'clear');
      }
      return preview;
    },
  );

  handleTrusted('ac:updateFields', (e, requestId: string, selectedFieldKeys: string[]) => {
    assertTrustedSender(e);
    return ipcServer.broker.updateCandidateFields(requestId, selectedFieldKeys);
  });

  handleTrusted('ac:checkFreshness', (e, requestId: string) => {
    assertTrustedSender(e);
    return ipcServer.broker.checkCandidateFreshness(requestId);
  });

  handleTrusted('ac:approveOnce', async (e, requestId: string, previewHash: string) => {
    assertTrustedSender(e);
    const res = await demo.approveOnce(requestId, previewHash);
    const activeId = tabManager.getActiveTabId();
    if (activeId) void tabManager.setAirlockOverlay(activeId, 'clear');
    return res;
  });

  handleTrusted(
    'ac:rejectOrStop',
    (e, requestId: string, mode: 'rejected' | 'cancelled' = 'rejected') => {
      assertTrustedSender(e);
      const activeId = tabManager.getActiveTabId();
      if (activeId) void tabManager.setAirlockOverlay(activeId, 'clear');
      return ipcServer.broker.rejectOrStopByUser(requestId, mode);
    },
  );

  handleTrusted('ac:setFrozen', async (e, frozen: boolean) => {
    assertTrustedSender(e);
    const res = ipcServer.broker.setFrozen(frozen);
    if (frozen) {
      await tabManager.clearAirlockOverlays();
    }
    broadcastAccessControl();
    return res;
  });

  handleTrusted('ac:locateEvidence', (e, evidenceId: string) => {
    assertTrustedSender(e);
    return ipcServer.broker.locateEvidence(null, evidenceId);
  });

  handleTrusted('ac:pauseForLogin', async (e, requestId: string) => {
    assertTrustedSender(e);
    const tabId = ipcServer.broker.getCandidatePreview(requestId)?.tabId;
    const ok = ipcServer.broker.pauseForManualLogin(requestId);
    if (ok && tabId) await tabManager.setAirlockOverlay(tabId, 'clear');
    broadcastAccessControl();
    return ok;
  });

  handleTrusted('ac:exportDiagnostics', async (e) => {
    assertTrustedSender(e);
    const metrics = ipcServer.broker.getFunnelMetrics();
    const res = await dialog.showSaveDialog(mainWindow, {
      title: '导出 Intra 纯数字脱敏诊断指标',
      defaultPath: `intra-v01-metrics-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) {
      return { saved: false };
    }
    writeFileSync(res.filePath, `${JSON.stringify(metrics, null, 2)}\n`, 'utf8');
    return { saved: true, filePath: res.filePath };
  });

  handleTrusted('ac:clearLocalRecords', async (e) => {
    assertTrustedSender(e);
    ipcServer.broker.clearLocalRecords();
    await tabManager.clearAirlockOverlays();
    broadcastAccessControl();
  });

  handleTrusted('ac:getLineageGraph', (e) => {
    assertTrustedSender(e);
    return ipcServer.broker.getLineageGraph();
  });

  handleTrusted('ac:triggerSimulatedRead', async (e) => {
    assertTrustedSender(e);
    if (ipcServer.broker.isFrozen()) return { ok: false };
    const activeId = tabManager.getActiveTabId();
    if (!activeId || tabManager.getTabInfo(activeId)?.isNewTab) {
      tabManager.createTab(resolveFixtureUrl('fixture-error-dashboard-sanitized.html'), {
        activate: true,
      });
    }

    const started = await demo.request();
    return { ok: true, message: `已收到读取请求 (${started.requestId})` };
  });

  // Safe Controlled Browser Agent Session Handlers
  handleTrusted('agent:getState', (e) => {
    assertTrustedSender(e);
    return agentSession.getState();
  });

  handleTrusted(
    'agent:sendChat',
    (
      e,
      goal: string,
      tabId?: string,
      options?: { readOnly?: boolean; actorLabel?: string },
    ) => {
      assertTrustedSender(e);
      return agentSession.runChatGoal(goal, tabId, options);
    },
  );

  handleTrusted('agent:takeOver', (e) => {
    assertTrustedSender(e);
    return agentSession.takeOver();
  });

  handleTrusted('agent:resume', (e) => {
    assertTrustedSender(e);
    return agentSession.resumeAndContinue();
  });

  handleTrusted('agent:confirmDemoResult', (e, sessionId: string) => {
    assertTrustedSender(e);
    const current = agentSession.getState();
    if (current.sessionId !== sessionId || !current.demoResultPending) return current;
    return agentSession.confirmDemoResult();
  });

  handleTrusted('agent:stop', (e) => {
    assertTrustedSender(e);
    return agentSession.stopSession();
  });

  handleTrusted('agent:steer', (e, hint: string) => {
    assertTrustedSender(e);
    return agentSession.steer(hint);
  });

  handleTrusted('agent:rewind', (e, stepId: string) => {
    assertTrustedSender(e);
    return agentSession.rewindToStep(stepId);
  });

  handleTrusted('agent:clear', (e) => {
    assertTrustedSender(e);
    return agentSession.clearChat();
  });

  handleTrusted('agent:runMultiAgentDemo', (e, tabId?: string) => {
    assertTrustedSender(e);
    return agentSession.runMultiAgentDemo(tabId);
  });
}
