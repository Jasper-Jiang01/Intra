# Intra

[English](README.md) | [简体中文](README.zh-CN.md)

> **`v0.1.0-alpha` · Open-Source Agent Infrastructure Preview**
>
> **The zero-trust browser runtime and access control plane for AI agents.**
>
> Connect any external AI agent (Claude Code, Cursor, Codex, LangGraph, or custom MCP / SDK workflows) to authenticated private web sessions—without exposing raw Chrome CDP, cookies, or untrusted full-page DOMs.

![Intra Architecture: Zero-Trust Browser Control Plane & Runtime](docs/hero-demo.svg)

---

## The Infrastructure Gap

80% of high-value enterprise context lives behind authenticated web sessions (internal admin portals, private wikis, cloud consoles, B2B SaaS). Yet giving AI agents access to the browser today forces a broken architectural trade-off:

| Architecture | How It Works | Why It Breaks in Practice |
|---|---|---|
| **Raw Chrome CDP / Full-Page Browser MCPs** | Attaches agents directly to your daily browser or dumps full-page DOMs | **Unbounded blast radius**: `Authorization` headers, `Cookie` tokens, customer PII, lateral sidebar links, and neighboring tabs sit one prompt-injection away from exfiltration |
| **Cloud Headless Browsers** | Spins up remote ephemeral Chromium containers | **Cut off from real identity**: Blocked at corporate SSO, hardware 2FA/WebAuthn, and intranet VPN boundaries |
| **Closed Consumer AI Browsers** | Bundles proprietary chat sidebars into a daily Chrome replacement | **Closed ecosystem**: External agents and developer pipelines cannot programmatically consume governed, verifiable facts |
| **Intra (Local Agent Control Plane)** | **Isolated session container + zero-trust scrubbing gate + deterministic runtime** | Agents connect via `@intra/mcp` or `@intra/sdk`, receive **only** policy-scrubbed, human-verifiable snapshots bound to DOM evidence anchors (`E1`), with zero raw page text persisted to disk |

---

## Core Infrastructure Primitives

Intra is strictly decoupled into headless-testable runtime packages and an isolated Electron (`WebContentsView`) host:

### 1. Isolated Session Container & Human-in-the-Loop Takeover
- **Dedicated Auth Partition**: Hold persistent SSO/2FA logins inside Intra without risking your personal daily Chrome profile.
- **Hidden Unapproved Surface (`T14`)**: External agents cannot enumerate open tab titles/URLs, execute arbitrary JavaScript (`eval`), or trigger unrestricted navigation.
- **Seamless Human Takeover**: When a session hits an SSO expiration or 2FA wall, capture pauses immediately and hands control to the human—requiring fresh identity verification afterward rather than silently carrying over old grants.

### 2. Zero-Trust Capability Gate & Two-Phase Snapshot Commit
- **State-Fingerprinted Capabilities (`resourceUri + stateFingerprint`)**: Permissions bind to `(clientCredential, accountOrTenant, project, recordId, documentVersion, domHash)`. Even if a URL stays identical, switching records in an SPA drawer or switching tenants immediately invalidates stale states (`T15`).
- **Second-Pass Value Sanitizer (`PayloadSanitizer`)**: Strips `Authorization` / `Bearer` tokens, `Cookie` & `X-API-Key` headers, JWTs, sensitive URL query params, emails, phone numbers, hidden DOM prompt-injection traps, and lateral navigation trees before preview.
- **What-You-See-Is-What-You-Send & Single-Use Burn (`T16`, `T19`, `T20`)**: Payloads are previewed byte-for-byte, locked in memory for a single consumption, and immediately wiped; local SQLite audit tables store zero raw page bodies.
- **Open Core Policy Hooks**: Built-in `PolicyEngine` and `AuditExporter` extension interfaces for future Policy-as-Code and enterprise SIEM integration.

### 3. Verifiable Evidence Locators & Deterministic Runtime
- **DOM Evidence Anchors (`E1`)**: Every delivered snapshot or extracted fact maps back to an exact locator in the live DOM (supporting same-origin `<iframe>`, Shadow DOM, and ARIA grids) for one-click source jump-back and visual highlighting.
- **Deterministic Multi-Page DAG (`@intra/runtime` + `@intra/sdk`)**: Separate untrusted web fact extraction from local deterministic rule evaluation—re-evaluating updated constraints requires **0 additional LLM calls**.

---

## Monorepo Architecture

```text
Intra/
├── packages/
│   ├── permissions/      # Capability gateway (resourceUri + stateFingerprint), PolicyEngine & AuditExporter hooks
│   ├── browser-engine/   # Sanitized DOM/iframe/ARIA capture, declarative extractors, mouse-selection fallback & quote highlighter
│   ├── runtime/          # Ephemeral Two-Phase Snapshot Broker, multi-page DAG scheduler, deterministic rules & SQLite store
│   ├── mcp-server/       # Zero-dependency stdio MCP server (@intra/mcp) + interactive client pairing CLI
│   ├── sdk/              # Programmatic TypeScript client (@intra/sdk) over restricted local Unix domain socket
│   └── models/           # Optional BYOK model adapter (OpenAI-compatible / Ollama / deterministic offline fixtures)
├── apps/
│   └── browser/          # macOS Electron control plane (isolated WebContentsView, menu-bar Tray, full-payload approval UI)
├── benchmarks/           # T01–T20 contract & adversarial security test suites + sanitized real-world DOM fixtures
└── examples/
    ├── triage-drill/     # Dual-client (Claude Code + Cursor) MCP zero-trust snapshot & evidence verification drill
    └── local-agent-client/ # Multi-page deterministic research & zero-LLM recalculation SDK example
```

---

## What You Can Run on Intra

1. **Private Knowledge & Internal Doc Verification** *(Notion / Feishu / Internal Wikis)*  
   Deliver scoped technical specs or API tables from ARIA grid documents to your agent while blocking lateral directory-tree leakage.
2. **Enterprise B2B & Operations Portals** *(Internal Admin / Retool / CRM)*  
   Inspect scoped order/ticket records across nested drawers and same-origin `<iframe>` panels with instant SPA record-switch invalidation.
3. **Production Console & Internal APM Triage** *(Cloud Logs / Internal Monitoring)*  
   Extract stack frames, release tags, and breadcrumbs for coding agents while automatically scrubbing `Authorization`, `Cookie`, and webhook secrets.
4. **Structured Multi-Page Evaluation (`@intra/sdk`)**  
   Run parallel multi-source extraction with quote verification and deterministic constraint recalculation (`pnpm demo:client`).

> **Universal Coverage**: Use declarative `ErrorExtractorProfile` templates for structured systems, or **highlight any region with your mouse** on any custom webpage to run the exact same local scrubbing, full-payload preview, and single-use delivery pipeline.

---

## Quick Start (3 Minutes on macOS)

Requirements: **macOS**, **Node.js `>= 22.5`** (uses native `node:sqlite`), **`pnpm >= 10`**.

```bash
# 1. Clone & install workspace
git clone https://github.com/Jasper-Jiang01/Intra.git
cd Intra
pnpm install

# 2. Launch the Intra Control Plane (desktop window + macOS menu bar)
pnpm dev
```

### Connect External Agents via MCP (Claude Code / Cursor)

Pair your external MCP client interactively (click **Confirm Pairing** in Intra to bind a Keychain-encrypted credential—no internal LLM API key required):

```bash
# Pair Claude Code (~/.claude.json)
pnpm mcp:pair

# Or pair Cursor (~/.cursor/mcp.json)
node --experimental-strip-types packages/mcp-server/src/cli.ts pair --target cursor
```

### Run Headless Infrastructure Drills (No UI Required)

```bash
# 1. Dual-client (Claude Code + Cursor) zero-trust MCP pairing, scrubbing & single-use burn drill
pnpm demo:triage

# 2. Multi-page SDK deterministic extraction & 0-LLM constraint recalculation drill
pnpm demo:client

# 3. Full T01–T20 contract & adversarial security gate suite (34 tests)
pnpm test && pnpm verify:security
```

---

## Security Guarantees (`T01–T20`) & Roadmap

All commits enforce 20 contract and adversarial security invariants (`benchmarks/tests/`):
- **`T01–T12`**: Deterministic rule calculation, quote-to-DOM verification, crash checkpoint recovery, idempotency, and hard budget circuit breakers.
- **`T13–T20`**: Keychain-backed client pairing (anti-spoofing & cross-client hijack defense), hidden unapproved tabs, SPA same-URL record/tenant switch invalidation, byte-for-byte preview parity, prompt-injection privilege isolation, single-use memory burn, and raw SQLite binary zero-body verification.

### Architectural Roadmap (Toward an Agent Execution Control Plane)
- **Phase 1 (Current · `v0.1`)**: Read-only Zero-Trust Browser Container & Single-Use Evidence Gateway (`@intra/mcp` & `@intra/sdk`).
- **Phase 2 (`v0.2`)**: Controlled Draft-Only Web Actions (AXTree form drafting with mandatory human last-mile submission).
- **Phase 3 (`v0.3+`)**: Credential-Brokered Cross-App Connectors ("1Password + Docker for Agents"—brokering read-only DBs, enterprise APIs, and messaging without exposing raw keys to host agents).

### Explicit Non-Goals
Intra is **agent infrastructure**, not a consumer daily browser replacement: no bookmark cloud sync, password autofill manager, Chrome extension store, or raw CDP / `eval` exposure.

---

## Documentation & Governance

- [System Architecture & Layering](docs/architecture.md)
- [Core Technical Contracts & MCP/SDK Protocol](docs/contracts.md)
- [3-Minute MCP Quickstart](docs/v01-quickstart-3min.md) · [Known Limitations & Trust Boundaries](docs/v01-known-limitations.md)
- [Security Policy](SECURITY.md) · [Contributing](CONTRIBUTING.md)

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
