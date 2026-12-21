# dsh-tribrain (v3.0)

> 面向 DeepSeek Harness (DSH) 的第三方开源多脑编排引擎：**默认提供极速纯净的 Antigravity-Native 双脑接力（只读 Plan ↔ 快速 Execute）**，并按需解锁独立审查（Review）、验证门禁、死循环免疫盾、智能冷却健康路由、项目级配置、方案槽与 Git 快照回滚。

Fast, clean multi-brain orchestration for DeepSeek Harness: **Antigravity-native read-only Plan ↔ fast Execute by default**, with optional independent Review, verification gate, doom-loop shield, smart cooldown routing, project overrides, profiles, and Git checkpoint rollback.

---

## 架构总览 / Architecture

```mermaid
flowchart LR
  U[User Task] --> P[Planner Model<br/>Read-only Plan]
  P -->|plan only · direct| E[Executor Model<br/>Fast Execute]
  E -->|2 consecutive errors / blocker<br/>/ 20-step check| P
  E -->|Done & Verified| OUT[Direct Reply]
  E -. Optional Strict Mode .-> R[Reviewer Model<br/>Read-only Audit]
  R -->|revise / escalate| E
```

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

安装完成后进入 **设置 → Orchestrator** 按顶部 3 步引导完成配置，然后在会话输入框选择 **Orchestrator** 即可使用。

---

## 核心特性 / Features (v3.0)

| 维度 | 能力说明 |
| --- | --- |
| **Antigravity 双脑默认模式** | 默认 **严格只读规划（Plan）↔ 快速执行（Execute）→ 直接交付**：`orchestrator_exit_plan` 仅暴露 `{ plan }` 参数、默认关闭强脑接管与历史改写（100% Append-Only 稳保 KV 缓存），连错 **2 步**立即交回 `[plan review]`，**20 步**定时巡检。 |
| **可选三脑严格验收** | 切换「严格三脑验收」或手动开启最终把关时，启用宿主真 Diff 事实包（支持嵌套 Git 子仓库）与洁净审查透镜，核验核心功能与明显视觉缺陷。 |
| **死循环与慢速 QA 免疫盾** | 确定性检测重复工具调用（Action Loop）、慢速全量验证循环（Slow Verify Loop）与单文件高频震荡（File Thrash）；移除易误报的只读空转拦截，首次预警、再次熔断切回规划。 |
| **智能冷却健康路由 (Smart Cooldown Router)** | 区分 `429` 限流（90s 冷却）、上游瞬断（60s 冷却）、上下文超限（动态挑选更大窗口候选）与客户端参数错误（不盲目切备用）；支持健康灯展示与一键清除冷却。 |
| **宿主真 Diff 事实包与洁净审查透镜** | 交审时 Host 自动采集 `git status`、`git diff --stat`、源码 Diff 摘录与最后一次真实测试状态；开启「洁净审查透镜」（`严格验收` 默认开启）可折叠执行期杂乱过程，消除回音室橡皮图章放行。 |
| **项目级配置 `.dsh/orchestrator.json`** | 按工作区隔离覆盖 `preset`、验证门禁命令、审批策略与 `extraRules` 项目约定（带 `mtime` 缓存，且无法覆盖全局遥测接口），支持一键生成项目模板。 |
| **方案槽 (Profiles) 与四段 Tab UI** | 最多保存 6 套完整三脑方案，支持在输入框模型菜单内秒切；设置页升级为「模型与方案 / 护栏与项目 / 性能与回滚 / 反馈与诊断」清爽四段式布局。 |
| **性能归因、持久化历史与快照回滚** | 按角色统计耗时、TTFT 与 KV Cache 命中率，持久化最近 30 条脱敏回合至 `~/.dsh/dsh-tribrain.history.json`；最多保留 5 个 Git 快照支持 Diff 预览与带自动备份的一键回滚。 |
| **实时工作胶囊与中控浮层** | 输入框右侧实时显示阶段、模型与计时器；点击展开接力浮层可查看三脑流转条、步数预算进度条、死循环拦截提示，并可直接触发「批准并执行」或「切回规划复核」。 |
| **脱敏诊断与反馈上报** | 支持中转连通性测试、完整配置导出与导入、预填 GitHub Issue 或直传反馈，以及默认关闭的匿名回合数值指标上报。 |

---

## 零冲突设计 / Compatibility & Coexistence

- **不修改任何官方文件**：纯外部 Cordis 插件包，配置文件独立保存在 `~/.dsh/dsh-orchestrator.json`（历史指标在 `~/.dsh/dsh-tribrain.history.json`），DSH 官方更新不会覆盖或冲突。
- **不抢占独占 UI 插槽**：不使用独占槽 `conversation.input.model.label`，实时状态仅挂载于多插件共存的 `conversation.input.right` 列表槽与 `conversation.input.model.options` 下拉槽。
- **全面兼容 DSH `0.2.x` 与 `0.3.0+`**：兼容 `tools.include`、`imageRequestTarget`、`dsh-session-store`、`sessionData` `stateSchema`，并可与 `dsh-safety-hooks` 零冲突协同运行。

---

## 卸载 / Uninstall

在 **插件** 页卸载 `dsh-tribrain` 即可；如需清理配置与历史，可手动删除 `~/.dsh/dsh-orchestrator.json` 与 `~/.dsh/dsh-tribrain.history.json`。

---

## 声明 / Disclaimer

本项目为面向 DeepSeek Harness 的独立第三方社区开源插件（MIT License），与 DeepSeek 官方无从属或背书关系。
