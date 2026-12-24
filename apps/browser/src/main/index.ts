import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, safeStorage } from 'electron';
import { FixtureModelAdapter, OpenAICompatibleModelAdapter, type ModelAdapter } from '@intra/models';
import { PermissionGateway, type Principal } from '@intra/permissions';
import {
  inferTemplateAndDimensions,
  LocalIpcServer,
  RuntimeStore,
  TaskService,
  type ComparePlansConstraints,
  type TaskTemplate,
} from '@intra/runtime';
import { IntraIpcClient } from '@intra/sdk';
import type {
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
  plainApiKeyFallback?: string;
}

let mainWindow: BrowserWindow | null = null;
let tabManager: ElectronTabManager | null = null;
let taskService: TaskService | null = null;
let ipcServer: LocalIpcServer | null = null;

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
    return JSON.parse(readFileSync(settingsPath, 'utf8')) as PersistedSettingsFile;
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
  return settings.plainApiKeyFallback ?? '';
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

async function createMainWindow(): Promise<void> {
  const userDataDir = app.getPath('userData');
  const settingsPath = path.join(userDataDir, 'model-settings.json');
  const socketPath = path.join(userDataDir, 'intra-runtime.sock');

  let currentSettings = loadSettings(settingsPath);
  const store = await createPersistentStore(userDataDir);
  const permissions = new PermissionGateway();

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 14 },
    backgroundColor: '#F7F7F5',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  });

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

  // Crash recovery: transition any non-terminal runs from prior session to `paused` (T09)
  taskService.simulateAppRestart();

  // Stream every RuntimeEvent directly to Waypoint UI
  store.onEvent((ev) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('runs:event', ev);
    }
  });

  // Start restricted local Unix socket IPC server for external `@intra/sdk` agents
  ipcServer = new LocalIpcServer({
    socketPath,
    service: taskService,
    ownerUserId: LOCAL_USER.ownerUserId,
    onApprovalRequired: async (req) => {
      if (!mainWindow || mainWindow.isDestroyed()) return false;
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
  });

  try {
    await ipcServer.start();
  } catch (err) {
    console.warn('[Intra] Local Unix socket server did not bind:', err);
  }

  // Start cleanly with a single modern Intra New Tab (no unstyled test HTML dumped on screen!)
  tabManager.createTab(NEWTAB_URL, {
    activate: true,
  });

  // Register strict IPC handlers verifying trusted shell sender
  const assertTrustedSender = (event: Electron.IpcMainInvokeEvent) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      throw new Error('Untrusted IPC sender rejected.');
    }
  };

  ipcMain.handle('tabs:list', (e) => {
    assertTrustedSender(e);
    return {
      tabs: tabManager!.listTabs(),
      activeTabId: tabManager!.getActiveTabId(),
    };
  });

  ipcMain.handle('tabs:create', (e, url?: string) => {
    assertTrustedSender(e);
    return tabManager!.createTab(url || NEWTAB_URL, { activate: true });
  });

  ipcMain.handle('tabs:openBenchmarkSample', (e) => {
    assertTrustedSender(e);
    const created = [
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
    return created;
  });

  ipcMain.handle('tabs:close', (e, tabId: string) => {
    assertTrustedSender(e);
    tabManager!.closeTab(tabId);
  });

  ipcMain.handle('tabs:activate', (e, tabId: string | null) => {
    assertTrustedSender(e);
    tabManager!.activateTab(tabId);
  });

  ipcMain.handle('tabs:navigate', (e, tabId: string, urlOrQuery: string) => {
    assertTrustedSender(e);
    tabManager!.navigate(tabId, urlOrQuery);
  });

  ipcMain.handle('tabs:goBack', (e, tabId: string) => {
    assertTrustedSender(e);
    tabManager!.goBack(tabId);
  });

  ipcMain.handle('tabs:goForward', (e, tabId: string) => {
    assertTrustedSender(e);
    tabManager!.goForward(tabId);
  });

  ipcMain.handle('tabs:reload', (e, tabId: string) => {
    assertTrustedSender(e);
    tabManager!.reload(tabId);
  });

  ipcMain.handle('tabs:toggleSelected', (e, tabId: string) => {
    assertTrustedSender(e);
    return tabManager!.toggleSelected(tabId);
  });

  ipcMain.handle('tabs:setViewportBounds', (e, bounds: ViewportBounds) => {
    assertTrustedSender(e);
    tabManager!.setViewportBounds(bounds);
  });

  ipcMain.handle('tabs:focusQuote', (e, sourceId: string, exactText?: string) => {
    assertTrustedSender(e);
    return tabManager!.focusSource(sourceId, exactText);
  });

  ipcMain.handle('tasks:list', (e) => {
    assertTrustedSender(e);
    return taskService!.listUserTasks(LOCAL_USER);
  });

  ipcMain.handle(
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

  ipcMain.handle(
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
        // Re-grant current documentVersions when user explicitly clicks "重新读取网页"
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

  ipcMain.handle('tasks:delete', (e, taskId: string) => {
    assertTrustedSender(e);
    taskService!.deleteTask(taskId, LOCAL_USER);
  });

  ipcMain.handle('runs:get', (e, runId: string) => {
    assertTrustedSender(e);
    return taskService!.getRun(runId, LOCAL_USER);
  });

  ipcMain.handle('runs:events', (e, runId: string, afterSeq = 0) => {
    assertTrustedSender(e);
    return taskService!.getRunEvents(runId, afterSeq, LOCAL_USER);
  });

  ipcMain.handle('runs:pause', (e, runId: string) => {
    assertTrustedSender(e);
    return taskService!.pauseRun(runId, LOCAL_USER);
  });

  ipcMain.handle('runs:resume', (e, runId: string) => {
    assertTrustedSender(e);
    return taskService!.resumeRun(runId, LOCAL_USER);
  });

  ipcMain.handle('runs:cancel', (e, runId: string) => {
    assertTrustedSender(e);
    return taskService!.cancelRun(runId, LOCAL_USER);
  });

  ipcMain.handle('artifacts:get', (e, artifactId: string) => {
    assertTrustedSender(e);
    return taskService!.getArtifact(artifactId, LOCAL_USER);
  });

  ipcMain.handle('artifacts:exportMarkdown', async (e, artifactId: string) => {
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

  ipcMain.handle('evidence:get', (e, evidenceId: string) => {
    assertTrustedSender(e);
    return taskService!.getEvidence(evidenceId, LOCAL_USER);
  });

  const toSettingsView = (): ModelSettingsView => ({
    mode: currentSettings.mode,
    baseUrl: currentSettings.baseUrl,
    modelId: currentSettings.modelId,
    hasApiKey: Boolean(decryptApiKey(currentSettings)),
    ipcSocketPath: socketPath,
  });

  ipcMain.handle('settings:get', (e) => {
    assertTrustedSender(e);
    return toSettingsView();
  });

  ipcMain.handle('settings:update', (e, input: UpdateModelSettingsInput) => {
    assertTrustedSender(e);
    const next: PersistedSettingsFile = {
      ...currentSettings,
      mode: input.mode,
      baseUrl: input.baseUrl.trim() || 'https://api.openai.com/v1',
      modelId: input.modelId.trim() || 'gpt-4o-mini',
    };
    if (input.apiKey !== undefined && input.apiKey.trim().length > 0) {
      if (safeStorage.isEncryptionAvailable()) {
        next.encryptedApiKeyBase64 = safeStorage.encryptString(input.apiKey.trim()).toString('base64');
        delete next.plainApiKeyFallback;
      } else {
        next.plainApiKeyFallback = input.apiKey.trim();
      }
    }
    currentSettings = next;
    mkdirSync(path.dirname(settingsPath), { recursive: true });
    writeFileSync(settingsPath, JSON.stringify(currentSettings, null, 2), 'utf8');
    taskService!.setModelAdapter(buildModelAdapter(currentSettings));
    return toSettingsView();
  });

  ipcMain.handle('ipc:respondApproval', (e, approvalId: string, approved: boolean) => {
    assertTrustedSender(e);
    const resolver = pendingApprovals.get(approvalId);
    if (resolver) {
      pendingApprovals.delete(approvalId);
      resolver(approved);
    }
  });

  ipcMain.handle('ipc:triggerDemoCall', async (e) => {
    assertTrustedSender(e);
    try {
      const selectedTabs = tabManager!.listTabs().filter((t) => t.selectedForTask);
      const targetTabs = selectedTabs.length > 0 ? selectedTabs : tabManager!.listTabs().slice(0, 3);
      const client = new IntraIpcClient({
        sendRawLine: (line) => ipcServer!.handleRawJsonLine(line),
        agentId: 'research-agent-local',
        agentLabel: '本地外部研究 Agent (@intra/sdk)',
      });
      await client.tasks.create({
        requestId: `sdk_demo_${Date.now()}`,
        template: 'compare_plans.v1',
        goal: '外部 Agent 请求复用当前已选标签页执行 12 人团队月付选型',
        sources: targetTabs.map((t) => ({
          sourceId: t.id,
          url: t.sanitizedUrl,
          title: t.title,
          tabId: t.id,
          documentVersion: t.documentVersion,
        })),
        constraints: {
          seats: 12,
          monthly_budget_cny: 1200,
          billing: 'monthly',
          required_features: ['guests'],
        },
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  if (process.env['ELECTRON_RENDERER_URL']) {
    await mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL']);
  } else {
    await mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }
}

app.whenReady().then(createMainWindow);

app.on('window-all-closed', () => {
  void ipcServer?.stop();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    void createMainWindow();
  }
});
