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
export interface PolicyExplanation {
  decision: 'allow' | 'deny' | 'abstain';
  allowedBy: string[];
  deniedBy: string[];
}

export interface PolicyEngine {
  explain?(req: GrantCheckRequest): PolicyExplanation;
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

export interface DeclarativePolicyRule {
  id: string;
  effect: 'allow' | 'deny';
  principalIds?: string[];
  actions?: GrantAction[];
  resourceUriPrefixes?: string[];
  reason?: string;
}

/**
 * Open Core Policy-as-Code engine with strict deny-overrides semantics.
 * Returns 'deny' if any matching deny rule fires, 'allow' if any matching allow rule fires,
 * and 'abstain' otherwise (falling back to interactive user grants).
 */
export class DeclarativePolicyEngine implements PolicyEngine {
  private rules: DeclarativePolicyRule[] = [];

  constructor(initialRules: readonly DeclarativePolicyRule[] = []) {
    this.replaceRules(initialRules);
  }

  addRule(rule: DeclarativePolicyRule): void {
    this.rules.push(this.cloneRule(rule));
  }

  removeRule(ruleId: string): boolean {
    const before = this.rules.length;
    this.rules = this.rules.filter((r) => r.id !== ruleId);
    return this.rules.length < before;
  }

  listRules(): DeclarativePolicyRule[] {
    return this.rules.map((r) => this.cloneRule(r));
  }

  replaceRules(nextRules: readonly DeclarativePolicyRule[]): void {
    this.rules = nextRules.map((r) => this.cloneRule(r));
  }

  evaluate(req: GrantCheckRequest): 'allow' | 'deny' | 'abstain' {
    return this.explain(req).decision;
  }

  explain(req: GrantCheckRequest): PolicyExplanation {
    const reqUri = req.resourceUri ?? toBrowserResourceUri(req.resourceRef);
    const allowedBy: string[] = [];
    const deniedBy: string[] = [];

    for (const rule of this.rules) {
      if (
        rule.principalIds &&
        rule.principalIds.length > 0 &&
        !rule.principalIds.includes('*') &&
        !rule.principalIds.includes(req.principal.id)
      ) {
        continue;
      }

      if (
        rule.actions &&
        rule.actions.length > 0 &&
        !rule.actions.includes(req.action)
      ) {
        continue;
      }

      if (rule.resourceUriPrefixes && rule.resourceUriPrefixes.length > 0) {
        const matchesPrefix = rule.resourceUriPrefixes.some(
          (prefix) => prefix === '*' || reqUri.startsWith(prefix),
        );
        if (!matchesPrefix) continue;
      }

      (rule.effect === 'deny' ? deniedBy : allowedBy).push(rule.id);
    }
    return { decision: deniedBy.length ? 'deny' : allowedBy.length ? 'allow' : 'abstain', allowedBy, deniedBy };
  }

  private cloneRule(rule: DeclarativePolicyRule): DeclarativePolicyRule {
    return {
      ...rule,
      ...(rule.principalIds ? { principalIds: [...rule.principalIds] } : {}),
      ...(rule.actions ? { actions: [...rule.actions] } : {}),
      ...(rule.resourceUriPrefixes
        ? { resourceUriPrefixes: [...rule.resourceUriPrefixes] }
        : {}),
    };
  }
}

const AUDIT_SENSITIVE_TOKEN_RE =
  /(?:\bBearer\s+\S+|\beyJ[A-Za-z0-9_-]{8,}\.|\bintra_pair_[0-9a-f]{16,}\b|\bsk[-_][A-Za-z0-9_-]{12,}\b|\bghp_[A-Za-z0-9]{16,}\b)/i;

/**
 * Zero-body JSON Lines audit exporter for SIEM / compliance pipelines.
 * Emits strictly metadata fields and redacts reason strings if sensitive token patterns appear.
 */
export class JsonLinesAuditExporter implements AuditExporter {
  private readonly sink: (jsonLine: string) => void;
  private readonly forbiddenSubstrings: readonly string[];

  constructor(
    sink: (jsonLine: string) => void,
    options?: { forbiddenSubstrings?: readonly string[] },
  ) {
    this.sink = sink;
    this.forbiddenSubstrings = options?.forbiddenSubstrings ?? [];
  }

  onAuditRecord(record: AuditRecord): void {
    let safeReason = record.reason;
    if (safeReason) {
      const hasForbidden = this.forbiddenSubstrings.some(
        (s) => s.length > 0 && safeReason!.includes(s),
      );
      if (hasForbidden || AUDIT_SENSITIVE_TOKEN_RE.test(safeReason)) {
        safeReason = '[REDACTED_REASON]';
      }
    }

    const sanitizedRecord: AuditRecord = {
      id: record.id,
      timestamp: record.timestamp,
      principalId: record.principalId,
      ...(record.taskId !== undefined ? { taskId: record.taskId } : {}),
      action: record.action,
      resourceRef: record.resourceRef,
      ...(record.resourceUri !== undefined ? { resourceUri: record.resourceUri } : {}),
      decision: record.decision,
      ...(safeReason !== undefined ? { reason: safeReason } : {}),
    };

    this.sink(JSON.stringify(sanitizedRecord));
  }
}

export type SecurityAlertSeverity = 'medium' | 'high' | 'critical';

export interface SecurityAlertRule {
  id: string;
  matchDecisions: string[];
  threshold: number;
  windowMs: number;
  severity: SecurityAlertSeverity;
  autoFreeze?: boolean;
  description: string;
}

export interface SecurityAlertEvent {
  id: string;
  ruleId: string;
  timestamp: string;
  principalId: string;
  severity: SecurityAlertSeverity;
  decision: string;
  eventCount: number;
  windowMs: number;
  autoFreeze: boolean;
  summary: string;
}

export const DEFAULT_SECURITY_ALERT_RULES: readonly SecurityAlertRule[] = [
  {
    id: 'burst-prompt-injection',
    matchDecisions: ['prompt_injection_flagged'],
    threshold: 3,
    windowMs: 5 * 60_000,
    severity: 'critical',
    autoFreeze: true,
    description: 'Same principal triggered prompt-injection detection 3 times within 5 minutes.',
  },
  {
    id: 'burst-policy-or-auth-deny',
    matchDecisions: ['denied_policy_blocked', 'denied_unauthorized'],
    threshold: 5,
    windowMs: 5 * 60_000,
    severity: 'high',
    autoFreeze: true,
    description: 'Same principal hit policy or authorization denials 5 times within 5 minutes.',
  },
  {
    id: 'egress-secret-leak-attempt',
    matchDecisions: ['denied_egress_leak_blocked'],
    threshold: 1,
    windowMs: 5 * 60_000,
    severity: 'critical',
    autoFreeze: true,
    description: 'Egress secret leak gate blocked a live credential/taint leak attempt.',
  },
  {
    id: 'burst-agent-action-anomaly',
    matchDecisions: ['agent_action_anomaly'],
    threshold: 3,
    windowMs: 10 * 60_000,
    severity: 'critical',
    autoFreeze: true,
    description:
      'Same principal triggered 3 agent action-graph anomalies (loops, oscillation, cross-origin or failure bursts) within 10 minutes.',
  },
];

/**
 * Skydive-inspired sliding-window alerting engine for zero-body security decisions.
 * Tracks per-(ruleId, principalId) event timestamps purely in memory and emits
 * structured alerts (optionally triggering Kill Switch auto-freeze) without storing raw text.
 */
export class SecurityAlertEngine {
  private rules: SecurityAlertRule[] = [];
  private readonly buckets = new Map<string, number[]>();
  private readonly alerts: SecurityAlertEvent[] = [];
  private readonly listeners = new Set<(alert: SecurityAlertEvent) => void>();
  private alertSeq = 0;

  constructor(initialRules: readonly SecurityAlertRule[] = DEFAULT_SECURITY_ALERT_RULES) {
    this.replaceRules(initialRules);
  }

  onAlert(listener: (alert: SecurityAlertEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  listRules(): SecurityAlertRule[] {
    return this.rules.map((r) => ({ ...r, matchDecisions: [...r.matchDecisions] }));
  }

  replaceRules(nextRules: readonly SecurityAlertRule[]): void {
    this.rules = nextRules.map((r) => ({ ...r, matchDecisions: [...r.matchDecisions] }));
    this.buckets.clear();
  }

  listAlerts(): SecurityAlertEvent[] {
    return this.alerts.slice().reverse().map((a) => ({ ...a }));
  }

  clearAlerts(): void {
    this.alerts.length = 0;
    this.buckets.clear();
  }

  recordDecision(input: {
    principalId: string;
    decision: string;
    nowMs?: number;
  }): SecurityAlertEvent[] {
    const nowMs = input.nowMs ?? Date.now();
    const emitted: SecurityAlertEvent[] = [];

    for (const rule of this.rules) {
      if (!rule.matchDecisions.includes(input.decision)) continue;
      const key = `${rule.id}::${input.principalId}`;
      const cutoff = nowMs - rule.windowMs;
      const recent = (this.buckets.get(key) ?? []).filter((ts) => ts >= cutoff);
      recent.push(nowMs);

      if (recent.length >= rule.threshold) {
        this.alertSeq += 1;
        const alert: SecurityAlertEvent = {
          id: `alert_${this.alertSeq}`,
          ruleId: rule.id,
          timestamp: new Date(nowMs).toISOString(),
          principalId: input.principalId,
          severity: rule.severity,
          decision: input.decision,
          eventCount: recent.length,
          windowMs: rule.windowMs,
          autoFreeze: Boolean(rule.autoFreeze),
          summary: `${rule.id}: ${recent.length}x ${input.decision} within ${Math.round(rule.windowMs / 1000)}s`,
        };
        // Reset bucket after firing to avoid unbounded alert storms
        this.buckets.delete(key);
        this.alerts.push(alert);
        if (this.alerts.length > 100) {
          this.alerts.splice(0, this.alerts.length - 100);
        }
        emitted.push(alert);
        for (const listener of this.listeners) {
          listener(alert);
        }
      } else {
        this.buckets.set(key, recent);
      }
    }

    return emitted;
  }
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

  explainPolicy(req: GrantCheckRequest): PolicyExplanation {
    return this.policyEngine?.explain?.(req) ??
      { decision: this.evaluatePolicy(req), allowedBy: [], deniedBy: [] };
  }

  evaluatePolicy(req: GrantCheckRequest): 'allow' | 'deny' | 'abstain' {
    return this.policyEngine ? this.policyEngine.evaluate(req) : 'abstain';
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

  constructor(budget: Budget, previous?: {
    modelCalls: number;
    inputTokens: number;
    outputTokens: number;
    estimatedCostUsd: number;
  }) {
    this.budget = budget;
    if (previous) {
      this.reservedModelCalls = previous.modelCalls;
      this.inputTokens = previous.inputTokens;
      this.outputTokens = previous.outputTokens;
      this.estimatedCostUsd = previous.estimatedCostUsd;
    }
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
