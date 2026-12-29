import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { INTRA_TOOL_SCHEMA } from './schema.ts';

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
  annotations?: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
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
export function discoverIntraSocketPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  if (env['INTRA_SOCKET_PATH']) {
    return env['INTRA_SOCKET_PATH'];
  }
  if (platform === 'win32') {
    const rawUser =
      env['USERNAME'] ||
      env['USER'] ||
      (() => {
        try {
          return os.userInfo().username;
        } catch {
          return 'local';
        }
      })();
    const userSlug = rawUser.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32) || 'local';
    return `\\\\.\\pipe\\intra-runtime-${userSlug}`;
  }
  const home = os.homedir();
  const xdgRuntime = env['XDG_RUNTIME_DIR'];
  const candidateSockets = [
    ...(xdgRuntime ? [path.join(xdgRuntime, 'intra-runtime.sock')] : []),
    path.join(home, 'Library', 'Application Support', '@intra', 'browser', 'intra-runtime.sock'),
    path.join(home, 'Library', 'Application Support', 'Intra', 'intra-runtime.sock'),
    path.join(home, 'Library', 'Application Support', 'Electron', 'intra-runtime.sock'),
    path.join(home, '.config', '@intra', 'browser', 'intra-runtime.sock'),
    path.join(home, '.config', 'Intra', 'intra-runtime.sock'),
  ];
  for (const sock of candidateSockets) {
    if (existsSync(sock)) return sock;
  }
  return candidateSockets[0]!;
}

function toolDefinition({ name, description, inputSchema, annotations }: McpToolDefinition): McpToolDefinition {
  return { name, description, inputSchema, ...(annotations ? { annotations } : {}) };
}

/** Full supported catalog for documentation and release checks. Discovery is pairing-specific. */
export const INTRA_MCP_TOOLS = INTRA_TOOL_SCHEMA.map(toolDefinition);
const READ_AIRLOCK_TOOLS = INTRA_TOOL_SCHEMA
  .filter((tool) => tool.scope === 'read_airlock')
  .map(toolDefinition);

export * from './schema.ts';
export * from './cli-runner.ts';

export function sendRawUnixSocketRpc(
  socketPath: string,
  jsonLine: string,
  timeoutMs = 35_000,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let buffer = '';
    let settled = false;
    socket.setEncoding('utf8');

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(err);
    };

    socket.setTimeout(timeoutMs, () => {
      fail(
        new Error(
          `Intra socket request timed out after ${timeoutMs}ms (${socketPath}). Retry with waitTimeoutMs: 0 and poll intra_get_status.`,
        ),
      );
    });

    socket.once('error', (err) => {
      fail(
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
      if (nl !== -1 && !settled) {
        settled = true;
        const line = buffer.slice(0, nl).trim();
        socket.end();
        resolve(line);
      }
    });

    socket.once('close', () => {
      if (!settled) {
        fail(new Error(`Intra socket closed before returning a response (${socketPath}).`));
      }
    });
  });
}

// Newest first. Negotiate only revisions supported by the stdio tools transport.
export const MCP_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const;

export class IntraMcpServer {
  private readonly options: IntraMcpTransportOptions;
  private reqSeq = 0;

  constructor(options: IntraMcpTransportOptions) {
    this.options = options;
  }

  private async callIpc(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs?: number,
  ): Promise<unknown> {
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
      : await sendRawUnixSocketRpc(this.options.socketPath ?? '', linePayload, timeoutMs);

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

  private async listTools(): Promise<McpToolDefinition[]> {
    if (!this.options.authToken) return READ_AIRLOCK_TOOLS;
    // Never cache a grant across requests. Revocation must affect an already running stdio server.
    try {
      const capabilities = await this.callIpc('pairing.getCapabilities', {}, 2_000);
      if (
        capabilities && typeof capabilities === 'object' &&
        'browserActions' in capabilities && capabilities.browserActions === true
      ) {
        return INTRA_MCP_TOOLS;
      }
    } catch {
      // Older hosts, offline hosts and revoked clients cannot confirm the opt-in scope.
    }
    return READ_AIRLOCK_TOOLS;
  }

  async handleJsonRpcMessage(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    if (req.id === undefined) {
      return null;
    }

    try {
      switch (req.method) {
        case 'initialize': {
          const requested = req.params?.['protocolVersion'];
          if (requested !== undefined && (typeof requested !== 'string' || !requested.trim())) {
            return { jsonrpc: '2.0', id: req.id, error: { code: -32602, message: 'Invalid protocolVersion' } };
          }
          const clientVersion = requested === undefined ? '2024-11-05'
            : MCP_PROTOCOL_VERSIONS.find(v => v === requested) ?? MCP_PROTOCOL_VERSIONS[0];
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
              tools: await this.listTools(),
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
        case 'intra_observe_page':
          data = await this.callIpc('browser.observePage', {
            handoffTask: args['handoffTask'],
            region: args['region'],
            sinceFingerprint: args['sinceFingerprint'],
            tabId: args['tabId'],
          });
          break;
        case 'intra_navigate':
          data = await this.callIpc('browser.navigate', {
            url: args['url'],
            tabId: args['tabId'],
          });
          break;
        case 'intra_click':
          data = await this.callIpc('browser.clickRef', {
            ref: args['ref'],
            stateFingerprint: args['stateFingerprint'],
            tabId: args['tabId'],
          });
          break;
        case 'intra_fill':
          data = await this.callIpc('browser.fillRef', {
            ref: args['ref'],
            value: args['value'],
            stateFingerprint: args['stateFingerprint'],
            tabId: args['tabId'],
          });
          break;
        case 'intra_scroll':
          data = await this.callIpc('browser.scrollPage', {
            direction: args['direction'],
            amount: args['amount'],
            tabId: args['tabId'],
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
  const useStripTypes = options.cliScriptPath.endsWith('.ts');
  return {
    command: 'node',
    args: useStripTypes
      ? ['--experimental-strip-types', options.cliScriptPath]
      : [options.cliScriptPath],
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
    target: 'cursor' | 'claude' | 'antigravity';
    configFilePath?: string;
  },
): { configPath: string; serverName: string } {
  const home = os.homedir();
  const configPath =
    options.configFilePath ??
    (options.target === 'cursor'
      ? path.join(home, '.cursor', 'mcp.json')
      : options.target === 'antigravity'
        ? path.join(home, '.gemini', 'config', 'mcp_config.json')
        : path.join(home, '.claude.json'));

  let existing: Record<string, unknown> = {};
  if (existsSync(configPath)) {
    try {
      existing = JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>;
    } catch {
      // JSON.parse errors can contain fragments of client configuration, including tokens.
      throw new Error(`Cannot read MCP config as JSON: ${configPath}`);
    }
    if (!existing || typeof existing !== 'object' || Array.isArray(existing) ||
        ('mcpServers' in existing && (!existing.mcpServers ||
         typeof existing.mcpServers !== 'object' || Array.isArray(existing.mcpServers)))) {
      throw new Error(`Invalid MCP config structure: ${configPath}`);
    }
  }

  const mcpServers =
    existing['mcpServers'] && typeof existing['mcpServers'] === 'object'
      ? { ...(existing['mcpServers'] as Record<string, unknown>) }
      : {};

  const defaultLabel =
    options.target === 'cursor'
      ? 'Cursor'
      : options.target === 'antigravity'
        ? 'Antigravity'
        : 'Claude Code';

  mcpServers['intra'] = buildMcpServerConfigEntry({
    ...options,
    agentLabel: options.agentLabel ?? defaultLabel,
  });

  const merged = {
    ...existing,
    mcpServers,
  };

  mkdirSync(path.dirname(configPath), { recursive: true });
  // Replace atomically in the destination directory so a failed write never truncates a
  // user's existing servers. Follow an existing config symlink instead of replacing it.
  const destination = existsSync(configPath) ? realpathSync(configPath) : configPath;
  const tempPath = path.join(path.dirname(destination), `.intra-${randomUUID()}.tmp`);
  try {
    writeFileSync(tempPath, `${JSON.stringify(merged, null, 2)}\n`, {
      flag: 'wx', mode: 0o600, flush: true,
    });
    renameSync(tempPath, destination);
  } catch (err) {
    rmSync(tempPath, { force: true });
    throw err;
  }

  return { configPath, serverName: 'intra' };
}
