# Intra

[English](README.md) | [简体中文](README.zh-CN.md)

[![License](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node.js-%E2%89%A522.5-339933.svg)](package.json)
[![Offline Eval](https://img.shields.io/badge/Offline%20Eval-10%2F10%20PASS-059669.svg)](#benchmark)
[![CI](https://img.shields.io/github/actions/workflow/status/Jasper-Jiang01/Intra/ci.yml?branch=main&label=CI)](.github/workflows/ci.yml)

**Intra is a browser built for people and AI agents to work together. Coordinate multiple agents, set limits on their access and see every step of the task.**

Give a task to **Chat** inside Intra, or connect **Codex**, **Claude Code** or **Cursor** through **MCP**. Keep the page in view while **Action** shows who did what and how it went. Pause a run, take over the tab or approve a handoff to another agent.

[![Intra on macOS showing Chat, an external MCP agent and a three-role Cherry Studio repair](docs/intra-overview.gif)](https://raw.githubusercontent.com/Jasper-Jiang01/Intra/main/docs/intra-overview.mp4)

**[Watch the 48-second demo](https://raw.githubusercontent.com/Jasper-Jiang01/Intra/main/docs/intra-overview.mp4)** · [Run from source](#run-from-source) · [Connect an external agent](#connect-an-external-agent-through-mcp) · [Permissions](#permissions--data-boundaries)

## Two ways to work

| Where you start | Who decides the next step | Where the result appears |
| --- | --- | --- |
| **Chat** inside Intra | Your configured model proposes actions. Intra checks and runs them in the browser. | Chat returns the answer and sources. Action shows the steps. |
| **MCP** from an external agent | Your agent calls the Intra tools you authorized. Intra needs no model key for this path. | Your agent returns the answer. Action shows the client, grants and operations. |

**Try the task in the video.** Open the [Python tutorial](https://docs.python.org/3/tutorial/index.html) in Intra and start at the top of the page.

> Inspect this page, scroll down once, then tell me the title of chapter 3. Do not click, type or navigate away.

- **00:04 · Chat** — Intra connects to Codex through a temporary local adapter for this recording. The model inspects the page and scrolls 520 pixels. Chat returns *An Informal Introduction to Python* with a source link. You can use a compatible model API directly.
- **00:16 · MCP** — An external Codex session observes the assigned tab, scrolls and observes again. The second observation returns 37 controls and zero characters of body text. The link label alone gives the same answer.

### 00:28 · Three roles work on a real issue

In [Cherry Studio #29699](https://github.com/CherryHQ/cherry-studio/issues/29699), the updater misclassified some network failures as application errors. Intra reproduced the bug in an isolated checkout and coordinated separate Codex sessions for diagnosis, implementation and review. A human took over and requested extra tests. The coding agent revised the patch after review.

**Nine of 50 tests failed before the fix. All 55 passed after the fix and extra regression cases.** Intra saved the patch locally. Nothing was pushed upstream and no pull request was opened.

This developer workflow targets one issue, a pinned revision and a restricted set of edits. It is disabled in regular Chat and packaged builds. [Reproduce the case](docs/issue-repair.md)

## Run from source

Use macOS, a current Node.js 22 patch release and pnpm 10.

```bash
git clone https://github.com/Jasper-Jiang01/Intra.git
cd Intra
pnpm install --frozen-lockfile
pnpm build:mcp
pnpm dev
```

For a first look, try the sample on a new tab. Preview sanitized fields, approve a single read and follow the evidence back to the page. The local exercise needs no API key or external client.

### Connect a model in Chat

1. Open **Settings → Models & API**. Choose a cloud or local model that supports tools. Enter the endpoint, model ID and any required key.
2. Select **Test connection**, then **Save and apply**. The provider receives prompts and page context needed for the task. Start with a public page.
3. Open the target page and send a task in Chat. Check **Action** to follow progress. Handle sign-in, submission, deletion and payment yourself.

## Connect an external agent through MCP

Keep Intra running and open a second terminal in the repository. Run only the command for your client. It requests pairing and updates that client's local configuration.

```bash
node packages/mcp-server/dist/cli.js pair --target claude
node packages/mcp-server/dist/cli.js pair --target cursor
node packages/mcp-server/dist/cli.js pair --target antigravity
```

<details>
<summary><strong>Manual setup for Codex CLI and other stdio clients</strong></summary>

Codex needs a manual configuration step. The command below uses the existing JSON installer to create a separate pairing for Codex. Keep `--config` in the command so it writes to a dedicated file and leaves Cursor’s default configuration alone.

```bash
node packages/mcp-server/dist/cli.js pair --target cursor --label Codex \
  --config "$HOME/.codex/intra.json"
```

Confirm the pairing in Intra. In a local editor, open `~/.codex/intra.json` and use the actual values under `mcpServers.intra` in `~/.codex/config.toml` as shown below. Update an existing entry if one is already present.

```toml
[mcp_servers.intra]
command = "node"
args = ["/absolute/path/to/Intra/packages/mcp-server/dist/cli.js"]

[mcp_servers.intra.env]
INTRA_SOCKET_PATH = "<INTRA_SOCKET_PATH>"
INTRA_AGENT_TOKEN = "<INTRA_AGENT_TOKEN>"
INTRA_AGENT_LABEL = "Codex"
```

The pairing file contains a credential. Restrict access to your user account and keep the file out of chat, source control and uploads. Pair each client separately. For another stdio client, map its own command, arguments and environment variables to its configuration format.

</details>

**Choose permissions.** A new client can request a one-time read by default. To reproduce the scroll in the video, enable browser actions, assign the tutorial tab and leave page content off. Refresh the client's MCP tool list before sending the task. Change or revoke access in **Settings → Tools & access**.

Each external client can control one tab at a time. Each tab can have one external client. Switching focus keeps the assignment in place. Closing the tab, revoking actions or restarting Intra clears it. [Pairing guide](docs/v01-quickstart-3min.md) · [MCP tools](packages/mcp-server/README.md)

## Hand off a task between agents

For example, let one agent investigate a support ticket and prepare a draft. Hand the same tab to a second agent to check the draft against the ticket. You keep the final decision to submit.

1. Enable `browser_actions` for both clients. Assign the working tab to the sender and leave the recipient unassigned.
2. The sender calls `intra_observe_page({ "handoffTask": "verify" })` and stops acting. The other choices are `investigate` and `draft`. A subsequent browser action cancels the offer.
3. Under **Action**, select the recipient on the task card, review its content permissions and click **Confirm transfer**. The sender immediately loses control. The page and draft stay in the original tab.
4. The recipient calls `intra_observe_page({})` and continues with `handoff.nextTask` and fresh control refs. On `SOURCE_STATE_CHANGED`, inspect the tab and account before reassigning.

The session-only handoff carries workflow and transfer IDs, a next step and up to six action types and statuses. Each recipient retains its own scopes. Page text, form values, previous refs and one-time read approvals are excluded.

### Check page controls with two agents

On a signed-in page, choose **Action → Two-agent review → Review**. The inspector proposes a category from control counts. A reviewer uses an independent observation and can request a fresh breakdown of protected controls. Both roles use the configured provider in separate contexts, with at most three model calls. They receive only counts, categories and a validated proposal. The runtime checks the verdict against the current document and rejects changed pages or conflicting conclusions. This review performs no clicks, edits or sign-in actions.

## Permissions & Data Boundaries

These scopes apply to external MCP clients. **Chat sends data to its own configured provider.** That provider may receive relevant page content even when an external client has no page content grant.

<!-- intra:mcp:start -->
| Scope | Access | Tools added | Guardrails |
|---|---|---|---|
| `read_airlock` | Default | `intra_request_read`, `intra_get_status`, `intra_get_result`, `intra_cancel_request`, `intra_locate_evidence` | Review the exact sanitized fields, approve once, consume once and locate live evidence. |
| `browser_actions` | Opt-in | `intra_observe_page`, `intra_navigate`, `intra_click`, `intra_fill`, `intra_scroll` | Assigned HTTP(S) tab only. Actions run in an isolated world. Password, secret, submit, delete and payment controls stay locked for humans. |
| `page_content` | Additional opt-in | None | Enables body text in `intra_observe_page` on the assigned tab. Without it, `visibleText` is empty. |
<!-- intra:mcp:end -->

- **One-time reads**　Check the sanitized preview, select fields and approve one delivery. Intra clears its pending copy after collection. Use the evidence ID to revisit the source. A change of record or tenant requires fresh approval.
- **Browser actions**　Control labels can contain business data. Enabling `page_content` allows direct body text in observations of the assigned tab without a preview for each read. Grant it only where needed.
- **Audit and privacy**　Activity records identify the actor, action, outcome and counts. SQLite snapshots and audit logs exclude raw page bodies, stack traces, form values and pairing tokens. MCP does not expose global tab enumeration, arbitrary script execution or raw CDP.

A local process with access to your client configuration can still obtain credentials. Check how your provider and external agents handle data they receive. [Permissions](docs/security-and-permissions.md) · [Known limitations](docs/v01-known-limitations.md) · [Security policy](SECURITY.md)

## Technical Architecture

Chat and external MCP clients share the browser runtime. The desktop manages tabs, isolated sessions and human takeover. The runtime checks identity, permissions and page state. The browser engine acts in an Isolated World. Sensitive reads stop when the source cannot be verified.

[Architecture](docs/architecture.md) · [Core contracts](docs/contracts.md) · [Browser engine](packages/browser-engine/) · [Runtime](packages/runtime/) · [Model adapters](packages/models/)

<details>
<summary>Explore the repository</summary>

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

</details>

## Benchmark

**10/10 offline scenarios passed** across five adversarial tests and five capability tests. Reproduce the run with `pnpm eval:harness`. These results cover fixed fixtures. Enterprise sign-in and production sites need separate validation in their own environments.

<details>
<summary>See all ten offline scenarios</summary>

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

</details>

## SDK & Contributing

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

You can also run these exercises without a desktop window.

```bash
pnpm demo:triage   # Dual-client (Claude Code + Cursor) pairing, scrubbing & single-use burn drill
pnpm demo:client   # Multi-page @intra/sdk deterministic extraction & 0-LLM recalculation drill
```

### Local verification

```bash
pnpm typecheck && pnpm test && pnpm verify:security && pnpm eval:harness && pnpm build
pnpm test:e2e:electron
```

Additional checks depend on your environment.

| Command | Coverage |
| --- | --- |
| `pnpm test:e2e:live` | Public websites, actions, approvals, handoff and stale grants |
| `pnpm test:e2e:sso` | Local OIDC server and private test site |
| `pnpm test:e2e:models` | Configured HTTPS model provider, which may incur charges |
| `pnpm test:e2e:issue` | [Cherry Studio development setup](docs/issue-repair.md), using your Codex account quota |

The earlier [local PR draft demo](https://raw.githubusercontent.com/Jasper-Jiang01/Intra/main/docs/demo-cherry-studio-29986.mp4) used a recording extension. The [multi-agent takeover exercise](docs/demo-multi-agent.mp4) follows a script. Replay it with `INTRA_AUTO_DEMO=multi-agent pnpm dev`.

[Contributing](CONTRIBUTING.md) · [Roadmap](docs/open-source-roadmap.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Changelog](CHANGELOG.md) · [Notice](NOTICE)

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
