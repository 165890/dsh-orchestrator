/**
 * dsh-orchestrator — Client half.
 *
 * A Settings page with the two roles this plugin is about: a planner model and
 * an executor model, both chosen from the live provider catalog. Everything
 * the page writes goes through the Host half's authenticated
 * `/api/dsh-orchestrator/state` route, which owns durability and the two
 * effects described in `index.js`.
 *
 * The page registers into `settings.section` as its own nav entry. Controls are
 * written here rather than imported from Harness Client packages, colors are
 * limited to `--dsw-alias-*` theme tokens, and the type stack is inherited, so
 * the page follows the app's theme, font, and light/dark appearance.
 */

window.__ModuleLoader__.load({
  id: 'dsh-tribrain',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState, useSyncExternalStore } = React

    const STATE_ROUTE = '/api/dsh-orchestrator/state'
    const SAVE_DEBOUNCE_MS = 420
    /** The virtual provider this plugin registers; it is never a role itself. */
    const VIRTUAL_PROVIDER = 'orchestrator'

    /** Plugin context, captured by `apply` so helpers can reach Client services. */
    let pluginContext
    let modelsRemote
    let sessionRemote

    // ------------------------------------------------------------------ copy

    function detectLanguage() {
      const values = []
      try {
        const lang = document.documentElement.getAttribute('lang')
        if (typeof lang === 'string' && lang !== '') values.push(lang)
      } catch {
        // documentless environment
      }
      try {
        if (typeof navigator !== 'undefined' && typeof navigator.language === 'string') values.push(navigator.language)
      } catch {
        // navigator unavailable
      }
      return values.join(',').toLowerCase().includes('zh') ? 'zh' : 'en'
    }

    const COPY = {
      zh: {
        navLabel: 'Orchestrator',
        title: 'Orchestrator 多脑编排',
        lead: '规划模型负责想，执行模型负责做，可选独立审查模型负责对抗验收。支持自动降级备用链、可调护栏策略与交付验证门禁。',
        masterTitle: '多脑协作',
        masterOn: '已开启：输入框的模型选择里出现「Orchestrator」条目，选中它这个会话就走多脑接力。',
        masterOff: '关闭时模型选择里不出现 Orchestrator 条目，也不改动任何模型路由。',
        masterBlocked: '两个角色各选一个模型后才能开启。',
        pickerHint: '生效位置：会话输入框的模型选择（不是这里）。选中「Orchestrator」后，同一会话自动在规划模型（只读规划、复核、答复）、执行模型（改文件、跑构建与测试）与可选审查模型（只读对抗验收）之间接力。',
        pickerUnavailable: '模型选择条目未注册：插件没接上模型服务，重启 DSH 后再看。',
        plannerTitle: '规划模型',
        plannerSub: 'Orchestrator model · 规划、拆解、审阅、最终答复',
        executorTitle: '执行模型',
        executorSub: 'Executor model · 搜索、读改文件、跑构建与测试（推荐选高速低价模型，否则每步都会拖慢整体速度）',
        provider: '提供商',
        model: '模型',
        effort: '思考强度',
        effortDefault: '跟随模型默认',
        unset: '未选择',
        chooseProvider: '选择提供商',
        chooseModel: '选择模型',
        syncTitle: '同步 Orchestrator 为新会话默认模型',
        syncHint: '保存时把「Orchestrator」本身写入 DSH 默认模型：新会话一打开就进入双脑编排，无需再手动点选。',
        applyNow: '立即应用',
        driftHint: (name) => `当前默认模型是 ${name}，与 Orchestrator 不一致。`,
        defaultUnknown: '暂时读不到当前默认模型，可以点「立即应用」写入。',
        alignedHint: '新会话默认模型已是 Orchestrator，开新会话即直接多脑协作。',
        executorHint: '生效方式：规划交接进入执行阶段后自动切换为本页设置的执行模型（子代理走 Orchestrator 路由时同样生效），改动立即生效，无需重新点选。',
        plannerPill: '主会话使用',
        executorPill: '执行阶段使用',
        catalogLoading: '正在读取模型目录…',
        catalogFailed: '模型目录读取失败',
        catalogPartial: (ids) => `这些提供商的模型目录暂不可用：${ids}`,
        retry: '重试',
        saving: '保存中…',
        saved: '已保存',
        savedAt: (time) => `已保存 · ${time}`,
        appliedDefault: 'Orchestrator 已写入新会话默认模型',
        appliedFailed: (detail) => `默认模型未更新：${detail}`,
        saveFailed: (detail) => `保存失败：${detail}`,
        invalidRoute: {
          plannerMissing: '尚未选择规划模型',
          executorMissing: '尚未选择执行模型',
          providerUnavailable: (id) => `提供商 ${id} 当前不可用`,
          modelUnavailable: (id) => `模型 ${id} 当前不可用`,
          virtualRole: 'Orchestrator 本身不能当作规划或执行模型',
          rejected: '保存被拒绝',
        },
        loading: '正在读取配置…',
        loadFailed: (detail) => `配置读取失败：${detail}`,
        storageIssue: {
          'storage-unavailable': '没有可用的存储后端，本次配置仅保留在内存里。',
          'storage-read-failed': (detail) => `读取已保存的配置失败：${detail}`,
          'storage-write-failed': (detail) => `配置未能写入存储，重启后会丢失${detail === '' ? '。' : `：${detail}`}`,
        },
        unknownOp: '这个版本不认识该操作',
        hostDisabled: 'Orchestrator 后端插件当前未启用或正在重载，请在「插件」页启用后重试',
        menuDialog: (role) => `${role}：模型与思考强度`,
        menuRowAria: (role, value) => `选择${role}，当前 ${value}`,
        menuClose: '关闭',
        menuSearchPlaceholder: '搜索模型…',
        menuNoMatch: '没有匹配的模型。',
        menuNoModels: '暂无可用模型',
        menuNoEfforts: '当前模型未提供思考强度。',
        menuLoading: '正在读取配置…',
        effortDefaultShort: '默认',
        menuSearchClear: '清除搜索',
        phasePlan: '规划',
        phaseExec: '执行',
        phaseExecStrong: '执行(强脑)',
        phaseReview: '复核',
        phaseAdvReview: '审查',
        finalReviewTitle: '执行完成后由规划模型最终把关',
        finalReviewHint: '开启后，中大型代码改动验证通过后交由审查/规划模型把关；非严格预设下，单文件小修与纯文档改写会自动跳过审查直接交付。',
        reviewerTitle: '独立审查模型（可选）',
        reviewerSub: '高级可选 · 仅开启最终把关或严格验收时生效（日常双脑建议留空以保持极速）',
        reviewerPill: '对抗审查',
        reviewerClear: '不启用独立审查',
        fallbackTitle: '自动降级备用链（Fallback）',
        fallbackHint: '当主模型报错、限流或不可用（且尚未输出内容）时，按顺序自动切换到备用模型。',
        fallbackAdd: '+ 添加备用模型',
        fallbackRemove: '移除备用模型',
        fallbackEmpty: '未配置备用模型（建议至少加 1 个防限流）',
        guardrailsTitle: '护栏策略与交付验证门禁',
        guardrailsSub: '控制步数上限、连错回退阈值、独立审查轮次，以及结束回合前的强制测试验证。',
        presetAgile: '日常敏捷',
        presetBalanced: 'Antigravity 双脑（推荐）',
        presetStrict: '严格三脑验收',
        presetAutonomous: '长程无人值守',
        presetCustom: '自定义',
        limitExecSteps: '最大执行步数',
        limitErrorSteps: '连错退回阈值',
        limitPlanNudge: '规划收敛提醒步数',
        limitReviewRounds: '最大对抗审查轮次',
        gateTitle: '交付验证门禁（Verification Gate）',
        gateHint: '开启后，执行模型只要改动了代码或配置文件，结束回合前必须有真实验证通过（仅改 .md/.txt 纯文档不触发拦截）。',
        gateShellVerifyTitle: '无自定义命令时，要求执行过构建/测试/检查命令',
        gateShellVerifyHint: '未填写下方固定命令时，只要本轮改过文件但最后一次修改后未运行 test/build/lint/tsc 等验证命令，即自动提醒补跑。',
        gateMaxRetries: '门禁最大拦回次数',
        gateCommandsLabel: '自定义门禁命令（每行一条，留空则仅检查是否运行过测试）',
        gateCommandsPlaceholder: '例如：\nnpm test\nnpx tsc --noEmit',
        lastFallbackNote: (role, from, to, reason) => `最近自动降级（${role}）：${from} → ${to}（${reason}）`,
        fallbackEffortAria: (name) => `选择备用模型 ${name} 的思考强度`,
        fallbackMoveUp: '上移备用模型',
        fallbackMoveDown: '下移备用模型',
        finalReviewTitleReviewer: '执行完成后交由独立审查模型把关',
        reviewerNeedFinalReview: '已选独立审查模型，但上方「最终把关」开关未开启，执行模型仍会直接收尾。',
        enableFinalReviewNow: '立即开启最终把关',
        presetStatusCustom: '当前为自定义护栏参数',
        phaseFallback: '备用',
        effectiveCtxNote: (winText, roleLabelText, modelName) => `当前三脑有效上下文窗口：${winText}（瓶颈：${roleLabelText} ${modelName}）`,
        rolePlannerShort: '规划模型',
        roleExecutorShort: '执行模型',
        roleReviewerShort: '审查模型',
        autoCheckpointTitle: '自动 Git 安全快照（Auto Checkpoint）',
        autoCheckpointHint: '每次从规划交接至执行前，后台自动用 git stash create 生成无侵入快照（不改分支历史）；改乱时可调用工具一键还原。',
        lastCheckpointNote: (hash, branch, time) => `最近快照：${hash}${branch ? `（分支 ${branch}` : '（'}${time ? ` · ${time}）` : '）'}`,
        traceTitle: '本会话接力轨迹',
        traceRunning: '进行中',
        traceSteps: (n) => `${n}步`,
        traceRound: (n) => `第${n}轮`,
        traceActHandoff: '交接执行',
        traceActEscalateStrong: '升档强脑',
        traceActSubmitReview: '提交审查',
        traceActRevise: '打回返工',
        traceActEscalate: '升级规划',
        traceActReviewLimit: '达审查上限',
        traceActHandback: '交回规划',
        traceActScheduled: '步数达限复核',
        traceActStrongCap: '强脑步数熔断',
        traceActRepeatedErr: '连错退回',
        traceActUserMsg: '用户插话',
        traceActCompleted: '本轮完成',
        liveWorkingAria: (phase, model) => `当前运行中：${phase} · ${model}`,
        routeUnavailable: (provider, model) => `当前已保存的模型（${provider} / ${model}）暂不可用或对应插件未启用，请重新选择提供商与模型。`,
        feedbackTitle: '反馈与体验改进',
        feedbackSub: '遇到卡慢、报错或有新想法，可一键导出脱敏诊断信息反馈；也可自愿开启匿名回合指标上报帮助优化插件。',
        feedbackCatBug: 'Bug 反馈',
        feedbackCatSlow: '速度偏慢',
        feedbackCatFeature: '功能建议',
        feedbackPlaceholder: '简单描述你遇到的问题、复现步骤或建议（不会附带任何聊天正文与本地路径）…',
        feedbackIncludeDiag: '附带脱敏诊断报告（插件版本、模型搭配与最近回合数值指标）',
        feedbackPreviewShow: '预览脱敏报告',
        feedbackPreviewHide: '收起预览',
        feedbackPreviewLoading: '正在生成脱敏诊断报告…',
        feedbackSendDirect: '直接提交反馈',
        feedbackSending: '提交中…',
        feedbackSent: '已收到你的反馈，感谢！',
        feedbackSentWithLink: '已提交反馈并生成 Issue，感谢！',
        feedbackOpenGithub: '打开 GitHub Issue（预填）',
        feedbackCopy: '复制脱敏诊断报告',
        feedbackCopied: '已复制（可直接贴到评论区或私信）',
        feedbackCopyFailed: '复制失败，请从上方预览框手动复制',
        feedbackEmpty: '请填写反馈内容或勾选附带诊断报告',
        feedbackNoEndpoint: '当前尚未配置直传中转接口：请使用「打开 GitHub Issue」或「复制脱敏诊断报告」',
        feedbackSendFailed: (detail) => `提交失败：${detail}`,
        telemetryTitle: '参与匿名体验改进计划（默认关闭）',
        telemetryHint: '仅在每轮结束时上报纯数值指标（版本、预设、模型名称、耗时、步数、截断/门禁次数）；绝不上报任何对话内容、代码、命令或本地路径。',
        telemetryEndpointLabel: '反馈 / 遥测中转接口 URL（可选，支持自建 Cloudflare Worker）',
        telemetryEndpointPlaceholder: 'https://your-worker.workers.dev',
        telemetryLastSent: (time) => `最近上报成功 · ${time}`,
        telemetryLastFailed: (detail) => `最近上报失败：${detail}`,
        versionTag: (v) => `v${v}`,
        swapRoles: '⇄ 互换规划 / 执行',
        swapRolesTitle: '原子互换规划与执行模型及其各自备用链',
        swapRolesDone: '已互换规划与执行模型',
        flowPlan: '规划',
        flowExec: '执行',
        flowReview: '审查',
        flowFallbackToPlanner: '回退规划模型',
        flowReviewOff: '未开启最终把关',
        ctxBadge: (w) => `${w} 上下文`,
        fallbackCountBadge: (n) => `${n} 备用`,
        fallbackExpand: (n) => (n > 0 ? `展开备用链（${n}）` : '+ 配置备用模型'),
        fallbackCollapse: '收起备用链',
        roleClearFromMenu: '禁用独立审查',
        presetAgileSub: '15步 · 纯双脑极速 · 轻量',
        presetBalancedSub: '20步巡检 · 连错2步回规划 · 极速直出',
        presetStrictSub: '20步 · 门禁+独立审查 · 洁净透镜',
        presetAutonomousSub: '35步 · 门禁+审查 · 允许强脑兜底',
        strongCapHint: (n) => `强脑执行防退化硬熔断上限：${n} 步（自动随最大执行步数计算）`,
        gateTimeoutSec: '单条门禁命令超时（秒）',
        resetGuardrails: '恢复默认护栏',
        resetGuardrailsDone: '已恢复均衡默认护栏策略',
        recentTitle: '最近回合概览',
        recentSub: '已持久化保存最近 30 轮脱敏数值指标（不含对话内容与路径）。',
        recentEmpty: '尚无多脑回合记录。',
        kpiTurns: '记录回合',
        kpiAvgDur: '平均耗时',
        kpiHandoffs: '平均交接',
        kpiAlerts: '降级/截断/门禁/死循环',
        colOutcome: '结果',
        colDuration: '耗时',
        colSteps: '步数(规/执/审)',
        colTier: '档位',
        colAlerts: '告警',
        tierFast: '快脑',
        tierStrong: '强脑',
        relayTestBtn: '测试中转连通性',
        relayTesting: '检测中…',
        relayOk: (ms, status) => `连通正常 · HTTP ${status} · ${ms}ms`,
        relayOkProxy: (ms, status) => `经系统代理连通正常 · HTTP ${status} · ${ms}ms`,
        relayFail: (detail) => `连接失败：${detail}`,
        relayResetDefault: '恢复默认接口',
        copyConfigBtn: '复制配置 JSON',
        copyConfigDone: '已复制脱敏配置 JSON（不含 installId 与本地路径）',
        quickPresetLabel: '护栏预设',
        livePopoverTitle: '实时接力状态',
        liveElapsed: (t) => `已运行 ${t}`,
        livePipeline: '三脑流转',
        liveStepProgress: (cur, max) => `${cur} / ${max}`,
        liveNoTrace: '当前阶段尚未产生交接记录',
        liveClose: '关闭',
        tabModels: '模型与方案',
        tabGuardrails: '护栏与项目',
        tabAnalytics: '性能与回滚',
        tabFeedback: '反馈与诊断',
        onboardTitle: '快速上手（3 步开启三脑协作）',
        onboardStep1: '选择规划模型',
        onboardStep2: '选择执行模型',
        onboardStep3: '开启多脑协作开关',
        profilesTitle: '方案槽（Profiles）',
        profilesPlaceholder: '输入方案名称（如：极速开发）',
        profileSaveBtn: '存为方案',
        profileDeleteAria: '删除方案',
        profileApplied: (name) => `已切换至方案「${name}」`,
        profileSaved: (name) => `已保存方案「${name}」`,
        profileDeleted: '已删除方案',
        quickProfileLabel: '方案切换',
        healthHealthy: '健康',
        healthDegraded: '轻微波动',
        healthCooldown: (sec) => `冷却 ${sec}s`,
        clearCooldownBtn: '清除冷却',
        cooldownCleared: '已清除所有路由冷却状态',
        maskingTitle: '阶段边界旧工具输出折叠（Observation Masking）',
        maskingHint: '默认关闭以保持 Append-Only 稳定缓存命中率；仅在超长会话接近上下文上限时按需开启。',
        allowStrongTitle: '允许强脑亲自接管执行（高级）',
        allowStrongHint: '默认关闭：规划模型严格只读、执行模型真正干活（1:1 复刻 Antigravity 双脑，速度最快）。开启后规划模型可在极难任务上接管写代码。',
        legacySlowBanner: '检测到当前保存的配置仍开启了旧版慢速开关（最终审查 / 验证门禁 / 历史折叠 / 强脑接管）。',
        legacySlowApplyBtn: '一键切换为 Antigravity 极速双脑',
        legacySlowApplied: '已切换为 Antigravity 极速双脑默认配置',
        doomLoopTitle: '死循环与文件震荡免疫盾（Doom-Loop Shield）',
        doomLoopHint: '检测重复工具调用、同文件高频修改或只读空转：首次注入预警纠偏，再次触发自动熔断切回规划。',
        cleanLensTitle: '洁净审查透镜（Clean Review Lens）',
        cleanLensHint: '进入独立审查阶段时折叠执行期杂乱试错过程，只呈现需求、计划、宿主真 Diff 与关键截图（严格验收默认开启）。',
        planApprovalTitle: '人类计划审批闸门（Plan Approval Gate）',
        planApprovalHint: '控制在规划交接执行前是否暂停等待你确认方案（默认关闭，保持丝滑全自动）。',
        approvalOff: '关闭（全自动）',
        approvalMajor: '仅中大型任务',
        approvalAlways: '始终审批',
        phaseAwaitingApproval: '待审批',
        traceActAwaitApproval: '等待审批',
        traceActApprovalGranted: '已批准执行',
        traceActApprovalRevised: '修改重规划',
        traceActDoomLoop: '死循环熔断',
        projectCfgTitle: '项目级编排配置（.dsh/orchestrator.json）',
        projectCfgHint: '允许当前工作区覆盖验证门禁命令、护栏预设与项目约定，避免跨项目串扰。',
        projectCfgActive: (file) => `已生效：${file}`,
        projectCfgNone: '当前目录未检测到 .dsh/orchestrator.json（使用全局配置）',
        projectCfgInitBtn: '一键生成项目模板',
        projectCfgCreated: (file) => `已生成模板：${file}`,
        kpiCacheHit: '平均缓存命中',
        roleShareTitle: '三脑耗时分布',
        exportReportBtn: '导出对比战报',
        exportReportDone: '已复制脱敏性能战报 Markdown',
        clearHistoryBtn: '清空历史',
        historyCleared: '已清空持久化回合历史',
        colCacheHit: '缓存命中',
        checkpointsTitle: 'Git 安全快照时间线',
        checkpointsSub: '最多保留最近 5 个无侵入快照（回滚前会自动创建备份快照，支持后悔恢复）。',
        checkpointsEmpty: '尚无 Git 快照记录。',
        cpDiffBtn: '查看 Diff',
        cpDiffHide: '收起 Diff',
        cpRollbackBtn: '回滚至此',
        cpRollbackConfirm: '确认回滚？',
        cpRollbackDone: (hash) => `已安全回滚至 ${hash}`,
        cpBackupNote: (hash) => `（已自动备份回滚前状态：${hash}）`,
        importConfigBtn: '导入配置 JSON',
        importConfigApply: '校验并导入',
        importConfigPlaceholder: '粘贴先前导出的脱敏配置 JSON（不会覆盖遥测标识）…',
        importConfigDone: '已成功导入并保存配置',
        importConfigInvalid: 'JSON 格式无效，请检查后重试',
        hooksCoexistNote: '已检测到 dsh-safety-hooks，双插件零冲突协同运行中',
        liveSteerPlanBtn: '切回规划复核',
        liveApprovePlanBtn: '批准并执行',
        liveActionDone: '已发送控制指令',
        liveActionFailed: '操作未生效，请重试',
        liveDoomAlert: (n) => `本轮已拦截死循环 ${n} 次`,
        liveCurrentStage: '当前阶段',
        liveMetricsLine: (parts) => parts.join(' · '),
        liveToolWaitHint: (t) => `（其中工具/QA等待 ${t}）`,
        projectCfgNoWorkspace: '当前未检测到活跃项目工作区（请先打开项目会话）',
        pluginRecordFallbackWarn: '警告：当前会话记录通道已降级为内存模式，实时接力投影可能无法同步；请重启或检查 DSH 宿主版本。',
        maskedCharsHint: (k) => `累计折叠 ${k}K 字符`,
      },
      en: {
        navLabel: 'Orchestrator',
        title: 'Orchestrator',
        lead: 'One brain plans, one model executes, and an optional independent reviewer verifies output—with fallback chains, guardrail presets, and a delivery verification gate.',
        masterTitle: 'Multi-brain collaboration',
        masterOn: 'On: the composer model picker gains an "Orchestrator" entry — selecting it puts that session on the relay.',
        masterOff: 'Off: no Orchestrator entry in the picker, and no model route changes.',
        masterBlocked: 'Choose a model for both roles to turn this on.',
        pickerHint: 'Where it shows up: the composer model picker, not this page. With Orchestrator selected, one session automatically relays across planner (read-only planning, review, answer), executor (edits, builds, tests), and optional reviewer (read-only verification).',
        pickerUnavailable: 'The picker entry is not registered: the plugin could not attach to the model service. Restart DSH.',
        plannerTitle: 'Planner model',
        plannerSub: 'Orchestrator model · plans, decomposes, reviews, answers',
        executorTitle: 'Executor model',
        executorSub: 'Executor model · searching, file edits, builds and tests (pick a fast model here to keep every step snappy)',
        provider: 'Provider',
        model: 'Model',
        effort: 'Reasoning effort',
        effortDefault: 'Model default',
        unset: 'Not set',
        chooseProvider: 'Choose a provider',
        chooseModel: 'Choose a model',
        syncTitle: 'Sync Orchestrator as the new-session default',
        syncHint: 'Writes the Orchestrator entry itself as the DSH default on save: a new session starts in the dual-brain loop with no extra picker click.',
        applyNow: 'Apply now',
        driftHint: (name) => `The current default model is ${name}, which differs from Orchestrator.`,
        defaultUnknown: 'The current default model is unreadable right now — Apply now writes it.',
        alignedHint: 'The new-session default is already Orchestrator: new sessions start multi-brain.',
        executorHint: 'How it runs: handoffs into the execute phase automatically route to the executor configured here (and delegated subagents on Orchestrator follow it too). Changes apply immediately with no re-pick.',
        plannerPill: 'Main session',
        executorPill: 'During execution',
        catalogLoading: 'Reading the model catalog…',
        catalogFailed: 'Could not read the model catalog',
        catalogPartial: (ids) => `Model catalogs unavailable for: ${ids}`,
        retry: 'Retry',
        saving: 'Saving…',
        saved: 'Saved',
        savedAt: (time) => `Saved · ${time}`,
        appliedDefault: 'Orchestrator is now the new-session default model',
        appliedFailed: (detail) => `The default model did not change: ${detail}`,
        saveFailed: (detail) => `Save failed: ${detail}`,
        invalidRoute: {
          plannerMissing: 'no planner model chosen',
          executorMissing: 'no executor model chosen',
          providerUnavailable: (id) => `provider ${id} is unavailable`,
          modelUnavailable: (id) => `model ${id} is unavailable`,
          virtualRole: 'Orchestrator cannot be one of its own roles',
          rejected: 'the save was rejected',
        },
        loading: 'Reading the preference…',
        loadFailed: (detail) => `Could not read the preference: ${detail}`,
        storageIssue: {
          'storage-unavailable': 'No storage backend is available, so this preference only lives in memory.',
          'storage-read-failed': (detail) => `Could not read the saved preference: ${detail}`,
          'storage-write-failed': (detail) => `The preference was not persisted and will be lost on restart${detail === '' ? '.' : `: ${detail}`}`,
        },
        unknownOp: 'This build does not know that operation',
        hostDisabled: 'The Orchestrator host plugin is currently disabled or reloading. Enable it in Plugins and retry.',
        menuDialog: (role) => `${role}: model and reasoning effort`,
        menuRowAria: (role, value) => `Select ${role}, current ${value}`,
        menuClose: 'Close',
        menuSearchPlaceholder: 'Search models…',
        menuNoMatch: 'No matching models.',
        menuNoModels: 'No models available.',
        menuNoEfforts: 'This model provides no reasoning effort levels.',
        menuLoading: 'Reading the preference…',
        effortDefaultShort: 'Default',
        menuSearchClear: 'Clear search',
        phasePlan: 'Plan',
        phaseExec: 'Exec',
        phaseExecStrong: 'Exec (Strong)',
        phaseReview: 'Review',
        phaseAdvReview: 'Audit',
        finalReviewTitle: 'Require final review after execution',
        finalReviewHint: 'When on, non-trivial code changes go through final review after verification; outside Strict preset, trivial fixes and doc-only edits skip review automatically.',
        reviewerTitle: 'Independent reviewer (optional)',
        reviewerSub: 'Optional · only runs when final review or Strict preset is on (leave empty for fastest dual-brain)',
        reviewerPill: 'Adversarial review',
        reviewerClear: 'Disable reviewer',
        fallbackTitle: 'Automatic fallback chain',
        fallbackHint: 'Automatically fails over in order when the primary model errors or hits rate limits before streaming content.',
        fallbackAdd: '+ Add fallback model',
        fallbackRemove: 'Remove fallback model',
        fallbackEmpty: 'No fallback models configured',
        guardrailsTitle: 'Guardrails & Delivery Verification Gate',
        guardrailsSub: 'Configure step budgets, error rollback thresholds, review rounds, and pre-delivery verification.',
        presetAgile: 'Agile',
        presetBalanced: 'Antigravity Dual-Brain',
        presetStrict: 'Strict Audit',
        presetAutonomous: 'Autonomous',
        presetCustom: 'Custom',
        limitExecSteps: 'Max execute steps',
        limitErrorSteps: 'Error rollback steps',
        limitPlanNudge: 'Plan nudge steps',
        limitReviewRounds: 'Max review rounds',
        gateTitle: 'Delivery Verification Gate',
        gateHint: 'When on, code/config edits cannot finish without passing verification (pure .md/.txt doc edits are exempt).',
        gateShellVerifyTitle: 'Require a test/build/check command after last edit',
        gateShellVerifyHint: 'When no custom commands are listed below, requires a passing test/build/lint/tsc run after the final file edit.',
        gateMaxRetries: 'Max gate retries',
        gateCommandsLabel: 'Custom gate commands (one per line; leave empty to check test runs only)',
        gateCommandsPlaceholder: 'Example:\nnpm test\nnpx tsc --noEmit',
        lastFallbackNote: (role, from, to, reason) => `Last fallback (${role}): ${from} → ${to} (${reason})`,
        fallbackEffortAria: (name) => `Reasoning effort for fallback ${name}`,
        fallbackMoveUp: 'Move fallback up',
        fallbackMoveDown: 'Move fallback down',
        finalReviewTitleReviewer: 'Require independent reviewer check after execution',
        reviewerNeedFinalReview: 'Reviewer is configured, but final review is off—the executor will still finish directly.',
        enableFinalReviewNow: 'Enable final review',
        presetStatusCustom: 'Custom guardrail parameters active',
        phaseFallback: 'FB',
        effectiveCtxNote: (winText, roleLabelText, modelName) => `Effective context window: ${winText} (bottleneck: ${roleLabelText} ${modelName})`,
        rolePlannerShort: 'Planner',
        roleExecutorShort: 'Executor',
        roleReviewerShort: 'Reviewer',
        autoCheckpointTitle: 'Auto Git Checkpoint',
        autoCheckpointHint: 'Automatically creates a non-intrusive git stash snapshot before each Plan → Execute handoff so broken edits can be rolled back cleanly.',
        lastCheckpointNote: (hash, branch, time) => `Last checkpoint: ${hash}${branch ? ` (branch ${branch}` : ' ('}${time ? ` · ${time})` : ')'}`,
        traceTitle: 'Session relay trace',
        traceRunning: 'Running',
        traceSteps: (n) => `${n}s`,
        traceRound: (n) => `R${n}`,
        traceActHandoff: 'Handoff',
        traceActEscalateStrong: 'Strong exec',
        traceActSubmitReview: 'To review',
        traceActRevise: 'Revise',
        traceActEscalate: 'Escalate',
        traceActReviewLimit: 'Review cap',
        traceActHandback: 'Handback',
        traceActScheduled: 'Step check',
        traceActStrongCap: 'Strong cap review',
        traceActRepeatedErr: 'Error cap',
        traceActUserMsg: 'User steer',
        traceActCompleted: 'Done',
        liveWorkingAria: (phase, model) => `Running: ${phase} · ${model}`,
        routeUnavailable: (provider, model) => `Saved route (${provider} / ${model}) is currently unavailable or its provider plugin is disabled. Please choose another model.`,
        feedbackTitle: 'Feedback & Diagnostics',
        feedbackSub: 'Report bugs or slowness with a sanitized diagnostic bundle, or opt in to anonymous turn metrics to help improve the plugin.',
        feedbackCatBug: 'Bug report',
        feedbackCatSlow: 'Slowness',
        feedbackCatFeature: 'Feature idea',
        feedbackPlaceholder: 'Describe what happened or what you suggest (no chat content or local paths are included)…',
        feedbackIncludeDiag: 'Include sanitized diagnostics (plugin version, model pair, recent numeric turn metrics)',
        feedbackPreviewShow: 'Preview diagnostics',
        feedbackPreviewHide: 'Hide preview',
        feedbackPreviewLoading: 'Generating sanitized diagnostics…',
        feedbackSendDirect: 'Submit feedback',
        feedbackSending: 'Submitting…',
        feedbackSent: 'Feedback received, thank you!',
        feedbackSentWithLink: 'Feedback submitted and Issue created, thank you!',
        feedbackOpenGithub: 'Open GitHub Issue (pre-filled)',
        feedbackCopy: 'Copy sanitized report',
        feedbackCopied: 'Copied to clipboard',
        feedbackCopyFailed: 'Copy failed — please copy from the preview box above',
        feedbackEmpty: 'Please enter a message or include diagnostics',
        feedbackNoEndpoint: 'No direct relay endpoint configured yet — use GitHub Issue or Copy sanitized report',
        feedbackSendFailed: (detail) => `Submit failed: ${detail}`,
        telemetryTitle: 'Share anonymous usage metrics (off by default)',
        telemetryHint: 'Sends numeric per-turn metrics only (version, preset, model names, duration, step counts, truncation/gate hits). Never sends prompts, code, commands, or local paths.',
        telemetryEndpointLabel: 'Feedback / Telemetry relay URL (optional self-hosted Cloudflare Worker)',
        telemetryEndpointPlaceholder: 'https://your-worker.workers.dev',
        telemetryLastSent: (time) => `Last telemetry sent · ${time}`,
        telemetryLastFailed: (detail) => `Last telemetry failed: ${detail}`,
        versionTag: (v) => `v${v}`,
        swapRoles: '⇄ Swap Plan / Exec',
        swapRolesTitle: 'Atomically swap Planner and Executor models and their fallback chains',
        swapRolesDone: 'Swapped Planner and Executor models',
        flowPlan: 'Plan',
        flowExec: 'Exec',
        flowReview: 'Review',
        flowFallbackToPlanner: 'Uses Planner',
        flowReviewOff: 'Final review off',
        ctxBadge: (w) => `${w} ctx`,
        fallbackCountBadge: (n) => `${n} fallback${n === 1 ? '' : 's'}`,
        fallbackExpand: (n) => (n > 0 ? `Show fallbacks (${n})` : '+ Add fallback'),
        fallbackCollapse: 'Hide fallbacks',
        roleClearFromMenu: 'Disable reviewer',
        presetAgileSub: '15 steps · ultra-fast dual-brain',
        presetBalancedSub: '20-step check · 2-err handback · fast',
        presetStrictSub: '20 steps · gate + audit · clean lens',
        presetAutonomousSub: '35 steps · gate + audit · strong fallback',
        strongCapHint: (n) => `Strong-tier hard circuit-breaker cap: ${n} steps (auto-derived from max execute steps)`,
        gateTimeoutSec: 'Gate command timeout (sec)',
        resetGuardrails: 'Reset guardrails',
        resetGuardrailsDone: 'Restored Balanced guardrail defaults',
        recentTitle: 'Recent runs overview',
        recentSub: 'Persisted across restarts (last 30 turns, numeric metrics only — no prompts or paths).',
        recentEmpty: 'No multi-brain turns recorded yet.',
        kpiTurns: 'Turns',
        kpiAvgDur: 'Avg duration',
        kpiHandoffs: 'Avg handoffs',
        kpiAlerts: 'FB/Trunc/Gate/Loop',
        colOutcome: 'Outcome',
        colDuration: 'Duration',
        colSteps: 'Steps (P/E/R)',
        colTier: 'Tier',
        colAlerts: 'Alerts',
        tierFast: 'Fast',
        tierStrong: 'Strong',
        relayTestBtn: 'Test relay',
        relayTesting: 'Testing…',
        relayOk: (ms, status) => `Reachable · HTTP ${status} · ${ms}ms`,
        relayOkProxy: (ms, status) => `Reachable via proxy · HTTP ${status} · ${ms}ms`,
        relayFail: (detail) => `Failed: ${detail}`,
        relayResetDefault: 'Use default URL',
        copyConfigBtn: 'Copy config JSON',
        copyConfigDone: 'Copied sanitized config JSON (excludes installId & local paths)',
        quickPresetLabel: 'Preset',
        livePopoverTitle: 'Live relay status',
        liveElapsed: (t) => `Elapsed ${t}`,
        livePipeline: 'Pipeline',
        liveStepProgress: (cur, max) => `${cur} / ${max}`,
        liveNoTrace: 'No handoffs recorded in this turn yet',
        liveClose: 'Close',
        tabModels: 'Models & Profiles',
        tabGuardrails: 'Guardrails & Project',
        tabAnalytics: 'Analytics & Rollback',
        tabFeedback: 'Feedback & Diagnostics',
        onboardTitle: 'Quick start (3 steps to activate)',
        onboardStep1: 'Pick Planner model',
        onboardStep2: 'Pick Executor model',
        onboardStep3: 'Turn on Multi-brain',
        profilesTitle: 'Profiles',
        profilesPlaceholder: 'Profile name (e.g. Fast dev)',
        profileSaveBtn: 'Save profile',
        profileDeleteAria: 'Delete profile',
        profileApplied: (name) => `Switched to profile "${name}"`,
        profileSaved: (name) => `Saved profile "${name}"`,
        profileDeleted: 'Profile deleted',
        quickProfileLabel: 'Profile',
        healthHealthy: 'Healthy',
        healthDegraded: 'Degraded',
        healthCooldown: (sec) => `Cooldown ${sec}s`,
        clearCooldownBtn: 'Clear cooldown',
        cooldownCleared: 'Cleared all route cooldowns',
        maskingTitle: 'Observation Masking (phase-boundary)',
        maskingHint: 'Off by default to keep append-only KV-cache stability; enable only for very long sessions near context limits.',
        allowStrongTitle: 'Allow Planner to take over execution (advanced)',
        allowStrongHint: 'Off by default: Planner stays read-only and Executor actually builds (matches Antigravity dual-brain speed).',
        legacySlowBanner: 'Your saved config has legacy slow switches enabled (final review / gate / masking / strong fallback).',
        legacySlowApplyBtn: 'Switch to Antigravity Fast Dual-Brain',
        legacySlowApplied: 'Switched to Antigravity fast dual-brain defaults',
        doomLoopTitle: 'Doom-Loop & File-Thrash Shield',
        doomLoopHint: 'Detects repeated tool calls, rapid single-file oscillation, or read-only spins: nudges once, then trips back to planning.',
        cleanLensTitle: 'Clean Review Lens',
        cleanLensHint: 'Folds noisy execution chatter during review so the reviewer focuses on request, plan, host diff, and fresh screenshots (on by default in Strict).',
        planApprovalTitle: 'Plan Approval Gate',
        planApprovalHint: 'Pause before executing a handed-off plan so you can approve or tweak it first (off by default).',
        approvalOff: 'Off (auto)',
        approvalMajor: 'Major tasks only',
        approvalAlways: 'Always ask',
        phaseAwaitingApproval: 'Awaiting approval',
        traceActAwaitApproval: 'Await approval',
        traceActApprovalGranted: 'Approved',
        traceActApprovalRevised: 'Revised',
        traceActDoomLoop: 'Doom-loop cap',
        projectCfgTitle: 'Project config (.dsh/orchestrator.json)',
        projectCfgHint: 'Allow workspace-level overrides for verification commands, preset, and extra rules without leaking across repos.',
        projectCfgActive: (file) => `Active: ${file}`,
        projectCfgNone: 'No .dsh/orchestrator.json detected in current workspace (using global config)',
        projectCfgInitBtn: 'Generate template',
        projectCfgCreated: (file) => `Created template: ${file}`,
        kpiCacheHit: 'Avg cache hit',
        roleShareTitle: 'Role time share',
        exportReportBtn: 'Export report',
        exportReportDone: 'Copied sanitized benchmark Markdown',
        clearHistoryBtn: 'Clear history',
        historyCleared: 'Cleared persisted turn history',
        colCacheHit: 'Cache hit',
        checkpointsTitle: 'Git checkpoints timeline',
        checkpointsSub: 'Keeps up to 5 non-intrusive snapshots (creates a backup snapshot before every rollback).',
        checkpointsEmpty: 'No Git checkpoints recorded yet.',
        cpDiffBtn: 'View Diff',
        cpDiffHide: 'Hide Diff',
        cpRollbackBtn: 'Rollback',
        cpRollbackConfirm: 'Confirm?',
        cpRollbackDone: (hash) => `Rolled back to ${hash}`,
        cpBackupNote: (hash) => ` (backup saved: ${hash})`,
        importConfigBtn: 'Import config JSON',
        importConfigApply: 'Validate & import',
        importConfigPlaceholder: 'Paste exported sanitized config JSON (telemetry ID is never overwritten)…',
        importConfigDone: 'Imported and saved config',
        importConfigInvalid: 'Invalid JSON — please check and retry',
        hooksCoexistNote: 'dsh-safety-hooks detected — running harmoniously with zero conflicts',
        liveSteerPlanBtn: 'Steer to Plan',
        liveApprovePlanBtn: 'Approve & Run',
        liveActionDone: 'Control action sent',
        liveActionFailed: 'Action failed — please retry',
        liveDoomAlert: (n) => `${n} doom-loop(s) intercepted`,
        liveCurrentStage: 'Active stage',
        liveMetricsLine: (parts) => parts.join(' · '),
        liveToolWaitHint: (t) => ` (incl. ${t} tool/QA wait)`,
        projectCfgNoWorkspace: 'No active workspace detected (open a project session first)',
        pluginRecordFallbackWarn: 'Warning: workflow events fell back to in-memory trace; live projection updates may be stale.',
        maskedCharsHint: (k) => `${k}K chars masked`,
      },
    }

    let language = detectLanguage()
    let text = COPY[language]
    const localeListeners = new Set()

    function subscribeLocale(listener) {
      localeListeners.add(listener)
      return () => localeListeners.delete(listener)
    }

    function adoptLanguage(next) {
      if (next === language) return
      language = next
      text = COPY[language]
      for (const listener of localeListeners) listener()
    }

    /**
     * Re-read the page when the app language changes: the page keeps its own
     * dictionary so it never depends on another plugin's locale namespace.
     * @returns {object} the active dictionary.
     */
    function useLocale() {
      const [, bump] = useState(0)
      useEffect(() => subscribeLocale(() => { bump((value) => value + 1) }), [])
      return text
    }

    // ------------------------------------------------------------- transport

    /**
     * POST one operation to the Host route. A structured Host rejection keeps
     * its `code` and `problems` so the page can localize them.
     * @param {object} payload - request body.
     * @returns {Promise<object>} the `value` of a successful reply.
     */
    async function postState(payload) {
      const response = await fetch(STATE_ROUTE, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!response.ok) {
        if (response.status === 404) {
          const error = new Error('orchestrator/host-disabled')
          error.details = { code: 'orchestrator/host-disabled' }
          throw error
        }
        throw new Error(`HTTP ${response.status}`)
      }
      let body
      try {
        body = await response.json()
      } catch {
        throw new Error(text.unknownOp)
      }
      if (body?.ok !== true) {
        const error = new Error(body?.error?.code ?? 'request-failed')
        error.details = body?.error
        throw error
      }
      return body.value
    }

    /**
     * Turn a Host rejection into one localized sentence.
     * @param {Error & {details?: object}} error - thrown failure.
     * @returns {string} display text.
     */
    function describeError(error) {
      const details = error?.details
      if (details !== undefined && details !== null) {
        if (Array.isArray(details.problems)) {
          const parts = details.problems.map((problem) => {
            const [code, value] = String(problem).split(':')
            if (code === 'planner-missing') return text.invalidRoute.plannerMissing
            if (code === 'executor-missing') return text.invalidRoute.executorMissing
            if (code === 'provider-unavailable') return text.invalidRoute.providerUnavailable(value ?? '')
            if (code === 'model-unavailable') return text.invalidRoute.modelUnavailable(value ?? '')
            if (code === 'virtual-role') return text.invalidRoute.virtualRole
            return code
          })
          return parts.join(language === 'zh' ? '；' : '; ')
        }
        if (details.code === 'orchestrator/unknown-op') return text.unknownOp
        if (details.code === 'orchestrator/host-disabled') return text.hostDisabled
        if (details.code === 'orchestrator/feedback-no-endpoint') return text.feedbackNoEndpoint
        if (details.code === 'orchestrator/feedback-empty') return text.feedbackEmpty
        if (details.code === 'orchestrator/feedback-send-failed') return text.feedbackSendFailed(String(details.detail ?? ''))
      }
      const message = typeof error?.message === 'string' ? error.message : ''
      return message === '' ? text.unknownOp : message
    }

    /**
     * Localize the Host's `applied` record.
     * @param {object | undefined} applied - `{ at, ok, code, detail }`.
     * @returns {string} display text, empty when nothing was applied.
     */
    function describeApplied(applied) {
      if (applied?.code === 'planner-default-applied') return text.appliedDefault
      if (applied?.code === 'planner-default-failed') return text.appliedFailed(String(applied.detail ?? ''))
      return ''
    }

    /**
     * Localize the Host's storage issue.
     * @param {object | undefined} issue - `{ code, detail }`.
     * @returns {string} display text, empty when storage is healthy.
     */
    function describeStorage(issue) {
      if (issue?.code === undefined) return ''
      const entry = text.storageIssue[issue.code]
      if (entry === undefined) return ''
      return typeof entry === 'function' ? entry(String(issue.detail ?? '')) : entry
    }

    // --------------------------------------------------------------- catalog

    /** Catalog listeners, so a provider change refreshes every mounted page. */
    const catalogListeners = new Set()
    let catalogCache = { at: 0, value: undefined, pending: undefined }

    function subscribeCatalog(listener) {
      catalogListeners.add(listener)
      return () => catalogListeners.delete(listener)
    }

    async function readCatalog(force) {
      const now = Date.now()
      if (!force && catalogCache.value !== undefined && now - catalogCache.at < 30_000) return catalogCache.value
      if (catalogCache.pending !== undefined) return catalogCache.pending
      catalogCache.pending = (async () => {
        try {
          const modelsSvc = modelsRemote ?? pluginContext?.remote?.models
          const sessionSvc = sessionRemote ?? pluginContext?.remote?.session
          let value
          if (typeof modelsSvc?.catalog === 'function') {
            try {
              const res = await modelsSvc.catalog()
              if (res?.ok === true && Array.isArray(res.value?.groups) && res.value.groups.length > 0) value = res.value
            } catch {
              // Fall through to session.modelCatalog / host catalog.
            }
          }
          if (value === undefined && typeof sessionSvc?.modelCatalog === 'function') {
            try {
              const res = await sessionSvc.modelCatalog()
              if (res?.ok === true && Array.isArray(res.value?.groups) && res.value.groups.length > 0) value = res.value
            } catch {
              // Fall through to host catalog.
            }
          }
          if (value === undefined) {
            const hostValue = await postState({ op: 'catalog' })
            if (Array.isArray(hostValue?.groups)) value = hostValue
          }
          if (value === undefined) throw new Error(text.catalogFailed)
          catalogCache = { at: Date.now(), value, pending: undefined }
          return value
        } finally {
          catalogCache.pending = undefined
        }
      })()
      return catalogCache.pending
    }

    function invalidateCatalog() {
      catalogCache = { at: 0, value: undefined, pending: undefined }
      for (const listener of catalogListeners) listener()
    }

    // ------------------------------------------------------------- utilities

    /**
     * Display name for one route, falling back to the raw id.
     * @param {object | null | undefined} route - `{ provider, model }`.
     * @param {object | null} catalog - live catalog.
     * @returns {string} readable name.
     */
    function routeLabel(route, catalog) {
      if (route === null || route === undefined) return text.unset
      const group = catalog?.groups?.find((entry) => entry.id === route.provider)
      const model = group?.models?.find((entry) => entry.id === route.model)
      return model?.name ?? route.name ?? route.model
    }

    /**
     * Provider display name for one route.
     * @param {object | null | undefined} route - `{ provider }`.
     * @param {object | null} catalog - live catalog.
     * @returns {string} readable provider name.
     */
    function providerLabel(route, catalog) {
      if (route === null || route === undefined) return ''
      const group = catalog?.groups?.find((entry) => entry.id === route.provider)
      return group?.name ?? route.provider
    }

    function formatTime(at) {
      try {
        return new Intl.DateTimeFormat(language === 'zh' ? 'zh-CN' : 'en-US', {
          hour: '2-digit',
          minute: '2-digit',
        }).format(new Date(at))
      } catch {
        return ''
      }
    }

    function formatCtxShort(cw) {
      if (typeof cw !== 'number' || !Number.isFinite(cw) || cw <= 0) return ''
      return cw >= 1_000_000
        ? `${(cw / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
        : `${Math.round(cw / 1000)}K`
    }

    function formatElapsed(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '0:00'
      const totalSec = Math.floor(ms / 1000)
      if (totalSec < 60) return `0:${String(totalSec).padStart(2, '0')}`
      const min = Math.floor(totalSec / 60)
      const sec = totalSec % 60
      if (min < 60) return `${min}m${String(sec).padStart(2, '0')}s`
      const hr = Math.floor(min / 60)
      const remMin = min % 60
      return `${hr}h${String(remMin).padStart(2, '0')}m`
    }

    function formatMetricDuration(ms) {
      const num = Number(ms || 0)
      if (!Number.isFinite(num) || num < 0) return '0s'
      if (num < 60_000) return `${(num / 1000).toFixed(1)}s`
      const totalSec = Math.round(num / 1000)
      const hr = Math.floor(totalSec / 3600)
      const min = Math.floor((totalSec % 3600) / 60)
      const sec = totalSec % 60
      if (hr > 0) return min > 0 ? `${hr}h${min}m` : `${hr}h`
      return sec > 0 ? `${min}m${sec}s` : `${min}m`
    }

    function mergeDocPatch(base, patch) {
      const next = { ...(base ?? {}), ...(patch ?? {}) }
      if (patch?.limits) next.limits = { ...(base?.limits ?? {}), ...patch.limits }
      if (patch?.verificationGate) next.verificationGate = { ...(base?.verificationGate ?? {}), ...patch.verificationGate }
      if (patch?.telemetry) next.telemetry = { ...(base?.telemetry ?? {}), ...patch.telemetry }
      return next
    }

    function NumberField(props) {
      const { value, min, max, onChange, fieldKey, label } = props
      const focusedRef = useRef(false)
      const [draft, setDraft] = useState(String(value ?? ''))

      useEffect(() => {
        if (!focusedRef.current) setDraft(String(value ?? ''))
      }, [value])

      const clamp = (n) => Math.max(min, Math.min(max, Math.round(n)))

      return h(Field, { fieldKey, label }, h('input', {
        className: 'orc-input',
        type: 'number',
        min,
        max,
        value: draft,
        onFocus: () => { focusedRef.current = true },
        onChange: (e) => {
          const raw = e.target.value
          setDraft(raw)
          if (raw.trim() === '') return
          const parsed = Number(raw)
          if (Number.isFinite(parsed) && parsed >= min && parsed <= max) {
            onChange(Math.round(parsed))
          }
        },
        onBlur: () => {
          focusedRef.current = false
          const parsed = Number(draft)
          const next = Number.isFinite(parsed) && draft.trim() !== '' ? clamp(parsed) : clamp(Number(value ?? min))
          setDraft(String(next))
          if (next !== value) onChange(next)
        },
      }))
    }

    // ---------------------------------------------------------------- pieces

    /**
     * Minimal switch matching the host's own control semantics: a real button
     * with `role="switch"`, so Space/Enter and focus behave natively.
     * @param {{checked: boolean, disabled?: boolean, label: string, describedBy?: string, onChange: (next: boolean) => void}} props
     * @returns {object} switch element.
     */
    function Switch(props) {
      const { checked, disabled, label, describedBy, onChange } = props
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': checked ? 'true' : 'false',
        'aria-label': label,
        ...(describedBy === undefined ? {} : { 'aria-describedby': describedBy }),
        className: 'orc-switch',
        'data-on': checked ? 'true' : 'false',
        disabled: disabled === true,
        onClick: () => { if (disabled !== true) onChange(!checked) },
      })
    }

    /**
     * One labelled control cell. The control is cloned with a key because it is
     * rendered inside an array beside the label.
     * @param {{label: string, children: object}} props
     * @returns {object} field element.
     */
    function Field(props) {
      return h('label', { className: 'orc-field', key: props.fieldKey }, [
        h('span', { className: 'orc-field-label', key: 'label' }, props.label),
        React.cloneElement(props.children, { key: 'control' }),
      ])
    }

    /**
     * Native select with the chevron drawn by the wrapper. The empty option is
     * disabled unless the caller allows clearing: a model role can never be
     * cleared, so its control must not show a placeholder while the document
     * still holds a route. The reasoning-effort control is the exception — it
     * returns to "model default" by choosing the empty entry.
     * @param {{value: string, options: Array<{value: string, label: string}>, placeholder?: string, disabled?: boolean, clearable?: boolean, onChange: (value: string) => void}} props
     * @returns {object} select element.
     */
    function Picker(props) {
      const { value, options, placeholder, disabled, clearable, onChange } = props
      return h('span', { className: 'orc-picker' }, h('select', {
        className: 'orc-select',
        value,
        disabled: disabled === true,
        onChange: (event) => { onChange(event.target.value) },
      }, [
        placeholder === undefined
          ? null
          : h('option', { value: '', key: '__none', disabled: clearable !== true }, placeholder),
        ...options.map((option) => h('option', { value: option.value, key: option.value }, option.label)),
      ]))
    }

    /**
     * One model role: picker row, role footnote, and the exact-route summary.
     * @param {object} props - role descriptor and callbacks.
     * @returns {object} role card.
     */
    const PRESET_DEFS = {
      agile: { maxExecSteps: 15, maxConsecutiveErrorSteps: 2, planNudgeSteps: 4, maxReviewRounds: 1, requireFinalReview: false, verificationGateEnabled: false, cleanReviewLens: false, observationMasking: false, allowStrongFallback: false },
      balanced: { maxExecSteps: 20, maxConsecutiveErrorSteps: 2, planNudgeSteps: 5, maxReviewRounds: 2, requireFinalReview: false, verificationGateEnabled: false, cleanReviewLens: false, observationMasking: false, allowStrongFallback: false },
      strict: { maxExecSteps: 20, maxConsecutiveErrorSteps: 2, planNudgeSteps: 6, maxReviewRounds: 3, requireFinalReview: true, verificationGateEnabled: true, cleanReviewLens: true, observationMasking: true, allowStrongFallback: false },
      autonomous: { maxExecSteps: 35, maxConsecutiveErrorSteps: 3, planNudgeSteps: 8, maxReviewRounds: 2, requireFinalReview: true, verificationGateEnabled: true, cleanReviewLens: false, observationMasking: true, allowStrongFallback: true },
    }

    function presetFinalReview(id) {
      return PRESET_DEFS[id]?.requireFinalReview === true
    }

    function detectMatchingPreset(doc) {
      if (!doc) return 'custom'
      const l = doc.limits ?? {}
      const gateOn = doc.verificationGate?.enabled === true
      const finalOn = doc.requireFinalReview === true
      for (const [id, p] of Object.entries(PRESET_DEFS)) {
        if (
          l.maxExecSteps === p.maxExecSteps
          && l.maxConsecutiveErrorSteps === p.maxConsecutiveErrorSteps
          && l.planNudgeSteps === p.planNudgeSteps
          && l.maxReviewRounds === p.maxReviewRounds
          && finalOn === presetFinalReview(id)
          && gateOn === p.verificationGateEnabled
        ) {
          return id
        }
      }
      return 'custom'
    }

    function FallbackList(props) {
      const T = useLocale()
      const { list, primary, catalog, onChange } = props
      const currentList = list ?? []
      const [expanded, setExpanded] = useState(currentList.length > 0)
      useEffect(() => {
        if (currentList.length > 0) setExpanded(true)
      }, [currentList.length])
      const groups = orderProviders((catalog?.groups ?? []).filter((entry) => entry.id !== VIRTUAL_PROVIDER))
      const isTaken = (providerId, modelId) => (
        (primary?.provider === providerId && primary?.model === modelId)
        || currentList.some((r) => r.provider === providerId && r.model === modelId)
      )
      const options = groups.flatMap((g) => g.models
        .filter((m) => !isTaken(g.id, m.id))
        .map((m) => ({
          value: `${g.id}\0${m.id}`,
          label: `${g.name} / ${m.name}`,
          route: { provider: g.id, model: m.id, name: m.name },
        })))
      const addRoute = (encoded) => {
        if (!encoded) return
        const found = options.find((o) => o.value === encoded)
        if (!found) return
        const next = [...currentList]
        if (isTaken(found.route.provider, found.route.model)) return
        next.push(found.route)
        onChange(next.slice(0, 5))
      }
      const removeAt = (idx) => {
        const next = [...currentList]
        next.splice(idx, 1)
        onChange(next)
      }
      const moveItem = (idx, delta) => {
        const target = idx + delta
        if (target < 0 || target >= currentList.length) return
        const next = [...currentList]
        const [moved] = next.splice(idx, 1)
        next.splice(target, 0, moved)
        onChange(next)
      }
      const setEffortAt = (idx, effortId) => {
        const next = currentList.map((item, i) => {
          if (i !== idx) return item
          const base = { provider: item.provider, model: item.model, ...(item.name === undefined ? {} : { name: item.name }) }
          return effortId === '' ? base : { ...base, reasoningEffort: effortId }
        })
        onChange(next)
      }
      return h('div', { className: 'orc-fb-wrap' }, [
        h('div', { className: 'orc-fb-toggle-row', key: 'head' }, [
          h('div', { className: 'orc-fb-head', key: 'texts' }, [
            h('span', { className: 'orc-sync-title', key: 'title' }, T.fallbackTitle),
            expanded ? h('span', { className: 'orc-hint', key: 'hint' }, T.fallbackHint) : null,
          ]),
          h('button', {
            key: 'toggle',
            type: 'button',
            className: 'orc-apply orc-fb-toggle',
            onClick: () => { setExpanded((v) => !v) },
          }, expanded ? T.fallbackCollapse : T.fallbackExpand(currentList.length)),
        ]),
        expanded
          ? h('div', { className: 'orc-fb-list', key: 'list' }, [
          ...currentList.length === 0
            ? [h('span', { className: 'orc-hint', key: 'empty' }, T.fallbackEmpty)]
            : currentList.map((item, idx) => {
              const g = catalog?.groups?.find((entry) => entry.id === item.provider)
              const m = g?.models?.find((entry) => entry.id === item.model)
              const efforts = m?.reasoning?.efforts ?? []
              const pName = providerLabel(item, catalog)
              const mName = routeLabel(item, catalog)
              return h('div', { className: 'orc-fb-item', key: `${item.provider}/${item.model}` }, [
                h('span', { className: 'orc-fb-name', key: 'label', title: `${pName} · ${mName}` }, `${idx + 1}. ${pName ? `${pName} · ` : ''}${mName}`),
                efforts.length > 0
                  ? h('span', { className: 'orc-picker orc-fb-effort', key: 'effort' }, h('select', {
                    className: 'orc-select orc-fb-select',
                    value: item.reasoningEffort ?? '',
                    'aria-label': T.fallbackEffortAria(mName),
                    onChange: (event) => setEffortAt(idx, event.target.value),
                  }, [
                    h('option', { value: '', key: '__default' }, T.effortDefaultShort),
                    ...efforts.map((level) => h('option', { value: level.id, key: level.id }, level.name)),
                  ]))
                  : null,
                currentList.length > 1
                  ? h('span', { className: 'orc-fb-moves', key: 'moves' }, [
                    h('button', {
                      key: 'up',
                      type: 'button',
                      className: 'orc-fb-move',
                      disabled: idx === 0,
                      'aria-label': T.fallbackMoveUp,
                      onClick: () => moveItem(idx, -1),
                    }, '↑'),
                    h('button', {
                      key: 'down',
                      type: 'button',
                      className: 'orc-fb-move',
                      disabled: idx === currentList.length - 1,
                      'aria-label': T.fallbackMoveDown,
                      onClick: () => moveItem(idx, 1),
                    }, '↓'),
                  ])
                  : null,
                h('button', {
                  key: 'rm',
                  type: 'button',
                  className: 'orc-fb-rm',
                  'aria-label': T.fallbackRemove,
                  onClick: () => removeAt(idx),
                }, '×'),
              ])
            }),
          currentList.length < 5
            ? h('span', { className: 'orc-picker orc-fb-add', key: 'add' }, h('select', {
              className: 'orc-select',
              value: '',
              'aria-label': T.fallbackAdd,
              onChange: (event) => {
                addRoute(event.target.value)
                event.target.value = ''
              },
            }, [
              h('option', { value: '', key: '__add' }, T.fallbackAdd),
              ...options.map((o) => h('option', { value: o.value, key: o.value }, o.label)),
            ]))
            : null,
        ])
          : null,
      ])
    }

    function RoleCard(props) {
      const T = useLocale()
      const { role, index, title, subtitle, accent, pill, route, catalog, active, optional, contextWindow, fallbackCount, onChange, footer } = props
      const groups = (catalog?.groups ?? []).filter((entry) => entry.id !== VIRTUAL_PROVIDER)
      const group = route === null || route === undefined
        ? undefined
        : groups.find((entry) => entry.id === route.provider)
      const model = group === undefined || route === null || route === undefined
        ? undefined
        : group.models.find((entry) => entry.id === route.model)
      const efforts = model?.reasoning?.efforts ?? []
      const routeMissing = catalog !== null && route !== null && route !== undefined && (group === undefined || model === undefined)

      const pickProvider = (providerId) => {
        const next = groups.find((entry) => entry.id === providerId)
        if (next === undefined || next.models.length === 0) {
          onChange(null)
          return
        }
        const first = next.models[0]
        onChange({ provider: next.id, model: first.id, name: first.name })
      }

      const pickModel = (modelId) => {
        if (group === undefined || modelId === '') return
        const found = group.models.find((entry) => entry.id === modelId)
        if (found === undefined) return
        onChange({ provider: group.id, model: found.id, name: found.name })
      }

      const pickEffort = (effortId) => {
        if (route === null || route === undefined) return
        const base = { provider: route.provider, model: route.model, ...(route.name === undefined ? {} : { name: route.name }) }
        // Choosing the empty entry returns to the model's own default effort.
        onChange(effortId === '' ? base : { ...base, reasoningEffort: effortId })
      }

      return h('section', {
        id: `orc-card-${role}`,
        className: 'orc-role',
        'data-role': role,
        'data-active': active ? 'true' : 'false',
      }, [
        h('header', { className: 'orc-role-head', key: 'head' }, [
          h('span', {
            className: 'orc-step',
            key: 'step',
            style: { color: accent, borderColor: accent },
            'aria-hidden': 'true',
          }, String(index)),
          h('div', { className: 'orc-role-titles', key: 'titles' }, [
            h('span', { className: 'orc-role-title', key: 'title' }, [
              title,
              active
                ? h('span', { className: 'orc-pill', key: 'pill' }, pill)
                : null,
            ]),
            h('span', { className: 'orc-role-sub', key: 'sub' }, subtitle),
          ]),
          h('span', { className: 'orc-route', key: 'route' }, [
            h('span', { className: 'orc-route-name', key: 'name' }, routeLabel(route, catalog)),
            h('span', { className: 'orc-route-provider', key: 'provider' }, providerLabel(route, catalog)),
            (formatCtxShort(contextWindow) || (fallbackCount ?? 0) > 0)
              ? h('span', { className: 'orc-route-badges', key: 'badges' }, [
                formatCtxShort(contextWindow)
                  ? h('span', { className: 'orc-mini-badge', key: 'ctx' }, T.ctxBadge(formatCtxShort(contextWindow)))
                  : null,
                (fallbackCount ?? 0) > 0
                  ? h('span', { className: 'orc-mini-badge', key: 'fb' }, T.fallbackCountBadge(fallbackCount))
                  : null,
              ])
              : null,
            optional && route !== null && route !== undefined
              ? h('button', {
                key: 'clear',
                type: 'button',
                className: 'orc-apply orc-role-clear',
                onClick: () => { onChange(null) },
              }, T.reviewerClear)
              : null,
          ]),
        ]),
        h('div', { className: 'orc-fields', key: 'fields' }, [
          h(Field, { key: 'provider', fieldKey: 'provider', label: T.provider }, h(Picker, {
            value: route?.provider ?? '',
            options: groups.map((entry) => ({ value: entry.id, label: entry.name })),
            placeholder: T.chooseProvider,
            onChange: pickProvider,
          })),
          h(Field, { key: 'model', fieldKey: 'model', label: T.model }, h(Picker, {
            value: route?.model ?? '',
            options: (group?.models ?? []).map((entry) => ({ value: entry.id, label: entry.name })),
            placeholder: T.chooseModel,
            disabled: group === undefined,
            onChange: pickModel,
          })),
          efforts.length === 0
            ? null
            : h(Field, { key: 'effort', fieldKey: 'effort', label: T.effort }, h(Picker, {
              value: route?.reasoningEffort ?? '',
              options: efforts.map((entry) => ({ value: entry.id, label: entry.name })),
              placeholder: T.effortDefault,
              clearable: true,
              onChange: pickEffort,
            })),
        ]),
        routeMissing
          ? h('p', {
            className: 'orc-hint',
            key: 'missing-route',
            role: 'alert',
            style: { color: 'var(--dsw-alias-state-error-primary)' },
          }, T.routeUnavailable(route.provider, route.name ?? route.model))
          : null,
        footer === undefined ? null : h('div', { className: 'orc-role-foot', key: 'foot' }, footer),
      ])
    }

    // ------------------------------------------------- shared menu state

    /** Plugin document shared by the menu rows and the picker overlay. */
    let docCache = { at: 0, value: undefined, pending: undefined }
    const docListeners = new Set()

    function subscribeDoc(listener) {
      docListeners.add(listener)
      return () => docListeners.delete(listener)
    }

    function publishDoc(value) {
      docCache = { at: Date.now(), value, pending: undefined }
      for (const listener of docListeners) listener()
    }

    async function readDoc(force) {
      const now = Date.now()
      if (!force && docCache.value !== undefined && now - docCache.at < 5000) return docCache.value
      if (docCache.pending !== undefined) return docCache.pending
      docCache.pending = postState({ op: 'read' }).then((value) => {
        publishDoc(value)
        return value
      }).finally(() => { docCache.pending = undefined })
      return docCache.pending
    }

    function useDoc() {
      const [, bump] = useState(0)
      useEffect(() => subscribeDoc(() => { bump((value) => value + 1) }), [])
      return docCache.value
    }

    /** One open role picker request; lives at module scope so the host menu can unmount. */
    let pickerRequest = null
    const pickerListeners = new Set()

    function subscribePicker(listener) {
      pickerListeners.add(listener)
      return () => pickerListeners.delete(listener)
    }

    function openPicker(request) {
      pickerRequest = request
      for (const listener of pickerListeners) listener()
    }

    function closePicker() {
      if (pickerRequest === null) return
      pickerRequest = null
      for (const listener of pickerListeners) listener()
    }

    function usePickerRequest() {
      return useSyncExternalStore(subscribePicker, () => pickerRequest)
    }

    /** Portal to the document body when react-dom is resolvable; render in place otherwise. */
    function portal(node) {
      try {
        const dom = require('react-dom')
        if (typeof dom?.createPortal === 'function') return dom.createPortal(node, document.body)
      } catch {
        // Fall through to in-place rendering inside the overlay layer.
      }
      return node
    }

    /** The selection the host menu itself displays for this Session. */
    function currentSelection(projection, catalog, doc) {
      const next = projection?.next ?? null
      const lastUsed = projection?.lastUsed ?? null
      return next ?? catalog?.default ?? doc?.defaultValue ?? lastUsed ?? null
    }

    function orderProviders(groups) {
      const rank = (id) => (id === 'deepseek-account' ? 0 : id === 'deepseek-official' ? 1 : 2)
      return (groups ?? [])
        .map((group, index) => ({ group, index }))
        .sort((left, right) => (rank(left.group.id) - rank(right.group.id)) || (left.index - right.index))
        .map((entry) => entry.group)
    }

    function ChevronRightIcon() {
      return h('svg', { width: 12, height: 12, viewBox: '0 0 12 12', fill: 'none', 'aria-hidden': 'true' },
        h('path', { d: 'M4.5 2.5L8 6l-3.5 3.5', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }

    function CheckIcon() {
      return h('svg', { width: 14, height: 14, viewBox: '0 0 14 14', fill: 'none', 'aria-hidden': 'true' },
        h('path', { d: 'M3 7.2L5.8 10l5.2-6', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }

    function ClearIcon() {
      return h('svg', { width: 12, height: 12, viewBox: '0 0 12 12', fill: 'none', 'aria-hidden': 'true' },
        h('path', { d: 'M3.2 3.2l5.6 5.6M8.8 3.2l-5.6 5.6', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }))
    }

    function effortLabelOf(route, model, short) {
      const id = route?.reasoningEffort
      if (id === undefined || id === '') return short ? text.effortDefaultShort : text.effortDefault
      return model?.reasoning?.efforts?.find((entry) => entry.id === id)?.name ?? id
    }

    function roleValueLabel(route, catalog) {
      const label = routeLabel(route, catalog)
      const group = catalog?.groups?.find((entry) => entry.id === route?.provider)
      const model = group?.models?.find((entry) => entry.id === route?.model)
      return model?.reasoning === undefined ? label : `${label} · ${effortLabelOf(route, model, true)}`
    }

    function baseRoute(route) {
      return {
        provider: route.provider,
        model: route.model,
        ...(route.name === undefined ? {} : { name: route.name }),
      }
    }

    function formatDurationShort(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 1000) return ''
      const sec = Math.round(ms / 1000)
      if (sec < 60) return `${sec}s`
      const min = Math.floor(sec / 60)
      const rem = sec % 60
      return rem === 0 ? `${min}m` : `${min}m${rem}s`
    }

    function tracePhaseLabel(phase, tier, T) {
      const locale = T ?? (typeof tier === 'object' && tier !== null ? tier : text)
      const tierVal = typeof tier === 'string' ? tier : undefined
      if (phase === 'execute') return tierVal === 'strong' ? locale.phaseExecStrong : locale.phaseExec
      if (phase === 'review') return locale.phaseAdvReview
      return locale.phasePlan
    }

    function traceActionLabel(action, T) {
      switch (action) {
        case 'handoff': return T.traceActHandoff
        case 'escalate-strong': return T.traceActEscalateStrong
        case 'submit-review': return T.traceActSubmitReview
        case 'revise': return T.traceActRevise
        case 'escalate': return T.traceActEscalate
        case 'review-limit': return T.traceActReviewLimit
        case 'executor-handback': return T.traceActHandback
        case 'scheduled-review': return T.traceActScheduled
        case 'strong-step-cap': return T.traceActStrongCap
        case 'doom-loop': return T.traceActDoomLoop
        case 'await-approval': return T.traceActAwaitApproval
        case 'approval-granted': return T.traceActApprovalGranted
        case 'approval-revised': return T.traceActApprovalRevised
        case 'repeated-errors': return T.traceActRepeatedErr
        case 'user-message': return T.traceActUserMsg
        case 'completed': return T.traceActCompleted
        default: return action ?? ''
      }
    }

    function routeKeyForHealth(route) {
      if (!route || !route.provider || !route.model) return ''
      return `${route.provider}/${route.model}`
    }

    function healthOfRoute(doc, route) {
      const k = routeKeyForHealth(route)
      if (!k) return null
      return doc?.routeHealth?.[k] ?? null
    }

    function shortModelName(label) {
      if (typeof label !== 'string') return ''
      return label.replace(/\s*·\s*x\d+(?:\.\d+)?$/i, '').trim()
    }

    function resolveFallbackName(fallbackTo, catalog) {
      if (typeof fallbackTo !== 'string' || fallbackTo === '') return ''
      const slash = fallbackTo.indexOf('/')
      if (slash <= 0) return fallbackTo
      const providerId = fallbackTo.slice(0, slash)
      const modelId = fallbackTo.slice(slash + 1)
      const found = catalog?.groups?.find((g) => g.id === providerId)?.models?.find((m) => m.id === modelId)
      return found?.name ?? modelId
    }

    /** Anchor strictly above the trigger button so a popover never overlaps its own pill. */
    function placePopover(anchor) {
      const vw = window.innerWidth || 1280
      const vh = window.innerHeight || 800
      const margin = 12
      const maxW = Math.min(380, vw - margin * 2)
      const minW = Math.min(280, vw - margin * 2)
      const preferRight = anchor.right > 0 ? anchor.right : anchor.left + maxW
      const right = Math.max(margin, Math.min(vw - preferRight, vw - minW - margin))
      const anchorTop = anchor.top > 0 ? anchor.top : Math.max(margin, vh - 56)
      const bottom = Math.max(margin, vh - anchorTop + 8)
      const availAbove = Math.max(180, vh - bottom - margin)
      return {
        position: 'fixed',
        right: `${right}px`,
        bottom: `${bottom}px`,
        minWidth: `${minW}px`,
        maxWidth: `${maxW}px`,
        maxHeight: `${Math.min(480, availAbove)}px`,
      }
    }
    function placePanel(anchor) {
      const vw = window.innerWidth || 1280
      const vh = window.innerHeight || 800
      const margin = 12
      const maxW = Math.min(380, vw - margin * 2)
      const minW = Math.min(260, vw - margin * 2)
      const preferRight = anchor.right > 0 ? anchor.right : anchor.left + maxW
      const right = Math.max(margin, Math.min(vw - preferRight, vw - minW - margin))
      const anchorBottom = anchor.bottom > 0 ? anchor.bottom : anchor.top + 34
      const bottom = Math.max(margin, Math.min(vh - anchorBottom, vh - margin - 220))
      const availAbove = Math.max(200, vh - bottom - margin)
      return {
        position: 'fixed',
        right: `${right}px`,
        bottom: `${bottom}px`,
        minWidth: `${minW}px`,
        maxWidth: `${maxW}px`,
        maxHeight: `${Math.min(480, availAbove)}px`,
      }
    }

    /** The two rows appended to the host model menu while Orchestrator is the session's model. */
    function OrchestratorRoleOptions(props) {
      const T = useLocale()
      const doc = useDoc()
      const [catalog, setCatalog] = useState(null)
      const projection = typeof props.useProjection === 'function' ? props.useProjection('modelSelection') : undefined
      const wf = typeof props.useProjection === 'function' ? props.useProjection('orchestratorWorkflow') : undefined
      const addressed = typeof props.useSession === 'function' ? props.useSession((state) => state.subagent !== null) : false
      const listed = typeof props.useSessions === 'function'
        ? props.useSessions((state) => state.byId[props.sessionId]?.origin === 'subagent')
        : false

      useEffect(() => {
        let cancelled = false
        void readDoc(false).catch(() => { /* the rows simply stay hidden */ })
        void readCatalog(false).then((value) => { if (!cancelled) setCatalog(value) }).catch(() => {})
        const off = subscribeCatalog(() => {
          void readCatalog(true).then((value) => { if (!cancelled) setCatalog(value) }).catch(() => {})
        })
        return () => { cancelled = true; off() }
      }, [])

      if (addressed || listed) return null
      const selection = currentSelection(projection, catalog, doc)
      if (selection?.provider !== VIRTUAL_PROVIDER) return null
      if (doc?.enabled !== true || doc.planner === null || doc.planner === undefined) return null
      if (doc.executor === null || doc.executor === undefined) return null

      const row = (role, title, route) => {
        const value = roleValueLabel(route, catalog)
        return h('button', {
          key: role,
          type: 'button',
          role: 'menuitem',
          className: 'orc-menu-cell',
          disabled: props.locked === true,
          'aria-label': T.menuRowAria(title, value),
          title: value,
          onClick: (event) => {
            const rect = event.currentTarget.getBoundingClientRect()
            if (typeof props.dismiss === 'function') props.dismiss()
            openPicker({
              role,
              title,
              anchor: { top: rect.top, left: rect.left, right: rect.right, bottom: rect.bottom },
              returnFocus: document.activeElement,
            })
          },
        }, [
          h('span', { className: 'orc-menu-cell-label', key: 'label' }, title),
          h('span', { className: 'orc-menu-cell-value', key: 'value' }, value),
          h('span', { className: 'orc-menu-cell-chevron', key: 'chevron', 'aria-hidden': 'true' }, ChevronRightIcon()),
        ])
      }

      const traceEntries = Array.isArray(wf?.trace) ? [...wf.trace] : []
      if (wf?.phase === 'execute' || wf?.phase === 'review' || (wf?.phase === 'plan' && wf?.trigger)) {
        const isStrongExec = wf.phase === 'execute' && wf.execTier === 'strong'
        const activeRoute = wf.phase === 'execute'
          ? (isStrongExec ? doc.planner : doc.executor)
          : (wf.phase === 'review' ? (doc.reviewer ?? doc.planner) : doc.planner)
        traceEntries.push({
          phase: wf.phase,
          ...(wf.phase === 'execute' ? { tier: wf.execTier ?? 'fast' } : {}),
          action: '__active__',
          model: routeLabel(activeRoute, catalog),
          steps: wf.phase === 'execute' ? (wf.execSteps ?? 0) : (wf.planSteps ?? 0),
          ...(wf.phase === 'review' && wf.reviewRounds > 0 ? { round: wf.reviewRounds } : {}),
          durationMs: 0,
        })
      }

      const activePreset = detectMatchingPreset(doc)
      const profiles = Array.isArray(doc.profiles) ? doc.profiles : []
      const applyQuickPreset = (presetId) => {
        if (props.locked === true) return
        void postState({ op: 'applyPreset', preset: presetId }).then((val) => {
          publishDoc(val)
        }).catch(() => {})
      }
      const applyQuickProfile = (profileId) => {
        if (props.locked === true) return
        void postState({ op: 'applyProfile', id: profileId }).then((val) => {
          publishDoc(val)
        }).catch(() => {})
      }

      return h(React.Fragment, null, [
        row('planner', T.plannerTitle, doc.planner),
        row('executor', T.executorTitle, doc.executor),
        ...(doc.reviewer !== null && doc.reviewer !== undefined ? [row('reviewer', T.reviewerTitle, doc.reviewer)] : []),
        profiles.length > 0
          ? h('div', { className: 'orc-menu-presets', key: 'profiles' }, [
            h('span', { className: 'orc-menu-presets-label', key: 'lbl' }, T.quickProfileLabel),
            h('div', { className: 'orc-menu-presets-chips', key: 'chips' }, profiles.map((p) => h('button', {
              key: p.id,
              type: 'button',
              className: 'orc-menu-preset-chip',
              'data-active': doc.activeProfileId === p.id ? 'true' : 'false',
              disabled: props.locked === true,
              onClick: () => { applyQuickProfile(p.id) },
            }, p.name))),
          ])
          : null,
        h('div', { className: 'orc-menu-presets', key: 'presets' }, [
          h('span', { className: 'orc-menu-presets-label', key: 'lbl' }, T.quickPresetLabel),
          h('div', { className: 'orc-menu-presets-chips', key: 'chips' }, [
            ...[['agile', T.presetAgile], ['balanced', T.presetBalanced], ['strict', T.presetStrict], ['autonomous', T.presetAutonomous]]
              .map(([id, label]) => h('button', {
                key: id,
                type: 'button',
                className: 'orc-menu-preset-chip',
                'data-active': activePreset === id ? 'true' : 'false',
                disabled: props.locked === true,
                onClick: () => { applyQuickPreset(id) },
              }, label)),
          ]),
        ]),
        traceEntries.length > 0
          ? h('div', { className: 'orc-trace-box', key: 'trace' }, [
            h('div', { className: 'orc-trace-head', key: 'head' }, T.traceTitle),
            h('div', { className: 'orc-trace-list', key: 'list' }, traceEntries.slice(-6).map((item, idx) => {
              const dur = formatDurationShort(item.durationMs)
              const actText = item.action === '__active__' ? T.traceRunning : traceActionLabel(item.action, T)
              const metaParts = [
                item.round > 0 ? T.traceRound(item.round) : '',
                item.steps > 0 ? T.traceSteps(item.steps) : '',
                dur,
                actText,
              ].filter(Boolean)
              return h('div', {
                className: 'orc-trace-row',
                key: `tr-${idx}`,
                ...(item.detail ? { title: item.detail } : {}),
              }, [
                h('span', { className: 'orc-trace-badge', 'data-phase': item.phase, key: 'b' }, tracePhaseLabel(item.phase, item.tier, T)),
                h('span', { className: 'orc-trace-model', key: 'm' }, item.model || ''),
                h('span', { className: 'orc-trace-meta', key: 'meta' }, metaParts.join(' · ')),
              ])
            })),
          ])
          : null,
      ])
    }

    /** Root-scoped picker: native-style upward model list plus pinned effort chips. */
    function RolePickerOverlay() {
      const T = useLocale()
      const request = usePickerRequest()
      const doc = useDoc()
      const [catalog, setCatalog] = useState(null)
      const [query, setQuery] = useState('')
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [highlightedIndex, setHighlightedIndex] = useState(-1)
      const panelRef = useRef(null)
      const searchRef = useRef(null)
      const modelEntriesRef = useRef([])

      useEffect(() => {
        if (request === null) return
        let cancelled = false
        setQuery('')
        setError('')
        setBusy(false)
        setHighlightedIndex(-1)
        void readDoc(true).catch(() => {})
        void readCatalog(false).then((value) => { if (!cancelled) setCatalog(value) }).catch(() => {})
        const off = subscribeCatalog(() => {
          void readCatalog(true).then((value) => { if (!cancelled) setCatalog(value) }).catch(() => {})
        })
        return () => { cancelled = true; off() }
      }, [request])

      const close = useCallback(() => {
        const target = pickerRequest?.returnFocus
        closePicker()
        if (target !== null && typeof target?.focus === 'function') {
          try { target.focus() } catch { /* the trigger may be gone */ }
        }
      }, [])

      useEffect(() => {
        if (request === null) return
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            close()
            return
          }
          const entries = modelEntriesRef.current
          if (entries.length === 0) return
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            setHighlightedIndex((index) => (index + 1) % entries.length)
          } else if (event.key === 'ArrowUp') {
            event.preventDefault()
            setHighlightedIndex((index) => (index <= 0 ? entries.length - 1 : index - 1))
          } else if (event.key === 'Enter') {
            const target = entries[highlightedIndex]
            if (target !== undefined) {
              event.preventDefault()
              target.pick()
            }
          }
        }
        const onMouseDown = (event) => {
          if (panelRef.current?.contains(event.target) === true) return
          close()
        }
        document.addEventListener('keydown', onKeyDown, true)
        document.addEventListener('mousedown', onMouseDown, true)
        return () => {
          document.removeEventListener('keydown', onKeyDown, true)
          document.removeEventListener('mousedown', onMouseDown, true)
        }
      }, [request, close, highlightedIndex])

      useEffect(() => {
        if (request === null) return
        if (searchRef.current !== null) {
          searchRef.current.focus()
        } else {
          const checked = panelRef.current?.querySelector?.('[aria-checked="true"]')
          ;(checked ?? panelRef.current)?.focus?.()
        }
        panelRef.current?.querySelector?.('[data-selected="true"]')?.scrollIntoView?.({ block: 'nearest' })
      }, [request])

      if (request === null) {
        modelEntriesRef.current = []
        return null
      }

      const route = doc?.[request.role] ?? null
      const groups = orderProviders((catalog?.groups ?? []).filter((entry) => entry.id !== VIRTUAL_PROVIDER))
      const group = groups.find((entry) => entry.id === route?.provider)
      const model = group?.models?.find((entry) => entry.id === route?.model)
      const efforts = model?.reasoning?.efforts ?? []
      const routeMissing = catalog !== null && route !== null && route !== undefined && (group === undefined || model === undefined)
      const total = groups.reduce((sum, entry) => sum + entry.models.length, 0)
      const showSearch = total > 4
      const needle = showSearch ? query.trim().toLowerCase() : ''
      const visible = groups
        .map((entry) => {
          if (needle === '' || entry.name.toLowerCase().includes(needle)) return entry
          return {
            ...entry,
            models: entry.models.filter((entryModel) => entryModel.name.toLowerCase().includes(needle)
              || entryModel.id.toLowerCase().includes(needle)),
          }
        })
        .filter((entry) => entry.models.length > 0)

      const save = async (patch, closeOnSuccess) => {
        if (busy) return
        setBusy(true)
        setError('')
        try {
          const value = await postState({ op: 'save', patch })
          publishDoc(value)
          if (closeOnSuccess) close()
        } catch (failure) {
          setError(text.saveFailed(describeError(failure)))
          try { publishDoc(await postState({ op: 'read' })) } catch { /* the error already explains it */ }
        } finally {
          setBusy(false)
        }
      }

      const flatEntries = []
      const modelRows = visible.flatMap((entry) => [
        h('div', { className: 'orc-menu-group', key: `group:${entry.id}` }, entry.name),
        ...entry.models.map((entryModel) => {
          const idx = flatEntries.length
          const selected = route?.provider === entry.id && route?.model === entryModel.id
          const pick = () => {
            if (selected) {
              if (entryModel.reasoning === undefined) close()
              return
            }
            const compatibleEffort = entryModel.reasoning?.efforts?.some((e) => e.id === route?.reasoningEffort)
              ? route.reasoningEffort
              : undefined
            void save({
              [request.role]: {
                provider: entry.id,
                model: entryModel.id,
                name: entryModel.name,
                ...(compatibleEffort === undefined ? {} : { reasoningEffort: compatibleEffort }),
              },
            }, entryModel.reasoning === undefined)
          }
          flatEntries.push({ pick })
          return h('button', {
            key: `${entry.id}/${entryModel.id}`,
            type: 'button',
            role: 'menuitemradio',
            'aria-checked': selected ? 'true' : 'false',
            'data-selected': selected ? 'true' : undefined,
            'data-highlighted': idx === highlightedIndex ? '' : undefined,
            className: `orc-menu-option${idx === highlightedIndex ? ' orc-menu-option-active' : ''}`,
            disabled: busy,
            title: entryModel.name,
            onMouseMove: busy || idx === highlightedIndex ? undefined : () => { setHighlightedIndex(idx) },
            onClick: pick,
          }, [
            h('span', { className: 'orc-menu-option-name', key: 'name' }, entryModel.name),
            h('span', { className: 'orc-menu-check', key: 'check', 'aria-hidden': 'true' }, selected ? CheckIcon() : null),
          ])
        }),
      ])
      modelEntriesRef.current = flatEntries

      const chip = (key, label, fullTitle, checked, onClick) => h('button', {
        key,
        type: 'button',
        role: 'menuitemradio',
        'aria-checked': checked ? 'true' : 'false',
        className: 'orc-menu-chip',
        disabled: busy,
        title: fullTitle,
        onClick,
      }, label)

      const effortChips = model?.reasoning === undefined
        ? h('div', { className: 'orc-menu-effort-none', key: 'no-efforts' }, T.menuNoEfforts)
        : h('div', { className: 'orc-menu-effort-chips', key: 'chips' }, [
          chip('effort:default', T.effortDefaultShort, T.effortDefault, route?.reasoningEffort === undefined, () => {
            if (route === null) return
            if (route.reasoningEffort === undefined) {
              close()
              return
            }
            void save({ [request.role]: baseRoute(route) }, true)
          }),
          ...efforts.map((level) => chip(`effort:${level.id}`, level.name, level.name, route?.reasoningEffort === level.id, () => {
            if (route === null) return
            if (route.reasoningEffort === level.id) {
              close()
              return
            }
            void save({ [request.role]: { ...baseRoute(route), reasoningEffort: level.id } }, true)
          })),
        ])

      return portal(h('div', {
        ref: panelRef,
        className: 'orc-menu-panel',
        'data-menu-material': '',
        role: 'dialog',
        'aria-label': T.menuDialog(request.title),
        style: placePanel(request.anchor),
        tabIndex: -1,
      }, [
        error === '' ? null : h('div', { className: 'orc-menu-error', key: 'error', role: 'alert' }, error),
        routeMissing
          ? h('div', { className: 'orc-menu-error', key: 'missing', role: 'alert' }, T.routeUnavailable(route.provider, route.name ?? route.model))
          : null,
        doc === undefined || catalog === null
          ? h('div', { className: 'orc-menu-note', key: 'loading' }, T.menuLoading)
          : h('div', { className: 'orc-menu-body', key: 'body' }, [
            showSearch
              ? h('div', { className: 'orc-menu-searchrow', key: 'search' }, [
                h('input', {
                  ref: searchRef,
                  key: 'input',
                  className: `orc-menu-search${query !== '' ? ' orc-menu-search-with-clear' : ''}`,
                  type: 'text',
                  role: 'searchbox',
                  'aria-label': T.menuSearchPlaceholder,
                  placeholder: T.menuSearchPlaceholder,
                  value: query,
                  onChange: (event) => {
                    setQuery(event.target.value)
                    setHighlightedIndex(-1)
                  },
                }),
                query !== ''
                  ? h('button', {
                    key: 'clear',
                    type: 'button',
                    className: 'orc-menu-search-clear',
                    'aria-label': T.menuSearchClear,
                    onClick: () => {
                      setQuery('')
                      setHighlightedIndex(-1)
                      searchRef.current?.focus?.()
                    },
                  }, ClearIcon())
                  : h('span', { className: 'orc-menu-role-tag', key: 'role' }, request.title),
              ])
              : h('div', { className: 'orc-menu-role-bar', key: 'role-bar' }, request.title),
            h('div', { className: 'orc-menu-list scrollable', key: 'models' }, modelRows.length === 0
              ? h('div', { className: 'orc-menu-note', key: 'empty' }, needle === '' ? T.menuNoModels : T.menuNoMatch)
              : modelRows),
            h('div', { className: 'orc-menu-effort-bar', key: 'effort-bar' }, [
              h('div', { className: 'orc-menu-effort-head', key: 'head' }, [
                h('span', { className: 'orc-menu-effort-label', key: 'label' }, T.effort),
                request.role === 'reviewer' && route !== null
                  ? h('button', {
                    key: 'clear-rev',
                    type: 'button',
                    className: 'orc-menu-clear-role',
                    disabled: busy,
                    onClick: () => { void save({ reviewer: null }, true) },
                  }, T.roleClearFromMenu)
                  : null,
              ]),
              effortChips,
            ]),
          ]),
      ]))
    }

    /** Lightweight ErrorBoundary so future host slot changes never crash DSH UI. */
    function wrapBoundary(Component) {
      if (typeof React.Component !== 'function') return Component
      return class OrchestratorBoundary extends React.Component {
        constructor(props) {
          super(props)
          this.state = { failed: false }
        }
        static getDerivedStateFromError() {
          return { failed: true }
        }
        render() {
          if (this.state.failed) return null
          return h(Component, this.props)
        }
      }
    }

    /** Live animated status pill in `conversation.input.right` showing the active brain while running. */
    function OrchestratorLiveIndicator(props) {
      const T = useLocale()
      const doc = useDoc()
      const [catalog, setCatalog] = useState(null)
      const [nowMs, setNowMs] = useState(() => Date.now())
      const [popoverAnchor, setPopoverAnchor] = useState(null)
      const [liveData, setLiveData] = useState(null)
      const [actionNotice, setActionNotice] = useState('')
      const popoverRef = useRef(null)
      const pillRef = useRef(null)
      const runStartedAtRef = useRef(0)
      const projection = typeof props.useProjection === 'function' ? props.useProjection('modelSelection') : undefined
      const wfRaw = typeof props.useProjection === 'function' ? props.useProjection('orchestratorWorkflow') : undefined
      const isRunning = typeof props.useSession === 'function'
        ? props.useSession((s) => Boolean(s?.running))
        : false
      const addressed = typeof props.useSession === 'function' ? props.useSession((s) => s?.subagent !== null) : false
      const listed = typeof props.useSessions === 'function'
        ? props.useSessions((s) => s?.byId?.[props.sessionId]?.origin === 'subagent')
        : false

      useEffect(() => {
        if (isRunning && runStartedAtRef.current === 0) runStartedAtRef.current = Date.now()
        if (!isRunning) {
          runStartedAtRef.current = 0
          setLiveData(null)
          setActionNotice('')
        }
      }, [isRunning])

      useEffect(() => {
        let cancelled = false
        void readDoc(false).catch(() => {})
        void readCatalog(false).then((value) => { if (!cancelled) setCatalog(value) }).catch(() => {})
        const off = subscribeCatalog(() => {
          void readCatalog(true).then((value) => { if (!cancelled) setCatalog(value) }).catch(() => {})
        })
        return () => { cancelled = true; off() }
      }, [])

      const wf = (wfRaw && wfRaw.phase && wfRaw.phase !== 'idle')
        ? wfRaw
        : (liveData?.workflow && liveData.workflow.phase && liveData.workflow.phase !== 'idle'
          ? liveData.workflow
          : wfRaw)

      const phaseStartedAt = typeof wf?.phaseStartedAt === 'number' && wf.phaseStartedAt > 0
        ? wf.phaseStartedAt
        : runStartedAtRef.current
      useEffect(() => {
        if (!isRunning || typeof setInterval !== 'function' || typeof clearInterval !== 'function') return undefined
        setNowMs(Date.now())
        const id = setInterval(() => { setNowMs(Date.now()) }, 1000)
        return () => { clearInterval(id) }
      }, [isRunning, phaseStartedAt])

      useEffect(() => {
        if (!isRunning && popoverAnchor !== null) setPopoverAnchor(null)
      }, [isRunning, popoverAnchor])

      useEffect(() => {
        if (popoverAnchor === null || !props.sessionId) return undefined
        let cancelled = false
        const poll = () => {
          void postState({ op: 'liveSession', sessionId: props.sessionId }).then((res) => {
            if (!cancelled && res) setLiveData(res)
          }).catch(() => {})
        }
        poll()
        if (typeof setInterval !== 'function' || typeof clearInterval !== 'function') return () => { cancelled = true }
        const id = setInterval(poll, 3000)
        return () => { cancelled = true; clearInterval(id) }
      }, [popoverAnchor, props.sessionId])

      useEffect(() => {
        if (popoverAnchor === null) return undefined
        const onKey = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            setPopoverAnchor(null)
          }
        }
        const onDown = (event) => {
          if (popoverRef.current?.contains(event.target) === true) return
          if (pillRef.current?.contains(event.target) === true) return
          setPopoverAnchor(null)
        }
        document.addEventListener('keydown', onKey, true)
        document.addEventListener('mousedown', onDown, true)
        return () => {
          document.removeEventListener('keydown', onKey, true)
          document.removeEventListener('mousedown', onDown, true)
        }
      }, [popoverAnchor])

      if (!isRunning || addressed || listed) return null
      const selection = currentSelection(projection, catalog, doc)
      if (selection?.provider !== VIRTUAL_PROVIDER) return null
      if (doc?.enabled !== true || doc.planner === null || doc.planner === undefined) return null
      if (doc.executor === null || doc.executor === undefined) return null

      let tone = 'plan'
      let phaseLabel = wf?.planSteps > 0 ? `${T.phasePlan} · ${T.traceSteps(wf.planSteps)}` : T.phasePlan
      let activeRoute = doc.planner
      let progCur = 0
      let progMax = 0
      if (wf?.phase === 'execute') {
        const isStrong = wf.execTier === 'strong'
        const baseExec = isStrong ? T.phaseExecStrong : T.phaseExec
        tone = 'execute'
        phaseLabel = isStrong
          ? (wf.execSteps > 0 ? `${baseExec} · ${T.traceSteps(wf.execSteps)}` : baseExec)
          : (wf.execSteps > 0 && wf.maxExecSteps > 0 ? `${baseExec} ${wf.execSteps}/${wf.maxExecSteps}` : baseExec)
        activeRoute = isStrong ? doc.planner : doc.executor
        progCur = Number(wf.execSteps ?? 0)
        progMax = isStrong
          ? Number(wf.strongHardCap ?? Math.max(50, Number(wf.maxExecSteps ?? 30) * 2 + 15))
          : Number(wf.maxExecSteps ?? 30)
      } else if (wf?.phase === 'review') {
        tone = 'review'
        phaseLabel = wf.reviewRounds > 0 && wf.maxReviewRounds > 0 ? `${T.phaseAdvReview} ${wf.reviewRounds}/${wf.maxReviewRounds}` : T.phaseAdvReview
        activeRoute = doc.reviewer ?? doc.planner
        progCur = Number(wf.reviewRounds ?? 0)
        progMax = Number(wf.maxReviewRounds ?? 2)
      } else if (wf?.awaitingApproval === true) {
        tone = 'review'
        phaseLabel = T.phaseAwaitingApproval
      } else if (wf?.phase === 'plan' && wf?.trigger !== null && wf?.trigger !== undefined) {
        tone = 'review'
        phaseLabel = T.phaseReview
      }

      const fullModelName = wf?.fallbackActive === true && wf?.fallbackTo
        ? resolveFallbackName(wf.fallbackTo, catalog)
        : routeLabel(activeRoute, catalog)
      const displayModel = shortModelName(fullModelName)
      const phaseDisplay = wf?.fallbackActive === true ? `${phaseLabel} · ${T.phaseFallback}` : phaseLabel
      const elapsedText = phaseStartedAt > 0 ? formatElapsed(Math.max(0, nowMs - phaseStartedAt)) : ''
      const pct = progMax > 0 ? Math.max(0, Math.min(100, Math.round((progCur / progMax) * 100))) : 0

      const tipParts = [`${phaseDisplay} · ${fullModelName}`]
      if (elapsedText) tipParts.push(T.liveElapsed(elapsedText))
      if (Array.isArray(wf?.trace) && wf.trace.length > 0) {
        const summary = wf.trace.slice(-4).map((item) => `${tracePhaseLabel(item.phase, item.tier, T)}(${shortModelName(item.model || '')})`).join(' → ')
        tipParts.push(`${T.traceTitle}: ${summary}`)
      }

      const togglePopover = (event) => {
        if (popoverAnchor !== null) {
          setPopoverAnchor(null)
          return
        }
        const rect = event?.currentTarget?.getBoundingClientRect?.() ?? { top: 600, left: 800, right: 1000, bottom: 628 }
        setPopoverAnchor({ top: rect.top, left: rect.left, right: rect.right, bottom: rect.bottom })
      }

      const hasReviewer = doc.reviewer !== null && doc.reviewer !== undefined
      const effectivePipePhase = wf?.phase === 'execute' ? 'execute' : (wf?.phase === 'review' ? 'review' : 'plan')
      const pipeStages = [
        { id: 'plan', label: T.flowPlan, active: effectivePipePhase === 'plan' },
        { id: 'execute', label: T.flowExec, active: effectivePipePhase === 'execute' },
        ...(hasReviewer ? [{ id: 'review', label: T.flowReview, active: effectivePipePhase === 'review' }] : []),
      ]
      const traceList = Array.isArray(wf?.trace) ? wf.trace : []
      const activeTraceEntry = {
        phase: effectivePipePhase,
        ...(effectivePipePhase === 'execute' ? { tier: wf?.execTier ?? 'fast' } : {}),
        action: '__active__',
        model: fullModelName,
        steps: effectivePipePhase === 'execute' ? (wf?.execSteps ?? 0) : (wf?.planSteps ?? 0),
        ...(effectivePipePhase === 'review' && (wf?.reviewRounds ?? 0) > 0 ? { round: wf.reviewRounds } : {}),
        durationMs: phaseStartedAt > 0 ? Math.max(0, nowMs - phaseStartedAt) : 0,
      }
      const displayTrace = [...traceList.slice(-7), activeTraceEntry]
      const lm = liveData?.liveMetrics
      const liveStatParts = []
      if (typeof lm?.ttftMs === 'number' && lm.ttftMs > 0) liveStatParts.push(`TTFT ${(lm.ttftMs / 1000).toFixed(1)}s`)
      if (typeof lm?.cacheHitRate === 'number') liveStatParts.push(`${T.colCacheHit} ${lm.cacheHitRate}%`)
      if (typeof lm?.maskedChars === 'number' && lm.maskedChars >= 1000) liveStatParts.push(T.maskedCharsHint(Math.round(lm.maskedChars / 1000)))

      const popover = popoverAnchor !== null
        ? portal(h('div', {
          ref: popoverRef,
          className: 'orc-menu-panel orc-live-popover',
          'data-menu-material': '',
          role: 'dialog',
          'aria-label': T.livePopoverTitle,
          style: placePopover(popoverAnchor),
          tabIndex: -1,
        }, [
          h('div', { className: 'orc-live-pop-head', key: 'head' }, [
            h('span', { className: 'orc-live-pop-title', key: 'title' }, T.livePopoverTitle),
            elapsedText ? h('span', { className: 'orc-live-timer', key: 'elapsed' }, T.liveElapsed(elapsedText)) : null,
            h('button', {
              key: 'close',
              type: 'button',
              className: 'orc-menu-clear-role',
              onClick: () => { setPopoverAnchor(null) },
            }, T.liveClose),
          ]),
          h('div', { className: 'orc-pipe-bar', key: 'pipe' }, pipeStages.flatMap((st, idx) => [
            idx > 0 ? h('span', { className: 'orc-pipe-arrow', key: `arr-${st.id}` }, '→') : null,
            h('span', { className: 'orc-pipe-node', 'data-phase': st.id, 'data-active': st.active ? 'true' : 'false', key: st.id }, st.label),
          ]).filter(Boolean)),
          liveStatParts.length > 0
            ? h('div', { className: 'orc-hint', key: 'live-stats' }, T.liveMetricsLine(liveStatParts))
            : null,
          progMax > 0
            ? h('div', { className: 'orc-progress-wrap', key: 'prog' }, [
              h('div', { className: 'orc-progress-meta', key: 'pm' }, [
                h('span', { key: 'lbl' }, phaseDisplay),
                h('span', { key: 'val' }, T.liveStepProgress(progCur, progMax)),
              ]),
              h('div', { className: 'orc-progress-track', key: 'track' },
                h('div', { className: 'orc-progress-fill', 'data-phase': tone, style: { width: `${pct}%` } })),
            ])
            : null,
          (wf?.doomLoopCount ?? 0) > 0
            ? h('div', { className: 'orc-menu-error', key: 'doom-alert' }, T.liveDoomAlert(wf.doomLoopCount))
            : null,
          actionNotice
            ? h('div', { className: 'orc-hint', key: 'act-notice' }, actionNotice)
            : null,
          (wf?.awaitingApproval === true || wf?.phase === 'execute')
            ? h('div', { className: 'orc-fb-actions', key: 'live-actions' }, [
              wf?.awaitingApproval === true
                ? h('button', {
                  key: 'approve',
                  type: 'button',
                  className: 'orc-preset-btn',
                  'data-active': 'true',
                  onClick: () => {
                    void postState({ op: 'sessionAction', sessionId: props.sessionId, action: 'approve-plan' }).then(() => {
                      setActionNotice(T.liveActionDone)
                    }).catch(() => {
                      setActionNotice(T.liveActionFailed)
                    })
                  },
                }, T.liveApprovePlanBtn)
                : null,
              wf?.phase === 'execute'
                ? h('button', {
                  key: 'steer',
                  type: 'button',
                  className: 'orc-apply',
                  onClick: () => {
                    void postState({ op: 'sessionAction', sessionId: props.sessionId, action: 'steer-plan' }).then(() => {
                      setActionNotice(T.liveActionDone)
                    }).catch(() => {
                      setActionNotice(T.liveActionFailed)
                    })
                  },
                }, T.liveSteerPlanBtn)
                : null,
            ])
            : null,
          h('div', { className: 'orc-trace-box', key: 'trace' }, [
            h('div', { className: 'orc-trace-head', key: 'th' }, T.traceTitle),
            h('div', { className: 'orc-trace-list', key: 'tl' }, displayTrace.map((item, idx) => {
              const dur = item.action === '__active__' ? elapsedText : formatDurationShort(item.durationMs)
              const actText = item.action === '__active__' ? T.traceRunning : traceActionLabel(item.action, T)
              const metaParts = [
                item.round > 0 ? T.traceRound(item.round) : '',
                item.steps > 0 ? T.traceSteps(item.steps) : '',
                dur,
                actText,
              ].filter(Boolean)
              return h('div', {
                className: 'orc-trace-row',
                key: `pop-tr-${idx}`,
                ...(item.detail ? { title: item.detail } : {}),
              }, [
                h('span', { className: 'orc-trace-badge', 'data-phase': item.phase, key: 'b' }, tracePhaseLabel(item.phase, item.tier, T)),
                h('span', { className: 'orc-trace-model', key: 'm' }, item.model || ''),
                h('span', { className: 'orc-trace-meta', key: 'meta' }, metaParts.join(' · ')),
              ])
            })),
          ]),
        ]))
        : null

      return h(React.Fragment, null, [
        h('button', {
          ref: pillRef,
          key: 'pill',
          type: 'button',
          className: 'orc-live-pill',
          'data-phase': tone,
          role: 'status',
          'aria-live': 'polite',
          'aria-expanded': popoverAnchor !== null ? 'true' : 'false',
          'aria-label': T.liveWorkingAria(phaseDisplay, fullModelName),
          title: tipParts.join(' | '),
          onClick: togglePopover,
        }, [
          h('span', { className: 'orc-live-spinner', 'aria-hidden': 'true', key: 'spin' }),
          h('span', { className: 'orc-live-phase', key: 'phase' }, phaseDisplay),
          h('span', { className: 'orc-live-sep', 'aria-hidden': 'true', key: 'sep' }, '·'),
          h('span', { className: 'orc-live-model', key: 'model' }, displayModel),
          elapsedText
            ? h('span', { className: 'orc-live-timer', key: 'timer' }, elapsedText)
            : null,
        ]),
        popover,
      ])
    }

    // ------------------------------------------------------------------ page

    /** Recent runs mini-dashboard rendered in the Analytics & Rollback tab. */
    function RecentRunsSection({ turns, checkpoints, onRefresh }) {
      const T = useLocale()
      const list = Array.isArray(turns) ? turns : []
      const cpList = Array.isArray(checkpoints) ? checkpoints : []
      const [notice, setNotice] = useState('')
      const [openDiffHash, setOpenDiffHash] = useState('')
      const [diffText, setDiffText] = useState('')
      const [confirmRollbackHash, setConfirmRollbackHash] = useState('')
      const [busyHash, setBusyHash] = useState('')

      const avgDurMs = list.length > 0 ? list.reduce((sum, t) => sum + Number(t.durationMs || 0), 0) / list.length : 0
      const cacheItems = list.filter((t) => typeof t.cacheHitRate === 'number')
      const avgCache = cacheItems.length > 0
        ? Math.round(cacheItems.reduce((sum, t) => sum + t.cacheHitRate, 0) / cacheItems.length)
        : null
      const sumFb = list.reduce((sum, t) => sum + Number(t.fallbackCount || 0), 0)
      const sumTrunc = list.reduce((sum, t) => sum + Number(t.truncationHits || 0), 0)
      const sumGate = list.reduce((sum, t) => sum + Number(t.gateRetries || 0), 0)
      const sumDoom = list.reduce((sum, t) => sum + Number(t.doomLoopHits || 0), 0)

      let sharePlan = 0
      let shareExec = 0
      let shareRev = 0
      let totalWallMs = 0
      for (const t of list) {
        totalWallMs += Number(t.durationMs || 0)
        const rb = t.roleBreakdown
        if (rb) {
          sharePlan += Number(rb.planner?.durationMs || 0)
          shareExec += Number(rb.executor?.durationMs || 0) + Number(rb.strongExec?.durationMs || 0)
          shareRev += Number(rb.reviewer?.durationMs || 0)
        } else {
          sharePlan += Number(t.planSteps || 0)
          shareExec += Number(t.execSteps || 0)
          shareRev += Number(t.reviewSteps || 0)
        }
      }
      const shareTotal = sharePlan + shareExec + shareRev
      const hasDurationShare = list.some((t) => Boolean(t.roleBreakdown))
      const toolWaitMs = hasDurationShare ? Math.max(0, totalWallMs - shareTotal) : 0
      const totalMasked = list.reduce((sum, t) => sum + Number(t.maskedChars || 0), 0)
      const pPct = shareTotal > 0 ? Math.round((sharePlan / shareTotal) * 100) : 0
      const ePct = shareTotal > 0 ? Math.round((shareExec / shareTotal) * 100) : 0
      const rPct = shareTotal > 0 ? Math.max(0, 100 - pPct - ePct) : 0

      const exportReport = async () => {
        try {
          const res = await postState({ op: 'exportBenchmark' })
          const md = typeof res?.markdown === 'string' ? res.markdown : ''
          if (md && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(md)
          }
          setNotice(T.exportReportDone)
        } catch (err) {
          setNotice(describeError(err))
        }
      }

      const clearHistory = async () => {
        try {
          const val = await postState({ op: 'clearHistory' })
          onRefresh?.(val)
          setNotice(T.historyCleared)
        } catch (err) {
          setNotice(describeError(err))
        }
      }

      const toggleDiff = async (hash) => {
        if (openDiffHash === hash) {
          setOpenDiffHash('')
          setDiffText('')
          return
        }
        setOpenDiffHash(hash)
        setDiffText(T.feedbackPreviewLoading)
        try {
          const res = await postState({ op: 'checkpointDiff', hash })
          const textOut = [res?.status, res?.stat].filter(Boolean).join('\n\n') || '(no tracked diff)'
          setDiffText(textOut)
        } catch (err) {
          setDiffText(describeError(err))
        }
      }

      const doRollback = async (hash) => {
        if (confirmRollbackHash !== hash) {
          setConfirmRollbackHash(hash)
          return
        }
        setBusyHash(hash)
        try {
          const res = await postState({ op: 'rollbackCheckpoint', hash })
          if (res?.snapshot) onRefresh?.(res.snapshot)
          setConfirmRollbackHash('')
          setNotice(T.cpRollbackDone(res?.restoredHash ?? hash.slice(0, 8)) + (res?.backupHash ? T.cpBackupNote(res.backupHash) : ''))
        } catch (err) {
          setNotice(describeError(err))
        } finally {
          setBusyHash('')
        }
      }

      return h('div', { className: 'orc-tab-stack', key: 'analytics-stack' }, [
        h('section', { className: 'orc-role', key: 'recent' }, [
          h('header', { className: 'orc-role-head', key: 'head' }, [
            h('div', { className: 'orc-role-titles', key: 'titles' }, [
              h('span', { className: 'orc-role-title', key: 'title' }, T.recentTitle),
              h('span', { className: 'orc-role-sub', key: 'sub' }, T.recentSub),
            ]),
            list.length > 0
              ? h('div', { className: 'orc-fb-actions', key: 'acts' }, [
                h('button', { key: 'exp', type: 'button', className: 'orc-apply', onClick: () => { void exportReport() } }, T.exportReportBtn),
                h('button', { key: 'clr', type: 'button', className: 'orc-apply', onClick: () => { void clearHistory() } }, T.clearHistoryBtn),
              ])
              : null,
          ]),
          list.length === 0
            ? h('span', { className: 'orc-hint', key: 'empty' }, T.recentEmpty)
            : h(React.Fragment, { key: 'body' }, [
              h('div', { className: 'orc-kpi-grid', key: 'kpis' }, [
                h('div', { className: 'orc-kpi-card', key: 'turns' }, [
                  h('span', { className: 'orc-kpi-label', key: 'l' }, T.kpiTurns),
                  h('span', { className: 'orc-kpi-value', key: 'v' }, String(list.length)),
                ]),
                h('div', { className: 'orc-kpi-card', key: 'dur' }, [
                  h('span', { className: 'orc-kpi-label', key: 'l' }, T.kpiAvgDur),
                  h('span', { className: 'orc-kpi-value', key: 'v' }, formatMetricDuration(avgDurMs)),
                ]),
                h('div', { className: 'orc-kpi-card', key: 'cache' }, [
                  h('span', { className: 'orc-kpi-label', key: 'l' }, T.kpiCacheHit),
                  h('span', { className: 'orc-kpi-value', key: 'v' }, avgCache === null ? '-' : `${avgCache}%`),
                ]),
                h('div', { className: 'orc-kpi-card', key: 'al' }, [
                  h('span', { className: 'orc-kpi-label', key: 'l' }, T.kpiAlerts),
                  h('span', { className: 'orc-kpi-value', key: 'v' }, `${sumFb}/${sumTrunc}/${sumGate}/${sumDoom}`),
                ]),
              ]),
              shareTotal > 0
                ? h('div', { className: 'orc-share-wrap', key: 'share' }, [
                  h('div', { className: 'orc-progress-meta', key: 'meta' }, [
                    h('span', { key: 't' }, T.roleShareTitle + (totalMasked >= 1000 ? ` · ${T.maskedCharsHint(Math.round(totalMasked / 1000))}` : '')),
                    h('span', { key: 'v' }, `${T.flowPlan} ${pPct}% · ${T.flowExec} ${ePct}% · ${T.flowReview} ${rPct}%${toolWaitMs >= 30_000 ? T.liveToolWaitHint(formatMetricDuration(toolWaitMs)) : ''}`),
                  ]),
                  h('div', { className: 'orc-share-bar', key: 'bar' }, [
                    pPct > 0 ? h('div', { className: 'orc-share-seg', 'data-phase': 'plan', style: { width: `${pPct}%` }, key: 'p' }) : null,
                    ePct > 0 ? h('div', { className: 'orc-share-seg', 'data-phase': 'execute', style: { width: `${ePct}%` }, key: 'e' }) : null,
                    rPct > 0 ? h('div', { className: 'orc-share-seg', 'data-phase': 'review', style: { width: `${rPct}%` }, key: 'r' }) : null,
                  ]),
                ])
                : null,
              h('div', { className: 'orc-table-wrap', key: 'tw' }, h('table', { className: 'orc-turns-table' }, [
                h('thead', { key: 'th' }, h('tr', null, [
                  h('th', { key: 'o' }, T.colOutcome),
                  h('th', { key: 'd' }, T.colDuration),
                  h('th', { key: 's' }, T.colSteps),
                  h('th', { key: 'c' }, T.colCacheHit),
                  h('th', { key: 't' }, T.colTier),
                  h('th', { key: 'a' }, T.colAlerts),
                ])),
                h('tbody', { key: 'tb' }, [...list].reverse().map((t, idx) => h('tr', { key: `tr-${idx}` }, [
                  h('td', { key: 'o' }, t.outcome + (t.errorCode ? ` (${t.errorCode})` : '')),
                  h('td', { key: 'd', className: 'orc-num' }, formatMetricDuration(t.durationMs)),
                  h('td', { key: 's', className: 'orc-num' }, `${t.planSteps ?? 0}/${t.execSteps ?? 0}/${t.reviewSteps ?? 0}`),
                  h('td', { key: 'c', className: 'orc-num' }, typeof t.cacheHitRate === 'number' ? `${t.cacheHitRate}%` : '-'),
                  h('td', { key: 't' }, t.execTier === 'strong' ? T.tierStrong : T.tierFast),
                  h('td', { key: 'a', className: 'orc-num' }, `${t.fallbackCount ?? 0}/${t.truncationHits ?? 0}/${t.gateRetries ?? 0}/${t.doomLoopHits ?? 0}`),
                ]))),
              ])),
            ]),
          notice ? h('span', { className: 'orc-hint', key: 'notice' }, notice) : null,
        ]),
        h('section', { className: 'orc-role', key: 'checkpoints' }, [
          h('header', { className: 'orc-role-head', key: 'head' }, [
            h('div', { className: 'orc-role-titles', key: 'titles' }, [
              h('span', { className: 'orc-role-title', key: 'title' }, T.checkpointsTitle),
              h('span', { className: 'orc-role-sub', key: 'sub' }, T.checkpointsSub),
            ]),
          ]),
          cpList.length === 0
            ? h('span', { className: 'orc-hint', key: 'empty' }, T.checkpointsEmpty)
            : h('div', { className: 'orc-cp-list', key: 'list' }, cpList.map((cp) => h('div', { className: 'orc-cp-item', key: cp.hash }, [
              h('div', { className: 'orc-cp-row', key: 'row' }, [
                h('div', { className: 'orc-cp-info', key: 'info' }, [
                  h('span', { className: 'orc-mini-badge', key: 'hash' }, cp.shortHash),
                  cp.branch ? h('span', { className: 'orc-hint', key: 'br' }, cp.branch) : null,
                  cp.planSummary ? h('span', { className: 'orc-cp-summary', key: 'sum' }, cp.planSummary) : null,
                  cp.at ? h('span', { className: 'orc-hint', key: 't' }, formatTime(cp.at)) : null,
                ]),
                h('div', { className: 'orc-fb-actions', key: 'btns' }, [
                  h('button', {
                    key: 'diff',
                    type: 'button',
                    className: 'orc-apply',
                    onClick: () => { void toggleDiff(cp.hash) },
                  }, openDiffHash === cp.hash ? T.cpDiffHide : T.cpDiffBtn),
                  h('button', {
                    key: 'rb',
                    type: 'button',
                    className: confirmRollbackHash === cp.hash ? 'orc-preset-btn' : 'orc-apply',
                    'data-active': confirmRollbackHash === cp.hash ? 'true' : undefined,
                    disabled: busyHash === cp.hash,
                    onClick: () => { void doRollback(cp.hash) },
                  }, confirmRollbackHash === cp.hash ? T.cpRollbackConfirm : T.cpRollbackBtn),
                ]),
              ]),
              openDiffHash === cp.hash
                ? h('pre', { className: 'orc-diag-pre', key: 'diff-box' }, diffText)
                : null,
            ]))),
        ]),
      ])
    }

    /** Settings section 5: user feedback, sanitized diagnostics, config import/export, and opt-in telemetry. */
    function FeedbackSection({ doc, commit, onRefresh }) {
      const T = useLocale()
      const [category, setCategory] = useState('bug')
      const [message, setMessage] = useState('')
      const [includeDiag, setIncludeDiag] = useState(true)
      const [previewOpen, setPreviewOpen] = useState(false)
      const [previewText, setPreviewText] = useState('')
      const [importOpen, setImportOpen] = useState(false)
      const [importDraft, setImportDraft] = useState('')
      const [busy, setBusy] = useState(false)
      const [notice, setNotice] = useState({ kind: 'idle', text: '', url: '' })
      const [relayBusy, setRelayBusy] = useState(false)
      const [relayStatus, setRelayStatus] = useState({ kind: 'idle', text: '' })
      const [endpointDraft, setEndpointDraft] = useState(doc?.telemetry?.endpoint ?? '')
      const endpointFocused = useRef(false)

      useEffect(() => {
        if (!endpointFocused.current) setEndpointDraft(doc?.telemetry?.endpoint ?? '')
      }, [doc?.telemetry?.endpoint])

      const loadDiagnostics = async () => {
        const res = await postState({ op: 'diagnostics' })
        const md = typeof res?.markdown === 'string' ? res.markdown : ''
        setPreviewText(md)
        return md
      }

      const togglePreview = async () => {
        if (previewOpen) {
          setPreviewOpen(false)
          return
        }
        setPreviewOpen(true)
        setPreviewText(T.feedbackPreviewLoading)
        try {
          await loadDiagnostics()
        } catch (err) {
          setPreviewText(describeError(err))
        }
      }

      const copyTextWithFallback = async (content) => {
        let ok = false
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          try { await navigator.clipboard.writeText(content); ok = true } catch {}
        }
        if (!ok && typeof document !== 'undefined' && document.body?.appendChild) {
          const ta = document.createElement('textarea')
          ta.value = content
          ta.style.position = 'fixed'
          ta.style.opacity = '0'
          document.body.appendChild(ta)
          ta.select()
          try { ok = document.execCommand('copy') } catch {}
          ta.remove()
        }
        return ok
      }

      const copyReport = async () => {
        if (busy) return
        setBusy(true)
        try {
          const md = includeDiag ? (previewText && previewText !== T.feedbackPreviewLoading ? previewText : await loadDiagnostics()) : ''
          const full = [message.trim(), md].filter(Boolean).join('\n\n')
          if (full === '') {
            setNotice({ kind: 'error', text: T.feedbackEmpty, url: '' })
            return
          }
          const ok = await copyTextWithFallback(full)
          setNotice({ kind: ok ? 'ok' : 'error', text: ok ? T.feedbackCopied : T.feedbackCopyFailed, url: '' })
        } catch (err) {
          setNotice({ kind: 'error', text: describeError(err), url: '' })
        } finally {
          setBusy(false)
        }
      }

      const copyConfigJson = async () => {
        const sanitized = {
          enabled: doc?.enabled === true,
          syncPlannerDefault: doc?.syncPlannerDefault !== false,
          requireFinalReview: doc?.requireFinalReview === true,
          autoCheckpoint: doc?.autoCheckpoint !== false,
          preset: doc?.preset ?? 'balanced',
          cleanReviewLens: doc?.cleanReviewLens === true,
          observationMasking: doc?.observationMasking === true,
          doomLoopShield: doc?.doomLoopShield !== false,
          allowStrongFallback: doc?.allowStrongFallback === true,
          planApproval: doc?.planApproval ?? 'off',
          allowProjectConfig: doc?.allowProjectConfig !== false,
          planner: doc?.planner ?? null,
          executor: doc?.executor ?? null,
          reviewer: doc?.reviewer ?? null,
          plannerFallbacks: doc?.plannerFallbacks ?? [],
          executorFallbacks: doc?.executorFallbacks ?? [],
          reviewerFallbacks: doc?.reviewerFallbacks ?? [],
          limits: doc?.limits ?? {},
          verificationGate: {
            enabled: doc?.verificationGate?.enabled === true,
            requireShellVerification: doc?.verificationGate?.requireShellVerification !== false,
            customCommandCount: Array.isArray(doc?.verificationGate?.commands) ? doc.verificationGate.commands.length : 0,
            timeoutSec: doc?.verificationGate?.timeoutSec ?? 60,
            maxRetries: doc?.verificationGate?.maxRetries ?? 2,
          },
          telemetry: { enabled: doc?.telemetry?.enabled === true },
        }
        const ok = await copyTextWithFallback(JSON.stringify(sanitized, null, 2))
        setNotice({ kind: ok ? 'ok' : 'error', text: ok ? T.copyConfigDone : T.feedbackCopyFailed, url: '' })
      }

      const testRelay = async () => {
        if (relayBusy) return
        setRelayBusy(true)
        setRelayStatus({ kind: 'idle', text: T.relayTesting })
        try {
          const res = await postState({ op: 'testRelay', endpoint: endpointDraft })
          if (res?.ok) {
            setRelayStatus({
              kind: 'ok',
              text: res.viaProxy ? T.relayOkProxy(res.latencyMs ?? 0, res.status ?? 204) : T.relayOk(res.latencyMs ?? 0, res.status ?? 204),
            })
          } else {
            setRelayStatus({ kind: 'error', text: T.relayFail(res?.detail || `HTTP ${res?.status ?? 0}`) })
          }
        } catch (err) {
          setRelayStatus({ kind: 'error', text: T.relayFail(describeError(err)) })
        } finally {
          setRelayBusy(false)
        }
      }

      const openGithubIssue = async () => {
        if (busy) return
        setBusy(true)
        try {
          const md = includeDiag ? (previewText && previewText !== T.feedbackPreviewLoading ? previewText : await loadDiagnostics()) : ''
          const prefixMap = { bug: '[Bug]', slow: '[Perf]', feature: '[Feature]' }
          const labelMap = { bug: 'bug', slow: 'performance', feature: 'enhancement' }
          const firstLine = message.trim().split(/\r?\n/)[0]?.slice(0, 80) ?? ''
          const title = `${prefixMap[category] ?? '[Feedback]'} ${firstLine || 'dsh-tribrain feedback'}`
          let body = [message.trim(), md].filter(Boolean).join('\n\n')
          if (encodeURIComponent(body).length > 3800) body = `${body.slice(0, 2200)}\n\n…(truncated)`
          const params = new URLSearchParams({ title, labels: labelMap[category] ?? 'bug', body })
          const url = `https://github.com/165890/dsh-orchestrator/issues/new?${params.toString()}`
          if (typeof window !== 'undefined' && typeof window.open === 'function') {
            window.open(url, '_blank', 'noopener,noreferrer')
          }
        } catch (err) {
          setNotice({ kind: 'error', text: describeError(err), url: '' })
        } finally {
          setBusy(false)
        }
      }

      const sendDirect = async () => {
        if (busy) return
        if (message.trim() === '' && !includeDiag) {
          setNotice({ kind: 'error', text: T.feedbackEmpty, url: '' })
          return
        }
        setBusy(true)
        setNotice({ kind: 'idle', text: T.feedbackSending, url: '' })
        try {
          const res = await postState({ op: 'sendFeedback', category, message, includeDiagnostics: includeDiag })
          const url = typeof res?.issueUrl === 'string' ? res.issueUrl : ''
          setNotice({ kind: 'ok', text: url ? T.feedbackSentWithLink : T.feedbackSent, url })
          setMessage('')
        } catch (err) {
          setNotice({ kind: 'error', text: describeError(err), url: '' })
        } finally {
          setBusy(false)
        }
      }

      const lastTm = doc?.lastTelemetry
      const noticeColor = notice.kind === 'error'
        ? 'var(--dsw-alias-state-error-primary)'
        : notice.kind === 'ok'
          ? 'var(--dsw-alias-state-success-primary)'
          : 'var(--dsw-alias-label-secondary)'

      return h('section', { className: 'orc-role', key: 'feedback' }, [
        h('header', { className: 'orc-role-head', key: 'head' }, [
          h('div', { className: 'orc-role-titles', key: 'titles' }, [
            h('span', { className: 'orc-role-title', key: 'title' }, T.feedbackTitle),
            h('span', { className: 'orc-role-sub', key: 'sub' }, T.feedbackSub),
          ]),
        ]),
        h('div', { className: 'orc-preset-row', key: 'cats' }, [
          ...[['bug', T.feedbackCatBug], ['slow', T.feedbackCatSlow], ['feature', T.feedbackCatFeature]].map(([id, label]) => h('button', {
            key: id,
            type: 'button',
            className: 'orc-preset-btn',
            'data-active': category === id ? 'true' : 'false',
            onClick: () => { setCategory(id) },
          }, label)),
        ]),
        h('textarea', {
          key: 'msg',
          className: 'orc-textarea',
          rows: 3,
          placeholder: T.feedbackPlaceholder,
          value: message,
          onChange: (e) => { setMessage(e.target.value) },
        }),
        h('div', { className: 'orc-role-foot', key: 'diag-row' }, [
          h('div', { className: 'orc-sync', key: 'inc' }, [
            h(Switch, {
              key: 'sw',
              checked: includeDiag,
              label: T.feedbackIncludeDiag,
              onChange: (next) => { setIncludeDiag(next) },
            }),
            h('div', { className: 'orc-sync-text', key: 'txt' }, [
              h('span', { className: 'orc-sync-title', key: 'title' }, T.feedbackIncludeDiag),
            ]),
          ]),
          h('button', {
            key: 'prev-btn',
            type: 'button',
            className: 'orc-apply',
            onClick: () => { void togglePreview() },
          }, previewOpen ? T.feedbackPreviewHide : T.feedbackPreviewShow),
        ]),
        previewOpen
          ? h('pre', { className: 'orc-diag-pre', key: 'prev-box' }, previewText)
          : null,
        h('div', { className: 'orc-fb-actions', key: 'actions' }, [
          doc?.telemetryEndpointConfigured === true
            ? h('button', {
              key: 'send',
              type: 'button',
              className: 'orc-preset-btn',
              'data-active': 'true',
              disabled: busy,
              onClick: () => { void sendDirect() },
            }, busy ? T.feedbackSending : T.feedbackSendDirect)
            : null,
          h('button', {
            key: 'gh',
            type: 'button',
            className: 'orc-apply',
            disabled: busy,
            onClick: () => { void openGithubIssue() },
          }, T.feedbackOpenGithub),
          h('button', {
            key: 'copy',
            type: 'button',
            className: 'orc-apply',
            disabled: busy,
            onClick: () => { void copyReport() },
          }, T.feedbackCopy),
          h('button', {
            key: 'copy-cfg',
            type: 'button',
            className: 'orc-apply',
            disabled: busy,
            onClick: () => { void copyConfigJson() },
          }, T.copyConfigBtn),
          h('button', {
            key: 'import-toggle',
            type: 'button',
            className: 'orc-apply',
            onClick: () => { setImportOpen((v) => !v) },
          }, T.importConfigBtn),
        ]),
        importOpen
          ? h('div', { className: 'orc-role-foot-col', key: 'import-box' }, [
            h('textarea', {
              key: 'imp-ta',
              className: 'orc-textarea',
              rows: 4,
              placeholder: T.importConfigPlaceholder,
              value: importDraft,
              onChange: (e) => { setImportDraft(e.target.value) },
            }),
            h('div', { className: 'orc-fb-actions', key: 'imp-acts' }, [
              h('button', {
                key: 'imp-apply',
                type: 'button',
                className: 'orc-preset-btn',
                'data-active': 'true',
                onClick: () => {
                  let parsed
                  try {
                    parsed = JSON.parse(importDraft)
                  } catch {
                    setNotice({ kind: 'error', text: T.importConfigInvalid, url: '' })
                    return
                  }
                  void postState({ op: 'importConfig', config: parsed }).then((val) => {
                    onRefresh?.(val)
                    setImportOpen(false)
                    setImportDraft('')
                    setNotice({ kind: 'ok', text: T.importConfigDone, url: '' })
                  }).catch((err) => {
                    setNotice({ kind: 'error', text: describeError(err), url: '' })
                  })
                },
              }, T.importConfigApply),
            ]),
          ])
          : null,
        doc?.hooksCoexistence === true
          ? h('span', { className: 'orc-coexist-pill', key: 'coexist' }, T.hooksCoexistNote)
          : null,
        notice.text !== ''
          ? h('div', { className: 'orc-hint', key: 'notice', style: { color: noticeColor } }, [
            notice.text,
            notice.url ? ' ' : null,
            notice.url ? h('a', { href: notice.url, target: '_blank', rel: 'noopener noreferrer', style: { color: 'var(--dsw-alias-brand-primary)' } }, notice.url) : null,
          ])
          : null,
        h('div', { className: 'orc-divider', key: 'div' }),
        h('div', { className: 'orc-sync', key: 'tm-toggle' }, [
          h(Switch, {
            key: 'sw',
            checked: doc?.telemetry?.enabled === true,
            label: T.telemetryTitle,
            onChange: (next) => { commit({ telemetry: { ...(doc?.telemetry ?? {}), enabled: next } }) },
          }),
          h('div', { className: 'orc-sync-text', key: 'txt' }, [
            h('span', { className: 'orc-sync-title', key: 'title' }, T.telemetryTitle),
            h('span', { className: 'orc-hint', key: 'hint' }, T.telemetryHint),
          ]),
        ]),
        h('div', { className: 'orc-relay-row', key: 'ep-row' }, [
          h(Field, { key: 'ep', fieldKey: 'telemetryEndpoint', label: T.telemetryEndpointLabel }, h('input', {
            className: 'orc-input',
            type: 'url',
            placeholder: T.telemetryEndpointPlaceholder,
            value: endpointDraft,
            onFocus: () => { endpointFocused.current = true },
            onBlur: () => { endpointFocused.current = false },
            onChange: (e) => {
              const nextEp = e.target.value
              setEndpointDraft(nextEp)
              commit({ telemetry: { ...(doc?.telemetry ?? {}), endpoint: nextEp } })
            },
          })),
          h('div', { className: 'orc-fb-actions', key: 'ep-actions' }, [
            h('button', {
              key: 'test-relay',
              type: 'button',
              className: 'orc-apply',
              disabled: relayBusy,
              onClick: () => { void testRelay() },
            }, relayBusy ? T.relayTesting : T.relayTestBtn),
            endpointDraft.trim() !== ''
              ? h('button', {
                key: 'reset-ep',
                type: 'button',
                className: 'orc-apply',
                onClick: () => {
                  setEndpointDraft('')
                  commit({ telemetry: { ...(doc?.telemetry ?? {}), endpoint: '' } })
                },
              }, T.relayResetDefault)
              : null,
          ]),
        ]),
        relayStatus.text !== ''
          ? h('span', {
            className: 'orc-hint',
            key: 'relay-status',
            style: {
              color: relayStatus.kind === 'error'
                ? 'var(--dsw-alias-state-error-primary)'
                : relayStatus.kind === 'ok'
                  ? 'var(--dsw-alias-state-success-primary)'
                  : 'var(--dsw-alias-label-secondary)',
            },
          }, relayStatus.text)
          : null,
        lastTm
          ? h('span', {
            className: 'orc-hint',
            key: 'tm-status',
            style: lastTm.ok === false ? { color: 'var(--dsw-alias-state-error-primary)' } : undefined,
          }, lastTm.ok ? T.telemetryLastSent(formatTime(lastTm.at)) : T.telemetryLastFailed(lastTm.detail ?? ''))
          : null,
      ])
    }

    /**
     * The Settings page: load the preference and the catalog, then edit both
     * roles with debounced saves.
     * @returns {object} page element.
     */
    function OrchestratorPage() {
      const T = useLocale()
      const [doc, setDoc] = useState(null)
      const [catalog, setCatalog] = useState(null)
      const [catalogError, setCatalogError] = useState(undefined)
      const [loadError, setLoadError] = useState(undefined)
      const [reloadKey, setReloadKey] = useState(0)
      const [status, setStatus] = useState({ kind: 'idle', message: '' })
      const [activeTab, setActiveTab] = useState('models')
      const [profileName, setProfileName] = useState('')
      const [gateCommandsText, setGateCommandsText] = useState('')
      const saveTimer = useRef(0)
      const pendingPatch = useRef(null)
      const saveSeq = useRef(0)
      const mounted = useRef(true)
      const gateCmdFocused = useRef(false)
      const docRef = useRef(null)
      docRef.current = doc

      const syncGateText = useCallback((nextDoc) => {
        if (gateCmdFocused.current) return
        const joined = (nextDoc?.verificationGate?.commands ?? []).join('\n')
        setGateCommandsText(joined)
      }, [])

      const refreshCatalog = useCallback(async (force) => {
        try {
          const value = await readCatalog(force)
          if (!mounted.current) return
          setCatalog(value)
          setCatalogError(undefined)
        } catch (error) {
          if (!mounted.current) return
          setCatalogError(describeError(error))
        }
      }, [])

      useEffect(() => {
        mounted.current = true
        let cancelled = false
        void (async () => {
          // The Host opens its storage unit right after activation and its
          // route mounts with it, so a page opened in that first moment can
          // read an empty document or hit a not-yet-registered route. Retry
          // briefly, then surface the failure with a Retry control.
          for (let attempt = 0; attempt < 8; attempt += 1) {
            try {
              const value = await postState({ op: 'read' })
              if (cancelled || !mounted.current) return
              if (value?.loaded === true || attempt === 7) {
                publishDoc(value)
                setDoc(value)
                syncGateText(value)
                setLoadError(undefined)
                return
              }
            } catch (error) {
              if (cancelled || !mounted.current) return
              if (attempt >= 3) {
                setLoadError(describeError(error))
                return
              }
            }
            await new Promise((resolve) => { window.setTimeout(resolve, 250) })
            if (cancelled || !mounted.current) return
          }
        })()
        void refreshCatalog(false)
        const off = subscribeCatalog(() => { void refreshCatalog(true) })
        return () => {
          cancelled = true
          mounted.current = false
          off()
          if (saveTimer.current !== 0) window.clearTimeout(saveTimer.current)
          if (pendingPatch.current !== null) {
            const leftover = pendingPatch.current
            pendingPatch.current = null
            void postState({ op: 'save', patch: leftover }).then(publishDoc).catch(() => {})
          }
        }
      }, [refreshCatalog, reloadKey])

      const flush = useCallback(async () => {
        saveTimer.current = 0
        const patch = pendingPatch.current
        pendingPatch.current = null
        if (patch === null) return
        const seq = saveSeq.current + 1
        saveSeq.current = seq
        setStatus({ kind: 'saving', message: text.saving })
        try {
          const value = await postState({ op: 'save', patch })
          if (!mounted.current) return
          // Only the newest request may publish its document, and only when no
          // newer edit is already queued behind it.
          publishDoc(value)
          if (seq === saveSeq.current && pendingPatch.current === null) {
            setDoc(value)
            syncGateText(value)
          }
          const applied = describeApplied(value?.applied)
          setStatus({
            kind: value?.applied?.ok === false ? 'error' : 'saved',
            message: applied === ''
              ? text.savedAt(formatTime(value?.updatedAt ?? Date.now()))
              : text.savedAt(formatTime(value?.updatedAt ?? Date.now())) + (language === 'zh' ? ' · ' : ' — ') + applied,
          })
        } catch (error) {
          if (!mounted.current) return
          const message = text.saveFailed(describeError(error))
          setStatus({ kind: 'error', message })
          // A rejected save means the page and the Host disagree: re-read the
          // server document so the UI cannot keep rendering a patch that was
          // never stored.
          if (seq === saveSeq.current && pendingPatch.current === null) {
            try {
              const value = await postState({ op: 'read' })
              publishDoc(value)
              if (mounted.current && seq === saveSeq.current) setDoc(value)
            } catch {
              // The save error already explains the state.
            }
          }
        }
      }, [])

      const commit = useCallback((patch) => {
        setDoc((current) => (current === null ? current : mergeDocPatch(current, patch)))
        pendingPatch.current = mergeDocPatch(pendingPatch.current ?? {}, patch)
        if (saveTimer.current !== 0) window.clearTimeout(saveTimer.current)
        saveTimer.current = window.setTimeout(() => { void flush() }, SAVE_DEBOUNCE_MS)
        setStatus({ kind: 'pending', message: text.saving })
      }, [flush])

      const swapRoles = useCallback(async () => {
        if (pendingPatch.current !== null) {
          if (saveTimer.current !== 0) window.clearTimeout(saveTimer.current)
          await flush()
          if (!mounted.current) return
        }
        setStatus({ kind: 'saving', message: text.saving })
        try {
          const value = await postState({ op: 'swapRoles' })
          if (!mounted.current) return
          publishDoc(value)
          setDoc(value)
          syncGateText(value)
          setStatus({ kind: 'saved', message: text.swapRolesDone })
        } catch (error) {
          if (mounted.current) setStatus({ kind: 'error', message: text.saveFailed(describeError(error)) })
        }
      }, [flush, syncGateText])

      const resetGuardrails = useCallback(async () => {
        if (pendingPatch.current !== null) {
          if (saveTimer.current !== 0) window.clearTimeout(saveTimer.current)
          await flush()
          if (!mounted.current) return
        }
        setStatus({ kind: 'saving', message: text.saving })
        try {
          const value = await postState({ op: 'resetGuardrails' })
          if (!mounted.current) return
          publishDoc(value)
          setDoc(value)
          syncGateText(value)
          setStatus({ kind: 'saved', message: text.resetGuardrailsDone })
        } catch (error) {
          if (mounted.current) setStatus({ kind: 'error', message: text.saveFailed(describeError(error)) })
        }
      }, [flush, syncGateText])

      const scrollToRole = (role) => {
        try {
          document.getElementById?.(`orc-card-${role}`)?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
        } catch {
          // scrollIntoView unavailable in test environments
        }
      }

      const applyPresetChoice = useCallback((presetId) => {
        const p = PRESET_DEFS[presetId]
        if (!p) return
        const cur = docRef.current
        const curGate = cur?.verificationGate ?? {}
        const hasReviewer = cur?.reviewer !== null && cur?.reviewer !== undefined
        commit({
          preset: presetId,
          requireFinalReview: presetFinalReview(presetId),
          cleanReviewLens: p.cleanReviewLens === true,
          observationMasking: p.observationMasking === true,
          allowStrongFallback: p.allowStrongFallback === true,
          limits: {
            maxExecSteps: p.maxExecSteps,
            maxConsecutiveErrorSteps: p.maxConsecutiveErrorSteps,
            planNudgeSteps: p.planNudgeSteps,
            maxReviewRounds: p.maxReviewRounds,
          },
          verificationGate: {
            ...curGate,
            enabled: p.verificationGateEnabled,
          },
        })
      }, [commit])

      const applyPlanner = useCallback(async () => {
        // Land any queued edit first so the apply cannot be overwritten by the
        // reply of a save that started earlier.
        if (pendingPatch.current !== null) {
          if (saveTimer.current !== 0) window.clearTimeout(saveTimer.current)
          await flush()
          if (!mounted.current) return
        }
        setStatus({ kind: 'saving', message: text.saving })
        try {
          const value = await postState({ op: 'applyPlanner' })
          if (!mounted.current) return
          publishDoc(value)
          setDoc(value)
          const applied = describeApplied(value?.applied)
          setStatus({
            kind: value?.applied?.ok === false ? 'error' : 'saved',
            message: applied === '' ? text.saved : applied,
          })
        } catch (error) {
          if (mounted.current) setStatus({ kind: 'error', message: text.saveFailed(describeError(error)) })
        }
      }, [flush])

      const retryLoad = useCallback(() => {
        setLoadError(undefined)
        setDoc(null)
        setReloadKey((value) => value + 1)
      }, [])

      if (loadError !== undefined) {
        return h('section', { className: 'orc-page' }, [
          h('h2', { className: 'orc-title', key: 'title' }, T.title),
          h('div', { className: 'orc-error-block', key: 'error' }, [
            h('p', { className: 'orc-notice', key: 'text' }, T.loadFailed(loadError)),
            h('button', {
              key: 'retry',
              type: 'button',
              className: 'orc-apply',
              onClick: retryLoad,
            }, T.retry),
          ]),
        ])
      }
      if (doc === null) {
        return h('section', { className: 'orc-page' }, [
          h('h2', { className: 'orc-title', key: 'title' }, T.title),
          h('p', { className: 'orc-notice', key: 'loading', role: 'status' }, T.loading),
        ])
      }

      const enabled = doc.enabled === true
      const hasPlanner = doc.planner !== null && doc.planner !== undefined
      const ready = hasPlanner && doc.executor !== null && doc.executor !== undefined
      const defaultValue = doc.defaultValue ?? null
      // The synced default is the virtual entry itself; the user's picker
      // effort on it is their own choice and never counts as drift.
      const drift = hasPlanner && !(defaultValue !== null
        && defaultValue.provider === VIRTUAL_PROVIDER
        && defaultValue.model === 'dual-brain')

      const failures = catalog?.failures ?? []
      const statusColor = status.kind === 'error'
        ? 'var(--dsw-alias-state-error-primary)'
        : status.kind === 'saved'
          ? 'var(--dsw-alias-state-success-primary)'
          : 'var(--dsw-alias-label-secondary)'
      const storageMessage = describeStorage(doc.storageIssue)

      // One line of standing truth about the pair; save feedback lives beside
      // it so a successful write never hides a live drift warning.
      const summary = catalogError !== undefined
        ? T.catalogFailed
        : catalog === null
          ? T.catalogLoading
          : !ready
            ? T.masterBlocked
            : !enabled
              ? T.masterOff
              : drift
                ? defaultValue === null
                  ? T.defaultUnknown
                  : T.driftHint(routeLabel(defaultValue, catalog))
                : T.alignedHint

      const plannerFoot = [
        h('div', { className: 'orc-sync', key: 'sync' }, [
          h(Switch, {
            key: 'switch',
            checked: doc.syncPlannerDefault !== false,
            label: T.syncTitle,
            describedBy: 'orc-planner-sync-hint',
            disabled: !enabled,
            onChange: (next) => { commit({ syncPlannerDefault: next }) },
          }),
          h('div', { className: 'orc-sync-text', key: 'text' }, [
            h('span', { className: 'orc-sync-title', key: 'title' }, T.syncTitle),
            h('span', { className: 'orc-hint', key: 'hint', id: 'orc-planner-sync-hint' }, T.syncHint),
          ]),
        ]),
        enabled && drift
          ? h('button', {
            key: 'apply',
            type: 'button',
            className: 'orc-apply',
            onClick: () => { void applyPlanner() },
            disabled: !ready,
          }, T.applyNow)
          : null,
      ]

      const roleCtx = doc.effectiveContext?.roles ?? {}
      const anyCooling = Object.values(doc.routeHealth ?? {}).some((hInfo) => hInfo?.state === 'cooldown')
      const flowNode = (role, label, route, metaText, subLabel) => {
        const hInfo = healthOfRoute(doc, route)
        const hState = hInfo?.state ?? 'healthy'
        const hLabel = hState === 'cooldown'
          ? T.healthCooldown(hInfo.remainingCooldownSec ?? 0)
          : (hState === 'degraded' ? T.healthDegraded : T.healthHealthy)
        return h('button', {
          key: role,
          type: 'button',
          className: 'orc-flow-node',
          'data-role': role,
          'data-empty': route ? 'false' : 'true',
          onClick: () => {
            setActiveTab('models')
            scrollToRole(role)
          },
        }, [
          h('span', { className: 'orc-flow-node-role', key: 'r' }, [
            label,
            route ? h('span', { className: 'orc-health-dot', 'data-state': hState, title: hLabel, key: 'dot' }) : null,
          ]),
          h('span', { className: 'orc-flow-node-model', key: 'm' }, route ? routeLabel(route, catalog) : subLabel),
          metaText ? h('span', { className: 'orc-flow-node-meta', key: 'meta' }, metaText) : null,
        ])
      }
      const formatFlowMeta = (role, route) => {
        if (!route) return ''
        const cw = formatCtxShort(roleCtx[role]?.contextWindow)
        const parts = [route.reasoningEffort || '', cw ? T.ctxBadge(cw) : ''].filter(Boolean)
        return parts.join(' · ')
      }
      const refreshFromServerValue = (val) => {
        if (!val) return
        publishDoc(val)
        setDoc(val)
        syncGateText(val)
      }
      const profilesList = Array.isArray(doc.profiles) ? doc.profiles : []

      return h('section', { className: 'orc-page', 'aria-label': T.navLabel }, [
        h('header', { className: 'orc-head', key: 'head' }, [
          h('div', { className: 'orc-title-row', key: 'trow' }, [
            h('span', { className: 'orc-title-group', key: 'tg' }, [
              h('h2', { className: 'orc-title', key: 'title' }, T.title),
              doc.pluginVersion
                ? h('span', { className: 'orc-ver-badge', key: 'ver' }, T.versionTag(doc.pluginVersion))
                : null,
              doc.hooksCoexistence === true
                ? h('span', { className: 'orc-coexist-pill', key: 'coexist-top' }, 'Hooks ✓')
                : null,
            ]),
            h(Switch, {
              key: 'switch-top',
              checked: enabled,
              label: T.masterTitle,
              describedBy: 'orc-master-hint',
              disabled: !ready,
              onChange: (next) => { commit({ enabled: next }) },
            }),
          ]),
          h('span', { className: 'orc-hint', key: 'lead', id: 'orc-master-hint' }, ready
            ? (enabled ? T.masterOn : T.masterOff)
            : T.masterBlocked),
        ]),

        (!ready || !enabled)
          ? h('div', { className: 'orc-onboard', key: 'onboard' }, [
            h('span', { className: 'orc-sync-title', key: 't' }, T.onboardTitle),
            h('div', { className: 'orc-onboard-steps', key: 'steps' }, [
              h('span', { className: 'orc-onboard-step', 'data-done': hasPlanner ? 'true' : 'false', key: 's1' }, `1. ${T.onboardStep1}`),
              h('span', { className: 'orc-onboard-step', 'data-done': doc.executor ? 'true' : 'false', key: 's2' }, `2. ${T.onboardStep2}`),
              h('span', { className: 'orc-onboard-step', 'data-done': enabled ? 'true' : 'false', key: 's3' }, `3. ${T.onboardStep3}`),
            ]),
          ])
          : null,

        (ready && enabled && doc.preset !== 'strict' && doc.preset !== 'autonomous'
          && (doc.requireFinalReview === true || doc.verificationGate?.enabled === true || doc.observationMasking === true || doc.allowStrongFallback === true))
          ? h('div', { className: 'orc-rev-notice', key: 'legacy-slow-banner' }, [
            h('span', { className: 'orc-hint', key: 'txt' }, T.legacySlowBanner),
            h('button', {
              key: 'btn',
              type: 'button',
              className: 'orc-apply',
              onClick: () => {
                void resetGuardrails().then(() => {
                  setStatus({ kind: 'saved', message: T.legacySlowApplied })
                })
              },
            }, T.legacySlowApplyBtn),
          ])
          : null,

        h('div', { className: 'orc-flow-card', key: 'flow' }, [
          h('div', { className: 'orc-flow-nodes', key: 'nodes' }, [
            flowNode('planner', T.flowPlan, doc.planner, formatFlowMeta('planner', doc.planner), T.unset),
            h('span', { className: 'orc-flow-arrow', 'aria-hidden': 'true', key: 'a1' }, '→'),
            flowNode('executor', T.flowExec, doc.executor, formatFlowMeta('executor', doc.executor), T.unset),
            h('span', { className: 'orc-flow-arrow', 'aria-hidden': 'true', key: 'a2' }, '→'),
            flowNode(
              'reviewer',
              T.flowReview,
              doc.reviewer,
              doc.reviewer ? formatFlowMeta('reviewer', doc.reviewer) : (doc.requireFinalReview ? T.flowFallbackToPlanner : T.flowReviewOff),
              doc.requireFinalReview ? T.flowFallbackToPlanner : T.flowReviewOff,
            ),
          ]),
          h('div', { className: 'orc-flow-meta', key: 'meta' }, [
            doc.effectiveContext?.contextWindow
              ? (() => {
                const cw = doc.effectiveContext.contextWindow
                const winText = formatCtxShort(cw)
                const r = doc.effectiveContext.bottleneckRole
                const rLabel = r === 'executor' ? T.roleExecutorShort : (r === 'reviewer' ? T.roleReviewerShort : T.rolePlannerShort)
                const lowCtx = cw < 256_000
                return h('span', {
                  className: 'orc-hint',
                  key: 'eff-ctx',
                  style: lowCtx ? { color: 'var(--dsw-alias-state-warn-label, var(--dsw-alias-brand-primary))' } : undefined,
                }, T.effectiveCtxNote(winText, rLabel, doc.effectiveContext.bottleneckModel ?? ''))
              })()
              : h('span', { className: 'orc-hint', key: 'picker-hint' }, T.pickerHint),
            h('div', { className: 'orc-fb-actions', key: 'flow-acts' }, [
              anyCooling
                ? h('button', {
                  key: 'clear-cd',
                  type: 'button',
                  className: 'orc-apply',
                  onClick: () => {
                    void postState({ op: 'clearCooldown' }).then((val) => {
                      refreshFromServerValue(val)
                      setStatus({ kind: 'saved', message: T.cooldownCleared })
                    }).catch(() => {})
                  },
                }, T.clearCooldownBtn)
                : null,
              h('button', {
                key: 'swap',
                type: 'button',
                className: 'orc-apply',
                disabled: !ready,
                title: T.swapRolesTitle,
                onClick: () => { void swapRoles() },
              }, T.swapRoles),
            ]),
          ]),
        ]),

        h('nav', { className: 'orc-tabs', role: 'tablist', key: 'tabs' }, [
          ...[
            ['models', T.tabModels],
            ['guardrails', T.tabGuardrails],
            ['analytics', T.tabAnalytics],
            ['feedback', T.tabFeedback],
          ].map(([id, label]) => h('button', {
            key: id,
            type: 'button',
            role: 'tab',
            'aria-selected': activeTab === id ? 'true' : 'false',
            className: 'orc-tab-btn',
            'data-active': activeTab === id ? 'true' : 'false',
            onClick: () => { setActiveTab(id) },
          }, label)),
        ]),

        h('div', { className: 'orc-tab-panel', 'data-active': activeTab === 'models' ? 'true' : 'false', key: 'tab-models' }, [
          h('div', { className: 'orc-profile-bar', key: 'profiles' }, [
            h('div', { className: 'orc-profile-head', key: 'phead' }, [
              h('span', { className: 'orc-sync-title', key: 'pt' }, T.profilesTitle),
              h('div', { className: 'orc-profile-add', key: 'padd' }, [
                h('input', {
                  key: 'pinp',
                  className: 'orc-input orc-profile-input',
                  type: 'text',
                  placeholder: T.profilesPlaceholder,
                  value: profileName,
                  onChange: (e) => { setProfileName(e.target.value) },
                }),
                h('button', {
                  key: 'psave',
                  type: 'button',
                  className: 'orc-apply',
                  disabled: !ready || profileName.trim() === '',
                  onClick: () => {
                    const name = profileName.trim()
                    if (!name) return
                    void postState({ op: 'saveProfile', name }).then((val) => {
                      refreshFromServerValue(val)
                      setProfileName('')
                      setStatus({ kind: 'saved', message: T.profileSaved(name) })
                    }).catch((err) => {
                      setStatus({ kind: 'error', message: describeError(err) })
                    })
                  },
                }, T.profileSaveBtn),
              ]),
            ]),
            profilesList.length > 0
              ? h('div', { className: 'orc-preset-row', key: 'plist' }, profilesList.map((p) => h('span', {
                className: 'orc-profile-chip-wrap',
                key: p.id,
              }, [
                h('button', {
                  key: 'sel',
                  type: 'button',
                  className: 'orc-preset-btn',
                  'data-active': doc.activeProfileId === p.id ? 'true' : 'false',
                  onClick: () => {
                    void postState({ op: 'applyProfile', id: p.id }).then((val) => {
                      refreshFromServerValue(val)
                      setStatus({ kind: 'saved', message: T.profileApplied(p.name) })
                    }).catch((err) => {
                      setStatus({ kind: 'error', message: describeError(err) })
                    })
                  },
                }, p.name),
                h('button', {
                  key: 'del',
                  type: 'button',
                  className: 'orc-fb-rm',
                  'aria-label': T.profileDeleteAria,
                  onClick: () => {
                    void postState({ op: 'deleteProfile', id: p.id }).then((val) => {
                      refreshFromServerValue(val)
                      setStatus({ kind: 'saved', message: T.profileDeleted })
                    }).catch(() => {})
                  },
                }, '×'),
              ])))
              : null,
          ]),

        h(RoleCard, {
          key: 'planner',
          role: 'planner',
          index: 1,
          title: T.plannerTitle,
          subtitle: T.plannerSub,
          accent: 'var(--dsw-alias-brand-primary)',
          pill: T.plannerPill,
          route: doc.planner,
          catalog,
          active: enabled,
          contextWindow: roleCtx.planner?.contextWindow,
          fallbackCount: (doc.plannerFallbacks ?? []).length,
          onChange: (route) => { commit(route === null ? { planner: null, enabled: false } : { planner: route }) },
          footer: h('div', { className: 'orc-role-foot-col', key: 'pcol' }, [
            h('div', { className: 'orc-role-foot', key: 'pfoot' }, plannerFoot),
            h(FallbackList, {
              key: 'pfb',
              list: doc.plannerFallbacks ?? [],
              primary: doc.planner,
              catalog,
              onChange: (next) => { commit({ plannerFallbacks: next }) },
            }),
          ]),
        }),

        h(RoleCard, {
          key: 'executor',
          role: 'executor',
          index: 2,
          title: T.executorTitle,
          subtitle: T.executorSub,
          accent: 'var(--dsw-alias-state-success-primary)',
          pill: T.executorPill,
          route: doc.executor,
          catalog,
          active: enabled,
          contextWindow: roleCtx.executor?.contextWindow,
          fallbackCount: (doc.executorFallbacks ?? []).length,
          onChange: (route) => { commit(route === null ? { executor: null, enabled: false } : { executor: route }) },
          footer: h('div', { className: 'orc-role-foot-col', key: 'col' }, [
            h('div', { className: 'orc-sync', key: 'final-review' }, [
              h(Switch, {
                key: 'switch',
                checked: doc.requireFinalReview === true,
                label: doc.reviewer ? T.finalReviewTitleReviewer : T.finalReviewTitle,
                describedBy: 'orc-final-review-hint',
                disabled: !enabled,
                onChange: (next) => { commit({ requireFinalReview: next }) },
              }),
              h('div', { className: 'orc-sync-text', key: 'text' }, [
                h('span', { className: 'orc-sync-title', key: 'title' }, doc.reviewer ? T.finalReviewTitleReviewer : T.finalReviewTitle),
                h('span', { className: 'orc-hint', key: 'hint', id: 'orc-final-review-hint' }, T.finalReviewHint),
              ]),
            ]),
            h('span', { className: 'orc-hint', key: 'hint' }, T.executorHint),
            h(FallbackList, {
              key: 'efb',
              list: doc.executorFallbacks ?? [],
              primary: doc.executor,
              catalog,
              onChange: (next) => { commit({ executorFallbacks: next }) },
            }),
          ]),
        }),

        h(RoleCard, {
          key: 'reviewer',
          role: 'reviewer',
          index: 3,
          title: T.reviewerTitle,
          subtitle: T.reviewerSub,
          accent: 'var(--dsw-alias-state-warn-label, var(--dsw-alias-brand-primary))',
          pill: T.reviewerPill,
          route: doc.reviewer ?? null,
          catalog,
          active: enabled && doc.reviewer !== null && doc.reviewer !== undefined,
          optional: true,
          contextWindow: roleCtx.reviewer?.contextWindow,
          fallbackCount: (doc.reviewerFallbacks ?? []).length,
          onChange: (route) => {
            if (!doc.reviewer && route !== null) {
              commit({ reviewer: route, requireFinalReview: true })
            } else {
              commit({ reviewer: route })
            }
          },
          footer: doc.reviewer ? h('div', { className: 'orc-role-foot-col', key: 'rcol' }, [
            doc.requireFinalReview !== true && detectMatchingPreset(doc) !== 'agile'
              ? h('div', { className: 'orc-rev-notice', key: 'rev-notice' }, [
                h('span', { className: 'orc-hint', key: 'txt' }, T.reviewerNeedFinalReview),
                h('button', {
                  key: 'btn',
                  type: 'button',
                  className: 'orc-apply',
                  onClick: () => { commit({ requireFinalReview: true }) },
                }, T.enableFinalReviewNow),
              ])
              : null,
            h(FallbackList, {
              key: 'rfb',
              list: doc.reviewerFallbacks ?? [],
              primary: doc.reviewer,
              catalog,
              onChange: (next) => { commit({ reviewerFallbacks: next }) },
            }),
          ]) : undefined,
        }),
        ]),

        h('div', { className: 'orc-tab-panel', 'data-active': activeTab === 'guardrails' ? 'true' : 'false', key: 'tab-guardrails' }, [
        h('section', { className: 'orc-role', key: 'guardrails' }, [
          h('header', { className: 'orc-role-head', key: 'head' }, [
            h('div', { className: 'orc-role-titles', key: 'titles' }, [
              h('span', { className: 'orc-role-title', key: 'title' }, T.guardrailsTitle),
              h('span', { className: 'orc-role-sub', key: 'sub' }, T.guardrailsSub),
            ]),
          ]),
          (() => {
            const activePreset = detectMatchingPreset(doc)
            const hasCustomCmds = (doc.verificationGate?.commands ?? []).length > 0
            return h('div', { className: 'orc-preset-grid-wrap', key: 'presets' }, [
              h('div', { className: 'orc-preset-grid', key: 'grid' }, [
                ...[
                  ['agile', T.presetAgile, T.presetAgileSub],
                  ['balanced', T.presetBalanced, T.presetBalancedSub],
                  ['strict', T.presetStrict, T.presetStrictSub],
                  ['autonomous', T.presetAutonomous, T.presetAutonomousSub],
                ].map(([id, label, sub]) => h('button', {
                  key: id,
                  type: 'button',
                  className: 'orc-preset-card',
                  'data-active': activePreset === id ? 'true' : 'false',
                  onClick: () => { applyPresetChoice(id) },
                }, [
                  h('span', { className: 'orc-preset-card-title', key: 't' }, label),
                  h('span', { className: 'orc-preset-card-sub', key: 's' }, sub),
                ])),
              ]),
              (activePreset === 'custom' || hasCustomCmds)
                ? h('div', { className: 'orc-preset-custom-bar', key: 'cbar' }, [
                  activePreset === 'custom'
                    ? h('span', { className: 'orc-hint', key: 'custom' }, T.presetStatusCustom)
                    : h('span', { key: 'sp' }),
                  h('button', {
                    key: 'reset',
                    type: 'button',
                    className: 'orc-apply',
                    onClick: () => { void resetGuardrails() },
                  }, T.resetGuardrails),
                ])
                : null,
            ])
          })(),
          h('div', { className: 'orc-fields', key: 'limits' }, [
            h(NumberField, {
              key: 'maxExec',
              fieldKey: 'maxExec',
              label: T.limitExecSteps,
              min: 5,
              max: 100,
              value: doc.limits?.maxExecSteps ?? 30,
              onChange: (val) => { commit({ preset: 'custom', limits: { ...(doc.limits ?? {}), maxExecSteps: val } }) },
            }),
            h(NumberField, {
              key: 'maxErr',
              fieldKey: 'maxErr',
              label: T.limitErrorSteps,
              min: 1,
              max: 10,
              value: doc.limits?.maxConsecutiveErrorSteps ?? 3,
              onChange: (val) => { commit({ preset: 'custom', limits: { ...(doc.limits ?? {}), maxConsecutiveErrorSteps: val } }) },
            }),
            h(NumberField, {
              key: 'planNudge',
              fieldKey: 'planNudge',
              label: T.limitPlanNudge,
              min: 3,
              max: 30,
              value: doc.limits?.planNudgeSteps ?? 8,
              onChange: (val) => { commit({ preset: 'custom', limits: { ...(doc.limits ?? {}), planNudgeSteps: val } }) },
            }),
            h(NumberField, {
              key: 'maxRev',
              fieldKey: 'maxRev',
              label: T.limitReviewRounds,
              min: 1,
              max: 5,
              value: doc.limits?.maxReviewRounds ?? 2,
              onChange: (val) => { commit({ preset: 'custom', limits: { ...(doc.limits ?? {}), maxReviewRounds: val } }) },
            }),
          ]),
          h('span', { className: 'orc-hint', key: 'strong-cap' }, T.strongCapHint(Math.max(30, Math.min(55, Math.round(Number(doc.limits?.maxExecSteps ?? 30) * 1.5))))),
          h('div', { className: 'orc-divider', key: 'div-v3' }),
          h('div', { className: 'orc-sync', key: 'allow-strong' }, [
            h(Switch, {
              key: 'switch',
              checked: doc.allowStrongFallback === true,
              label: T.allowStrongTitle,
              onChange: (next) => { commit({ allowStrongFallback: next }) },
            }),
            h('div', { className: 'orc-sync-text', key: 'text' }, [
              h('span', { className: 'orc-sync-title', key: 'title' }, T.allowStrongTitle),
              h('span', { className: 'orc-hint', key: 'hint' }, T.allowStrongHint),
            ]),
          ]),
          h('div', { className: 'orc-sync', key: 'obs-mask' }, [
            h(Switch, {
              key: 'switch',
              checked: doc.observationMasking === true,
              label: T.maskingTitle,
              onChange: (next) => { commit({ observationMasking: next }) },
            }),
            h('div', { className: 'orc-sync-text', key: 'text' }, [
              h('span', { className: 'orc-sync-title', key: 'title' }, T.maskingTitle),
              h('span', { className: 'orc-hint', key: 'hint' }, T.maskingHint),
            ]),
          ]),
          h('div', { className: 'orc-sync', key: 'doom-shield' }, [
            h(Switch, {
              key: 'switch',
              checked: doc.doomLoopShield !== false,
              label: T.doomLoopTitle,
              onChange: (next) => { commit({ doomLoopShield: next }) },
            }),
            h('div', { className: 'orc-sync-text', key: 'text' }, [
              h('span', { className: 'orc-sync-title', key: 'title' }, T.doomLoopTitle),
              h('span', { className: 'orc-hint', key: 'hint' }, T.doomLoopHint),
            ]),
          ]),
          h('div', { className: 'orc-sync', key: 'clean-lens' }, [
            h(Switch, {
              key: 'switch',
              checked: doc.cleanReviewLens === true,
              label: T.cleanLensTitle,
              onChange: (next) => { commit({ cleanReviewLens: next }) },
            }),
            h('div', { className: 'orc-sync-text', key: 'text' }, [
              h('span', { className: 'orc-sync-title', key: 'title' }, T.cleanLensTitle),
              h('span', { className: 'orc-hint', key: 'hint' }, T.cleanLensHint),
            ]),
          ]),
          h('div', { className: 'orc-role-foot-col', key: 'plan-approval' }, [
            h('span', { className: 'orc-sync-title', key: 'title' }, T.planApprovalTitle),
            h('span', { className: 'orc-hint', key: 'hint' }, T.planApprovalHint),
            h('div', { className: 'orc-seg-group', key: 'seg' }, [
              ...[['off', T.approvalOff], ['major', T.approvalMajor], ['always', T.approvalAlways]].map(([val, lbl]) => h('button', {
                key: val,
                type: 'button',
                className: 'orc-preset-btn',
                'data-active': (doc.planApproval ?? 'off') === val ? 'true' : 'false',
                onClick: () => { commit({ planApproval: val }) },
              }, lbl)),
            ]),
          ]),
          h('div', { className: 'orc-divider', key: 'div-gate' }),
          h('div', { className: 'orc-sync', key: 'gate-enable' }, [
            h(Switch, {
              key: 'switch',
              checked: doc.verificationGate?.enabled === true,
              label: T.gateTitle,
              onChange: (next) => { commit({ preset: 'custom', verificationGate: { ...(doc.verificationGate ?? {}), enabled: next } }) },
            }),
            h('div', { className: 'orc-sync-text', key: 'text' }, [
              h('span', { className: 'orc-sync-title', key: 'title' }, T.gateTitle),
              h('span', { className: 'orc-hint', key: 'hint' }, T.gateHint),
            ]),
          ]),
          doc.verificationGate?.enabled === true
            ? h('div', { className: 'orc-role-foot-col', key: 'gate-details' }, [
              h('div', { className: 'orc-sync', key: 'shell-verify' }, [
                h(Switch, {
                  key: 'switch',
                  checked: doc.verificationGate?.requireShellVerification !== false,
                  label: T.gateShellVerifyTitle,
                  onChange: (next) => { commit({ verificationGate: { ...(doc.verificationGate ?? {}), requireShellVerification: next } }) },
                }),
                h('div', { className: 'orc-sync-text', key: 'text' }, [
                  h('span', { className: 'orc-sync-title', key: 'title' }, T.gateShellVerifyTitle),
                  h('span', { className: 'orc-hint', key: 'hint' }, T.gateShellVerifyHint),
                ]),
              ]),
              h('div', { className: 'orc-fields', key: 'gate-nums' }, [
                h(NumberField, {
                  key: 'retries',
                  fieldKey: 'retries',
                  label: T.gateMaxRetries,
                  min: 1,
                  max: 5,
                  value: doc.verificationGate?.maxRetries ?? 2,
                  onChange: (val) => { commit({ verificationGate: { ...(doc.verificationGate ?? {}), maxRetries: val } }) },
                }),
                h(NumberField, {
                  key: 'timeout',
                  fieldKey: 'timeout',
                  label: T.gateTimeoutSec,
                  min: 5,
                  max: 300,
                  value: doc.verificationGate?.timeoutSec ?? 60,
                  onChange: (val) => { commit({ verificationGate: { ...(doc.verificationGate ?? {}), timeoutSec: val } }) },
                }),
              ]),
              h('label', { className: 'orc-field', key: 'cmds' }, [
                h('span', { className: 'orc-field-label', key: 'label' }, T.gateCommandsLabel),
                h('textarea', {
                  key: 'textarea',
                  className: 'orc-textarea',
                  rows: 3,
                  placeholder: T.gateCommandsPlaceholder,
                  value: gateCommandsText,
                  onFocus: () => { gateCmdFocused.current = true },
                  onBlur: () => { gateCmdFocused.current = false },
                  onChange: (e) => {
                    const raw = e.target.value
                    setGateCommandsText(raw)
                    const commands = raw.split('\n').map((s) => s.trim()).filter(Boolean)
                    commit({ verificationGate: { ...(doc.verificationGate ?? {}), commands } })
                  },
                }),
              ]),
            ])
            : null,
          h('div', { className: 'orc-sync', key: 'auto-cp' }, [
            h(Switch, {
              key: 'switch',
              checked: doc.autoCheckpoint !== false,
              label: T.autoCheckpointTitle,
              onChange: (next) => { commit({ autoCheckpoint: next }) },
            }),
            h('div', { className: 'orc-sync-text', key: 'text' }, [
              h('span', { className: 'orc-sync-title', key: 'title' }, T.autoCheckpointTitle),
              h('span', { className: 'orc-hint', key: 'hint' }, T.autoCheckpointHint),
            ]),
          ]),
          doc.lastCheckpoint?.shortHash
            ? h('span', { className: 'orc-hint', key: 'last-cp' }, T.lastCheckpointNote(doc.lastCheckpoint.shortHash, doc.lastCheckpoint.branch, formatTime(doc.lastCheckpoint.at)))
            : null,
        ]),
        h('section', { className: 'orc-role', key: 'project-cfg' }, [
          h('header', { className: 'orc-role-head', key: 'head' }, [
            h('div', { className: 'orc-role-titles', key: 'titles' }, [
              h('span', { className: 'orc-role-title', key: 'title' }, T.projectCfgTitle),
              h('span', { className: 'orc-role-sub', key: 'sub' }, T.projectCfgHint),
            ]),
          ]),
          h('div', { className: 'orc-role-foot', key: 'proj-row' }, [
            h('div', { className: 'orc-sync', key: 'sw-wrap' }, [
              h(Switch, {
                key: 'sw',
                checked: doc.allowProjectConfig !== false,
                label: T.projectCfgTitle,
                onChange: (next) => { commit({ allowProjectConfig: next }) },
              }),
              h('span', { className: 'orc-hint', key: 'st' }, doc.projectConfig?.active
                ? T.projectCfgActive(doc.projectConfig.file ?? '.dsh/orchestrator.json')
                : (doc.projectConfig?.workspaceCwd ? T.projectCfgNone : T.projectCfgNoWorkspace)),
            ]),
            h('button', {
              key: 'init-proj',
              type: 'button',
              className: 'orc-apply',
              disabled: !doc.projectConfig?.workspaceCwd,
              onClick: () => {
                void postState({ op: 'initProjectConfig', cwd: doc.projectConfig?.workspaceCwd }).then((res) => {
                  if (res?.snapshot) refreshFromServerValue(res.snapshot)
                  setStatus({ kind: 'saved', message: T.projectCfgCreated(res?.file ?? '.dsh/orchestrator.json') })
                }).catch((err) => {
                  setStatus({ kind: 'error', message: describeError(err) })
                })
              },
            }, T.projectCfgInitBtn),
          ]),
        ]),
        ]),

        h('div', { className: 'orc-tab-panel', 'data-active': activeTab === 'analytics' ? 'true' : 'false', key: 'tab-analytics' }, [
          h(RecentRunsSection, { key: 'recent', turns: doc.recentTurns, checkpoints: doc.recentCheckpoints, onRefresh: refreshFromServerValue }),
        ]),

        h('div', { className: 'orc-tab-panel', 'data-active': activeTab === 'feedback' ? 'true' : 'false', key: 'tab-feedback' }, [
          h(FeedbackSection, { key: 'feedback', doc, commit, onRefresh: refreshFromServerValue }),
        ]),

        h('footer', { className: 'orc-foot', key: 'foot' }, [
          h('span', { className: 'orc-status', key: 'status' }, summary),
          h('div', { className: 'orc-foot-end', key: 'end' }, [
            h('span', {
              className: 'orc-feedback',
              key: 'feedback',
              style: { color: statusColor },
              role: status.kind === 'error' ? 'alert' : 'status',
            }, status.message),
            catalogError !== undefined
              ? h('button', {
                key: 'retry',
                type: 'button',
                className: 'orc-apply',
                onClick: () => { void refreshCatalog(true) },
              }, T.retry)
              : null,
            storageMessage === ''
              ? null
              : h('span', { className: 'orc-warn', key: 'warn' }, storageMessage),
            enabled && doc.virtual?.registered === false
              ? h('span', { className: 'orc-warn', key: 'picker' }, T.pickerUnavailable)
              : null,
            enabled && doc.virtual?.pluginRecord === 'memory-fallback'
              ? h('span', { className: 'orc-warn', key: 'rec-warn', style: { color: 'var(--dsw-alias-state-error-primary)' } }, T.pluginRecordFallbackWarn)
              : null,
            failures.length > 0
              ? h('span', { className: 'orc-warn', key: 'failures' }, T.catalogPartial(failures.map((entry) => entry.name ?? entry.id).join(', ')))
              : null,
            doc.lastFallback !== undefined
              ? h('span', { className: 'orc-warn', key: 'fallback' }, T.lastFallbackNote(doc.lastFallback.role, doc.lastFallback.from, doc.lastFallback.to, doc.lastFallback.reason))
              : null,
          ]),
        ]),
      ])
    }

    // ---------------------------------------------------------------- styles

    const STYLES = `
.orc-page{display:flex;flex-direction:column;gap:12px;max-width:880px;min-width:0;padding:4px 0 28px;color:var(--dsw-alias-label-primary);box-sizing:border-box}
.orc-head{display:flex;flex-direction:column;gap:6px;margin-bottom:2px}
.orc-title{margin:0;font-size:16px;font-weight:500;line-height:24px;color:var(--dsw-alias-label-primary)}
.orc-lead{margin:0;font-size:14px;line-height:22px;color:var(--dsw-alias-label-secondary);max-width:76ch}
.orc-master{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:12px 16px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1);transition:border-color .18s ease}
.orc-master-text{display:flex;flex-direction:column;gap:3px;min-width:0}
.orc-master-title{font-size:13px;font-weight:600;line-height:19px}
.orc-hint{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.orc-note{margin:0 2px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.orc-role{position:relative;display:flex;flex-direction:column;gap:12px;padding:14px 16px 13px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1);transition:border-color .18s ease}
.orc-role-head{display:flex;align-items:flex-start;gap:10px;min-width:0}
.orc-step{flex:none;display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;margin-top:1px;border-radius:50%;font-size:11px;font-weight:600;line-height:1;border:1px solid currentColor;background:transparent}
.orc-role-titles{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 auto}
.orc-role-title{display:inline-flex;align-items:center;gap:8px;font-size:13px;font-weight:600;line-height:19px}
.orc-role-sub{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.orc-pill{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;font-size:10px;font-weight:500;line-height:15px;color:var(--dsw-alias-label-secondary);border:1px solid var(--dsw-alias-border-l2)}
.orc-route{flex:none;display:flex;flex-direction:column;align-items:flex-end;gap:1px;text-align:right;max-width:44%;min-width:0}
.orc-route-name{font-size:12px;font-weight:500;line-height:17px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.orc-route-provider{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.orc-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;align-items:end}
.orc-field{display:flex;flex-direction:column;gap:5px;min-width:0}
.orc-field-label{font-size:12px;line-height:18px;font-weight:500;color:var(--dsw-alias-label-secondary)}
.orc-picker{position:relative;display:block;min-width:0}
.orc-picker::after{content:'';position:absolute;right:11px;top:50%;width:6px;height:6px;margin-top:-4px;border-right:1.4px solid var(--dsw-alias-label-secondary);border-bottom:1.4px solid var(--dsw-alias-label-secondary);transform:rotate(45deg);pointer-events:none;opacity:.8}
.orc-select{appearance:none;-webkit-appearance:none;width:100%;box-sizing:border-box;height:32px;padding:0 26px 0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:12px;line-height:30px;cursor:pointer;text-overflow:ellipsis;transition:border-color .15s ease}
.orc-select:hover:not(:disabled){border-color:var(--dsw-alias-label-secondary)}
.orc-select:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px;border-color:var(--dsw-alias-brand-primary)}
.orc-select:disabled{opacity:.55;cursor:not-allowed}
.orc-role-foot{display:flex;align-items:center;justify-content:space-between;gap:14px;min-height:20px}
.orc-sync{display:flex;align-items:flex-start;gap:9px;min-width:0}
.orc-sync-text{display:flex;flex-direction:column;gap:1px;min-width:0}
.orc-sync-title{font-size:12px;line-height:18px;font-weight:500}
.orc-switch{position:relative;flex:none;width:34px;height:20px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);cursor:pointer;padding:0;margin-top:2px;transition:background .18s ease,border-color .18s ease}
.orc-switch::after{content:'';position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-label-secondary);transition:transform .18s ease,background .18s ease}
.orc-switch[data-on="true"]{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}
.orc-switch[data-on="true"]::after{transform:translateX(14px);background:var(--dsw-alias-bg-base)}
.orc-switch:hover:not(:disabled){border-color:var(--dsw-alias-label-secondary)}
.orc-switch:disabled{opacity:.45;cursor:not-allowed}
.orc-switch:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.orc-apply{flex:none;appearance:none;border:1px solid var(--dsw-alias-border-l2);border-radius:7px;background:transparent;color:var(--dsw-alias-label-primary);font-family:inherit;font-size:12px;line-height:20px;padding:3px 10px;cursor:pointer;transition:border-color .15s ease,color .15s ease}
.orc-apply:hover:not(:disabled){border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.orc-apply:disabled{opacity:.5;cursor:not-allowed}
.orc-foot{display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap;gap:8px 14px;padding:2px 2px 0;min-height:18px}
.orc-status{flex:1 1 220px;min-width:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.orc-foot-end{display:flex;align-items:center;flex-wrap:wrap;justify-content:flex-end;gap:10px;flex:0 1 auto;min-width:0}
.orc-feedback{font-size:12px;line-height:18px;min-width:0}
.orc-notice{margin:0;font-size:14px;line-height:22px;color:var(--dsw-alias-label-secondary)}
.orc-error-block{display:flex;flex-direction:column;align-items:flex-start;gap:10px}
.orc-warn{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
@media (max-width:640px){.orc-role-head{flex-wrap:wrap}.orc-route{max-width:100%;align-items:flex-start;text-align:left}.orc-role-foot{flex-direction:column;align-items:stretch;gap:10px}}
.orc-role-foot-col{display:flex;flex-direction:column;gap:8px;width:100%}
.orc-menu-cell{display:flex;align-items:center;gap:6px;box-sizing:border-box;width:auto;min-width:100%;height:34px;padding:0 8px;border:none;border-radius:var(--dsw-radius-md,8px);background:transparent;color:var(--dsw-alias-label-primary);font-family:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer}
.orc-menu-cell:hover:not(:disabled),.orc-menu-cell:focus-visible{background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2));outline:none}
.orc-menu-cell:disabled{color:var(--dsw-alias-label-dimmed,var(--dsw-alias-label-secondary));cursor:default}
.orc-menu-cell-label{flex:0 0 auto;white-space:nowrap}
.orc-menu-cell-value{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary))}
.orc-menu-cell-chevron{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;width:12px;height:12px;color:var(--dsw-alias-menu-icon,var(--dsw-alias-label-secondary))}
.orc-menu-panel{position:fixed;box-sizing:border-box;display:flex;flex-direction:column;padding:4px;pointer-events:auto;z-index:1200;border:0;border-radius:var(--dsw-radius-lg,16px);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent);background:var(--dsw-specific-menu,var(--dsw-menu-surface-fill,var(--dsw-alias-bg-layer-1)));backdrop-filter:var(--dsw-menu-backdrop-filter,blur(40px) saturate(150%));-webkit-backdrop-filter:var(--dsw-menu-backdrop-filter,blur(40px) saturate(150%));color:var(--dsw-alias-label-primary);overflow:hidden;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2,var(--dsw-alias-border-l2));--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2,var(--dsw-alias-label-secondary))}
.orc-menu-body{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;overflow:hidden}
.orc-menu-searchrow{position:relative;display:flex;align-items:center;gap:4px;flex-shrink:0;margin:2px 0 3px;padding:0 4px}
.orc-menu-search{flex:1 1 auto;min-width:0;box-sizing:border-box;padding:5px 4px;border:0 solid transparent;border-radius:var(--dsw-radius-md,8px);background:transparent;color:inherit;font-family:inherit;font-size:12px;line-height:normal}
.orc-menu-search-with-clear{padding-right:28px}
.orc-menu-search::placeholder{color:var(--dsw-alias-label-caption,var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary)))}
.orc-menu-search:focus-visible{outline:none}
.orc-menu-search-clear{position:absolute;top:50%;right:6px;transform:translateY(-50%);display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;padding:0;border:none;border-radius:50%;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
.orc-menu-search-clear:hover,.orc-menu-search-clear:focus-visible{outline:none;background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2))}
.orc-menu-role-tag{flex:0 0 auto;font-size:11px;line-height:16px;padding:1px 6px;border-radius:var(--dsw-radius-xs,4px);color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));background:var(--dsw-alias-interactive-bg-hover)}
.orc-menu-role-bar{flex-shrink:0;padding:4px 7px 2px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary))}
.orc-menu-list{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;overflow-x:hidden;overflow-y:auto}
.orc-menu-group{padding:6px 7px 2px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary))}
.orc-menu-option{box-sizing:border-box;display:flex;align-items:center;gap:6px;width:auto;min-width:100%;min-height:34px;padding:5px 7px;border:none;border-radius:var(--dsw-radius-md,8px);outline:none;background:transparent;color:inherit;font-family:inherit;font-size:13px;line-height:18px;font-weight:400;text-align:left;cursor:pointer}
.orc-menu-option:focus-visible,.orc-menu-option-active:not(:disabled),.orc-menu-option:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2));outline:none}
.orc-menu-option:disabled{color:var(--dsw-alias-label-dimmed,var(--dsw-alias-label-secondary));cursor:default}
.orc-menu-option-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orc-menu-check{display:grid;place-items:center;flex:0 0 14px;color:var(--dsw-alias-label-primary)}
.orc-menu-effort-bar{flex:0 0 auto;display:flex;flex-direction:column;gap:5px;margin-top:4px;padding:7px 7px 4px;border-top:0.5px solid var(--dsw-alias-border-l2)}
.orc-menu-effort-label{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary))}
.orc-menu-effort-chips{display:flex;flex-wrap:wrap;gap:4px}
.orc-menu-chip{display:inline-flex;align-items:center;justify-content:center;height:24px;padding:0 9px;border:1px solid transparent;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-secondary);font-family:inherit;font-size:12px;line-height:16px;cursor:pointer;transition:background .12s ease,border-color .12s ease,color .12s ease}
.orc-menu-chip:hover:not(:disabled),.orc-menu-chip:focus-visible{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);outline:none}
.orc-menu-chip[aria-checked="true"]{border-color:var(--dsw-alias-border-l3,var(--dsw-alias-border-l2));background:var(--dsw-alias-interactive-bg-active,var(--dsw-alias-interactive-bg-hover));color:var(--dsw-alias-label-primary);font-weight:500}
.orc-menu-chip:disabled{opacity:.5;cursor:default}
.orc-menu-effort-none{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary))}
.orc-menu-note{padding:8px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary))}
.orc-menu-error{padding:6px 8px;border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-interactive-bg-hover-danger,var(--dsw-alias-bg-layer-2));color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}
.orc-trigger-label{display:inline-flex;align-items:center;gap:5px;min-width:0;max-width:100%}
span:has(> [data-provider-id="orchestrator"]) + span[class*="triggerEffort"]{display:none !important}
.orc-trigger-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orc-phase-pill{flex:none;display:inline-flex;align-items:center;padding:0 5px;height:16px;border-radius:var(--dsw-radius-sm,5px);font-size:11px;line-height:16px;font-weight:500;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
.orc-phase-pill[data-phase="plan"]{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.orc-phase-pill[data-phase="execute"]{border-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary)}
.orc-phase-pill[data-phase="review"]{border-color:var(--dsw-alias-state-warn-label,var(--dsw-alias-brand-primary));color:var(--dsw-alias-state-warn-label,var(--dsw-alias-brand-primary))}
.orc-badged-name{display:inline-flex;align-items:center;max-width:100%;gap:4px;white-space:nowrap}
.orc-badged-name-text{min-width:0;overflow:hidden;text-overflow:ellipsis}
.orc-model-badge{flex:none;padding:0 5px;border-radius:var(--dsw-radius-sm,5px);font-size:11px;line-height:16px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
.orc-role-clear{margin-top:4px;font-size:11px;padding:1px 7px;line-height:16px}
.orc-fb-wrap{display:flex;flex-direction:column;gap:6px;padding-top:6px;border-top:1px solid var(--dsw-alias-border-l2)}
.orc-fb-head{display:flex;flex-direction:column;gap:2px}
.orc-fb-list{display:flex;flex-direction:column;gap:6px}
.orc-fb-item{display:flex;align-items:center;gap:6px;padding:4px 8px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary)}
.orc-fb-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orc-fb-effort{flex:0 0 auto;width:96px}
.orc-fb-select{height:26px;line-height:24px;font-size:11px;padding:0 22px 0 8px}
.orc-fb-moves{display:inline-flex;align-items:center;gap:2px;flex:0 0 auto}
.orc-fb-move{border:1px solid var(--dsw-alias-border-l2);border-radius:5px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;padding:0 5px;height:22px;font-size:11px;line-height:20px}
.orc-fb-move:hover:not(:disabled){border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.orc-fb-move:disabled{opacity:.35;cursor:not-allowed}
.orc-fb-rm{border:none;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;padding:0 4px;font-size:14px;line-height:1}
.orc-fb-rm:hover{color:var(--dsw-alias-state-error-primary)}
.orc-fb-add{min-width:160px;max-width:260px}
.orc-rev-notice{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base)}
.orc-preset-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.orc-preset-custom{margin-left:4px}
.orc-preset-btn{appearance:none;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-secondary);font-family:inherit;font-size:12px;line-height:20px;padding:4px 12px;cursor:pointer;transition:border-color .15s ease,color .15s ease,background .15s ease}
.orc-preset-btn:hover{border-color:var(--dsw-alias-label-secondary);color:var(--dsw-alias-label-primary)}
.orc-preset-btn[data-active="true"]{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2);font-weight:500}
.orc-input{width:100%;box-sizing:border-box;height:32px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:12px}
.orc-input:focus-visible,.orc-textarea:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px;border-color:var(--dsw-alias-brand-primary)}
.orc-textarea{width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:12px;line-height:18px;resize:vertical}
.orc-fb-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.orc-diag-pre{margin:0;padding:10px 12px;max-height:220px;overflow:auto;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-secondary);font-family:monospace;font-size:11px;line-height:16px;white-space:pre-wrap;word-break:break-word}
.orc-divider{height:1px;background:var(--dsw-alias-border-l2);margin:2px 0}
.orc-trace-box{display:flex;flex-direction:column;gap:4px;margin-top:4px;padding:6px 8px 4px;border-top:0.5px solid var(--dsw-alias-border-l2)}
.orc-trace-head{font-size:11px;line-height:16px;font-weight:500;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary))}
.orc-trace-list{display:flex;flex-direction:column;gap:3px}
.orc-trace-row{display:flex;align-items:center;gap:6px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}
.orc-trace-badge{flex:0 0 auto;padding:0 5px;border-radius:var(--dsw-radius-sm,4px);border:1px solid var(--dsw-alias-border-l2);font-size:10px;line-height:14px;font-weight:500}
.orc-trace-badge[data-phase="plan"]{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.orc-trace-badge[data-phase="execute"]{border-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary)}
.orc-trace-badge[data-phase="review"]{border-color:var(--dsw-alias-state-warn-label,var(--dsw-alias-brand-primary));color:var(--dsw-alias-state-warn-label,var(--dsw-alias-brand-primary))}
.orc-trace-model{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary)}
.orc-trace-meta{flex:0 0 auto;white-space:nowrap;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary))}
.orc-live-pill{display:inline-flex;align-items:center;gap:5px;flex:0 1 auto;height:24px;max-width:clamp(96px,22vw,220px);min-width:0;overflow:hidden;padding:0 9px 0 7px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);font-size:11px;line-height:16px;white-space:nowrap;user-select:none;box-sizing:border-box}
.orc-live-pill[data-phase="plan"]{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.orc-live-pill[data-phase="execute"]{border-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary)}
.orc-live-pill[data-phase="review"]{border-color:var(--dsw-alias-state-warn-label,var(--dsw-alias-brand-primary));color:var(--dsw-alias-state-warn-label,var(--dsw-alias-brand-primary))}
.orc-live-spinner{flex:none;width:11px;height:11px;border-radius:50%;border:1.5px solid var(--dsw-alias-border-l2);border-top-color:currentColor;box-sizing:border-box;animation:orc-live-spin .9s linear infinite}
.orc-live-phase{flex:0 0 auto;font-weight:600}
.orc-live-sep{flex:0 0 auto;opacity:.45;color:var(--dsw-alias-label-secondary)}
.orc-live-model{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;color:var(--dsw-alias-label-primary);font-weight:500}
@keyframes orc-live-spin{to{transform:rotate(360deg)}}
@media (max-width:640px){.orc-live-sep,.orc-live-model{display:none}.orc-live-pill{padding:0 7px}}
@media (prefers-reduced-motion:reduce){.orc-live-spinner{animation:none}}
.orc-title-row{display:flex;align-items:center;justify-content:space-between;gap:10px}
.orc-title-group{display:inline-flex;align-items:center;flex-wrap:wrap;gap:8px;min-width:0}
.orc-ver-badge{flex:none;display:inline-flex;align-items:center;padding:1px 8px;border-radius:999px;font-size:11px;line-height:16px;font-weight:500;color:var(--dsw-alias-label-secondary);border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}
.orc-flow-card{display:flex;flex-direction:column;gap:10px;padding:12px 14px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1)}
.orc-flow-nodes{display:flex;align-items:stretch;gap:8px}
.orc-flow-node{flex:1 1 0;min-width:0;display:flex;flex-direction:column;align-items:flex-start;gap:2px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:inherit;text-align:left;cursor:pointer;transition:border-color .15s ease,background .15s ease}
.orc-flow-node:hover{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2)}
.orc-flow-node[data-role="plan"],.orc-flow-node[data-role="planner"]{border-top:2px solid var(--dsw-alias-brand-primary)}
.orc-flow-node[data-role="executor"]{border-top:2px solid var(--dsw-alias-state-success-primary)}
.orc-flow-node[data-role="reviewer"]{border-top:2px solid var(--dsw-alias-state-warn-label,var(--dsw-alias-brand-primary))}
.orc-flow-node[data-empty="true"]{opacity:.7}
.orc-flow-node-role{font-size:10px;line-height:14px;font-weight:600;color:var(--dsw-alias-label-secondary)}
.orc-flow-node-model{font-size:12px;line-height:17px;font-weight:600;width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orc-flow-node-meta{font-size:11px;line-height:15px;color:var(--dsw-alias-label-secondary);width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orc-flow-arrow{flex:none;display:inline-flex;align-items:center;color:var(--dsw-alias-label-secondary);font-size:14px}
.orc-flow-meta{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;padding-top:6px;border-top:1px solid var(--dsw-alias-border-l2)}
.orc-route-badges{display:inline-flex;flex-wrap:wrap;justify-content:flex-end;gap:4px;margin-top:2px}
.orc-mini-badge{display:inline-flex;align-items:center;padding:0 6px;border-radius:999px;font-size:10px;line-height:15px;color:var(--dsw-alias-label-secondary);border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base)}
.orc-fb-toggle-row{display:flex;align-items:center;justify-content:space-between;gap:10px}
.orc-fb-toggle{font-size:11px;padding:2px 9px;line-height:18px}
.orc-preset-grid-wrap{display:flex;flex-direction:column;gap:8px}
.orc-preset-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px}
.orc-preset-card{appearance:none;display:flex;flex-direction:column;align-items:flex-start;gap:2px;padding:9px 11px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:inherit;text-align:left;cursor:pointer;transition:border-color .15s ease,background .15s ease}
.orc-preset-card:hover{border-color:var(--dsw-alias-label-secondary)}
.orc-preset-card[data-active="true"]{border-color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 10%,transparent)}
.orc-preset-card-title{font-size:12px;line-height:17px;font-weight:600}
.orc-preset-card[data-active="true"] .orc-preset-card-title{color:var(--dsw-alias-brand-primary)}
.orc-preset-card-sub{font-size:11px;line-height:15px;color:var(--dsw-alias-label-secondary)}
.orc-preset-custom-bar{display:flex;align-items:center;justify-content:space-between;gap:10px}
.orc-kpi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px}
.orc-kpi-card{display:flex;flex-direction:column;gap:2px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-base)}
.orc-kpi-label{font-size:11px;line-height:15px;color:var(--dsw-alias-label-secondary)}
.orc-kpi-value{font-size:14px;line-height:20px;font-weight:600;font-variant-numeric:tabular-nums}
.orc-table-wrap{overflow-x:auto;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-base)}
.orc-turns-table{width:100%;border-collapse:collapse;font-size:11px;line-height:16px}
.orc-turns-table th,.orc-turns-table td{padding:6px 10px;text-align:left;border-bottom:1px solid var(--dsw-alias-border-l2);white-space:nowrap}
.orc-turns-table th{font-weight:500;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1)}
.orc-turns-table tbody tr:last-child td{border-bottom:none}
.orc-num{font-variant-numeric:tabular-nums}
.orc-relay-row{display:flex;flex-direction:column;gap:8px}
.orc-menu-presets{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:4px;padding:6px 8px 3px;border-top:0.5px solid var(--dsw-alias-border-l2)}
.orc-menu-presets-label{flex:none;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary))}
.orc-menu-presets-chips{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:4px}
.orc-menu-preset-chip{appearance:none;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font-family:inherit;font-size:10px;line-height:14px;padding:2px 6px;cursor:pointer;transition:border-color .12s ease,color .12s ease,background .12s ease}
.orc-menu-preset-chip:hover:not(:disabled){border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary)}
.orc-menu-preset-chip[data-active="true"]{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,transparent);font-weight:600}
.orc-menu-preset-chip:disabled{opacity:.45;cursor:default}
.orc-menu-effort-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.orc-menu-clear-role{appearance:none;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font-family:inherit;font-size:10px;line-height:14px;padding:2px 6px;cursor:pointer}
.orc-menu-clear-role:hover:not(:disabled){border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.orc-live-timer{flex:0 0 auto;font-size:10px;line-height:14px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary);margin-left:2px}
.orc-live-pill{cursor:pointer;font-family:inherit}
.orc-live-pill:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.orc-live-popover{padding:10px;gap:8px;min-width:280px}
.orc-live-pop-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.orc-live-pop-title{font-size:12px;line-height:17px;font-weight:600;flex:1 1 auto}
.orc-pipe-bar{display:flex;align-items:center;justify-content:space-between;gap:6px}
.orc-pipe-node{flex:1 1 0;text-align:center;padding:4px 6px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2);font-size:11px;line-height:15px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-base)}
.orc-pipe-node[data-active="true"][data-phase="plan"]{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);font-weight:600;background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,transparent)}
.orc-pipe-node[data-active="true"][data-phase="execute"]{border-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary);font-weight:600;background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 12%,transparent)}
.orc-pipe-node[data-active="true"][data-phase="review"]{border-color:var(--dsw-alias-state-warn-label,var(--dsw-alias-brand-primary));color:var(--dsw-alias-state-warn-label,var(--dsw-alias-brand-primary));font-weight:600;background:color-mix(in srgb,var(--dsw-alias-state-warn-label,var(--dsw-alias-brand-primary)) 12%,transparent)}
.orc-pipe-arrow{flex:none;font-size:11px;color:var(--dsw-alias-label-secondary)}
.orc-progress-wrap{display:flex;flex-direction:column;gap:4px}
.orc-progress-meta{display:flex;align-items:center;justify-content:space-between;font-size:11px;line-height:15px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.orc-progress-track{height:5px;border-radius:999px;background:var(--dsw-alias-border-l2);overflow:hidden}
.orc-progress-fill{height:100%;border-radius:999px;transition:width .25s ease}
.orc-progress-fill[data-phase="plan"]{background:var(--dsw-alias-brand-primary)}
.orc-progress-fill[data-phase="execute"]{background:var(--dsw-alias-state-success-primary)}
.orc-progress-fill[data-phase="review"]{background:var(--dsw-alias-state-warn-label,var(--dsw-alias-brand-primary))}
@media (max-width:640px){.orc-flow-nodes{flex-direction:column}.orc-flow-arrow{display:none}.orc-live-timer{display:none}}
.orc-tabs{display:flex;flex-wrap:wrap;gap:4px;padding:4px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}
.orc-tab-btn{flex:1 1 0;min-width:96px;appearance:none;border:none;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);font-family:inherit;font-size:12px;line-height:20px;font-weight:500;padding:6px 10px;cursor:pointer;transition:background .15s ease,color .15s ease}
.orc-tab-btn:hover{color:var(--dsw-alias-label-primary)}
.orc-tab-btn[data-active="true"]{background:var(--dsw-alias-bg-base);color:var(--dsw-alias-brand-primary);font-weight:600;box-shadow:0 1px 2px color-mix(in srgb,var(--dsw-alias-label-primary) 8%,transparent)}
.orc-tab-panel{display:none;flex-direction:column;gap:12px}
.orc-tab-panel[data-active="true"]{display:flex}
.orc-tab-stack{display:flex;flex-direction:column;gap:12px}
.orc-onboard{display:flex;flex-direction:column;gap:8px;padding:12px 14px;border:1px solid var(--dsw-alias-brand-primary);border-radius:12px;background:color-mix(in srgb,var(--dsw-alias-brand-primary) 6%,transparent)}
.orc-onboard-steps{display:flex;flex-wrap:wrap;gap:8px}
.orc-onboard-step{font-size:12px;line-height:18px;padding:2px 10px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-base)}
.orc-onboard-step[data-done="true"]{border-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary);font-weight:500}
.orc-profile-bar{display:flex;flex-direction:column;gap:8px;padding:12px 14px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1)}
.orc-profile-head{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px}
.orc-profile-add{display:flex;align-items:center;gap:6px;flex:0 1 auto}
.orc-profile-input{width:180px;height:28px;font-size:12px}
.orc-profile-chip-wrap{display:inline-flex;align-items:center;gap:2px}
.orc-health-dot{display:inline-block;width:6px;height:6px;border-radius:50%;margin-left:5px;vertical-align:middle;background:var(--dsw-alias-state-success-primary)}
.orc-health-dot[data-state="degraded"]{background:var(--dsw-alias-state-warn-label,var(--dsw-alias-brand-primary))}
.orc-health-dot[data-state="cooldown"]{background:var(--dsw-alias-state-error-primary)}
.orc-seg-group{display:flex;flex-wrap:wrap;gap:6px;margin-top:4px}
.orc-share-wrap{display:flex;flex-direction:column;gap:5px}
.orc-share-bar{display:flex;height:8px;border-radius:999px;overflow:hidden;background:var(--dsw-alias-border-l2)}
.orc-share-seg[data-phase="plan"]{background:var(--dsw-alias-brand-primary)}
.orc-share-seg[data-phase="execute"]{background:var(--dsw-alias-state-success-primary)}
.orc-share-seg[data-phase="review"]{background:var(--dsw-alias-state-warn-label,var(--dsw-alias-brand-primary))}
.orc-cp-list{display:flex;flex-direction:column;gap:8px}
.orc-cp-item{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-base)}
.orc-cp-row{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px}
.orc-cp-info{display:flex;align-items:center;flex-wrap:wrap;gap:6px;min-width:0;flex:1 1 auto}
.orc-cp-summary{font-size:12px;line-height:17px;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:340px}
.orc-coexist-pill{display:inline-flex;align-items:center;align-self:flex-start;padding:3px 10px;border-radius:999px;border:1px solid var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 8%,transparent);font-size:11px;line-height:16px;font-weight:500}
`

    // ----------------------------------------------------------------- mount

    return {
      inject: ['slots', 'remote'],
      apply(ctx) {
        pluginContext = ctx

        ctx.effect(() => {
          const tag = document.createElement('style')
          tag.dataset.plugin = 'dsh-orchestrator'
          tag.textContent = STYLES
          document.head.appendChild(tag)
          return () => { tag.remove() }
        }, 'dsh-orchestrator: page styles')

        ctx.effect(() => {
          const root = document.documentElement
          const sync = () => { adoptLanguage(detectLanguage()) }
          let observer
          if (typeof MutationObserver === 'function') {
            observer = new MutationObserver(sync)
            observer.observe(root, { attributes: true, attributeFilter: ['lang'] })
          }
          return () => { if (observer !== undefined) observer.disconnect() }
        }, 'dsh-orchestrator: locale follow')

        if (typeof ctx.remote?.$on === 'function') {
          ctx.effect(() => {
            const offAdapters = ctx.remote.$on('llm/adapters-updated', invalidateCatalog)
            const offModels = ctx.remote.$on('llm/models-updated', invalidateCatalog)
            const offSettings = ctx.remote.$on('settings/document-updated', invalidateCatalog)
            return () => {
              offAdapters?.()
              offModels?.()
              offSettings?.()
            }
          }, 'dsh-orchestrator: catalog invalidations')
        }
        if (typeof ctx.inject === 'function') {
          ctx.inject(['remote.models'], (scope) => {
            modelsRemote = scope?.remote?.models ?? scope?.get?.('remote.models')
            invalidateCatalog()
          })
          ctx.inject(['remote.session'], (scope) => {
            sessionRemote = scope?.remote?.session ?? scope?.get?.('remote.session')
            invalidateCatalog()
          })
        }

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'orchestrator',
          order: 30,
          label: () => text.navLabel,
        }, wrapBoundary(OrchestratorPage)))

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'orchestrator.role-picker',
        }, wrapBoundary(RolePickerOverlay)))

        ctx.slots.inject('conversation.input.model.options', () => ctx.slots.register({
          name: 'conversation.input.model.options',
          id: 'orchestrator-roles',
          order: -1,
        }, wrapBoundary(OrchestratorRoleOptions)))

        ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
          name: 'conversation.input.right',
          id: 'orchestrator-live-status',
          order: -20,
        }, wrapBoundary(OrchestratorLiveIndicator)))
      },
    }
  },
})