export const PHASES = ['plan', 'execute', 'review']
export const WORKFLOW_EVENT_TYPE = 'plugin:dsh-orchestrator/workflow'
export const MAX_EXEC_STEPS = 20
export const MAX_CONSECUTIVE_ERROR_STEPS = 2
export const PLAN_NUDGE_STEPS = 5
export const MAX_REVIEW_ROUNDS = 2
export const STRONG_EXEC_NUDGE_STEPS = 28
export const STRONG_EXEC_HARD_CAP = 45

export function strongHardCapOf(limits = DEFAULT_LIMITS) {
  const l = normalizeLimits(limits)
  return Math.max(30, Math.min(55, Math.round(l.maxExecSteps * 1.5)))
}

export function strongEffectiveCapOf(limits = DEFAULT_LIMITS, strongCapTrips = 0) {
  if (Number(strongCapTrips) >= 1) return 15
  return strongHardCapOf(limits)
}

export const DEFAULT_LIMITS = Object.freeze({
  maxExecSteps: MAX_EXEC_STEPS,
  maxConsecutiveErrorSteps: MAX_CONSECUTIVE_ERROR_STEPS,
  planNudgeSteps: PLAN_NUDGE_STEPS,
  maxReviewRounds: MAX_REVIEW_ROUNDS,
})

export const GUARDRAIL_PRESETS = Object.freeze({
  agile: Object.freeze({
    maxExecSteps: 15,
    maxConsecutiveErrorSteps: 2,
    planNudgeSteps: 4,
    maxReviewRounds: 1,
    requireFinalReview: false,
    verificationGateEnabled: false,
    cleanReviewLens: false,
    observationMasking: false,
    allowStrongFallback: false,
  }),
  balanced: Object.freeze({
    maxExecSteps: 20,
    maxConsecutiveErrorSteps: 2,
    planNudgeSteps: 5,
    maxReviewRounds: 2,
    requireFinalReview: false,
    verificationGateEnabled: false,
    cleanReviewLens: false,
    observationMasking: false,
    allowStrongFallback: false,
  }),
  strict: Object.freeze({
    maxExecSteps: 20,
    maxConsecutiveErrorSteps: 2,
    planNudgeSteps: 6,
    maxReviewRounds: 3,
    requireFinalReview: true,
    verificationGateEnabled: true,
    cleanReviewLens: true,
    observationMasking: true,
    allowStrongFallback: false,
  }),
  autonomous: Object.freeze({
    maxExecSteps: 35,
    maxConsecutiveErrorSteps: 3,
    planNudgeSteps: 8,
    maxReviewRounds: 2,
    requireFinalReview: true,
    verificationGateEnabled: true,
    cleanReviewLens: false,
    observationMasking: true,
    allowStrongFallback: true,
  }),
})

export function isApprovalAffirmative(text) {
  if (typeof text !== 'string') return false
  const trimmed = text.trim()
  if (trimmed === '' || trimmed.length > 48) return false
  return /^(?:同意|批准|确认|继续|执行|开始|通过|可以|好|好的|没问题|开干|开始执行|按计划执行|ok|okay|yes|yep|y|go|approve|approved|proceed|continue|lgtm|looks good)[!！。.,，\s]*$/i.test(trimmed)
}

function clampInt(value, min, max, fallback) {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  const int = Math.round(num)
  if (int < min) return min
  if (int > max) return max
  return int
}

export function normalizeLimits(raw) {
  const src = raw !== null && typeof raw === 'object' ? raw : {}
  return {
    maxExecSteps: clampInt(src.maxExecSteps, 5, 100, DEFAULT_LIMITS.maxExecSteps),
    maxConsecutiveErrorSteps: clampInt(src.maxConsecutiveErrorSteps, 1, 10, DEFAULT_LIMITS.maxConsecutiveErrorSteps),
    planNudgeSteps: clampInt(src.planNudgeSteps, 3, 30, DEFAULT_LIMITS.planNudgeSteps),
    maxReviewRounds: clampInt(src.maxReviewRounds, 1, 5, DEFAULT_LIMITS.maxReviewRounds),
  }
}

export function presetFinalReview(presetId) {
  return GUARDRAIL_PRESETS[presetId]?.requireFinalReview === true
}

export function detectMatchingPreset(doc) {
  if (doc === null || typeof doc !== 'object') return 'custom'
  const l = normalizeLimits(doc.limits)
  const gateOn = doc.verificationGate?.enabled === true
  const finalOn = doc.requireFinalReview === true
  for (const [id, p] of Object.entries(GUARDRAIL_PRESETS)) {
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

const MAX_PLAN_CHARS = 8000
const MAX_REPORT_CHARS = 4000
const SHELL_BANNED_RE = /[\r\n&><`{}\0]|\$\(|\|\|/
const GIT_DANGEROUS_FLAGS_RE = /(?:^|\s)(?:-c|--config|--output|-o)(?:=|\s|$)/i
const GIT_READ_SUBCOMMANDS_RE = /^git\s+(?:status|diff|log|show|rev-parse|ls-files|describe)(?:\s|$)/i
const GIT_BRANCH_READ_RE = /^git\s+branch(?:\s+(?:--show-current|-a|--all|-r|--remotes|-v|-vv|--list))*$/i
const GIT_TAG_READ_RE = /^git\s+tag(?:\s+(?:-l|--list))?$/i
const GIT_REMOTE_READ_RE = /^git\s+remote(?:\s+(?:-v|--verbose|show(?:\s+\S+)?))?$/i
const FS_READ_COMMANDS_RE = /^(?:pwd|get-location|ls|dir|get-childitem|cat|type|get-content|head|tail|wc|stat|file|which|where|where\.exe|get-command|tree|findstr|rg|select-string|test-path|get-item|get-itemproperty|get-filehash|sha256sum|md5sum)(?:\s|$)/i
const SYS_READ_COMMANDS_RE = /^(?:(?:get-process|tasklist|get-ciminstance|get-wmiobject|netstat|get-nettcpconnection|get-service)(?:\s|$)|ipconfig(?:\s+\/all)?$)/i
const NODE_CHECK_RE = /^node\s+--check\s+\S/
const TSC_NOEMIT_RE = /^tsc\b.*\s--noemit(?:\s|$)/i
const VERSION_CHECK_RE = /^(?:(?:node|npm|pnpm|python|python3|git|rustc|cargo)\s+(?:--version|-v|-V)|go\s+version|(?:npm|pnpm)\s+config\s+get\s+[A-Za-z0-9._-]+)$/i
const PIPE_FILTER_RE = /^(?:select-object|select|format-table|ft|format-list|fl|where-object|where|sort-object|sort|measure-object|measure|group-object|group|select-string|findstr|rg|grep|head|tail|wc|uniq|out-string|convertto-json|convertfrom-json|more)(?:\s|$)/i

const SHELL_TOOL_NAMES = new Set(['pwsh', 'powershell', 'bash', 'shell', 'run_command', 'terminal'])
const FILE_MUTATION_TOOL_NAMES = new Set([
  'write', 'write_file', 'edit', 'edit_file', 'str_replace_editor',
  'apply_patch', 'fs_write', 'create_file', 'delete_file', 'patch',
  'multi_edit', 'replace_file_content', 'multi_replace_file_content',
  'cua_run_code',
])

const VERIFICATION_COMMAND_RE = /^(?:(?:npm|pnpm|yarn|bun)\s+(?:test|run\s+(?:test|build|lint|typecheck|check|verify|qa)(?::\S*)?)|npx\s+(?:tsc|vitest|jest|eslint|biome|playwright|tsx|vite|next|nuxt|astro|esbuild|tsup|rollup|webpack)\b|(?:vite|next|nuxt|astro|esbuild|tsup|rollup|webpack)\s+build\b|tsc(?:\s|$)|(?:python|python3|py)\s+(?:-m\s+(?:pytest|unittest|py_compile)\b|\S*(?:test|verify|check|qa|smoke|audit)\S*\.py(?:\s|$))|pytest(?:\s|$)|cargo\s+(?:test|check|clippy|build)(?:\s|$)|go\s+(?:test|vet|build)(?:\s|$)|dotnet\s+(?:test|build)(?:\s|$)|mvn\s+(?:test|compile|verify)(?:\s|$)|gradle\s+(?:test|build|check)(?:\s|$)|(?:jest|vitest|mocha|eslint|biome|ruff|flake8|mypy)(?:\s|$)|node\s+(?:--check|--test)(?:\s|$)|node\s+(?:--\S+\s+)*\S*(?:test|verify|check|qa|smoke|spec|audit)\S*\.(?:m?js|cjs|ts)(?:\s|$))/i
const DESTRUCTIVE_VERIFICATION_PART_RE = /^(?:rm|del|erase|remove-item|rmdir|rd|mv|move-item|git\s+(?:reset|checkout|clean|commit|push))\b/i
const SAFE_REVIEW_VERIFY_HEAD_RE = /^(?:(?:npm|pnpm|yarn|bun)\s+(?:test|run\s+(?:test|lint|typecheck|check|verify|qa)(?::\S*)?)|npx\s+(?:tsc|vitest|jest|eslint|biome)\b|tsc(?:\s|$)|(?:python|python3|py)\s+-m\s+(?:pytest|unittest|py_compile)\b|(?:python|python3|py)\s+\S*(?:test|verify|check|qa|smoke|audit)\S*\.py(?:\s|$)|pytest(?:\s|$)|cargo\s+(?:test|check|clippy)(?:\s|$)|go\s+(?:test|vet)(?:\s|$)|dotnet\s+test(?:\s|$)|(?:jest|vitest|mocha|eslint|biome|ruff|flake8|mypy)(?:\s|$)|node\s+(?:--check|--test)(?:\s|$)|node\s+\S*(?:test|verify|check|qa|smoke|spec|audit)\S*\.(?:m?js|cjs)(?:\s|$)|cmd\s+\/c\s+(?:"[^"&|;><`{}]*\s--check(?:\s+2>&1)?"|[^\s&|;><`{}]+\s--check)(?:\s|$))/i
const PS_ERROR_PREF_RE = /^\$ErrorActionPreference\s*=\s*'(?:Continue|SilentlyContinue)'$/i
const SAFE_CD_RE = /^(?:cd|Set-Location)\s+(?:-LiteralPath\s+|-Path\s+)?(?:'[^'$`;|><{}]*'|"[^"$`;|><{}]*"|[^\s&|;><`{}]+)$/i
const SAFE_ENV_ENCODING_RE = /^\$env:(?:PYTHONIOENCODING|PYTHONUTF8|LC_ALL|LANG)\s*=\s*(?:'[A-Za-z0-9._-]+'|"[A-Za-z0-9._-]+")$/i
const SAFE_ECHO_LINE_RE = /^(?:Write-Output|echo)\s+(?:'[^'$`;|><{}]*'|"(?:[^"$`;|><{}]|\$(?:LASTEXITCODE|\?))*")$/i

function splitUnquotedSemicolons(line) {
  const parts = []
  let quote = null
  let start = 0
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (quote !== null) {
      if ((ch === '\\' || ch === '`') && i + 1 < line.length) {
        i += 1
        continue
      }
      if (ch === quote) quote = null
    } else if (ch === '\'' || ch === '"') {
      quote = ch
    } else if (ch === ';') {
      parts.push(line.slice(start, i).trim())
      start = i + 1
    }
  }
  if (quote !== null) return null
  parts.push(line.slice(start).trim())
  return parts
}

function isReadOnlyHead(segment) {
  if (/^git(?:\s|$)/i.test(segment)) {
    if (GIT_DANGEROUS_FLAGS_RE.test(segment)) return false
    return (
      GIT_READ_SUBCOMMANDS_RE.test(segment) ||
      GIT_BRANCH_READ_RE.test(segment) ||
      GIT_TAG_READ_RE.test(segment) ||
      GIT_REMOTE_READ_RE.test(segment) ||
      VERSION_CHECK_RE.test(segment)
    )
  }
  return (
    FS_READ_COMMANDS_RE.test(segment) ||
    SYS_READ_COMMANDS_RE.test(segment) ||
    NODE_CHECK_RE.test(segment) ||
    TSC_NOEMIT_RE.test(segment) ||
    VERSION_CHECK_RE.test(segment)
  )
}

function unwrapSafeReadOnlyProp(segment) {
  const m = segment.match(/^\(([^();|&><`{}]+)\)\.[A-Za-z_][A-Za-z0-9_]*$/)
  if (!m) return segment
  const inner = m[1].trim()
  if (inner === '' || inner.includes('$(')) return segment
  return isReadOnlyHead(inner) ? inner : segment
}

export function isReadOnlyShellCommand(command, options = {}) {
  if (typeof command !== 'string') return false
  const rawLines = command.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  if (rawLines.length === 0) return false
  const allowVerification = options?.allowVerification === true
  const statements = []
  for (const line of rawLines) {
    if (line.startsWith('#')) continue
    const parts = splitUnquotedSemicolons(line)
    if (parts === null || parts.some(part => part === '')) return false
    for (const part of parts) statements.push(part)
  }
  if (statements.length === 0) return false

  let commandLines = 0
  for (const stmt of statements) {
    if (PS_ERROR_PREF_RE.test(stmt) || SAFE_CD_RE.test(stmt) || SAFE_ENV_ENCODING_RE.test(stmt)) continue
    if (statements.length > 1 && SAFE_ECHO_LINE_RE.test(stmt)) continue

    const cleaned = stmt.replace(/(^|\s)2>(?:&1|\$null|\/dev\/null|nul)(?=\s|\||$)/gi, '$1').trim()
    if (cleaned === '' || SHELL_BANNED_RE.test(cleaned)) return false
    const segments = cleaned.split('|').map(part => part.trim())
    if (segments.some(part => part === '')) return false
    const head = unwrapSafeReadOnlyProp(segments[0])
    const headOk = isReadOnlyHead(head) || (allowVerification && SAFE_REVIEW_VERIFY_HEAD_RE.test(head))
    if (!headOk) return false
    for (let i = 1; i < segments.length; i += 1) {
      if (!PIPE_FILTER_RE.test(segments[i])) return false
    }
    commandLines += 1
  }
  return commandLines > 0
}

export function isVerificationShellCommand(command) {
  if (typeof command !== 'string') return false
  const trimmed = command.trim()
  if (trimmed === '') return false
  const parts = trimmed
    .split(/[\r\n]+|&&|;|\|\|/)
    .map(p => p.trim())
    .filter(p => p !== '' && !p.startsWith('#'))
  if (parts.length === 0) return false
  if (parts.some(part => DESTRUCTIVE_VERIFICATION_PART_RE.test(part))) return false
  return parts.some(part => VERIFICATION_COMMAND_RE.test(part))
}

function extractCommandText(args) {
  let parsed = args
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed)
    } catch {
      return parsed
    }
  }
  if (parsed === null || typeof parsed !== 'object') return ''
  const cmd = parsed.command ?? parsed.cmd ?? parsed.CommandLine
  return typeof cmd === 'string' ? cmd : ''
}

export function isMutationToolCall(name, args) {
  if (typeof name !== 'string' || name === '') return false
  if (FILE_MUTATION_TOOL_NAMES.has(name)) return true
  if (SHELL_TOOL_NAMES.has(name)) {
    const cmd = extractCommandText(args)
    if (cmd.trim() === '') return false
    return !isReadOnlyShellCommand(cmd) && !isVerificationShellCommand(cmd)
  }
  return false
}

export function isVerificationToolCall(name, args) {
  if (typeof name !== 'string' || name === '') return false
  if (!SHELL_TOOL_NAMES.has(name)) return false
  return isVerificationShellCommand(extractCommandText(args))
}

const DOC_ONLY_EXT_RE = /\.(?:md|markdown|mdx|txt|rst|adoc|org|csv|tsv|log)$/i
const PATH_ARG_KEYS = ['path', 'file_path', 'filePath', 'target_file', 'TargetFile', 'filename', 'file']
const PATCH_ARG_KEYS = ['patch', 'input', 'diff']

function extractMutationPaths(name, args) {
  let parsed = args
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed)
    } catch {
      return []
    }
  }
  if (parsed === null || typeof parsed !== 'object') return []
  const seen = new Set()
  const addPath = (raw) => {
    if (typeof raw !== 'string') return
    const cleaned = raw.trim().replace(/^['"]|['"]$/g, '')
    if (cleaned === '' || cleaned === '/dev/null') return
    seen.add(cleaned)
  }
  for (const key of PATH_ARG_KEYS) {
    addPath(parsed[key])
  }
  for (const key of PATCH_ARG_KEYS) {
    const body = parsed[key]
    if (typeof body !== 'string' || body === '') continue
    for (const m of body.matchAll(/^\*\*\* (?:Add|Update|Delete) File:\s*(.+)$/gm)) {
      addPath(m[1])
    }
    for (const m of body.matchAll(/^\+\+\+\s+(?:b\/)?([^\t\r\n]+)/gm)) {
      addPath(m[1])
    }
  }
  return [...seen]
}

export function isCodeMutationToolCall(name, args) {
  if (!isMutationToolCall(name, args)) return false
  if (FILE_MUTATION_TOOL_NAMES.has(name)) {
    const paths = extractMutationPaths(name, args)
    if (paths.length > 0 && paths.every((p) => DOC_ONLY_EXT_RE.test(p.trim()))) {
      return false
    }
    return true
  }
  return true
}

export function isFinalReviewActiveForPlan(wf, options = {}) {
  if (options?.requireFinalReview !== true) return false
  if (options?.preset === 'strict') return true
  if (wf?.reviewPolicy === 'skip') return false
  return true
}

export function shouldEnforceFinalReview(wf, options = {}) {
  if (!isFinalReviewActiveForPlan(wf, options)) return false
  if (options?.preset !== 'strict' && wf?.reviewPolicy !== 'require' && wf?.didMutateCode !== true) return false
  return true
}

function clip(text, limit) {
  if (typeof text !== 'string') return ''
  const trimmed = text.trim()
  if (trimmed === '') return ''
  return trimmed.length > limit ? `${trimmed.slice(0, limit)}\n…(已截断)` : trimmed
}

const MAX_TRACE_ITEMS = 12

function eventTimeOf(event) {
  if (typeof event?.time === 'number' && Number.isFinite(event.time)) return event.time
  if (typeof event?.data?.at === 'number' && Number.isFinite(event.data.at)) return event.data.at
  return 0
}

function calcDuration(start, end) {
  if (typeof start !== 'number' || typeof end !== 'number') return 0
  if (start <= 0 || end < start) return 0
  return end - start
}

function firstLineClip(text, limit = 80) {
  if (typeof text !== 'string') return ''
  const line = text.trim().split(/\r?\n/)[0]?.trim() ?? ''
  if (line === '') return ''
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line
}

const EMPTY_TRACE_OVERFLOW = Object.freeze({ plan: 0, execute: 0, review: 0, handoffs: 0 })

function pushTraceWithOverflow(state, entry) {
  const list = Array.isArray(state?.trace) ? state.trace : []
  const prev = state?.traceOverflow && typeof state.traceOverflow === 'object'
    ? state.traceOverflow
    : EMPTY_TRACE_OVERFLOW
  const next = [...list, entry]
  if (next.length <= MAX_TRACE_ITEMS) {
    return { trace: next, traceOverflow: prev }
  }
  const dropped = next.slice(0, next.length - MAX_TRACE_ITEMS)
  let plan = Number(prev.plan ?? 0)
  let execute = Number(prev.execute ?? 0)
  let review = Number(prev.review ?? 0)
  let handoffs = Number(prev.handoffs ?? 0)
  for (const item of dropped) {
    const steps = Number(item?.steps ?? 0)
    if (item?.phase === 'plan') plan += steps
    else if (item?.phase === 'execute') execute += steps
    else if (item?.phase === 'review') review += steps
    if (item?.action !== 'completed') handoffs += 1
  }
  return {
    trace: next.slice(next.length - MAX_TRACE_ITEMS),
    traceOverflow: { plan, execute, review, handoffs },
  }
}

export function initialWorkflow() {
  return {
    phase: 'idle',
    suspended: null,
    plan: null,
    reviewReport: null,
    reviewRounds: 0,
    reviewFindings: null,
    didMutateWorkspace: false,
    didMutateCode: false,
    didVerifyAfterLastMutation: false,
    reviewPolicy: 'auto',
    lastCheckpoint: null,
    checkpoints: [],
    awaitingApproval: false,
    pendingPlan: null,
    reviewGroundTruth: null,
    doomLoopCount: 0,
    pendingToolNames: {},
    cycles: 0,
    handoffs: 0,
    execSteps: 0,
    consecutiveErrorSteps: 0,
    stepHadError: false,
    stepHadSuccess: false,
    planSteps: 0,
    trigger: null,
    trace: [],
    traceOverflow: { plan: 0, execute: 0, review: 0, handoffs: 0 },
    phaseStartedAt: 0,
    execTier: 'fast',
    fastStalls: 0,
    strongCapTrips: 0,
    lastTurnSummary: null,
  }
}

const RESET_COUNTERS = { execSteps: 0, consecutiveErrorSteps: 0, stepHadError: false, stepHadSuccess: false, planSteps: 0 }

export function reduceWorkflow(state, event, limits = DEFAULT_LIMITS) {
  const effectiveLimits = normalizeLimits(limits)
  const evTime = eventTimeOf(event)

  if (event?.type === 'model/selection') {
    if (event.data?.provider === 'orchestrator' && event.data?.model === 'dual-brain') {
      if (state.phase !== 'idle') return state
      return {
        ...state,
        phase: state.suspended ?? 'plan',
        suspended: null,
        phaseStartedAt: state.phaseStartedAt || evTime,
      }
    }
    if (state.phase === 'idle') return state
    return { ...state, phase: 'idle', suspended: state.phase }
  }

  if (event?.type === 'turn/start') {
    if (state.phase === 'idle') return state
    return {
      ...state,
      trace: [],
      traceOverflow: { plan: 0, execute: 0, review: 0, handoffs: 0 },
      awaitingApproval: false,
      pendingPlan: null,
      reviewGroundTruth: null,
      doomLoopCount: 0,
      strongCapTrips: 0,
      phaseStartedAt: evTime,
      lastTurnSummary: null,
    }
  }

  if (event?.type === 'turn/end') {
    if (state.phase === 'idle') return state
    if (event.data?.reason?.kind === 'error' && state.phase === 'execute') {
      return {
        ...state,
        stepHadError: false,
        stepHadSuccess: false,
      }
    }
    const hadRelay = (state.trace?.length ?? 0) > 0 || state.phase === 'execute' || state.phase === 'review'
    const finalSteps = state.phase === 'execute' ? (state.execSteps ?? 0) : (state.planSteps ?? 0)
    const pushed = hadRelay
      ? pushTraceWithOverflow(state, {
        phase: state.phase,
        ...(state.phase === 'execute' ? { tier: state.execTier ?? 'fast' } : {}),
        action: 'completed',
        steps: finalSteps,
        ...(state.phase === 'review' ? { round: state.reviewRounds ?? 1 } : {}),
        durationMs: calcDuration(state.phaseStartedAt, evTime),
        at: evTime,
      })
      : {
        trace: state.trace ?? [],
        traceOverflow: state.traceOverflow ?? EMPTY_TRACE_OVERFLOW,
      }
    const nextTrace = pushed.trace
    const ov = pushed.traceOverflow
    const nextCycles = state.cycles + (state.phase === 'execute' || state.phase === 'review' ? 1 : 0)
    const sumPhaseSteps = (ph) => nextTrace.reduce((acc, item) => (item.phase === ph ? acc + Number(item.steps ?? 0) : acc), 0)
    const planStepsSum = Number(ov.plan ?? 0) + (sumPhaseSteps('plan') || (state.phase === 'plan' ? Number(state.planSteps ?? 0) : 0))
    const execStepsSum = Number(ov.execute ?? 0) + sumPhaseSteps('execute')
    const reviewStepsSum = Number(ov.review ?? 0) + sumPhaseSteps('review')
    const lastTurnSummary = {
      planSteps: planStepsSum,
      execSteps: execStepsSum,
      reviewSteps: reviewStepsSum,
      handoffs: Number(ov.handoffs ?? 0) + nextTrace.filter(item => item.action !== 'completed').length,
      reviewRounds: Number(state.reviewRounds ?? 0),
      execTier: (state.execTier === 'strong' || nextTrace.some(item => item.phase === 'execute' && item.tier === 'strong')) ? 'strong' : 'fast',
      reviewPolicy: state.reviewPolicy ?? 'auto',
      cycles: nextCycles,
      ...((state.doomLoopCount ?? 0) > 0 ? { doomLoopCount: state.doomLoopCount } : {}),
    }
    return {
      ...state,
      phase: 'plan',
      plan: null,
      reviewReport: null,
      reviewRounds: 0,
      reviewFindings: null,
      reviewGroundTruth: null,
      awaitingApproval: false,
      pendingPlan: null,
      doomLoopCount: 0,
      didMutateWorkspace: false,
      didMutateCode: false,
      didVerifyAfterLastMutation: false,
      reviewPolicy: 'auto',
      lastCheckpoint: null,
      pendingToolNames: {},
      cycles: nextCycles,
      ...RESET_COUNTERS,
      trigger: null,
      trace: nextTrace,
      traceOverflow: { plan: 0, execute: 0, review: 0, handoffs: 0 },
      phaseStartedAt: 0,
      execTier: 'fast',
      fastStalls: 0,
      strongCapTrips: 0,
      lastTurnSummary,
    }
  }

  if (event?.type === 'user/message' && event.data?.source?.kind === 'user') {
    if (state.phase === 'plan' && state.awaitingApproval === true && state.pendingPlan) {
      let userText = typeof event.data?.text === 'string' ? event.data.text : ''
      if (userText === '' && Array.isArray(event.data?.message?.content)) {
        userText = event.data.message.content
          .filter(b => b?.type === 'text' && typeof b.text === 'string')
          .map(b => b.text)
          .join(' ')
      }
      const pp = state.pendingPlan
      if (isApprovalAffirmative(userText)) {
        const pushed = pushTraceWithOverflow(state, {
          phase: 'plan',
          action: 'approval-granted',
          tier: pp.tier ?? 'fast',
          steps: (state.planSteps ?? 0) + 1,
          durationMs: calcDuration(state.phaseStartedAt, evTime),
          at: evTime,
        })
        return {
          ...state,
          phase: 'execute',
          execTier: pp.tier === 'strong' ? 'strong' : 'fast',
          reviewPolicy: pp.review === 'skip' || pp.review === 'require' ? pp.review : 'auto',
          plan: pp.plan,
          awaitingApproval: false,
          pendingPlan: null,
          reviewReport: null,
          reviewFindings: null,
          reviewGroundTruth: null,
          handoffs: state.handoffs + 1,
          ...pushed,
          phaseStartedAt: evTime,
          ...RESET_COUNTERS,
          trigger: null,
        }
      }
      const pushed = pushTraceWithOverflow(state, {
        phase: 'plan',
        action: 'approval-revised',
        steps: (state.planSteps ?? 0) + 1,
        durationMs: calcDuration(state.phaseStartedAt, evTime),
        at: evTime,
      })
      return {
        ...state,
        plan: pp.plan,
        awaitingApproval: false,
        pendingPlan: null,
        trigger: 'approval-feedback',
        ...pushed,
        phaseStartedAt: evTime,
      }
    }
    if (state.phase === 'execute' && state.execTier === 'strong') {
      return state
    }
    if (state.phase === 'execute' || state.phase === 'review') {
      const pushed = pushTraceWithOverflow(state, {
        phase: state.phase,
        ...(state.phase === 'execute' ? { tier: state.execTier ?? 'fast' } : {}),
        action: 'user-message',
        steps: state.phase === 'execute' ? (state.execSteps ?? 0) : (state.planSteps ?? 0),
        durationMs: calcDuration(state.phaseStartedAt, evTime),
        at: evTime,
      })
      return {
        ...state,
        phase: 'plan',
        reviewReport: null,
        reviewFindings: null,
        trigger: 'user-message',
        ...pushed,
        phaseStartedAt: evTime,
        ...RESET_COUNTERS,
        handoffs: state.handoffs + 1,
      }
    }
    if (state.phase === 'plan' && state.trigger !== null && state.trigger !== 'user-message' && state.plan !== null) {
      return { ...state, trigger: 'user-message' }
    }
    return state
  }

  if (event?.type === 'tool/result') {
    if (state.phase !== 'execute') return state
    const isError = event.data?.message?.isError === true || event.data?.isError === true
    if (isError) {
      if (state.stepHadError) return state
      return { ...state, stepHadError: true }
    }
    if (state.stepHadSuccess) return state
    return { ...state, stepHadSuccess: true }
  }

  if (event?.type === 'step/end') {
    if (state.phase === 'plan' || state.phase === 'review') {
      return {
        ...state,
        planSteps: (state.planSteps ?? 0) + 1,
        phaseStartedAt: state.phaseStartedAt || evTime,
      }
    }
    if (state.phase !== 'execute') return state
    const failedStep = state.stepHadError === true && state.stepHadSuccess !== true
    const nextErrorSteps = failedStep ? (state.consecutiveErrorSteps ?? 0) + 1 : 0
    const nextSteps = (state.execSteps ?? 0) + 1
    if (nextErrorSteps >= effectiveLimits.maxConsecutiveErrorSteps) {
      const pushed = pushTraceWithOverflow(state, {
        phase: 'execute',
        tier: state.execTier ?? 'fast',
        action: 'repeated-errors',
        steps: nextSteps,
        durationMs: calcDuration(state.phaseStartedAt, evTime),
        at: evTime,
      })
      return {
        ...state,
        phase: 'plan',
        reviewReport: null,
        trigger: 'repeated-errors',
        ...pushed,
        phaseStartedAt: evTime,
        ...RESET_COUNTERS,
        handoffs: state.handoffs + 1,
        fastStalls: state.execTier === 'strong' ? (state.fastStalls ?? 0) : (state.fastStalls ?? 0) + 1,
      }
    }
    if (state.execTier !== 'strong' && nextSteps >= effectiveLimits.maxExecSteps) {
      const pushed = pushTraceWithOverflow(state, {
        phase: 'execute',
        tier: state.execTier ?? 'fast',
        action: 'scheduled-review',
        steps: nextSteps,
        durationMs: calcDuration(state.phaseStartedAt, evTime),
        at: evTime,
      })
      return {
        ...state,
        phase: 'plan',
        reviewReport: null,
        trigger: 'scheduled-review',
        ...pushed,
        phaseStartedAt: evTime,
        ...RESET_COUNTERS,
        handoffs: state.handoffs + 1,
        fastStalls: state.execTier === 'strong' ? (state.fastStalls ?? 0) : (state.fastStalls ?? 0) + 1,
      }
    }
    const strongCap = strongEffectiveCapOf(effectiveLimits, state.strongCapTrips ?? 0)
    if (state.execTier === 'strong' && nextSteps >= strongCap) {
      const pushed = pushTraceWithOverflow(state, {
        phase: 'execute',
        tier: 'strong',
        action: 'strong-step-cap',
        steps: nextSteps,
        durationMs: calcDuration(state.phaseStartedAt, evTime),
        at: evTime,
      })
      return {
        ...state,
        phase: 'plan',
        reviewReport: null,
        trigger: 'strong-step-cap',
        strongCapTrips: (state.strongCapTrips ?? 0) + 1,
        ...pushed,
        phaseStartedAt: evTime,
        ...RESET_COUNTERS,
        handoffs: state.handoffs + 1,
      }
    }
    return {
      ...state,
      execSteps: nextSteps,
      consecutiveErrorSteps: nextErrorSteps,
      stepHadError: false,
      stepHadSuccess: false,
      phaseStartedAt: state.phaseStartedAt || evTime,
    }
  }

  if ((event?.type !== WORKFLOW_EVENT_TYPE && event?.type !== 'orchestrator/workflow') || !event.data || typeof event.data !== 'object') {
    return state
  }
  const data = event.data

  if (data.phase === 'activate' && state.phase === 'idle') {
    return {
      ...state,
      phase: state.suspended ?? 'plan',
      suspended: null,
      phaseStartedAt: state.phaseStartedAt || evTime,
    }
  }

  if (data.phase === 'activity' && state.phase === 'execute') {
    if (data.mutated === true) {
      const isCode = data.codeMutation !== false
      if (isCode) {
        if (state.didMutateWorkspace && state.didMutateCode && !state.didVerifyAfterLastMutation) return state
        return { ...state, didMutateWorkspace: true, didMutateCode: true, didVerifyAfterLastMutation: false }
      }
      if (state.didMutateWorkspace) return state
      return { ...state, didMutateWorkspace: true }
    }
    if (data.verified === true) {
      if (state.didVerifyAfterLastMutation) return state
      return { ...state, didVerifyAfterLastMutation: true }
    }
    return state
  }

  // Planner -> Awaiting human approval
  if (data.phase === 'await-approval' && state.phase === 'plan' && typeof data.plan === 'string' && data.plan.trim()) {
    const tier = data.tier === 'strong' ? 'strong' : 'fast'
    const review = data.review === 'skip' || data.review === 'require' ? data.review : 'auto'
    const pushed = pushTraceWithOverflow(state, {
      phase: 'plan',
      action: 'await-approval',
      tier,
      steps: (state.planSteps ?? 0) + 1,
      durationMs: calcDuration(state.phaseStartedAt, evTime),
      at: evTime,
    })
    return {
      ...state,
      awaitingApproval: true,
      pendingPlan: { plan: data.plan.trim(), tier, review },
      plan: data.plan.trim(),
      ...pushed,
      phaseStartedAt: evTime,
    }
  }

  // Approve pending plan -> Execute
  if (data.phase === 'approve-plan' && state.phase === 'plan' && state.awaitingApproval === true && state.pendingPlan) {
    const pp = state.pendingPlan
    const allowStrong = data.allowStrong !== false
    const autoEscalated = allowStrong && (state.fastStalls ?? 0) >= 2
    const nextTier = allowStrong && (autoEscalated || pp.tier === 'strong') ? 'strong' : 'fast'
    const pushed = pushTraceWithOverflow(state, {
      phase: 'plan',
      action: 'approval-granted',
      tier: nextTier,
      steps: (state.planSteps ?? 0) + 1,
      durationMs: calcDuration(state.phaseStartedAt, evTime),
      at: evTime,
    })
    return {
      ...state,
      phase: 'execute',
      execTier: nextTier,
      reviewPolicy: pp.review === 'skip' || pp.review === 'require' ? pp.review : 'auto',
      plan: pp.plan,
      awaitingApproval: false,
      pendingPlan: null,
      reviewReport: null,
      reviewFindings: null,
      reviewGroundTruth: null,
      handoffs: state.handoffs + 1,
      ...pushed,
      phaseStartedAt: evTime,
      ...RESET_COUNTERS,
      trigger: null,
    }
  }

  // Cancel approval -> revise plan
  if (data.phase === 'cancel-approval' && state.phase === 'plan' && state.awaitingApproval === true) {
    const pushed = pushTraceWithOverflow(state, {
      phase: 'plan',
      action: 'approval-revised',
      steps: (state.planSteps ?? 0) + 1,
      durationMs: calcDuration(state.phaseStartedAt, evTime),
      at: evTime,
    })
    return {
      ...state,
      awaitingApproval: false,
      pendingPlan: null,
      trigger: 'approval-feedback',
      ...pushed,
      phaseStartedAt: evTime,
    }
  }

  // Planner -> Executor
  if (data.phase === 'execute' && state.phase === 'plan' && typeof data.plan === 'string' && data.plan.trim()) {
    const allowStrong = data.allowStrong !== false
    const autoEscalated = allowStrong && (state.fastStalls ?? 0) >= 2
    const nextTier = allowStrong && (autoEscalated || data.tier === 'strong') ? 'strong' : 'fast'
    const nextReviewPolicy = data.review === 'skip' || data.review === 'require' ? data.review : 'auto'
    const pushed = pushTraceWithOverflow(state, {
      phase: 'plan',
      action: autoEscalated ? 'escalate-strong' : 'handoff',
      tier: nextTier,
      steps: (state.planSteps ?? 0) + 1,
      durationMs: calcDuration(state.phaseStartedAt, evTime),
      at: evTime,
    })
    return {
      ...state,
      phase: 'execute',
      execTier: nextTier,
      reviewPolicy: nextReviewPolicy,
      plan: data.plan.trim(),
      awaitingApproval: false,
      pendingPlan: null,
      reviewReport: null,
      reviewFindings: null,
      reviewGroundTruth: null,
      handoffs: state.handoffs + 1,
      ...pushed,
      phaseStartedAt: evTime,
      ...RESET_COUNTERS,
      trigger: null,
    }
  }

  // Executor -> Adversarial Reviewer
  if (data.phase === 'review' && state.phase === 'execute') {
    const reason = typeof data.reason === 'string' ? data.reason.trim() : ''
    const report = typeof data.report === 'string'
      ? data.report.trim()
      : (typeof data.summary === 'string' ? data.summary.trim() : '')
    const reviewReport = reason || report ? { reason, report } : null
    const groundTruth = typeof data.groundTruth === 'string' && data.groundTruth.trim() !== ''
      ? data.groundTruth.trim()
      : null
    const pushed = pushTraceWithOverflow(state, {
      phase: 'execute',
      tier: state.execTier ?? 'fast',
      action: 'submit-review',
      steps: (state.execSteps ?? 0) + 1,
      durationMs: calcDuration(state.phaseStartedAt, evTime),
      at: evTime,
    })
    return {
      ...state,
      phase: 'review',
      reviewRounds: (state.reviewRounds ?? 0) + 1,
      reviewReport,
      reviewGroundTruth: groundTruth,
      reviewFindings: null,
      trigger: typeof data.trigger === 'string' && data.trigger ? data.trigger : 'final-review',
      handoffs: state.handoffs + 1,
      ...pushed,
      phaseStartedAt: evTime,
      ...RESET_COUNTERS,
    }
  }

  // Reviewer -> Executor (verdict: revise)
  if (data.phase === 'execute' && state.phase === 'review') {
    const findings = typeof data.findings === 'string' ? data.findings.trim() : ''
    if (findings === '') return state
    const detail = firstLineClip(findings)
    if ((state.reviewRounds ?? 0) >= effectiveLimits.maxReviewRounds) {
      const pushed = pushTraceWithOverflow(state, {
        phase: 'review',
        action: 'review-limit',
        round: state.reviewRounds ?? 1,
        steps: (state.planSteps ?? 0) + 1,
        durationMs: calcDuration(state.phaseStartedAt, evTime),
        at: evTime,
        ...(detail === '' ? {} : { detail }),
      })
      return {
        ...state,
        phase: 'plan',
        trigger: 'review-limit',
        reviewReport: { reason: `审查轮次已达上限（${effectiveLimits.maxReviewRounds} 轮），交由规划模型裁决`, report: findings },
        reviewFindings: null,
        handoffs: state.handoffs + 1,
        ...pushed,
        phaseStartedAt: evTime,
        ...RESET_COUNTERS,
      }
    }
    const allowStrong = data.allowStrong !== false
    const nextTier = allowStrong && ((state.fastStalls ?? 0) >= 2 || data.tier === 'strong')
      ? 'strong'
      : (allowStrong ? (state.execTier ?? 'fast') : 'fast')
    const pushed = pushTraceWithOverflow(state, {
      phase: 'review',
      action: 'revise',
      tier: nextTier,
      round: state.reviewRounds ?? 1,
      steps: (state.planSteps ?? 0) + 1,
      durationMs: calcDuration(state.phaseStartedAt, evTime),
      at: evTime,
      ...(detail === '' ? {} : { detail }),
    })
    return {
      ...state,
      phase: 'execute',
      execTier: nextTier,
      reviewFindings: findings,
      didVerifyAfterLastMutation: false,
      trigger: null,
      handoffs: state.handoffs + 1,
      ...pushed,
      phaseStartedAt: evTime,
      ...RESET_COUNTERS,
    }
  }

  // Reviewer -> Planner (verdict: escalate)
  if (data.phase === 'plan' && state.phase === 'review') {
    const reason = typeof data.reason === 'string' && data.reason.trim()
      ? data.reason.trim()
      : '审查模型发现架构或设计层面的问题，升级回规划模型'
    const findings = typeof data.findings === 'string' ? data.findings.trim() : ''
    const detail = firstLineClip(findings || reason)
    const pushed = pushTraceWithOverflow(state, {
      phase: 'review',
      action: 'escalate',
      round: state.reviewRounds ?? 1,
      steps: (state.planSteps ?? 0) + 1,
      durationMs: calcDuration(state.phaseStartedAt, evTime),
      at: evTime,
      ...(detail === '' ? {} : { detail }),
    })
    return {
      ...state,
      phase: 'plan',
      reviewReport: { reason, report: findings },
      reviewFindings: null,
      trigger: typeof data.trigger === 'string' && data.trigger ? data.trigger : 'review-escalate',
      handoffs: state.handoffs + 1,
      ...pushed,
      phaseStartedAt: evTime,
      ...RESET_COUNTERS,
    }
  }

  if (data.phase === 'checkpoint' && typeof data.hash === 'string' && data.hash !== '') {
    const cp = {
      hash: data.hash,
      shortHash: data.shortHash ?? data.hash.slice(0, 8),
      kind: data.kind ?? 'head',
      branch: data.branch ?? '',
      cwd: data.cwd ?? '',
      at: data.at ?? 0,
      ...(typeof data.planSummary === 'string' && data.planSummary !== '' ? { planSummary: data.planSummary } : {}),
    }
    const prevList = Array.isArray(state.checkpoints) ? state.checkpoints : []
    const nextList = [cp, ...prevList.filter(item => item?.hash !== cp.hash)].slice(0, 5)
    return {
      ...state,
      lastCheckpoint: cp,
      checkpoints: nextList,
    }
  }

  // Executor -> Planner (handback / plan review)
  if (data.phase === 'plan' && state.phase === 'execute') {
    const trigger = typeof data.trigger === 'string' && data.trigger ? data.trigger : 'executor-handback'
    const reason = typeof data.reason === 'string' ? data.reason.trim() : ''
    const report = typeof data.report === 'string'
      ? data.report.trim()
      : (typeof data.summary === 'string' ? data.summary.trim() : '')
    const reviewReport = reason || report ? { reason, report } : null
    const detail = firstLineClip(reason)
    const isDoom = trigger === 'doom-loop'
    const pushed = pushTraceWithOverflow(state, {
      phase: 'execute',
      tier: state.execTier ?? 'fast',
      action: trigger,
      steps: (state.execSteps ?? 0) + 1,
      durationMs: calcDuration(state.phaseStartedAt, evTime),
      at: evTime,
      ...(detail === '' ? {} : { detail }),
    })
    return {
      ...state,
      phase: 'plan',
      reviewReport,
      reviewGroundTruth: null,
      trigger,
      handoffs: state.handoffs + 1,
      doomLoopCount: isDoom ? (state.doomLoopCount ?? 0) + 1 : (state.doomLoopCount ?? 0),
      fastStalls: isDoom && state.execTier !== 'strong' ? (state.fastStalls ?? 0) + 1 : (state.fastStalls ?? 0),
      ...pushed,
      phaseStartedAt: evTime,
      ...RESET_COUNTERS,
    }
  }

  if (data.phase === 'complete' && state.phase !== 'idle') {
    return {
      ...state,
      phase: 'plan',
      plan: null,
      reviewReport: null,
      reviewRounds: 0,
      reviewFindings: null,
      didMutateWorkspace: false,
      didMutateCode: false,
      didVerifyAfterLastMutation: false,
      reviewPolicy: 'auto',
      trigger: null,
      cycles: state.cycles + 1,
      execTier: 'fast',
      fastStalls: 0,
      strongCapTrips: 0,
      traceOverflow: { plan: 0, execute: 0, review: 0, handoffs: 0 },
      ...RESET_COUNTERS,
    }
  }
  return state
}

/** Static protocol text: identical in every phase so the prompt cache stays warm. */
export function protocolSectionText() {
  return [
    '## Orchestrator 双模型接力协议',
    '本会话在同一对话中分阶段由不同模型接力：**规划阶段（plan）**由更强的规划模型只读思考与决策，**执行阶段（execute）**由更快的执行模型落地改动并验证（若用户主动开启了独立审查，则再由 review 阶段核验）。每次用户新消息与 `[plan review]` 均从规划阶段开始；当前处于哪一阶段，以对话末尾最新的 `[Orchestrator · …]` 状态为准。',
    '',
    '- 过程简述与最终回复保持与用户一致的语言，简洁直白，不堆砌内部编排过程、断言条数或自检流水账。',
    '- 需要调用工具的步骤直接发起工具调用，不要在正文输出“我现在处于某某阶段”之类的内部旁白。',
    '',
    '### 规划阶段（plan · 严格只读）',
    '- 规划深度与请求匹配：小改动或已定论的追问（应用刚提议的修改、修笔误、重跑命令）不要反复调研，用 1–2 句极简计划立即调用 `orchestrator_exit_plan`。',
    '- 复杂任务：仅做做出决策所需的只读调查，给出精炼架构蓝图（通常 800–2000 字内）：涉及文件、接口契约、关键步骤、验证命令与预期输出、以及已知坑；严禁在思考槽推演具体代码、坐标或参数调优，把实现与调参交给执行模型。',
    '- 计划末尾附简短 `Re-plan if:` 清单，列出哪些信号说明假设不成立、执行模型应交回而非硬猜。',
    '- 纯问答、解释、代码阅读等无需改动或外部动作的请求：直接回答用户，不要交接。',
    '- 凡需改文件、构建、测试或运行有副作用的命令：规划完成即刻调用 `orchestrator_exit_plan`，把动手工作全部留给执行模型（不要在思考槽预先默写代码）。',
    '- 看到 `[plan review]` 时：对照原计划、执行汇报与用户最新消息做必要只读检查；缺什么或哪里不对，就用 `orchestrator_exit_plan` 下发仅含剩余/修正步骤的新计划；已经完成并验证，直接向用户给出最终答复。不要自己替执行模型干活。',
    '',
    '### 执行阶段（execute）',
    '- 立即按 `<plan>` 实施与验证，**不要重新规划**；独立的读、改、查尽量并行合并以保持高速。',
    '- 只要出现以下任一情况，立即调用 `orchestrator_plan_review`（写清 `reason` 与 `report`）交回规划，不要越过计划即兴发挥或盲目死磕：(1) 某一步连续失败两次；(2) 计划中的假设与实际不符；(3) 遇到计划未覆盖的设计决策；(4) 触发 `Re-plan if:` 条件。',
    '- 验证保持轻量高效：聚焦核心功能与关键状态；调试小问题先做快速定向检查，修完后再跑一次完整验证。',
    '- 若未开启独立审查，全部完成且验证通过后直接向用户简洁答复即可；若开启了独立审查，完成验证后调用 `orchestrator_plan_review`（`kind: "final-review"`）交审。',
    '',
    '### 独立审查阶段（review · 仅用户主动开启时启用）',
    '- 只读核验真实改动、测试与关键产物；仅在发现真实功能失效、明显视觉/结构缺陷或核心需求未达成时调用 `orchestrator_review_verdict`（`verdict: "revise"` 或 `"escalate"`），禁止吹毛求疵拖慢交付；核心达标即直接向用户简洁交付。',
  ].join('\n')
}

/** Dynamic per-phase state, delivered as a tail-of-history system reminder. */
export function phaseContextText(wf, planner, executor, options = {}) {
  if (wf === null || typeof wf !== 'object' || wf.phase === 'idle') return ''
  const requireFinalReview = options?.requireFinalReview === true
  const preset = typeof options?.preset === 'string' ? options.preset : 'balanced'
  const effectiveRequireFinalReview = isFinalReviewActiveForPlan(wf, { requireFinalReview, preset })
  const reviewer = typeof options?.reviewer === 'string' ? options.reviewer : ''
  const limits = normalizeLimits(options?.limits)
  const verificationGateEnabled = options?.verificationGateEnabled === true
  const allowStrongFallback = options?.allowStrongFallback === true
  const extraRules = typeof options?.extraRules === 'string' ? clip(options.extraRules, 1500) : ''
  const extraRulesBlock = extraRules !== '' ? `\n### 项目约定（.dsh/orchestrator.json）\n${extraRules}` : ''
  const plan = clip(wf.plan, MAX_PLAN_CHARS)

  if (wf.phase === 'execute') {
    const isStrong = wf.execTier === 'strong'
    const activeExec = isStrong ? planner : executor
    const modeTag = isStrong ? 'Execute Mode (Strong)' : 'Execute Mode'
    const gateNote = verificationGateEnabled
      ? '（已开启交付验证门禁：改过代码/配置后需有通过的验证记录）'
      : ''
    const reviewTarget = reviewer !== '' ? `独立审查模型 ${reviewer}` : `规划模型 ${planner}`
    const instruction = effectiveRequireFinalReview
      ? `[Orchestrator · ${modeTag}] 你是${isStrong ? '强脑执行模型' : '执行模型'} ${activeExec}。立即按下方 <plan> 实施并验证${gateNote}，不要重新规划。完成全部步骤并通过验证后，不要直接向用户收尾，请调用 orchestrator_plan_review（kind: "final-review"，附真实输出证据）交由${reviewTarget}把关；遇阻、某步连错两次、假设不符或触发 Re-plan if 时调用 orchestrator_plan_review（kind: "blocker"）。`
      : `[Orchestrator · ${modeTag}] 你是${isStrong ? '强脑执行模型' : '执行模型'} ${activeExec}。立即按下方 <plan> 实施并验证${gateNote}，不要重新规划。验证通过后直接答复用户；遇到某步连错两次、假设不符、计划外决策或触发 Re-plan if 时立即调用 orchestrator_plan_review。`
    const findings = clip(wf.reviewFindings, MAX_REPORT_CHARS)
    const effectiveCap = strongEffectiveCapOf(limits, wf.strongCapTrips ?? 0)
    const strongNudgeAt = Math.min(STRONG_EXEC_NUDGE_STEPS, Math.max(10, Math.round(effectiveCap * 0.65)))
    const strongNudge = isStrong && (wf.execSteps ?? 0) >= strongNudgeAt
      ? `\n[强脑收敛提醒] 本轮强脑执行已达 ${strongNudgeAt} 步（上限 ${effectiveCap} 步），请停止碎片化微调并尽快完成核心验证收尾。`
      : ''
    return [
      instruction,
      findings === '' ? '' : `\n### 审查退回意见\n${findings}`,
      plan === '' ? '' : `\n<plan>\n${plan}\n</plan>`,
      extraRulesBlock,
      strongNudge,
    ].join('')
  }

  if (wf.phase === 'review') {
    const activeReviewer = reviewer !== '' ? reviewer : planner
    const round = wf.reviewRounds ?? 1
    const reason = wf.reviewReport?.reason ?? ''
    const report = clip(wf.reviewReport?.report, MAX_REPORT_CHARS)
    const groundTruth = typeof wf.reviewGroundTruth === 'string' ? clip(wf.reviewGroundTruth, 6000) : ''
    const nudge = (wf.planSteps ?? 0) >= limits.planNudgeSteps
      ? `\n[审查收敛提醒] 已连续核验 ${limits.planNudgeSteps} 步，请尽快给出结论。`
      : ''
    const lines = [
      `[Orchestrator · Review Mode] 你是独立审查模型 ${activeReviewer}（第 ${round}/${limits.maxReviewRounds} 轮），本阶段只读。对照原计划、宿主真 Diff 与关键测试/截图核验核心功能与明显视觉缺陷；调用工具时静默调用。仅在确有阻塞或明显缺陷时调用 orchestrator_review_verdict（revise/escalate），核心达标直接向用户简洁交付。`,
      reason === '' ? '' : `交审说明：${reason}`,
    ].filter(Boolean)
    if (plan !== '') lines.push(`\n<plan>\n${plan}\n</plan>`)
    if (groundTruth !== '') lines.push(`\n### 宿主实测改动与验证事实\n${groundTruth}`)
    if (report !== '') lines.push(`\n### 执行汇报\n${report}`)
    if (extraRulesBlock !== '') lines.push(extraRulesBlock)
    if (nudge !== '') lines.push(nudge)
    return lines.join('\n')
  }

  const trigger = wf.trigger ?? null
  const nudge = (wf.planSteps ?? 0) >= limits.planNudgeSteps
    ? `\n[规划收敛提醒] 已在规划阶段连续 ${limits.planNudgeSteps} 步。若关键决策已明确，请立即调用 orchestrator_exit_plan 交给执行模型；如有必须用户拍板的歧义，直接询问用户。`
    : ''
  if (wf.awaitingApproval === true && wf.pendingPlan) {
    return `[Orchestrator · Plan Mode · 等待审批] 请简洁展示拟执行方案（目标、涉及文件与验证方式），等待用户确认后再执行；本步不要修改文件或再次调用 orchestrator_exit_plan。${extraRulesBlock}`
  }
  if (trigger === null) {
    return `[Orchestrator · Plan Mode] 你是规划模型 ${planner}（只读）。可直接回答，或完成计划后立即调用 orchestrator_exit_plan 交给执行模型。${extraRulesBlock}${nudge}`
  }
  const reason = wf.reviewReport?.reason ?? ''
  const report = clip(wf.reviewReport?.report, MAX_REPORT_CHARS)
  const lines = []
  if (trigger === 'executor-handback') {
    lines.push(`[plan review] 执行模型交回规划${reason === '' ? '' : `：${reason}`}`)
  } else if (trigger === 'scheduled-review') {
    lines.push(`[plan review] 执行阶段已连续运行 ${limits.maxExecSteps} 步，请复核进度并下发剩余步骤（如已完成则直接答复用户）。`)
  } else if (trigger === 'strong-step-cap') {
    const trips = Number(wf.strongCapTrips ?? 1)
    const trippedCap = trips > 1 ? 15 : strongHardCapOf(limits)
    lines.push(`[plan review] 强脑执行已连续运行 ${trippedCap} 步，已切回只读复盘。请收敛剩余必需改动并尽快交付。`)
  } else if (trigger === 'doom-loop') {
    lines.push(`[plan review] 检测到重复调用或文件震荡：${reason || '请更换思路'}。请诊断根因后重新下发精简计划。`)
  } else if (trigger === 'approval-feedback') {
    lines.push('[plan review] 用户对刚才的计划提出了修改意见，请更新计划后重新调用 orchestrator_exit_plan。')
  } else if (trigger === 'repeated-errors') {
    lines.push(`[plan review] 执行阶段已连续 ${limits.maxConsecutiveErrorSteps} 步全部工具调用失败，请只读诊断原因并修正计划。`)
  } else if (trigger === 'review-escalate') {
    lines.push(`[plan review] 审查模型升级反馈${reason === '' ? '' : `：${reason}`}`)
  } else if (trigger === 'review-limit') {
    lines.push(`[plan review] 独立审查已达 ${limits.maxReviewRounds} 轮上限，请介入裁决。`)
  } else if (trigger === 'user-message') {
    lines.push('[plan review] 用户在执行过程中发来了新消息。请结合当前进度与用户最新意图，调整计划继续执行或直接答复。')
  } else {
    lines.push('[plan review] 请复核当前进度。')
  }
  lines.push(`你是规划模型 ${planner}（只读）。缺项用 orchestrator_exit_plan 下发剩余步骤，已完成并验证则直接答复用户。不要自己替执行模型干活。`)
  if (allowStrongFallback && (wf.fastStalls ?? 0) >= 2) {
    lines.push(`[强脑兜底提示] 快执行模型已连续受阻 ${wf.fastStalls} 次；下次调用 orchestrator_exit_plan 可自动由强脑接管收尾。`)
  }
  if (plan !== '') lines.push(`\n### 原计划\n${plan}`)
  if (report !== '') {
    const reportTitle = (trigger === 'review-escalate' || trigger === 'review-limit') ? '### 审查意见' : '### 执行汇报'
    lines.push(`\n${reportTitle}\n${report}`)
  }
  if (nudge !== '') lines.push(nudge)
  return lines.join('\n')
}
