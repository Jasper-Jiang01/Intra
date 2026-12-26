import { randomUUID } from 'node:crypto';
import { createConnection } from 'node:net';
import { INTRA_TOOL_SCHEMA } from '@intra/mcp';
import type { LocalIpcServer } from '@intra/runtime';
import { DEMO_CLIENT_ID, HOST_PROBE_TIMEOUT_MS, type AgentConnectionCheck } from '../shared/ipc-types.ts';

type ProbeStatus = 'online' | NonNullable<AgentConnectionCheck['reason']>;
const pending = new WeakMap<LocalIpcServer, { path: string; status: Promise<ProbeStatus> }>();

async function probe(socketPath: string): Promise<ProbeStatus> {
  // A status lookup without a pairing ID cannot issue or consume a token.
  // An idle timeout alone never fires if the peer streams partial frames.
  const signal = AbortSignal.timeout(HOST_PROBE_TIMEOUT_MS);
  const id = randomUUID();
  try {
    const socket = createConnection({ path: socketPath, signal });
    socket.write(JSON.stringify({ id, method: 'pairing.status', params: {} }) + '\n');
    let data = '';
    try {
      socket.setEncoding('utf8');
      for await (const chunk of socket) {
        data += chunk;
        if (data.length > 1024) return 'invalid_reply';
        const end = data.indexOf('\n');
        if (end < 0) continue;
        const reply = JSON.parse(data.slice(0, end));
        return reply?.id === id && reply.ok === false && reply.error?.code === 'PERMISSION_DENIED'
          ? 'online' : 'invalid_reply';
      }
      return 'invalid_reply';
    } finally {
      socket.destroy();
    }
  } catch (error) {
    // Never forward a socket path, transport error or response to the renderer.
    if (signal.aborted) return 'socket_timeout';
    return error instanceof SyntaxError ? 'invalid_reply' : 'socket_error';
  }
}

// A mount and a grant change can overlap. Share only the unfinished socket probe,
// never client metadata or a completed result from a previous check.
async function statusFor(socketPath: string, server: LocalIpcServer): Promise<ProbeStatus> {
  if (!server.listening) return 'not_listening';
  const current = pending.get(server);
  if (current?.path === socketPath) return current.status;
  const status = probe(socketPath);
  pending.set(server, { path: socketPath, status });
  try {
    return await status;
  } finally {
    if (pending.get(server)?.status === status) pending.delete(server);
  }
}

export async function checkConnection(
  socketPath: string,
  server: LocalIpcServer,
): Promise<AgentConnectionCheck> {
  const { broker } = server;
  const status = await statusFor(socketPath, server);
  const clients = broker.listPairedClients()
    .filter(({ clientId }) => clientId !== DEMO_CLIENT_ID)
    .map(({ clientId, scopes, assignedTabId, lastSeenAt }) => {
      const actions = scopes.includes('browser_actions');
      return {
        clientId,
        toolCount: INTRA_TOOL_SCHEMA.filter((tool) => scopes.includes(tool.scope)).length,
        assignedTabId: actions ? assignedTabId : undefined,
        pageContent: actions && scopes.includes('page_content'),
        lastSeenAt,
      };
    });
  return {
    hostOnline: status === 'online',
    ...(status !== 'online' && { reason: status }),
    frozen: broker.isFrozen(),
    clients,
  };
}
