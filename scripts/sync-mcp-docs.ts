import { readFileSync, writeFileSync } from 'node:fs';
import { mcpBlocks, updateMcpBlock } from './mcp-docs.ts';

const check = process.argv.includes('--check');
const changed = [];
for (const [path, content] of Object.entries(await mcpBlocks())) {
  const source = readFileSync(path, 'utf8');
  const updated = updateMcpBlock(source, content, path);
  if (source !== updated) changed.push({ path, updated });
}
if (check && changed.length) {
  console.error('MCP documentation is stale. Run pnpm docs:sync to update', changed.map(({ path }) => path).join(', '));
  process.exitCode = 1;
} else {
  for (const { path, updated } of changed) writeFileSync(path, updated);
  console.log(`MCP documentation matches tools/list and IPC dispatch (${changed.length} files updated).`);
}
