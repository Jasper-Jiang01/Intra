# @intra/mcp

Zero-dependency stdio Model Context Protocol (MCP) server for **Intra** — the zero-trust browser runtime and access control plane for AI agents.

## Capabilities

<!-- intra:mcp:start -->
| Scope | Access | Tools added | Guardrails |
|---|---|---|---|
| `read_airlock` | Default | `intra_request_read`, `intra_get_status`, `intra_get_result`, `intra_cancel_request`, `intra_locate_evidence` | Review the exact sanitized fields, approve once, consume once and locate live evidence. |
| `browser_actions` | Opt-in | `intra_observe_page`, `intra_navigate`, `intra_click`, `intra_fill`, `intra_scroll` | Assigned HTTP(S) tab only. Actions run in an isolated world. Password, secret, submit, delete and payment controls stay locked for humans. |
| `page_content` | Additional opt-in | None | Enables body text in `intra_observe_page` on the assigned tab. Without it, `visibleText` is empty. |
<!-- intra:mcp:end -->

For browser actions, the user must assign one HTTP(S) tab to the client in Intra. Omit `tabId` to use that assignment. Unassigned or mismatched calls return `TAB_NOT_ASSIGNED`. Ask the user to select a tab under Manage agent access. Reassign after closing the tab, disabling actions or restarting Intra.

Observations expose control structure with sanitized short labels. Only the additional `page_content` grant allows direct body text (up to 6,000 characters per observation). This grant adds no tools. Use `intra_request_read` for a reviewed one-time read.

Each `tools/list` request checks the current pairing with the desktop host. If the host is offline, too old to report capabilities, or the pairing has been revoked, discovery shows only the five read-only tools. Every tool call still requires a valid pairing. Refresh the tool list in your IDE after changing permissions.

Deliberately excludes `list_tabs`, `open_tab`, `eval`, and raw Chrome CDP access.

## Usage

Requires Node.js `>= 22.0.0` and a running Intra desktop runtime.

```bash
# Pair Claude Code (writes ~/.claude.json with mode 0600)
intra-mcp pair --target claude

# Pair Cursor (writes ~/.cursor/mcp.json with mode 0600)
intra-mcp pair --target cursor

# Print CLI help
intra-mcp help

# Start stdio MCP server
intra-mcp serve
```

## Observe part of a page

Call `intra_observe_page({ "region": "main" })` to get a baseline. Supported regions are `full` (default), `viewport`, `main`, `dialog` and `form`. Landmarks must be visible and unique. A viewport snapshot can omit text that extends beyond the viewport. Every region respects the same content permissions.

For a follow-up, pass the latest fingerprint on the same assigned tab and region.

```sh
intra-mcp observe --region main
intra-mcp observe --region main --since "$FINGERPRINT"
```

Remove IDs from `delta.removed`, merge returned refs by their page-wide `@N` keys and use the new `stateFingerprint` for all remaining refs. With `page_content`, replace the cached text only when `delta.textChanged` is true. Clear cached data when grants change. Only the latest observation is retained.

On `STALE_OBSERVATION`, discard the baseline and observe again without `sinceFingerprint`. On `REGION_UNAVAILABLE`, check the selected region. On `SOURCE_STATE_CHANGED`, stop for human review. Use a separate full observation for task handoff.

## Build from Source

```bash
pnpm --filter @intra/mcp build
```

Licensed under [Apache-2.0](../../LICENSE).

## Hand off an assigned task

Send `intra_observe_page({ "handoffTask": "verify" })`, then stop issuing actions. Supported values are `investigate`, `verify` and `draft`. The user must confirm an unassigned, action-enabled recipient on the Action task card. Browser actions by the sender invalidate an outstanding offer.

On `HANDOFF_OBSERVE_REQUIRED`, call `intra_observe_page({})` to check the current document. The first successful receipt includes `handoff.workflowId`, `handoff.handoffId`, `handoff.nextTask`, `handoff.stage` and up to six `previousSteps` with only action types and statuses. Use the recipient's fresh refs and fingerprint. Stop on `SOURCE_STATE_CHANGED` and request human review. A transfer never grants extra scopes or transfers a pending read.
