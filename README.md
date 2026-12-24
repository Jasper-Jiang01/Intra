# Intra

[English](README.md) | [简体中文](README.zh-CN.md)

> **`v0.1.0-alpha` · Experimental Developer Preview**
>
> **Give coding agents the exact debugging evidence they need—without exposing raw Chrome CDP, cookies, or full pages.**
>
> 让编程 Agent（Claude Code / Cursor / Codex）看见排障所需的最小证据，把私有数据交付范围留给开发者决定。

![Intra Two-Phase Single-Use Sanitized Snapshot](docs/hero-demo.svg)

---

## Why Intra?

When debugging an issue on an internal dashboard or private APM console, connecting your coding agent to your authenticated browser today forces an uncomfortable trade-off:

| Approach | What Happens | The Catch |
|---|---|---|
| **Raw Chrome CDP / Full-Page Browser MCP** | Exposes open tabs, DOM, or whole-page text to the agent | Blast radius is huge: `Authorization` headers, `Cookie` tokens, customer emails, and other open tabs are one prompt-injection away |
| **Headless Playwright** | Spins up an isolated blank browser | Stuck at company SSO / 2FA login walls |
| **Manual Copy & Paste** | Copy stack trace, manually delete tokens/emails, paste into terminal | Tedious, error-prone (easy to leak a token or delete too much context), and leaves no verifiable source anchor |
| **Intra (Two-Phase Single-Use Snapshot)** | Log in once inside Intra's isolated session → **preview exact scrubbed fields** → click **Allow Once** | Agent receives **only** the approved sanitized snapshot + local evidence ref `E1`. Snapshot burns immediately after 1 read; zero raw body persisted to disk |

---

## How It Works (What You See Before Any Byte Leaves)

Intra stays resident in the macOS menu bar and pops open an **expanded full-content approval card** whenever a paired MCP client requests diagnostic context:

```text
Claude Code 请求读取一条报错记录
已配对客户端 · 本次任务 · 只读一次                 [接管登录]

来源      内部监控 / billing-api / 记录 ISSUE-48291
任务      排查 checkout/confirm 500 TypeError 调用路径

将交给 Claude Code 的全部内容                  [调整字段]
  错误类型    TypeError
  异常信息    Cannot read properties of undefined (reading 'grantId')
  发布版本    billing-api@2.14.3
  接口与状态  POST /api/v3/checkout/confirm | status_code: 500
  堆栈摘要    packages/permissions/src/gateway.ts in PermissionGateway.verify (84:21)
  证据编号    E1

已排除    用户邮箱、手机号、请求头(Authorization/X-API-Key)、Cookie、原始请求体与未保存草稿

[拒绝]                                         [✓ 仅允许本次]
```

- **Works on Preset Dashboards & Any Custom Page**: Automatically extracts structured fields on supported error consoles, or **highlight any snippet with your mouse** on any internal webpage to extract, auto-scrub secrets, preview, and deliver once—never blind whole-page scraping.
- **Zero-LLM Required Inside Intra**: No extra API key configuration needed; your external Claude Code or Cursor does the reasoning.

---

## 3-Minute Quick Start (macOS)

Requirements: **macOS**, **Node.js `>= 22.5`** (uses native `node:sqlite`), **`pnpm >= 10`**.

```bash
# 1. Clone & install
git clone https://github.com/Jasper-Jiang01/intra.git
cd intra
pnpm install

# 2. Launch Intra (runs in window + macOS menu bar)
pnpm dev
```

In a second terminal, pair **Claude Code** or **Cursor** interactively (click **「确认配对」** when Intra prompts you):

```bash
# Pair with Claude Code (~/.claude.json)
pnpm mcp:pair

# Or pair with Cursor (~/.cursor/mcp.json)
node --experimental-strip-types packages/mcp-server/src/cli.ts pair --target cursor
```

### Try It Immediately Without Logging Into Anything
1. In Intra, click **`MCP 管控`** (top-right) → **`1. 打开模拟内部报错后台`** (loads a realistic sanitized APM page `ISSUE-48291` packed with fake `Bearer` tokens, `Cookie` headers, `sk_test_` keys, unsaved textarea drafts, and hidden prompt-injection traps).
2. Ask Claude Code / Cursor (or click **`2. 模拟 Claude Code 请求读取单条报错`**):
   > *"Call Intra to read the current error record and trace the root cause in our local codebase."*
3. Review the scrubbed fields in Intra, optionally click **`调整字段`** to uncheck fields, and click **`仅允许本次`**.

You can also run the automated headless dual-client (`Claude Code` + `Cursor`) triage drill directly in your terminal:

```bash
pnpm demo:triage
```

---

## Security Redlines (`T01–T20` Verified in CI)

Every commit runs 30+ automated contract and adversarial security tests (`pnpm test && pnpm verify:security`):

- **`T13` Explicit Client Pairing**: Local processes cannot spoof `principal.id`. Credentials require interactive confirmation, are encrypted via macOS Keychain (`safeStorage`), and block cross-client `requestId` hijacking.
- **`T14` Hidden Unapproved Tabs**: External MCP clients cannot enumerate open tab titles/URLs or trigger external URL navigation (`5` read-only single-use MCP tools only: `intra_request_read`, `intra_get_status`, `intra_get_result`, `intra_cancel_request`, `intra_locate_evidence`).
- **`T15` SPA State & Record Binding**: Switching records/drawers (`E-1842` → `E-1843`) or tenants at the exact same URL immediately invalidates pending previews and marks old evidence anchors stale.
- **`T16` What-You-See-Is-What-You-Send & Second-Pass Scrubbing**: Preview payload matches MCP output byte-for-byte; `Authorization`, `Cookie`, `X-API-Key`, JWTs, URL tokens, emails, phone numbers, and raw card/password JSON bodies are stripped automatically.
- **`T17–T19` Prompt Injection Isolation, Race Cancellation & Single-Use Burn**: Untrusted web instructions cannot escalate privileges; approved snapshots self-destruct from memory on the first `intra_get_result` read.
- **`T20` Zero-Body Disk Persistence**: Raw SQLite binary scan verifies zero error body text, zero stack traces, and zero tokens are persisted to disk in the v0.1 delivery flow.

> Intra also includes an offline deterministic cross-page evaluation engine (`compare_plans.v1`, `T01–T12`) preserved as a benchmark for evidence locating and zero-LLM rule recalculation (`pnpm demo:client`).

---

## Explicit Non-Goals

To keep the attack surface minimal and auditability high, Intra deliberately **does not** aim to replace your daily browser:
- No bookmark/history cloud sync, password autofill manager, or Chrome extension marketplace.
- No raw CDP exposure, arbitrary `executeJavaScript` MCP tools, or unattended background form submission in v0.1.

---

## Documentation

- [3-Minute Setup Guide](docs/v01-quickstart-3min.md)
- [Known Limitations & Trust Boundaries](docs/v01-known-limitations.md)
- [System Architecture](docs/architecture.md)
- [Technical Contracts & MCP Protocol](docs/contracts.md)
- [Security Policy](SECURITY.md) · [Contributing](CONTRIBUTING.md)

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
