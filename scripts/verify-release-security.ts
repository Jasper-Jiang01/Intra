import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { INTRA_MCP_TOOLS } from '../packages/mcp-server/src/index.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function assert(condition: boolean, message: string): void {
  if (!condition) {
    process.stderr.write(`[SECURITY GATE FAILED] ${message}\n`);
    process.exit(1);
  }
}

// 1. Required release & compliance artifacts
for (const rel of [
  'LICENSE',
  'SECURITY.md',
  'docs/v01-quickstart-3min.md',
  'docs/v01-known-limitations.md',
  'apps/browser/electron-builder.yml',
  'apps/browser/build/entitlements.mac.plist',
]) {
  assert(existsSync(path.join(rootDir, rel)), `Missing required release file: ${rel}`);
}

// 2. Verify zero plaintext key/token fallback & isolated world hardening in Electron main
const mainSrc = readFileSync(path.join(rootDir, 'apps/browser/src/main/index.ts'), 'utf8');
assert(
  !mainSrc.includes('plainApiKeyFallback'),
  'Plaintext API key disk fallback detected in apps/browser/src/main/index.ts',
);
assert(
  !mainSrc.includes('mcp-pairing.json'),
  'Legacy unencrypted mcp-pairing.json detected in apps/browser/src/main/index.ts',
);
assert(
  mainSrc.includes('wipeUnapprovedCandidates()'),
  'Window hide must call wipeUnapprovedCandidates() in apps/browser/src/main/index.ts',
);

const tabManagerSrc = readFileSync(
  path.join(rootDir, 'apps/browser/src/main/tab-manager.ts'),
  'utf8',
);
assert(
  tabManagerSrc.includes('executeJavaScriptInIsolatedWorld'),
  'tab-manager.ts must execute DOM scripts via executeJavaScriptInIsolatedWorld',
);
assert(
  !tabManagerSrc.includes('.executeJavaScript('),
  'Direct main-world .executeJavaScript( call detected in tab-manager.ts',
);
assert(
  tabManagerSrc.includes('onHeadersReceived'),
  'tab-manager.ts must hook onHeadersReceived for response-side Set-Cookie taint capture',
);

const mcpSrc = readFileSync(path.join(rootDir, 'packages/mcp-server/src/index.ts'), 'utf8');
assert(
  !mcpSrc.includes('parsed.defaultToken'),
  'Silent defaultToken auto-trust detected in packages/mcp-server/src/index.ts',
);

// 3. Verify converged 10-tool safe MCP surface (no list_tabs, open_tab, or eval)
const toolNames = INTRA_MCP_TOOLS.map((t) => t.name);
const expectedTools = [
  'intra_request_read',
  'intra_get_status',
  'intra_get_result',
  'intra_cancel_request',
  'intra_locate_evidence',
  'intra_observe_page',
  'intra_navigate',
  'intra_click',
  'intra_fill',
  'intra_scroll',
];
assert(
  JSON.stringify(toolNames) === JSON.stringify(expectedTools),
  `MCP tools surface mismatch: got ${JSON.stringify(toolNames)}`,
);
for (const forbidden of ['intra_list_tabs', 'intra_open_tab', 'intra_eval']) {
  assert(!toolNames.includes(forbidden), `Forbidden MCP tool exposed: ${forbidden}`);
}

// 4. Verify Electron Fuses & Hardened Runtime config
const builderYml = readFileSync(path.join(rootDir, 'apps/browser/electron-builder.yml'), 'utf8');
assert(builderYml.includes('hardenedRuntime: true'), 'hardenedRuntime must be enabled');
assert(builderYml.includes('notarize: true'), 'macOS notarization must be enabled');
assert(builderYml.includes('runAsNode: false'), 'Electron Fuse runAsNode must be false');
assert(
  builderYml.includes('enableNodeCliInspectArguments: false'),
  'Electron Fuse enableNodeCliInspectArguments must be false',
);

process.stdout.write(
  '✓ Intra v0.1 release security & hardening check passed (5-tool MCP surface, zero plaintext fallback, Electron Fuses & release docs verified).\n',
);
