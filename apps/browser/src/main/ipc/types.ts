import type { BrowserWindow, ipcMain } from 'electron';
import type { PermissionGateway, Principal } from '@intra/permissions';
import type { LocalIpcServer, SafeBrowserAgentController, TaskService } from '@intra/runtime';
import type { AccessControlStateView, AppLocale } from '../../shared/ipc-types.ts';
import type { PersistedSettingsFile } from '../storage.ts';
import type { ElectronTabManager } from '../tab-manager.ts';

export interface MainIpcContext {
  localUser: Principal;
  mainWindow: BrowserWindow;
  tabManager: ElectronTabManager;
  taskService: TaskService;
  permissions: PermissionGateway;
  ipcServer: LocalIpcServer;
  agentSession: SafeBrowserAgentController;
  pendingApprovals: Map<string, (approved: boolean) => void>;
  settingsPath: string;
  pairedClientsPath: string;
  socketPath: string;
  mcpCliScriptPath: string;
  pairClaudeCmd: string;
  pairCursorCmd: string;
  getSettings: () => PersistedSettingsFile;
  setSettings: (next: PersistedSettingsFile) => void;
  getLastPairedConfigJson: () => string | undefined;
  setLastPairedConfigJson: (json: string | undefined) => void;
  setLocale: (locale: AppLocale) => void;
  resolveFixtureUrl: (fileName: string) => string;
  buildAccessControlState: () => AccessControlStateView;
  broadcastAccessControl: () => void;
  assertTrustedSender: (event: Electron.IpcMainInvokeEvent) => void;
  handleTrusted: typeof ipcMain.handle;
}
