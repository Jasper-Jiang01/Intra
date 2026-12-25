## Summary

<!-- Describe what this PR changes and why. -->

## Related Issue

<!-- Fixes #... -->

## Security Redline Checklist

Please verify every item that applies (see `AGENTS.md` and `SECURITY.md`):

- [ ] All injected DOM scripts in `apps/browser/src/main/tab-manager.ts` execute strictly via `executeJavaScriptInIsolatedWorld(...)` (no main-world `.executeJavaScript(`).
- [ ] No raw page body text, stack traces, filled form values, or client tokens are persisted to SQLite, JSONL audit logs, or `ZeroBodyStepTrace`.
- [ ] External MCP surface stays scoped (`read_airlock` default 5-tool read-only airlock; `browser_actions` requires explicit opt-in scope and forbids `file://`, `list_tabs`, `open_tab`, `eval`, and raw CDP).
- [ ] Unknown pages, auth/SSO walls, and stale SPA `stateFingerprint` switches fail closed.
- [ ] Destructive/sensitive controls (password, secret, submit, delete, pay) remain locked (`REF_LOCKED_HUMAN_ONLY`).
- [ ] No real credentials, internal company URLs, or personal logs were committed.

## Verification

Paste the result of running locally:

```bash
pnpm typecheck && pnpm test && pnpm verify:security && pnpm eval:harness && pnpm build
```

If this PR touches Electron main process or `tab-manager.ts`, also run on macOS:

```bash
pnpm test:e2e:electron
```
