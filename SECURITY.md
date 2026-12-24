# Security Policy & Trust Boundaries

## 1. Security Model Invariants (v0.1)

Intra is designed as a zero-trust local browser access control plane for coding agents:

- **Explicit Client Pairing (`T13`)**: External local processes cannot self-assert identity (`principal.id`). Every client must be interactively approved by the user in Intra before receiving a unique credential encrypted via macOS Keychain (`safeStorage`).
- **Zero Tab Enumeration & Navigation (`T14`)**: Unapproved tabs (titles, URLs, and existence) are completely hidden from external MCP clients. External clients cannot open arbitrary URLs or execute JavaScript/CDP commands.
- **Two-Phase Snapshot Commit & Single-Use Burn (`T15`, `T16`, `T19`)**: Allowlisted fields are extracted and scrubbed locally into an in-memory `CandidateSnapshot` bound to `(accountOrTenant, project, recordId, documentVersion, domHash)`. Payloads are locked only after full-content human preview, re-verified against live DOM state at approval time, and permanently wiped from memory immediately after a single `intra_get_result` consumption.
- **Zero-Body Local Persistence (`T20`)**: Local SQLite delivery audit logs (`delivery_audits`) record only request IDs, timestamps, client labels, field category names, policy decisions, and local evidence anchors (`E1`). Raw page body text, stack traces, and credentials are never written to disk in the v0.1 delivery flow.
- **Electron Hardening**: Renderer shells and `WebContentsView` browsing partitions run with `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, and `webSecurity: true`. Production builds disable `ELECTRON_RUN_AS_NODE` and `NodeCliInspect` via Electron Fuses (`apps/browser/electron-builder.yml`).

## 2. Automated Verification

Run the full security gate suite (`T01–T20`) and release hardening checks locally:

```bash
pnpm test
pnpm verify:security
```

## 3. Reporting a Vulnerability

Please **do not** open public GitHub issues for security vulnerabilities (such as pairing bypass, cross-tab leakage, preview-to-delivery mismatch, or credential redaction bypass).

Instead, report security findings privately via GitHub Private Vulnerability Reporting (Security Advisories) or email the maintainers with reproduction steps and affected commit hash. We aim to acknowledge reports within 48 hours and ship regression-tested fixes before public disclosure.
