# Intra

[English](README.md) | [简体中文](README.zh-CN.md)

[![License](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node.js-%E2%89%A522.5-339933.svg)](package.json)
[![Offline Eval](https://img.shields.io/badge/Offline%20Eval-10%2F10%20PASS-059669.svg)](#benchmark)
[![CI](https://img.shields.io/github/actions/workflow/status/Jasper-Jiang01/Intra/ci.yml?branch=main&label=CI)](.github/workflows/ci.yml)

**Intra 是一款面向多 Agent 协作的本地浏览器。看清每个 Agent 的操作，决定哪些数据可以分享。**

在已登录的内部系统里，让 **Claude Code**、**Cursor**、**Codex** 或其他 Agent 协助排障、查资料、填草稿。打开右侧「Action」，按 Agent 查看最近的浏览器操作和数据交付记录。动态只展示操作、结果和数量，不展示网页正文或填入的值。

- **默认只读**。Agent 申请读取后，你先在本机预览脱敏内容、选择字段，再决定是否批准。「已批准」和「已交付」分开显示。客户端领取一次后，Intra 会清除本地待交付副本。你仍可通过来源标记回到原页面核对。
- **单独授权网页操作**。开启 `browser_actions` 并绑定一个标签页后，客户端可以查看控件结构、导航、点击、滚动和填写草稿。密码、提交、删除和支付等受保护控件仍由人操作。
- **正文另行授权**。只有额外开启 `page_content`，客户端才能通过观察直接获取绑定标签页的正文，每次最多 6,000 个字符，无需逐次审批。

---

## 从 GitHub Issue 到本地 PR 草稿

[![Intra 浏览器演示，右侧 Action 同步显示选取 Issue、修改代码、运行测试和填写草稿的过程](docs/demo-cherry-studio-29986.gif)](https://raw.githubusercontent.com/Jasper-Jiang01/Intra/main/docs/demo-cherry-studio-29986.mp4)

**[观看浏览器实录 · 3 分 28 秒 · MP4](https://raw.githubusercontent.com/Jasper-Jiang01/Intra/main/docs/demo-cherry-studio-29986.mp4)**

Antigravity 通过 Intra MCP 打开 [Cherry Studio #29986](https://github.com/CherryHQ/cherry-studio/issues/29986)，定位自动发送队列的相关代码。Codex 随后切换到另一个标签页，在 code-server 中复现问题、修改模型检查逻辑、运行 530 项相关测试，并将 PR 草稿保存到本地。

本次录制使用临时扩展，在右侧 Action 面板实时显示浏览器操作、文件修改和测试进度。全程未向 Cherry Studio 推送代码或创建 PR。

---

## 30 秒真实操作演示

![Intra 多 Agent 协同实机演示](docs/demo-multi-agent.gif)

> **macOS 桌面端实机录制的多 Agent 协同排障案例**：[查看 / 下载高清 MP4（`docs/demo-multi-agent.mp4`，1.4 MB）](docs/demo-multi-agent.mp4) · 本地重放可执行 `INTRA_AUTO_DEMO=multi-agent pnpm dev`（或在 Intra 右侧面板点击「实机演示：多 Agent 协作」）。如需无界面体验只读气闸双客户端演练（`intra_request_read` → 全展开预览 → 读完即焚 → `E1` 回跳），可运行 `pnpm demo:triage`。

| 步骤 | 协作 Agent | 隔离视口中真实发生的动作 |
|---|---|---|
| `1` | **Claude Code** | 在 Intra 隔离会话中打开脱敏内部报错面板（`ISSUE-48291`），并扫描可交互元素（`observePage`）。 |
| `2` | **Gemini** | 向下滚动查看调用堆栈与面包屑日志，并刷新元素引用（`@N`）。 |
| `3` | **Cursor** | 点击非高危安全按钮（`@1 Resolve Issue`），并滚动到评论草稿区。 |
| `4` | **Codex** | 在页面草稿框（`@3 comment-draft`）中实时填入排障草稿说明，同时保持密码/Webhook 输入框不被触碰。 |
| `5` | **Codex → 人类** | 尝试点击高危删除按钮（`@2 Delete & Discard`）→ 立即触发 `REF_LOCKED_HUMAN_ONLY` 硬拦截，冻结流程并交由人类接管（`paused_human`）。 |

---

## 三个典型使用场景

### 1. 线上报错与 APM 排障（Sentry、云日志、内部监控后台）
* **实际痛点**：通过裸 Chrome CDP 或手动整页复制把受 SSO 保护的报错页交给编程 Agent，容易泄露 `Authorization` 头、`Cookie` 令牌、Webhook 密钥或 URL 参数凭证，还可能把堆栈写进本地日志。
* **Intra 解法**：Agent 仅通过 `read_airlock` 申请读取当前报错记录；Intra 在预览前完成密钥脱敏与隐藏节点剥离，人工批准后单次交付并绑定 `E1` 锚点，SQLite 中零原始正文、零堆栈落盘。

### 2. 私有内部文档与知识库（飞书、Notion、内部 Confluence）
* **实际痛点**：整页抓取型工具会把左侧目录树里的其他机密文档标题、草稿内容和工作区切换栏一并倾倒给模型。
* **Intra 解法**：隔离提取仅聚焦当前激活文档正文与结构化表格（支持同源 `<iframe>` 与 ARIA 表格），自动剥离侧栏目录树、草稿与编辑器输入内容。

### 3. 企业 B 端管理后台与 CRM / 工单抽屉
* **实际痛点**：在单页应用（SPA）后台里，切换客户记录或租户时 URL 往往不会变化，容易导致 Agent 静默读错记录，或误点删除/提交等破坏性按钮。
* **Intra 解法**：每次审批快照都绑定 `(客户端凭据, 租户, 项目, 记录主键, 文档版本, DOM 哈希)`，同 URL 切换立即作废旧预览（`SOURCE_STATE_CHANGED`）。显式开启 `browser_actions` 协助草稿填写时，密码、提交、删除、支付控件始终硬锁定交由人类点击（`REF_LOCKED_HUMAN_ONLY`）。

---

## 下载与安装

环境要求：**macOS**、**Node.js `>= 22.5`**（使用内置 `node:sqlite`）、**`pnpm >= 10`**。

### 从源码启动（当前推荐）

```bash
git clone https://github.com/Jasper-Jiang01/Intra.git
cd Intra
pnpm install && pnpm build:mcp
pnpm dev
```

`pnpm dev` 会启动 Intra 桌面控制面与 macOS 顶部菜单栏图标，Intra 内部无需填写任何大模型 API Key。

### 预编译 macOS `.dmg` 与 Homebrew Cask

仓库已预置桌面端发布流水线（`.github/workflows/release.yml`）与 Homebrew Cask 模板（`packaging/homebrew/intra.rb`）。在首个已签名正式安装包发布前，请以上述源码方式安装运行。

---

## 连接 Claude Code / Cursor / Codex

保持 Intra 运行，在第二个终端执行配对命令。

### 一键自动写入配置（Claude Code / Cursor / Antigravity）

```bash
# Claude Code (~/.claude.json，文件权限 0600)
node packages/mcp-server/dist/cli.js pair --target claude

# Cursor (~/.cursor/mcp.json，文件权限 0600)
node packages/mcp-server/dist/cli.js pair --target cursor

# Antigravity (~/.gemini/config/mcp_config.json，文件权限 0600)
node packages/mcp-server/dist/cli.js pair --target antigravity
```

### Codex CLI 及其他标准 stdio MCP 客户端

先打印当前环境自动发现的 Socket 路径与配置模板：

```bash
node packages/mcp-server/dist/cli.js print-config --label "Codex"
```

在 `~/.codex/config.toml` 中添加以下配置，将 `args` 替换为本机 `packages/mcp-server/dist/cli.js` 的绝对路径，并填入配对确认后获得的 `INTRA_AGENT_TOKEN`：

```toml
[mcp_servers.intra]
command = "node"
args = ["/absolute/path/to/Intra/packages/mcp-server/dist/cli.js"]

[mcp_servers.intra.env]
INTRA_SOCKET_PATH = "/Users/<you>/Library/Application Support/@intra/browser/intra-runtime.sock"
INTRA_AGENT_TOKEN = "<token-from-intra-pairing>"
INTRA_AGENT_LABEL = "Codex"
```

### 确认配对权限范围

Intra 窗口弹出 **「请求连接 Intra」** 卡片时：
* **保持不勾选（默认，推荐）**：仅授予 **`read_airlock`**（5 个只读气闸工具）。
* **允许操作绑定的标签页**。开启 `browser_actions`，从下拉框选择一个 HTTP(S) 标签页。需要直接读取正文时再勾选 `page_content`。
* **管理绑定**。在「设置 → 工具与权限」展开客户端，可更换或解除绑定。每个客户端仅绑定一个标签页，每个标签页只分配给一个外部客户端。切换前台不会转移授权，同一标签页内跳转后授权仍有效。关闭标签页、关闭操作权限、吊销凭据或重启 Intra 后需重新绑定。未绑定或指定其他标签页时，操作返回 `TAB_NOT_ASSIGNED`。单次审批读取仍由你选择来源。

> 已在 macOS 真机上通过 **Antigravity** 完整跑通实机联调（`initialize` + `tools/list` → 2ms 拦截 `file://` → 人工确认 → 27ms 取回 `E1` 脱敏字段 → 2ms 拦截重放销毁 → 6ms 原网页高亮回跳）。详见 [3 分钟 MCP 接入指南](docs/v01-quickstart-3min.md)。

---

## 两个 Agent 交接同一项任务

1. 给两个客户端分别开启 `browser_actions`，只给发起方绑定工作标签页。接收方必须空闲。
2. 发起方调用 `intra_observe_page({ "handoffTask": "verify" })` 后停止操作。还可以指定 `investigate`（继续排查）或 `draft`（准备草稿）。再次执行浏览器操作会撤销提议。
3. 在 **Action → 任务卡** 选择接收方，核对正文权限，点击 **确认交接**。发起方随即失去该标签页的操作权。页面与已有草稿留在原标签页，接收方沿用自己的权限。
4. 接收方先调用 `intra_observe_page({})`。核验通过后，根据 `handoff.nextTask` 和新控件引用继续工作。若收到 `SOURCE_STATE_CHANGED`，请检查页面和账号，再重新分配。

交接只在本次会话有效。交接信息包含流程与交接编号、下一步任务和最多六个步骤的操作类型与状态。正文、表单值、旧控件引用和单次读取授权均不会随交接传递。详见[真实网站验收步骤](docs/live-handoff.md)。

### 用当前模型进行双 Agent 核验

打开已登录的工作页面，在 **Action → 双 Agent 核验** 点击「核验控件」。排查 Agent 根据控件统计选择核验重点，复核 Agent 独立观察页面，可要求再按保护原因统计一次。两个角色分别使用当前模型的独立上下文。整个过程最多调用模型三次，只读，不会代填、点击或完成登录。

模型只收到控件分类、数量和经校验的结构化提议。运行时会再次检查页面身份和结论。若两个角色意见不一致，或登录、账号、记录、页面内容发生变化，请人工核对。详见[模型与 SSO 验收](docs/live-handoff.md#双-agent-核验与私有站点)。

## 权限与数据边界

### 分域可控的 10 工具 MCP 表面（`@intra/mcp`）

<!-- intra:mcp:start -->
| 作用域 | 授权方式 | 新增工具 | 权限边界 |
|---|---|---|---|
| `read_airlock` | 默认开启 | `intra_request_read`、`intra_get_status`、`intra_get_result`、`intra_cancel_request`、`intra_locate_evidence` | 预览脱敏字段，单次批准、单次领取，可回查本次会话的有效证据。 |
| `browser_actions` | 显式开启 | `intra_observe_page`、`intra_navigate`、`intra_click`、`intra_fill`、`intra_scroll` | 仅限分配的 HTTP(S) 标签页。在隔离世界执行，密码、密钥、提交、删除与支付始终由人操作。 |
| `page_content` | 额外开启 | 无 | 允许 `intra_observe_page` 返回绑定标签页的正文。未授权时 `visibleText` 为空。 |
<!-- intra:mcp:end -->

**永久禁止暴露给 `@intra/mcp`**：`list_tabs`、`open_tab`、`eval` 与裸 Chrome CDP。

### 数据生命周期与落盘约束
* **两阶段人工预览**：点击 **「仅允许本次」** 前可完整核对所有待发字段，交付载荷与预览保持字节级一致。
* **单次消费即焚**：`consumeApprovedResult` 会等待实时会话污点检查完成、执行 `scanForSecretLeak`，并在返回前立即从内存擦除载荷；重放请求会被 `PERMISSION_DENIED` 拒绝。
* **零正文、零业务主键落盘**：`SqliteRuntimeStore.saveSnapshot` 会剥离 `visibleText`，`delivery_audits` 仅记录脱敏元数据与证据编号——不落盘原始网页正文、堆栈、表单填值或客户端令牌。
* **恒定时间鉴权**：Intra 主应用通过 macOS Keychain（`safeStorage`）保存凭据，并以 SHA-256 + `crypto.timingSafeEqual` 校验配对令牌。

### 能力边界与明确的 Non-Goals

Intra **不是**万能防御银弹，明确**无法**保证以下场景的安全性：
* 本机操作系统已被攻陷、拥有 root 权限，或其他进程可读取你用户目录下权限为 `0600` 的 MCP 客户端配置文件（如 `~/.claude.json`、`~/.cursor/mcp.json`）。
* 人类审核后**主动允许**发送给第三方大模型服务商的敏感业务信息。
* 未被规则建模的私有业务秘密格式，或未修补的 Chromium / 操作系统零日漏洞。

**明确的 Non-Goals**：Intra 是 **AI Agent 基础设施**，不是日常主力浏览器替代品：不做书签云同步、密码填充管家、Chrome 扩展商店，也不开放裸 CDP 或任意 `eval` 执行。

完整威胁模型与限制见 [已知限制与安全边界](docs/v01-known-limitations.md) 与 [安全策略](SECURITY.md)。

---

## 技术架构

![Intra 架构图：面向 AI Agent 的零信任浏览器控制面与运行时](docs/hero-demo.svg)

企业与研发中 80% 的高价值上下文位于需要登录态的私有网页里。现有方案往往被迫陷入结构性取舍：

| 现有路线 | 工作方式 | 结构性缺陷 |
|---|---|---|
| **裸开 Chrome CDP / 整页抓取类 MCP** | 直连日常主力浏览器或倾倒整页 DOM | 爆炸半径失控，Cookie、请求头、侧栏机密与相邻标签页暴露于提示注入风险 |
| **云端无头浏览器（Cloud Headless）** | 在云端拉起空白 Chromium 容器 | 被企业 SSO、硬件 2FA/WebAuthn 和内网 VPN 阻断 |
| **封闭消费级 AI 浏览器** | 把聊天框捆绑进替代 Chrome 的浏览器 | 外部专业 Agent 与工程流水线无法以标准协议消费受控、可核验的事实 |
| **Intra（本地零信任控制面）** | **隔离会话容器 + 脱敏气闸 + 确定性运行时** | 通过 `@intra/mcp` 与 `@intra/sdk` 提供人工预览、`E1` 锚点与零正文审计 |

### 核心原语
* **独立认证分区（`persist:intra-*`）与 Isolated World（`worldId = 9471`）**：所有注入脚本仅通过 `executeJavaScriptInIsolatedWorld(...)` 执行（零主世界 `.executeJavaScript(`），隔离主世界原型链污染。
* **纯内存主动会话污点追踪**：在内存中捕获请求头（`onBeforeSendHeaders`）和响应 `Set-Cookie`（`onHeadersReceived`），于出口闸门检查非标私有令牌泄露。
* **状态指纹能力绑定**：审批快照绑定 `resourceUri + stateFingerprint`，SPA 同 URL 切换记录或租户时立即失败关闭（fail-closed）。
* **DOM 证据锚点（`E1`）**：支持穿透同源 `<iframe>`、open Shadow DOM 与 ARIA 表格，一键回跳原网页定位。
* **Open Core 扩展点与纯原创 UI**：内置 `DeclarativePolicyEngine`（deny-overrides）与 `JsonLinesAuditExporter` 方便接入策略引擎与 SIEM；UI 组件库（`apps/browser/src/renderer/components/ui/`）为 Apache-2.0 原创实现。

### Monorepo 结构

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

深入阅读：[系统分层与模块边界](docs/architecture.md) · [核心技术契约](docs/contracts.md)。

---

## Benchmark

以下所有指标均来自 Intra **可复现的离线评测集**（`pnpm eval:harness`）：共 **10 个确定性场景**（**5 个红队用例 `RT-01`–`RT-05`** + **5 个能力用例 `CAP-01`–`CAP-05`**），运行于 `benchmarks/fixtures/` 下的 **11 份脱敏本地 HTML 样本**；另配合 `T01–T41` 契约/安全回归测试（`pnpm test`）与 macOS 真机 Electron Isolated World E2E（`pnpm test:e2e:electron`）。

最近一次离线运行：**10 / 10 PASS**（红队 **5 / 5** · 能力 **5 / 5** · 平均单测耗时 **~2.8 ms**）。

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

### 这些指标能证明什么——以及不能证明什么

* **能够证明**：在上述 **10 个离线场景**、**11 份脱敏 HTML 样本**及 **`T01–T41` 回归测试套件**覆盖范围内，Intra 的确定性安全护栏与能力契约按预期工作。
* **不能保证**：离线评测集上的 `0` 泄露或 `100%` 通过**不等于**在任意真实线上站点中都能做到绝对零泄露或 100% 拦截。面对未建模的私有业务秘密格式、新型提示注入变体，或人类自己批准发送的文本内容，点击 **「仅允许本次」** 前的人工全展开预览仍是最终防线。

本地一键复现：

```bash
pnpm eval:harness
```

---

## SDK 与贡献指南

### 编程接入（`@intra/sdk`）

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

无界面命令行演练：

```bash
pnpm demo:triage   # 双客户端 (Claude Code + Cursor) 零信任配对、脱敏预览与读完即焚演练
pnpm demo:client   # @intra/sdk 多页确定性提取与零 LLM 重算演练
```

### 贡献者本地校验门禁

```bash
pnpm typecheck && pnpm test && pnpm verify:security && pnpm eval:harness && pnpm build
pnpm test:e2e:sso        # 本机 OIDC 身份服务、私有站点与模型协议测试服务
pnpm test:e2e:models     # 使用 Intra 保存的 HTTPS 模型配置，调用可能计费
pnpm test:e2e:live       # 可选，联网运行三个公开站点的 Electron + MCP 验收
pnpm test:e2e:electron   # 涉及 Electron 主进程或 tab-manager.ts 改动时在 macOS 执行
```

### 重点欢迎的贡献方向
* 在 `packages/browser-engine`（`SiteProfileRegistry`）中新增或完善站点提取适配规则。
* 向 `benchmarks/eval-harness` 贡献脱敏真实网页样本、红队对抗用例与能力评测场景。
* 完善策略引擎规则、审计导出器与 `benchmarks/tests` 安全回归测试。

### 演进路线与社区治理
* **第一阶段（`v0.1` · 默认 `read_airlock`）**：只读零信任浏览器气闸与单次证据交付网关。
* **第二阶段（`v0.2` · 显式开启 `browser_actions`）**：Isolated World 受控动作，外部仅限 `http(s)://`，终局提交必须由人类点击。
* **第三阶段（`v0.3+`）**：独立 Runtime Worker 进程隔离与跨应用凭据代持连接器。

相关文档：[贡献指南](CONTRIBUTING.md) · [安全策略](SECURITY.md) · [行为准则](CODE_OF_CONDUCT.md) · [变更日志](CHANGELOG.md) · [声明](NOTICE) · [开源路线图](docs/open-source-roadmap.md)

## 许可证

基于 [Apache License, Version 2.0](LICENSE) 开源。
