# @intra/mcp

Zero-dependency stdio Model Context Protocol (MCP) server for **Intra** — the zero-trust browser runtime and access control plane for AI agents.

## Capabilities

- **Default `read_airlock` scope (5 read-only tools)**:
  - `intra_request_read`
  - `intra_get_status`
  - `intra_get_result` (single-use consume-and-burn)
  - `intra_cancel_request`
  - `intra_locate_evidence`
- **Opt-in `browser_actions` scope (5 controlled tools)**:
  - `intra_observe_page`
  - `intra_navigate` (`http://` and `https://` only for external agents; `file://` blocked)
  - `intra_click`
  - `intra_fill`
  - `intra_scroll`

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

## Build from Source

```bash
pnpm --filter @intra/mcp build
```

Licensed under [Apache-2.0](../../LICENSE).
