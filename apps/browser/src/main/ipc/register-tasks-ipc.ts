import { modelKeyIssue } from '@intra/models';
import { writeFileSync } from 'node:fs';
import { app, dialog, safeStorage, shell } from 'electron';
import {
  inferTemplateAndDimensions,
  type ComparePlansConstraints,
  type TaskTemplate,
} from '@intra/runtime';
import type { ModelSettingsView, TaskRerunRequest, UpdateModelSettingsInput } from '../../shared/ipc-types.ts';
import { matchResearchTabs } from '../../shared/research-recovery.ts';
import {
  buildAgentLlmChat,
  buildAgentStructuredChat,
  buildModelAdapter,
  decryptApiKey,
  normalizeEndpointKey,
  saveSettings,
  testAgentLlmConnection,
  type PersistedSettingsFile,
} from '../storage.ts';
import {
  checkForAppUpdate,
  INTRA_RELEASES_LATEST_PAGE,
  isAllowedReleaseUrl,
} from '../updater.ts';
import type { MainIpcContext } from './types.ts';

export function registerTasksAndSettingsIpc(ctx: MainIpcContext): void {
  const {
    handleTrusted,
    assertTrustedSender,
    localUser,
    mainWindow,
    tabManager,
    taskService,
    permissions,
    agentSession,
    ipcServer,
    pendingApprovals,
    settingsPath,
    socketPath,
    pairClaudeCmd,
    pairCursorCmd,
    resolveFixtureUrl,
    broadcastAccessControl,
  } = ctx;

  handleTrusted('tasks:list', (e) => {
    assertTrustedSender(e);
    return taskService.listUserTasks(localUser);
  });

  handleTrusted(
    'tasks:createFromSelectedTabs',
    async (
      e,
      input: {
        goal: string;
        template?: TaskTemplate;
        tabIds: string[];
        constraints: ComparePlansConstraints;
      },
    ) => {
      assertTrustedSender(e);
      const selectedInfos = input.tabIds
        .map((id) => tabManager.getTabInfo(id))
        .filter((t): t is NonNullable<typeof t> => Boolean(t && !t.isNewTab));

      if (selectedInfos.length === 0) {
        throw new Error('请先打开并选择至少 1 个真实网页标签。');
      }

      const inferred = inferTemplateAndDimensions(input.goal);
      const chosenTemplate: TaskTemplate = input.template ?? inferred.template;
      const mergedConstraints: ComparePlansConstraints = {
        ...input.constraints,
        dimensions:
          input.constraints.dimensions && input.constraints.dimensions.length > 0
            ? input.constraints.dimensions
            : inferred.dimensions,
      };

      const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      for (const tab of selectedInfos) {
        permissions.addGrant({
          id: `grant_${Date.now()}_${tab.id}`,
          principalId: localUser.id,
          taskId: '*',
          resourceRef: tab.id,
          documentVersion: tab.documentVersion,
          stateFingerprint: tab.documentVersion,
          actions: ['page:read_visible_text', 'model:send_excerpts'],
          purpose: input.goal,
          expiresAt,
        });
      }

      return taskService.createTask(
        {
          requestId: `ui_${Date.now()}`,
          template: chosenTemplate,
          goal: input.goal,
          sources: selectedInfos.map((t) => ({
            sourceId: t.id,
            url: t.sanitizedUrl,
            title: t.title,
            tabId: t.id,
            documentVersion: t.documentVersion,
          })),
          constraints: mergedConstraints,
        },
        localUser,
      );
    },
  );

  handleTrusted(
    'tasks:rerun',
    async (e, input: TaskRerunRequest) => {
      assertTrustedSender(e);
      if (!input.reuseFacts) {
        const task = taskService.store.getTask(input.taskId);
        if (task) {
          const confirmed = input.researchTabs;
          // Tab IDs are process-local. Check the entire selection before granting any reads.
          const matched = confirmed && matchResearchTabs(
            task.sources,
            confirmed.map(({ id }) => tabManager.getTabInfo(id)).filter((tab) => tab !== undefined),
            confirmed,
          );
          if (
            confirmed &&
            (!matched || task.template !== 'web_research.v1' ||
              task.owner.ownerUserId !== localUser.ownerUserId || ipcServer.broker.isFrozen())
          ) throw new Error('Invalid research selection or changed source');
          const sources = task.sources.map((s, i) => {
            const liveTab = matched ? matched[i] : tabManager.getTabInfo(s.sourceId);
            if (matched && !liveTab) throw new Error('Invalid research selection or changed source');
            return {
              ...s,
              ...(matched && liveTab && { sourceId: liveTab.id, tabId: liveTab.id }),
              documentVersion: liveTab?.documentVersion ?? s.documentVersion,
              url: liveTab?.sanitizedUrl ?? s.url,
              title: liveTab?.title ?? s.title,
            };
          });
          const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
          for (const s of sources) {
            permissions.addGrant({
              id: `grant_refetch_${Date.now()}_${s.sourceId}`,
              principalId: localUser.id,
              taskId: task.id,
              resourceRef: s.sourceId,
              documentVersion: s.documentVersion,
              stateFingerprint: s.documentVersion,
              actions: ['page:read_visible_text', 'model:send_excerpts'],
              purpose: `Refetch for ${task.goal}`,
              expiresAt,
            });
          }
          return taskService.rerunTask(
            input.taskId,
            {
              requestId: `ui_refetch_${Date.now()}`,
              changes: input.changes,
              reuseFacts: false,
              sources,
            },
            localUser,
          );
        }
      }

      return taskService.rerunTask(
        input.taskId,
        {
          requestId: `ui_rerun_${Date.now()}`,
          changes: input.changes,
          reuseFacts: input.reuseFacts,
        },
        localUser,
      );
    },
  );

  handleTrusted('tasks:delete', (e, taskId: string) => {
    assertTrustedSender(e);
    taskService.deleteTask(taskId, localUser);
  });

  handleTrusted('runs:get', (e, runId: string) => {
    assertTrustedSender(e);
    return taskService.getRun(runId, localUser);
  });

  handleTrusted('runs:events', (e, runId: string, afterSeq = 0) => {
    assertTrustedSender(e);
    return taskService.getRunEvents(runId, afterSeq, localUser);
  });

  handleTrusted('runs:pause', (e, runId: string) => {
    assertTrustedSender(e);
    return taskService.pauseRun(runId, localUser);
  });

  handleTrusted('runs:resume', (e, runId: string) => {
    assertTrustedSender(e);
    return taskService.resumeRun(runId, localUser);
  });

  handleTrusted('runs:cancel', (e, runId: string) => {
    assertTrustedSender(e);
    return taskService.cancelRun(runId, localUser);
  });

  handleTrusted('artifacts:get', (e, artifactId: string) => {
    assertTrustedSender(e);
    return taskService.getArtifact(artifactId, localUser);
  });

  handleTrusted('artifacts:exportMarkdown', async (e, artifactId: string) => {
    assertTrustedSender(e);
    const art = taskService.getArtifact(artifactId, localUser);
    if (!art.markdown.trim()) return { saved: false };
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '导出 Intra 选型报告',
      defaultPath: `intra-selection-v${art.version}.md`,
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (result.canceled || !result.filePath) {
      return { saved: false };
    }
    writeFileSync(result.filePath, art.markdown, 'utf8');
    return { saved: true, filePath: result.filePath };
  });

  handleTrusted('evidence:get', (e, evidenceId: string) => {
    assertTrustedSender(e);
    return taskService.getEvidence(evidenceId, localUser);
  });

  const toSettingsView = (): ModelSettingsView => {
    const s = ctx.getSettings();
    const key = decryptApiKey(s);
    return {
      mode: s.mode,
      baseUrl: s.baseUrl,
      modelId: s.modelId,
      hasApiKey: Boolean(key) && !modelKeyIssue(s.baseUrl, key),
      temperature: s.temperature,
      customSystemPrompt: s.customSystemPrompt,
      ipcSocketPath: socketPath,
      pairClaudeCmd,
      pairCursorCmd,
    };
  };

  handleTrusted('settings:get', (e) => {
    assertTrustedSender(e);
    return toSettingsView();
  });

  handleTrusted(
    'settings:testConnection',
    async (e, input: { baseUrl: string; modelId: string; apiKey?: string }) => {
      assertTrustedSender(e);
      return testAgentLlmConnection({
        baseUrl: input.baseUrl,
        modelId: input.modelId,
        apiKey: input.apiKey,
        persistedSettings: ctx.getSettings(),
      });
    },
  );

  handleTrusted('settings:setLocale', (e, locale: string) => {
    assertTrustedSender(e);
    ctx.setLocale(locale === 'en' ? 'en' : 'zh-CN');
  });

  handleTrusted('updates:check', (e) => {
    assertTrustedSender(e);
    return checkForAppUpdate({ currentVersion: app.getVersion() });
  });

  handleTrusted('updates:openDownload', async (e, url?: string) => {
    assertTrustedSender(e);
    const target =
      typeof url === 'string' && isAllowedReleaseUrl(url) ? url : INTRA_RELEASES_LATEST_PAGE;
    await shell.openExternal(target);
    return true;
  });

  handleTrusted('settings:update', (e, input: UpdateModelSettingsInput) => {
    assertTrustedSender(e);
    const current = ctx.getSettings();
    const prevEndpoint = normalizeEndpointKey(current.baseUrl);
    const nextBaseUrl = input.baseUrl.trim() || 'https://api.openai.com/v1';
    const nextEndpoint = normalizeEndpointKey(nextBaseUrl);
    const nextModelId = input.modelId.trim() || 'gpt-4o-mini';

    const keysByEndpoint: Record<string, string> = {
      ...(current.encryptedApiKeysByEndpoint ?? {}),
    };
    if (current.encryptedApiKeyBase64) {
      const legacyKey = current.legacyApiKeyEndpoint ?? prevEndpoint;
      if (!keysByEndpoint[legacyKey]) {
        keysByEndpoint[legacyKey] = current.encryptedApiKeyBase64;
      }
    }

    const trimmedKey = input.apiKey?.trim();
    if (trimmedKey || input.mode === 'byok') {
      const issue = modelKeyIssue(nextBaseUrl, trimmedKey || decryptApiKey(current, nextBaseUrl));
      if (issue) throw new Error(issue);
    }
    if (trimmedKey) {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error('系统钥匙串加密不可用，出于安全红线禁止明文落盘保存 API Key。');
      }
      keysByEndpoint[nextEndpoint] = safeStorage
        .encryptString(trimmedKey)
        .toString('base64');
    }

    const nextTemp =
      typeof input.temperature === 'number' && Number.isFinite(input.temperature)
        ? Math.max(0, Math.min(2, input.temperature))
        : current.temperature;
    const nextSystemPrompt =
      typeof input.customSystemPrompt === 'string'
        ? input.customSystemPrompt.slice(0, 1200)
        : current.customSystemPrompt;

    const next: PersistedSettingsFile = {
      mode: input.mode,
      baseUrl: nextBaseUrl,
      modelId: nextModelId,
      temperature: nextTemp,
      customSystemPrompt: nextSystemPrompt,
      encryptedApiKeysByEndpoint: keysByEndpoint,
      encryptedApiKeyBase64: undefined,
      legacyApiKeyEndpoint: undefined,
    };

    ctx.setSettings(next);
    saveSettings(settingsPath, next);
    taskService.setModelAdapter(buildModelAdapter(next));
    agentSession.setCallLlmChat(
      buildAgentLlmChat(next),
      `${next.mode}:${nextEndpoint}:${next.modelId}`,
      buildAgentStructuredChat(next),
    );
    return toSettingsView();
  });

  handleTrusted('ipc:respondApproval', (e, approvalId: string, approved: boolean) => {
    assertTrustedSender(e);
    const resolver = pendingApprovals.get(approvalId);
    if (resolver) {
      pendingApprovals.delete(approvalId);
      resolver(approved);
    }
  });

  handleTrusted('ipc:triggerDemoCall', async (e) => {
    assertTrustedSender(e);
    tabManager.createTab(resolveFixtureUrl('internal_error_console.html'), { activate: true });
    const pairReq = await ipcServer.broker.requestPairing({
      clientLabel: 'Claude Code',
      waitTimeoutMs: 0,
    });
    broadcastAccessControl();
    return { ok: true, error: pairReq.pairingId };
  });
}
