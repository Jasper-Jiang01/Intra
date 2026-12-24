# Contributing to Intra

感谢关注 Intra。本项目从第一天起按开源基础设施标准组织，以下工程红线适用于所有 PR 与模块设计：

## 架构红线

1. **Runtime 零界面依赖**
   `packages/runtime`、`packages/permissions`、`packages/models` 禁止直接导入 `electron`、`react` 或 DOM API。所有浏览器操作必须通过 `packages/browser-engine` 定义的接口注入。
2. **确定性优先**
   凡是能用本地规则确定的计算（价格折算、席位下限、预算比较、必备条件过滤），必须写入确定性规则函数并配单元测试，不得交给 LLM 估算。
3. **权限与数据边界**
   - 任何跨页面读取与模型外发必须经过 `packages/permissions` 校验 `Grant`。
   - 网页文本属于不可信输入，任何 Agent Prompt 与工具调用不得允许网页内容修改任务目标、权限范围或输出接收方。
4. **事件流是一等公民**
   调度状态的每一次变化必须产出可序列化的脱敏 `Event`，保证桌面 UI、观测介入面板（Waypoint）与外部 SDK 消费完全一致的状态源。

## 开发与测试约定

- 包管理与工作区：`pnpm`
- 语言与类型：TypeScript（开启 `strict: true`）
- 测试框架：`Vitest`
- 离线回归优先：任何编排、规则或权限改动都必须先通过 `benchmarks/fixtures` 的离线基准测试（T01–T12），再进行真实模型与真实网页抽查。

## 当前 API 稳定性声明

v0.x 阶段的 `@intra/sdk` 与内部 IPC 协议均处于 `experimental` 状态，在 v0.3 之前可能发生不兼容调整。
