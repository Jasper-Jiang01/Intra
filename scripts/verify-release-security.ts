import { existsSync, readdirSync, readFileSync } from 'node:fs';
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
  'CODE_OF_CONDUCT.md',
  'CHANGELOG.md',
  'CONTRIBUTING.md',
  'docs/v01-quickstart-3min.md',
  'docs/v01-known-limitations.md',
  'docs/open-source-roadmap.md',
  'apps/browser/electron-builder.yml',
  'apps/browser/build/entitlements.mac.plist',
]) {
  assert(existsSync(path.join(rootDir, rel)), `Missing required release file: ${rel}`);
}

// 2. Verify zero plaintext key/token fallback, no AffectUI remnants & isolated world hardening
function readAllTsFiles(dir: string): string {
  let out = '';
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out += readAllTsFiles(full);
    } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
      out += `\n${readFileSync(full, 'utf8')}`;
    }
  }
  return out;
}

const mainAllSrc = readAllTsFiles(path.join(rootDir, 'apps/browser/src/main'));
assert(
  !mainAllSrc.includes('plainApiKeyFallback'),
  'Plaintext API key disk fallback detected in apps/browser/src/main/',
);
assert(
  !mainAllSrc.includes('mcp-pairing.json'),
  'Legacy unencrypted mcp-pairing.json detected in apps/browser/src/main/',
);
assert(
  mainAllSrc.includes('wipeUnapprovedCandidates()'),
  'Window hide must call wipeUnapprovedCandidates() in apps/browser/src/main/',
);
assert(
  !mainAllSrc.includes('intra_pair_local_demo_claude_code'),
  'Hardcoded demo pairing token detected in apps/browser/src/main/',
);
assert(
  mainAllSrc.includes('process.resourcesPath'),
  'apps/browser/src/main/ must resolve packaged assets via process.resourcesPath',
);

// 2b. Verify pure Apache-2.0 Intra UI (no AffectUI registry or *-clean.tsx remnants)
assert(
  !existsSync(path.join(rootDir, 'apps/browser/components.json')),
  'Legacy apps/browser/components.json (@affectui registry) must remain removed',
);
const uiDir = path.join(rootDir, 'apps/browser/src/renderer/components/ui');
for (const entry of readdirSync(uiDir)) {
  assert(!entry.includes('-clean.'), `Legacy third-party UI file detected: ${entry}`);
}
const stylesCss = readFileSync(
  path.join(rootDir, 'apps/browser/src/renderer/styles.css'),
  'utf8',
);
assert(
  !stylesCss.includes('affectUI') && !stylesCss.includes('--aui-'),
  'Legacy affectUI / --aui- tokens detected in apps/browser/src/renderer/styles.css',
);

const ipcServerSrc = readFileSync(
  path.join(rootDir, 'packages/runtime/src/ipc-server.ts'),
  'utf8',
);
assert(
  ipcServerSrc.includes("assertClientScope(principal.id, 'browser_actions')"),
  'LocalIpcServer must enforce browser_actions scope on controlled action RPCs',
);

const agentSessionSrc = readFileSync(
  path.join(rootDir, 'packages/runtime/src/agent-session.ts'),
  'utf8',
);
assert(
  agentSessionSrc.includes('allowFile: !isExternal'),
  'SafeBrowserAgentController must block file:// navigation for external agents',
);

const sqliteStoreSrc = readFileSync(
  path.join(rootDir, 'packages/runtime/src/sqlite-store.ts'),
  'utf8',
);
assert(
  sqliteStoreSrc.includes("visibleText: ''"),
  'SqliteRuntimeStore.saveSnapshot must strip raw visibleText before persisting to disk',
);

const brokerPairingSrc = readFileSync(
  path.join(rootDir, 'packages/runtime/src/broker-pairing.ts'),
  'utf8',
);
assert(
  brokerPairingSrc.includes('timingSafeEqual'),
  'BrokerPairingManager must verify pairing tokens using constant-time timingSafeEqual',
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

// 3. Verify scoped 10-tool safe MCP surface (5 read-only airlock + 5 opt-in browser_actions; no list_tabs, open_tab, or eval)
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
  '✓ Intra release security & hardening check passed (10-tool scoped MCP surface: 5 read_airlock + 5 opt-in browser_actions, zero plaintext fallback, zero-body SQLite, Electron Fuses & governance files verified).\n',
);
