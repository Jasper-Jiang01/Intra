# Intra

[English](README.md) | [简体中文](README.zh-CN.md)

> **`v0.1.0-alpha` · 开发者早期预览版（Experimental Developer Preview）**
>
> **让编程 Agent（Claude Code / Cursor / Codex）看见排障所需的最小证据，把私有数据交付范围留给开发者决定。**

![Intra 两阶段单次脱敏快照架构演示](docs/hero-demo.svg)

---

## 为什么做 Intra？

平时用 Claude Code 或 Cursor 排查线上/内网故障时，想把内部监控台或自研后台里的报错喂给 Agent，现有方式总让人心里发毛：

| 常见做法 | 实际发生了什么 | 核心痛点 |
|---|---|---|
| **裸开 Chrome CDP / 整页抓取类 MCP** | 把所有打开的标签页、整页 DOM 或全文直接暴露给 Agent | 爆炸半径极大：页面里的 `Authorization: Bearer ...`、`Cookie`、客户邮箱手机号乃至旁边打开的后台只差一次 Prompt Injection 就会被吸进云端上下文 |
| **无头浏览器（Headless Playwright）** | 新起一个空白隔离浏览器 | 直接卡在公司 SSO / 动态口令（2FA）登录墙外 |
| **纯手工复制粘贴** | 手动复制堆栈 → 肉眼删 Token 和客户信息 → 补版本号 → 贴回终端 | 高频排障时繁琐易漏（删少了泄密，删多了还得回后台重翻），且结论无法回跳核对来源 |
| **Intra（两阶段单次脱敏快照）** | 在独立会话登录一次 → **本地提取并完整展开已脱敏字段预览** → 点 **「仅允许本次」** | Agent **只拿到你亲眼核对过的那几个脱敏字段 + 本地证据编号 `E1`**；读取 1 次后内存快照立即自毁，磁盘 SQLite **零原始正文落盘** |

---

## 核心交互：发出任何一个字节前，你都能完整看清

Intra 平时可常驻 macOS 菜单栏，收到已配对客户端（如 Claude Code）的排障读取请求时自动弹出**默认全展开审批卡**：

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

* **既支持结构化报错页模板，也支持任意网页鼠标划选**：未适配预设模板的自研后台/Grafana/云控制台默认阻断整页盲抓；你只需**在网页里用鼠标划选报错片段**，Intra 就会自动剥离选区中混入的 Token/Cookie/邮箱/手机号，生成完整预览供单次批准交付。
* **Intra 内无需配置任何大模型 API Key**：全程本地确定性提取与清洗，推理工作留给你自己的 Claude Code 或 Cursor。

---

## 3 分钟快速上手（macOS）

环境要求：**macOS**、**Node.js `>= 22.5`**（使用内置 `node:sqlite`）、**`pnpm >= 10`**。

```bash
# 1. 克隆并安装依赖
git clone https://github.com/Jasper-Jiang01/intra.git
cd intra
pnpm install

# 2. 启动 Intra 桌面与菜单栏控制端
pnpm dev
```

打开第二个终端，向 Intra 发起交互式客户端配对（在 Intra 弹出的卡片中点击 **「确认配对」** 即可自动写入 MCP 配置）：

```bash
# 配对并写入 Claude Code (~/.claude.json)
pnpm mcp:pair

# 或配对并写入 Cursor (~/.cursor/mcp.json)
node --experimental-strip-types packages/mcp-server/src/cli.ts pair --target cursor
```

### 免登录 1 分钟内置靶场体验
1. 点击 Intra 右上角 **`MCP 管控`** → 点击 **`1. 打开模拟内部报错后台`**（打开内置脱敏样本 `ISSUE-48291`，页面内埋有假 `Bearer` Token、`Cookie`、`sk_test_` 密钥、未提交草稿框与隐藏 Prompt Injection 陷阱）。
2. 在 Claude Code / Cursor 中提问（或直接点面板里的 **`2. 模拟 Claude Code 请求读取单条报错`**）：
   > “调用 Intra 读取我当前选定的报错记录，结合本地代码定位最可能触发该异常的调用路径。”
3. 在 Intra 右侧核对已脱敏字段（可点 **`调整字段`** 取消勾选任意字段），点击 **`仅允许本次`** 完成单次交付。

你也可以直接在终端运行双客户端（`Claude Code` + `Cursor`）全链路无头排障演练：

```bash
pnpm demo:triage
```

---

## 安全红线与自动化门禁（`T01–T20`）

每次构建均运行 8 个测试集共 34 项契约与安全攻防测试（`pnpm test && pnpm verify:security`）：

* **`T13` 显式客户端配对与防冒领**：拒绝本地进程自报 `principal.id`；配对凭据经 macOS 系统钥匙串（`safeStorage`）加密保存，严防跨客户端凭 `requestId` 冒领结果。
* **`T14` 隐藏未授权标签页**：仅暴露 5 个只读单次 MCP 工具（`intra_request_read`、`intra_get_status`、`intra_get_result`、`intra_cancel_request`、`intra_locate_evidence`），外部 Agent 无法枚举打开了哪些标签页，也无法驱动浏览器打开外部链接。
* **`T15` SPA 同页切记录/切租户即时失效**：即使 URL 不变，在页面抽屉切换记录（如 `E-1842` → `E-1843`）或切换租户时，旧预览与旧证据锚点立即作废。
* **`T16` 所见即所发与二次值级清洗**：MCP 实际拿到的 JSON 与审批窗预览逐字段 100% 一致；自动剥离 `Authorization`、`Cookie`、`X-API-Key`、JWT、URL 敏感参数、邮箱、手机号与支付/密码原始请求体。
* **`T17–T19` 提示注入隔离、取消竞态与读完即焚**：网页内暗藏诱导指令无法扩权；快照一经 `intra_get_result` 读取一次即从内存彻底销毁，二次调用立即拒绝。
* **`T20` 磁盘零正文残留**：直接扫描 SQLite 数据库与 WAL 二进制文件，验证零报错正文、零堆栈文本、零密钥落盘。

---

## 明确的 Non-Goals（Intra 坚决不做）

为保持最小攻击面与清晰定位，Intra **不是日常主力浏览器的替代品**：
* 不做书签/历史云同步、密码自动填充管家或 Chrome 扩展商店；
* 不开放裸 CDP 调试端口、任意 `executeJavaScript` 工具或无人值守的后台自动表单提交。

---

## 文档导航

* [3 分钟盲测接入指南](docs/v01-quickstart-3min.md)
* [已知限制与安全责任边界](docs/v01-known-limitations.md)
* [系统分层架构](docs/architecture.md)
* [核心技术契约与 MCP 协议](docs/contracts.md)
* [安全策略与漏洞私密上报](SECURITY.md) · [贡献指南](CONTRIBUTING.md)

## 许可证

基于 [Apache License, Version 2.0](LICENSE) 开源。
