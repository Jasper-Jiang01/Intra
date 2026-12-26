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

export interface PairingDecision {
  approved: boolean;
  clientId?: string;
  token?: string;
  label?: string;
  scopes?: ClientScope[];
}

export interface PairingRequestOptions {
  clientLabel?: string;
  waitTimeoutMs?: number;
  /** A live socket owns a blocking request. Polling clients use separate connections. */
  signal?: AbortSignal;
  confirmInstall?: boolean;
}

export interface PairingResponse {
  pairingId: string;
  status: PendingPairingRequest['status'] | 'install_required';
  authToken?: string;
  clientId?: string;
  reason?: 'timeout' | 'disconnected';
}

interface PairingEntry extends PendingPairingRequest {
  authToken?: string;
  deadline: number;
  signal?: AbortSignal;
  timer?: NodeJS.Timeout;
  disconnect?: () => void;
  resolve?: (response: PairingResponse) => void;
  confirmInstall: boolean;
  installing?: {
    client: { clientId: string; label: string; token: string; scopes: ClientScope[] };
    resolve: (result: PairingDecision) => void;
  };
}

const PAIRING_TIMEOUT_MS = 45_000;
const INSTALL_TIMEOUT_MS = 10_000;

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
 * capability scopes (`read_airlock` | `browser_actions` | `page_content`), and immediate revocation.
 */
export class BrokerPairingManager {
  private readonly deps: BrokerPairingDeps;
  private readonly pairedByToken = new Map<string, InternalPairedClient>();
  private readonly pendingPairings = new Map<string, PairingEntry>();

  constructor(deps: BrokerPairingDeps) {
    this.deps = deps;
  }

  async requestPairing(input: PairingRequestOptions): Promise<PairingResponse> {
    const requestedLabel =
      sanitizePayloadValue((input.clientLabel ?? 'External Coding Agent').slice(0, 48)) ||
      'External Coding Agent';
    this.deps.pruneTerminalState();
    const pairingId = this.deps.nextId('pair');
    const waitMs = Math.min(input.waitTimeoutMs ?? 0, PAIRING_TIMEOUT_MS);
    const signal = waitMs > 0 ? input.signal : undefined;
    const pending: PairingEntry = {
      pairingId,
      requestedLabel,
      status: 'pending_user',
      createdAt: new Date().toISOString(),
      deadline: Date.now() + (waitMs > 0 ? waitMs : PAIRING_TIMEOUT_MS),
      signal,
      confirmInstall: Boolean(input.confirmInstall && signal),
    };
    this.pendingPairings.set(pairingId, pending);
    const response = waitMs > 0
      ? new Promise<PairingResponse>((resolve) => { pending.resolve = resolve; })
      : undefined;

    pending.disconnect = () => this.rejectPending(pending, 'disconnected');
    signal?.addEventListener('abort', pending.disconnect, { once: true });
    pending.timer = setTimeout(
      () => this.rejectPending(pending, 'timeout'),
      pending.deadline - Date.now(),
    );
    if (!response) pending.timer.unref();
    if (signal?.aborted) {
      pending.disconnect();
    } else {
      this.deps.onPairingRequested?.({
        pairingId, requestedLabel, status: pending.status, createdAt: pending.createdAt,
      });
      this.deps.onStateChanged?.();
    }
    return response ?? { pairingId, status: pending.status };
  }

  private rejectPending(pending: PairingEntry, reason?: PairingResponse['reason']): void {
    if (pending.status !== 'pending_user') return;
    pending.status = 'rejected';
    pending.resolve?.({ pairingId: pending.pairingId, status: 'rejected', reason });
    pending.installing?.resolve({ approved: false });
    this.closePairing(pending);
    this.deps.onStateChanged?.();
  }

  private closePairing(pending: PairingEntry): void {
    clearTimeout(pending.timer);
    if (pending.disconnect) pending.signal?.removeEventListener('abort', pending.disconnect);
    delete pending.timer;
    delete pending.disconnect;
    delete pending.signal;
    delete pending.resolve;
    delete pending.installing;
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
  ): PairingDecision & { pendingInstall?: Promise<PairingDecision> } {
    const pending = this.pendingPairings.get(pairingId);
    if (!pending || pending.status !== 'pending_user' || pending.installing) {
      return { approved: false };
    }
    if (!approved || Date.now() >= pending.deadline || pending.signal?.aborted) {
      this.rejectPending(pending, approved ? 'timeout' : undefined);
      return { approved: false };
    }

    const client = {
      label: sanitizePayloadValue(overrideLabel?.trim() || pending.requestedLabel),
      clientId: this.deps.nextId('client'),
      token: `intra_pair_${randomBytes(20).toString('hex')}`,
      scopes: normalizeClientScopes(options?.scopes),
    };

    if (pending.confirmInstall) {
      // The CLI receives a provisional token only. No auth, keychain, or metrics until it
      // confirms the config write over the original connection.
      const pendingInstall = new Promise<PairingDecision>((resolve) => {
        pending.installing = { client, resolve };
      });
      pending.deadline = Date.now() + INSTALL_TIMEOUT_MS;
      clearTimeout(pending.timer);
      pending.timer = setTimeout(() => this.rejectPending(pending, 'timeout'), INSTALL_TIMEOUT_MS);
      pending.resolve?.({ pairingId, status: 'install_required', authToken: client.token });
      delete pending.resolve;
      this.deps.onStateChanged?.();
      return { approved: false, pendingInstall };
    }

    return this.activatePairing(pending, client);
  }

  confirmPairingInstall(pairingId: string, signal: AbortSignal): PairingResponse {
    const pending = this.pendingPairings.get(pairingId);
    if (!pending?.installing || pending.signal !== signal) {
      throw new PermissionError('PERMISSION_DENIED', 'Access denied for requested action.');
    }
    if (signal.aborted || Date.now() >= pending.deadline) {
      this.rejectPending(pending, 'timeout');
      return { pairingId, status: 'rejected', reason: 'timeout' };
    }
    const { client } = pending.installing;
    this.activatePairing(pending, client);
    return { pairingId, status: 'paired', clientId: client.clientId };
  }

  private activatePairing(
    pending: PairingEntry,
    client: NonNullable<PairingEntry['installing']>['client'],
  ): PairingDecision {
    const { pairingId } = pending;
    const { clientId, label, token, scopes } = client;
    this.restorePairedClient(client);
    pending.status = 'paired';
    pending.clientId = clientId;
    if (!pending.resolve && !pending.installing) pending.authToken = token;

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

    const decision = { approved: true, clientId, token, label, scopes };
    pending.resolve?.({ pairingId, status: 'paired', clientId, authToken: token });
    pending.installing?.resolve(decision);
    this.closePairing(pending);
    this.deps.onStateChanged?.();
    return decision;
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

  pairedPrincipal(clientId: string): Principal | undefined {
    for (const { principal } of this.pairedByToken.values()) {
      if (principal.id === clientId) return { ...principal };
    }
    return undefined;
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
      .filter((p) => p.status === 'pending_user' && !p.installing)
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

  updatePairedClientScopes(
    clientId: string,
    scopes: readonly ClientScope[],
  ): PairedClientRecord | null {
    for (const entry of this.pairedByToken.values()) {
      if (entry.principal.id === clientId) {
        entry.scopes = normalizeClientScopes(scopes);
        const label = entry.principal.label ?? clientId;
        this.deps.writeZeroBodyAudit({
          requestId: 'scope_update',
          principalId: clientId,
          clientLabel: label,
          fieldCategories: [...entry.scopes],
          decision: 'pairing_scopes_updated',
          sourceAnchorRef: 'client_pairing',
        });
        this.deps.onStateChanged?.();
        return {
          clientId: entry.principal.id,
          label,
          tokenPreview: `${entry.token.slice(0, 14)}…${entry.token.slice(-4)}`,
          scopes: [...entry.scopes],
          pairedAt: entry.pairedAt,
          lastSeenAt: entry.lastSeenAt,
        };
      }
    }
    return null;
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
}
