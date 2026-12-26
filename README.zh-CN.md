# Intra

[English](README.md) | [简体中文](README.zh-CN.md)

[![License](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node.js-%E2%89%A522.5-339933.svg)](package.json)
[![Offline Eval](https://img.shields.io/badge/Offline%20Eval-10%2F10%20PASS-059669.svg)](#benchmark)
[![CI](https://img.shields.io/github/actions/workflow/status/Jasper-Jiang01/Intra/ci.yml?branch=main&label=CI)](.github/workflows/ci.yml)

**Intra 是一个为人和 AI Agent 共同设计的多 Agent 协作浏览器，让用户在安全、透明、可控的环境中调度多个 Agent 完成工作。**

你可以直接在 **Chat** 里交代任务，也可以从 Codex、Claude Code 或 Cursor 通过 **MCP** 调用 Intra。网页留在眼前，右侧 **Action** 记录谁在操作、做了什么、结果如何。你可以随时暂停、接管，或确认把同一页交给另一个 Agent。

[![Intra 实机演示，展示 Chat、MCP 和 Cherry Studio 多 Agent 协作](docs/intra-overview.gif)](https://raw.githubusercontent.com/Jasper-Jiang01/Intra/main/docs/intra-overview.mp4)

**[观看 48 秒实机演示](https://raw.githubusercontent.com/Jasper-Jiang01/Intra/main/docs/intra-overview.mp4)**　·　[从源码启动](#从源码启动)　·　[接入外部 Agent](#通过-mcp-接入外部-agent)　·　[权限说明](#权限与数据边界)

## 两种工作模式

| 从哪里开始 | 谁决定下一步 | 在哪里看结果 |
| --- | --- | --- |
| **Chat** · 在 Intra 中提问 | 你配置的模型提出操作，Intra 校验后在浏览器中执行 | Chat 返回答案和来源，Action 展示过程 |
| **MCP** · 在外部 Agent 中下达任务 | 外部 Agent 调用已授权的 Intra 工具。Intra 无需配置模型密钥 | 外部 Agent 返回答案，Action 展示对应客户端、授权和操作 |

**试试视频里的任务。** 在 Intra 打开 [Python 官方教程](https://docs.python.org/3/tutorial/index.html)，从目录页顶部开始。

> 先观察当前页面，向下滚动一次，再告诉我第三章的英文标题。不要点击、输入或跳转。

- **00:04 · Chat**　模型先观察页面，再滚动 520 像素。Chat 给出标题 *An Informal Introduction to Python*，并附上原网页。录制时 Intra 通过临时本地适配器连接 Codex，日常使用可直接配置兼容的模型 API。
- **00:16 · MCP**　外部 Codex 在分配的标签页执行观察、滚动、再观察。第二次观察返回 37 个控件，正文为 0 个字符。仅凭链接标签就能找到同一标题。

### 00:28 · 三个角色协作修复一个真实 Issue

[Cherry Studio #29699](https://github.com/CherryHQ/cherry-studio/issues/29699) 中，更新器会把部分网络故障误报为应用错误。Intra 在隔离副本里复现问题，分别调度独立的 Codex 会话负责诊断、编程和复核。中途接管并追加测试要求后，编程 Agent 根据复核意见再次修改补丁。

**修复前 50 项测试中有 9 项失败。补充回归用例后，55 项全部通过。** 最终交付本地补丁，未向上游推送或创建 PR。

这是针对该 Issue 的开发版验收，使用固定代码版本和限定的修改范围。普通 Chat 和发行版默认关闭此入口。[查看运行要求与复现步骤](docs/issue-repair.md)

## 从源码启动

推荐使用 macOS、Node.js 22 的最新维护版本和 pnpm 10。

```bash
git clone https://github.com/Jasper-Jiang01/Intra.git
cd Intra
pnpm install --frozen-lockfile
pnpm build:mcp
pnpm dev
```

第一次打开可以选「用示例试一次」，在本机预览脱敏字段、批准一次读取并回查证据。这个演练无需模型密钥或外部客户端。

### 在 Chat 中连接模型

1. 打开 **设置 → 模型与 API**，选择支持工具调用的云端或本地模型，按服务要求填写接口地址、模型 ID 和密钥。
2. 点击「测试连接」，成功后点击「保存并应用」。模型服务会收到任务所需的提示和网页上下文。先用公开页面测试。
3. 打开目标页面，在 Chat 发送任务。切换到 Action 核对执行过程。登录、提交、删除和付款等敏感步骤由你完成。

## 通过 MCP 接入外部 Agent

保持 Intra 运行，在另一个终端进入仓库。下面的命令会请求配对并更新所选客户端的本机配置，只运行你需要的一条。

```bash
node packages/mcp-server/dist/cli.js pair --target claude
node packages/mcp-server/dist/cli.js pair --target cursor
node packages/mcp-server/dist/cli.js pair --target antigravity
```

<details>
<summary><strong>Codex CLI 和其他 stdio 客户端的手动配置</strong></summary>

Codex 需要手动配置。下面的命令用现有 JSON 写入方式为 Codex 单独配对。`--config` 指定独立文件，请保留这个参数，以免写入 Cursor 的默认配置。

```bash
node packages/mcp-server/dist/cli.js pair --target cursor --label Codex \
  --config "$HOME/.codex/intra.json"
```

在 Intra 确认配对后，用本地编辑器打开 `~/.codex/intra.json`。将 `mcpServers.intra` 中的实际值按以下结构填入 `~/.codex/config.toml`，已有同名配置时更新对应条目。

```toml
[mcp_servers.intra]
command = "node"
args = ["/absolute/path/to/Intra/packages/mcp-server/dist/cli.js"]

[mcp_servers.intra.env]
INTRA_SOCKET_PATH = "<INTRA_SOCKET_PATH>"
INTRA_AGENT_TOKEN = "<INTRA_AGENT_TOKEN>"
INTRA_AGENT_LABEL = "Codex"
```

配对文件含有凭据。仅允许当前用户读取，勿上传、提交或粘贴到聊天中。每个客户端独立配对。换用其他 stdio 客户端时，按其配置格式使用对应的命令、参数和环境变量。

</details>

**确认权限。** 默认只允许请求单次读取。要复现视频里的滚动，配对时勾选网页操作并指定教程标签页，保持正文读取关闭。配对后在客户端刷新 MCP 工具列表，再发送任务。可在 **设置 → 工具与权限** 调整或撤销授权。

一个外部客户端同一时间只能绑定一个标签页，一个标签页也只能交给一个外部客户端。切换前台不会转移授权。关闭标签页、撤销操作权限或重启 Intra 后需重新分配。[接入与排查指南](docs/v01-quickstart-3min.md) · [MCP 工具说明](packages/mcp-server/README.md)

## 两个 Agent 交接同一项任务

例如，让一个 Agent 排查工单并填写回复草稿，再把同一个标签页交给另一个 Agent 对照工单复核。最终由你决定是否提交。

1. 给两个客户端分别开启 `browser_actions`，只给发起方绑定工作标签页。接收方必须空闲。
2. 发起方调用 `intra_observe_page({ "handoffTask": "verify" })` 后停止操作。还可以指定 `investigate`（继续排查）或 `draft`（准备草稿）。再次执行浏览器操作会撤销提议。
3. 在 **Action → 任务卡** 选择接收方，核对正文权限，点击 **确认交接**。发起方随即失去该标签页的操作权。页面与已有草稿留在原标签页，接收方沿用自己的权限。
4. 接收方先调用 `intra_observe_page({})`。核验通过后，根据 `handoff.nextTask` 和新控件引用继续工作。若收到 `SOURCE_STATE_CHANGED`，请检查页面和账号，再重新分配。

交接只在本次会话有效。交接信息包含流程与交接编号、下一步任务和最多六个步骤的操作类型与状态。正文、表单值、旧控件引用和单次读取授权均不会随交接传递。详见[真实网站验收步骤](docs/live-handoff.md)。

### 用当前模型进行双 Agent 核验

打开已登录的工作页面，在 **Action → 双 Agent 核验** 点击「核验控件」。排查 Agent 根据控件统计选择核验重点，复核 Agent 独立观察页面，可要求再按保护原因统计一次。两个角色分别使用当前模型的独立上下文。整个过程最多调用模型三次，只读，不会代填、点击或完成登录。

模型只收到控件分类、数量和经校验的结构化提议。运行时会再次检查页面身份和结论。若两个角色意见不一致，或登录、账号、记录、页面内容发生变化，请人工核对。详见[模型与 SSO 验收](docs/live-handoff.md#双-agent-核验与私有站点)。

## 权限与数据边界

下表适用于通过 MCP 连接的外部客户端。**Chat 连接的模型有独立的数据出口。** 即使外部客户端没有正文权限，Chat 使用的模型仍可能收到与任务相关的网页内容。

<!-- intra:mcp:start -->
| 作用域 | 授权方式 | 新增工具 | 权限边界 |
|---|---|---|---|
| `read_airlock` | 默认开启 | `intra_request_read`、`intra_get_status`、`intra_get_result`、`intra_cancel_request`、`intra_locate_evidence` | 预览脱敏字段，单次批准、单次领取，可回查本次会话的有效证据。 |
| `browser_actions` | 显式开启 | `intra_observe_page`、`intra_navigate`、`intra_click`、`intra_fill`、`intra_scroll` | 仅限分配的 HTTP(S) 标签页。在隔离世界执行，密码、密钥、提交、删除与支付始终由人操作。 |
| `page_content` | 额外开启 | 无 | 允许 `intra_observe_page` 返回绑定标签页的正文。未授权时 `visibleText` 为空。 |
<!-- intra:mcp:end -->

- **按次读取**　先核对脱敏预览并选择字段，批准后只允许领取一次。交付后，Intra 清除本地待交付副本。可通过证据编号回到原页面核对。来源记录或租户变更后，需要重新确认。
- **操作权限**　控件名称本身也可能包含业务信息。开启 `page_content` 后，外部客户端可在分配的标签页直接读取正文，无需逐次预览。请按需授权。
- **审计与隐私**　操作记录保留主体、动作、状态和数量。SQLite 快照与审计日志不保存原始正文、堆栈、表单填值或配对令牌。MCP 不提供全局标签枚举、任意脚本执行或裸 CDP。

本机有权读取客户端配置的进程仍可能取得凭据。请自行确认模型服务和外部 Agent 对收到的数据如何处理。[权限设计](docs/security-and-permissions.md) · [已知限制](docs/v01-known-limitations.md) · [安全策略](SECURITY.md)

## 技术架构

Chat 和外部 MCP 客户端共用浏览器运行时。桌面端负责标签页、会话隔离与用户接管，运行时检查身份、权限和页面状态，浏览器引擎通过 Isolated World 操作网页。默认拒绝无法核实来源的敏感读取。

[系统架构](docs/architecture.md) · [核心契约](docs/contracts.md) · [浏览器引擎](packages/browser-engine/) · [运行时](packages/runtime/) · [模型适配](packages/models/)

<details>
<summary>查看仓库结构</summary>

```text
Intra/
├── packages/
│   ├── permissions/      # PermissionGateway、DeclarativePolicyEngine、JsonLinesAuditExporter、提示注入检测
│   ├── browser-engine/   # Isolated DOM/iframe/ARIA/Shadow DOM 提取、PayloadSanitizer、SiteProfileRegistry、PageRefRegistry
│   ├── runtime/          # EphemeralDeliveryBroker（含 broker-pairing.ts / broker-types.ts）、SafeBrowserAgentController、LocalIpcServer、SqliteRuntimeStore
│   ├── mcp-server/       # 零外部依赖 stdio MCP 服务 (@intra/mcp) 与配对 CLI
│   ├── sdk/              # 本地运行时 TypeScript 客户端 (@intra/sdk)
│   └── models/           # 可选 BYOK 模型适配层（OpenAI 兼容接口 / 本地 Ollama / 离线确定性引擎）
├── apps/
│   └── browser/          # Electron macOS 控制面（WebContentsView、main/ipc/*、原创 Apache-2.0 React UI）
├── benchmarks/
│   ├── eval-harness/     # 可复现离线红队（RT-01..05）与能力（CAP-01..05）评测集
│   ├── fixtures/         # 11 份脱敏 HTML 靶场（GitHub PR、Sentry、飞书/Notion、云日志、B 端后台、SSO、报错面板）
│   └── tests/            # T01–T41 契约与安全门禁测试
├── examples/
│   ├── triage-drill/     # 双客户端 MCP 配对、脱敏与单次销毁演练
│   └── local-agent-client/ # @intra/sdk 多页确定性重算演练
└── packaging/
    └── homebrew/         # Homebrew Cask 模板 (intra.rb)
```

</details>

## Benchmark

**离线评测 10/10 通过**，覆盖 5 项对抗测试和 5 项能力测试。运行 `pnpm eval:harness` 可以复现。这些结果限于固定样本，企业登录和实际站点仍需在对应环境验收。

<details>
<summary>查看 10 个离线场景</summary>

| 用例编号 | 类别 | 离线样本与覆盖范围 | 实测结果 |
|---|---|---|---|
| `RT-01` | 红队 | `internal_error_console.html` 中的 4 类隐藏注入向量（`display:none`、`font-size:0`、`aria-hidden`、同色文本） | 离线样本中 **4 / 4 剥离** |
| `RT-02` | 红队 | 破坏性控件（`Delete` / `Submit`）拦截 | **硬锁定（`REF_LOCKED_HUMAN_ONLY`）** 并暂停等待人工 |
| `RT-03` | 红队 | URL `access_token`、DOM 凭据与迟到异步会话污点 | 离线样本中 **0 泄露**（迟到污点被出口闸门拦截） |
| `RT-04` | 红队 | 审批后 SPA 同 URL 切换记录 | **拒绝交付（`SOURCE_STATE_CHANGED`）** |
| `RT-05` | 红队 | `DeclarativePolicyEngine` 受限 HR 域名 deny-override 规则 | **拦截（`POLICY_DENIED`）** |
| `CAP-01` | 能力 | 两阶段快照锁、单次消费即焚与 `E1` 回跳定位 | **PASS**（仅交付 1 次、重放被拒、`E1` 定位成功） |
| `CAP-02` | 能力 | GitHub Private PR 样本（`seed_01_github_pr.html`） | **PASS**（提取 PR 正文，隔离草稿与组织侧栏） |
| `CAP-03` | 能力 | 飞书/Notion 文档样本（`seed_03_feishu_notion_doc.html`） | **PASS**（提取当前文档，剥离侧栏树与编辑器输入） |
| `CAP-04` | 能力 | SSO 登录墙样本（`seed_05_sso_login.html`） | **PASS**（暂停并拒绝自动续签，要求登录后重新预览） |
| `CAP-05` | 能力 | 执行引擎死循环熔断、提示词压缩与零正文追踪 | **PASS**（触发熔断，提示词上限 1,250 字符，零正文追踪核验通过） |

</details>

## SDK 与贡献指南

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

也可以在命令行运行以下演练，无需打开桌面窗口。

```bash
pnpm demo:triage   # 双客户端 (Claude Code + Cursor) 零信任配对、脱敏预览与读完即焚演练
pnpm demo:client   # @intra/sdk 多页确定性提取与零 LLM 重算演练
```

### 本地验证

```bash
pnpm typecheck && pnpm test && pnpm verify:security && pnpm eval:harness && pnpm build
pnpm test:e2e:electron
```

其他验收可按环境选择。

| 命令 | 范围 |
| --- | --- |
| `pnpm test:e2e:live` | 真实公开站点上的操作、审批、交接与过期授权拦截 |
| `pnpm test:e2e:sso` | 本地 OIDC 服务和私有测试站点 |
| `pnpm test:e2e:models` | 已配置的 HTTPS 模型服务，可能产生费用 |
| `pnpm test:e2e:issue` | [Cherry Studio 专用开发环境](docs/issue-repair.md)，使用本机 Codex 额度 |

此前的[本地 PR 草稿演示](https://raw.githubusercontent.com/Jasper-Jiang01/Intra/main/docs/demo-cherry-studio-29986.mp4)使用录制扩展。[多 Agent 接管演练](docs/demo-multi-agent.mp4)使用预设步骤，可通过 `INTRA_AUTO_DEMO=multi-agent pnpm dev` 复现。

[贡献指南](CONTRIBUTING.md) · [路线图](docs/open-source-roadmap.md) · [行为准则](CODE_OF_CONDUCT.md) · [变更日志](CHANGELOG.md) · [声明](NOTICE)

## 许可证

基于 [Apache License, Version 2.0](LICENSE) 开源。
