import { contextBridge, ipcRenderer } from 'electron';
import type {
  BrowserTabInfo,
  IntraBridgeApi,
  PendingExternalApproval,
  UpdateModelSettingsInput,
  ViewportBounds,
} from '../shared/ipc-types.ts';
import type { ComparePlansConstraints, RuntimeEvent, TaskTemplate } from '@intra/runtime';

const api: IntraBridgeApi = {
  tabs: {
    list: () => ipcRenderer.invoke('tabs:list'),
    create: (url?: string) => ipcRenderer.invoke('tabs:create', url),
    openBenchmarkSample: () => ipcRenderer.invoke('tabs:openBenchmarkSample'),
    close: (tabId: string) => ipcRenderer.invoke('tabs:close', tabId),
    activate: (tabId: string | null) => ipcRenderer.invoke('tabs:activate', tabId),
    navigate: (tabId: string, urlOrQuery: string) =>
      ipcRenderer.invoke('tabs:navigate', tabId, urlOrQuery),
    goBack: (tabId: string) => ipcRenderer.invoke('tabs:goBack', tabId),
    goForward: (tabId: string) => ipcRenderer.invoke('tabs:goForward', tabId),
    reload: (tabId: string) => ipcRenderer.invoke('tabs:reload', tabId),
    toggleSelected: (tabId: string) => ipcRenderer.invoke('tabs:toggleSelected', tabId),
    setViewportBounds: (bounds: ViewportBounds) =>
      ipcRenderer.invoke('tabs:setViewportBounds', bounds),
    focusQuote: (sourceId: string, exactText?: string) =>
      ipcRenderer.invoke('tabs:focusQuote', sourceId, exactText),
    onUpdated: (
      cb: (payload: { tabs: BrowserTabInfo[]; activeTabId: string | null }) => void,
    ) => {
      const listener = (
        _e: Electron.IpcRendererEvent,
        payload: { tabs: BrowserTabInfo[]; activeTabId: string | null },
      ) => cb(payload);
      ipcRenderer.on('tabs:updated', listener);
      return () => ipcRenderer.removeListener('tabs:updated', listener);
    },
  },
  tasks: {
    list: () => ipcRenderer.invoke('tasks:list'),
    createFromSelectedTabs: (input: {
      goal: string;
      template?: TaskTemplate;
      tabIds: string[];
      constraints: ComparePlansConstraints;
    }) => ipcRenderer.invoke('tasks:createFromSelectedTabs', input),
    rerun: (input: {
      taskId: string;
      changes: Partial<ComparePlansConstraints>;
      reuseFacts: boolean;
    }) => ipcRenderer.invoke('tasks:rerun', input),
    delete: (taskId: string) => ipcRenderer.invoke('tasks:delete', taskId),
  },
  runs: {
    get: (runId: string) => ipcRenderer.invoke('runs:get', runId),
    events: (runId: string, afterSeq?: number) =>
      ipcRenderer.invoke('runs:events', runId, afterSeq),
    pause: (runId: string) => ipcRenderer.invoke('runs:pause', runId),
    resume: (runId: string) => ipcRenderer.invoke('runs:resume', runId),
    cancel: (runId: string) => ipcRenderer.invoke('runs:cancel', runId),
    onEvent: (cb: (event: RuntimeEvent) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, ev: RuntimeEvent) => cb(ev);
      ipcRenderer.on('runs:event', listener);
      return () => ipcRenderer.removeListener('runs:event', listener);
    },
  },
  artifacts: {
    get: (artifactId: string) => ipcRenderer.invoke('artifacts:get', artifactId),
    exportMarkdown: (artifactId: string) =>
      ipcRenderer.invoke('artifacts:exportMarkdown', artifactId),
  },
  evidence: {
    get: (evidenceId: string) => ipcRenderer.invoke('evidence:get', evidenceId),
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    update: (input: UpdateModelSettingsInput) => ipcRenderer.invoke('settings:update', input),
  },
  externalIpc: {
    triggerDemoCall: () => ipcRenderer.invoke('ipc:triggerDemoCall'),
    respondApproval: (approvalId: string, approved: boolean) =>
      ipcRenderer.invoke('ipc:respondApproval', approvalId, approved),
    onApprovalRequired: (cb: (req: PendingExternalApproval) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, req: PendingExternalApproval) => cb(req);
      ipcRenderer.on('ipc:approvalRequired', listener);
      return () => ipcRenderer.removeListener('ipc:approvalRequired', listener);
    },
  },
};

contextBridge.exposeInMainWorld('intra', api);
