import { chmodSync, existsSync, mkdirSync, unlinkSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { PermissionError, type Principal } from '@intra/permissions';
import type { TaskService } from './service.ts';
import type { CreateTaskInput, RerunTaskInput } from './types.ts';

export interface IpcRpcRequest {
  id: string;
  principal: {
    id: string;
    label?: string;
  };
  method:
    | 'tasks.create'
    | 'tasks.rerun'
    | 'runs.get'
    | 'runs.waitForCompletion'
    | 'runs.events'
    | 'runs.cancel'
    | 'artifacts.get'
    | 'evidence.get';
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
  ownerUserId?: string;
  /**
   * Optional hook invoked when an external agent requests task creation without an existing grant,
   * allowing the Browser UI (Waypoint sidebar) to prompt the user for one-click scoped approval.
   */
  onApprovalRequired?: (req: ExternalApprovalHookRequest) => Promise<boolean>;
}

/**
 * Restricted local Unix domain socket IPC server for `@intra/sdk` external agents.
 * Never binds to TCP/public network in v0.1 (Section 5.3 & 6.2).
 */
export class LocalIpcServer {
  private server: net.Server | null = null;
  private readonly options: LocalIpcServerOptions;

  constructor(options: LocalIpcServerOptions) {
    this.options = options;
  }

  async start(): Promise<void> {
    const { socketPath } = this.options;
    mkdirSync(path.dirname(socketPath), { recursive: true });
    if (existsSync(socketPath)) {
      unlinkSync(socketPath);
    }

    this.server = net.createServer((socket) => {
      let buffer = '';
      socket.setEncoding('utf8');
      socket.on('data', (chunk) => {
        buffer += chunk;
        let newlineIdx = buffer.indexOf('\n');
        while (newlineIdx !== -1) {
          const line = buffer.slice(0, newlineIdx).trim();
          buffer = buffer.slice(newlineIdx + 1);
          if (line) {
            void this.handleLine(line, socket);
          }
          newlineIdx = buffer.indexOf('\n');
        }
      });
    });

    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(socketPath, () => {
        try {
          chmodSync(socketPath, 0o600);
        } catch {
          // Ignore chmod errors on non-POSIX filesystems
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
    if (existsSync(this.options.socketPath)) {
      try {
        unlinkSync(this.options.socketPath);
      } catch {
        // Ignore cleanup race
      }
    }
  }

  private async handleLine(line: string, socket: net.Socket): Promise<void> {
    const rawResp = await this.handleRawJsonLine(line);
    socket.write(`${rawResp}\n`);
  }

  /**
   * Processes a single JSON-RPC request line and returns the serialized JSON-RPC response line.
   * Used both by the Unix domain socket listener and by in-process / sandboxed transport bridges.
   */
  async handleRawJsonLine(line: string): Promise<string> {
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

    const principal: Principal = {
      id: req.principal?.id || 'external_unknown',
      type: 'external_agent',
      ownerUserId: this.options.ownerUserId ?? 'user_local',
      label: req.principal?.label,
    };

    try {
      const result = await this.dispatch(req, principal);
      const resp: IpcRpcResponse = { id: req.id, ok: true, result };
      return JSON.stringify(resp);
    } catch (err) {
      const code =
        err instanceof PermissionError
          ? err.code
          : err && typeof err === 'object' && 'code' in err
            ? String((err as { code: unknown }).code)
            : 'INTERNAL_ERROR';
      const message =
        err instanceof PermissionError
          ? 'Access denied for requested action.'
          : err instanceof Error
            ? err.message
            : 'Unknown error';
      const resp: IpcRpcResponse = {
        id: req.id,
        ok: false,
        error: { code, message },
      };
      return JSON.stringify(resp);
    }
  }

  private async dispatch(req: IpcRpcRequest, principal: Principal): Promise<unknown> {
    const { service, onApprovalRequired } = this.options;
    const p = req.params ?? {};

    switch (req.method) {
      case 'tasks.create': {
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
                documentVersion: src.documentVersion,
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
      case 'tasks.rerun':
        return service.rerunTask(
          String(p.taskId),
          p.input as RerunTaskInput,
          principal,
        );
      case 'runs.get':
        return service.getRun(String(p.runId), principal);
      case 'runs.waitForCompletion':
        return service.waitForRun(String(p.runId));
      case 'runs.events':
        return service.getRunEvents(String(p.runId), Number(p.afterSeq ?? 0), principal);
      case 'runs.cancel':
        return service.cancelRun(String(p.runId), principal);
      case 'artifacts.get':
        return service.getArtifact(String(p.artifactId), principal);
      case 'evidence.get':
        return service.getEvidence(String(p.evidenceId), principal);
      default:
        throw new Error(`Unsupported IPC method: ${String(req.method)}`);
    }
  }
}
