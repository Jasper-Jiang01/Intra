# AGENTS.md — Intra Engineering Harness & Security Redlines

Intra is an open-source, zero-trust browser runtime and access control plane for AI agents. Any human or AI contributor changing this repository must preserve the architecture boundaries and security invariants below.

## Repository Map

- `packages/permissions`: `PermissionGateway`, `DeclarativePolicyEngine` (deny-overrides), `JsonLinesAuditExporter`, prompt-injection detection.
- `packages/browser-engine`: Read-only DOM extraction, `PayloadSanitizer`, `SiteProfileRegistry`, opt-in Tier 2 semantic landmark extraction (`buildDomSemanticLandmarkScript`), `PageRefRegistry` (`@N` controls & human-only locks).
- `packages/runtime`: `EphemeralDeliveryBroker` (two-phase snapshot commit, single-use memory burn), `SafeBrowserAgentController` (execution harness with post-action verification, loop breaker, prompt compaction, zero-body trace), `LocalIpcServer`, `SqliteRuntimeStore`.
- `packages/mcp-server`: Zero-dependency stdio MCP server exposing the scoped 10-tool surface (5 default `read_airlock` read-only tools + 5 opt-in `browser_actions` tools).
- `apps/browser`: Electron (`WebContentsView`) desktop host, Isolated World injection, multi-partition session isolation, macOS menu bar & React control plane.
- `benchmarks/`: Fixture corpus, `T01–T41` contract/security gates, and `benchmarks/eval-harness` (Red-Team + Capability evaluation suite).

## Non-Negotiable Security Redlines

1. **Isolated World only**: All injected DOM scripts in `apps/browser/src/main/tab-manager.ts` MUST run via `executeJavaScriptInIsolatedWorld(...)`. Never reintroduce direct main-world `.executeJavaScript(`.
2. **Zero raw body & zero secret persistence**: Never persist page body text, stack traces, filled form values, or client pairing tokens to SQLite (`SqliteRuntimeStore.saveSnapshot` strips `visibleText`), JSONL audit logs, or `ZeroBodyStepTrace`.
3. **Scoped 10-tool MCP surface**: Default client pairings grant `read_airlock` (5 read-only tools) only. `browser_actions` (5 controlled action tools) requires explicit opt-in scope and forbids `file://` navigation for external agents. Never expose `list_tabs`, `open_tab`, `eval`, or raw CDP over `@intra/mcp`.
4. **Fail-Closed by default**: Unknown pages without identity anchors, auth/SSO walls, async skeleton pages, and stale SPA `recordId` / `tenant` / `domHash` switches must pause/reject rather than silently falling back.
5. **Single-use memory burn & egress invariant**: `consumeApprovedResult` must await live session taints, run `scanForSecretLeak`, and wipe the payload from memory before returning.
6. **Human-only destructive controls**: Password, secret, submit, delete, and pay controls stay locked (`REF_LOCKED_HUMAN_ONLY`) and trigger `paused_human`.
7. **Exact Principal propagation & constant-time auth**: Forward full `Principal` objects (never slugified display labels) into policy checks, and verify client pairing tokens via SHA-256 + `crypto.timingSafeEqual`.

## Mandatory Verification Gate

Before finishing any change, run all gates and verify exit code `0`:

```bash
pnpm typecheck && pnpm test && pnpm verify:security && pnpm eval:harness && pnpm build
```

For Electron main-process or `tab-manager.ts` changes, also run locally on macOS:

```bash
pnpm test:e2e:electron
```
