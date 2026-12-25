import { contextBridge, ipcRenderer } from 'electron';
import type {
  AccessControlStateView,
  BrowserTabInfo,
  IntraBridgeApi,
  PendingExternalApproval,
  UpdateModelSettingsInput,
  ViewportBounds,
} from '../shared/ipc-types.ts';
import type {
  AgentSessionState,
  ComparePlansConstraints,
  RuntimeEvent,
  TaskTemplate,
} from '@intra/runtime';

const api: IntraBridgeApi = {
  tabs: {
    list: () => ipcRenderer.invoke('tabs:list'),
    create: (url?: string, partition?: string) => ipcRenderer.invoke('tabs:create', url, partition),
    openBenchmarkSample: () => ipcRenderer.invoke('tabs:openBenchmarkSample'),
    openErrorConsoleSample: () => ipcRenderer.invoke('tabs:openErrorConsoleSample'),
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
    setAirlockOverlay: (tabId: string, mode: 'auto' | 'landmark' | 'clear') =>
      ipcRenderer.invoke('tabs:setAirlockOverlay', tabId, mode),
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
  accessControl: {
    getState: () => ipcRenderer.invoke('ac:getState'),
    confirmPairing: (pairingId: string, approved: boolean) =>
      ipcRenderer.invoke('ac:confirmPairing', pairingId, approved),
    revokeClient: (clientId: string) => ipcRenderer.invoke('ac:revokeClient', clientId),
    preparePreview: (requestId: string, tabId: string, mode?: 'auto' | 'landmark') =>
      ipcRenderer.invoke('ac:preparePreview', requestId, tabId, mode),
    updateFields: (requestId: string, selectedFieldKeys: string[]) =>
      ipcRenderer.invoke('ac:updateFields', requestId, selectedFieldKeys),
    checkFreshness: (requestId: string) =>
      ipcRenderer.invoke('ac:checkFreshness', requestId),
    approveOnce: (requestId: string, previewHash: string) =>
      ipcRenderer.invoke('ac:approveOnce', requestId, previewHash),
    rejectOrStop: (requestId: string, mode?: 'rejected' | 'cancelled') =>
      ipcRenderer.invoke('ac:rejectOrStop', requestId, mode),
    locateEvidence: (evidenceId: string) =>
      ipcRenderer.invoke('ac:locateEvidence', evidenceId),
    pauseForLogin: (requestId: string) =>
      ipcRenderer.invoke('ac:pauseForLogin', requestId),
    exportDiagnostics: () => ipcRenderer.invoke('ac:exportDiagnostics'),
    clearLocalRecords: () => ipcRenderer.invoke('ac:clearLocalRecords'),
    setFrozen: (frozen: boolean) => ipcRenderer.invoke('ac:setFrozen', frozen),
    triggerSimulatedRead: () => ipcRenderer.invoke('ac:triggerSimulatedRead'),
    onStateUpdated: (cb: (state: AccessControlStateView) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, state: AccessControlStateView) =>
        cb(state);
      ipcRenderer.on('ac:stateUpdated', listener);
      return () => ipcRenderer.removeListener('ac:stateUpdated', listener);
    },
  },
  agentSession: {
    getState: () => ipcRenderer.invoke('agent:getState'),
    sendChat: (goal: string, tabId?: string) => ipcRenderer.invoke('agent:sendChat', goal, tabId),
    takeOver: () => ipcRenderer.invoke('agent:takeOver'),
    resume: () => ipcRenderer.invoke('agent:resume'),
    stop: () => ipcRenderer.invoke('agent:stop'),
    rewind: (stepId: string) => ipcRenderer.invoke('agent:rewind', stepId),
    clear: () => ipcRenderer.invoke('agent:clear'),
    onStateUpdated: (cb: (state: AgentSessionState) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, state: AgentSessionState) => cb(state);
      ipcRenderer.on('agent:stateUpdated', listener);
      return () => ipcRenderer.removeListener('agent:stateUpdated', listener);
    },
  },
};

contextBridge.exposeInMainWorld('intra', api);
