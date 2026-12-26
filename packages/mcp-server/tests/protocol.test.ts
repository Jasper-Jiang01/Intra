import { expect, it } from 'vitest';
import { IntraMcpServer } from '@intra/mcp';

const hello = (protocolVersion?: unknown) => new IntraMcpServer({}).handleJsonRpcMessage({
  jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion },
});

it.each(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'])('negotiates %s', async version => {
  expect((await hello(version))?.result).toMatchObject({ protocolVersion: version, capabilities: { tools: {} } });
});

it('keeps legacy clients and never echoes arbitrary versions', async () => {
  expect((await hello())?.result).toMatchObject({ protocolVersion: '2024-11-05' });
  expect((await hello('2099-01-01'))?.result).toMatchObject({ protocolVersion: '2025-11-25' });
  for (const version of [null, 123, {}, ' ']) expect((await hello(version))?.error?.code).toBe(-32602);
});
