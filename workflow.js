export const PHASES = ['plan', 'execute', 'review']
export const WORKFLOW_EVENT_TYPE = 'plugin:dsh-orchestrator/workflow'
export const MAX_EXEC_STEPS = 30
export const MAX_CONSECUTIVE_ERROR_STEPS = 3
export const PLAN_NUDGE_STEPS = 8
export const MAX_REVIEW_ROUNDS = 2
export const STRONG_EXEC_NUDGE_STEPS = 45
export const STRONG_EXEC_HARD_CAP = 75

export function strongHardCapOf(limits = DEFAULT_LIMITS) {
  const l = normalizeLimits(limits)
  return Math.max(50, l.maxExecSteps * 2 + 15)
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
    maxConsecutiveErrorSteps: 3,
    planNudgeSteps: 6,
    maxReviewRounds: 1,
    requireFinalReview: false,
    verificationGateEnabled: false,
  }),
  balanced: Object.freeze({
    maxExecSteps: 30,
    maxConsecutiveErrorSteps: 3,
    planNudgeSteps: 8,
    maxReviewRounds: 2,
    requireFinalReview: false,
    verificationGateEnabled: true,
  }),
  strict: Object.freeze({
    maxExecSteps: 20,
    maxConsecutiveErrorSteps: 2,
    planNudgeSteps: 8,
    maxReviewRounds: 3,
    requireFinalReview: true,
    verificationGateEnabled: true,
  }),
  autonomous: Object.freeze({
    maxExecSteps: 40,
    maxConsecutiveErrorSteps: 4,
    planNudgeSteps: 12,
    maxReviewRounds: 3,
    requireFinalReview: true,
    verificationGateEnabled: true,
  }),
})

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

const VERIFICATION_COMMAND_RE = /^(?:(?:npm|pnpm|yarn|bun)\s+(?:test|run\s+(?:test|build|lint|typecheck|check|verify)(?::\S*)?)|npx\s+(?:tsc|vitest|jest|eslint|biome|playwright)\b|tsc(?:\s|$)|(?:python|python3|py)\s+-m\s+(?:pytest|unittest|py_compile)\b|pytest(?:\s|$)|cargo\s+(?:test|check|clippy|build)(?:\s|$)|go\s+(?:test|vet|build)(?:\s|$)|dotnet\s+(?:test|build)(?:\s|$)|mvn\s+(?:test|compile|verify)(?:\s|$)|gradle\s+(?:test|build|check)(?:\s|$)|(?:jest|vitest|mocha|eslint|biome|ruff|flake8|mypy)(?:\s|$)|node\s+(?:--check|--test)(?:\s|$)|node\s+.*test.*\.(?:m?js|cjs)(?:\s|$))/i
const SAFE_REVIEW_VERIFY_HEAD_RE = /^(?:(?:npm|pnpm|yarn|bun)\s+(?:test|run\s+(?:test|lint|typecheck|check|verify)(?::\S*)?)|npx\s+(?:tsc|vitest|jest|eslint|biome)\b|tsc(?:\s|$)|(?:python|python3|py)\s+-m\s+(?:pytest|unittest|py_compile)\b|(?:python|python3|py)\s+\S*(?:test|verify|check)\S*\.py(?:\s|$)|pytest(?:\s|$)|cargo\s+(?:test|check|clippy)(?:\s|$)|go\s+(?:test|vet)(?:\s|$)|dotnet\s+test(?:\s|$)|(?:jest|vitest|mocha|eslint|biome|ruff|flake8|mypy)(?:\s|$)|node\s+(?:--check|--test)(?:\s|$)|node\s+\S*(?:test|verify|check)\S*\.(?:m?js|cjs)(?:\s|$)|cmd\s+\/c\s+(?:"[^"&|;><`{}]*\s--check(?:\s+2>&1)?"|[^\s&|;><`{}]+\s--check)(?:\s|$))/i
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

    const cleaned = stmt.replace(/(^|\s)2>&1(?=\s|\||$)/g, '$1').trim()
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
  // Split simple chained verification commands (e.g. `node --check a.js && node test.mjs`)
  const parts = trimmed.split(/(?:&&|;|\|\|)/).map(p => p.trim()).filter(Boolean)
  if (parts.length === 0) return false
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

function pushTrace(trace, entry) {
  const list = Array.isArray(trace) ? trace : []
  const next = [...list, entry]
  return next.length > MAX_TRACE_ITEMS ? next.slice(next.length - MAX_TRACE_ITEMS) : next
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
    phaseStartedAt: 0,
    execTier: 'fast',
    fastStalls: 0,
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
    const nextTrace = hadRelay
      ? pushTrace(state.trace, {
        phase: state.phase,
        ...(state.phase === 'execute' ? { tier: state.execTier ?? 'fast' } : {}),
        action: 'completed',
        steps: finalSteps,
        ...(state.phase === 'review' ? { round: state.reviewRounds ?? 1 } : {}),
        durationMs: calcDuration(state.phaseStartedAt, evTime),
        at: evTime,
      })
      : (state.trace ?? [])
    const nextCycles = state.cycles + (state.phase === 'execute' || state.phase === 'review' ? 1 : 0)
    const sumPhaseSteps = (ph) => nextTrace.reduce((acc, item) => (item.phase === ph ? acc + Number(item.steps ?? 0) : acc), 0)
    const planStepsSum = sumPhaseSteps('plan') || (state.phase === 'plan' ? Number(state.planSteps ?? 0) : 0)
    const execStepsSum = sumPhaseSteps('execute')
    const reviewStepsSum = sumPhaseSteps('review')
    const lastTurnSummary = {
      planSteps: planStepsSum,
      execSteps: execStepsSum,
      reviewSteps: reviewStepsSum,
      handoffs: nextTrace.filter(item => item.action !== 'completed').length,
      reviewRounds: Number(state.reviewRounds ?? 0),
      execTier: (state.execTier === 'strong' || nextTrace.some(item => item.phase === 'execute' && item.tier === 'strong')) ? 'strong' : 'fast',
      reviewPolicy: state.reviewPolicy ?? 'auto',
      cycles: nextCycles,
    }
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
      lastCheckpoint: null,
      pendingToolNames: {},
      cycles: nextCycles,
      ...RESET_COUNTERS,
      trigger: null,
      trace: nextTrace,
      phaseStartedAt: 0,
      execTier: 'fast',
      fastStalls: 0,
      lastTurnSummary,
    }
  }

  if (event?.type === 'user/message' && event.data?.source?.kind === 'user') {
    if (state.phase === 'execute' && state.execTier === 'strong') {
      return state
    }
    if (state.phase === 'execute' || state.phase === 'review') {
      return {
        ...state,
        phase: 'plan',
        reviewReport: null,
        reviewFindings: null,
        trigger: 'user-message',
        trace: pushTrace(state.trace, {
          phase: state.phase,
          ...(state.phase === 'execute' ? { tier: state.execTier ?? 'fast' } : {}),
          action: 'user-message',
          steps: state.phase === 'execute' ? (state.execSteps ?? 0) : (state.planSteps ?? 0),
          durationMs: calcDuration(state.phaseStartedAt, evTime),
          at: evTime,
        }),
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
      return {
        ...state,
        phase: 'plan',
        reviewReport: null,
        trigger: 'repeated-errors',
        trace: pushTrace(state.trace, {
          phase: 'execute',
          tier: state.execTier ?? 'fast',
          action: 'repeated-errors',
          steps: nextSteps,
          durationMs: calcDuration(state.phaseStartedAt, evTime),
          at: evTime,
        }),
        phaseStartedAt: evTime,
        ...RESET_COUNTERS,
        handoffs: state.handoffs + 1,
        fastStalls: state.execTier === 'strong' ? (state.fastStalls ?? 0) : (state.fastStalls ?? 0) + 1,
      }
    }
    if (state.execTier !== 'strong' && nextSteps >= effectiveLimits.maxExecSteps) {
      return {
        ...state,
        phase: 'plan',
        reviewReport: null,
        trigger: 'scheduled-review',
        trace: pushTrace(state.trace, {
          phase: 'execute',
          tier: state.execTier ?? 'fast',
          action: 'scheduled-review',
          steps: nextSteps,
          durationMs: calcDuration(state.phaseStartedAt, evTime),
          at: evTime,
        }),
        phaseStartedAt: evTime,
        ...RESET_COUNTERS,
        handoffs: state.handoffs + 1,
        fastStalls: state.execTier === 'strong' ? (state.fastStalls ?? 0) : (state.fastStalls ?? 0) + 1,
      }
    }
    const strongCap = strongHardCapOf(effectiveLimits)
    if (state.execTier === 'strong' && nextSteps >= strongCap) {
      return {
        ...state,
        phase: 'plan',
        reviewReport: null,
        trigger: 'strong-step-cap',
        trace: pushTrace(state.trace, {
          phase: 'execute',
          tier: 'strong',
          action: 'strong-step-cap',
          steps: nextSteps,
          durationMs: calcDuration(state.phaseStartedAt, evTime),
          at: evTime,
        }),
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

  // Planner -> Executor
  if (data.phase === 'execute' && state.phase === 'plan' && typeof data.plan === 'string' && data.plan.trim()) {
    const autoEscalated = (state.fastStalls ?? 0) >= 2
    const nextTier = autoEscalated || data.tier === 'strong' ? 'strong' : 'fast'
    const nextReviewPolicy = data.review === 'skip' || data.review === 'require' ? data.review : 'auto'
    return {
      ...state,
      phase: 'execute',
      execTier: nextTier,
      reviewPolicy: nextReviewPolicy,
      plan: data.plan.trim(),
      reviewReport: null,
      reviewFindings: null,
      handoffs: state.handoffs + 1,
      trace: pushTrace(state.trace, {
        phase: 'plan',
        action: autoEscalated ? 'escalate-strong' : 'handoff',
        tier: nextTier,
        steps: (state.planSteps ?? 0) + 1,
        durationMs: calcDuration(state.phaseStartedAt, evTime),
        at: evTime,
      }),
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
    return {
      ...state,
      phase: 'review',
      reviewRounds: (state.reviewRounds ?? 0) + 1,
      reviewReport,
      reviewFindings: null,
      trigger: typeof data.trigger === 'string' && data.trigger ? data.trigger : 'final-review',
      handoffs: state.handoffs + 1,
      trace: pushTrace(state.trace, {
        phase: 'execute',
        tier: state.execTier ?? 'fast',
        action: 'submit-review',
        steps: (state.execSteps ?? 0) + 1,
        durationMs: calcDuration(state.phaseStartedAt, evTime),
        at: evTime,
      }),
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
      return {
        ...state,
        phase: 'plan',
        trigger: 'review-limit',
        reviewReport: { reason: `审查轮次已达上限（${effectiveLimits.maxReviewRounds} 轮），交由规划模型裁决`, report: findings },
        reviewFindings: null,
        handoffs: state.handoffs + 1,
        trace: pushTrace(state.trace, {
          phase: 'review',
          action: 'review-limit',
          round: state.reviewRounds ?? 1,
          steps: (state.planSteps ?? 0) + 1,
          durationMs: calcDuration(state.phaseStartedAt, evTime),
          at: evTime,
          ...(detail === '' ? {} : { detail }),
        }),
        phaseStartedAt: evTime,
        ...RESET_COUNTERS,
      }
    }
    const nextTier = (state.fastStalls ?? 0) >= 2 || data.tier === 'strong'
      ? 'strong'
      : (state.execTier ?? 'fast')
    return {
      ...state,
      phase: 'execute',
      execTier: nextTier,
      reviewFindings: findings,
      didVerifyAfterLastMutation: false,
      trigger: null,
      handoffs: state.handoffs + 1,
      trace: pushTrace(state.trace, {
        phase: 'review',
        action: 'revise',
        tier: nextTier,
        round: state.reviewRounds ?? 1,
        steps: (state.planSteps ?? 0) + 1,
        durationMs: calcDuration(state.phaseStartedAt, evTime),
        at: evTime,
        ...(detail === '' ? {} : { detail }),
      }),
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
    return {
      ...state,
      phase: 'plan',
      reviewReport: { reason, report: findings },
      reviewFindings: null,
      trigger: typeof data.trigger === 'string' && data.trigger ? data.trigger : 'review-escalate',
      handoffs: state.handoffs + 1,
      trace: pushTrace(state.trace, {
        phase: 'review',
        action: 'escalate',
        round: state.reviewRounds ?? 1,
        steps: (state.planSteps ?? 0) + 1,
        durationMs: calcDuration(state.phaseStartedAt, evTime),
        at: evTime,
        ...(detail === '' ? {} : { detail }),
      }),
      phaseStartedAt: evTime,
      ...RESET_COUNTERS,
    }
  }

  if (data.phase === 'checkpoint' && typeof data.hash === 'string' && data.hash !== '') {
    return {
      ...state,
      lastCheckpoint: {
        hash: data.hash,
        shortHash: data.shortHash ?? data.hash.slice(0, 8),
        kind: data.kind ?? 'head',
        branch: data.branch ?? '',
        cwd: data.cwd ?? '',
        at: data.at ?? 0,
      },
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
    return {
      ...state,
      phase: 'plan',
      reviewReport,
      trigger,
      handoffs: state.handoffs + 1,
      trace: pushTrace(state.trace, {
        phase: 'execute',
        tier: state.execTier ?? 'fast',
        action: trigger,
        steps: (state.execSteps ?? 0) + 1,
        durationMs: calcDuration(state.phaseStartedAt, evTime),
        at: evTime,
        ...(detail === '' ? {} : { detail }),
      }),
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
      ...RESET_COUNTERS,
    }
  }
  return state
}

/** Static protocol text: identical in every phase so the prompt cache stays warm. */
export function protocolSectionText() {
  return [
    '## Orchestrator 多脑编排协议',
    '本会话由多个角色模型接力完成：规划模型（plan 阶段）负责想，执行模型（execute 阶段）负责做；若启用了独立审查模型（review 阶段），则由审查模型做对抗式验收。当前处于哪个阶段、你是谁，以对话末尾最新的 <system-reminder> 里的 `[Orchestrator · …]` 状态为准。',
    '',
    '- 过程简述与最终回复保持与用户一致的语言。',
    '- 最终答复保持简洁直白：面向用户的最终回复必须干净、直接、说人话，与普通单模型回答一样清爽——只给核心结论、交付物路径/用法与真正影响使用的必要说明；严禁罗列内部编排过程、自检脚本细节、断言条数、截图排查流水账、内部调试变量或无关紧要的审查备注（除非用户主动追问过程与日志）。',
    '- 工具调用步静默原则：在规划、执行或独立审查阶段中，只要本步需要调用工具，严禁在正文输出内部旁白（如“我现在处于只读审核阶段”“我先核实一下”“QA 日志确认 38/38…”等自言自语），直接静默发起工具调用；只有真正面向用户收尾交付或提问的那最后一步，才输出干净简洁的面向用户正文。',
    '',
    '### 规划阶段（plan）',
    '- 只读：可读文件、检索、联网查资料、必要时向用户澄清；不得修改文件，不得运行有副作用的命令。',
    '- 严禁越俎代庖：规划阶段应在 1–2 步内快速收敛并输出精炼计划（约 1500–2500 字以内：架构提纲、模块拆分、关键坐标/接口契约、验证标准与 `Re-plan if:`），严禁写百科全书式超长规格书或在思考槽预先推演每处实现细节/默写代码；若目标是大型单文件（如单文件 HTML 网页/长脚本），在计划中明确拆分 3–5 个小模块文件分别编写后再拼接打包——把编码与验证留给执行模型，定好方案后尽快调用 orchestrator_exit_plan 交接。',
    '- 规划深度与请求匹配：简单、已定论的追问不用再调研，直接答复或直接出计划；当用户未明确篇幅/详略（例如要速背模板还是全量笔记）时，先按精炼实用口径规划或简短向用户确认，避免未确认就启动超长全量提取；只有存在未定论的决策时才做有针对性的只读调查；会破坏现有接口时先查调用方与契约。',
    '- 纯问答、解释、无需改动的审查、或已完成且已验证的事项：直接回答用户，不要交接。',
    '- 需要改文件、构建、测试或跑有副作用的脚本时，按任务轻重分流调用 orchestrator_exit_plan：',
    '  - **微改动/轻量任务**（单文件小修、修明确小 Bug、写简短脚本、改纯文档/文案）：不要写长篇规格书，第 1 步用 1–3 句极简 plan 立即调用 `orchestrator_exit_plan`（`tier: "fast"`，`review: "skip"`），执行完直接交付。',
    '  - **中大型/高风险任务**（多文件开发、新功能、核心重构、前端/3D 场景）：plan 写清要改的文件与符号、具体改动、验证命令与预期输出、已知坑及 `Re-plan if:`，`review` 保持 `"auto"` 或设为 `"require"`。',
    '- 按任务难度选择执行档位（`tier: "fast" | "strong"`）：常规开发、写测试、脚本与文档整理用 `tier: "fast"`（默认，交由高速低价执行模型）；遇到高难视觉/交互设计、复杂算法架构或快模型反复卡壳的任务，设为 `tier: "strong"` 由规划强模型亲自解锁写权限实施，完成后仍由审查模型把关。',
    '- 反过度工程：除非用户明确要求零依赖手写底层，否则优先采用成熟稳定的技术路线，避免自设不必要的约束；验证脚本保持精简批量，避免碎片化重复探测。',
    '- 禁止调研瘫痪：严禁翻阅 `node_modules/` 或第三方库内部源码，也禁止对常见框架/库连续多次 `web_fetch` 查基础 API；凭已有知识直接定方案，最多确认一次本地版本或入口即可进入实施。',
    '- 极速交接：新建独立项目或明确需要直接动手编码的任务，规划阶段严禁做本机环境探测或用 `glob` 扫描系统目录；第 1 步直接给出核心架构提纲、交付目标与 `Re-plan if:` 后立即调用 orchestrator_exit_plan，把环境确认、装包与编码全部放到执行阶段。',
    '- 看到 `[plan review]` 时：你在复核执行/审查模型的结果。对照原计划与汇报，缺什么就用 orchestrator_exit_plan 下发仅含剩余事项的更新计划；已经完成并验证则直接向用户给出最终答复。复核时不要自己去做执行模型的活（除非已切入 `tier: "strong"`）。',
    '',
    '### 执行阶段（execute）',
    '- 按计划高质量完整实施：搜索、修改文件、构建、测试并验证，按项目自然边界组织清晰模块；不重复已完成的工作。',
    '- 禁止思考槽默写全量代码与单步巨型落盘：思考槽只做要点决策，绝不把上千行代码先默写一遍再写文件；单次 write 控制在精简模块体量（约 150–300 行）并尽早落盘；交付大型单文件（如单文件 HTML 互动网页）时，务必在临时目录拆成样式、画布/渲染、交互逻辑等小文件分步写入，最后用脚本组装成目标单文件，避免单步触顶截断。',
    '- 充分利用并行工具调用与原生 CUA 分工：单轮并行合并独立的 read / read_image / grep 与无依赖编辑以压缩等待耗时，严禁把多张截图拆成多轮串行逐张 read_image；操作 Windows 桌面应用走原生 cua_run_code（操作前先取新截图并确认窗口聚焦），操作网页/本地前端走内置侧边栏浏览器。',
    '- 禁止读第三方库源码：严禁钻入 `node_modules/` 通读第三方库源码，遇到库版本差异仅按真实构建或运行报错精准排查。',
    '- 代码根因优先与批量轮次返工：遇到界面/渲染/逻辑缺陷（如穿模、浮空、错位或测试失败）时，优先回到坐标、结构、样式或逻辑代码层做一次性根因修复；视觉/前端/3D 精修务必按轮次集中返工（最多控制在 2 轮批量返工内完成：同轮并行 read_image 关键视角截图 → 汇总全部缺陷 → 一次性批量修完所有文件 → 统一打包重截一次），严禁同一文件反复微调十几次，或每改几行就重启一次浏览器截全套图。',
    '- 禁止自欺欺人式测试断言：严禁仅读取内存状态快照或数学变量就宣称交互/动画/渲染通过；涉及视觉、交互或 3D 场景时，必须校验真实渲染对象/DOM 属性或「空闲态 vs 触发态」的像素/位姿差异（确认物体确实移动、灯光确实点亮、地形与物体无穿模、帧循环未被后续赋值覆盖）。',
    '- 若系统要求最终验收或启用了验证门禁，请务必在交差前真实运行测试/构建命令并保留输出证据；未开启最终验收时，验证通过即可直接向用户给出最终答复。',
    '- 若执行过程中把工作区改坏且需要无损恢复到交接前状态，可调用 orchestrator_rollback_checkpoint(confirm: true) 一键回滚至自动安全快照。',
    '- 遇到 `Re-plan if:` 列出的情形、验证连续失败、接口或环境与计划假设不符、需要计划外的设计决策时，调用 orchestrator_plan_review，reason 写清阻碍，report 写已完成的事项与证据。',
    '',
    '### 独立对抗审查阶段（review）',
    '- 只读对抗审查：严禁修改文件或运行有副作用的命令；允许运行只读测试/类型/语法核验命令（如 `node --test`、`pytest`、`tsc --noEmit`）独立复核结果。',
    '- 必须独立核验代码连线与关键截图，严禁只信 QA JSON 报告放行：',
    '  1. 抽查核心渲染/状态更新链路（例如动画状态是否真正写入场景/DOM 对象、是否被帧循环后续代码覆写、正负方向是否写反）。',
    '  2. 涉及 UI/前端/3D 截图时，仅挑选 **4–6 张最关键截图**并行 read_image（避免一次读十几张图撑爆图片预算），务必做「空闲态 vs 触发态」像素对照（核实活动部件确实位移、指示灯确实点亮），并逐项检查物体悬空、穿模、错位或 Z-fighting。',
    '- 严格区分阻塞缺陷与非阻塞瑕疵：只要发现真实功能失效（如状态不动/灯光不亮）、视觉穿帮/穿模/错位、契约违背或验证缺失，必须调用 orchestrator_review_verdict(verdict: "revise", findings) 打回返工（复杂 3D/视觉/疑难缺陷可加 tier: "strong" 交由强脑返工），严禁因测试条数“全过”就睁一只眼闭一只眼放行；若核心确实达标，严禁调用 orchestrator_review_verdict，直接给用户简洁明了的最终答复即可（不要把内部核验流水账和吹毛求疵的小备注堆给用户）。',
    '- 若全部核心验收通过：直接向用户输出简洁自然的最终交付答复（不要写成冗长的 QA 审计报告，直接告诉用户做好的结果、文件位置和怎么用），无需调用工具。',
    '- 若发现原计划技术路线选错或存在架构/方案缺陷导致成品极差：调用 orchestrator_review_verdict（verdict: "escalate"），升级回规划模型推翻重规划。',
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
  const plan = clip(wf.plan, MAX_PLAN_CHARS)

  if (wf.phase === 'execute') {
    const isStrong = wf.execTier === 'strong'
    const activeExec = isStrong ? planner : executor
    const modeTag = isStrong ? 'Execute Mode (Strong)' : 'Execute Mode'
    const gateNote = verificationGateEnabled
      ? '（系统已开启交付验证门禁：改过代码/配置文件后必须有真实测试/编译通过记录才能结束回合；仅改纯文档不触发。）'
      : ''
    const speedNote = '（严禁钻入 node_modules 读第三方库源码；思考槽禁止默写整段长代码，大型单文件务必拆小模块分步落盘再脚本拼接；遇到缺陷优先从代码根因批量修复后再统一验证，避免碎片化反复试错。）'
    const reviewTarget = reviewer !== '' ? `独立审查模型 ${reviewer}` : `规划模型 ${planner}`
    const instruction = effectiveRequireFinalReview
      ? `[Orchestrator · ${modeTag}] 你是${isStrong ? '强脑执行模型（由规划模型亲自解锁写权限）' : '执行模型'} ${activeExec}。按下面的计划实施并验证${gateNote}${speedNote}；完成全部计划步骤并通过验证后，不要直接向用户收尾，请调用 orchestrator_plan_review（kind 设为 "final-review"，reason 写明“实施与验证完成，请求最终验收”，report 写清改动清单与验证输出）交由${reviewTarget}把关；遇到 Re-plan if 情形、反复失败或计划外决策时调用 orchestrator_plan_review（kind 设为 "blocker"）。`
      : `[Orchestrator · ${modeTag}] 你是${isStrong ? '强脑执行模型（由规划模型亲自解锁写权限）' : '执行模型'} ${activeExec}。按下面的计划实施并验证${gateNote}${speedNote}；验证通过后直接答复用户；遇到 Re-plan if 情形、反复失败或需要计划外决策时调用 orchestrator_plan_review。`
    const findings = clip(wf.reviewFindings, MAX_REPORT_CHARS)
    const strongNudgeAt = Math.max(STRONG_EXEC_NUDGE_STEPS, limits.maxExecSteps + 15)
    const strongNudge = isStrong && (wf.execSteps ?? 0) >= strongNudgeAt
      ? `\n[强脑收敛提醒] 本轮强脑执行已超过 ${strongNudgeAt} 步。请立刻停止对同一文件的反复微调（视觉精修最多 2 轮批量返工）：若核心功能与明显视觉硬伤（穿模/浮空/错位/报错）均已达标，立即完成最终核验并交付（如需验收则交审）；若仍有真实硬伤，先汇总全部剩余问题，单次批量修完后统一复验。`
      : ''
    return [
      instruction,
      findings === '' ? '' : `\n### 独立审查模型退回意见（请针对以下问题从代码根因逐条修复并统一复验后交审）\n${findings}`,
      plan === '' ? '' : `\n### 当前计划\n${plan}`,
      strongNudge,
    ].join('')
  }

  if (wf.phase === 'review') {
    const activeReviewer = reviewer !== '' ? reviewer : planner
    const round = wf.reviewRounds ?? 1
    const reason = wf.reviewReport?.reason ?? ''
    const report = clip(wf.reviewReport?.report, MAX_REPORT_CHARS)
    const nudge = (wf.planSteps ?? 0) >= limits.planNudgeSteps
      ? `\n[审查收敛提醒] 你已在审查阶段连续排查达到 ${limits.planNudgeSteps} 步。请尽快给出结论：通过则直接答复用户，需返工则调用 orchestrator_review_verdict。`
      : ''
    const lines = [
      `[Orchestrator · Adversarial Review Mode] 你是独立对抗审查模型 ${activeReviewer}（第 ${round}/${limits.maxReviewRounds} 轮）。本阶段严格只读，你的职责是找茬与核验（可运行只读测试/检查命令），而不是替执行模型干活。`,
      reason === '' ? '' : `交审说明：${reason}`,
      '核验过程中调用工具时直接静默调用（精选 4–6 张最关键截图并行 read_image，避免读图过多触顶；严禁在调工具步骤输出“我现在处于只读审核阶段”“我先核实一下”等过程旁白）；严禁仅凭 QA JSON 报告放行——必须抽查核心状态→渲染连线并对照「空闲态 vs 触发态」截图像素（确认活动部件真动了、灯真亮了、无地形/物体穿模或遮挡）；只要发现真实功能失效、视觉穿帮或契约违背，必须调用 orchestrator_review_verdict(verdict: "revise", findings) 打回（复杂视觉/结构缺陷可附加 tier: "strong"）；若核心确实达标，严禁调用 orchestrator_review_verdict，仅在最终无需再调工具的那一步直接向用户输出简洁自然的交付答复（不要堆内部核验流水账）；发现设计/路线性错误则调用 orchestrator_review_verdict(verdict: "escalate", findings)。',
    ].filter(Boolean)
    if (plan !== '') lines.push(`\n### 原计划\n${plan}`)
    if (report !== '') lines.push(`\n### 执行模型汇报\n${report}`)
    if (nudge !== '') lines.push(nudge)
    return lines.join('\n')
  }

  const trigger = wf.trigger ?? null
  const nudge = (wf.planSteps ?? 0) >= limits.planNudgeSteps
    ? `\n[规划收敛提醒] 你已在规划阶段连续排查达到 ${limits.planNudgeSteps} 步。若关键决策已经明确，请立即调用 orchestrator_exit_plan 交由执行模型实施，避免继续泛泛探索；如遇必须由用户拍板的歧义，请直接询问用户。`
    : ''
  if (trigger === null) {
    return `[Orchestrator · Plan Mode] 你是规划模型 ${planner}。当前为只读规划：可直接回答，或形成计划后调用 orchestrator_exit_plan 交给执行模型。${nudge}`
  }
  const reason = wf.reviewReport?.reason ?? ''
  const report = clip(wf.reviewReport?.report, MAX_REPORT_CHARS)
  const lines = []
  if (trigger === 'executor-handback') {
    lines.push(`[plan review] 执行模型请求规划复核${reason === '' ? '' : `：${reason}`}`)
  } else if (trigger === 'scheduled-review') {
    lines.push(`[plan review] 执行阶段已连续运行 ${limits.maxExecSteps} 步，系统自动交回规划复核进度。`)
  } else if (trigger === 'strong-step-cap') {
    lines.push(`[plan review] 强脑执行已连续运行 ${strongHardCapOf(limits)} 步，系统触发防退化熔断并切回只读复盘。禁止继续碎片化微调！请立刻评估：(1) 若核心功能与关键验证已达标，用极简计划进入收尾并提交独立审查；(2) 若仍有真实阻断缺陷，仅列出最多 3 条根因修复清单后再交接执行，并在 15 步内批量修完交审。`)
  } else if (trigger === 'repeated-errors') {
    lines.push(`[plan review] 执行阶段已连续 ${limits.maxConsecutiveErrorSteps} 步全部工具调用失败，系统自动交回规划诊断原因并修正计划。`)
  } else if (trigger === 'review-escalate') {
    lines.push(`[plan review] 独立审查模型升级反馈${reason === '' ? '' : `：${reason}`}`)
  } else if (trigger === 'review-limit') {
    lines.push(`[plan review] 独立审查已达 ${limits.maxReviewRounds} 轮上限，请规划模型介入裁决或重规划。`)
  } else if (trigger === 'user-message') {
    lines.push('[plan review] 用户在执行过程中发来了新消息。请结合当前进度与用户最新意图，决定调整计划、继续剩余执行，或直接答复。')
  } else {
    lines.push('[plan review] 请复核当前进度。')
  }
  lines.push(`你是规划模型 ${planner}。本阶段只读：对照计划与证据复核；缺项用 orchestrator_exit_plan 下发剩余计划，已完成并验证则直接答复用户。`)
  if ((wf.fastStalls ?? 0) >= 2) {
    lines.push(`[自动升档熔断] 快执行模型本回合已连续卡壳 ${wf.fastStalls} 次；下一次调用 orchestrator_exit_plan 将自动升档为强脑接管（tier="strong"），由你亲自解锁写代码收尾，无需再反复扔回快模型。`)
  }
  if ((wf.handoffs ?? 0) >= 3) {
    lines.push(`[耗时收敛提醒] 本回合已交接 ${wf.handoffs} 次，请直接收敛核心目标并精简计划，禁止再重写冗长规格书或反复打磨次要细节。`)
  }
  if (plan !== '') lines.push(`\n### 原计划\n${plan}`)
  if (report !== '') {
    const reportTitle = (trigger === 'review-escalate' || trigger === 'review-limit') ? '### 审查模型意见' : '### 执行模型汇报'
    lines.push(`\n${reportTitle}\n${report}`)
  }
  if (nudge !== '') lines.push(nudge)
  return lines.join('\n')
}
