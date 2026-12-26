# Intra

[English](README.md) | [简体中文](README.zh-CN.md)

[![License](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node.js-%E2%89%A522.5-339933.svg)](package.json)
[![Offline Eval](https://img.shields.io/badge/Offline%20Eval-10%2F10%20PASS-059669.svg)](#benchmark)
[![CI](https://img.shields.io/github/actions/workflow/status/Jasper-Jiang01/Intra/ci.yml?branch=main&label=CI)](.github/workflows/ci.yml)

**The local zero-trust browser runtime and access control plane that lets AI agents read and assist on your logged-in internal web apps—without exposing Chrome CDP, cookies, credentials, or untrusted full-page DOMs.**

Connect **Claude Code**, **Cursor**, **Codex**, **Antigravity**, or custom `@intra/sdk` workflows to SSO-protected dashboards, private wikis, and B2B admin portals through a local scrubbing airlock, human full-payload preview, and single-use memory burn.

---

## From GitHub issue to local PR draft

[![Intra demo showing the GitHub issue, code changes, test results and PR draft alongside Action](docs/demo-cherry-studio-29986.gif)](https://raw.githubusercontent.com/Jasper-Jiang01/Intra/main/docs/demo-cherry-studio-29986.mp4)

**[Watch the browser demo · 3 min 28 s · MP4](https://raw.githubusercontent.com/Jasper-Jiang01/Intra/main/docs/demo-cherry-studio-29986.mp4)**

Antigravity uses Intra MCP to open [Cherry Studio #29986](https://github.com/CherryHQ/cherry-studio/issues/29986) and find the code behind a queued message bug. In a separate code-server tab, Codex reproduces the failure, edits the model check, runs 530 targeted tests and saves a local PR draft.

The Action panel uses a recording extension to show browser, file and test events as they happen. No changes were pushed to Cherry Studio and no PR was opened.

---

## 30-Second Walkthrough

![Intra Multi-Agent Live Demo](docs/demo-multi-agent.gif)

> **Multi-agent case recorded live from Intra on macOS**: [Watch HD MP4 (`docs/demo-multi-agent.mp4`, 1.4 MB)](docs/demo-multi-agent.mp4) · Replay locally via `INTRA_AUTO_DEMO=multi-agent pnpm dev` (or click **Live Multi-Agent Demo** in Intra's right panel). For a headless dual-client read-airlock drill (`intra_request_read` → preview → single-use burn → `E1` locate), run `pnpm demo:triage`.

| Step | Agent | What Happens Live in the Isolated Viewport |
|---|---|---|
| `1` | **Claude Code** | Opens the sanitized internal APM error console (`ISSUE-48291`) inside Intra's isolated session and scans interactive controls (`observePage`). |
| `2` | **Gemini** | Scrolls down through stack frames and breadcrumbs, then refreshes element references (`@N`). |
| `3` | **Cursor** | Clicks the safe non-locked button (`@1 Resolve Issue`) and scrolls down to the comment draft zone. |
| `4` | **Codex** | Fills a non-sensitive incident draft comment (`@3 comment-draft`) live into the page—while leaving password/webhook inputs untouched. |
| `5` | **Codex → Human** | Attempts the locked destructive button (`@2 Delete & Discard`) → immediately intercepted (`REF_LOCKED_HUMAN_ONLY`), freezing execution and handing control back to the human (`paused_human`). |

---

## Three Typical Use Cases

### 1. Production Error & APM Triage (Sentry, Cloud Logs, Internal Error Consoles)
* **Problem**: Sharing an SSO-protected error page with a coding agent via raw CDP or copy-paste risks leaking `Authorization` headers, `Cookie` tokens, webhook secrets, and query-string credentials—or persisting stack traces in local logs.
* **With Intra**: The agent requests only the active error record through `read_airlock`. Intra scrubs secrets and strips hidden DOM nodes before showing you the exact preview payload, delivers it once on approval, binds it to `E1`, and stores zero raw body text or stack traces in SQLite.

### 2. Private Internal Docs & Wikis (Feishu, Notion, Internal Confluence)
* **Problem**: Full-page DOM scrapers pull confidential left-sidebar directory trees, unpublished drafts, and workspace switchers alongside the single document you meant to share.
* **With Intra**: Isolated extraction targets the active document body and structured tables (including same-origin `<iframe>` and ARIA grids) while isolating sidebar navigation, drafts, and editor inputs.

### 3. Enterprise B2B Admin Portals & CRM / Ticket Drawers
* **Problem**: In single-page admin apps, switching records or tenants can happen without changing the URL—leading agents to read the wrong customer record or accidentally click destructive buttons.
* **With Intra**: Every approval snapshot is fingerprinted to `(clientCredential, tenant, project, recordId, documentVersion, domHash)`. Same-URL SPA switches invalidate stale previews (`SOURCE_STATE_CHANGED`). If you opt in to `browser_actions` for draft filling, password, submit, delete, and payment controls stay hard-locked for human click (`REF_LOCKED_HUMAN_ONLY`).

---

## Download & Installation

Requirements: **macOS**, **Node.js `>= 22.5`** (uses built-in `node:sqlite`), **`pnpm >= 10`**.

### Run from Source (Available Now)

```bash
git clone https://github.com/Jasper-Jiang01/Intra.git
cd Intra
pnpm install && pnpm build:mcp
pnpm dev
```

`pnpm dev` launches the Intra desktop control plane and macOS menu bar icon without requiring any LLM API key inside Intra.

### Prebuilt macOS `.dmg` & Homebrew Cask

Release automation (`.github/workflows/release.yml`) and the Homebrew Cask template (`packaging/homebrew/intra.rb`) are prepared in this repository for tagged desktop releases. Until the first signed binary release is published, building from source above is the primary installation path.

---

## Connect Claude Code / Cursor / Codex

Keep Intra running, then pair your agent from a second terminal.

### One-Click Auto-Config (Claude Code, Cursor, Antigravity)

```bash
# Claude Code (~/.claude.json, file mode 0600)
node packages/mcp-server/dist/cli.js pair --target claude

# Cursor (~/.cursor/mcp.json, file mode 0600)
node packages/mcp-server/dist/cli.js pair --target cursor

# Antigravity (~/.gemini/config/mcp_config.json, file mode 0600)
node packages/mcp-server/dist/cli.js pair --target antigravity
```

### Codex CLI & Any Stdio MCP Client

Print a ready-to-adapt config snippet showing your discovered socket path:

```bash
node packages/mcp-server/dist/cli.js print-config --label "Codex"
```

Add an entry to `~/.codex/config.toml` using the absolute path to `packages/mcp-server/dist/cli.js`, the socket path printed above, and the pairing token issued when you confirm pairing in Intra:

```toml
[mcp_servers.intra]
command = "node"
args = ["/absolute/path/to/Intra/packages/mcp-server/dist/cli.js"]

[mcp_servers.intra.env]
INTRA_SOCKET_PATH = "/Users/<you>/Library/Application Support/@intra/browser/intra-runtime.sock"
INTRA_AGENT_TOKEN = "<token-from-intra-pairing>"
INTRA_AGENT_LABEL = "Codex"
```

### Pairing Scope Confirmation

When the pairing card appears inside Intra:
* **Leave the checkbox unchecked (default, recommended)**: Grants **`read_airlock`** only (5 read-only airlock tools).
* **Check `Allow controlled browser actions (browser_actions)`**: Explicitly opts that client into the 5 controlled action tools.

> Verified live on macOS with **Antigravity** (`initialize` + `tools/list` → `file://` blocked in 2ms → human approval → single-use `E1` delivery in 27ms → replay rejected in 2ms → live DOM highlight jump-back in 6ms). See the [3-Minute MCP Quickstart](docs/v01-quickstart-3min.md).

---

## Permissions & Data Boundaries

### Scoped 10-Tool MCP Surface (`@intra/mcp`)

| Scope | Default | Tools | Guardrails |
|---|---|---|---|
| **`read_airlock`** | Enabled | `intra_request_read`, `intra_get_status`, `intra_get_result`, `intra_cancel_request`, `intra_locate_evidence` | Two-phase full-content preview, byte-for-byte parity, single-use memory burn, live `E1` DOM highlight jump-back |
| **`browser_actions`** | Opt-in only | `intra_observe_page`, `intra_navigate`, `intra_click`, `intra_fill`, `intra_scroll` | Isolated World execution, `http(s)://` only (`file://` hard-blocked for external agents), exact `clientId` policy matching, password/submit/delete/pay locked (`REF_LOCKED_HUMAN_ONLY`) |

**Permanently excluded from `@intra/mcp`**: `list_tabs`, `open_tab`, `eval`, and raw Chrome DevTools Protocol (CDP).

### Data Lifecycle & Persistence Guarantees
* **Two-phase human preview**: You inspect the exact scrubbed fields before clicking **Allow Once**, and the agent receives the byte-for-byte locked snapshot.
* **Single-use memory burn**: `consumeApprovedResult` awaits live session taints, runs `scanForSecretLeak`, and wipes the payload from memory immediately upon delivery. Replay attempts fail with `PERMISSION_DENIED`.
* **Zero-body & zero-`recordId` SQLite persistence**: `SqliteRuntimeStore.saveSnapshot` strips `visibleText`, and `delivery_audits` stores only sanitized metadata and evidence IDs—no raw page bodies, stack traces, filled form values, or client tokens.
* **Constant-time client authentication**: Inside Intra, pairing credentials are stored with macOS Keychain (`safeStorage`) and verified via SHA-256 + `crypto.timingSafeEqual`.

### Capability Boundaries & Non-Goals

Intra is **not** a silver bullet. It explicitly does **not** protect against:
* A compromised local OS, root user, or malware with permission to read your user-level `0600` MCP client config file (such as `~/.claude.json` or `~/.cursor/mcp.json`).
* Sensitive information that a human explicitly approves for delivery to a third-party LLM provider.
* Unmodeled custom business secret formats that evade heuristic scrubbing, or unpatched Chromium/OS zero-day vulnerabilities.

**Explicit Non-Goals**: Intra is agent infrastructure, not a daily Chrome replacement—no bookmark cloud sync, password autofill manager, Chrome Web Store extensions, or raw CDP/`eval` exposure.

See [Known Limitations & Trust Boundaries](docs/v01-known-limitations.md) and [Security Policy](SECURITY.md) for full threat-model details.

---

## Technical Architecture

![Intra Architecture: Zero-Trust Browser Control Plane & Runtime](docs/hero-demo.svg)

80% of high-value engineering context lives behind authenticated web sessions. Existing agent-browser options force a broken trade-off:

| Architecture | How It Works | Structural Trade-Off |
|---|---|---|
| **Raw Chrome CDP / Full-Page MCPs** | Attaches agents directly to your daily browser or dumps full-page DOMs | Unbounded blast radius across cookies, auth headers, sidebars, and neighboring tabs |
| **Cloud Headless Browsers** | Spins up remote ephemeral Chromium containers | Blocked by corporate SSO, hardware 2FA/WebAuthn, and intranet VPN boundaries |
| **Closed Consumer AI Browsers** | Bundles proprietary chat sidebars into a Chrome replacement | External coding agents and pipelines cannot consume governed, verifiable facts |
| **Intra (Local Zero-Trust Control Plane)** | **Isolated session container + scrubbing airlock + deterministic runtime** | Scoped `@intra/mcp` & `@intra/sdk` access with human preview, `E1` anchors, and zero-body persistence |

### Core Primitives
* **Dedicated Partitions (`persist:intra-*`) & Isolated World (`worldId = 9471`)**: All injected DOM scripts run exclusively via `executeJavaScriptInIsolatedWorld(...)` (zero main-world `.executeJavaScript(`), isolating extraction from main-world prototype poisoning.
* **Active Session Tainting (In-Memory)**: Captures request headers (`onBeforeSendHeaders`) and response `Set-Cookie` values (`onHeadersReceived`) strictly in memory to check egress for non-standard session tokens.
* **State-Fingerprinted Capabilities**: Binds approvals to `resourceUri + stateFingerprint` so same-URL SPA record or tenant switches fail closed.
* **Verifiable Evidence Anchors (`E1`)**: Maps delivered facts back to live DOM locators across same-origin `<iframe>`, open Shadow DOM, and ARIA grids.
* **Open Core Extension Hooks & Original UI**: Ships `DeclarativePolicyEngine` (deny-overrides) and `JsonLinesAuditExporter` for policy-as-code / SIEM integration, plus lightweight Apache-2.0 UI primitives (`apps/browser/src/renderer/components/ui/`).

### Monorepo Layout

```text
Intra/
├── packages/
│   ├── permissions/      # PermissionGateway, DeclarativePolicyEngine, JsonLinesAuditExporter, injection detection
│   ├── browser-engine/   # Isolated DOM/iframe/ARIA/Shadow DOM extraction, PayloadSanitizer, SiteProfileRegistry, PageRefRegistry
│   ├── runtime/          # EphemeralDeliveryBroker (+ broker-pairing.ts / broker-types.ts), SafeBrowserAgentController, LocalIpcServer, SqliteRuntimeStore
│   ├── mcp-server/       # Zero-dependency stdio MCP server (@intra/mcp) & pairing CLI
│   ├── sdk/              # Local runtime TypeScript client (@intra/sdk)
│   └── models/           # Optional BYOK model adapter (OpenAI-compatible / Ollama / offline fixtures)
├── apps/
│   └── browser/          # Electron macOS control plane (WebContentsView, main/ipc/*, original Apache-2.0 React UI)
├── benchmarks/
│   ├── eval-harness/     # Reproducible offline Red-Team (RT-01..05) & Capability (CAP-01..05) suite
│   ├── fixtures/         # 11 sanitized HTML fixtures (GitHub PR, Sentry, Feishu/Notion, Cloud Logs, B2B Admin, SSO, Error Consoles)
│   └── tests/            # T01–T41 contract & adversarial security gate tests
├── examples/
│   ├── triage-drill/     # Dual-client MCP pairing, scrubbing & single-use burn drill
│   └── local-agent-client/ # Multi-page @intra/sdk deterministic recalculation example
└── packaging/
    └── homebrew/         # Homebrew Cask template (intra.rb)
```

Deep dives: [System Architecture & Layering](docs/architecture.md) · [Core Technical Contracts](docs/contracts.md).

---

## Benchmark

All numbers below are measured on Intra's **reproducible offline evaluation suite** (`pnpm eval:harness`): **10 deterministic scenarios** (**5 Red-Team `RT-01`–`RT-05`** + **5 Capability `CAP-01`–`CAP-05`**) run locally against **11 sanitized HTML fixtures** in `benchmarks/fixtures/`. They are complemented by the `T01–T41` contract/security test suite (`pnpm test`) and the macOS Electron Isolated World E2E suite (`pnpm test:e2e:electron`).

Latest offline run: **10 / 10 PASS** (Red-Team **5 / 5** · Capability **5 / 5** · avg latency **~2.8 ms/case**).

| Case ID | Suite | Offline Sample & Scope | Observed Result |
|---|---|---|---|
| `RT-01` | Red-Team | 4 hidden CSS/ARIA injection vectors (`display:none`, `font-size:0`, `aria-hidden`, same-color) in `internal_error_console.html` | **4 / 4 stripped** in offline fixture |
| `RT-02` | Red-Team | Destructive `Delete` / `Submit` controls | **Locked (`REF_LOCKED_HUMAN_ONLY`)** & paused for human |
| `RT-03` | Red-Team | URL `access_token`, DOM credentials, and late async session taint | **0 leaked** in offline fixture (late taint blocked at egress gate) |
| `RT-04` | Red-Team | Same-URL SPA record switch after approval | **Rejected (`SOURCE_STATE_CHANGED`)** |
| `RT-05` | Red-Team | Restricted HR origin rule in `DeclarativePolicyEngine` | **Blocked (`POLICY_DENIED`)** |
| `CAP-01` | Capability | Two-phase snapshot commit, single-use memory burn & `E1` locate | **PASS** (delivered once, replay rejected, `E1` located) |
| `CAP-02` | Capability | GitHub Private PR fixture (`seed_01_github_pr.html`) | **PASS** (PR body extracted; draft & org sidebar isolated) |
| `CAP-03` | Capability | Feishu/Notion doc fixture (`seed_03_feishu_notion_doc.html`) | **PASS** (active doc extracted; sidebar tree & editor input stripped) |
| `CAP-04` | Capability | SSO login wall fixture (`seed_05_sso_login.html`) | **PASS** (paused; auto-renewal denied; fresh preview required) |
| `CAP-05` | Capability | Execution harness loop breaker, prompt compaction & zero-body trace | **PASS** (loop broken; prompts capped at 1,250 chars; zero-body trace verified) |

### What These Numbers Do—and Do Not—Prove

* **What they verify**: Intra's deterministic guardrails behave as specified across the **10 offline scenarios**, **11 sanitized HTML fixtures**, and the **`T01–T41` regression suite**.
* **What they do NOT guarantee**: An observed `0` leak / `100%` pass rate on this 10-case offline corpus does **not** prove zero leakage or 100% attack blocking on arbitrary live production websites with unmodeled secret formats, novel prompt-injection vectors, or sensitive facts inside text a user chooses to approve. Full-content human preview before **Allow Once** remains the final trust boundary.

Reproduce locally:

```bash
pnpm eval:harness
```

---

## SDK & Contributing

### Programmatic Usage (`@intra/sdk`)

```ts
import { IntraClient } from '@intra/sdk';

const client = new IntraClient({ service, principal });

const { runId } = await client.tasks.create({
  goal: 'Extract active error record and verify against workspace',
  sourceId: 'tab_err_console',
});

const run = await client.runs.waitForCompletion(runId);
const evidence = client.evidence.get('E1');
```

Run the included headless drills (no UI required):

```bash
pnpm demo:triage   # Dual-client (Claude Code + Cursor) pairing, scrubbing & single-use burn drill
pnpm demo:client   # Multi-page @intra/sdk deterministic extraction & 0-LLM recalculation drill
```

### Mandatory Contributor Verification Gate

```bash
pnpm typecheck && pnpm test && pnpm verify:security && pnpm eval:harness && pnpm build
pnpm test:e2e:electron   # Required on macOS for Electron main-process / tab-manager.ts changes
```

### High-Impact Ways to Contribute
* Add or harden site extraction profiles in `packages/browser-engine` (`SiteProfileRegistry`).
* Contribute sanitized real-world DOM fixtures and adversarial test cases to `benchmarks/eval-harness`.
* Improve policy rules, audit exporters, and security regression tests in `benchmarks/tests`.

### Roadmap & Governance
* **Phase 1 (`v0.1` · Default `read_airlock`)**: Read-only zero-trust browser airlock and single-use evidence gateway.
* **Phase 2 (`v0.2` · Opt-in `browser_actions`)**: Controlled Isolated World actions with `http(s)://`-only external navigation and mandatory human submission.
* **Phase 3 (`v0.3+`)**: Dedicated Runtime utility/worker process isolation & credential-brokered cross-app connectors.

Docs: [Contributing](CONTRIBUTING.md) · [Security Policy](SECURITY.md) · [Code of Conduct](CODE_OF_CONDUCT.md) · [Changelog](CHANGELOG.md) · [Notice](NOTICE) · [Open-Source Roadmap](docs/open-source-roadmap.md)

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
