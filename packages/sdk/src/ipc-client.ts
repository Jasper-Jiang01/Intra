import net from 'node:net';
import type {
  ApprovedDeliveryPayload,
  Artifact,
  CreateTaskInput,
  DeliveryRequestStatus,
  Evidence,
  IpcRpcMethod,
  IpcRpcResponse,
  RerunTaskInput,
  Run,
  RunStatus,
  RuntimeEvent,
  Step,
} from '@intra/runtime';

export interface IntraIpcClientOptions {
  socketPath?: string;
  /** Transport deadline for a single socket request, including any long poll. */
  requestTimeoutMs?: number;
  sendRawLine?: (jsonLine: string) => Promise<string>;
  authToken?: string;
  agentId: string;
  agentLabel?: string;
}

/**
 * Cross-process SDK client that connects to Intra Browser / Runtime over the restricted local Unix socket.
 */
export class IntraIpcClient {
  private readonly options: IntraIpcClientOptions;
  private reqSeq = 0;

  constructor(options: IntraIpcClientOptions) {
    this.options = options;
  }

  private async rpc<T>(method: IpcRpcMethod, params: Record<string, unknown> = {}): Promise<T> {
    this.reqSeq += 1;
    const id = `rpc_${Date.now()}_${this.reqSeq}`;
    const payload = JSON.stringify({
      id,
      ...(this.options.authToken ? { authToken: this.options.authToken } : {}),
      principal: {
        id: this.options.agentId,
        label: this.options.agentLabel,
      },
      method,
      params,
    });

    if (this.options.sendRawLine) {
      const respLine = await this.options.sendRawLine(payload);
      const resp = JSON.parse(respLine) as IpcRpcResponse;
      if (!resp.ok) {
        const err = new Error(resp.error?.message ?? 'IPC error') as Error & { code?: string };
        err.code = resp.error?.code;
        throw err;
      }
      return resp.result as T;
    }

    if (!this.options.socketPath) {
      throw new Error('Either socketPath or sendRawLine must be configured on IntraIpcClient.');
    }
    const socketPath = this.options.socketPath;

    return new Promise<T>((resolve, reject) => {
      const socket = net.createConnection(socketPath);
      let buffer = '';
      socket.setEncoding('utf8');

      const timeoutMs = this.options.requestTimeoutMs ??
        (method === 'runs.waitForCompletion' ? 130_000 : 65_000);
      let settled = false;
      const finish = (error?: unknown, result?: T) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        if (error !== undefined) reject(error);
        else resolve(result as T);
      };
      const timer = setTimeout(() => finish(new Error('IPC request timed out.')), timeoutMs);
      const disconnected = () => finish(new Error('IPC connection closed before a response.'));
      socket.once('error', finish);
      socket.once('end', disconnected);
      socket.once('close', disconnected);
      socket.once('connect', () => {
        socket.write(`${payload}\n`);
      });

      socket.on('data', (chunk) => {
        buffer += chunk;
        const nl = buffer.indexOf('\n');
        if (nl !== -1) {
          const line = buffer.slice(0, nl).trim();
          try {
            const resp = JSON.parse(line) as IpcRpcResponse;
            if (!resp.ok) {
              const err = new Error(resp.error?.message ?? 'IPC error') as Error & {
                code?: string;
              };
              err.code = resp.error?.code;
              finish(err);
            } else {
              finish(undefined, resp.result as T);
            }
          } catch (parseErr) {
            finish(parseErr);
          }
        }
      });
    });
  }

  readonly pairing = {
    request: (input?: {
      clientLabel?: string;
      waitTimeoutMs?: number;
    }): Promise<{
      pairingId: string;
      status: 'pending_user' | 'paired' | 'rejected';
      authToken?: string;
      clientId?: string;
    }> => this.rpc('pairing.request', input ?? {}),
    status: (
      pairingId: string,
    ): Promise<{
      pairingId: string;
      status: 'pending_user' | 'paired' | 'rejected';
      authToken?: string;
      clientId?: string;
    }> => this.rpc('pairing.status', { pairingId }),
  };

  readonly delivery = {
    requestRead: (input: {
      purpose: string;
      requestedFields?: string[];
      waitTimeoutMs?: number;
    }): Promise<{ requestId: string; status: DeliveryRequestStatus; recipient: string }> =>
      this.rpc('delivery.requestRead', input),
    getStatus: (
      requestId: string,
      waitTimeoutMs = 0,
    ): Promise<{ requestId: string; status: DeliveryRequestStatus }> =>
      this.rpc('delivery.getStatus', { requestId, waitTimeoutMs }),
    getResult: (requestId: string): Promise<ApprovedDeliveryPayload> =>
      this.rpc('delivery.getResult', { requestId }),
    cancel: (
      requestId: string,
    ): Promise<{ requestId: string; status: DeliveryRequestStatus }> =>
      this.rpc('delivery.cancel', { requestId }),
    locateEvidence: (
      evidenceId: string,
    ): Promise<{
      located: boolean;
      stale: boolean;
      evidenceId: string;
      source?: string;
      message: string;
    }> => this.rpc('delivery.locateEvidence', { evidenceId }),
  };

  readonly tasks = {
    create: (input: CreateTaskInput): Promise<{ taskId: string; runId: string }> =>
      this.rpc('tasks.create', { input }),
    rerun: (taskId: string, input: RerunTaskInput): Promise<{ runId: string }> =>
      this.rpc('tasks.rerun', { taskId, input }),
  };

  readonly runs = {
    get: (runId: string): Promise<{ run: Run; steps: Step[] }> =>
      this.rpc('runs.get', { runId }),
    waitForCompletion: (runId: string): Promise<Run> =>
      this.rpc('runs.waitForCompletion', { runId }),
    events: (runId: string, afterSeq = 0): Promise<RuntimeEvent[]> =>
      this.rpc('runs.events', { runId, afterSeq }),
    cancel: (runId: string): Promise<{ status: RunStatus }> =>
      this.rpc('runs.cancel', { runId }),
  };

  readonly artifacts = {
    get: (artifactId: string): Promise<Artifact> =>
      this.rpc('artifacts.get', { artifactId }),
  };

  readonly evidence = {
    get: (evidenceId: string): Promise<Evidence> =>
      this.rpc('evidence.get', { evidenceId }),
  };
}
