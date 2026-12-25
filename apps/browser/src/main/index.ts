import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  safeStorage,
  Tray,
} from 'electron';
import { buildMcpClientConfigSnippet } from '@intra/mcp';
import { FixtureModelAdapter, OpenAICompatibleModelAdapter, type ModelAdapter } from '@intra/models';
import {
  DeclarativePolicyEngine,
  JsonLinesAuditExporter,
  PermissionGateway,
  type DeclarativePolicyRule,
  type Principal,
} from '@intra/permissions';
import {
  inferTemplateAndDimensions,
  LocalIpcServer,
  RuntimeStore,
  SafeBrowserAgentController,
  TaskService,
  type AgentSessionState,
  type ComparePlansConstraints,
  type TaskTemplate,
} from '@intra/runtime';
import { IntraIpcClient } from '@intra/sdk';
import type {
  AccessControlStateView,
  ModelSettingsView,
  PendingExternalApproval,
  UpdateModelSettingsInput,
  ViewportBounds,
} from '../shared/ipc-types.ts';
import { ElectronTabManager, NEWTAB_URL } from './tab-manager.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const LOCAL_USER: Principal = {
  id: 'user_local',
  type: 'user',
  ownerUserId: 'user_local',
  label: 'Local Browser User',
};

interface PersistedSettingsFile {
  mode: 'fixture' | 'byok';
  baseUrl: string;
  modelId: string;
  encryptedApiKeyBase64?: string;
}

interface EncryptedPairedClientsFile {
  encryptedBase64: string;
}

interface StoredPairedClient {
  clientId: string;
  label: string;
  token: string;
  pairedAt: string;
}

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let tabManager: ElectronTabManager | null = null;
let taskService: TaskService | null = null;
let ipcServer: LocalIpcServer | null = null;
let lastPairedConfigJson: string | undefined;

const pendingApprovals = new Map<string, (approved: boolean) => void>();

async function createPersistentStore(userDataDir: string): Promise<RuntimeStore> {
  mkdirSync(userDataDir, { recursive: true });
  try {
    const mod = await import('@intra/runtime');
    const dbPath = path.join(userDataDir, 'intra-runtime.sqlite');
    const store = new mod.SqliteRuntimeStore(dbPath);
    store.purgeExpiredSnapshots();
    return store;
  } catch (err) {
    console.warn('[Intra] Falling back to in-memory RuntimeStore:', err);
    return new RuntimeStore();
  }
}

function loadSettings(settingsPath: string): PersistedSettingsFile {
  if (!existsSync(settingsPath)) {
    return {
      mode: 'fixture',
      baseUrl: 'https://api.openai.com/v1',
      modelId: 'gpt-4o-mini',
    };
  }
  try {
    const raw = JSON.parse(readFileSync(settingsPath, 'utf8')) as PersistedSettingsFile;
    return {
      mode: raw.mode,
      baseUrl: raw.baseUrl,
      modelId: raw.modelId,
      encryptedApiKeyBase64: raw.encryptedApiKeyBase64,
    };
  } catch {
    return {
      mode: 'fixture',
      baseUrl: 'https://api.openai.com/v1',
      modelId: 'gpt-4o-mini',
    };
  }
}

function decryptApiKey(settings: PersistedSettingsFile): string {
  if (settings.encryptedApiKeyBase64 && safeStorage.isEncryptionAvailable()) {
    try {
      return safeStorage.decryptString(Buffer.from(settings.encryptedApiKeyBase64, 'base64'));
    } catch {
      return '';
    }
  }
  return '';
}

function loadEncryptedPairedClients(filePath: string): StoredPairedClient[] {
  if (!existsSync(filePath) || !safeStorage.isEncryptionAvailable()) {
    return [];
  }
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as EncryptedPairedClientsFile;
    if (!parsed.encryptedBase64) return [];
    const plain = safeStorage.decryptString(Buffer.from(parsed.encryptedBase64, 'base64'));
    return JSON.parse(plain) as StoredPairedClient[];
  } catch {
    return [];
  }
}

function saveEncryptedPairedClients(filePath: string, clients: StoredPairedClient[]): void {
  if (!safeStorage.isEncryptionAvailable()) {
    // Refuse plaintext disk persistence of client credentials
    return;
  }
  mkdirSync(path.dirname(filePath), { recursive: true });
  const encryptedBase64 = safeStorage
    .encryptString(JSON.stringify(clients))
    .toString('base64');
  writeFileSync(filePath, JSON.stringify({ encryptedBase64 }, null, 2), 'utf8');
}

function loadEnterprisePolicyRules(filePath: string): DeclarativePolicyRule[] {
  if (!existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
    return Array.isArray(parsed) ? (parsed as DeclarativePolicyRule[]) : [];
  } catch {
    return [];
  }
}

function buildModelAdapter(settings: PersistedSettingsFile): ModelAdapter {
  const apiKey = decryptApiKey(settings);
  if (settings.mode === 'byok' && settings.baseUrl && settings.modelId) {
    return new OpenAICompatibleModelAdapter({
      baseUrl: settings.baseUrl,
      apiKey,
      modelId: settings.modelId,
    });
  }
  return new FixtureModelAdapter();
}

function resolveStarterFixtureUrl(fileName: string): string {
  const candidates = [
    path.resolve(__dirname, '../../../../benchmarks/fixtures', fileName),
    path.resolve(process.cwd(), '../../benchmarks/fixtures', fileName),
    path.resolve(process.cwd(), 'benchmarks/fixtures', fileName),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return pathToFileURL(candidate).toString();
    }
  }
  return 'https://example.com';
}

function resolveMcpCliScriptPath(): string {
  const candidates = [
    path.resolve(__dirname, '../../../../packages/mcp-server/src/cli.ts'),
    path.resolve(process.cwd(), '../../packages/mcp-server/src/cli.ts'),
    path.resolve(process.cwd(), 'packages/mcp-server/src/cli.ts'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0]!;
}

function popOpenWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.focus();
}

function setupMenuBarTray(): void {
  if (tray) return;
  tray = new Tray(nativeImage.createEmpty());
  tray.setTitle('Intra');
  tray.setToolTip('Intra · 本地浏览器访问控制与单次证据交付');
  const menu = Menu.buildFromTemplate([
    {
      label: '打开 Intra 审批与浏览窗口',
      click: () => popOpenWindow(),
    },
    {
      label: '打开脱敏报错监控样本 (ISSUE-48291)',
      click: () => {
        popOpenWindow();
        tabManager?.createTab(
          resolveStarterFixtureUrl('fixture-error-dashboard-sanitized.html'),
          { activate: true },
        );
      },
    },
    { type: 'separator' },
    {
      label: '退出 Intra',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

async function createMainWindow(): Promise<void> {
  const userDataDir = app.getPath('userData');
  const settingsPath = path.join(userDataDir, 'model-settings.json');
  const pairedClientsPath = path.join(userDataDir, 'paired-clients.enc.json');
  const policyRulesPath = path.join(userDataDir, 'policy-rules.json');
  const auditStreamPath = path.join(userDataDir, 'audit-stream.jsonl');
  const socketPath = path.join(userDataDir, 'intra-runtime.sock');
  const mcpCliScriptPath = resolveMcpCliScriptPath();
  const quotedCli = JSON.stringify(mcpCliScriptPath);
  const pairClaudeCmd = `node --experimental-strip-types ${quotedCli} pair --target claude`;
  const pairCursorCmd = `node --experimental-strip-types ${quotedCli} pair --target cursor`;

  let currentSettings = loadSettings(settingsPath);
  const store = await createPersistentStore(userDataDir);
  const policyEngine = new DeclarativePolicyEngine(loadEnterprisePolicyRules(policyRulesPath));
  const auditExporter = new JsonLinesAuditExporter((jsonLine) => {
    try {
      mkdirSync(path.dirname(auditStreamPath), { recursive: true });
      appendFileSync(auditStreamPath, `${jsonLine}\n`, 'utf8');
      chmodSync(auditStreamPath, 0o600);
    } catch {
      // Best-effort local JSONL SIEM stream; never crashes approval path
    }
  });
  const permissions = new PermissionGateway({ policyEngine, auditExporter });

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 14 },
    backgroundColor: '#fafafa',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  });

  setupMenuBarTray();

  // Keep resident in macOS menu bar on window close unless explicitly quitting
  mainWindow.on('close', (e) => {
    if (!isQuitting && process.platform === 'darwin') {
      e.preventDefault();
      // Wipe any unapproved ephemeral candidate previews on window hide
      ipcServer?.broker.wipeUnapprovedCandidates();
      mainWindow?.hide();
    }
  });

  const buildAccessControlState = (): AccessControlStateView => {
    const broker = ipcServer?.broker;
    const allReqs = broker?.listActiveRequests() ?? [];
    const waitingRequests = allReqs.filter((r) => r.status === 'waiting_user');
    const lockedRequests = allReqs.filter((r) => r.status === 'approved_ready');
    const firstWaiting = waitingRequests[0];
    return {
      pendingPairings: broker?.listPendingPairings() ?? [],
      pairedClients: broker?.listPairedClients() ?? [],
      waitingRequests,
      lockedRequests,
      activePreview: firstWaiting ? broker!.getCandidatePreview(firstWaiting.requestId) : null,
      deliveryAudits: broker?.listDeliveryAudits().slice(0, 30) ?? [],
      activityFeed: broker?.listActivityFeed(30) ?? [],
      funnelMetrics: broker?.getFunnelMetrics(),
      policyRuleCount: policyEngine.listRules().length,
      registeredProfileCount: broker?.getRegisteredProfileCount() ?? 0,
      frozen: broker?.isFrozen() ?? false,
      pairClaudeCmd,
      pairCursorCmd,
      lastPairedConfigJson,
    };
  };

  const broadcastAccessControl = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('ac:stateUpdated', buildAccessControlState());
  };

  const broadcastTabs = () => {
    if (!mainWindow || mainWindow.isDestroyed() || !tabManager) return;
    mainWindow.webContents.send('tabs:updated', {
      tabs: tabManager.listTabs(),
      activeTabId: tabManager.getActiveTabId(),
    });
  };

  tabManager = new ElectronTabManager(mainWindow, broadcastTabs);
  taskService = new TaskService({
    store,
    permissions,
    browserEngine: tabManager,
    modelAdapter: buildModelAdapter(currentSettings),
  });

  taskService.simulateAppRestart();

  store.onEvent((ev) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('runs:event', ev);
    }
  });

  const broadcastAgentSession = (state: AgentSessionState) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('agent:stateUpdated', state);
  };

  const agentSession = new SafeBrowserAgentController({
    permissions,
    getBrowserEngine: () => tabManager!,
    isFrozen: () => ipcServer?.broker.isFrozen() ?? false,
    ownerUserId: LOCAL_USER.ownerUserId,
    resolveStarterErrorUrl: () =>
      resolveStarterFixtureUrl('fixture-error-dashboard-sanitized.html'),
    callLlmChat:
      currentSettings.mode === 'byok' && decryptApiKey(currentSettings)
        ? async (systemPrompt, userPrompt) => {
            const apiKey = decryptApiKey(currentSettings);
            const url = `${currentSettings.baseUrl.replace(/\/+$/, '')}/chat/completions`;
            const resp = await fetch(url, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${apiKey}`,
              },
              body: JSON.stringify({
                model: currentSettings.modelId,
                messages: [
                  { role: 'system', content: systemPrompt },
                  { role: 'user', content: userPrompt },
                ],
                temperature: 0.1,
              }),
            });
            const data = (await resp.json()) as {
              choices?: Array<{ message?: { content?: string } }>;
            };
            return data.choices?.[0]?.message?.content ?? '{"nextAction":{"type":"done"},"reply":"已完成查看。"}';
          }
        : undefined,
    onStateChanged: broadcastAgentSession,
  });

  ipcServer = new LocalIpcServer({
    socketPath,
    service: taskService,
    agentSession,
    ownerUserId: LOCAL_USER.ownerUserId,
    requireAuthToken: true,
    onApprovalRequired: async (req) => {
      if (!mainWindow || mainWindow.isDestroyed()) return false;
      popOpenWindow();
      const approvalId = `appr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const payload: PendingExternalApproval = {
        approvalId,
        agentId: req.principal.id,
        agentLabel: req.principal.label,
        goal: req.goal ?? '请求跨网页选型任务',
        sourceIds: req.sourceIds ?? [],
      };
      mainWindow.webContents.send('ipc:approvalRequired', payload);
      return new Promise<boolean>((resolve) => {
        pendingApprovals.set(approvalId, resolve);
        setTimeout(() => {
          if (pendingApprovals.has(approvalId)) {
            pendingApprovals.delete(approvalId);
            resolve(false);
          }
        }, 60_000);
      });
    },
    onPairingRequested: () => {
      popOpenWindow();
      broadcastAccessControl();
    },
    onReadRequested: async (req) => {
      popOpenWindow();
      const activeTabId = tabManager?.getActiveTabId();
      const activeTab = activeTabId ? tabManager?.getTabInfo(activeTabId) : undefined;
      if (activeTab && !activeTab.isNewTab) {
        try {
          const preview = await ipcServer?.broker.prepareCandidatePreview(
            req.requestId,
            activeTab.id,
          );
          if (preview?.payload) {
            void tabManager!.setAirlockOverlay(
              activeTab.id,
              'auto',
              undefined,
              preview.recipient,
            );
          }
        } catch {
          // Let user select tab manually in UI
        }
      }
      broadcastAccessControl();
    },
    onStateChanged: () => {
      broadcastAccessControl();
    },
  });

  // Restore user-confirmed paired clients from OS Keychain encrypted storage
  for (const saved of loadEncryptedPairedClients(pairedClientsPath)) {
    ipcServer.broker.restorePairedClient(saved);
  }

  try {
    await ipcServer.start();
  } catch (err) {
    console.warn('[Intra] Local Unix socket server did not bind:', err);
  }

  tabManager.createTab(NEWTAB_URL, { activate: true });

  const assertTrustedSender = (event: Electron.IpcMainInvokeEvent) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      throw new Error('Untrusted IPC sender rejected.');
    }
  };

  const handleTrusted: typeof ipcMain.handle = (channel, listener) => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, listener);
  };

  handleTrusted('tabs:list', (e) => {
    assertTrustedSender(e);
    return {
      tabs: tabManager!.listTabs(),
      activeTabId: tabManager!.getActiveTabId(),
    };
  });

  handleTrusted('tabs:create', (e, url?: string, partition?: string) => {
    assertTrustedSender(e);
    return tabManager!.createTab(url || NEWTAB_URL, { activate: true, partition });
  });

  handleTrusted('tabs:openBenchmarkSample', (e) => {
    assertTrustedSender(e);
    return [
      tabManager!.createTab(resolveStarterFixtureUrl('page_a.html'), {
        selected: true,
        activate: true,
      }),
      tabManager!.createTab(resolveStarterFixtureUrl('page_b.html'), {
        selected: true,
        activate: false,
      }),
      tabManager!.createTab(resolveStarterFixtureUrl('page_c.html'), {
        selected: true,
        activate: false,
      }),
    ];
  });

  handleTrusted('tabs:openErrorConsoleSample', (e) => {
    assertTrustedSender(e);
    const mainSample = tabManager!.createTab(
      resolveStarterFixtureUrl('fixture-error-dashboard-sanitized.html'),
      { activate: true },
    );
    tabManager!.createTab(resolveStarterFixtureUrl('internal_error_console.html'), {
      activate: false,
    });
    return mainSample;
  });

  handleTrusted('tabs:close', (e, tabId: string) => {
    assertTrustedSender(e);
    tabManager!.closeTab(tabId);
  });

  handleTrusted('tabs:activate', (e, tabId: string | null) => {
    assertTrustedSender(e);
    tabManager!.activateTab(tabId);
  });

  handleTrusted('tabs:navigate', (e, tabId: string, urlOrQuery: string) => {
    assertTrustedSender(e);
    tabManager!.navigate(tabId, urlOrQuery);
  });

  handleTrusted('tabs:goBack', (e, tabId: string) => {
    assertTrustedSender(e);
    tabManager!.goBack(tabId);
  });

  handleTrusted('tabs:goForward', (e, tabId: string) => {
    assertTrustedSender(e);
    tabManager!.goForward(tabId);
  });

  handleTrusted('tabs:reload', (e, tabId: string) => {
    assertTrustedSender(e);
    tabManager!.reload(tabId);
  });

  handleTrusted('tabs:toggleSelected', (e, tabId: string) => {
    assertTrustedSender(e);
    return tabManager!.toggleSelected(tabId);
  });

  handleTrusted('tabs:setViewportBounds', (e, bounds: ViewportBounds) => {
    assertTrustedSender(e);
    tabManager!.setViewportBounds(bounds);
  });

  handleTrusted(
    'tabs:setAirlockOverlay',
    (e, tabId: string, mode: 'auto' | 'landmark' | 'clear') => {
      assertTrustedSender(e);
      return tabManager!.setAirlockOverlay(tabId, mode);
    },
  );

  handleTrusted('tabs:focusQuote', (e, sourceId: string, exactText?: string) => {
    assertTrustedSender(e);
    return tabManager!.focusSource(sourceId, exactText);
  });

  handleTrusted('tasks:list', (e) => {
    assertTrustedSender(e);
    return taskService!.listUserTasks(LOCAL_USER);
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
        .map((id) => tabManager!.getTabInfo(id))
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
          principalId: LOCAL_USER.id,
          taskId: '*',
          resourceRef: tab.id,
          documentVersion: tab.documentVersion,
          stateFingerprint: tab.documentVersion,
          actions: ['page:read_visible_text', 'model:send_excerpts'],
          purpose: input.goal,
          expiresAt,
        });
      }

      return taskService!.createTask(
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
        LOCAL_USER,
      );
    },
  );

  handleTrusted(
    'tasks:rerun',
    async (
      e,
      input: {
        taskId: string;
        changes: Partial<ComparePlansConstraints>;
        reuseFacts: boolean;
      },
    ) => {
      assertTrustedSender(e);
      if (!input.reuseFacts) {
        const task = taskService!.store.getTask(input.taskId);
        if (task) {
          const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
          const refreshedSources = task.sources.map((s) => {
            const liveTab = tabManager!.getTabInfo(s.sourceId);
            const docVer = liveTab?.documentVersion ?? s.documentVersion;
            permissions.addGrant({
              id: `grant_refetch_${Date.now()}_${s.sourceId}`,
              principalId: LOCAL_USER.id,
              taskId: task.id,
              resourceRef: s.sourceId,
              documentVersion: docVer,
              stateFingerprint: docVer,
              actions: ['page:read_visible_text', 'model:send_excerpts'],
              purpose: `Refetch for ${task.goal}`,
              expiresAt,
            });
            return {
              ...s,
              documentVersion: docVer,
              url: liveTab?.sanitizedUrl ?? s.url,
              title: liveTab?.title ?? s.title,
            };
          });
          return taskService!.rerunTask(
            input.taskId,
            {
              requestId: `ui_refetch_${Date.now()}`,
              changes: input.changes,
              reuseFacts: false,
              sources: refreshedSources,
            },
            LOCAL_USER,
          );
        }
      }

      return taskService!.rerunTask(
        input.taskId,
        {
          requestId: `ui_rerun_${Date.now()}`,
          changes: input.changes,
          reuseFacts: input.reuseFacts,
        },
        LOCAL_USER,
      );
    },
  );

  handleTrusted('tasks:delete', (e, taskId: string) => {
    assertTrustedSender(e);
    taskService!.deleteTask(taskId, LOCAL_USER);
  });

  handleTrusted('runs:get', (e, runId: string) => {
    assertTrustedSender(e);
    return taskService!.getRun(runId, LOCAL_USER);
  });

  handleTrusted('runs:events', (e, runId: string, afterSeq = 0) => {
    assertTrustedSender(e);
    return taskService!.getRunEvents(runId, afterSeq, LOCAL_USER);
  });

  handleTrusted('runs:pause', (e, runId: string) => {
    assertTrustedSender(e);
    return taskService!.pauseRun(runId, LOCAL_USER);
  });

  handleTrusted('runs:resume', (e, runId: string) => {
    assertTrustedSender(e);
    return taskService!.resumeRun(runId, LOCAL_USER);
  });

  handleTrusted('runs:cancel', (e, runId: string) => {
    assertTrustedSender(e);
    return taskService!.cancelRun(runId, LOCAL_USER);
  });

  handleTrusted('artifacts:get', (e, artifactId: string) => {
    assertTrustedSender(e);
    return taskService!.getArtifact(artifactId, LOCAL_USER);
  });

  handleTrusted('artifacts:exportMarkdown', async (e, artifactId: string) => {
    assertTrustedSender(e);
    const art = taskService!.getArtifact(artifactId, LOCAL_USER);
    const result = await dialog.showSaveDialog(mainWindow!, {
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
    return taskService!.getEvidence(evidenceId, LOCAL_USER);
  });

  const toSettingsView = (): ModelSettingsView => ({
    mode: currentSettings.mode,
    baseUrl: currentSettings.baseUrl,
    modelId: currentSettings.modelId,
    hasApiKey: Boolean(decryptApiKey(currentSettings)),
    ipcSocketPath: socketPath,
    pairClaudeCmd,
    pairCursorCmd,
  });

  handleTrusted('settings:get', (e) => {
    assertTrustedSender(e);
    return toSettingsView();
  });

  handleTrusted('settings:update', (e, input: UpdateModelSettingsInput) => {
    assertTrustedSender(e);
    const next: PersistedSettingsFile = {
      ...currentSettings,
      mode: input.mode,
      baseUrl: input.baseUrl.trim() || 'https://api.openai.com/v1',
      modelId: input.modelId.trim() || 'gpt-4o-mini',
    };
    if (input.apiKey !== undefined && input.apiKey.trim().length > 0) {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error('系统钥匙串加密不可用，出于安全红线禁止明文落盘保存 API Key。');
      }
      next.encryptedApiKeyBase64 = safeStorage
        .encryptString(input.apiKey.trim())
        .toString('base64');
    }
    currentSettings = next;
    mkdirSync(path.dirname(settingsPath), { recursive: true });
    writeFileSync(settingsPath, JSON.stringify(currentSettings, null, 2), 'utf8');
    taskService!.setModelAdapter(buildModelAdapter(currentSettings));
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

  // ===== v0.1 Single-Use Snapshot Access Control Handlers =====

  handleTrusted('ac:getState', (e) => {
    assertTrustedSender(e);
    return buildAccessControlState();
  });

  handleTrusted('ac:confirmPairing', (e, pairingId: string, approved: boolean) => {
    assertTrustedSender(e);
    const res = ipcServer!.broker.confirmPairing(pairingId, approved);
    if (res.approved && res.token) {
      saveEncryptedPairedClients(
        pairedClientsPath,
        ipcServer!.broker.exportPairedClientsForKeychain(),
      );
      lastPairedConfigJson = buildMcpClientConfigSnippet({
        cliScriptPath: mcpCliScriptPath,
        socketPath,
        authToken: res.token,
        agentLabel: res.label ?? 'Claude Code',
      });
    }
    broadcastAccessControl();
    return { approved: res.approved, mcpConfigJson: lastPairedConfigJson };
  });

  handleTrusted('ac:revokeClient', (e, clientId: string) => {
    assertTrustedSender(e);
    const ok = ipcServer!.broker.revokePairedClient(clientId);
    saveEncryptedPairedClients(
      pairedClientsPath,
      ipcServer!.broker.exportPairedClientsForKeychain(),
    );
    broadcastAccessControl();
    return ok;
  });

  handleTrusted(
    'ac:preparePreview',
    async (e, requestId: string, tabId: string, mode?: 'auto' | 'landmark') => {
      assertTrustedSender(e);
      const preview = await ipcServer!.broker.prepareCandidatePreview(requestId, tabId, undefined, {
        extractionMode: mode ?? 'auto',
      });
      if (preview.payload) {
        void tabManager!.setAirlockOverlay(
          tabId,
          mode === 'landmark' ? 'landmark' : 'auto',
          undefined,
          preview.recipient,
        );
      } else {
        void tabManager!.setAirlockOverlay(tabId, 'clear');
      }
      return preview;
    },
  );

  handleTrusted('ac:updateFields', (e, requestId: string, selectedFieldKeys: string[]) => {
    assertTrustedSender(e);
    return ipcServer!.broker.updateCandidateFields(requestId, selectedFieldKeys);
  });

  handleTrusted('ac:checkFreshness', (e, requestId: string) => {
    assertTrustedSender(e);
    return ipcServer!.broker.checkCandidateFreshness(requestId);
  });

  handleTrusted('ac:approveOnce', async (e, requestId: string, previewHash: string) => {
    assertTrustedSender(e);
    const res = await ipcServer!.broker.approveOnce(requestId, previewHash);
    const activeId = tabManager?.getActiveTabId();
    if (activeId) void tabManager!.setAirlockOverlay(activeId, 'clear');
    return res;
  });

  handleTrusted(
    'ac:rejectOrStop',
    (e, requestId: string, mode: 'rejected' | 'cancelled' = 'rejected') => {
      assertTrustedSender(e);
      const activeId = tabManager?.getActiveTabId();
      if (activeId) void tabManager!.setAirlockOverlay(activeId, 'clear');
      return ipcServer!.broker.rejectOrStopByUser(requestId, mode);
    },
  );

  handleTrusted('ac:setFrozen', async (e, frozen: boolean) => {
    assertTrustedSender(e);
    const res = ipcServer!.broker.setFrozen(frozen);
    if (frozen) {
      const activeId = tabManager?.getActiveTabId();
      if (activeId) await tabManager!.setAirlockOverlay(activeId, 'clear');
    }
    broadcastAccessControl();
    return res;
  });

  handleTrusted('ac:locateEvidence', (e, evidenceId: string) => {
    assertTrustedSender(e);
    return ipcServer!.broker.locateEvidence(null, evidenceId);
  });

  handleTrusted('ac:pauseForLogin', (e, requestId: string) => {
    assertTrustedSender(e);
    const ok = ipcServer!.broker.pauseForManualLogin(requestId);
    broadcastAccessControl();
    return ok;
  });

  handleTrusted('ac:exportDiagnostics', async (e) => {
    assertTrustedSender(e);
    const metrics = ipcServer!.broker.getFunnelMetrics();
    const res = await dialog.showSaveDialog(mainWindow!, {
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

  handleTrusted('ac:clearLocalRecords', (e) => {
    assertTrustedSender(e);
    ipcServer!.broker.clearLocalRecords();
    broadcastAccessControl();
  });

  // ===== v0.2 Safe Controlled Browser Agent Session Handlers (Plan, Takeover & AI Chat) =====

  handleTrusted('agent:getState', (e) => {
    assertTrustedSender(e);
    return agentSession.getState();
  });

  handleTrusted('agent:sendChat', (e, goal: string, tabId?: string) => {
    assertTrustedSender(e);
    return agentSession.runChatGoal(goal, tabId);
  });

  handleTrusted('agent:takeOver', (e) => {
    assertTrustedSender(e);
    return agentSession.takeOver();
  });

  handleTrusted('agent:resume', (e) => {
    assertTrustedSender(e);
    return agentSession.resumeFromTakeover();
  });

  handleTrusted('agent:stop', (e) => {
    assertTrustedSender(e);
    return agentSession.stopSession();
  });

  handleTrusted('agent:rewind', (e, stepId: string) => {
    assertTrustedSender(e);
    return agentSession.rewindToStep(stepId);
  });

  handleTrusted('agent:clear', (e) => {
    assertTrustedSender(e);
    return agentSession.clearChat();
  });

  handleTrusted('ac:triggerSimulatedRead', async (e) => {
    assertTrustedSender(e);
    // Open simulated internal error console if no real tab is open
    const realTabs = tabManager!.listTabs().filter((t) => !t.isNewTab);
    if (realTabs.length === 0) {
      tabManager!.createTab(
        resolveStarterFixtureUrl('fixture-error-dashboard-sanitized.html'),
        { activate: true },
      );
    }

    const demoToken = 'intra_pair_local_demo_claude_code';
    const existingDemo = ipcServer!.broker
      .listPairedClients()
      .find((c) => c.clientId === 'claude_code_demo');
    if (!existingDemo) {
      ipcServer!.broker.restorePairedClient({
        clientId: 'claude_code_demo',
        label: 'Claude Code',
        token: demoToken,
      });
    }

    const client = new IntraIpcClient({
      sendRawLine: (line) => ipcServer!.handleRawJsonLine(line),
      authToken: demoToken,
      agentId: 'claude_code_demo',
      agentLabel: 'Claude Code',
    });

    // Fire non-blocking read request (`waitTimeoutMs: 0`) and let user experience Section 3.3 preview
    const started = await client.delivery.requestRead({
      purpose: '排查支付失败的调用路径',
      waitTimeoutMs: 0,
    });
    return { ok: true, message: `已收到读取请求 (${started.requestId})` };
  });

  handleTrusted('ipc:triggerDemoCall', async (e) => {
    assertTrustedSender(e);
    return ipcRendererFallbackDemo();
  });

  async function ipcRendererFallbackDemo() {
    tabManager!.createTab(resolveStarterFixtureUrl('internal_error_console.html'), {
      activate: true,
    });
    const pairReq = await ipcServer!.broker.requestPairing({
      clientLabel: 'Claude Code',
      waitTimeoutMs: 0,
    });
    broadcastAccessControl();
    return { ok: true, error: pairReq.pairingId };
  }

  if (process.env['ELECTRON_RENDERER_URL']) {
    await mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL']);
  } else {
    await mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }
}

app.on('before-quit', () => {
  isQuitting = true;
});

app.whenReady().then(createMainWindow);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    void ipcServer?.stop();
    app.quit();
  }
});

app.on('activate', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    popOpenWindow();
  } else if (BrowserWindow.getAllWindows().length === 0) {
    void createMainWindow();
  }
});
