# dsh-tribrain

> 面向 DeepSeek Harness (DSH) 的第三方开源三脑编排插件：**只读规划（Plan） → 执行实施（Execute） → 可选独立对抗审查（Review）**，支持每角色自动降级备用链、可调护栏预设、交付前验证门禁、自动 Git 安全快照与输入框实时模型状态指示器。

Multi-brain orchestration plugin for DeepSeek Harness: **Read-only Plan → Execute → optional Adversarial Review**, with per-role automatic fallback chains, guardrail presets, delivery verification gate, auto Git checkpoints, and a live composer status pill.

---

## 安装 / Install

### 方式 1：npm 包名直装（推荐，支持中国大陆镜像源免代理秒装）

在 DeepSeek Harness 打开 **插件 → + 添加插件**，输入包名点 **安装** 并重启 DSH：

```text
dsh-tribrain
```

### 方式 2：GitHub 仓库直装

```text
https://github.com/165890/dsh-orchestrator
```

安装完成后进入 **设置 → Orchestrator** 配置规划模型、执行模型与可选独立审查模型，然后在会话输入框选择 **Orchestrator** 即可使用。

---

## 核心特性 / Features

| 能力 | 说明 |
| --- | --- |
| **三脑协同状态机** | `plan`（只读规划）→ `execute`（编码/测试）→ `review`（可选独立只读对抗审查），支持 `revise` 打回返工与 `escalate` 升级重规划。 |
| **自动降级备用链 (Fallback)** | 每个角色最多配置 5 个备用模型（支持独立思考强度），主模型在尚未输出内容前报错或限流时自动切换。 |
| **护栏预设与验证门禁** | 提供 `日常敏捷` / `均衡默认` / `严格验收` / `长程无人值守` 预设；开启 Verification Gate 后，修改文件必须通过测试/检查才允许收尾。 |
| **自动 Git 安全快照** | 每次从规划交接至执行前自动通过 `git stash create` 创建无侵入快照，支持 `orchestrator_rollback_checkpoint` 一键还原。 |
| **实时工作指示器与接力轨迹** | 运行时在输入框右侧工具栏实时显示当前工作的阶段与模型（带动画），并在模型菜单下方展示本会话接力轨迹。 |
| **双档执行与自动升档** | 支持 `tier: "fast" \| "strong"` 按任务难度动态路由（常规编码走快脑、高难视觉/架构由强脑接管，快脑连卡自动升档），独立审查打回同样支持指定强脑返工。 |
| **原生思维链与容错保护** | 按消息精准保留同模型原生 `reasoning` / `replayState` 缓存回放、跨模型自动安全隔离；内置 65K 输出触顶截断保护、失效提供商防死锁保存与备用链元数据兜底。 |
| **轻重任务自适应分流** | 规划支持 `review: "auto" \| "skip" \| "require"`，单文件小修与纯文档改写自动免门禁/免审直出（严格预设除外）；内置防单步思考触顶拆块规则、并行看图批量返工、强脑软收敛提醒与工具步静默无旁白。 |
| **脱敏诊断与反馈上报** | 设置页内置「反馈与体验改进」：支持一键生成/复制脱敏诊断报告、预填 GitHub Issue 或免登录直传反馈，并提供默认关闭的可选匿名回合指标上报。 |

---

## 零冲突设计 / Compatibility & Coexistence

- **不修改任何官方文件**：纯外部 Cordis 插件包，配置文件独立保存在 `~/.dsh/dsh-orchestrator.json`，DSH 官方更新不会覆盖或冲突。
- **不抢占独占 UI 插槽**：不使用独占槽 `conversation.input.model.label`，实时状态仅挂载于多插件共存的 `conversation.input.right` 列表槽与 `conversation.input.model.options` 下拉槽，不会覆盖其他已安装插件的模型徽标。
- **全面兼容 DSH `0.2.x` 与 `0.3.0+`**：同时适配 `tools.include` 作用域工具注册、`imageRequestTarget`（`maxImageBytes` / `imageTargetBytes`）、`dsh-session-store`、`sessionData` `stateSchema` 与 `remote.models` + Host 目录兜底。

---

## 卸载 / Uninstall

在 **插件** 页卸载 `dsh-tribrain` 即可；如需清理配置，可手动删除 `~/.dsh/dsh-orchestrator.json`。

---

## 声明 / Disclaimer

本项目为面向 DeepSeek Harness 的独立第三方社区开源插件（MIT License），与 DeepSeek 官方无从属或背书关系。
