# Security Policy & Trust Boundaries

## 1. Security Model Invariants

Intra is designed as a zero-trust local browser runtime and access control plane for AI agents:

- **Explicit Client Pairing & Capability Scopes (`T13`, `T41`)**: External local processes cannot self-assert identity (`principal.id`). Every client must be interactively approved by the user in Intra before receiving a unique token stored encrypted inside Intra via macOS Keychain (`safeStorage`) and verified in constant time (SHA-256 + `crypto.timingSafeEqual`). Newly paired clients default to the **`read_airlock` scope (5 read-only tools)**; controlled **`browser_actions` (5 tools)** must be explicitly opted in. Note: when writing client configs for external IDEs (`~/.claude.json`, `~/.cursor/mcp.json`), the client-side token is written with POSIX mode `0600` as required by standard stdio MCP clients.
- **Zero Tab Enumeration, `eval`, or External `file://` (`T14`, `T41`)**: Unapproved tabs are hidden from external MCP clients. External agents cannot execute arbitrary JavaScript (`eval`) or raw Chrome DevTools Protocol (CDP), and `intra_navigate` strictly blocks `file://` and non-`http(s)://` URLs for external agents.
- **Two-Phase Snapshot Commit & Single-Use Burn (`T15`, `T16`, `T19`)**: Allowlisted fields are extracted and scrubbed locally into an in-memory `CandidateSnapshot` bound to `(accountOrTenant, project, recordId, documentVersion, domHash)`. Payloads are locked only after full-content human preview, re-verified against live DOM state and active session taints (`onBeforeSendHeaders` & `onHeadersReceived`) at egress time, and permanently wiped from memory immediately after a single `intra_get_result` consumption.
- **Human-Only Destructive Controls (`T36`)**: Even with `browser_actions` enabled, password, secret, submit, delete, and pay controls remain locked (`REF_LOCKED_HUMAN_ONLY`) and trigger `paused_human`. Policy rules in `DeclarativePolicyEngine` match the true paired `clientId`.
- **Zero-Body Local Persistence (`T20`)**: Local SQLite audit logs (`delivery_audits`) record only metadata (request IDs, timestamps, client labels, field category names, policy decisions, and local evidence anchors). `SqliteRuntimeStore.saveSnapshot` strips `visibleText` before writing to disk, so raw page body text, stack traces, filled form values, and tokens are never persisted to SQLite or JSONL audit streams.
- **Isolated World & Electron Hardening**: All injected DOM scripts execute strictly via `executeJavaScriptInIsolatedWorld(...)` (`worldId = 9471`). Renderer shells and `WebContentsView` browsing partitions run with `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, and `webSecurity: true`. Production builds disable `ELECTRON_RUN_AS_NODE` and `NodeCliInspect` via Electron Fuses (`apps/browser/electron-builder.yml`).

## 2. Automated Verification

Run the full security gate suite (`T01–T41`), release hardening checks, Red-Team/Capability eval harness, and macOS Electron E2E suite:

```bash
pnpm typecheck && pnpm test && pnpm verify:security && pnpm eval:harness && pnpm build
# On macOS (Electron Isolated World E2E):
pnpm test:e2e:electron
```

## 3. Reporting a Vulnerability

Please **do not** open public GitHub issues for security vulnerabilities (such as pairing/scope bypass, cross-tab leakage, preview-to-delivery mismatch, `file://` escape, or credential redaction bypass).

Instead, report security findings privately via GitHub Private Vulnerability Reporting (Security Advisories) or email the maintainers with reproduction steps and affected commit hash. We aim to acknowledge reports within 48 hours and ship regression-tested fixes before public disclosure.
