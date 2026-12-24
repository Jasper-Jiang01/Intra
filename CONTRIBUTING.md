# Contributing to Intra

Thanks for your interest in contributing to **Intra**!

## What We Welcome in v0.1

- **Extractor Profiles & DOM Benchmarks**: Sanitized HTML fixtures and declarative field-extraction rules (`packages/browser-engine/src/error-extractor.ts`) for internal APM, cloud deployment logs, and admin consoles.
- **Redaction & Security Hardening**: New test cases in `benchmarks/tests/` for credential scrubbing (`PayloadSanitizer`), SPA state-change invalidation, and Prompt Injection isolation.
- **MCP Client Compatibility**: Fixes or setup improvements for Claude Code, Cursor, Codex CLI, and other MCP-compliant coding agents.

## Explicit Non-Goals (What We Will Politely Decline)

Intra is a **zero-trust local browser evidence gateway for coding agents**, NOT a daily Chrome replacement:

- ❌ General-purpose consumer browser features (bookmark sync, password manager, ad-blocker, Chrome Web Store extensions, custom new-tab themes).
- ❌ Exposing raw Chrome DevTools Protocol (CDP), arbitrary `eval` / JavaScript execution, or unrestricted background tab enumeration to external agents.
- ❌ Silent background auto-approval that bypasses human preview of sensitive fields.

## Development Workflow

Requirements: macOS, Node.js `>= 22.5` (built-in `node:sqlite`), `pnpm >= 10`.

```bash
pnpm install
pnpm test              # Must pass all T01–T20 acceptance & security gates
pnpm typecheck         # Must pass strict TypeScript checks
pnpm verify:security   # Must pass release hardening checks
pnpm build             # Must build Electron main, preload, and renderer cleanly
```

For security vulnerabilities, please follow [SECURITY.md](SECURITY.md) rather than opening a public issue.
