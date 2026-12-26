import { describe, expect, it } from 'vitest';
import { mcpBlocks, updateMcpBlock } from '../../../scripts/mcp-docs.ts';
import { INTRA_TOOL_SCHEMA, runIntraCliCommand } from '../src/index.ts';

describe('MCP permission documentation', () => {
  const start = '<!-- intra:mcp:start -->';
  const end = '<!-- intra:mcp:end -->';

  it('matches the schema, advertised capabilities and dispatched arguments', async () => {
    const blocks = await mcpBlocks();
    for (const tool of INTRA_TOOL_SCHEMA) {
      for (const content of Object.values(blocks)) expect(content).toContain(tool.name);
      const row = blocks['docs/contracts.md'].split('\n').find((line) => line.includes(tool.name));
      expect(row).toContain(tool.scope);
      for (const key of Object.keys(tool.inputSchema.properties)) expect(row).toContain('`' + key + '`');
    }
  });

  it('only updates the marked block and preserves surrounding text and line endings', () => {
    const source = `intro\r\n${start}\r\nold\r\n${end}\r\nnotes`;
    const update = (text: string) => updateMcpBlock(text, 'one\ntwo', 'doc');
    const updated = update(source);
    expect(updated).toBe(source.replace('old', 'one\r\ntwo'));
    expect(update(updated)).toBe(updated);
    for (const broken of [start, end + start, source + end, start + source]) {
      expect(() => update(broken)).toThrow(/markers/);
    }
  });
});

it('forwards scoped CLI observations and rejects missing flag values before IPC', async () => {
  const calls: unknown[] = [];
  const options = {
    env: { INTRA_AGENT_TOKEN: 'test' },
    sendRawLine: async (line: string) => {
      calls.push(JSON.parse(line).params);
      return JSON.stringify({ ok: true, result: {} });
    },
  };
  expect((await runIntraCliCommand(['observe', '--region', 'main', '--since', 'fp'], options)).exitCode).toBe(0);
  for (const flag of ['--region', '--since', '--tab']) {
    expect((await runIntraCliCommand(['observe', flag], options)).exitCode).toBe(1);
  }
  expect(calls).toEqual([{ region: 'main', sinceFingerprint: 'fp' }]);
});
