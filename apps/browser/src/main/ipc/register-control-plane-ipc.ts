import { writeFileSync } from 'node:fs';
import { dialog } from 'electron';
import { buildMcpClientConfigSnippet } from '@intra/mcp';
import type { ClientScope } from '@intra/runtime';
import { createReadDemo } from '../simulated-read.ts';
import { checkConnection } from '../connection-check.ts';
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
    async (e, pairingId: string, approved: boolean, scopes?: ClientScope[], tabId?: string) => {
      assertTrustedSender(e);
      const decision = ipcServer.broker.confirmPairing(
        pairingId,
        approved,
        undefined,
        scopes ? { scopes } : undefined,
      );
      // A CLI approval is provisional until that same client finishes installing its config.
      const res = decision.pendingInstall ? await decision.pendingInstall : decision;
      // Bind only after CLI installation succeeds, rechecking availability after the wait.
      const tabAssigned = Boolean(res.approved && res.clientId && tabId &&
        ipcServer.broker.assignClientTab(res.clientId, tabId));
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
        tabAssigned,
        mcpConfigJson: res.approved && res.token ? ctx.getLastPairedConfigJson() : undefined,
      };
    },
  );

  handleTrusted('ac:assignClientTab', (e, clientId: string, tabId: string | null) => {
    assertTrustedSender(e);
    return ipcServer.broker.assignClientTab(clientId, tabId);
  });

  handleTrusted('ac:setTaskPaused', (e, clientId: string, taskId: string, paused: boolean) => {
    assertTrustedSender(e);
    return ipcServer.broker.setTaskPaused(clientId, taskId, paused);
  });

  handleTrusted('ac:transferTask', (e, from: string, taskId: string, handoffId: string, to: string) => {
    assertTrustedSender(e);
    return ipcServer.broker.transferTask(from, taskId, handoffId, to);
  });

  handleTrusted('ac:endTask', (e, clientId: string, taskId: string) => {
    assertTrustedSender(e);
    return ipcServer.broker.endTask(clientId, taskId);
  });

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
    'ac:updateClientScopes',
    (e, clientId: string, scopes: ClientScope[]) => {
      assertTrustedSender(e);
      const updated = ipcServer.broker.updatePairedClientScopes(clientId, scopes);
      if (updated) {
        saveEncryptedPairedClients(
          pairedClientsPath,
          ipcServer.broker.exportPairedClientsForKeychain(),
        );
        broadcastAccessControl();
      }
      return updated;
    },
  );

  handleTrusted(
    'ac:preparePreview',
    async (e, requestId: string, tabId: string, mode?: 'initial' | 'auto' | 'landmark') => {
      assertTrustedSender(e);
      const preview = await ipcServer.broker.prepareCandidatePreview(requestId, tabId, undefined, {
        extractionMode: mode === 'landmark' ? 'landmark' : 'auto',
        initial: mode === 'initial',
      });
      if (preview.tabId !== tabId || preview.extractionError?.code === 'CANCELLED') return preview;
      if (preview.payload) {
        void tabManager.setAirlockOverlay(
          tabId,
          preview.extractionMode === 'landmark' ? 'landmark' : 'auto',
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

  handleTrusted('ac:simulatePolicy', (e, clientId: string, tabId: string, version: string) => {
    assertTrustedSender(e);
    return ipcServer.broker.simulatePolicy(clientId, tabId, version);
  });

  handleTrusted('ac:checkConnection', (e) => {
    assertTrustedSender(e);
    return checkConnection(socketPath, ipcServer);
  });

  handleTrusted('ac:triggerSimulatedRead', async (e, source?: 'sample') => {
    assertTrustedSender(e);
    if (ipcServer.broker.isFrozen()) return { ok: false };
    const activeId = tabManager.getActiveTabId();
    const active = activeId ? tabManager.getTabInfo(activeId) : undefined;
    // A first-run click must never fall back to reading a different active page.
    if (source === 'sample' && active && !active.isNewTab) return { ok: false };
    if (!active || active.isNewTab) {
      tabManager.createTab(resolveFixtureUrl('fixture-error-dashboard-sanitized.html'), {
        activate: true,
        partition: active?.partition,
      });
    }

    const started = await demo.request();
    return { ok: true, message: `已收到读取请求 (${started.requestId})` };
  });

  // Safe Controlled Browser Agent Session Handlers
  handleTrusted('agent:reviewControls', (e, tabId: string, documentVersion: string) => {
    assertTrustedSender(e);
    return agentSession.reviewControls(tabId, documentVersion);
  });

  handleTrusted('agent:getState', (e) => {
    assertTrustedSender(e);
    return agentSession.getState();
  });

  // Zero-body page-state/action graph (fingerprints, origins, @N refs, outcomes only)
  handleTrusted('agent:getActionGraph', (e) => {
    assertTrustedSender(e);
    return agentSession.getActionGraph();
  });

  // Unified zero-body activity events (seq-ordered, with eviction gap flag)
  handleTrusted('agent:getActivityEvents', (e, sinceSeq?: number) => {
    assertTrustedSender(e);
    const since = typeof sinceSeq === 'number' && Number.isInteger(sinceSeq) && sinceSeq >= 0 ? sinceSeq : 0;
    return ipcServer.activityLog.list(since);
  });

  handleTrusted(
    'agent:sendChat',
    (
      e,
      goal: string,
      tabId?: string,
      options?: {
        readOnly?: boolean;
        actorLabel?: string;
        systemPromptAddon?: string;
        temperature?: number;
      },
    ) => {
      assertTrustedSender(e);
      return agentSession.runChatGoal(goal, tabId, options);
    },
  );

  handleTrusted('agent:insertContextDivider', (e) => {
    assertTrustedSender(e);
    return agentSession.insertContextDivider();
  });

  handleTrusted('agent:deleteMessage', (e, messageId: string) => {
    assertTrustedSender(e);
    return agentSession.deleteMessage(messageId);
  });

  handleTrusted('agent:selectMessageVersion', (e, messageId: string, versionIndex: number) => {
    assertTrustedSender(e);
    return agentSession.selectMessageVersion(messageId, versionIndex);
  });

  handleTrusted(
    'agent:editAndResend',
    (
      e,
      messageId: string,
      newText: string,
      tabId?: string,
      options?: {
        readOnly?: boolean;
        actorLabel?: string;
        systemPromptAddon?: string;
        temperature?: number;
      },
    ) => {
      assertTrustedSender(e);
      return agentSession.editAndResendMessage(messageId, newText, tabId, options);
    },
  );

  handleTrusted(
    'agent:regenerateMessage',
    (
      e,
      messageId: string,
      tabId?: string,
      options?: {
        readOnly?: boolean;
        actorLabel?: string;
        systemPromptAddon?: string;
        temperature?: number;
      },
    ) => {
      assertTrustedSender(e);
      return agentSession.regenerateAssistantMessage(messageId, tabId, options);
    },
  );

  handleTrusted('agent:exportMarkdown', async (e, markdown: string, suggestedTitle?: string) => {
    assertTrustedSender(e);
    if (!markdown || !markdown.trim()) return { saved: false };
    const safeSlug = (suggestedTitle ?? 'intra-chat')
      .replace(/[^\w\u4e00-\u9fa5-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'intra-chat';
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '导出 AI 对话',
      defaultPath: `${safeSlug}-${new Date().toISOString().slice(0, 10)}.md`,
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (result.canceled || !result.filePath) {
      return { saved: false };
    }
    writeFileSync(result.filePath, markdown, 'utf8');
    return { saved: true, filePath: result.filePath };
  });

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
