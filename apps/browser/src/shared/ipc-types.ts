import type {
  AgentActivityStep,
  AgentSessionState,
  Artifact,
  CandidatePreviewView,
  ComparePlansConstraints,
  DeliveryAuditRecord,
  Evidence,
  OnboardingFunnelMetrics,
  PairedClientRecord,
  PendingPairingRequest,
  ReadRequestSummary,
  Run,
  RuntimeEvent,
  Step,
  Task,
  TaskTemplate,
} from '@intra/runtime';

export interface BrowserTabInfo {
  id: string;
  title: string;
  url: string;
  sanitizedUrl: string;
  faviconUrl?: string;
  isNewTab: boolean;
  partition?: string;
  documentVersion: string;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  selectedForTask: boolean;
  leasedByAgents?: string[];
}

export interface ViewportBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
}

export interface ModelSettingsView {
  mode: 'fixture' | 'byok';
  baseUrl: string;
  modelId: string;
  hasApiKey: boolean;
  ipcSocketPath: string;
  pairClaudeCmd: string;
  pairCursorCmd: string;
}

export interface UpdateModelSettingsInput {
  mode: 'fixture' | 'byok';
  baseUrl: string;
  modelId: string;
  apiKey?: string;
}

export interface PendingExternalApproval {
  approvalId: string;
  agentId: string;
  agentLabel?: string;
  goal: string;
  sourceIds: string[];
}

export interface AccessControlStateView {
  pendingPairings: PendingPairingRequest[];
  pairedClients: PairedClientRecord[];
  waitingRequests: ReadRequestSummary[];
  lockedRequests: ReadRequestSummary[];
  activePreview: CandidatePreviewView | null;
  deliveryAudits: DeliveryAuditRecord[];
  activityFeed?: AgentActivityStep[];
  funnelMetrics?: OnboardingFunnelMetrics;
  policyRuleCount?: number;
  registeredProfileCount?: number;
  frozen?: boolean;
  pairClaudeCmd: string;
  pairCursorCmd: string;
  lastPairedConfigJson?: string;
}

export interface TaskListEntry {
  task: Task;
  runs: Run[];
}

export interface IntraBridgeApi {
  tabs: {
    list: () => Promise<{ tabs: BrowserTabInfo[]; activeTabId: string | null }>;
    create: (url?: string, partition?: string) => Promise<BrowserTabInfo>;
    openBenchmarkSample: () => Promise<BrowserTabInfo[]>;
    openErrorConsoleSample: () => Promise<BrowserTabInfo>;
    close: (tabId: string) => Promise<void>;
    activate: (tabId: string | null) => Promise<void>;
    navigate: (tabId: string, urlOrQuery: string) => Promise<void>;
    goBack: (tabId: string) => Promise<void>;
    goForward: (tabId: string) => Promise<void>;
    reload: (tabId: string) => Promise<void>;
    toggleSelected: (tabId: string) => Promise<BrowserTabInfo[]>;
    setViewportBounds: (bounds: ViewportBounds) => Promise<void>;
    setAirlockOverlay: (
      tabId: string,
      mode: 'auto' | 'landmark' | 'clear',
    ) => Promise<{ includedCount: number; excludedCount: number }>;
    focusQuote: (sourceId: string, exactText?: string) => Promise<boolean>;
    onUpdated: (
      cb: (payload: { tabs: BrowserTabInfo[]; activeTabId: string | null }) => void,
    ) => () => void;
  };
  tasks: {
    list: () => Promise<TaskListEntry[]>;
    createFromSelectedTabs: (input: {
      goal: string;
      template?: TaskTemplate;
      tabIds: string[];
      constraints: ComparePlansConstraints;
    }) => Promise<{ taskId: string; runId: string }>;
    rerun: (input: {
      taskId: string;
      changes: Partial<ComparePlansConstraints>;
      reuseFacts: boolean;
    }) => Promise<{ runId: string }>;
    delete: (taskId: string) => Promise<void>;
  };
  runs: {
    get: (runId: string) => Promise<{ run: Run; steps: Step[] }>;
    events: (runId: string, afterSeq?: number) => Promise<RuntimeEvent[]>;
    pause: (runId: string) => Promise<{ status: string }>;
    resume: (runId: string) => Promise<Run>;
    cancel: (runId: string) => Promise<{ status: string }>;
    onEvent: (cb: (event: RuntimeEvent) => void) => () => void;
  };
  artifacts: {
    get: (artifactId: string) => Promise<Artifact>;
    exportMarkdown: (artifactId: string) => Promise<{ saved: boolean; filePath?: string }>;
  };
  evidence: {
    get: (evidenceId: string) => Promise<Evidence>;
  };
  settings: {
    get: () => Promise<ModelSettingsView>;
    update: (input: UpdateModelSettingsInput) => Promise<ModelSettingsView>;
  };
  externalIpc: {
    triggerDemoCall: () => Promise<{ ok: boolean; error?: string }>;
    respondApproval: (approvalId: string, approved: boolean) => Promise<void>;
    onApprovalRequired: (cb: (req: PendingExternalApproval) => void) => () => void;
  };
  accessControl: {
    getState: () => Promise<AccessControlStateView>;
    confirmPairing: (
      pairingId: string,
      approved: boolean,
    ) => Promise<{ approved: boolean; mcpConfigJson?: string }>;
    revokeClient: (clientId: string) => Promise<boolean>;
    preparePreview: (
      requestId: string,
      tabId: string,
      mode?: 'auto' | 'landmark',
    ) => Promise<CandidatePreviewView>;
    updateFields: (
      requestId: string,
      selectedFieldKeys: string[],
    ) => Promise<CandidatePreviewView>;
    checkFreshness: (requestId: string) => Promise<CandidatePreviewView | null>;
    approveOnce: (
      requestId: string,
      previewHash: string,
    ) => Promise<{ ok: boolean; reason?: string; preview?: CandidatePreviewView }>;
    rejectOrStop: (
      requestId: string,
      mode?: 'rejected' | 'cancelled',
    ) => Promise<boolean>;
    locateEvidence: (
      evidenceId: string,
    ) => Promise<{ located: boolean; stale: boolean; message: string }>;
    pauseForLogin: (requestId: string) => Promise<boolean>;
    exportDiagnostics: () => Promise<{ saved: boolean; filePath?: string }>;
    clearLocalRecords: () => Promise<void>;
    setFrozen: (frozen: boolean) => Promise<{ frozen: boolean; wipedRequests: number }>;
    triggerSimulatedRead: () => Promise<{ ok: boolean; message?: string }>;
    onStateUpdated: (cb: (state: AccessControlStateView) => void) => () => void;
  };
  agentSession: {
    getState: () => Promise<AgentSessionState>;
    sendChat: (goal: string, tabId?: string) => Promise<AgentSessionState>;
    takeOver: () => Promise<AgentSessionState>;
    resume: () => Promise<AgentSessionState>;
    stop: () => Promise<AgentSessionState>;
    rewind: (stepId: string) => Promise<AgentSessionState>;
    clear: () => Promise<AgentSessionState>;
    onStateUpdated: (cb: (state: AgentSessionState) => void) => () => void;
  };
}
