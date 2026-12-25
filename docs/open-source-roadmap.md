# Intra 开源发布与架构演进实施路线图

本文档记录 Intra 从内部原型走向高质量开源基础设施的实施清单，分为已完成收口的 **P0 安全与分发基线**、待推进的 **P1 架构重构** 以及 **P2 正式发布与社区运营** 三个阶段。

---

## 一、已完成：P0 安全边界、打包分发与治理基线

- [x] **MCP 能力作用域隔离（`ClientScope`）**：默认配对仅授 `read_airlock`（5 个只读气闸工具）；`browser_actions`（5 个受控动作工具）必须显式授予（`T41`）。
- [x] **阻断外部 `file://` 导航**：`SafeBrowserAgentController` 与 `ElectronTabManager.navigateControlled` 双层拦截外部 Agent 的非 `http(s)://` 导航（`T41`）。
- [x] **真实 `Principal.id` 透传**：`LocalIpcServer` 向 `SafeBrowserAgentController` 传递完整 `Principal` 对象，确保 `DeclarativePolicyEngine` 精确命中 `principalIds`（`T41`）。
- [x] **恒定时间 Token 校验与随机演示 Token**：`authenticateToken` 改用 SHA-256 digest + `crypto.timingSafeEqual`；移除主进程写死的演示 token。
- [x] **SQLite 零正文落盘加固与 Schema 基线**：`SqliteRuntimeStore.saveSnapshot` 落盘前强制剥离 `visibleText`；新增 `PRAGMA user_version = 1` 与高频查询索引。
- [x] **`@intra/mcp` 正式构建与打包路径修复**：新增 `packages/mcp-server/tsconfig.build.json`（产出 ESM `dist/*.js` + `.d.ts`）、补全 `package.json` 元数据与 `packages/mcp-server/README.md`；主进程支持 `process.resourcesPath`；`discoverIntraSocketPath` 支持 Linux `XDG_RUNTIME_DIR`。
- [x] **幽灵配置清理与开源治理文件**：清理不存在的 `agents/*` 引用；补齐 `CODE_OF_CONDUCT.md`、`CHANGELOG.md`、`.github/PULL_REQUEST_TEMPLATE.md`、`.github/dependabot.yml`、`.github/workflows/release.yml` 与 CI `macos-latest` E2E Job。
- [x] **文档与安全门禁对齐**：同步 `AGENTS.md`、`SECURITY.md`、`CONTRIBUTING.md`、`README.md`、`README.zh-CN.md`、`docs/architecture.md`、`docs/v01-known-limitations.md`、`scripts/verify-release-security.ts`。

---

## 二、P1 架构健壮性重构计划（建议按 PR 拆分推进）

1. **拆分巨型上帝文件（God Files）**
   - [x] `apps/browser/src/renderer/App.tsx`（3,056 → ~1,800 行）→ 已拆出 `lib/app-helpers.ts`、`components/LeftTabsRail.tsx`、`components/CompareMatrixView.tsx`、`components/SettingsModal.tsx`。
   - [x] `packages/runtime/src/ephemeral-broker.ts`（1,901 → ~1,300 行）→ 已拆出 `broker-types.ts` 与 `broker-pairing.ts`（`BrokerPairingManager`）。
   - [x] `apps/browser/src/main/index.ts`（1,186 → ~330 行）→ 已拆出 `storage.ts`、`ipc/types.ts`、`ipc/register-tabs-ipc.ts`、`ipc/register-tasks-ipc.ts`、`ipc/register-control-plane-ipc.ts`。
   - [ ] `packages/runtime/src/agent-session.ts`（1,300+ 行）→ 后续拆分为 `PromptCompactor`、`LocalPlanner`、`ExecutionTraceStore`、`SafeBrowserAgentController`。
2. **UI 组件溯源审计与死代码清理（已完成，100% Apache-2.0 纯净原创）**
   - [x] 已从零编写 14 个轻量化 Intra 原生 UI 组件（`apps/browser/src/renderer/components/ui/*.tsx`），完全移除全部 15 个来自 `@affectui` 的 `*-clean.tsx` 文件（含未使用的 `agent-checkpoints-clean.tsx` 与 `kbd-clean.tsx`）、删除 `apps/browser/components.json`、清除 `styles.css` 中全部 `--aui-*` 令牌，并在 `scripts/verify-release-security.ts` 锁定禁止重新引入。
3. **Runtime 独立进程化 & 单一核心主线**
   - 将 `packages/runtime` + `SqliteRuntimeStore` 从 Electron Main Process 迁入独立 Worker/Utility Process，与持有 `Session/Cookie` 的主进程物理隔离（兑现原架构蓝图）。
   - 将 `compare_plans.v1` 多页比选流程从 `packages/runtime` 核心下沉至 `examples/compare-plans-demo`，让核心包聚焦「零信任容器 + 受控动作」。
4. **Tab 租借强制隔离与 UI 作用域开关**
   - [x] 在配对确认弹窗中增加「默认仅只读气闸」/「同时允许受控网页操作 (`browser_actions`)」勾选框，并在已配对列表显示作用域徽章，对接 `ac:confirmPairing(id, approved, scopes)`。
   - [ ] 在 `LocalIpcServer` / `SafeBrowserAgentController` 中强制校验外部 `browser_actions` 只能操作已显式租借（`leasedByAgents`）的 `tabId`。
5. **SQLite 增量迁移与分页加载**
   - 基于 `PRAGMA user_version` 引入顺序迁移表；将 `delivery_audits` / `events` 改为按窗口查询而非启动全量载入内存。
6. **引入代码风格与静态检查工具**
   - 接入 `biome`（formatter + linter）并加入 `.github/workflows/ci.yml`。

---

## 三、P2 正式对外发布与社区增长清单

### 1. npm 发布 `@intra/mcp`（或备选包名 `@intra-browser/mcp` / `intra-mcp`）
```bash
# 1. 确认 npm scope 所有权后登录
npm login --scope=@intra

# 2. 构建并本地干跑检查产物清单
pnpm build:mcp
cd packages/mcp-server && npm pack --dry-run

# 3. 正式发布（推荐后续在 release.yml 中配置 npm Trusted Publishing / OIDC）
npm publish --access public
```

### 2. macOS Desktop App 打包、签名与公证
1. 在 `apps/browser/package.json` 添加 `electron-builder` 开发依赖与 `"pack:mac": "electron-builder --mac"` 脚本。
2. 在 GitHub Secrets 配置 Apple Developer ID 证书与公证环境变量：`CSC_LINK`、`CSC_KEY_PASSWORD`、`APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`。
3. 在 `.github/workflows/release.yml` 增加 `macos-latest` 构建签名 `.dmg` / `.zip` 并上传 Release 的 Job。
4. [x] 已准备 Homebrew Cask 模板 [packaging/homebrew/intra.rb](../packaging/homebrew/intra.rb)；首次发布签名公证 `.dmg` 后填入真实 `sha256` 并推入 `homebrew-tap` 仓库即可支持 `brew install --cask intra`。

### 3. 首发内容与社区渠道
- **30 秒核心演示 GIF/MP4**：Claude Code 发起读取 → Intra 全展开审批窗标红脱敏字段 → 一键「仅允许本次」→ 点击 `E1` 证据锚点秒回跳高亮 → 一键 Kill Switch 熔断。
- **可复现 Benchmark 置顶**：在 README 核心区域展示 `pnpm eval:harness` 输出表（0.0% 密钥泄露 / 100% 隐藏注入拦截 / 100% 高危按钮锁定）。
- **社区提交**：`modelcontextprotocol/servers`、Smithery、Glama、PulseMCP、Hacker News (*Show HN*)、`r/LocalLLaMA`、`r/ClaudeAI`、`r/netsec`、V2EX / 掘金。
- **降低贡献门槛**：将 `SiteProfileRegistry`（站点提取模板）与 `benchmarks/eval-harness`（红队用例）标记为 `good first issue`，建立类似 Nuclei templates 的社区规则飞轮。
