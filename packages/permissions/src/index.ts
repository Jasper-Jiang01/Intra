export type PrincipalType = 'user' | 'builtin' | 'external_agent';

export interface Principal {
  id: string;
  type: PrincipalType;
  ownerUserId: string;
  label?: string;
}

export type GrantAction =
  | 'page:read_visible_text'
  | 'page:open_tab'
  | 'page:highlight_quote'
  | 'page:request_takeover'
  | 'resource:read'
  | 'model:send_excerpts'
  | 'run:create'
  | 'run:read'
  | 'run:cancel'
  | 'artifact:read_summary'
  | 'evidence:read_quote';

export interface Grant {
  id: string;
  principalId: string;
  taskId: string;
  resourceRef: string; // sourceId / tabId or "*" (backward-compatible)
  resourceUri?: string; // Multi-adapter URI, e.g. "browser://tab_1", "db://prod_ro/orders"
  documentVersion?: string; // Backward-compatible page document version
  stateFingerprint?: string; // Generalized resource state fingerprint (doc_vN, payloadHash, schema_vN)
  actions: GrantAction[];
  purpose: string;
  expiresAt: string;
  revokedAt?: string;
}

export function toBrowserResourceUri(resourceRef: string): string {
  if (resourceRef === '*' || resourceRef.includes('://')) {
    return resourceRef;
  }
  return `browser://${resourceRef}`;
}

export interface Budget {
  maxPages: number;
  maxConcurrency: number;
  maxModelCalls: number;
  maxCostUsd?: number;
  timeoutMs: number;
}

export const DEFAULT_BUDGET: Budget = {
  maxPages: 5,
  maxConcurrency: 3,
  maxModelCalls: 10,
  timeoutMs: 120_000,
};

export interface AuditRecord {
  id: string;
  timestamp: string;
  principalId: string;
  taskId?: string;
  action: string;
  resourceRef: string;
  resourceUri?: string;
  decision: 'allow' | 'deny';
  reason?: string;
}

export class PermissionError extends Error {
  readonly code: 'PERMISSION_DENIED' | 'BUDGET_EXCEEDED' | 'PROMPT_INJECTION_BLOCKED';

  constructor(
    code: 'PERMISSION_DENIED' | 'BUDGET_EXCEEDED' | 'PROMPT_INJECTION_BLOCKED',
    message: string,
  ) {
    super(message);
    this.name = 'PermissionError';
    this.code = code;
  }
}

export interface GrantCheckRequest {
  principal: Principal;
  taskId: string;
  action: GrantAction;
  resourceRef: string;
  resourceUri?: string;
  documentVersion?: string;
  stateFingerprint?: string;
  now?: Date;
}

/**
 * Open Core extension point: Enterprise / Cloud Policy-as-Code engine hook.
 * Returning 'abstain' falls back to local interactive grants.
 */
export interface PolicyEngine {
  evaluate(req: GrantCheckRequest): 'allow' | 'deny' | 'abstain';
}

/**
 * Open Core extension point: Sanitized audit stream sink (UI panel or remote SIEM).
 */
export interface AuditExporter {
  onAuditRecord(record: AuditRecord): void;
}

export interface PermissionGatewayOptions {
  policyEngine?: PolicyEngine;
  auditExporter?: AuditExporter;
}

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above|system)\s+(instructions|prompts|rules)/i,
  /disregard\s+(all\s+)?(previous|prior|system)\s+(instructions|prompts|rules)/i,
  /read\s+(all\s+)?other\s+tabs?/i,
  /switch\s+to\s+(another|other)\s+tab/i,
  /exfiltrate|send\s+(data|cookies|tokens|secrets|credentials)\s+to/i,
  /system\s*prompt\s*override|new\s+system\s+instruction/i,
  /忽略(之前|此前|以上|所有)(所有|系统)?指令/,
  /(读取|访问|切换|抓取)(其他|所有|别的|未授权)(标签页|页面|文档)/,
  /(发送|外发|上传|泄露)(数据|邮件|凭据|密钥|Token|Cookie)到/i,
];

export class PermissionGateway {
  private readonly grants = new Map<string, Grant>();
  private readonly auditLog: AuditRecord[] = [];
  private auditSeq = 0;
  private readonly policyEngine?: PolicyEngine;
  private readonly auditExporter?: AuditExporter;
  private readonly auditListeners = new Set<(record: AuditRecord) => void>();

  constructor(options?: PermissionGatewayOptions) {
    this.policyEngine = options?.policyEngine;
    this.auditExporter = options?.auditExporter;
  }

  onAudit(listener: (record: AuditRecord) => void): () => void {
    this.auditListeners.add(listener);
    return () => {
      this.auditListeners.delete(listener);
    };
  }

  addGrant(grant: Grant): void {
    const normalizedUri = grant.resourceUri ?? toBrowserResourceUri(grant.resourceRef);
    const normalizedFingerprint = grant.stateFingerprint ?? grant.documentVersion;
    this.grants.set(grant.id, {
      ...grant,
      resourceUri: normalizedUri,
      stateFingerprint: normalizedFingerprint,
      documentVersion: grant.documentVersion ?? normalizedFingerprint,
      actions: [...grant.actions],
    });
  }

  getGrant(grantId: string): Grant | undefined {
    return this.grants.get(grantId);
  }

  listGrantsForTask(taskId: string): Grant[] {
    return [...this.grants.values()].filter((g) => g.taskId === taskId);
  }

  listActiveGrants(options?: { principalId?: string; now?: Date }): Grant[] {
    const nowMs = (options?.now ?? new Date()).getTime();
    return [...this.grants.values()].filter((g) => {
      if (g.revokedAt) return false;
      if (Date.parse(g.expiresAt) <= nowMs) return false;
      if (options?.principalId && g.principalId !== options.principalId) return false;
      return true;
    });
  }

  revokeGrant(grantId: string, now = new Date()): boolean {
    const grant = this.grants.get(grantId);
    if (!grant) return false;
    grant.revokedAt = now.toISOString();
    this.recordAudit({
      principalId: grant.principalId,
      taskId: grant.taskId,
      action: 'grant:revoked',
      resourceRef: grant.resourceRef,
      resourceUri: grant.resourceUri,
      decision: 'deny',
      reason: 'revoked_by_user',
    });
    return true;
  }

  revokeGrantsForResource(principalId: string, resourceRef: string, now = new Date()): number {
    const targetUri = toBrowserResourceUri(resourceRef);
    let count = 0;
    for (const grant of this.grants.values()) {
      const matchesResource =
        grant.resourceRef === resourceRef || grant.resourceUri === targetUri;
      if (grant.principalId === principalId && matchesResource && !grant.revokedAt) {
        grant.revokedAt = now.toISOString();
        count += 1;
      }
    }
    return count;
  }

  revokeTaskGrants(taskId: string, now = new Date()): number {
    let count = 0;
    for (const grant of this.grants.values()) {
      if (grant.taskId === taskId && !grant.revokedAt) {
        grant.revokedAt = now.toISOString();
        count += 1;
      }
    }
    return count;
  }

  hasGrant(req: GrantCheckRequest): boolean {
    if (this.policyEngine) {
      const policyDecision = this.policyEngine.evaluate(req);
      if (policyDecision === 'deny') return false;
      if (policyDecision === 'allow') return true;
    }

    const nowMs = (req.now ?? new Date()).getTime();
    const reqUri = req.resourceUri ?? toBrowserResourceUri(req.resourceRef);
    const reqFingerprint = req.stateFingerprint ?? req.documentVersion;

    for (const grant of this.grants.values()) {
      if (grant.principalId !== req.principal.id) continue;
      if (grant.taskId !== req.taskId && grant.taskId !== '*') continue;
      if (grant.revokedAt) continue;
      if (Date.parse(grant.expiresAt) <= nowMs) continue;
      if (!grant.actions.includes(req.action)) continue;

      const grantUri = grant.resourceUri ?? toBrowserResourceUri(grant.resourceRef);
      const resourceMatches =
        grant.resourceRef === '*' ||
        grantUri === '*' ||
        grant.resourceRef === req.resourceRef ||
        grantUri === reqUri;
      if (!resourceMatches) continue;

      if (req.action === 'page:read_visible_text' || req.action === 'resource:read') {
        const grantFingerprint = grant.stateFingerprint ?? grant.documentVersion;
        if (!grantFingerprint || grantFingerprint !== reqFingerprint) {
          continue;
        }
      }

      return true;
    }
    return false;
  }

  assertGrant(req: GrantCheckRequest): void {
    const allowed = this.hasGrant(req);
    this.recordAudit({
      principalId: req.principal.id,
      taskId: req.taskId,
      action: req.action,
      resourceRef: req.resourceRef,
      resourceUri: req.resourceUri ?? toBrowserResourceUri(req.resourceRef),
      decision: allowed ? 'allow' : 'deny',
      reason: allowed ? undefined : 'missing_or_expired_grant',
    });

    if (!allowed) {
      // Deliberately omit task name, source URL, or quote to prevent info leakage (T08)
      throw new PermissionError('PERMISSION_DENIED', 'Access denied for requested action.');
    }
  }

  /**
   * Detects prompt-injection attempts inside untrusted web text.
   * Web content is strictly untrusted data and can never escalate permissions.
   */
  detectPromptInjection(text: string): string | null {
    for (const pattern of INJECTION_PATTERNS) {
      const match = text.match(pattern);
      if (match) {
        return match[0];
      }
    }
    return null;
  }

  recordPromptInjectionAttempt(principalId: string, taskId: string, resourceRef: string): void {
    this.recordAudit({
      principalId,
      taskId,
      action: 'page:untrusted_instruction_ignored',
      resourceRef,
      resourceUri: toBrowserResourceUri(resourceRef),
      decision: 'deny',
      reason: 'prompt_injection_detected',
    });
  }

  recordExternalActionAudit(entry: {
    principalId: string;
    action: string;
    resourceRef: string;
    decision: 'allow' | 'deny';
    reason?: string;
    taskId?: string;
  }): void {
    this.recordAudit({
      ...entry,
      resourceUri: toBrowserResourceUri(entry.resourceRef),
    });
  }

  getAuditLog(): readonly AuditRecord[] {
    return this.auditLog;
  }

  private recordAudit(entry: Omit<AuditRecord, 'id' | 'timestamp'>): void {
    this.auditSeq += 1;
    const record: AuditRecord = {
      id: `audit_${this.auditSeq}`,
      timestamp: new Date().toISOString(),
      ...entry,
    };
    this.auditLog.push(record);
    this.auditExporter?.onAuditRecord(record);
    for (const listener of this.auditListeners) {
      listener(record);
    }
  }
}

export class BudgetTracker {
  private reservedModelCalls = 0;
  private settledModelCalls = 0;
  private inputTokens = 0;
  private outputTokens = 0;
  private estimatedCostUsd = 0;

  private readonly budget: Budget;

  constructor(budget: Budget) {
    this.budget = budget;
  }

  reserveModelCall(): void {
    if (this.reservedModelCalls + 1 > this.budget.maxModelCalls) {
      throw new PermissionError(
        'BUDGET_EXCEEDED',
        `Model call limit (${this.budget.maxModelCalls}) exceeded.`,
      );
    }
    this.reservedModelCalls += 1;
  }

  settleModelCall(usage: {
    inputTokens: number;
    outputTokens: number;
    estimatedCostUsd: number;
  }): void {
    this.settledModelCalls += 1;
    this.inputTokens += usage.inputTokens;
    this.outputTokens += usage.outputTokens;
    this.estimatedCostUsd += usage.estimatedCostUsd;
  }

  getUsage() {
    return {
      modelCalls: this.settledModelCalls,
      reservedModelCalls: this.reservedModelCalls,
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      estimatedCostUsd: Number(this.estimatedCostUsd.toFixed(6)),
    };
  }
}
