import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { sanitizePayloadValue } from '@intra/browser-engine';
import { PermissionError, type Principal } from '@intra/permissions';
import {
  normalizeClientScopes,
  type ClientScope,
  type PairedClientRecord,
  type PendingPairingRequest,
} from './broker-types.ts';
import type { DeliveryAuditRecord, OnboardingFunnelMetrics } from './store.ts';

interface InternalPairedClient {
  token: string;
  tokenDigest: Buffer;
  scopes: ClientScope[];
  principal: Principal;
  pairedAt: string;
  lastSeenAt?: string;
}

export interface BrokerPairingDeps {
  ownerUserId: string;
  nextId: (prefix: string) => string;
  writeZeroBodyAudit: (entry: Omit<DeliveryAuditRecord, 'id' | 'timestamp'>) => DeliveryAuditRecord;
  mutateFunnelMetrics: (mutator: (m: OnboardingFunnelMetrics, nowIso: string) => void) => void;
  pruneTerminalState: () => void;
  onClientRevoked: (clientId: string) => void;
  onPairingRequested?: (req: PendingPairingRequest) => void;
  onStateChanged?: () => void;
}

/**
 * Manages explicit user-confirmed client pairing, SHA-256 constant-time token verification,
 * capability scopes (`read_airlock` | `browser_actions`), and immediate revocation.
 */
export class BrokerPairingManager {
  private readonly deps: BrokerPairingDeps;
  private readonly pairedByToken = new Map<string, InternalPairedClient>();
  private readonly pendingPairings = new Map<
    string,
    PendingPairingRequest & { authToken?: string }
  >();
  private readonly pairingWaiters = new Map<
    string,
    Set<(res: PendingPairingRequest & { authToken?: string }) => void>
  >();

  constructor(deps: BrokerPairingDeps) {
    this.deps = deps;
  }

  async requestPairing(input: {
    clientLabel?: string;
    waitTimeoutMs?: number;
  }): Promise<{
    pairingId: string;
    status: 'pending_user' | 'paired' | 'rejected';
    authToken?: string;
    clientId?: string;
  }> {
    const requestedLabel =
      sanitizePayloadValue((input.clientLabel ?? 'External Coding Agent').slice(0, 48)) ||
      'External Coding Agent';
    this.deps.pruneTerminalState();
    const pairingId = this.deps.nextId('pair');
    const pending: PendingPairingRequest & { authToken?: string } = {
      pairingId,
      requestedLabel,
      status: 'pending_user',
      createdAt: new Date().toISOString(),
    };
    this.pendingPairings.set(pairingId, pending);
    this.deps.onPairingRequested?.({
      pairingId: pending.pairingId,
      requestedLabel: pending.requestedLabel,
      status: pending.status,
      createdAt: pending.createdAt,
    });
    this.deps.onStateChanged?.();

    const waitMs =
      typeof input.waitTimeoutMs === 'number' && input.waitTimeoutMs >= 0
        ? Math.min(input.waitTimeoutMs, 45_000)
        : 0;

    if (waitMs === 0) {
      return { pairingId, status: pending.status };
    }

    return new Promise((resolve) => {
      const current = this.pendingPairings.get(pairingId);
      if (current && current.status !== 'pending_user') {
        resolve({
          pairingId,
          status: current.status,
          authToken: current.authToken,
          clientId: current.clientId,
        });
        return;
      }

      const set = this.pairingWaiters.get(pairingId) ?? new Set();
      const onDone = (updated: PendingPairingRequest & { authToken?: string }) => {
        clearTimeout(timer);
        const tok = updated.authToken;
        delete updated.authToken;
        resolve({
          pairingId,
          status: updated.status,
          authToken: tok,
          clientId: updated.clientId,
        });
      };
      set.add(onDone);
      this.pairingWaiters.set(pairingId, set);

      const timer = setTimeout(() => {
        set.delete(onDone);
        const latest = this.pendingPairings.get(pairingId)!;
        resolve({ pairingId, status: latest.status });
      }, waitMs);
    });
  }

  getPairingStatus(pairingId: string): {
    pairingId: string;
    status: 'pending_user' | 'paired' | 'rejected';
    authToken?: string;
    clientId?: string;
  } {
    const found = this.pendingPairings.get(pairingId);
    if (!found) {
      throw new PermissionError('PERMISSION_DENIED', 'Access denied for requested action.');
    }
    const tok = found.authToken;
    if (tok) {
      delete found.authToken;
    }
    return {
      pairingId: found.pairingId,
      status: found.status,
      ...(tok ? { authToken: tok } : {}),
      ...(found.clientId ? { clientId: found.clientId } : {}),
    };
  }

  confirmPairing(
    pairingId: string,
    approved: boolean,
    overrideLabel?: string,
    options?: { scopes?: readonly ClientScope[] },
  ): { approved: boolean; clientId?: string; token?: string; label?: string; scopes?: ClientScope[] } {
    const pending = this.pendingPairings.get(pairingId);
    if (!pending || pending.status !== 'pending_user') {
      return { approved: false };
    }

    if (!approved) {
      pending.status = 'rejected';
      this.notifyPairingWaiters(pairingId, pending);
      this.deps.onStateChanged?.();
      return { approved: false };
    }

    const label = sanitizePayloadValue(overrideLabel?.trim() || pending.requestedLabel);
    const clientId = this.deps.nextId('client');
    const token = `intra_pair_${randomBytes(20).toString('hex')}`;
    const scopes = normalizeClientScopes(options?.scopes);
    this.restorePairedClient({ clientId, label, token, scopes });

    pending.status = 'paired';
    pending.clientId = clientId;
    pending.authToken = token;

    this.deps.writeZeroBodyAudit({
      requestId: pairingId,
      principalId: clientId,
      clientLabel: label,
      fieldCategories: scopes,
      decision: 'pairing_approved',
      sourceAnchorRef: 'client_pairing',
    });

    this.deps.mutateFunnelMetrics((m, nowIso) => {
      m.counters.pairingApprovedCount += 1;
      if (!m.firstPairedAt) {
        m.firstPairedAt = nowIso;
        m.installToPairMs = Math.max(0, Date.parse(nowIso) - Date.parse(m.appInitializedAt));
      }
    });

    this.notifyPairingWaiters(pairingId, pending);
    this.deps.onStateChanged?.();
    return { approved: true, clientId, token, label, scopes };
  }

  restorePairedClient(input: {
    clientId: string;
    label: string;
    token: string;
    scopes?: readonly ClientScope[];
    pairedAt?: string;
  }): Principal {
    for (const [tok, existing] of this.pairedByToken.entries()) {
      if (existing.principal.id === input.clientId) {
        this.pairedByToken.delete(tok);
      }
    }
    const principal: Principal = {
      id: input.clientId,
      type: 'external_agent',
      ownerUserId: this.deps.ownerUserId,
      label: input.label,
    };
    const tokenDigest = createHash('sha256').update(input.token, 'utf8').digest();
    this.pairedByToken.set(input.token, {
      token: input.token,
      tokenDigest,
      scopes: normalizeClientScopes(input.scopes),
      principal,
      pairedAt: input.pairedAt ?? new Date().toISOString(),
    });
    return principal;
  }

  authenticateToken(authToken?: string): Principal {
    if (!authToken) {
      throw new PermissionError('PERMISSION_DENIED', 'Access denied for requested action.');
    }
    const incomingDigest = createHash('sha256').update(authToken, 'utf8').digest();
    let matched: InternalPairedClient | undefined;
    for (const entry of this.pairedByToken.values()) {
      if (
        entry.tokenDigest.length === incomingDigest.length &&
        timingSafeEqual(entry.tokenDigest, incomingDigest)
      ) {
        matched = entry;
      }
    }
    if (!matched) {
      throw new PermissionError('PERMISSION_DENIED', 'Access denied for requested action.');
    }
    matched.lastSeenAt = new Date().toISOString();
    return { ...matched.principal };
  }

  getClientScopes(principalId: string): ClientScope[] {
    for (const entry of this.pairedByToken.values()) {
      if (entry.principal.id === principalId) {
        return [...entry.scopes];
      }
    }
    return [];
  }

  assertClientScope(principalId: string, requiredScope: ClientScope): void {
    let matched: InternalPairedClient | undefined;
    for (const entry of this.pairedByToken.values()) {
      if (entry.principal.id === principalId) {
        matched = entry;
        break;
      }
    }
    if (!matched || !matched.scopes.includes(requiredScope)) {
      this.deps.writeZeroBodyAudit({
        requestId: 'scope_check',
        principalId,
        clientLabel: matched?.principal.label ?? principalId,
        fieldCategories: [requiredScope],
        decision: 'denied_scope_blocked',
        sourceAnchorRef: `scope:${requiredScope}`,
      });
      const err = new Error(
        `Access denied: ${requiredScope} scope is not enabled for this client.`,
      ) as Error & { code?: string };
      err.code = 'SCOPE_DENIED';
      throw err;
    }
  }

  listPendingPairings(): PendingPairingRequest[] {
    return [...this.pendingPairings.values()]
      .filter((p) => p.status === 'pending_user')
      .map(({ pairingId, requestedLabel, status, createdAt }) => ({
        pairingId,
        requestedLabel,
        status,
        createdAt,
      }));
  }

  listPairedClients(): PairedClientRecord[] {
    return [...this.pairedByToken.values()].map((c) => ({
      clientId: c.principal.id,
      label: c.principal.label ?? c.principal.id,
      tokenPreview: `${c.token.slice(0, 14)}…${c.token.slice(-4)}`,
      scopes: [...c.scopes],
      pairedAt: c.pairedAt,
      lastSeenAt: c.lastSeenAt,
    }));
  }

  getPairedTokens(): string[] {
    return [...this.pairedByToken.keys()];
  }

  exportPairedClientsForKeychain(): Array<{
    clientId: string;
    label: string;
    token: string;
    scopes: ClientScope[];
    pairedAt: string;
  }> {
    return [...this.pairedByToken.values()].map((c) => ({
      clientId: c.principal.id,
      label: c.principal.label ?? c.principal.id,
      token: c.token,
      scopes: [...c.scopes],
      pairedAt: c.pairedAt,
    }));
  }

  revokePairedClient(clientId: string): boolean {
    let label = clientId;
    let removed = false;
    for (const [tok, entry] of this.pairedByToken.entries()) {
      if (entry.principal.id === clientId) {
        label = entry.principal.label ?? clientId;
        this.pairedByToken.delete(tok);
        removed = true;
      }
    }

    if (removed) {
      this.deps.onClientRevoked(clientId);
      this.deps.writeZeroBodyAudit({
        requestId: 'revocation',
        principalId: clientId,
        clientLabel: label,
        fieldCategories: [],
        decision: 'pairing_revoked',
        sourceAnchorRef: 'client_pairing',
      });
      this.deps.mutateFunnelMetrics((m) => {
        m.counters.pairingRevokedCount += 1;
      });
      this.deps.onStateChanged?.();
    }
    return removed;
  }

  pruneTerminalPairings(maxEntries: number): void {
    const terminalPairings = [...this.pendingPairings.values()]
      .filter((p) => p.status !== 'pending_user')
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    if (terminalPairings.length > maxEntries) {
      for (const old of terminalPairings.slice(0, terminalPairings.length - maxEntries)) {
        this.pendingPairings.delete(old.pairingId);
      }
    }
  }

  private notifyPairingWaiters(
    pairingId: string,
    updated: PendingPairingRequest & { authToken?: string },
  ): void {
    const set = this.pairingWaiters.get(pairingId);
    if (!set) return;
    this.pairingWaiters.delete(pairingId);
    for (const fn of set) {
      fn(updated);
    }
  }
}
