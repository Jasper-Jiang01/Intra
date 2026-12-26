import { chmodSync, existsSync, mkdirSync, unlinkSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  PermissionError,
  toBrowserResourceUri,
  type Principal,
  type SecurityAlertEvent,
} from '@intra/permissions';
import {
  SafeBrowserAgentController,
} from './agent-session.ts';
import {
  EphemeralDeliveryBroker,
  type ApprovedDeliveryPayload,
  type DeliveryRequestStatus,
  type PendingPairingRequest,
  type ReadRequestSummary,
} from './ephemeral-broker.ts';
import type { TaskService } from './service.ts';
import { ActivityEventLog } from './activity-events.ts';
import type { CreateTaskInput, RerunTaskInput } from './types.ts';

export type IpcRpcMethod =
  | 'pairing.request'
  | 'pairing.installed'
  | 'pairing.status'
  | 'pairing.getCapabilities'
  | 'delivery.requestRead'
  | 'delivery.getStatus'
  | 'delivery.getResult'
  | 'delivery.cancel'
  | 'delivery.locateEvidence'
  | 'browser.observePage'
  | 'browser.navigate'
  | 'browser.clickRef'
  | 'browser.fillRef'
  | 'browser.scrollPage'
  | 'tasks.create'
  | 'tasks.rerun'
  | 'runs.get'
  | 'runs.waitForCompletion'
  | 'runs.events'
  | 'runs.cancel'
  | 'artifacts.get'
  | 'evidence.get';

export interface IpcRpcRequest {
  id: string;
  authToken?: string;
  principal?: {
    id: string;
    label?: string;
  };
  method: string;
  params: Record<string, unknown>;
}

export interface IpcRpcResponse {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: {
    code: string;
    message: string;
  };
}

export interface ExternalApprovalHookRequest {
  principal: Principal;
  method: string;
  goal?: string;
  sourceIds?: string[];
}

export interface LocalIpcServerOptions {
  socketPath: string;
  service: TaskService;
  broker?: EphemeralDeliveryBroker;
  agentSession?: SafeBrowserAgentController;
  /** Shared unified activity event stream; pass the same log given to an injected agentSession. */
  activityLog?: ActivityEventLog;
  ownerUserId?: string;
  /**
   * Enforces explicit client pairing credentials on all external read/delivery methods (`T13`).
   */
  requireAuthToken?: boolean;
  /**
   * Maximum byte length accepted for a single newline-delimited IPC frame. Defaults to 256 KiB.
   */
  maxLineBytes?: number;
  /**
   * Optional host peer authorization hook executed when a local client connects to the Unix socket.
   */
  authorizeSocketPeer?: (socket: net.Socket) => boolean;
  onApprovalRequired?: (req: ExternalApprovalHookRequest) => Promise<boolean>;
  onPairingRequested?: (req: PendingPairingRequest) => void;
  onReadRequested?: (req: ReadRequestSummary) => void;
  autoFreezeOnAlert?: boolean;
  onSecurityAlert?: (alert: SecurityAlertEvent) => void;
  onStateChanged?: () => void;
}

/**
 * Local IPC for pairing, single-use delivery, explicitly assigned tab actions and SDK tasks.
 * Remote callers cannot enumerate, create or assign tabs.
 */
export class LocalIpcServer {
  private server: net.Server | null = null;
  private readonly options: LocalIpcServerOptions;
  readonly broker: EphemeralDeliveryBroker;
  readonly agentSession: SafeBrowserAgentController;
  readonly activityLog: ActivityEventLog;

  constructor(options: LocalIpcServerOptions) {
    this.options = options;
    this.activityLog = options.activityLog ?? new ActivityEventLog();
    this.broker =
      options.broker ??
      new EphemeralDeliveryBroker({
        activityLog: this.activityLog,
        store: options.service.store,
        permissions: options.service.permissions,
        getBrowserEngine: () => options.service.browserEngine,
        ownerUserId: options.ownerUserId,
        onPairingRequested: options.onPairingRequested,
        onReadRequested: options.onReadRequested,
        autoFreezeOnAlert: options.autoFreezeOnAlert,
        onSecurityAlert: options.onSecurityAlert,
        onStateChanged: options.onStateChanged,
      });
    this.agentSession =
      options.agentSession ??
      new SafeBrowserAgentController({
        activityLog: this.activityLog,
        permissions: options.service.permissions,
        getBrowserEngine: () => options.service.browserEngine,
        isFrozen: () => this.broker.isFrozen(),
        ownerUserId: options.ownerUserId,
      });
  }

  get listening(): boolean {
    return this.server?.listening ?? false;
  }

  async start(): Promise<void> {
    const { socketPath } = this.options;
    const isWindowsPipe = socketPath.startsWith('\\\\.\\pipe\\');
    if (!isWindowsPipe) {
      const socketDir = path.dirname(socketPath);
      mkdirSync(socketDir, { recursive: true });
      if (socketDir !== '/tmp' && socketDir !== os.tmpdir()) {
        try {
          chmodSync(socketDir, 0o700);
        } catch {
          // Ignore chmod errors on non-POSIX filesystems
        }
      }
      if (existsSync(socketPath)) {
        unlinkSync(socketPath);
      }
    }

    this.server = net.createServer((socket) => {
      this.attachSocket(socket);
    });

    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(socketPath, () => {
        if (!isWindowsPipe) {
          try {
            chmodSync(socketPath, 0o600);
          } catch {
            // Ignore chmod errors on non-POSIX filesystems
          }
        }
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    if (!this.options.socketPath.startsWith('\\\\.\\pipe\\') && existsSync(this.options.socketPath)) {
      try {
        unlinkSync(this.options.socketPath);
      } catch {
        // Ignore cleanup race
      }
    }
  }

  attachSocket(socket: net.Socket): void {
    const maxLineBytes = this.options.maxLineBytes ?? 256 * 1024;
    if (this.options.authorizeSocketPeer && !this.options.authorizeSocketPeer(socket)) {
      const denied: IpcRpcResponse = {
        id: 'unknown',
        ok: false,
        error: { code: 'PERMISSION_DENIED', message: 'Access denied for requested action.' },
      };
      // No reader is attached to a rejected peer. Close both halves once the
      // denial is flushed or server.stop() can wait forever on unread input.
      socket.once('error', () => socket.destroy());
      socket.write(`${JSON.stringify(denied)}\n`);
      socket.end(() => socket.destroy());
      return;
    }

    const connection = new AbortController();
    const disconnect = () => connection.abort();
    socket.once('end', disconnect);
    socket.once('close', disconnect);
    socket.on('error', disconnect);
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      buffer += chunk;
      let newlineIdx = buffer.indexOf('\n');
      if (newlineIdx === -1 && Buffer.byteLength(buffer, 'utf8') > maxLineBytes) {
        const tooLarge: IpcRpcResponse = {
          id: 'unknown',
          ok: false,
          error: { code: 'PAYLOAD_TOO_LARGE', message: 'IPC frame exceeded maximum size.' },
        };
        socket.write(`${JSON.stringify(tooLarge)}\n`);
        socket.destroy();
        return;
      }
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);
        if (Buffer.byteLength(line, 'utf8') > maxLineBytes) {
          const tooLarge: IpcRpcResponse = {
            id: 'unknown',
            ok: false,
            error: { code: 'PAYLOAD_TOO_LARGE', message: 'IPC frame exceeded maximum size.' },
          };
          socket.write(`${JSON.stringify(tooLarge)}\n`);
          socket.destroy();
          return;
        }
        if (line) {
          void this.handleLine(line, socket, connection.signal);
        }
        newlineIdx = buffer.indexOf('\n');
      }
    });
  }

  private async handleLine(line: string, socket: net.Socket, signal: AbortSignal): Promise<void> {
    const rawResp = await this.handleRawJsonLine(line, signal);
    if (socket.destroyed || !socket.writable) return;
    socket.write(`${rawResp}\n`);
  }

  async handleRawJsonLine(line: string, signal?: AbortSignal): Promise<string> {
    let req: IpcRpcRequest;
    try {
      req = JSON.parse(line) as IpcRpcRequest;
    } catch {
      const resp: IpcRpcResponse = {
        id: 'unknown',
        ok: false,
        error: { code: 'INVALID_JSON', message: 'Malformed IPC JSON line.' },
      };
      return JSON.stringify(resp);
    }

    try {
      const result = await this.dispatch(req, signal);
      const resp: IpcRpcResponse = { id: req.id, ok: true, result };
      return JSON.stringify(resp);
    } catch (err) {
      const code =
        err instanceof PermissionError
          ? err.code
          : err && typeof err === 'object' && 'code' in err
            ? String((err as { code: unknown }).code)
            : 'INTERNAL_ERROR';
      // Zero sensitive leak in error messages (T08 & T20)
      const message =
        err instanceof PermissionError
          ? 'Access denied for requested action.'
          : err instanceof Error
            ? err.message
            : 'Request failed.';
      const resp: IpcRpcResponse = {
        id: req.id,
        ok: false,
        error: { code, message },
      };
      return JSON.stringify(resp);
    }
  }

  private resolveCallerPrincipal(req: IpcRpcRequest, enforcePairing: boolean): Principal {
    if (req.authToken || enforcePairing || this.options.requireAuthToken) {
      return this.broker.authenticateToken(req.authToken);
    }
    return {
      id: req.principal?.id || 'external_unknown',
      type: 'external_agent',
      ownerUserId: this.options.ownerUserId ?? 'user_local',
      label: req.principal?.label,
    };
  }

  private async dispatch(req: IpcRpcRequest, signal?: AbortSignal): Promise<unknown> {
    const { service, onApprovalRequired } = this.options;
    const p = req.params ?? {};

    switch (req.method) {
      // 1. Explicit Pairing Handshake (user must click "确认配对" in Intra UI)
      case 'pairing.installed':
        if (!signal) throw new PermissionError('PERMISSION_DENIED', 'Live connection required.');
        return this.broker.confirmPairingInstall(String(p.pairingId ?? ''), signal);

      case 'pairing.request':
        return this.broker.requestPairing({
          signal,
          confirmInstall: p.confirmInstall === true,
          clientLabel: p.clientLabel ? String(p.clientLabel) : req.principal?.label,
          waitTimeoutMs: typeof p.waitTimeoutMs === 'number' ? p.waitTimeoutMs : 0,
        });

      case 'pairing.status':
        return this.broker.getPairingStatus(String(p.pairingId ?? ''));

      case 'pairing.getCapabilities': {
        const principal = this.resolveCallerPrincipal(req, true);
        const scopes = this.broker.getClientScopes(principal.id);
        return {
          browserActions: scopes.includes('browser_actions'),
          pageContent: scopes.includes('page_content'),
        };
      }

      // 2. Converged v0.1 Single-Use Read & Delivery Primitives (strictly require paired token!)
      case 'delivery.requestRead': {
        const principal = this.resolveCallerPrincipal(req, true);
        return this.broker.requestRead(principal, {
          signal,
          purpose: String(p.purpose ?? ''),
          requestedFields: Array.isArray(p.requestedFields)
            ? (p.requestedFields as string[])
            : undefined,
          waitTimeoutMs: typeof p.waitTimeoutMs === 'number' ? p.waitTimeoutMs : undefined,
        });
      }

      case 'delivery.getStatus': {
        const principal = this.resolveCallerPrincipal(req, true);
        return this.broker.getStatus(
          principal,
          String(p.requestId ?? ''),
          typeof p.waitTimeoutMs === 'number' ? p.waitTimeoutMs : 0,
        );
      }

      case 'delivery.getResult': {
        const principal = this.resolveCallerPrincipal(req, true);
        const payload: ApprovedDeliveryPayload = await this.broker.consumeApprovedResult(
          principal,
          String(p.requestId ?? ''),
        );
        return payload;
      }

      case 'delivery.cancel': {
        const principal = this.resolveCallerPrincipal(req, true);
        const res: { requestId: string; status: DeliveryRequestStatus } =
          this.broker.cancelByClient(principal, String(p.requestId ?? ''));
        return res;
      }

      case 'delivery.locateEvidence': {
        const principal = this.resolveCallerPrincipal(req, true);
        return this.broker.locateEvidence(principal, String(p.evidenceId ?? ''));
      }

      // 2.5 Safe Controlled Browser Actions (paired-token + explicit browser_actions scope, zero raw CDP, Isolated World)
      case 'browser.observePage':
      case 'browser.navigate':
      case 'browser.clickRef':
      case 'browser.fillRef':
      case 'browser.scrollPage': {
        const principal = this.resolveCallerPrincipal(req, true);
        const grant = this.broker.authorizeTabAction(principal.id, p.tabId);
        const { tabId } = grant;
        const ref = String(p.ref ?? '');
        const fingerprint = String(p.stateFingerprint ?? '');
        switch (req.method) {
          case 'browser.observePage': {
            const snap = await this.agentSession.observePage(principal, tabId, grant, p.handoffTask, {
              region: p.region,
              sinceFingerprint: p.sinceFingerprint,
            });
            grant.assertCurrent(Boolean(snap.delta));
            return this.agentSession.projectObservationForCaller(snap, {
              includeContent: grant.includeContent(),
            });
          }
          case 'browser.navigate':
            return this.agentSession.navigate(principal, String(p.url ?? ''), tabId, grant);
          case 'browser.clickRef':
            return this.agentSession.click(principal, ref, fingerprint, tabId, grant);
          case 'browser.fillRef':
            return this.agentSession.fill(principal, ref, String(p.value ?? ''), fingerprint, tabId, grant);
          default: {
            const dir = p.direction === 'up' || p.direction === 'top' || p.direction === 'bottom'
              ? p.direction : 'down';
            return this.agentSession.scroll(principal, dir,
              typeof p.amount === 'number' ? p.amount : 520, tabId, grant);
          }
        }
      }

      // 3. Offline `compare_plans.v1` SDK baseline methods (T01–T12 compatibility)
      case 'tasks.create': {
        const principal = this.resolveCallerPrincipal(req, false);
        const input = p.input as CreateTaskInput;
        const hasCreate = service.permissions.hasGrant({
          principal,
          taskId: '*',
          action: 'run:create',
          resourceRef: '*',
        });

        if (!hasCreate && onApprovalRequired) {
          const approved = await onApprovalRequired({
            principal,
            method: 'tasks.create',
            goal: input.goal,
            sourceIds: input.sources.map((s) => s.sourceId),
          });
          if (approved) {
            const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
            for (const src of input.sources) {
              service.permissions.addGrant({
                id: `grant_ipc_${Date.now()}_${src.sourceId}`,
                principalId: principal.id,
                taskId: '*',
                resourceRef: src.sourceId,
                resourceUri: toBrowserResourceUri(src.sourceId),
                documentVersion: src.documentVersion,
                stateFingerprint: src.documentVersion,
                actions: ['page:read_visible_text'],
                purpose: `Approved IPC request: ${input.goal}`,
                expiresAt,
              });
            }
            service.permissions.addGrant({
              id: `grant_ipc_${Date.now()}_run`,
              principalId: principal.id,
              taskId: '*',
              resourceRef: '*',
              actions: ['run:create', 'run:read', 'run:cancel', 'artifact:read_summary'],
              purpose: `Approved IPC request: ${input.goal}`,
              expiresAt,
            });
          }
        }
        return service.createTask(input, principal);
      }

      case 'tasks.rerun': {
        const principal = this.resolveCallerPrincipal(req, false);
        return service.rerunTask(String(p.taskId), p.input as RerunTaskInput, principal);
      }
      case 'runs.get': {
        const principal = this.resolveCallerPrincipal(req, false);
        return service.getRun(String(p.runId), principal);
      }
      case 'runs.waitForCompletion': {
        const principal = this.resolveCallerPrincipal(req, false);
        service.getRun(String(p.runId), principal);
        return service.waitForRun(String(p.runId));
      }
      case 'runs.events': {
        const principal = this.resolveCallerPrincipal(req, false);
        return service.getRunEvents(String(p.runId), Number(p.afterSeq ?? 0), principal);
      }
      case 'runs.cancel': {
        const principal = this.resolveCallerPrincipal(req, false);
        return service.cancelRun(String(p.runId), principal);
      }
      case 'artifacts.get': {
        const principal = this.resolveCallerPrincipal(req, false);
        return service.getArtifact(String(p.artifactId), principal);
      }
      case 'evidence.get': {
        const principal = this.resolveCallerPrincipal(req, false);
        return service.getEvidence(String(p.evidenceId), principal);
      }

      // 4. Hard-deny any tab enumeration, navigation, tab-opening, or arbitrary JS RPC (`T14`)
      default:
        throw new PermissionError('PERMISSION_DENIED', 'Access denied for requested action.');
    }
  }
}
