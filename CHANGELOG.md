# Changelog

All notable changes to **Intra** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Security
- **Scoped MCP Capabilities (`T41`)**: Added explicit `ClientScope` (`read_airlock` | `browser_actions`) on paired client credentials. Newly paired clients default to read-only `read_airlock` (5 tools); `browser_actions` (`intra_observe_page`, `intra_navigate`, `intra_click`, `intra_fill`, `intra_scroll`) must be explicitly granted.
- **External Scheme Restriction (`T41`)**: Blocked `file://` and non-`http(s)://` navigation for external agents at both `SafeBrowserAgentController` and `ElectronTabManager.navigateControlled` layers.
- **Exact Principal Propagation (`T41`)**: Forwarded full paired `Principal` objects (real `clientId`) through `LocalIpcServer` into `SafeBrowserAgentController` so `DeclarativePolicyEngine` rules match accurately.
- **Constant-Time Token Verification**: Switched `EphemeralDeliveryBroker.authenticateToken` to SHA-256 digest comparison with `crypto.timingSafeEqual`.
- **Zero-Body SQLite Snapshot Hardening**: Stripped `visibleText` before writing `snapshots` rows in `SqliteRuntimeStore.saveSnapshot`, closing the legacy `TaskService` disk persistence gap while preserving in-memory active-run extraction.
- **Ephemeral Demo Token**: Replaced hardcoded simulated-read demo token in Electron main process with a per-session random token.

### Added
- Compiled ESM + `.d.ts` build pipeline for `@intra/mcp` (`packages/mcp-server/tsconfig.build.json`, `pnpm build:mcp`) with automatic removal of `--experimental-strip-types` when running compiled `.js` binaries.
- `process.resourcesPath` resolution for packaged Electron builds (`resolveMcpCliScriptPath`, `resolveStarterFixtureUrl`).
- SQLite `PRAGMA user_version = 1` baseline and secondary indexes (`runs`, `steps`, `snapshots`, `evidences`, `facts`, `artifacts`, `delivery_audits`).
- Linux socket discovery candidates (`XDG_RUNTIME_DIR` and `~/.config`).
- Open-source governance files (`CODE_OF_CONDUCT.md`, `CHANGELOG.md`, `.github/PULL_REQUEST_TEMPLATE.md`, `.github/dependabot.yml`, `docs/open-source-roadmap.md`).
- Release workflow (`.github/workflows/release.yml`) and macOS Electron E2E job in `.github/workflows/ci.yml`.
- Security gate `T41` covering default read-only scope enforcement, external `file://` blocking, and `DeclarativePolicyEngine` exact `clientId` matching.

### Changed
- Replaced all 15 legacy `@affectui` `*-clean.tsx` UI files and removed `apps/browser/components.json` / `--aui-*` tokens with 14 original, lightweight Apache-2.0 Intra UI primitives under `apps/browser/src/renderer/components/ui/` and native `--intra-*` CSS rules in `styles.css`.
- Split `apps/browser/src/main/index.ts` into `storage.ts` and `ipc/{types,register-tabs-ipc,register-tasks-ipc,register-control-plane-ipc}.ts`.
- Split `apps/browser/src/renderer/App.tsx` into `lib/app-helpers.ts`, `components/LeftTabsRail.tsx`, `components/CompareMatrixView.tsx`, and `components/SettingsModal.tsx`.
- Split `packages/runtime/src/ephemeral-broker.ts` into `broker-types.ts`, `broker-pairing.ts` (`BrokerPairingManager`), and `ephemeral-broker.ts` (keeping `@intra/runtime` exports 100% intact).
- Cleaned up ghost `agents/*` and `@intra/agent-compare-plans` entries from `pnpm-workspace.yaml`, `tsconfig.json`, and `vitest.config.ts`.
- Synchronized `AGENTS.md`, `SECURITY.md`, `README.md`, `README.zh-CN.md`, `CONTRIBUTING.md`, `docs/architecture.md`, `docs/v01-known-limitations.md`, and `scripts/verify-release-security.ts` with actual codebase architecture and test counts.

## [0.1.0-alpha] - 2026-12-25

### Added
- Zero-trust local browser container (`apps/browser`) using Electron `WebContentsView`, Isolated World DOM injection (`worldId = 9471`), and macOS Keychain (`safeStorage`) pairing storage.
- `EphemeralDeliveryBroker` with Two-Phase Snapshot Commit, SPA identity-anchor invalidation, active session tainting (`onBeforeSendHeaders` & `onHeadersReceived`), egress secret leak gate, and single-use memory burn.
- `DeclarativePolicyEngine` (deny-overrides) and `JsonLinesAuditExporter` open-core extension hooks.
- Zero-dependency stdio MCP server (`@intra/mcp`) and Unix socket TypeScript SDK (`@intra/sdk`).
- Offline Red-Team & Capability Evaluation Harness (`benchmarks/eval-harness`) and `T01–T37` contract/security test suites.
