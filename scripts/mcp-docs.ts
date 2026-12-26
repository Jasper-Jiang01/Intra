import assert from 'node:assert/strict';
import { IntraMcpServer, INTRA_TOOL_SCHEMA, type McpToolDefinition } from '../packages/mcp-server/src/index.ts';

const start = '<!-- intra:mcp:start -->';
const end = '<!-- intra:mcp:end -->';

export function updateMcpBlock(source: string, content: string, path: string): string {
  const from = source.indexOf(start);
  const to = source.indexOf(end);
  if (from < 0 || to < from || from !== source.lastIndexOf(start) || to !== source.lastIndexOf(end)) {
    throw new Error(`Missing, reversed or duplicate MCP markers in ${path}`);
  }
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  return source.slice(0, from + start.length) + newline + content.replaceAll('\n', newline) + newline + source.slice(to);
}

function names(items: string[], separator = '、'): string {
  return items.map((name) => '`' + name + '`').join(separator) || '—';
}

// Exercise the real discovery and dispatch code entirely in memory. No live host or token is used.
export async function mcpBlocks() {
  let browserActions = false;
  let pageContent = false;
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const server = new IntraMcpServer({
    authToken: 'docs-only',
    sendRawLine: async (line) => {
      const { method, params } = JSON.parse(line);
      if (method !== 'pairing.getCapabilities') calls.push({ method, params });
      return JSON.stringify({ ok: true, result: { browserActions, pageContent } });
    },
  });
  async function discover() {
    const reply = await server.handleJsonRpcMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const { tools } = reply?.result as { tools: McpToolDefinition[] };
    const expected = INTRA_TOOL_SCHEMA.filter((t) => browserActions || t.scope === 'read_airlock')
      .map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
    assert.deepEqual(tools, expected, 'tools/list disagrees with declared MCP scopes');
    return tools.map((tool) => tool.name);
  }
  const read = await discover();
  browserActions = true;
  const all = await discover();
  const actions = all.filter((tool) => !read.includes(tool));
  pageContent = true;
  assert.deepEqual(await discover(), all, 'page_content must not add tools');

  const rows = [];
  for (const { name, scope, inputSchema } of INTRA_TOOL_SCHEMA) {
    const fields = Object.keys(inputSchema.properties);
    const required = inputSchema.required ?? [];
    const args = Object.fromEntries(fields.map((field) => [field, field]));
    await server.handleJsonRpcMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } });
    assert.equal(calls.length, 1, `Expected one IPC call for ${name}`);
    const { method, params } = calls.pop()!;
    assert.deepEqual(params, args, `IPC parameters disagree with ${name} schema`);
    rows.push(`| \`${scope}\` | \`${name}\` | \`${method}\` | ${names(required)} | ${names(fields.filter((f) => !required.includes(f)))} |`);
  }
  const en = `| Scope | Access | Tools added | Guardrails |
|---|---|---|---|
| \`read_airlock\` | Default | ${names(read, ', ')} | Review the exact sanitized fields, approve once, consume once and locate live evidence. |
| \`browser_actions\` | Opt-in | ${names(actions, ', ')} | Assigned HTTP(S) tab only. Actions run in an isolated world. Password, secret, submit, delete and payment controls stay locked for humans. |
| \`page_content\` | Additional opt-in | None | Enables body text in \`intra_observe_page\` on the assigned tab. Without it, \`visibleText\` is empty. |`;
  const zh = `| 作用域 | 授权方式 | 新增工具 | 权限边界 |
|---|---|---|---|
| \`read_airlock\` | 默认开启 | ${names(read)} | 预览脱敏字段，单次批准、单次领取，可回查本次会话的有效证据。 |
| \`browser_actions\` | 显式开启 | ${names(actions)} | 仅限分配的 HTTP(S) 标签页。在隔离世界执行，密码、密钥、提交、删除与支付始终由人操作。 |
| \`page_content\` | 额外开启 | 无 | 允许 \`intra_observe_page\` 返回绑定标签页的正文。未授权时 \`visibleText\` 为空。 |`;
  const contracts = `默认配对可发现 ${read.length} 个工具，启用 \`browser_actions\` 后共 ${all.length} 个。额外授予 \`page_content\` 只影响观察结果，不增加工具。

| 授权范围 | MCP 工具 | IPC 方法 | 必填参数 | 可选参数 |
|---|---|---|---|---|
${rows.join('\n')}`;
  return {
    'README.md': en,
    'README.zh-CN.md': zh,
    'packages/mcp-server/README.md': en,
    'docs/security-and-permissions.md': zh,
    'docs/contracts.md': contracts,
  };
}
