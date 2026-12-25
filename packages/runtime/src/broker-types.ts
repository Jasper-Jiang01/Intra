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

export type DeliveryRequestStatus =
  | 'waiting_user'
  | 'approved_ready'
  | 'consumed'
  | 'rejected'
  | 'cancelled';

export type AgentActivityPhase =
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
  phase: AgentActivityPhase;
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

export type ClientScope = 'read_airlock' | 'browser_actions';

export const DEFAULT_CLIENT_SCOPES: readonly ClientScope[] = ['read_airlock'];

export function normalizeClientScopes(scopes?: readonly ClientScope[]): ClientScope[] {
  if (!scopes || scopes.length === 0) {
    return [...DEFAULT_CLIENT_SCOPES];
  }
  const allowed = new Set<ClientScope>();
  for (const s of scopes) {
    if (s === 'read_airlock' || s === 'browser_actions') {
      allowed.add(s);
    }
  }
  if (allowed.size === 0) {
    allowed.add('read_airlock');
  }
  return [...allowed];
}

export interface PairedClientRecord {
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
  store: RuntimeStore;
  permissions: PermissionGateway;
  getBrowserEngine: () => {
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
