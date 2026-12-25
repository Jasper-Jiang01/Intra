import { contextBridge, ipcRenderer } from 'electron';
import type {
  AccessControlStateView,
  AppLocale,
  BrowserTabInfo,
  FindInPageResult,
  IntraBridgeApi,
  PendingExternalApproval,
  ShellShortcutAction,
  UpdateModelSettingsInput,
  ViewportBounds,
} from '../shared/ipc-types.ts';
import type {
  AgentSessionState,
  ClientScope,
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
    reopenClosed: () => ipcRenderer.invoke('tabs:reopenClosed'),
    activate: (tabId: string | null) => ipcRenderer.invoke('tabs:activate', tabId),
    navigate: (tabId: string, urlOrQuery: string) =>
      ipcRenderer.invoke('tabs:navigate', tabId, urlOrQuery),
    goBack: (tabId: string) => ipcRenderer.invoke('tabs:goBack', tabId),
    goForward: (tabId: string) => ipcRenderer.invoke('tabs:goForward', tabId),
    reload: (tabId: string) => ipcRenderer.invoke('tabs:reload', tabId),
    adjustZoom: (tabId: string, action: 'in' | 'out' | 'reset') =>
      ipcRenderer.invoke('tabs:adjustZoom', tabId, action),
    findInPage: (
      tabId: string,
      query: string,
      options?: { forward?: boolean; findNext?: boolean },
    ) => ipcRenderer.invoke('tabs:findInPage', tabId, query, options),
    stopFindInPage: (tabId: string) => ipcRenderer.invoke('tabs:stopFindInPage', tabId),
    toggleSelected: (tabId: string) => ipcRenderer.invoke('tabs:toggleSelected', tabId),
    setViewportBounds: (bounds: ViewportBounds) =>
      ipcRenderer.invoke('tabs:setViewportBounds', bounds),
    setAirlockOverlay: (tabId: string, mode: 'auto' | 'landmark' | 'clear') =>
      ipcRenderer.invoke('tabs:setAirlockOverlay', tabId, mode),
    setRefOverlay: (tabId: string, enabled: boolean) =>
      ipcRenderer.invoke('tabs:setRefOverlay', tabId, enabled),
    focusQuote: (sourceId: string, exactText?: string) =>
      ipcRenderer.invoke('tabs:focusQuote', sourceId, exactText),
    onFindResult: (cb: (result: FindInPageResult) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, result: FindInPageResult) => cb(result);
      ipcRenderer.on('tabs:findResult', listener);
      return () => ipcRenderer.removeListener('tabs:findResult', listener);
    },
    onShortcut: (cb: (action: ShellShortcutAction) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, action: ShellShortcutAction) => cb(action);
      ipcRenderer.on('shell:shortcut', listener);
      return () => ipcRenderer.removeListener('shell:shortcut', listener);
    },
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
    rerun: (input) => ipcRenderer.invoke('tasks:rerun', input),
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
    setLocale: (locale: AppLocale) => ipcRenderer.invoke('settings:setLocale', locale),
  },
  updates: {
    check: () => ipcRenderer.invoke('updates:check'),
    openDownload: (url?: string) => ipcRenderer.invoke('updates:openDownload', url),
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
    confirmPairing: (pairingId: string, approved: boolean, scopes?: ClientScope[]) =>
      ipcRenderer.invoke('ac:confirmPairing', pairingId, approved, scopes),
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
    getLineageGraph: () => ipcRenderer.invoke('ac:getLineageGraph'),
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
    sendChat: (
      goal: string,
      tabId?: string,
      options?: { readOnly?: boolean; actorLabel?: string },
    ) => ipcRenderer.invoke('agent:sendChat', goal, tabId, options),
    takeOver: () => ipcRenderer.invoke('agent:takeOver'),
    resume: () => ipcRenderer.invoke('agent:resume'),
    confirmDemoResult: (sessionId) => ipcRenderer.invoke('agent:confirmDemoResult', sessionId),
    stop: () => ipcRenderer.invoke('agent:stop'),
    steer: (hint: string) => ipcRenderer.invoke('agent:steer', hint),
    rewind: (stepId: string) => ipcRenderer.invoke('agent:rewind', stepId),
    clear: () => ipcRenderer.invoke('agent:clear'),
    runMultiAgentDemo: (tabId?: string) => ipcRenderer.invoke('agent:runMultiAgentDemo', tabId),
    onStateUpdated: (cb: (state: AgentSessionState) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, state: AgentSessionState) => cb(state);
      ipcRenderer.on('agent:stateUpdated', listener);
      return () => ipcRenderer.removeListener('agent:stateUpdated', listener);
    },
  },
};

contextBridge.exposeInMainWorld('intra', api);
