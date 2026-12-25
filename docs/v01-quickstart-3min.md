# Intra 3 分钟快速接入指南（Claude Code / Cursor / Antigravity）

> **适用人群**：日常使用 Claude Code、Cursor 或 Antigravity 排障，需要从企业内部监控/报错后台或私有文档提取受控证据的研发与值班工程师。  
> **试用提醒**：首次验证建议先用内置模拟报错样本走通流程；在真实内部后台使用前，请确认所在团队允许将预览中的脱敏字段发送给当前编程 Agent 所配置的模型。

---

## 第 1 步：构建 CLI、启动 Intra 并完成客户端配对（约 1 分钟）

1. 构建 `@intra/mcp` 并启动 Intra（开发态执行 `pnpm dev`，安装包直接打开 `Intra.app`，右上角菜单栏会出现 `Intra` 常驻图标）：
   ```bash
   pnpm build:mcp
   pnpm dev
   ```
2. 在第二个终端运行对应客户端的一键配对命令：
   * **Claude Code**（写入 `~/.claude.json`，权限 `0600`）：
     ```bash
     node packages/mcp-server/dist/cli.js pair --target claude
     ```
   * **Cursor**（写入 `~/.cursor/mcp.json`，权限 `0600`）：
     ```bash
     node packages/mcp-server/dist/cli.js pair --target cursor
     ```
   * **Antigravity**（写入 `~/.gemini/config/mcp_config.json`，权限 `0600`）：
     ```bash
     node packages/mcp-server/dist/cli.js pair --target antigravity
     ```
3. Intra 窗口会自动弹出 **「请求连接 Intra」** 卡片：
   * **默认只读（推荐）**：直接点击 **「允许连接」**，仅授予 `read_airlock`（5 个只读气闸工具）。
   * **显式开启受控操作**：勾选 **「同时允许受控网页操作 (`browser_actions`)」** 后再点击 **「允许连接」**（外部 Agent 仍被禁止访问 `file://`，密码/提交/删除/支付控件保持硬锁定）。
   * 终端显示 `Paired successfully` 即完成自动配置，Intra 内部无需填写任何大模型 API Key。

---

## 第 2 步：选定一条报错记录或目标网页（约 30 秒）

* **使用内置模拟样本演练**：打开 Intra 设置 → `MCP 接入与安全审计` → 点击 `1. 打开模拟内部报错后台`（将打开脱敏样本 `ISSUE-48291`）。
* **或登录真实内部页面**：在 Intra 地址栏打开内部系统并完成登录，停留在目标详情页。

---

## 第 3 步：在编程 Agent 中发起读取并在本地批准一次（约 1 分钟）

1. 回到 Claude Code、Cursor 或 Antigravity（首次配对后如未识别新 MCP，重启/刷新一次 MCP 连接），发送指令：
   > 请调用 Intra 读取我当前选定的报错记录，结合本地代码找出最值得优先检查的调用路径，区分已知事实与推测。
2. 推荐异步交接模式：Agent 调用 `intra_request_read({ purpose, waitTimeoutMs: 0 })` 后立即拿到 `requestId`，再用 `intra_get_status({ requestId, waitTimeoutMs: 15000 })` 等待审批，避免触发宿主 IDE 超时。
3. Intra 右侧 **「AI 协作」** 栏自动展开**将交给 Agent 的全部字段值**与**已排除的高敏类别**（可按需调整勾选字段）。
4. 核对无误后点击 **「仅允许本次」**：
   * Agent 通过 `intra_get_result` 获取与预览逐字一致的结构化字段和证据编号 `E1`；
   * 快照在读取后**立即从内存销毁**（重放会被 `PERMISSION_DENIED` 拒绝），SQLite 仅存零正文/零业务主键的元数据审计；
   * 随时可调用 `intra_locate_evidence("E1")` 或在审计列表点击 `回查 E1` 跳回原网页高亮核验。
