import type {
  ActionStateGraphSnapshot,
  ActivityEvent,
  ActivityEventPage,
  AgentActivityStep,
  TaskResult,
  AgentSessionState,
  Artifact,
  CandidatePreviewView,
  ClientScope,
  ComparePlansConstraints,
  DeliveryAuditRecord,
  Evidence,
  LineageGraphSnapshot,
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
import type { SecurityAlertEvent } from '@intra/permissions';

export type AppLocale = 'zh-CN' | 'en';

export interface BrowserTabInfo {
  crashed?: boolean;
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
  zoomPercent?: number;
}

export interface FindInPageResult {
  tabId: string;
  activeMatchOrdinal: number;
  matches: number;
}

export type ShellShortcutAction =
  | 'new-tab'
  | 'close-tab'
  | 'reopen-tab'
  | 'focus-address'
  | 'toggle-find'
  | 'reload-tab'
  | 'go-back'
  | 'go-forward'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'
  | 'toggle-chat'
  | 'switch-space';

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
  temperature?: number;
  customSystemPrompt?: string;
  ipcSocketPath: string;
  pairClaudeCmd: string;
  pairCursorCmd: string;
}

export interface UpdateModelSettingsInput {
  mode: 'fixture' | 'byok';
  baseUrl: string;
  modelId: string;
  apiKey?: string;
  temperature?: number;
  customSystemPrompt?: string;
}

export interface ModelConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
}

export interface AgentChatSendOptions {
  readOnly?: boolean;
  actorLabel?: string;
  systemPromptAddon?: string;
  temperature?: number;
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
  taskResults?: TaskResult[];
  activityFeed?: AgentActivityStep[];
  funnelMetrics?: OnboardingFunnelMetrics;
  policyRuleCount?: number;
  registeredProfileCount?: number;
  securityAlerts?: SecurityAlertEvent[];
  lineageSummary?: { nodeCount: number; edgeCount: number };
  frozen?: boolean;
  pairClaudeCmd: string;
  pairCursorCmd: string;
  lastPairedConfigJson?: string;
}

export interface TaskListEntry {
  task: Task;
  runs: Run[];
}

export interface TaskRerunRequest {
  taskId: string;
  changes: Partial<ComparePlansConstraints>;
  reuseFacts: boolean;
  /** Live documents explicitly confirmed when recovering an expired research report. */
  researchTabs?: Array<Pick<BrowserTabInfo, 'id' | 'documentVersion'>>;
}

export interface AppUpdateCheckResult {
  status: 'up-to-date' | 'update-available' | 'error';
  currentVersion: string;
  latestVersion?: string;
  releaseUrl: string;
  downloadUrl: string;
  releaseNotes?: string;
  checkedAt: string;
  error?: string;
}

export const DEMO_CLIENT_ID = 'claude_code_demo';

export const HOST_PROBE_TIMEOUT_MS = 1500;

/** Metadata only. A pairing or a prior RPC is not a live client connection. */
export interface AgentConnectionCheck {
  hostOnline: boolean;
  reason?: 'not_listening' | 'socket_timeout' | 'socket_error' | 'invalid_reply';
  frozen: boolean;
  clients: Array<{
    clientId: string;
    toolCount: number;
    assignedTabId?: string;
    pageContent: boolean;
    lastSeenAt?: string;
  }>;
}

export interface IntraBridgeApi {
  tabs: {
    list: () => Promise<{ tabs: BrowserTabInfo[]; activeTabId: string | null }>;
    create: (url?: string, partition?: string) => Promise<BrowserTabInfo>;
    openBenchmarkSample: () => Promise<BrowserTabInfo[]>;
    openErrorConsoleSample: () => Promise<BrowserTabInfo>;
    close: (tabId: string) => Promise<void>;
    reopenClosed: () => Promise<BrowserTabInfo | null>;
    activate: (tabId: string | null) => Promise<void>;
    navigate: (tabId: string, urlOrQuery: string) => Promise<void>;
    suggest: (query: string) => Promise<string[]>;
    goBack: (tabId: string) => Promise<void>;
    goForward: (tabId: string) => Promise<void>;
    reload: (tabId: string) => Promise<void>;
    adjustZoom: (tabId: string, action: 'in' | 'out' | 'reset') => Promise<number>;
    findInPage: (
      tabId: string,
      query: string,
      options?: { forward?: boolean; findNext?: boolean },
    ) => Promise<void>;
    stopFindInPage: (tabId: string) => Promise<void>;
    toggleSelected: (tabId: string) => Promise<BrowserTabInfo[]>;
    setViewportBounds: (bounds: ViewportBounds) => Promise<void>;
    setAirlockOverlay: (
      tabId: string,
      mode: 'auto' | 'landmark' | 'clear',
    ) => Promise<{ includedCount: number; excludedCount: number }>;
    setRefOverlay: (
      tabId: string,
      enabled: boolean,
    ) => Promise<{ ok: boolean; safeCount: number; lockedCount: number }>;
    focusQuote: (sourceId: string, exactText?: string) => Promise<boolean>;
    focusAgentCursor: (sourceId: string, actorLabel: string | null) => Promise<void>;
    onFindResult: (cb: (result: FindInPageResult) => void) => () => void;
    onShortcut: (cb: (action: ShellShortcutAction) => void) => () => void;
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
    rerun: (input: TaskRerunRequest) => Promise<{ runId: string }>;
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
    testConnection: (input: {
      baseUrl: string;
      modelId: string;
      apiKey?: string;
    }) => Promise<ModelConnectionTestResult>;
    setLocale: (locale: AppLocale) => Promise<void>;
  };
  updates: {
    check: () => Promise<AppUpdateCheckResult>;
    openDownload: (url?: string) => Promise<boolean>;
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
      scopes?: ClientScope[],
      tabId?: string,
    ) => Promise<{ approved: boolean; tabAssigned: boolean; mcpConfigJson?: string }>;
    assignClientTab: (clientId: string, tabId: string | null) => Promise<boolean>;
    setTaskPaused: (clientId: string, taskId: string, paused: boolean) => Promise<boolean>;
    transferTask: (from: string, taskId: string, handoffId: string, to: string) => Promise<boolean>;
    endTask: (clientId: string, taskId: string) => Promise<boolean>;
    revokeClient: (clientId: string) => Promise<boolean>;
    updateClientScopes: (
      clientId: string,
      scopes: ClientScope[],
    ) => Promise<PairedClientRecord | null>;
    preparePreview: (
      requestId: string,
      tabId: string,
      mode?: 'initial' | 'auto' | 'landmark',
    ) => Promise<CandidatePreviewView>;
    updateFields: (
      requestId: string,
      selectedFieldKeys: string[],
    ) => Promise<CandidatePreviewView>;
    checkFreshness: (requestId: string) => Promise<CandidatePreviewView | null>;
    approveOnce: (
      requestId: string,
      previewHash: string,
    ) => Promise<{ ok: boolean; reason?: string; preview?: CandidatePreviewView; simulatedRead?: boolean }>;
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
    getLineageGraph: () => Promise<LineageGraphSnapshot>;
    setFrozen: (frozen: boolean) => Promise<{ frozen: boolean; wipedRequests: number }>;
    simulatePolicy: (clientId: string, tabId: string, documentVersion: string) =>
      Promise<import('@intra/permissions').PolicyExplanation | null>;
    checkConnection: () => Promise<AgentConnectionCheck>;
    triggerSimulatedRead: (source?: 'sample') => Promise<{ ok: boolean; message?: string }>;
    onStateUpdated: (cb: (state: AccessControlStateView) => void) => () => void;
  };
  agentSession: {
    reviewControls: (tabId: string, documentVersion: string) => Promise<import('@intra/runtime').ControlReview>,
    getState: () => Promise<AgentSessionState>;
    getActionGraph: () => Promise<ActionStateGraphSnapshot>;
    getActivityEvents: (sinceSeq?: number) => Promise<ActivityEventPage>;
    onActivityEvent: (cb: (event: ActivityEvent) => void) => () => void;
    sendChat: (
      goal: string,
      tabId?: string,
      options?: AgentChatSendOptions,
    ) => Promise<AgentSessionState>;
    insertContextDivider: () => Promise<AgentSessionState>;
    deleteMessage: (messageId: string) => Promise<AgentSessionState>;
    selectMessageVersion: (
      messageId: string,
      versionIndex: number,
    ) => Promise<AgentSessionState>;
    editAndResend: (
      messageId: string,
      newText: string,
      tabId?: string,
      options?: AgentChatSendOptions,
    ) => Promise<AgentSessionState>;
    regenerateMessage: (
      messageId: string,
      tabId?: string,
      options?: AgentChatSendOptions,
    ) => Promise<AgentSessionState>;
    exportMarkdown: (
      markdown: string,
      suggestedTitle?: string,
    ) => Promise<{ saved: boolean; filePath?: string }>;
    takeOver: () => Promise<AgentSessionState>;
    resume: () => Promise<AgentSessionState>;
    confirmDemoResult: (sessionId: string) => Promise<AgentSessionState>;
    stop: () => Promise<AgentSessionState>;
    steer: (hint: string) => Promise<AgentSessionState>;
    rewind: (stepId: string) => Promise<AgentSessionState>;
    clear: () => Promise<AgentSessionState>;
    runMultiAgentDemo: (tabId?: string) => Promise<AgentSessionState>;
    onStateUpdated: (cb: (state: AgentSessionState) => void) => () => void;
  };
}
