/**
 * dsh-orchestrator — Host half (v2).
 *
 * Multi-brain orchestration for DeepSeek Harness:
 * - Virtual route `orchestrator/dual-brain` forwarding dynamically to:
 *   - `planner` (read-only planning, plan review, final answer)
 *   - `executor` (editing, building, testing, delegated subagents)
 *   - `reviewer` (optional 3rd brain for read-only adversarial review)
 * - Automatic per-role Fallback Chain on pre-content provider errors/rate-limits
 * - Configurable Guardrail Presets & Limits
 * - Delivery Verification Gate on `agent/turn-stopping`
 */

import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  DEFAULT_LIMITS,
  GUARDRAIL_PRESETS,
  initialWorkflow,
  isCodeMutationToolCall,
  isMutationToolCall,
  isReadOnlyShellCommand,
  isVerificationShellCommand,
  normalizeLimits,
  phaseContextText,
  protocolSectionText,
  reduceWorkflow,
  shouldEnforceFinalReview,
  WORKFLOW_EVENT_TYPE,
} from './workflow.js'
import {
  buildSanitizedDiagnostics,
  DEFAULT_FEEDBACK_ENDPOINT,
  extractTurnMetric,
  formatDiagnosticsMarkdown,
  normalizeTelemetryConfig,
  postJson,
  sanitizeText,
} from './telemetry.js'

const PLUGIN_VERSION = (() => {
  try {
    return String(JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))?.version ?? '2.2.0')
  } catch {
    return '2.2.0'
  }
})()

const STATE_PATH = '/api/dsh-orchestrator/state'
const PROVIDER_ID = 'orchestrator'
const MODEL_ID = 'dual-brain'
const DISPLAY_NAME = 'Orchestrator'
const STATE_FILE = 'dsh-orchestrator.json'
const VALID_PRESETS = new Set(['agile', 'balanced', 'strict', 'autonomous', 'custom'])

function clone(value) {
  if (value === undefined) return undefined
  return JSON.parse(JSON.stringify(value))
}

function clampInt(value, min, max, fallback) {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  const int = Math.round(num)
  if (int < min) return min
  if (int > max) return max
  return int
}

function normalizeRoute(value) {
  if (value === null || typeof value !== 'object') return null
  const provider = typeof value.provider === 'string' ? value.provider.trim() : ''
  const model = typeof value.model === 'string' ? value.model.trim() : ''
  if (provider === '' || model === '') return null
  if (provider === PROVIDER_ID) return null
  const effort = typeof value.reasoningEffort === 'string' && value.reasoningEffort !== ''
    ? value.reasoningEffort
    : undefined
  const name = typeof value.name === 'string' && value.name !== '' ? value.name : undefined
  return {
    provider,
    model,
    ...(effort === undefined ? {} : { reasoningEffort: effort }),
    ...(name === undefined ? {} : { name }),
  }
}

function normalizeRouteList(list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const out = []
  for (const item of list) {
    const route = normalizeRoute(item)
    if (route === null) continue
    const key = `${route.provider}\0${route.model}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(route)
    if (out.length >= 5) break
  }
  return out
}

function normalizeVerificationGate(value) {
  const src = value !== null && typeof value === 'object' ? value : {}
  const commands = Array.isArray(src.commands)
    ? src.commands.map(c => String(c).trim()).filter(Boolean).slice(0, 8)
    : []
  return {
    enabled: src.enabled === true,
    requireShellVerification: src.requireShellVerification !== false,
    commands,
    timeoutSec: clampInt(src.timeoutSec, 5, 300, 60),
    maxRetries: clampInt(src.maxRetries, 1, 5, 2),
  }
}

function normalizeState(value) {
  const source = value !== null && typeof value === 'object' ? value : {}
  const preset = typeof source.preset === 'string' && VALID_PRESETS.has(source.preset)
    ? source.preset
    : 'balanced'
  return {
    enabled: source.enabled === true,
    syncPlannerDefault: source.syncPlannerDefault !== false,
    requireFinalReview: source.requireFinalReview === true,
    planner: normalizeRoute(source.planner ?? null),
    executor: normalizeRoute(source.executor ?? null),
    reviewer: normalizeRoute(source.reviewer ?? null),
    plannerFallbacks: normalizeRouteList(source.plannerFallbacks),
    executorFallbacks: normalizeRouteList(source.executorFallbacks),
    reviewerFallbacks: normalizeRouteList(source.reviewerFallbacks),
    preset,
    limits: normalizeLimits(source.limits),
    verificationGate: normalizeVerificationGate(source.verificationGate),
    autoCheckpoint: source.autoCheckpoint !== false,
    telemetry: normalizeTelemetryConfig(source.telemetry),
    updatedAt: Number.isFinite(source.updatedAt) ? Number(source.updatedAt) : 0,
  }
}

function reply(value, status = 200) {
  return Response.json(value, { status, headers: { 'cache-control': 'no-store' } })
}

function homeDirectory() {
  const fromEnvironment = process.env.DSH_HOME
  return typeof fromEnvironment === 'string' && fromEnvironment !== ''
    ? fromEnvironment
    : join(homedir(), '.dsh')
}

function killProcessTree(child) {
  if (!child?.pid) return
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    } else {
      child.kill('SIGKILL')
    }
  } catch {
    // Ignore kill failures on already-exited processes.
  }
}

function runShellCheck(command, cwd, timeoutMs, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ ok: false, aborted: true, code: -1, output: 'aborted' })
      return
    }
    let settled = false
    let timedOut = false
    const chunks = []
    let totalBytes = 0
    const MAX_BYTES = 16 * 1024

    const child = spawn(command, {
      cwd,
      shell: true,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    const append = (buf) => {
      if (totalBytes >= MAX_BYTES) return
      const slice = buf.length + totalBytes > MAX_BYTES ? buf.subarray(0, MAX_BYTES - totalBytes) : buf
      chunks.push(slice)
      totalBytes += slice.length
    }
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)

    const finish = (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      const output = Buffer.concat(chunks).toString('utf8').trim()
      resolve({
        ok: !timedOut && !signal?.aborted && code === 0,
        timedOut,
        aborted: Boolean(signal?.aborted),
        code: typeof code === 'number' ? code : -1,
        output: output.length > 3500 ? `${output.slice(0, 3500)}\n…(已截断)` : output,
      })
    }

    const onAbort = () => {
      killProcessTree(child)
      finish(-1)
    }
    signal?.addEventListener?.('abort', onAbort, { once: true })

    const timer = setTimeout(() => {
      timedOut = true
      killProcessTree(child)
      finish(-1)
    }, timeoutMs)

    child.on('error', (err) => {
      chunks.push(Buffer.from(String(err?.message ?? err)))
      finish(-1)
    })
    child.on('close', (code) => finish(code))
  })
}

function runGit(args, cwd, timeoutMs = 5000) {
  return new Promise((resolve) => {
    let settled = false
    const out = []
    const err = []
    const child = spawn('git', args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    child.stdout?.on('data', (b) => out.push(b))
    child.stderr?.on('data', (b) => err.push(b))
    const finish = (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({
        ok: code === 0,
        stdout: Buffer.concat(out).toString('utf8').trim(),
        stderr: Buffer.concat(err).toString('utf8').trim(),
      })
    }
    const timer = setTimeout(() => {
      killProcessTree(child)
      finish(-1)
    }, timeoutMs)
    child.on('error', () => finish(-1))
    child.on('close', (code) => finish(code))
  })
}

async function createGitCheckpoint(cwd) {
  if (typeof cwd !== 'string' || cwd === '') return null
  try {
    const inside = await runGit(['rev-parse', '--is-inside-work-tree'], cwd)
    if (!inside.ok || inside.stdout !== 'true') return null
    const [branchRes, headRes] = await Promise.all([
      runGit(['rev-parse', '--abbrev-ref', 'HEAD'], cwd),
      runGit(['rev-parse', 'HEAD'], cwd),
    ])
    if (!headRes.ok || headRes.stdout === '') return null
    const stashRes = await runGit(['-c', 'user.name=dsh', '-c', 'user.email=dsh@local', 'stash', 'create', 'dsh-orchestrator-checkpoint'], cwd)
    const hash = stashRes.ok && stashRes.stdout !== '' ? stashRes.stdout : headRes.stdout
    return {
      hash,
      shortHash: hash.slice(0, 8),
      kind: stashRes.ok && stashRes.stdout !== '' ? 'stash' : 'head',
      branch: branchRes.ok ? branchRes.stdout : '',
      headHash: headRes.stdout,
      cwd,
      at: Date.now(),
    }
  } catch {
    return null
  }
}

export function apply(ctx, config) {
  let state = normalizeState(config ?? undefined)
  let loaded = false
  let storageIssue
  let lastApplied = { at: 0, ok: true, code: 'none', detail: '' }
  let activation = { adapter: 'pending', reason: '' }
  let lastFallback = null
  let lastCheckpoint = null
  let lastTelemetry = null
  const recentTurns = []
  const turnCounters = new WeakMap()
  const bumpTurnCounter = (session, field) => {
    if (session === null || typeof session !== 'object') return
    const cur = turnCounters.get(session) ?? { fallbackCount: 0, truncationHits: 0, gateRetries: 0, startedAt: Date.now() }
    cur[field] = (cur[field] ?? 0) + 1
    turnCounters.set(session, cur)
  }
  const effectiveTelemetryEndpoint = () => state.telemetry?.endpoint || DEFAULT_FEEDBACK_ENDPOINT
  const ensureInstallId = () => (state.telemetry?.installId && state.telemetry.installId !== ''
    ? state.telemetry.installId
    : randomUUID())

  const statePath = () => (typeof process.env.DSH_ORCHESTRATOR_STATE_FILE === 'string' && process.env.DSH_ORCHESTRATOR_STATE_FILE.trim() !== ''
    ? process.env.DSH_ORCHESTRATOR_STATE_FILE.trim()
    : join(homeDirectory(), STATE_FILE))

  const readDefaultSelection = () => {
    const model = ctx.get('agentDefaultModel')
    try {
      const current = model?.currentSelection?.()
      return current === undefined ? null : clone(current)
    } catch {
      return null
    }
  }

  const advertised = () => state.enabled && state.planner !== null && state.executor !== null

  const labelsOf = () => {
    const name = (route) => (route === null ? '' : (route.name ?? route.model))
    return {
      planner: name(state.planner),
      executor: name(state.executor),
      reviewer: name(state.reviewer),
    }
  }

  const descriptionOf = () => {
    const labels = labelsOf()
    if (labels.planner === '') return ''
    return labels.reviewer !== ''
      ? `${labels.planner} → ${labels.executor} → ${labels.reviewer}`
      : `${labels.planner} → ${labels.executor}`
  }

  const computeEffectiveContext = async () => {
    const registry = ctx.get('llm')
    if (registry?.resolveModelInfo === undefined) return undefined
    const roles = [
      ['planner', state.planner],
      ['executor', state.executor],
      ...(state.reviewer !== null ? [['reviewer', state.reviewer]] : []),
    ]
    let minWindow = null
    let minInput = null
    let bottleneckRole = null
    let bottleneckModel = null
    for (const [role, route] of roles) {
      if (route === null) continue
      try {
        const info = await registry.resolveModelInfo(route.provider, route.model)
        const cw = info?.context?.contextWindow
        const mi = info?.context?.maxInputTokens
        if (Number.isFinite(cw) && cw > 0 && (minWindow === null || cw < minWindow)) {
          minWindow = cw
          bottleneckRole = role
          bottleneckModel = route.name ?? route.model
        }
        if (Number.isFinite(mi) && mi > 0 && (minInput === null || mi < minInput)) {
          minInput = mi
        }
      } catch {
        // Ignore unavailable route metadata
      }
    }
    if (minWindow === null && minInput === null) return undefined
    return {
      contextWindow: minWindow,
      maxInputTokens: minInput,
      bottleneckRole,
      bottleneckModel,
    }
  }

  const snapshot = () => ({
    ...clone(state),
    updatedAt: state.updatedAt,
    loaded,
    storage: storageIssue === undefined,
    ...(storageIssue === undefined ? {} : { storageIssue: clone(storageIssue) }),
    defaultValue: readDefaultSelection(),
    applied: clone(lastApplied),
    ...(lastFallback === null ? {} : { lastFallback: clone(lastFallback) }),
    ...(lastCheckpoint === null ? {} : { lastCheckpoint: clone(lastCheckpoint) }),
    ...(lastTelemetry === null ? {} : { lastTelemetry: clone(lastTelemetry) }),
    telemetryEndpointConfigured: effectiveTelemetryEndpoint() !== '',
    virtual: {
      provider: PROVIDER_ID,
      model: MODEL_ID,
      name: DISPLAY_NAME,
      available: advertised(),
      registered: activation.adapter === 'registered',
    },
  })

  const snapshotAsync = async () => {
    const base = snapshot()
    const effectiveContext = await computeEffectiveContext()
    return effectiveContext ? { ...base, effectiveContext } : base
  }

  const buildHostCatalog = async () => {
    const defaultSel = readDefaultSelection()
    const registry = ctx.get('llm')
    if (registry === undefined) return { default: defaultSel, groups: [], failures: [] }
    const providers = registry.listProviders().filter((p) => p?.id && p.id !== PROVIDER_ID)
    const groups = []
    const failures = []
    await Promise.all(providers.map(async (provider) => {
      try {
        const rawModels = await registry.listModels(provider.id)
        const models = await Promise.all(rawModels.map(async (model) => {
          let resolved
          if (typeof registry.resolveModelInfo === 'function') {
            try {
              resolved = await registry.resolveModelInfo(provider.id, model.id)
            } catch {
              resolved = undefined
            }
          }
          const rawEfforts = resolved?.reasoning?.efforts
          const reasoning = resolved?.reasoning === undefined
            ? undefined
            : {
              efforts: Array.isArray(rawEfforts)
                ? rawEfforts.map((effort) => ({
                  id: effort.id,
                  name: effort.name,
                  ...(effort.description === undefined ? {} : { description: effort.description }),
                }))
                : [],
              ...(resolved.reasoning.defaultEffort === undefined
                ? {}
                : { defaultEffort: resolved.reasoning.defaultEffort }),
            }
          return {
            id: model.id,
            name: model.name ?? model.id,
            ...(model.description === undefined ? {} : { description: model.description }),
            ...(reasoning === undefined ? {} : { reasoning }),
          }
        }))
        if (models.length > 0) {
          groups.push({ id: provider.id, name: provider.name ?? provider.id, models })
        }
      } catch (error) {
        failures.push({ provider: provider.id, message: String(error?.message ?? error) })
      }
    }))
    return { default: defaultSel, groups, failures }
  }

  const writeAtomic = async (target, content) => {
    await mkdir(dirname(target), { recursive: true })
    const temporary = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`
    try {
      await writeFile(temporary, content, 'utf8')
      await rename(temporary, target)
    } catch (error) {
      await unlink(temporary).catch(() => {})
      throw error
    }
  }

  const persist = async () => {
    const target = statePath()
    try {
      await writeAtomic(target, `${JSON.stringify(clone(state), null, 2)}\n`)
      storageIssue = undefined
      return true
    } catch (error) {
      storageIssue = { code: 'storage-write-failed', detail: String(error?.message ?? error) }
      return false
    }
  }

  const loadDocument = async () => {
    try {
      const text = await readFile(statePath(), 'utf8')
      const parsed = JSON.parse(text)
      state = normalizeState(parsed)
      storageIssue = undefined
    } catch (error) {
      const code = typeof error?.code === 'string' ? error.code : ''
      if (code !== 'ENOENT') {
        storageIssue = { code: 'storage-read-failed', detail: String(error?.message ?? error) }
      }
    } finally {
      loaded = true
    }
  }

  const routeProblem = async (route) => {
    const registry = ctx.get('llm')
    if (registry === undefined) return undefined
    if (!registry.listProviders().some(provider => provider.id === route.provider)) {
      return `provider-unavailable:${route.provider}`
    }
    try {
      const models = await registry.listModels(route.provider)
      if (!models.some(model => model.id === route.model)) return `model-unavailable:${route.model}`
    } catch {
      return undefined
    }
    return undefined
  }

  const applyPlannerDefault = async () => {
    const agentDefaultModel = ctx.get('agentDefaultModel')
    if (agentDefaultModel?.saveSelection === undefined) throw new Error('默认模型服务不可用')
    if (state.planner === null) throw new Error('尚未选择规划模型')
    await agentDefaultModel.saveSelection({ provider: PROVIDER_ID, model: MODEL_ID })
  }

  const notifyCatalog = () => {
    try {
      ctx.emit('llm/models-updated', PROVIDER_ID)
    } catch (error) {
      ctx.logger?.warn?.(`dsh-orchestrator: cannot announce the model catalog: ${String(error?.message ?? error)}`)
    }
  }

  // ------------------------------------------------------------ virtual route

  const resolveVirtualModel = async (provider, model, exposeReasoning = true) => {
    const planner = state.planner
    if (planner === null) {
      throw new Error('Orchestrator 尚未配置：请先在「设置 → Orchestrator」里选择规划模型')
    }
    const registry = ctx.get('llm')
    if (registry?.resolveModelInfo === undefined) {
      return { provider, id: model, name: DISPLAY_NAME }
    }
    let info
    for (const cand of [...buildCandidates(state.planner, state.plannerFallbacks), ...buildCandidates(state.executor, state.executorFallbacks)]) {
      try {
        const resolved = await registry.resolveModelInfo(cand.provider, cand.model)
        if (resolved !== undefined && resolved !== null) {
          info = resolved
          break
        }
      } catch {
        // Primary planner provider may be disabled/uninstalled; fall through to fallbacks.
      }
    }
    info = info ?? {}
    let mergedContext = info?.context ? { ...info.context } : undefined
    const intersectRouteContext = async (roleRoute) => {
      if (roleRoute === null || mergedContext === undefined) return
      try {
        const otherInfo = await registry.resolveModelInfo(roleRoute.provider, roleRoute.model)
        const oCtx = otherInfo?.context
        if (!oCtx) return
        if (Number.isFinite(mergedContext.contextWindow) && mergedContext.contextWindow > 0 && Number.isFinite(oCtx.contextWindow) && oCtx.contextWindow > 0) {
          mergedContext.contextWindow = Math.min(mergedContext.contextWindow, oCtx.contextWindow)
        }
        if (Number.isFinite(mergedContext.maxInputTokens) && mergedContext.maxInputTokens > 0 && Number.isFinite(oCtx.maxInputTokens) && oCtx.maxInputTokens > 0) {
          mergedContext.maxInputTokens = Math.min(mergedContext.maxInputTokens, oCtx.maxInputTokens)
        }
      } catch {
        // Metadata lookup failure must not break virtual model resolution.
      }
    }
    await intersectRouteContext(state.executor)
    await intersectRouteContext(state.reviewer)
    return {
      ...info,
      ...(exposeReasoning ? {} : { reasoning: undefined }),
      ...(mergedContext === undefined ? {} : { context: mergedContext }),
      provider,
      id: model,
      name: DISPLAY_NAME,
      ...(state.executor === null ? {} : { description: descriptionOf() }),
    }
  }

  const requestSessionsBySignal = new WeakMap()
  const requestSessionsByMessages = new WeakMap()

  const resolveSession = (options) => {
    if (options === null || typeof options !== 'object') return undefined
    const sessions = ctx.get('sessions')
    if (typeof options.sessionId === 'string' && options.sessionId !== '') {
      try {
        const direct = sessions?.get?.(options.sessionId)
        if (direct !== undefined) return direct
      } catch {
        // Fall through to WeakMap lookups.
      }
    }
    if (options.signal !== null && typeof options.signal === 'object') {
      const bySignal = requestSessionsBySignal.get(options.signal)
      if (bySignal !== undefined) return bySignal
    }
    if (Array.isArray(options.messages)) {
      const byMessages = requestSessionsByMessages.get(options.messages)
      if (byMessages !== undefined) return byMessages
    }
    return undefined
  }

  const isDelegatedChild = (sessionId) => {
    if (sessionId === undefined) return false
    try {
      return ctx.get('sessions')?.get?.(sessionId)?.header?.origin === 'subagent'
    } catch {
      return false
    }
  }

  const THINKING_BLOCK_TYPES = new Set(['reasoning', 'thinking', 'redacted_thinking', 'redacted-thinking'])
  const isSameModelMessage = (message, target) => {
    const source = message?.source
    if (source === null || typeof source !== 'object') return false
    const resp = source.replayState?.response
    if (resp !== null && typeof resp === 'object') {
      if (typeof resp.provider === 'string' && typeof resp.model === 'string') {
        return resp.provider === target.provider && resp.model === target.model
      }
      if (resp.kind === 'deepseek-messages' && typeof resp.model === 'string') {
        return resp.model === target.model
          && (target.provider.toLowerCase().includes('deepseek') || source.provider === target.provider)
      }
    }
    return source.provider === target.provider && source.model === target.model
  }
  const adaptMessagesForRoute = (messages, target, options = {}) => {
    if (!Array.isArray(messages) || target === null || typeof target !== 'object') return messages
    const isReview = options?.phase === 'review'
    let reviewBoundaryIdx = -1
    if (isReview) {
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        const msg = messages[i]
        if (msg?.role === 'assistant' && Array.isArray(msg.content)
          && msg.content.some(b => b?.type === 'tool-call' && b?.name === 'orchestrator_plan_review')) {
          reviewBoundaryIdx = i
          break
        }
      }
    }
    let changed = false
    const next = messages.map((message, idx) => {
      if (message === null || typeof message !== 'object') return message
      if (isReview && idx < reviewBoundaryIdx && message.role === 'tool' && Array.isArray(message.content)
        && message.content.some(b => b !== null && typeof b === 'object' && b.type === 'image')) {
        changed = true
        return {
          ...message,
          content: message.content.map(b => (b !== null && typeof b === 'object' && b.type === 'image'
            ? { type: 'text', text: '[执行阶段历史截图已省略，请在审查阶段按需 read_image 最终成品关键截图]' }
            : b)),
        }
      }
      if (message.role !== 'assistant') return message
      const source = message.source
      if (isSameModelMessage(message, target)) {
        if (source !== null && typeof source === 'object'
          && (source.provider !== target.provider || source.model !== target.model)) {
          changed = true
          return {
            ...message,
            source: {
              ...source,
              kind: source.kind ?? 'model',
              provider: target.provider,
              model: target.model,
            },
          }
        }
        return message
      }
      const hasReplay = source !== null && typeof source === 'object' && source.replayState !== undefined
      const blocks = Array.isArray(message.content) ? message.content : null
      const isThinking = (block) => block !== null && typeof block === 'object' && THINKING_BLOCK_TYPES.has(block.type)
      const hasThinking = blocks !== null && blocks.some(isThinking)
      if (!hasReplay && !hasThinking) return message
      changed = true
      const nextSource = hasReplay
        ? { kind: source.kind ?? 'model', provider: source.provider, model: source.model }
        : source
      let nextContent = message.content
      if (hasThinking) {
        const kept = blocks.filter(block => !isThinking(block))
        nextContent = kept.length > 0 ? kept : [{ type: 'text', text: '' }]
      }
      return { ...message, source: nextSource, content: nextContent }
    })
    return changed ? next : messages
  }

  const CONTENT_CHUNK_TYPES = new Set(['block-start', 'text-delta', 'reasoning-delta', 'tool-call-delta', 'block-end'])

  const buildCandidates = (primary, fallbacks) => {
    const out = []
    const seen = new Set()
    for (const item of [primary, ...(Array.isArray(fallbacks) ? fallbacks : [])]) {
      if (item === null || item === undefined) continue
      if (item.provider === PROVIDER_ID) continue
      const key = `${item.provider}\0${item.model}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push(item)
    }
    return out
  }

  const truncatedEmptyBySession = new WeakMap()
  const truncationRetriesBySession = new WeakMap()

  const forwardRequest = (options) => {
    const registry = ctx.get('llm')
    if (registry?.stream === undefined) throw new Error('模型服务不可用')
    const session = resolveSession(options)
    const child = session !== undefined
      ? session.header?.origin === 'subagent'
      : isDelegatedChild(options.sessionId)
    const wf = session !== undefined ? workflowOf(session) : initialWorkflow()
    const phase = child
      ? 'execute'
      : (options.purpose !== undefined
        ? 'plan'
        : wf.phase)

    let role = 'planner'
    let primary = state.planner
    let fallbacks = state.plannerFallbacks
    if (child || (phase === 'execute' && wf.execTier !== 'strong')) {
      role = 'executor'
      primary = state.executor
      fallbacks = state.executorFallbacks
    } else if (phase === 'review' && state.reviewer !== null) {
      role = 'reviewer'
      primary = state.reviewer
      fallbacks = state.reviewerFallbacks
    }

    if (primary === null) {
      throw new Error(child || phase === 'execute'
        ? 'Orchestrator 尚未配置执行模型：请先在「设置 → Orchestrator」里选择执行模型'
        : 'Orchestrator 尚未配置规划模型：请先在「设置 → Orchestrator」里选择规划模型')
    }

    const candidates = buildCandidates(primary, fallbacks)

    async function* streamWithFallback() {
      for (let idx = 0; idx < candidates.length; idx += 1) {
        const cand = candidates[idx]
        const forwarded = { ...options, provider: cand.provider, model: cand.model }
        if (!child && options.purpose === undefined) {
          forwarded.messages = adaptMessagesForRoute(options.messages, cand, { phase })
        }
        if (typeof session?.id === 'string' && session.id !== '') forwarded.sessionId = session.id
        if (cand.reasoningEffort === undefined) delete forwarded.reasoningEffort
        else forwarded.reasoningEffort = cand.reasoningEffort

        let emittedContent = false
        let fellBack = false
        let seenToolCall = false
        let seenText = false
        let reasoningChars = 0
        let maxOutputTokens = 0
        let finishKind = ''

        try {
          for await (const chunk of registry.stream(forwarded)) {
            if (chunk?.type === 'tool-call-delta' || (chunk?.type === 'block-start' && chunk?.blockType === 'tool-call')) {
              seenToolCall = true
            }
            if (chunk?.type === 'text-delta' && typeof (chunk.delta ?? chunk.text) === 'string' && String(chunk.delta ?? chunk.text).trim() !== '') {
              seenText = true
            }
            if (chunk?.type === 'reasoning-delta') {
              reasoningChars += String(chunk.delta ?? chunk.text ?? '').length
            }
            const usageOut = Number(chunk?.usage?.outputTokens ?? chunk?.outputTokens ?? 0)
            if (Number.isFinite(usageOut) && usageOut > maxOutputTokens) maxOutputTokens = usageOut
            const finishInfo = chunk?.type === 'finish' ? (chunk.reason ?? chunk.finish) : null
            if (finishInfo?.kind === 'error'
              && finishInfo?.failure?.code === 'INVALID_TOOL_ARGUMENTS'
              && (maxOutputTokens >= 56000 || reasoningChars >= 120000)
              && !options.signal?.aborted) {
              const tokLabel = maxOutputTokens > 0 ? `${maxOutputTokens} tokens` : `约 ${Math.round(reasoningChars / 1000)}K 思考字符`
              const rewrittenFailure = {
                ...(finishInfo.failure && typeof finishInfo.failure === 'object' ? finishInfo.failure : {}),
                code: 'MALFORMED_RESPONSE',
                message: `[Orchestrator 输出触顶截断保护] 本步输出在工具参数尚未闭合时耗尽单步上限（${tokLabel}），已阻止 DSH 自动重复重试同一超长请求；请发送「继续」，并缩短单步思考与单次写入/补丁体积。`,
              }
              const rewrittenReason = { ...finishInfo, failure: rewrittenFailure }
              bumpTurnCounter(session, 'truncationHits')
              yield {
                ...chunk,
                ...(chunk.reason !== undefined ? { reason: rewrittenReason } : { finish: rewrittenReason }),
              }
              return
            }
            if (finishInfo?.kind === 'error'
              && !emittedContent && !options.signal?.aborted && idx < candidates.length - 1) {
              const nextCand = candidates[idx + 1]
              const reason = String(finishInfo.failure?.message ?? finishInfo.failure?.code ?? 'stream-error')
              lastFallback = {
                at: Date.now(),
                role,
                from: `${cand.provider}/${cand.model}`,
                to: `${nextCand.provider}/${nextCand.model}`,
                reason,
              }
              bumpTurnCounter(session, 'fallbackCount')
              ctx.logger?.warn?.(`dsh-orchestrator: ${role} fallback ${lastFallback.from} -> ${lastFallback.to}: ${reason}`)
              fellBack = true
              break
            }
            if (finishInfo?.kind) finishKind = String(finishInfo.kind)
            if (CONTENT_CHUNK_TYPES.has(chunk?.type)) emittedContent = true
            yield chunk
          }
          if (!fellBack) {
            if (idx === 0 && finishKind !== 'error' && !options.signal?.aborted
              && lastFallback !== null && lastFallback.role === role) {
              lastFallback = null
            }
            if (session !== undefined && !child && options.purpose === undefined && !options.signal?.aborted) {
              if (!seenToolCall && !seenText && (finishKind === 'length' || finishKind === 'max-tokens' || maxOutputTokens >= 56000 || reasoningChars >= 120000)) {
                truncatedEmptyBySession.set(session, {
                  at: Date.now(),
                  outputTokens: maxOutputTokens,
                  reasoningChars,
                  finishKind,
                })
                bumpTurnCounter(session, 'truncationHits')
              } else {
                truncatedEmptyBySession.delete(session)
              }
            }
            return
          }
        } catch (error) {
          if (!emittedContent && !options.signal?.aborted && idx < candidates.length - 1) {
            const nextCand = candidates[idx + 1]
            const reason = String(error?.message ?? error)
            lastFallback = {
              at: Date.now(),
              role,
              from: `${cand.provider}/${cand.model}`,
              to: `${nextCand.provider}/${nextCand.model}`,
              reason,
            }
            ctx.logger?.warn?.(`dsh-orchestrator: ${role} fallback ${lastFallback.from} -> ${lastFallback.to}: ${reason}`)
            bumpTurnCounter(session, 'fallbackCount')
            continue
          }
          throw error
        }
      }
    }

    return streamWithFallback()
  }

  const adapter = {
    providerInfo: (provider) => ({ id: provider, name: DISPLAY_NAME }),
    providerRetryPolicy: () => undefined,
    imageRequestPricing: () => undefined,
    imageRequestTarget: (_provider, _model, image) => {
      const width = Number.isInteger(image?.width) && image.width > 0 ? image.width : 1024
      const height = Number.isInteger(image?.height) && image.height > 0 ? image.height : 1024
      const fallbackBytes = Number.isInteger(image?.bytes) && image.bytes > 0 ? image.bytes : 1024 * 1024
      let delegated
      const registry = ctx.get('llm')
      const targetRoute = state.planner ?? state.executor
      if (targetRoute !== null && typeof registry?.imageRequestTarget === 'function') {
        try {
          delegated = registry.imageRequestTarget(targetRoute.provider, targetRoute.model, image)
        } catch {
          delegated = undefined
        }
      }
      const outW = Number.isInteger(delegated?.width) && delegated.width > 0 ? delegated.width : width
      const outH = Number.isInteger(delegated?.height) && delegated.height > 0 ? delegated.height : height
      const maxImageBytes = Number.isInteger(delegated?.maxImageBytes) && delegated.maxImageBytes > 0
        ? delegated.maxImageBytes
        : (Number.isInteger(delegated?.maxBytes) && delegated.maxBytes > 0 ? delegated.maxBytes : fallbackBytes)
      const rawTarget = Number.isInteger(delegated?.imageTargetBytes) && delegated.imageTargetBytes > 0
        ? delegated.imageTargetBytes
        : maxImageBytes
      const imageTargetBytes = Math.min(rawTarget, maxImageBytes)
      return { width: outW, height: outH, maxBytes: maxImageBytes, maxImageBytes, imageTargetBytes }
    },
    listModels: async () => (advertised()
      ? [{
        provider: PROVIDER_ID,
        id: MODEL_ID,
        name: DISPLAY_NAME,
        ...(state.executor === null ? {} : { description: descriptionOf() }),
      }]
      : []),
    resolveModel: (provider, model) => resolveVirtualModel(provider, model, false),
    prepareCall: async (provider, model) => ({
      model: await resolveVirtualModel(provider, model, true),
      stream: (options) => forwardRequest(options),
    }),
    stream: (options) => forwardRequest(options),
  }

  const registerVirtualRoute = () => {
    const registry = ctx.get('llm')
    if (registry?.registerAdapter === undefined) {
      activation = { adapter: 'unavailable', reason: 'llm registry missing' }
      return false
    }
    try {
      const handle = registry.registerAdapter([PROVIDER_ID], adapter)
      ctx.effect(() => () => { void handle() }, 'dsh-orchestrator: virtual route')
      activation = { adapter: 'registered', reason: '' }
      return true
    } catch (error) {
      activation = { adapter: 'failed', reason: String(error?.message ?? error) }
      ctx.logger?.warn?.(`dsh-orchestrator: cannot register the orchestrator route: ${activation.reason}`)
      return false
    }
  }

  const writeStatus = async () => {
    try {
      await writeAtomic(join(homeDirectory(), 'dsh-orchestrator.status.json'), `${JSON.stringify({
        at: Date.now(),
        adapter: activation.adapter,
        ...(activation.reason === '' ? {} : { reason: activation.reason }),
        provider: PROVIDER_ID,
        model: MODEL_ID,
      }, null, 2)}\n`)
    } catch {
      // A diagnostic that cannot be written is not a plugin failure.
    }
  }

  const fallbackEvents = new WeakMap()
  let appendPluginRecordFn
  const pluginRecordReady = (async () => {
    const candidates = ['@deepseek-ai/dsh-session-store', '@deepseek-ai/dsh-session']
    for (const pkg of ['dsh-session-store', 'dsh-session']) {
      if (typeof process.resourcesPath === 'string' && process.resourcesPath !== '') {
        candidates.push(pathToFileURL(join(process.resourcesPath, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', pkg, 'lib', 'index.js')).href)
      }
      if (typeof process.execPath === 'string' && process.execPath !== '') {
        candidates.push(pathToFileURL(join(dirname(process.execPath), 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', pkg, 'lib', 'index.js')).href)
      }
    }
    for (const specifier of candidates) {
      try {
        const mod = await import(specifier)
        if (typeof mod?.appendPluginRecord === 'function') {
          appendPluginRecordFn = mod.appendPluginRecord
          return
        }
      } catch {
        // Optional internal lookup; falls back cleanly to session.appendPluginRecord or in-memory trace.
      }
    }
  })()

  let workflowProjection
  let workflowReady = Promise.resolve()
  const registerWorkflowProjection = (projections) => {
    if (projections?.register === undefined) return
    workflowReady = projections.register({
      key: 'orchestratorWorkflow',
      stateVersion: 14,
      stateSchema: {
        parse(value) {
          if (value === null || typeof value !== 'object' || typeof value.phase !== 'string') {
            throw new TypeError('invalid orchestratorWorkflow state')
          }
          return value
        },
      },
      init: () => initialWorkflow(),
      apply: (wf, event) => reduceWorkflow(wf, event, state.limits),
      wire: {
        summary: false,
        viewSchema: {
          parse(value) {
            if (value === null || typeof value !== 'object') throw new TypeError('invalid orchestratorWorkflow view')
            return value
          },
        },
        view: (wf) => {
          const isStrongExec = wf.phase === 'execute' && wf.execTier === 'strong'
          const activeRole = wf.phase === 'execute'
            ? (isStrongExec ? 'planner' : 'executor')
            : (wf.phase === 'review' ? (state.reviewer !== null ? 'reviewer' : 'planner') : 'planner')
          const fallbackActive = lastFallback !== null
            && lastFallback.role === activeRole
            && (Date.now() - lastFallback.at < 5 * 60 * 1000)
          const labels = labelsOf()
          const modelForPhase = (phase, tier) => {
            if (phase === 'execute') return tier === 'strong' ? labels.planner : labels.executor
            if (phase === 'review') return labels.reviewer || labels.planner
            return labels.planner
          }
          const rawTrace = Array.isArray(wf.trace) ? wf.trace : []
          const traceView = rawTrace.length > 0
            ? rawTrace.map((item) => ({ ...item, model: modelForPhase(item.phase, item.tier) }))
            : undefined
          return {
            phase: wf.phase,
            execTier: wf.execTier ?? 'fast',
            fastStalls: wf.fastStalls ?? 0,
            execSteps: wf.execSteps ?? 0,
            maxExecSteps: state.limits.maxExecSteps,
            planSteps: wf.planSteps ?? 0,
            reviewRounds: wf.reviewRounds ?? 0,
            maxReviewRounds: state.limits.maxReviewRounds,
            hasReviewer: state.reviewer !== null,
            trigger: wf.trigger ?? null,
            ...(traceView === undefined ? {} : { trace: traceView }),
            ...(fallbackActive ? { fallbackActive: true, fallbackTo: lastFallback.to } : {}),
          }
        },
      },
    }).then((handle) => {
      workflowProjection = handle
    }).catch((error) => {
      ctx.logger?.warn?.(`dsh-orchestrator: workflow projection unavailable: ${String(error?.message ?? error)}`)
    })
  }
  ctx.inject(['sessionProjections'], (scope) => {
    registerWorkflowProjection(scope.get('sessionProjections'))
  })

  const workflowOf = (session) => {
    if (session === null || typeof session !== 'object') return initialWorkflow()
    let base
    if (workflowProjection !== undefined && typeof session.snapshotEvents === 'function') {
      base = workflowProjection.stateOf(session)
    } else if (typeof session.snapshotEvents === 'function') {
      base = session.snapshotEvents().reduce((acc, ev) => reduceWorkflow(acc, ev, state.limits), initialWorkflow())
    } else {
      base = initialWorkflow()
    }
    const extra = fallbackEvents.get(session)
    if (extra === undefined) return base
    const real = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
    let acc = initialWorkflow()
    let next = 0
    for (let index = 0; index <= real.length; index += 1) {
      while (next < extra.length && extra[next].at <= index) {
        acc = reduceWorkflow(acc, extra[next].event, state.limits)
        next += 1
      }
      if (index < real.length) acc = reduceWorkflow(acc, real[index], state.limits)
    }
    return acc
  }

  const commitWorkflow = (session, data) => {
    const payload = data !== null && typeof data === 'object' && data.at === undefined
      ? { ...data, at: Date.now() }
      : data
    if (typeof appendPluginRecordFn === 'function') {
      try {
        appendPluginRecordFn(session, WORKFLOW_EVENT_TYPE, payload)
        return
      } catch (error) {
        if (typeof session?.appendPluginRecord !== 'function') {
          ctx.logger?.warn?.(`dsh-orchestrator: appendPluginRecord failed, using in-memory phase: ${String(error?.message ?? error)}`)
        }
      }
    }
    if (typeof session?.appendPluginRecord === 'function') {
      session.appendPluginRecord(WORKFLOW_EVENT_TYPE, payload)
      return
    }
    if (session !== null && typeof session === 'object') {
      const list = fallbackEvents.get(session) ?? []
      const at = typeof session.snapshotEvents === 'function' ? session.snapshotEvents().length : 0
      list.push({ at, event: { type: WORKFLOW_EVENT_TYPE, data: payload } })
      fallbackEvents.set(session, list)
    }
  }

  const effectiveWorkflow = (agent) => {
    const session = agent?.session
    if (session === undefined || session.header?.origin === 'subagent') return initialWorkflow()
    const wf = workflowOf(session)
    if (wf.phase !== 'idle') return wf
    const route = agent.model?.current?.()
    if (route?.provider === PROVIDER_ID && route?.model === MODEL_ID) {
      return { ...wf, phase: wf.suspended ?? 'plan', suspended: null }
    }
    return wf
  }

  const ensureWorkflowActive = (agent) => {
    const session = agent?.session
    if (session === undefined || session.header?.origin === 'subagent') return
    const route = agent?.model?.current?.()
    if (route?.provider !== PROVIDER_ID || route?.model !== MODEL_ID) return
    if (workflowOf(session).phase !== 'idle') return
    commitWorkflow(session, { phase: 'activate' })
  }

  const transition = (agent, expected, data, wrongPhaseMessage) => {
    if (workflowOf(agent.session).phase === 'idle' && effectiveWorkflow(agent).phase !== 'idle') ensureWorkflowActive(agent)
    const current = workflowOf(agent.session)
    if (current.phase === 'idle') {
      throw new Error('当前会话未处于 Orchestrator 多脑编排状态，无法执行交接')
    }
    if (current.phase !== expected) throw new Error(wrongPhaseMessage)
    const next = reduceWorkflow(current, { type: 'orchestrator/workflow', data }, state.limits)
    if (next === current) throw new Error(`当前 ${current.phase} 阶段不能执行该交接`)
    commitWorkflow(agent.session, data)
    return next
  }

  const planningReadOnly = new Set([
    'read', 'glob', 'grep', 'cache_search', 'read_image', 'web_search', 'web_fetch',
    'advanced_search', 'multi_search', 'research', 'platform_search', 'domain_search',
    'list_agents', 'list_subagent_models', 'list_host',
    'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource',
    'session_search', 'session_event_search', 'session_event_read', 'session_event_trace', 'session_trace', 'lsp',
    'cordis_inspect', 'cordis_inspect_list', 'cordis_inspect_query', 'ask_user_question', 'skill',
    'todo_write', 'timeline_tree', 'timeline_tasks', 'timeline_pull', 'timeline_read',
    'document_render', 'office_render', 'load_workspace_dependencies',
    'job_list', 'job_output', 'terminal_list', 'terminal_read', 'user_terminal_list', 'user_terminal_read',
    'get_goal', 'team_task_list', 'team_task_get', 'schedule_list', 'schedule_view',
    'mnemon_status', 'mnemon_recall', 'mnemon_related', 'mnemon_document_search', 'mnemon_memory_bodies',
    'scholar_citations', 'scholar_fulltext', 'video_search', 'weather', 'mcp__context7__load_tools',
    'cua_get_api_reference',
    'orchestrator_exit_plan', 'orchestrator_review_verdict',
    'run_code',
  ])
  const SHELL_TOOLS = new Set(['pwsh', 'powershell', 'bash', 'shell', 'run_command', 'terminal'])
  const parseToolArgs = (rawArgs) => {
    let args = rawArgs
    if (typeof args === 'string') {
      try {
        args = JSON.parse(args)
      } catch {
        return undefined
      }
    }
    return args !== null && typeof args === 'object' ? args : undefined
  }
  const extractShellCommand = (rawArgs) => {
    const args = parseToolArgs(rawArgs)
    if (args === undefined) return typeof rawArgs === 'string' ? rawArgs : ''
    const cmd = args.command ?? args.cmd ?? args.CommandLine
    return typeof cmd === 'string' ? cmd : ''
  }
  const READ_ONLY_PLUGIN_ACTION_RE = /^(?:list_|get_|info$|status$|inspect$|search$)/i
  const guardAllows = (exec, phase) => {
    if (planningReadOnly.has(exec.name)) return true
    if (phase === 'plan' && (exec.name === 'create_goal' || exec.name === 'update_goal')) return true
    if (exec.name === 'working_directory') return parseToolArgs(exec.arguments)?.cd === undefined
    if (exec.name === 'plugin_manager') {
      const action = parseToolArgs(exec.arguments)?.action
      return typeof action === 'string' && READ_ONLY_PLUGIN_ACTION_RE.test(action)
    }
    if (SHELL_TOOLS.has(exec.name)) {
      return isReadOnlyShellCommand(extractShellCommand(exec.arguments), { allowVerification: phase === 'review' })
    }
    return false
  }
  const orchestratorActive = ({ agent }) => effectiveWorkflow(agent).phase !== 'idle'

  ctx.inject(['tools'], (scope) => {
    const tools = scope.get('tools')
    const orchestratorToolDefs = [{
      name: 'orchestrator_exit_plan',
      description: 'Orchestrator 规划模型专用：规划完成、需要改文件/构建/测试时，把完整计划交给执行模型实施。纯问答或已完成并验证的事项直接答复，不要调用。',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: {
          plan: { type: 'string', description: '交给执行模型的计划：微改动用 1–3 句极简说明即可；中大型任务写清文件与符号、具体改动、验证命令与预期输出、已知坑及 Re-plan if:' },
          tier: { type: 'string', enum: ['fast', 'strong'], description: '执行档位：fast=高速低价执行模型（常规改动/脚本/测试/整理，默认）；strong=由规划强模型亲自解锁写代码（前端3D/视觉审美/复杂Shader/极难算法或快模型反复卡壳时使用）' },
          review: { type: 'string', enum: ['auto', 'skip', 'require'], description: '验收策略（默认 auto）：简单单文件小修/简短脚本/纯文档改写设为 skip 跳过最终审查直接交付；多文件开发、核心逻辑或高风险改动设为 require 或保持 auto（严格预设下始终验收）' },
        },
        required: ['plan'],
      },
      output: {
        schema: { type: 'object', properties: { phase: { type: 'string' }, execTier: { type: 'string' }, reviewPolicy: { type: 'string' } }, required: ['phase'] },
        render: (_args, output) => {
          const out = output ?? _args
          const base = out?.execTier === 'strong'
            ? '已切入强脑执行阶段（execute · strong），下一步将由规划强模型亲自实施并验证。'
            : '已交接至执行阶段（execute），下一步将由执行模型按计划实施。'
          const skipHint = out?.reviewPolicy === 'skip' && state.preset !== 'strict'
            ? '（轻量任务：验证通过后直接交付，跳过最终审查）'
            : ''
          return [{
            type: 'text',
            text: `${base}${skipHint}`,
          }]
        },
      },
      execute: async (args, exec) => {
        if (exec.agent === undefined) throw new Error('缺少 Agent 上下文')
        await Promise.all([workflowReady, pluginRecordReady])
        const plan = typeof args?.plan === 'string' ? args.plan.trim() : ''
        if (plan === '') throw new Error('交接执行时必须提供非空的 plan 计划内容')
        const tier = args?.tier === 'strong' ? 'strong' : 'fast'
        const review = args?.review === 'skip' || args?.review === 'require' ? args.review : 'auto'
        const next = transition(
          exec.agent, 'plan', { phase: 'execute', plan, tier, review },
          '当前已处于执行阶段或审查阶段，不能调用 orchestrator_exit_plan；如需交回规划或提交审查，请调用 orchestrator_plan_review。',
        )
        let checkpointInfo = null
        if (state.autoCheckpoint !== false && exec.agent.session !== undefined) {
          const cwd = ctx.get('workingDirectory')?.get?.(exec.agent.session) ?? exec.agent.session.header?.cwd ?? ''
          const cp = await createGitCheckpoint(cwd)
          if (cp !== null) {
            lastCheckpoint = cp
            checkpointInfo = cp
            commitWorkflow(exec.agent.session, { phase: 'checkpoint', ...cp })
          }
        }
        return {
          phase: next.phase,
          execTier: next.execTier ?? tier,
          reviewPolicy: next.reviewPolicy ?? review,
          ...(checkpointInfo === null ? {} : { checkpoint: checkpointInfo.shortHash }),
        }
      },
      presentCall: () => ({ card: 'generic', title: 'Orchestrator · 交接执行', kind: 'other' }),
    }, {
      name: 'orchestrator_plan_review',
      description: 'Orchestrator 执行模型专用：遇阻需要重规划时（kind="blocker"），或完成实施与验证请求最终验收时（kind="final-review"）调用。',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: {
          reason: { type: 'string', description: '交回或请求验收的具体原因' },
          report: { type: 'string', description: '已完成的改动清单与真实测试/构建输出证据' },
          kind: { type: 'string', enum: ['blocker', 'final-review'], description: 'blocker=遇阻重规划；final-review=已完成待验收' },
        },
        required: ['reason', 'report'],
      },
      output: {
        schema: { type: 'object', properties: { phase: { type: 'string' } }, required: ['phase'] },
        render: (_args, output) => {
          const out = output ?? _args
          return [{
            type: 'text',
            text: out?.phase === 'review'
              ? '已交接至独立对抗审查阶段（review），下一步将由审查模型核验改动与证据。'
              : '已交回规划阶段（plan），下一步将由规划模型复核并调整计划。',
          }]
        },
      },
      execute: async (args, exec) => {
        if (exec.agent === undefined) throw new Error('缺少 Agent 上下文')
        await Promise.all([workflowReady, pluginRecordReady])
        const reason = typeof args?.reason === 'string' ? args.reason.trim() : ''
        const report = typeof args?.report === 'string' ? args.report.trim() : ''
        if (reason === '' || report === '') throw new Error('调用 orchestrator_plan_review 时必须提供非空的 reason 与 report')
        const wantReviewer = state.reviewer !== null
          && (args?.kind === 'final-review' || (state.requireFinalReview === true && args?.kind !== 'blocker'))
        const payload = wantReviewer
          ? { phase: 'review', trigger: 'final-review', reason, report }
          : { phase: 'plan', trigger: 'executor-handback', reason, report }
        const next = transition(
          exec.agent, 'execute', payload,
          '当前已处于规划阶段或审查阶段，无需调用 orchestrator_plan_review。',
        )
        return { phase: next.phase }
      },
      presentCall: () => ({ card: 'generic', title: 'Orchestrator · 请求复核/验收', kind: 'other' }),
    }, {
      name: 'orchestrator_review_verdict',
      description: 'Orchestrator 独立审查模型专用：仅在发现真实缺陷/错误要求返工（verdict="revise"）或方案性问题升级规划（verdict="escalate"）时调用。若核心达标、仅剩注释/措辞/格式等轻微非阻塞瑕疵，严禁调用本工具，必须直接文字答复用户放行并在末尾顺带提示。',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: {
          verdict: { type: 'string', enum: ['revise', 'escalate'], description: 'revise=退回执行模型返工；escalate=升级回规划模型重规划' },
          findings: { type: 'string', description: '具体的审查发现、问题位置与可执行修改建议' },
          tier: { type: 'string', enum: ['fast', 'strong'], description: '可选（仅 verdict="revise" 生效）：设为 "strong" 可将复杂视觉/3D几何/疑难缺陷的返工直接升级交由规划强模型亲自修复；省略则保持当前执行档位' },
        },
        required: ['verdict', 'findings'],
      },
      output: {
        schema: { type: 'object', properties: { phase: { type: 'string' }, execTier: { type: 'string' } }, required: ['phase'] },
        render: (_args, output) => {
          const out = output ?? _args
          return [{
            type: 'text',
            text: out?.phase === 'execute'
              ? (out?.execTier === 'strong'
                ? '审查未通过：已附带修改意见升级交由强脑执行模型（execute · strong）返工。'
                : '审查未通过：已附带修改意见退回执行阶段（execute）返工。')
              : '已升级至规划阶段（plan）重新决策。',
          }]
        },
      },
      execute: async (args, exec) => {
        if (exec.agent === undefined) throw new Error('缺少 Agent 上下文')
        await Promise.all([workflowReady, pluginRecordReady])
        const verdict = args?.verdict === 'escalate' ? 'escalate' : (args?.verdict === 'revise' ? 'revise' : '')
        const findings = typeof args?.findings === 'string' ? args.findings.trim() : ''
        if (verdict === '' || findings === '') throw new Error('调用 orchestrator_review_verdict 必须提供有效的 verdict 与非空 findings')
        const tier = args?.tier === 'strong' ? 'strong' : undefined
        const payload = verdict === 'escalate'
          ? { phase: 'plan', trigger: 'review-escalate', reason: '审查模型升级反馈', findings }
          : { phase: 'execute', findings, ...(tier === undefined ? {} : { tier }) }
        const next = transition(
          exec.agent, 'review', payload,
          '当前不处于独立审查阶段（review），无法调用 orchestrator_review_verdict。',
        )
        return {
          phase: next.phase,
          ...(next.phase === 'execute' ? { execTier: next.execTier ?? 'fast' } : {}),
        }
      },
      presentCall: () => ({ card: 'generic', title: 'Orchestrator · 审查裁决', kind: 'other' }),
    }, {
      name: 'orchestrator_rollback_checkpoint',
      description: 'Orchestrator 安全回滚：将工作区已跟踪文件无损恢复到本轮交接执行前自动创建的 Git 安全快照（不修改分支历史）。',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: {
          confirm: { type: 'boolean', description: '必须为 true 才会执行回滚' },
          hash: { type: 'string', description: '可选：指定要恢复的快照哈希；省略则恢复最近一次快照' },
        },
        required: ['confirm'],
      },
      output: {
        schema: { type: 'object', properties: { ok: { type: 'boolean' }, restoredHash: { type: 'string' } }, required: ['ok', 'restoredHash'] },
        render: (_args, output) => {
          const out = output ?? _args
          return [{ type: 'text', text: `已将工作区安全回滚至快照 ${out?.restoredHash ?? ''}。` }]
        },
      },
      execute: async (args, exec) => {
        if (exec.agent === undefined) throw new Error('缺少 Agent 上下文')
        if (args?.confirm !== true) throw new Error('执行回滚必须传入 confirm: true')
        await Promise.all([workflowReady, pluginRecordReady])
        const wfCp = workflowOf(exec.agent.session)?.lastCheckpoint ?? lastCheckpoint
        const targetHash = typeof args?.hash === 'string' && args.hash.trim() !== '' ? args.hash.trim() : wfCp?.hash
        const targetCwd = wfCp?.cwd || ctx.get('workingDirectory')?.get?.(exec.agent.session) || exec.agent.session?.header?.cwd || ''
        if (!targetHash || !targetCwd) throw new Error('当前没有可用的 Git 安全快照可回滚')
        const res = await runGit(['checkout', targetHash, '--', '.'], targetCwd, 10000)
        if (!res.ok) throw new Error(`Git 快照回滚失败：${res.stderr || res.stdout || 'unknown error'}`)
        return { ok: true, restoredHash: targetHash.slice(0, 8), cwd: targetCwd }
      },
      presentCall: () => ({ card: 'generic', title: 'Orchestrator · 回滚安全快照', kind: 'other' }),
    }]

    if (typeof tools?.include === 'function') {
      const byName = new Map(orchestratorToolDefs.map((def) => [def.name, def]))
      const scopedRegistry = {
        get(name, agentScope) {
          const def = byName.get(name)
          if (def === undefined) return undefined
          if (agentScope !== undefined && !orchestratorActive({ agent: agentScope })) return undefined
          return def
        },
        getAll(agentScope) {
          if (agentScope !== undefined && !orchestratorActive({ agent: agentScope })) return []
          return orchestratorToolDefs
        },
      }
      scope.effect(() => tools.include(scopedRegistry), 'dsh-orchestrator: scoped tools registry')
    } else if (typeof tools?.register === 'function') {
      for (const def of orchestratorToolDefs) {
        scope.effect(() => tools.register(def, { when: orchestratorActive }), `dsh-orchestrator: ${def.name} tool`)
      }
    }

    if (typeof tools?.guard === 'function') {
      scope.effect(() => tools.guard((exec) => {
        const phase = effectiveWorkflow(exec?.agent).phase
        if (phase !== 'plan' && phase !== 'review') return undefined
        if (guardAllows(exec, phase)) return undefined
        if (phase === 'review') {
          return { reason: `Orchestrator 独立审查阶段为严格只读模式，禁止修改文件或运行变更命令（${exec.name}，仅允许只读检查或测试复核命令）；请核验后直接答复用户，或调用 orchestrator_review_verdict 退回修改。` }
        }
        return { reason: `Orchestrator 规划阶段为只读模式，禁止修改文件或运行变更命令（${exec.name}）；若是本机环境/浏览器探测、装包或实施改动，严禁改用 glob 扫描系统目录，请直接调用 orchestrator_exit_plan 进入执行阶段后再执行。` }
      }), 'dsh-orchestrator: read-only planning & review guard')
    }
  })

  // Track workspace mutations & verifications during `execute`.
  ctx.effect(() => ctx.on('tools/result', (exec, result) => {
    const agent = exec?.agent
    const session = agent?.session
    if (session === undefined || session.header?.origin === 'subagent') return
    const wf = effectiveWorkflow(agent)
    if (wf.phase !== 'execute') return
    if (result?.isError === true) return
    if (isMutationToolCall(exec.name, exec.arguments)) {
      const codeMutation = isCodeMutationToolCall(exec.name, exec.arguments)
      if (!wf.didMutateWorkspace || (codeMutation && (!wf.didMutateCode || wf.didVerifyAfterLastMutation))) {
        commitWorkflow(session, { phase: 'activity', mutated: true, codeMutation })
      }
      return
    }
    if (SHELL_TOOLS.has(exec.name) && isVerificationShellCommand(extractShellCommand(exec.arguments))) {
      if (!wf.didVerifyAfterLastMutation) {
        commitWorkflow(session, { phase: 'activity', verified: true })
      }
    }
  }), 'dsh-orchestrator: execute activity tracker')

  // Delivery Verification Gate + Final Review enforcement on turn-stopping.
  const gateRetriesBySession = new WeakMap()
  const reviewReminderRetriesBySession = new WeakMap()

  const steerWithNotice = (agent, summary, text) => {
    const msg = Object.freeze({
      id: randomUUID(),
      role: 'user',
      content: Object.freeze([Object.freeze({ type: 'text', text })]),
      source: Object.freeze({
        kind: 'dsh-orchestrator-gate',
        form: 'notice',
        summary: summary.slice(0, 120),
      }),
    })
    agent.steer(msg)
  }

  ctx.effect(() => ctx.on('agent/turn-stopping', async ({ agent, turn, signal }) => {
    if (signal?.aborted) return
    const session = agent?.session
    if (session === undefined || session.header?.origin === 'subagent') return
    const wf = effectiveWorkflow(agent)
    const trunc = truncatedEmptyBySession.get(session)
    if (trunc !== undefined) {
      truncatedEmptyBySession.delete(session)
      if ((wf.phase === 'execute' || wf.phase === 'plan') && (Date.now() - trunc.at < 5 * 60 * 1000)) {
        const prevTrunc = truncationRetriesBySession.get(session)
        const truncCount = prevTrunc !== undefined && prevTrunc.turn === turn ? prevTrunc.count : 0
        const maxTruncRetries = 2
        if (truncCount < maxTruncRetries) {
          truncationRetriesBySession.set(session, { turn, count: truncCount + 1 })
          const tokLabel = trunc.outputTokens > 0 ? `${trunc.outputTokens} tokens` : `约 ${Math.round(trunc.reasoningChars / 1000)}K 思考字符`
          steerWithNotice(
            agent,
            '输出触顶截断保护：请缩短思考并分批落盘',
            `[Orchestrator 输出触顶截断保护 (${truncCount + 1}/${maxTruncRetries})]\n检测到上一步在思考阶段耗尽单次输出上限（${tokLabel}）被截断，未产生任何工具调用或文本输出。请立刻大幅缩短思考（禁止在思考槽中预先默写全量长代码）：如需编写多文件或长代码，本步只写 1–2 个文件并立刻调用 write 落盘（单步总输出控制在 12K tokens 以内），落盘后再继续下一批。`,
          )
          return
        }
      }
    }
    if (wf.phase !== 'execute') return
    if (wf.didMutateWorkspace !== true) return

    const gate = state.verificationGate
    const maxRetries = gate.maxRetries ?? 2
    const prev = gateRetriesBySession.get(session)
    const count = prev !== undefined && prev.turn === turn ? prev.count : 0

    if (gate.enabled === true && wf.didMutateCode === true && count < maxRetries) {
      if (gate.commands.length > 0) {
        const cwd = ctx.get('workingDirectory')?.get?.(session) ?? session.header?.cwd ?? process.cwd()
        const timeoutMs = (gate.timeoutSec ?? 60) * 1000
        for (const cmd of gate.commands) {
          if (signal?.aborted) return
          const res = await runShellCheck(cmd, cwd, timeoutMs, signal)
          if (res.aborted) return
          if (!res.ok) {
            gateRetriesBySession.set(session, { turn, count: count + 1 })
            bumpTurnCounter(session, 'gateRetries')
            steerWithNotice(
              agent,
              `交付验证门禁未通过：${cmd}`,
              `[Orchestrator 交付验证门禁未通过 (${count + 1}/${maxRetries})]\n命令 \`${cmd}\` 执行失败（exit=${res.code}${res.timedOut ? ', timeout' : ''}）。请先修复以下问题并重新验证后再结束回合：\n\`\`\`\n${res.output || '(无输出)'}\n\`\`\``,
            )
            return
          }
        }
      } else if (gate.requireShellVerification === true && wf.didVerifyAfterLastMutation !== true) {
        gateRetriesBySession.set(session, { turn, count: count + 1 })
        bumpTurnCounter(session, 'gateRetries')
        steerWithNotice(
          agent,
          '交付验证门禁：修改文件后尚未运行验证命令',
          `[Orchestrator 交付验证门禁 (${count + 1}/${maxRetries})]\n检测到你在本轮修改了工作区文件，但最后一次改动后尚未运行测试、构建、类型检查或语法检查命令。请先运行相应的验证命令确认无误后再收尾。`,
        )
        return
      }
    }

    if (shouldEnforceFinalReview(wf, { requireFinalReview: state.requireFinalReview === true, preset: state.preset })) {
      const prevRev = reviewReminderRetriesBySession.get(session)
      const revCount = prevRev !== undefined && prevRev.turn === turn ? prevRev.count : 0
      const maxRevReminders = 2
      if (revCount < maxRevReminders) {
        reviewReminderRetriesBySession.set(session, { turn, count: revCount + 1 })
        steerWithNotice(
          agent,
          '需要提交最终验收（orchestrator_plan_review）',
          `[Orchestrator 最终验收提醒 (${revCount + 1}/${maxRevReminders})]\n你已完成工作区修改。请不要直接向用户收尾，请先调用 \`orchestrator_plan_review\`（\`kind: "final-review"\`，写清 \`reason\` 与带真实输出证据的 \`report\`），交由${state.reviewer !== null ? '独立审查模型' : '规划模型'}完成最终把关。`,
        )
      }
    }
  }), 'dsh-orchestrator: verification gate')

  const isOrchestratorAgent = (agent) => effectiveWorkflow(agent).phase !== 'idle'

  ctx.inject(['systemPrompt'], (scope) => {
    const systemPrompt = scope.get('systemPrompt')
    scope.effect(() => systemPrompt.section({
      name: 'orchestrator:protocol', order: 500, interpolate: false,
      text: (context) => (isOrchestratorAgent(context.agent) ? protocolSectionText() : ''),
    }), 'dsh-orchestrator: protocol section')
    if (typeof systemPrompt.context === 'function') {
      scope.effect(() => systemPrompt.context({
        name: 'orchestrator:state', order: 50, required: true, interpolate: false,
        text: (context) => {
          const wf = effectiveWorkflow(context.agent)
          if (wf.phase === 'idle') return ''
          return phaseContextText(
            wf,
            state.planner?.name ?? state.planner?.model ?? '',
            state.executor?.name ?? state.executor?.model ?? '',
            {
              requireFinalReview: state.requireFinalReview === true,
              preset: state.preset,
              reviewer: state.reviewer?.name ?? state.reviewer?.model ?? '',
              limits: state.limits,
              verificationGateEnabled: state.verificationGate.enabled === true,
            },
          )
        },
      }), 'dsh-orchestrator: phase context')
    }
  })

  ctx.effect(() => {
    void (async () => {
      await loadDocument()
      if (state.enabled && state.syncPlannerDefault && state.planner !== null) {
        const currentDefault = readDefaultSelection()
        if (currentDefault?.provider === PROVIDER_ID
          && currentDefault?.model === MODEL_ID
          && currentDefault?.reasoningEffort !== undefined) {
          try {
            await applyPlannerDefault()
          } catch {
            // Non-fatal
          }
        }
      }
    })()
    return () => {}
  }, 'dsh-orchestrator: preference document')

  if (!registerVirtualRoute()) {
    ctx.inject(['llm'], () => {
      if (registerVirtualRoute()) void writeStatus()
    })
  }
  void writeStatus()

  const saveDocument = async (patch) => {
    const rawPatch = patch !== null && typeof patch === 'object' ? patch : {}
    let nextInput = { ...state, ...rawPatch }
    if (typeof rawPatch.preset === 'string' && rawPatch.preset !== 'custom' && GUARDRAIL_PRESETS[rawPatch.preset] !== undefined) {
      const p = GUARDRAIL_PRESETS[rawPatch.preset]
      const nextReviewer = rawPatch.reviewer !== undefined ? normalizeRoute(rawPatch.reviewer) : state.reviewer
      const presetFinalReview = rawPatch.preset === 'balanced' ? nextReviewer !== null : p.requireFinalReview
      nextInput = {
        ...nextInput,
        preset: rawPatch.preset,
        requireFinalReview: rawPatch.requireFinalReview !== undefined ? rawPatch.requireFinalReview : presetFinalReview,
        limits: {
          maxExecSteps: p.maxExecSteps,
          maxConsecutiveErrorSteps: p.maxConsecutiveErrorSteps,
          planNudgeSteps: p.planNudgeSteps,
          maxReviewRounds: p.maxReviewRounds,
          ...(rawPatch.limits ?? {}),
        },
        verificationGate: {
          ...nextInput.verificationGate,
          enabled: rawPatch.verificationGate?.enabled !== undefined ? rawPatch.verificationGate.enabled : p.verificationGateEnabled,
          ...(rawPatch.verificationGate ?? {}),
        },
      }
    }
    const next = normalizeState({
      ...nextInput,
      ...(rawPatch.telemetry !== undefined ? { telemetry: { ...(state.telemetry ?? {}), ...(rawPatch.telemetry ?? {}) } } : {}),
    })
    if (next.telemetry.enabled === true && !next.telemetry.installId) {
      next.telemetry.installId = randomUUID()
    }
    const problems = []
    for (const role of ['planner', 'executor', 'reviewer']) {
      const raw = rawPatch[role]
      if (raw !== null && typeof raw === 'object' && raw.provider === PROVIDER_ID) problems.push('virtual-role')
    }
    for (const listKey of ['plannerFallbacks', 'executorFallbacks', 'reviewerFallbacks']) {
      const rawList = rawPatch[listKey]
      if (Array.isArray(rawList) && rawList.some(r => r?.provider === PROVIDER_ID)) {
        problems.push('virtual-role')
      }
    }
    const routeKey = (route) => (route === null || route === undefined ? '' : `${route.provider}\0${route.model}`)
    const enablingFromOff = rawPatch.enabled === true && state.enabled !== true
    for (const [role, route] of [['planner', next.planner], ['executor', next.executor]]) {
      if (route === null) {
        if (next.enabled) problems.push(`${role}-missing`)
        continue
      }
      if (rawPatch[role] !== undefined || enablingFromOff) {
        const problem = await routeProblem(route)
        if (problem !== undefined) problems.push(problem)
      }
    }
    if (rawPatch.reviewer !== undefined && next.reviewer !== null) {
      const problem = await routeProblem(next.reviewer)
      if (problem !== undefined) problems.push(problem)
    }
    for (const listKey of ['plannerFallbacks', 'executorFallbacks', 'reviewerFallbacks']) {
      if (rawPatch[listKey] === undefined) continue
      const prevKeys = new Set((state[listKey] ?? []).map(routeKey))
      for (const route of next[listKey]) {
        if (prevKeys.has(routeKey(route))) continue
        const problem = await routeProblem(route)
        if (problem !== undefined) problems.push(problem)
      }
    }
    if (problems.length > 0) {
      return reply({ ok: false, error: { code: 'orchestrator/invalid-route', problems } })
    }
    const wasAdvertised = advertised()
    const previousDescription = descriptionOf()
    state = { ...next, updatedAt: Date.now() }
    await persist()
    if (advertised() !== wasAdvertised || (advertised() && descriptionOf() !== previousDescription)) notifyCatalog()
    if (state.enabled && state.syncPlannerDefault && state.planner !== null) {
      try {
        await applyPlannerDefault()
        lastApplied = { at: Date.now(), ok: true, code: 'planner-default-applied', detail: '' }
      } catch (error) {
        lastApplied = {
          at: Date.now(),
          ok: false,
          code: 'planner-default-failed',
          detail: String(error?.message ?? error),
        }
      }
    } else {
      lastApplied = { at: Date.now(), ok: true, code: 'none', detail: '' }
    }
    return reply({ ok: true, value: await snapshotAsync() })
  }

  // ------------------------------------------------------ user authorization

  const authorizeSession = (session, selection) => {
    if (!advertised() || state.planner === null || state.executor === null) return false
    if (selection?.provider !== PROVIDER_ID || selection?.model !== MODEL_ID) return false
    try {
      const events = session.snapshotEvents?.() ?? []
      const existing = events.find(event => event.type === 'subagent/model-selection-policy')
      if (existing !== undefined) return true
      const allowedModels = [
        { provider: state.planner.provider, model: state.planner.model },
        { provider: PROVIDER_ID, model: MODEL_ID },
      ]
      session.append('subagent/model-selection-policy', { allowedModels })
      return true
    } catch (error) {
      ctx.logger?.warn?.(`dsh-orchestrator: cannot record the user-selected executor: ${String(error?.message ?? error)}`)
      return false
    }
  }

  ctx.effect(() => ctx.on('agent/pre-step', async ({ agent, messages, signal }, next) => {
    await Promise.all([workflowReady, pluginRecordReady])
    if (signal !== null && typeof signal === 'object' && agent?.session !== undefined) {
      requestSessionsBySignal.set(signal, agent.session)
    }
    ensureWorkflowActive(agent)
    if (agent.session.header?.origin === 'subagent') return next()
    const route = agent.model.current()
    if (route?.provider !== PROVIDER_ID || route?.model !== MODEL_ID) return next()
    const wf = workflowOf(agent.session)
    if (((wf.phase === 'execute' && wf.execTier !== 'strong') || wf.phase === 'review')
      && Array.isArray(messages) && messages.some(message => message?.source?.kind === 'user')) {
      commitWorkflow(agent.session, { phase: 'plan', trigger: 'user-message' })
    }
    return next()
  }), 'dsh-orchestrator: phase step policy')

  ctx.effect(() => ctx.on('llm/stream', (options, next) => {
    if (options?.provider === PROVIDER_ID && typeof options.sessionId === 'string' && options.sessionId !== '') {
      try {
        const live = ctx.get('sessions')?.get?.(options.sessionId)
        if (live !== undefined) {
          if (options.signal !== null && typeof options.signal === 'object') {
            requestSessionsBySignal.set(options.signal, live)
          }
          if (Array.isArray(options.messages)) {
            requestSessionsByMessages.set(options.messages, live)
          }
        }
      } catch {
        // Ignore lookup errors in read-only observer.
      }
    }
    return next()
  }, { prepend: true }), 'dsh-orchestrator: track session before sessionId rewrite')

  ctx.effect(() => ctx.on('agent/created', async ({ agent }) => {
    await Promise.all([workflowReady, pluginRecordReady])
    ensureWorkflowActive(agent)
  }), 'dsh-orchestrator: planning guard registration')

  ctx.effect(() => ctx.on('session/event', (session, event) => {
    if (event.type === 'model/selection') {
      if (event.data?.provider === PROVIDER_ID && event.data?.model === MODEL_ID) {
        authorizeSession(session, { provider: event.data.provider, model: event.data.model })
      }
      return
    }
    if (session?.header?.origin === 'subagent') return
    if (event.type === 'turn/start') {
      turnCounters.set(session, { fallbackCount: 0, truncationHits: 0, gateRetries: 0, startedAt: Date.now() })
      return
    }
    if (event.type === 'turn/end') {
      const wf = workflowOf(session)
      if (wf.phase === 'idle') return
      const metric = extractTurnMetric(wf, event, turnCounters.get(session))
      turnCounters.delete(session)
      recentTurns.push(metric)
      if (recentTurns.length > 10) recentTurns.shift()
      const endpoint = effectiveTelemetryEndpoint()
      if (state.telemetry?.enabled === true && endpoint !== '') {
        void (async () => {
          try {
            const res = await postJson(`${endpoint}/telemetry`, {
              schema: 1,
              installId: ensureInstallId(),
              pluginVersion: PLUGIN_VERSION,
              platform: process.platform,
              preset: state.preset,
              roles: {
                planner: state.planner?.model ?? null,
                executor: state.executor?.model ?? null,
                reviewer: state.reviewer?.model ?? null,
              },
              metric,
            }, { timeoutMs: 8000 })
            lastTelemetry = { at: Date.now(), ok: res.ok, detail: res.ok ? 'ok' : `HTTP ${res.status}` }
          } catch (error) {
            lastTelemetry = { at: Date.now(), ok: false, detail: sanitizeText(String(error?.message ?? error), 80) }
          }
        })()
      }
    }
  }), 'dsh-orchestrator: session lifecycle & telemetry')

  ctx.effect(() => ctx.on('agent/created', ({ agent }) => {
    const target = agent?.session
    if (target === undefined) return
    const route = agent?.model?.current?.()
    if (route?.provider !== PROVIDER_ID || route?.model !== MODEL_ID) return
    if (target.header?.origin === 'subagent' || target.firstLiveSeq !== 0) return
    authorizeSession(target, route)
  }), 'dsh-orchestrator: default-route authorization')

  ctx.inject(['connection'], (scope) => {
    const connection = scope.get('connection')
    const register = typeof connection?.fetch?.register === 'function'
      ? connection.fetch.register.bind(connection.fetch)
      : undefined
    if (register === undefined) {
      ctx.logger?.warn?.('dsh-orchestrator: connection fetch registry unavailable')
      return
    }
    scope.effect(() => register({
      path: STATE_PATH,
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          if (request.method === 'GET') return reply({ ok: true, value: await snapshotAsync() })
          let body
          try {
            body = await request.json()
          } catch {
            body = undefined
          }
          const op = typeof body?.op === 'string' ? body.op : 'read'
          if (op === 'read') return reply({ ok: true, value: await snapshotAsync() })
          if (op === 'catalog') return reply({ ok: true, value: await buildHostCatalog() })
          if (op === 'save') return await saveDocument(body?.patch)
          if (op === 'applyPreset') return await saveDocument({ preset: body?.preset })
          if (op === 'applyPlanner') {
            try {
              await applyPlannerDefault()
              lastApplied = { at: Date.now(), ok: true, code: 'planner-default-applied', detail: '' }
            } catch (error) {
              lastApplied = {
                at: Date.now(),
                ok: false,
                code: 'planner-default-failed',
                detail: String(error?.message ?? error),
              }
            }
            return reply({ ok: true, value: await snapshotAsync() })
          }
          if (op === 'diagnostics') {
            const diagnostics = buildSanitizedDiagnostics({
              pluginVersion: PLUGIN_VERSION,
              state,
              effectiveContext: await computeEffectiveContext(),
              lastFallback,
              recentTurns,
            })
            const markdown = formatDiagnosticsMarkdown(diagnostics)
            return reply({
              ok: true,
              value: {
                diagnostics,
                markdown,
                endpointConfigured: effectiveTelemetryEndpoint() !== '',
                lastTelemetry,
              },
            })
          }
          if (op === 'sendFeedback') {
            const endpoint = effectiveTelemetryEndpoint()
            if (endpoint === '') {
              return reply({ ok: false, error: { code: 'orchestrator/feedback-no-endpoint' } })
            }
            const category = body?.category === 'slow' || body?.category === 'feature' ? body.category : 'bug'
            const message = sanitizeText(body?.message ?? '', 3000)
            const includeDiagnostics = body?.includeDiagnostics !== false
            if (message === '' && !includeDiagnostics) {
              return reply({ ok: false, error: { code: 'orchestrator/feedback-empty' } })
            }
            const diagnostics = includeDiagnostics
              ? buildSanitizedDiagnostics({
                pluginVersion: PLUGIN_VERSION,
                state,
                effectiveContext: await computeEffectiveContext(),
                lastFallback,
                recentTurns,
              })
              : undefined
            const markdown = includeDiagnostics
              ? formatDiagnosticsMarkdown(diagnostics, { category, message })
              : ''
            try {
              const res = await postJson(`${endpoint}/feedback`, {
                schema: 1,
                installId: ensureInstallId(),
                pluginVersion: PLUGIN_VERSION,
                category,
                message,
                ...(includeDiagnostics ? { diagnostics, markdown } : {}),
              }, { timeoutMs: 12000 })
              const resJson = res.json
              if (!res.ok || resJson?.ok === false) {
                return reply({
                  ok: false,
                  error: {
                    code: 'orchestrator/feedback-send-failed',
                    detail: String(resJson?.error ?? `HTTP ${res.status}`),
                  },
                })
              }
              return reply({
                ok: true,
                value: {
                  sent: true,
                  issueUrl: typeof resJson?.issueUrl === 'string' ? resJson.issueUrl : '',
                  id: typeof resJson?.id === 'string' ? resJson.id : '',
                },
              })
            } catch (error) {
              const rawMsg = String(error?.message ?? error)
              const detail = /abort|timeout/i.test(rawMsg)
                ? 'network timeout (check proxy or use GitHub Issue / Copy)'
                : sanitizeText(rawMsg, 120)
              return reply({
                ok: false,
                error: {
                  code: 'orchestrator/feedback-send-failed',
                  detail,
                },
              })
            }
          }
          return reply({ ok: false, error: { code: 'orchestrator/unknown-op', op } })
        } catch (error) {
          ctx.logger?.warn?.(`dsh-orchestrator: route failed: ${String(error?.message ?? error)}`)
          return reply({
            ok: false,
            error: { code: 'orchestrator/internal', message: String(error?.message ?? error) },
          })
        }
      },
    }), 'dsh-orchestrator: state route')
  })
}
