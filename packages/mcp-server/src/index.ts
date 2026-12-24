import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
  };
}

export interface IntraMcpTransportOptions {
  socketPath?: string;
  sendRawLine?: (jsonLine: string) => Promise<string>;
  authToken?: string;
  agentId?: string;
  agentLabel?: string;
}

interface RawIpcEnvelope {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: {
    code: string;
    message: string;
  };
}

/**
 * Discovers the local Intra Browser Unix socket path.
 * SECURITY (v0.1 Section 4.1 & T13): Never reads any silent `defaultToken` from disk.
 * Auth token must be explicitly issued via user-confirmed pairing and passed in `INTRA_AGENT_TOKEN`.
 */
export function discoverIntraSocketPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env['INTRA_SOCKET_PATH']) {
    return env['INTRA_SOCKET_PATH'];
  }
  const home = os.homedir();
  const candidateSockets = [
    path.join(home, 'Library', 'Application Support', '@intra', 'browser', 'intra-runtime.sock'),
    path.join(home, 'Library', 'Application Support', 'Intra', 'intra-runtime.sock'),
    path.join(home, 'Library', 'Application Support', 'Electron', 'intra-runtime.sock'),
  ];
  for (const sock of candidateSockets) {
    if (existsSync(sock)) return sock;
  }
  return candidateSockets[0]!;
}

/**
 * Converged v0.1 5-tool read-only single-use MCP surface.
 * Deliberately excludes tab enumeration (`list_tabs`) and external navigation (`open_tab`) (`T14`).
 */
export const INTRA_MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'intra_request_read',
    description:
      'Request one-time read of allowlisted diagnostic fields from the error record selected by the developer in Intra. Pops open Intra for full-content preview and "Allow Once" confirmation. Returns { requestId, status }. When status is "approved_ready", immediately call intra_get_result(requestId) once to consume the snapshot.',
    inputSchema: {
      type: 'object',
      properties: {
        purpose: {
          type: 'string',
          description:
            'Concise diagnostic goal shown to the developer in Intra (e.g. "排查支付失败调用路径").',
        },
        requestedFields: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Optional subset of allowlisted field keys/labels (e.g. ["errorType", "occurredAt", "releaseVersion", "stackSummary", "traceId"]).',
        },
        waitTimeoutMs: {
          type: 'number',
          description:
            'Long-poll wait window in milliseconds before returning waiting_user (default 25000, max 45000 to avoid IDE tool timeouts).',
        },
      },
      required: ['purpose'],
      additionalProperties: false,
    },
  },
  {
    name: 'intra_get_status',
    description:
      'Check the approval/login progress of a pending read request (waiting_user, approved_ready, consumed, rejected, or cancelled).',
    inputSchema: {
      type: 'object',
      properties: {
        requestId: {
          type: 'string',
          description: 'The requestId returned by intra_request_read.',
        },
        waitTimeoutMs: {
          type: 'number',
          description: 'Optional wait window in ms (0–45000) if status is still waiting_user.',
        },
      },
      required: ['requestId'],
      additionalProperties: false,
    },
  },
  {
    name: 'intra_get_result',
    description:
      'Consume and retrieve the developer-approved single-use diagnostic payload for requestId. Strict single-use: the snapshot is permanently wiped from Intra memory immediately upon retrieval, and any second call will be rejected.',
    inputSchema: {
      type: 'object',
      properties: {
        requestId: {
          type: 'string',
          description: 'The approved requestId belonging to this paired client.',
        },
      },
      required: ['requestId'],
      additionalProperties: false,
    },
  },
  {
    name: 'intra_cancel_request',
    description:
      'Cancel a pending or unconsumed read request and immediately purge any candidate snapshot in Intra memory.',
    inputSchema: {
      type: 'object',
      properties: {
        requestId: {
          type: 'string',
          description: 'The requestId to cancel.',
        },
      },
      required: ['requestId'],
      additionalProperties: false,
    },
  },
  {
    name: 'intra_locate_evidence',
    description:
      'Highlight and jump back to the original error record in Intra using the local evidence identifier (e.g. "E1"). Returns an explicit staleness notice if the original tab was closed or switched to a different record.',
    inputSchema: {
      type: 'object',
      properties: {
        evidenceId: {
          type: 'string',
          description: 'Local evidence reference from the approved payload (e.g. "E1").',
        },
      },
      required: ['evidenceId'],
      additionalProperties: false,
    },
  },
];

export function sendRawUnixSocketRpc(socketPath: string, jsonLine: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let buffer = '';
    socket.setEncoding('utf8');

    socket.once('error', (err) => {
      reject(
        new Error(
          `Cannot connect to Intra socket (${socketPath}): ${err.message}. Ensure Intra is running.`,
        ),
      );
    });

    socket.once('connect', () => {
      socket.write(`${jsonLine}\n`);
    });

    socket.on('data', (chunk) => {
      buffer += chunk;
      const nl = buffer.indexOf('\n');
      if (nl !== -1) {
        const line = buffer.slice(0, nl).trim();
        socket.end();
        resolve(line);
      }
    });
  });
}

export class IntraMcpServer {
  private readonly options: IntraMcpTransportOptions;
  private reqSeq = 0;

  constructor(options: IntraMcpTransportOptions) {
    this.options = options;
  }

  private async callIpc(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    this.reqSeq += 1;
    const id = `mcp_ipc_${Date.now()}_${this.reqSeq}`;
    const linePayload = JSON.stringify({
      id,
      ...(this.options.authToken ? { authToken: this.options.authToken } : {}),
      principal: {
        id: this.options.agentId ?? 'untrusted-self-claim',
        label: this.options.agentLabel ?? 'External Coding Agent',
      },
      method,
      params,
    });

    const rawResp = this.options.sendRawLine
      ? await this.options.sendRawLine(linePayload)
      : await sendRawUnixSocketRpc(this.options.socketPath ?? '', linePayload);

    const parsed = JSON.parse(rawResp) as RawIpcEnvelope;
    if (!parsed.ok) {
      const err = new Error(parsed.error?.message ?? 'Access denied for requested action.') as Error & {
        code?: string;
      };
      err.code = parsed.error?.code ?? 'PERMISSION_DENIED';
      throw err;
    }
    return parsed.result;
  }

  async handleJsonRpcMessage(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    if (req.id === undefined) {
      return null;
    }

    try {
      switch (req.method) {
        case 'initialize': {
          const clientVersion =
            typeof req.params?.['protocolVersion'] === 'string'
              ? req.params['protocolVersion']
              : '2024-11-05';
          return {
            jsonrpc: '2.0',
            id: req.id,
            result: {
              protocolVersion: clientVersion,
              capabilities: {
                tools: {},
              },
              serverInfo: {
                name: 'intra-browser-access-control',
                version: '0.1.0',
              },
            },
          };
        }

        case 'ping':
          return {
            jsonrpc: '2.0',
            id: req.id,
            result: {},
          };

        case 'tools/list':
          return {
            jsonrpc: '2.0',
            id: req.id,
            result: {
              tools: INTRA_MCP_TOOLS,
            },
          };

        case 'tools/call': {
          const toolName = String(req.params?.['name'] ?? '');
          const args = (req.params?.['arguments'] as Record<string, unknown> | undefined) ?? {};
          const toolResult = await this.executeTool(toolName, args);
          return {
            jsonrpc: '2.0',
            id: req.id,
            result: toolResult,
          };
        }

        default:
          return {
            jsonrpc: '2.0',
            id: req.id,
            error: {
              code: -32601,
              message: `Method not found: ${req.method}`,
            },
          };
      }
    } catch {
      return {
        jsonrpc: '2.0',
        id: req.id,
        error: {
          code: -32603,
          message: 'Internal MCP server error',
        },
      };
    }
  }

  private async executeTool(
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
    try {
      let data: unknown;
      switch (toolName) {
        case 'intra_request_read':
          data = await this.callIpc('delivery.requestRead', {
            purpose: args['purpose'],
            requestedFields: args['requestedFields'],
            waitTimeoutMs: args['waitTimeoutMs'],
          });
          break;
        case 'intra_get_status':
          data = await this.callIpc('delivery.getStatus', {
            requestId: args['requestId'],
            waitTimeoutMs: args['waitTimeoutMs'],
          });
          break;
        case 'intra_get_result':
          data = await this.callIpc('delivery.getResult', {
            requestId: args['requestId'],
          });
          break;
        case 'intra_cancel_request':
          data = await this.callIpc('delivery.cancel', {
            requestId: args['requestId'],
          });
          break;
        case 'intra_locate_evidence':
          data = await this.callIpc('delivery.locateEvidence', {
            evidenceId: args['evidenceId'],
          });
          break;
        default:
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  {
                    error: 'PERMISSION_DENIED',
                    message: 'Access denied for requested action.',
                  },
                  null,
                  2,
                ),
              },
            ],
          };
      }

      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
      };
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code: unknown }).code)
          : 'PERMISSION_DENIED';
      const message =
        err instanceof Error ? err.message : 'Access denied for requested action.';
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: JSON.stringify({ error: code, message }, null, 2),
          },
        ],
      };
    }
  }

  startStdio(
    input: NodeJS.ReadableStream = process.stdin,
    output: NodeJS.WritableStream = process.stdout,
  ): void {
    let buffer = '';
    input.setEncoding('utf8');
    input.on('data', (chunk: string) => {
      buffer += chunk;
      let nl = buffer.indexOf('\n');
      while (nl !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line.startsWith('{')) {
          void this.processLine(line, output);
        }
        nl = buffer.indexOf('\n');
      }
    });
  }

  private async processLine(line: string, output: NodeJS.WritableStream): Promise<void> {
    let req: JsonRpcRequest;
    try {
      req = JSON.parse(line) as JsonRpcRequest;
    } catch {
      const errResp: JsonRpcResponse = {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      };
      output.write(`${JSON.stringify(errResp)}\n`);
      return;
    }

    const resp = await this.handleJsonRpcMessage(req);
    if (resp) {
      output.write(`${JSON.stringify(resp)}\n`);
    }
  }
}

export interface McpConfigSnippetOptions {
  cliScriptPath: string;
  socketPath: string;
  authToken: string;
  agentLabel?: string;
}

export function buildMcpServerConfigEntry(options: McpConfigSnippetOptions) {
  return {
    command: 'node',
    args: ['--experimental-strip-types', options.cliScriptPath],
    env: {
      INTRA_SOCKET_PATH: options.socketPath,
      INTRA_AGENT_TOKEN: options.authToken,
      ...(options.agentLabel ? { INTRA_AGENT_LABEL: options.agentLabel } : {}),
    },
  };
}

export function buildMcpClientConfigSnippet(options: McpConfigSnippetOptions): string {
  return JSON.stringify(
    {
      mcpServers: {
        intra: buildMcpServerConfigEntry(options),
      },
    },
    null,
    2,
  );
}

export function installMcpConfig(
  options: McpConfigSnippetOptions & {
    target: 'cursor' | 'claude';
    configFilePath?: string;
  },
): { configPath: string; serverName: string } {
  const home = os.homedir();
  const configPath =
    options.configFilePath ??
    (options.target === 'cursor'
      ? path.join(home, '.cursor', 'mcp.json')
      : path.join(home, '.claude.json'));

  let existing: Record<string, unknown> = {};
  if (existsSync(configPath)) {
    existing = JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>;
  }

  const mcpServers =
    existing['mcpServers'] && typeof existing['mcpServers'] === 'object'
      ? { ...(existing['mcpServers'] as Record<string, unknown>) }
      : {};

  mcpServers['intra'] = buildMcpServerConfigEntry({
    ...options,
    agentLabel:
      options.agentLabel ?? (options.target === 'cursor' ? 'Cursor' : 'Claude Code'),
  });

  const merged = {
    ...existing,
    mcpServers,
  };

  mkdirSync(path.dirname(configPath), { recursive: true });
  writeFileSync(configPath, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
  try {
    chmodSync(configPath, 0o600);
  } catch {
    // Ignore non-POSIX chmod errors
  }

  return { configPath, serverName: 'intra' };
}
