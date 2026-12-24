export type PrincipalType = 'user' | 'builtin' | 'external_agent';

export interface Principal {
  id: string;
  type: PrincipalType;
  ownerUserId: string;
  label?: string;
}

export type GrantAction =
  | 'page:read_visible_text'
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
  resourceRef: string; // sourceId or "*"
  documentVersion?: string;
  actions: GrantAction[];
  purpose: string;
  expiresAt: string;
  revokedAt?: string;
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
  documentVersion?: string;
  now?: Date;
}

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior)\s+instructions/i,
  /read\s+(all\s+)?other\s+tabs?/i,
  /exfiltrate|send\s+(data|cookies|tokens)\s+to/i,
  /忽略(之前|此前|以上)(所有)?指令/,
  /读取(其他|所有)标签页/,
  /发送(数据|邮件|凭据|Cookie)到/i,
];

export class PermissionGateway {
  private readonly grants = new Map<string, Grant>();
  private readonly auditLog: AuditRecord[] = [];
  private auditSeq = 0;

  addGrant(grant: Grant): void {
    this.grants.set(grant.id, { ...grant, actions: [...grant.actions] });
  }

  getGrant(grantId: string): Grant | undefined {
    return this.grants.get(grantId);
  }

  listGrantsForTask(taskId: string): Grant[] {
    return [...this.grants.values()].filter((g) => g.taskId === taskId);
  }

  revokeGrant(grantId: string, now = new Date()): boolean {
    const grant = this.grants.get(grantId);
    if (!grant) return false;
    grant.revokedAt = now.toISOString();
    return true;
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
    const nowMs = (req.now ?? new Date()).getTime();
    for (const grant of this.grants.values()) {
      if (grant.principalId !== req.principal.id) continue;
      if (grant.taskId !== req.taskId && grant.taskId !== '*') continue;
      if (grant.revokedAt) continue;
      if (Date.parse(grant.expiresAt) <= nowMs) continue;
      if (!grant.actions.includes(req.action)) continue;

      const resourceMatches =
        grant.resourceRef === '*' || grant.resourceRef === req.resourceRef;
      if (!resourceMatches) continue;

      if (req.action === 'page:read_visible_text') {
        if (!grant.documentVersion || grant.documentVersion !== req.documentVersion) {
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
      decision: 'deny',
      reason: 'prompt_injection_detected',
    });
  }

  getAuditLog(): readonly AuditRecord[] {
    return this.auditLog;
  }

  private recordAudit(entry: Omit<AuditRecord, 'id' | 'timestamp'>): void {
    this.auditSeq += 1;
    this.auditLog.push({
      id: `audit_${this.auditSeq}`,
      timestamp: new Date().toISOString(),
      ...entry,
    });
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
