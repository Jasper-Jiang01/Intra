import type {
  ErrorExtractorProfile,
  ErrorRecordExtractionResult,
  ErrorRecordExtractionSuccess,
  RecordIdentityAnchor,
  RedactionDiffEntry,
  SanitizedFieldEntry,
  SiteProfileRegistry,
  SuspiciousSpan,
} from '@intra/browser-engine';
import type {
  PermissionGateway,
  SecurityAlertEngine,
  SecurityAlertEvent,
} from '@intra/permissions';
import type { RuntimeStore } from './store.ts';
import type { ActivityEventLog } from './activity-events.ts';

export type DeliveryRequestStatus =
  | 'waiting_user'
  | 'approved_ready'
  | 'consumed'
  | 'rejected'
  | 'cancelled';

/** Only these built-in category names can cross the host result boundary. */
export const RESULT_FIELD_KEYS = [
  'errorType', 'errorMessage', 'occurredAt', 'releaseVersion',
  'envMetrics', 'endpointStatus', 'stackSummary', 'breadcrumbsSummary',
  'traceId', 'pageTitle', 'selectedExcerpt', 'landmarkContent',
  'title', 'description', 'ciSummary', 'docTitle',
  'docContent', 'status', 'buildLogs', 'summary',
] as const;
export type ResultField = typeof RESULT_FIELD_KEYS[number] | 'other';

/** Bounded host-only receipts. Browser grants and airlock requests are independent. */
export type TaskResult = {
  clientId: string;
  clientLabel: string;
  updatedAt: string;
} & (
  | {
      kind: 'task';
      taskId: string;
      tabId: string;
      status: 'ended' | 'transferred' | 'revoked';
      completed: number;
      failed: number;
      unfinished: number;
      drafts: number;
    }
  | {
      kind: 'delivery';
      requestId: string;
      tabId?: string;
      status: Exclude<DeliveryRequestStatus, 'waiting_user'>;
      approvedFields: number;
      fieldCategories: ResultField[];
      evidenceId?: string;
      stale?: boolean;
    }
);

export type AgentActivityPhase =
  | 'access_read_only'
  | 'access_actions'
  | 'access_content'
  | 'handoff_offered'
  | 'handoff_sent'
  | 'handoff_pending'
  | 'handoff_accepted'
  | 'handoff_stale'
  | 'tab_assigned'
  | 'tab_unassigned'
  | 'access_revoked'
  | 'request_received'
  | 'policy_check'
  | 'isolated_scan'
  | 'redaction_applied'
  | 'awaiting_approval'
  | 'approved_locked'
  | 'delivered_burned'
  | 'evidence_located'
  | 'blocked_or_cancelled';

export interface AgentActivityStep {
  id: string;
  timestamp: string;
  requestId: string;
  clientLabel: string;
  principalId?: string;
  phase: AgentActivityPhase;
  fieldCount?: number;
  excludedCount?: number;
  suspiciousCount?: number;
  injectionDetected?: boolean;
  reason?: 'cancelled' | 'rejected' | 'stale' | 'policy' | 'secret' | 'frozen' | 'resumed';
  title: string;
  detail: string;
  status: 'done' | 'active' | 'blocked';
  tabId?: string;
  evidenceId?: string;
}

export interface ApprovedDeliveryPayload {
  requestId: string;
  recipient: string;
  purpose: string;
  source: string;
  evidenceId: string;
  untrustedDataNotice: string;
  promptInjectionFlagged?: boolean;
  fields: Record<string, string>;
  fieldItems: SanitizedFieldEntry[];
  excludedCategories: string[];
  missingFields: string[];
  truncatedFields: string[];
  approvedAt: string;
}

export interface CandidatePreviewView {
  requestId: string;
  principalId: string;
  recipient: string;
  purpose: string;
  tabId: string;
  status: DeliveryRequestStatus;
  previewHash: string;
  stale: boolean;
  staleReason?: string;
  authWallDetected?: boolean;
  extractionMode?: 'auto' | 'landmark';
  profileId?: string;
  policyBlocked?: boolean;
  extractionError?: {
    code: string;
    message: string;
  };
  anchor?: RecordIdentityAnchor;
  availableFields: SanitizedFieldEntry[];
  selectedFieldKeys: string[];
  suspiciousSpans?: SuspiciousSpan[];
  redactionDiffs?: RedactionDiffEntry[];
  payload?: ApprovedDeliveryPayload;
}

export interface PendingPairingRequest {
  pairingId: string;
  requestedLabel: string;
  status: 'pending_user' | 'paired' | 'rejected';
  createdAt: string;
  clientId?: string;
}

/**
 * - `read_airlock`: default; human-reviewed single-use reads only.
 * - `browser_actions`: opt-in controlled actions; observe returns control structure only.
 * - `page_content`: opt-in on top of `browser_actions`; observe may also return page body text.
 */
export type ClientScope = 'read_airlock' | 'browser_actions' | 'page_content';

export const DEFAULT_CLIENT_SCOPES: readonly ClientScope[] = ['read_airlock'];

export function normalizeClientScopes(scopes?: readonly ClientScope[]): ClientScope[] {
  if (!scopes || scopes.length === 0) {
    return [...DEFAULT_CLIENT_SCOPES];
  }
  const allowed = new Set<ClientScope>();
  for (const s of scopes) {
    if (s === 'read_airlock' || s === 'browser_actions' || s === 'page_content') {
      allowed.add(s);
    }
  }
  // Page body access is meaningless (and never implied) without controlled browser actions.
  if (allowed.has('page_content') && !allowed.has('browser_actions')) {
    allowed.delete('page_content');
  }
  if (allowed.size === 0) {
    allowed.add('read_airlock');
  }
  return [...allowed];
}

export type HandoffTask = 'investigate' | 'verify' | 'draft';

export interface TaskHandoff {
  handoffId: string;
  workflowId: string;
  nextTask: HandoffTask;
  previousSteps: { action: string; status: string }[];
  stage: 'offered' | 'pending' | 'accepted';
}

export interface BrowserTaskState {
  handoff?: TaskHandoff;
  taskId: string;
  tabId: string;
  status: 'ready' | 'running' | 'paused_human';
  pauseReason?: 'manual' | 'login' | 'protected' | 'guardrail' | 'unknown';
}

export interface PairedClientRecord {
  task?: BrowserTaskState;
  /** Session-only. Never saved with the pairing credential. */
  assignedTabId?: string;
  clientId: string;
  label: string;
  tokenPreview: string;
  scopes: ClientScope[];
  pairedAt: string;
  lastSeenAt?: string;
}

export type HandoffReason =
  | 'awaiting_approval'
  | 'need_login'
  | 'need_selection'
  | 'need_refresh_stale'
  | 'policy_blocked';

export interface ReadRequestSummary {
  requestId: string;
  principalId: string;
  clientLabel: string;
  purpose: string;
  requestedFields: string[];
  status: DeliveryRequestStatus;
  handoffReason?: HandoffReason;
  loginPaused?: boolean;
  selectedTabId?: string;
  evidenceId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface EphemeralDeliveryBrokerOptions {
  /** Shared unified zero-body activity event stream (design doc §6.1). */
  activityLog?: ActivityEventLog;
  store: RuntimeStore;
  permissions: PermissionGateway;
  getBrowserEngine: () => {
    getTaskIdentity?: (sourceId: string, requireAnchor?: boolean) => Promise<string | null>;
    extractErrorRecord?: (
      sourceId: string,
      profile?: ErrorExtractorProfile,
    ) => Promise<
      | ErrorRecordExtractionSuccess
      | { ok: false; errorCode: string; message: string; authWallDetected?: boolean }
    >;
    extractSemanticLandmark?: (sourceId: string) => Promise<ErrorRecordExtractionResult>;
    listControlledTabs?: () => Array<{
      tabId: string;
      sanitizedUrl: string;
      documentVersion?: string;
      partition?: string;
    }>;
    findQuote?: (sourceId: string, exactText: string) => Promise<{ found: boolean }>;
    getSessionTaints?: (sourceId: string) => Promise<string[]> | string[];
    focusSource: (sourceId: string, exactText?: string) => Promise<boolean>;
  };
  ownerUserId?: string;
  profile?: ErrorExtractorProfile;
  profileRegistry?: SiteProfileRegistry;
  alertEngine?: SecurityAlertEngine;
  /**
   * When true, critical/high security alerts marked `autoFreeze` immediately engage
   * the global Kill Switch (`setFrozen(true)`). Defaults to false to keep isolated
   * unit tests explicit; enabled in the production Electron main process.
   */
  autoFreezeOnAlert?: boolean;
  onSecurityAlert?: (alert: SecurityAlertEvent) => void;
  onStateChanged?: () => void;
  onPairingRequested?: (req: PendingPairingRequest) => void;
  onReadRequested?: (req: ReadRequestSummary) => void;
}
