import { appendFileSync, chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, ipcMain, Menu, nativeImage, Tray } from 'electron';
import {
  DeclarativePolicyEngine,
  JsonLinesAuditExporter,
  PermissionGateway,
  type Principal,
} from '@intra/permissions';
import {
  LocalIpcServer,
  SafeBrowserAgentController,
  ActivityEventLog,
  EgressGateway,
  TaskService,
  type AgentSessionState,
} from '@intra/runtime';
import type {
  AccessControlStateView,
  AppLocale,
  FindInPageResult,
  PendingExternalApproval,
  ShellShortcutAction,
} from '../shared/ipc-types.ts';
import { registerControlPlaneIpc } from './ipc/register-control-plane-ipc.ts';
import { DEMO_CLIENT_ID } from '../shared/ipc-types.ts';
import { registerTabsIpc } from './ipc/register-tabs-ipc.ts';
import { registerTasksAndSettingsIpc } from './ipc/register-tasks-ipc.ts';
import type { MainIpcContext } from './ipc/types.ts';
import {
  buildAgentLlmChat,
  buildAgentStructuredChat,
  buildModelAdapter,
  createPersistentStore,
  loadEncryptedPairedClients,
  loadEnterprisePolicyRules,
  loadSettings,
  normalizeEndpointKey,
  resolveIntraIpcPath,
  resolveMcpCliScriptPath,
  resolveStarterFixtureUrl,
  resolveTrayIconPath,
} from './storage.ts';
import { ElectronTabManager, NEWTAB_URL } from './tab-manager.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const LOCAL_USER: Principal = {
  id: 'user_local',
  type: 'user',
  ownerUserId: 'user_local',
  label: 'Local Browser User',
};

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let currentLocale: AppLocale = 'zh-CN';
let tabManager: ElectronTabManager | null = null;
let taskService: TaskService | null = null;
let ipcServer: LocalIpcServer | null = null;
let lastPairedConfigJson: string | undefined;

const pendingApprovals = new Map<string, (approved: boolean) => void>();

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

function updateTrayMenu(): void {
  if (!tray) return;
  const isEn = currentLocale === 'en';
  tray.setToolTip(
    isEn
      ? 'Intra · Zero-Trust Browser Access Control & Single-Use Evidence'
      : 'Intra · 本地浏览器访问控制与单次证据交付',
  );
  const menu = Menu.buildFromTemplate([
    {
      label: isEn ? 'Open Intra Window' : '打开 Intra 审批与浏览窗口',
      click: () => popOpenWindow(),
    },
    {
      label: isEn
        ? 'Open Sanitized Error Sample (ISSUE-48291)'
        : '打开脱敏报错监控样本 (ISSUE-48291)',
      click: () => {
        popOpenWindow();
        tabManager?.createTab(
          resolveStarterFixtureUrl(__dirname, 'fixture-error-dashboard-sanitized.html'),
          { activate: true },
        );
      },
    },
    { type: 'separator' },
    {
      label: isEn ? 'Quit Intra' : '退出 Intra',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

function setupMenuBarTray(): void {
  if (tray) return;
  if (process.platform === 'darwin') {
    tray = new Tray(nativeImage.createEmpty());
    tray.setTitle('Intra');
  } else {
    const iconPath = resolveTrayIconPath(__dirname);
    const icon = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
    tray = new Tray(icon);
    tray.on('click', () => popOpenWindow());
  }
  updateTrayMenu();
}

function dispatchShortcut(action: ShellShortcutAction): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('shell:shortcut', action);
}

function setupApplicationMenu(): void {
  const isEn = currentLocale === 'en';
  const isMac = process.platform === 'darwin';
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name || 'Intra',
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const },
            ],
          },
        ]
      : []),
    {
      label: isEn ? 'Edit' : '编辑',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: isEn ? 'File' : '文件',
      submenu: [
        {
          label: isEn ? 'New Tab' : '新建标签页',
          accelerator: 'CmdOrCtrl+T',
          click: () => dispatchShortcut('new-tab'),
        },
        {
          label: isEn ? 'Close Tab' : '关闭标签页',
          accelerator: 'CmdOrCtrl+W',
          click: () => dispatchShortcut('close-tab'),
        },
        {
          label: isEn ? 'Reopen Closed Tab' : '恢复已关闭标签页',
          accelerator: 'CmdOrCtrl+Shift+T',
          click: () => dispatchShortcut('reopen-tab'),
        },
        { type: 'separator' },
        {
          label: isEn ? 'Focus Address Bar' : '聚焦地址栏',
          accelerator: 'CmdOrCtrl+L',
          click: () => dispatchShortcut('focus-address'),
        },
        {
          label: isEn ? 'Find in Page' : '页内查找',
          accelerator: 'CmdOrCtrl+F',
          click: () => dispatchShortcut('toggle-find'),
        },
      ],
    },
    {
      label: isEn ? 'View' : '视图',
      submenu: [
        {
          label: isEn ? 'Reload' : '刷新页面',
          accelerator: 'CmdOrCtrl+R',
          click: () => dispatchShortcut('reload-tab'),
        },
        {
          label: isEn ? 'Back' : '后退',
          accelerator: 'CmdOrCtrl+[',
          click: () => dispatchShortcut('go-back'),
        },
        {
          label: isEn ? 'Forward' : '前进',
          accelerator: 'CmdOrCtrl+]',
          click: () => dispatchShortcut('go-forward'),
        },
        { type: 'separator' },
        {
          label: isEn ? 'Zoom In' : '放大',
          accelerator: 'CmdOrCtrl+=',
          click: () => dispatchShortcut('zoom-in'),
        },
        {
          label: isEn ? 'Zoom Out' : '缩小',
          accelerator: 'CmdOrCtrl+-',
          click: () => dispatchShortcut('zoom-out'),
        },
        {
          label: isEn ? 'Actual Size (100%)' : '实际大小 (100%)',
          accelerator: 'CmdOrCtrl+0',
          click: () => dispatchShortcut('zoom-reset'),
        },
        { type: 'separator' },
        {
          label: isEn ? 'Toggle AI Panel' : '切换右侧 AI 面板',
          accelerator: 'CmdOrCtrl+K',
          click: () => dispatchShortcut('toggle-chat'),
        },
        {
          label: isEn ? 'Switch Workspace' : '切换账号工作区',
          accelerator: 'Alt+S',
          click: () => dispatchShortcut('switch-space'),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function createMainWindow(): Promise<void> {
  const userDataDir = app.getPath('userData');
  const settingsPath = path.join(userDataDir, 'model-settings.json');
  const pairedClientsPath = path.join(userDataDir, 'paired-clients.enc.json');
  const policyRulesPath = path.join(userDataDir, 'policy-rules.json');
  const auditStreamPath = path.join(userDataDir, 'audit-stream.jsonl');
  const socketPath = resolveIntraIpcPath(userDataDir);
  const mcpCliScriptPath = resolveMcpCliScriptPath(__dirname);
  const quotedCli = JSON.stringify(mcpCliScriptPath);
  const nodeRunPrefix = mcpCliScriptPath.endsWith('.ts')
    ? 'node --experimental-strip-types '
    : 'node ';
  const pairClaudeCmd = `${nodeRunPrefix}${quotedCli} pair --target claude`;
  const pairCursorCmd = `${nodeRunPrefix}${quotedCli} pair --target cursor`;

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

  const isRecordingFrames = Boolean(process.env['INTRA_RECORD_FRAMES_DIR']);

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    ...(process.platform === 'darwin'
      ? isRecordingFrames
        ? {
            titleBarStyle: 'hiddenInset' as const,
            trafficLightPosition: { x: 15, y: 15 },
            backgroundColor: '#f4f5f7',
          }
        : {
            titleBarStyle: 'hiddenInset' as const,
            trafficLightPosition: { x: 15, y: 15 },
            vibrancy: 'under-window' as const,
            visualEffectState: 'followWindow' as const,
            backgroundColor: '#00000000',
          }
      : process.platform === 'win32'
        ? {
            titleBarStyle: 'hidden' as const,
            titleBarOverlay: {
              color: '#f7f7f8',
              symbolColor: '#18181b',
              height: 42,
            },
            backgroundColor: '#f7f7f8',
          }
        : {
            backgroundColor: '#f4f4f6',
          }),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  });

  setupMenuBarTray();
  setupApplicationMenu();

  // Keep resident in macOS menu bar on window close unless explicitly quitting
  mainWindow.on('close', (e) => {
    if (!isQuitting && process.platform === 'darwin') {
      e.preventDefault();
      // Wipe any unapproved ephemeral candidate previews on window hide
      ipcServer?.broker.wipeUnapprovedCandidates();
      void tabManager?.clearAirlockOverlays();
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
      pairedClients: broker?.listPairedClients().filter((c) => c.clientId !== DEMO_CLIENT_ID) ?? [],
      waitingRequests,
      lockedRequests,
      activePreview: firstWaiting ? broker!.getCandidatePreview(firstWaiting.requestId) : null,
      deliveryAudits: broker?.listDeliveryAudits().slice(0, 30) ?? [],
      taskResults: broker?.listTaskResults() ?? [],
      activityFeed: broker?.listActivityFeed(30) ?? [],
      funnelMetrics: broker?.getFunnelMetrics(),
      policyRuleCount: policyEngine.listRules().length,
      registeredProfileCount: broker?.getRegisteredProfileCount() ?? 0,
      securityAlerts: broker?.listSecurityAlerts().slice(0, 10) ?? [],
      lineageSummary: broker?.getLineageSummary(),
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

  const broadcastFindResult = (result: FindInPageResult) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('tabs:findResult', result);
  };

  tabManager = new ElectronTabManager(mainWindow, broadcastTabs, broadcastFindResult,
    (tabId, crashed) => {
      ipcServer?.broker.releaseClosedTab(tabId, crashed);
      if (crashed) ipcServer?.agentSession.handleTabCrash(tabId);
    });
  // One unified zero-body event stream shared by the agent controller and the delivery broker,
  // and one EgressGateway guarding every runtime-initiated outbound channel (models, page writes).
  const activityLog = new ActivityEventLog();
  // Push each zero-body event to the trusted renderer; it re-syncs by seq if any are missed.
  activityLog.subscribe((event) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('agent:activityEvent', event);
  });
  const egressGateway = new EgressGateway({
    activityLog,
    isFrozen: () => ipcServer?.broker.isFrozen() ?? false,
  });
  taskService = new TaskService({
    store,
    permissions,
    browserEngine: tabManager,
    modelAdapter: buildModelAdapter(currentSettings),
    egressGateway,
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

  // Only the opt-in development launcher supplies an isolated, pinned checkout.
  const issueProfile = process.env.INTRA_E2E_PROFILE;
  const issueProject = !app.isPackaged && issueProfile && userDataDir === issueProfile &&
    process.env.INTRA_ISSUE_WORKSPACE === path.join(issueProfile, 'cherry')
    ? (await import(new URL('../../../../scripts/cherry-project.mjs', import.meta.url).href))
        .cherryProject(issueProfile, process.env)
    : undefined;
  const agentSession = new SafeBrowserAgentController({
    issueProject,
    activityLog,
    egressGateway,
    modelContextKey:
      currentSettings.mode === 'byok'
        ? `byok:${normalizeEndpointKey(currentSettings.baseUrl)}:${currentSettings.modelId}`
        : undefined,
    permissions,
    getBrowserEngine: () => tabManager!,
    isFrozen: () => ipcServer?.broker.isFrozen() ?? false,
    ownerUserId: LOCAL_USER.ownerUserId,
    resolveStarterErrorUrl: () =>
      resolveStarterFixtureUrl(__dirname, 'fixture-error-dashboard-sanitized.html'),
    callLlmChat: buildAgentLlmChat(currentSettings),
    callLlmStructured: buildAgentStructuredChat(currentSettings),
    onStateChanged: broadcastAgentSession,
    // Zero-body action-graph anomalies feed the SecurityAlertEngine (repeated anomalies auto-freeze).
    onActionGraphAlert: (alert) => {
      ipcServer?.broker.reportAgentActionAnomaly({
        principalId: alert.actorId,
        ruleId: alert.ruleId,
      });
      broadcastAccessControl();
    },
  });

  ipcServer = new LocalIpcServer({
    socketPath,
    service: taskService,
    agentSession,
    activityLog,
    ownerUserId: LOCAL_USER.ownerUserId,
    requireAuthToken: true,
    autoFreezeOnAlert: true,
    onSecurityAlert: () => {
      broadcastAccessControl();
    },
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
      // A brief freeze must retire the current loop even between two demo steps.
      if (ipcServer?.broker.isFrozen() && (agentSession.getState().status === 'running' ||
          (issueProject && agentSession.getState().takeoverActive))) {
        agentSession.stopSession();
      }
      broadcastAccessControl();
    },
  });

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
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
      throw new Error('Untrusted IPC sender rejected.');
    }
  };

  const handleTrusted: typeof ipcMain.handle = (channel, listener) => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, listener);
  };

  const ctx: MainIpcContext = {
    localUser: LOCAL_USER,
    mainWindow,
    tabManager,
    taskService,
    permissions,
    ipcServer,
    agentSession,
    pendingApprovals,
    settingsPath,
    pairedClientsPath,
    socketPath,
    mcpCliScriptPath,
    pairClaudeCmd,
    pairCursorCmd,
    getSettings: () => currentSettings,
    setSettings: (next) => {
      currentSettings = next;
    },
    getLastPairedConfigJson: () => lastPairedConfigJson,
    setLastPairedConfigJson: (json) => {
      lastPairedConfigJson = json;
    },
    setLocale: (locale) => {
      currentLocale = locale;
      updateTrayMenu();
      setupApplicationMenu();
    },
    resolveFixtureUrl: (fileName) => resolveStarterFixtureUrl(__dirname, fileName),
    buildAccessControlState,
    broadcastAccessControl,
    assertTrustedSender,
    handleTrusted,
  };

  registerTabsIpc(ctx);
  registerTasksAndSettingsIpc(ctx);
  registerControlPlaneIpc(ctx);

  if (process.env['ELECTRON_RENDERER_URL']) {
    await mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL']);
  } else {
    await mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  if (process.env['INTRA_AUTO_DEMO'] === 'multi-agent') {
    const stepDelayMs = Number(process.env['INTRA_AUTO_DEMO_DELAY_MS']) || 650;
    const recordDir = process.env['INTRA_RECORD_FRAMES_DIR'];
    if (recordDir) {
      void (async () => {
        mkdirSync(recordDir, { recursive: true });
        const frames: Array<{
          index: number;
          timeMs: number;
          windowWidth: number;
          windowHeight: number;
          viewBounds: { x: number; y: number; width: number; height: number } | null;
          hasView: boolean;
        }> = [];
        const startMs = Date.now();
        let capturing = true;
        let frameIndex = 0;

        const captureLoop = (async () => {
          while (capturing && mainWindow && !mainWindow.isDestroyed()) {
            const loopStart = Date.now();
            try {
              const shellImg = await mainWindow.webContents.capturePage();
              const viewSnap = tabManager ? await tabManager.captureActiveViewSnapshot() : null;
              const [winW, winH] = mainWindow.getContentSize();
              const prefix = `frame_${String(frameIndex).padStart(4, '0')}`;
              writeFileSync(path.join(recordDir, `${prefix}.shell.png`), shellImg.toPNG());
              if (viewSnap) {
                writeFileSync(path.join(recordDir, `${prefix}.view.png`), viewSnap.png);
              }
              frames.push({
                index: frameIndex,
                timeMs: Math.max(0, loopStart - startMs),
                windowWidth: winW ?? 1440,
                windowHeight: winH ?? 900,
                viewBounds: viewSnap?.bounds ?? null,
                hasView: Boolean(viewSnap),
              });
              frameIndex += 1;
            } catch {
              // Skip transient frame capture errors during layout/exit
            }
            const elapsed = Date.now() - loopStart;
            const waitMs = Math.max(30, 150 - elapsed);
            await new Promise((r) => setTimeout(r, waitMs));
          }
        })();

        popOpenWindow();
        await new Promise((r) => setTimeout(r, 900));
        const finalState = await agentSession.runMultiAgentDemo(undefined, { stepDelayMs });
        await new Promise((r) => setTimeout(r, 3200));
        capturing = false;
        await captureLoop;
        writeFileSync(
          path.join(recordDir, 'manifest.json'),
          JSON.stringify(
            {
              recordedAt: new Date().toISOString(),
              stepDelayMs,
              finalStatus: finalState.status,
              finalGoal: finalState.goal,
              finalActor: finalState.actor,
              frameCount: frames.length,
              frames,
            },
            null,
            2,
          ),
          'utf8',
        );
        await ipcServer?.stop();
        isQuitting = true;
        app.quit();
      })();
    } else {
      setTimeout(() => {
        popOpenWindow();
        void agentSession.runMultiAgentDemo(undefined, { stepDelayMs });
      }, 1200);
    }
  } else if (process.env['INTRA_AUTO_DEMO'] === 'chat-thread') {
    const paceMs = Number(process.env['INTRA_AUTO_DEMO_DELAY_MS']) || 2800;
    setTimeout(() => {
      void (async () => {
        popOpenWindow();
        await new Promise((r) => setTimeout(r, 2500));
        await agentSession.runChatGoal('打开示例报错页并排查');
        await new Promise((r) => setTimeout(r, paceMs));
        await agentSession.runChatGoal('向下滚动浏览');
        await new Promise((r) => setTimeout(r, paceMs));
        const activeTabId = tabManager?.getActiveTabId() ?? undefined;
        const snap = await agentSession.observePage('Intra AI', activeTabId);
        const lockedRef = (
          snap.refs.find((r) => r.locked && r.lockReason === 'destructive_or_submit') ??
          snap.refs.find((r) => r.locked)
        )?.ref;
        if (lockedRef) {
          await agentSession.runChatGoal(`点击 ${lockedRef}`, activeTabId);
        }
      })().catch((err) => {
        console.warn('[Intra] chat-thread showcase error:', err);
      });
    }, 1000);
  }
}

if (process.env['INTRA_USER_DATA_DIR']) {
  mkdirSync(process.env['INTRA_USER_DATA_DIR'], { recursive: true });
  app.setPath('userData', process.env['INTRA_USER_DATA_DIR']);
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
