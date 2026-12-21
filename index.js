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
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  DEFAULT_LIMITS,
  detectMatchingPreset,
  GUARDRAIL_PRESETS,
  initialWorkflow,
  isApprovalAffirmative,
  isCodeMutationToolCall,
  isMutationToolCall,
  isReadOnlyShellCommand,
  isVerificationShellCommand,
  normalizeLimits,
  phaseContextText,
  protocolSectionText,
  reduceWorkflow,
  shouldEnforceFinalReview,
  strongEffectiveCapOf,
  strongHardCapOf,
  WORKFLOW_EVENT_TYPE,
} from './workflow.js'
import {
  classifyStreamFailure,
  createRouteHealthTracker,
  routeIdOf,
} from './router.js'
import {
  collectReviewGroundTruth,
  createDoomLoopTracker,
  maskOldObservations,
  resolveGitRepoRoot,
} from './context.js'
import {
  buildSanitizedDiagnostics,
  DEFAULT_FEEDBACK_ENDPOINT,
  extractTurnMetric,
  formatDiagnosticsMarkdown,
  formatHistoryBenchmarkMarkdown,
  normalizeTelemetryConfig,
  postJson,
  probeRelay,
  sanitizeText,
} from './telemetry.js'

const PLUGIN_VERSION = (() => {
  try {
    return String(JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))?.version ?? '3.0.0')
  } catch {
    return '3.0.0'
  }
})()

const STATE_PATH = '/api/dsh-orchestrator/state'
const PROVIDER_ID = 'orchestrator'
const MODEL_ID = 'dual-brain'
const DISPLAY_NAME = 'Orchestrator'
const STATE_FILE = 'dsh-orchestrator.json'
const HISTORY_FILE = 'dsh-tribrain.history.json'
const CHECKPOINTS_FILE = 'dsh-tribrain.checkpoints.json'
const MAX_HISTORY_TURNS = 30
const MAX_PROFILES = 6
const MAX_CHECKPOINTS = 5
const VALID_PRESETS = new Set(['agile', 'balanced', 'strict', 'autonomous', 'custom'])
const VALID_PLAN_APPROVAL = new Set(['off', 'major', 'always'])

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

function prunePrimaryFromFallbacks(primary, list) {
  if (primary === null || !Array.isArray(list) || list.length === 0) return list
  const primaryKey = `${primary.provider}\0${primary.model}`
  return list.filter((item) => `${item.provider}\0${item.model}` !== primaryKey)
}

function normalizeProfiles(raw) {
  if (!Array.isArray(raw)) return []
  const seen = new Set()
  const out = []
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue
    const id = typeof item.id === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(item.id.trim())
      ? item.id.trim()
      : ''
    const name = typeof item.name === 'string' ? item.name.trim().slice(0, 40) : ''
    if (id === '' || name === '' || seen.has(id)) continue
    seen.add(id)
    const planner = normalizeRoute(item.planner ?? null)
    const executor = normalizeRoute(item.executor ?? null)
    const reviewer = normalizeRoute(item.reviewer ?? null)
    out.push({
      id,
      name,
      planner,
      executor,
      reviewer,
      plannerFallbacks: prunePrimaryFromFallbacks(planner, normalizeRouteList(item.plannerFallbacks)),
      executorFallbacks: prunePrimaryFromFallbacks(executor, normalizeRouteList(item.executorFallbacks)),
      reviewerFallbacks: prunePrimaryFromFallbacks(reviewer, normalizeRouteList(item.reviewerFallbacks)),
      preset: typeof item.preset === 'string' && VALID_PRESETS.has(item.preset) ? item.preset : 'balanced',
      requireFinalReview: item.requireFinalReview === true,
      cleanReviewLens: item.cleanReviewLens === true,
      observationMasking: item.observationMasking === true,
      allowStrongFallback: item.allowStrongFallback === true,
      planApproval: VALID_PLAN_APPROVAL.has(item.planApproval) ? item.planApproval : 'off',
    })
    if (out.length >= MAX_PROFILES) break
  }
  return out
}

function normalizeState(value) {
  const source = value !== null && typeof value === 'object' ? value : {}
  const preset = typeof source.preset === 'string' && VALID_PRESETS.has(source.preset)
    ? source.preset
    : 'balanced'
  const planner = normalizeRoute(source.planner ?? null)
  const executor = normalizeRoute(source.executor ?? null)
  const reviewer = normalizeRoute(source.reviewer ?? null)
  const profiles = normalizeProfiles(source.profiles)
  const rawActiveId = typeof source.activeProfileId === 'string' ? source.activeProfileId.trim() : ''
  const activeProfileId = profiles.some(p => p.id === rawActiveId) ? rawActiveId : ''
  return {
    enabled: source.enabled === true,
    syncPlannerDefault: source.syncPlannerDefault !== false,
    requireFinalReview: source.requireFinalReview === true,
    planner,
    executor,
    reviewer,
    plannerFallbacks: prunePrimaryFromFallbacks(planner, normalizeRouteList(source.plannerFallbacks)),
    executorFallbacks: prunePrimaryFromFallbacks(executor, normalizeRouteList(source.executorFallbacks)),
    reviewerFallbacks: prunePrimaryFromFallbacks(reviewer, normalizeRouteList(source.reviewerFallbacks)),
    preset,
    limits: normalizeLimits(source.limits),
    verificationGate: normalizeVerificationGate(source.verificationGate),
    autoCheckpoint: source.autoCheckpoint !== false,
    observationMasking: source.observationMasking === true,
    doomLoopShield: source.doomLoopShield !== false,
    cleanReviewLens: source.cleanReviewLens === true,
    allowStrongFallback: source.allowStrongFallback === true,
    planApproval: VALID_PLAN_APPROVAL.has(source.planApproval) ? source.planApproval : 'off',
    allowProjectConfig: source.allowProjectConfig !== false,
    profiles,
    activeProfileId,
    telemetry: normalizeTelemetryConfig(source.telemetry),
    updatedAt: Number.isFinite(source.updatedAt) ? Number(source.updatedAt) : 0,
  }
}

function extractMutationPathsSimple(args) {
  let parsed = args
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed) } catch { return [] }
  }
  if (!parsed || typeof parsed !== 'object') return []
  const seen = new Set()
  const add = (raw) => {
    if (typeof raw !== 'string') return
    const cleaned = raw.trim().replace(/^['"]|['"]$/g, '')
    if (cleaned && cleaned !== '/dev/null') seen.add(cleaned)
  }
  for (const k of ['path', 'file_path', 'filePath', 'target_file', 'TargetFile', 'filename', 'file']) {
    add(parsed[k])
  }
  for (const k of ['patch', 'input', 'diff']) {
    const body = parsed[k]
    if (typeof body !== 'string' || !body) continue
    for (const m of body.matchAll(/^\*\*\* (?:Add|Update|Delete) File:\s*(.+)$/gm)) add(m[1])
    for (const m of body.matchAll(/^\+\+\+\s+(?:b\/)?([^\t\r\n]+)/gm)) add(m[1])
  }
  return [...seen]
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

function extractHintPathsFromText(text) {
  if (typeof text !== 'string' || text === '') return []
  const seen = new Set()
  for (const m of text.matchAll(/`([a-zA-Z0-9._-]+)[/\\][^`\r\n]*`/g)) {
    const seg = m[1].trim()
    if (seg && seg !== '.' && seg !== '..') seen.add(seg)
    if (seen.size >= 8) break
  }
  for (const m of text.matchAll(/`([a-zA-Z0-9._-]+)[/\\]`/g)) {
    const seg = m[1].trim()
    if (seg && seg !== '.' && seg !== '..') seen.add(seg)
    if (seen.size >= 8) break
  }
  return [...seen]
}

async function createGitCheckpoint(cwd, hintPaths = []) {
  if (typeof cwd !== 'string' || cwd === '') return null
  try {
    const gitRoot = await resolveGitRepoRoot(runGit, cwd, hintPaths)
    if (!gitRoot) return null
    const [branchRes, headRes] = await Promise.all([
      runGit(['rev-parse', '--abbrev-ref', 'HEAD'], gitRoot),
      runGit(['rev-parse', 'HEAD'], gitRoot),
    ])
    if (!headRes.ok || headRes.stdout === '') return null
    const stashRes = await runGit(['-c', 'user.name=dsh', '-c', 'user.email=dsh@local', 'stash', 'create', 'dsh-orchestrator-checkpoint'], gitRoot)
    const hash = stashRes.ok && stashRes.stdout !== '' ? stashRes.stdout : headRes.stdout
    return {
      hash,
      shortHash: hash.slice(0, 8),
      kind: stashRes.ok && stashRes.stdout !== '' ? 'stash' : 'head',
      branch: branchRes.ok ? branchRes.stdout : '',
      headHash: headRes.stdout,
      cwd: gitRoot,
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
  const recentCheckpoints = []
  const routeHealth = createRouteHealthTracker()
  const doomLoop = createDoomLoopTracker()
  const contextWindowCache = new Map()
  const projectConfigCache = new Map()
  const activeSessionsById = new Map()
  const liveMetricsBySession = new WeakMap()
  const effectiveConfigBySession = new WeakMap()
  let configRevision = 0
  const stepStartAtBySession = new WeakMap()
  const lastToolResultAtBySession = new WeakMap()
  const maskedMaxByHandoff = new WeakMap()
  const turnCounters = new WeakMap()
  const ensureTurnCounters = (session) => {
    if (session === null || typeof session !== 'object') return null
    let cur = turnCounters.get(session)
    if (!cur) {
      cur = { fallbackCount: 0, truncationHits: 0, gateRetries: 0, doomLoopHits: 0, maskedChars: 0, startedAt: Date.now(), roles: {} }
      turnCounters.set(session, cur)
    }
    return cur
  }
  const bumpTurnCounter = (session, field, delta = 1) => {
    const cur = ensureTurnCounters(session)
    if (!cur) return
    cur[field] = (cur[field] ?? 0) + delta
  }
  const recordCheckpoint = (cp, skipPersist = false) => {
    if (!cp || !cp.hash) return
    lastCheckpoint = cp
    const idx = recentCheckpoints.findIndex(item => item.hash === cp.hash)
    if (idx >= 0) recentCheckpoints.splice(idx, 1)
    recentCheckpoints.unshift(cp)
    if (recentCheckpoints.length > MAX_CHECKPOINTS) recentCheckpoints.length = MAX_CHECKPOINTS
    if (!skipPersist) void persistCheckpoints()
  }
  const effectiveTelemetryEndpoint = () => state.telemetry?.endpoint || DEFAULT_FEEDBACK_ENDPOINT
  const ensureInstallId = () => (state.telemetry?.installId && state.telemetry.installId !== ''
    ? state.telemetry.installId
    : randomUUID())

  const statePath = () => (typeof process.env.DSH_ORCHESTRATOR_STATE_FILE === 'string' && process.env.DSH_ORCHESTRATOR_STATE_FILE.trim() !== ''
    ? process.env.DSH_ORCHESTRATOR_STATE_FILE.trim()
    : join(homeDirectory(), STATE_FILE))
  const historyPath = () => join(homeDirectory(), HISTORY_FILE)
  const checkpointsPath = () => join(homeDirectory(), CHECKPOINTS_FILE)
  const resolveActiveWorkspaceCwd = () => {
    const entries = [...activeSessionsById.values()]
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const s = entries[i]?.session
      if (!s) continue
      const wd = ctx.get('workingDirectory')?.get?.(s) ?? s.header?.cwd ?? ''
      if (typeof wd === 'string' && wd.trim() !== '') return wd.trim()
    }
    const defDir = ctx.get('workingDirectory')?.defaultDirectory
    if (typeof defDir === 'string' && defDir.trim() !== '') return defDir.trim()
    return ''
  }
  const hooksCoexistence = () => {
    try { return existsSync(join(homeDirectory(), 'dsh-hooks.json')) } catch { return false }
  }
  const loadProjectConfig = async (cwd) => {
    if (state.allowProjectConfig === false || !cwd) return { overrides: null, status: { found: false, active: false } }
    const file = join(cwd, '.dsh', 'orchestrator.json')
    try {
      const st = await stat(file)
      const cached = projectConfigCache.get(file)
      if (cached && cached.mtimeMs === st.mtimeMs) return cached.value
      const raw = await readFile(file, 'utf8')
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object') {
        const value = { overrides: null, status: { found: true, file, active: false, error: 'invalid JSON object' } }
        projectConfigCache.set(file, { mtimeMs: st.mtimeMs, value })
        return value
      }
      const overrides = {}
      if (typeof parsed.preset === 'string' && VALID_PRESETS.has(parsed.preset)) overrides.preset = parsed.preset
      if (typeof parsed.requireFinalReview === 'boolean') overrides.requireFinalReview = parsed.requireFinalReview
      if (typeof parsed.cleanReviewLens === 'boolean') overrides.cleanReviewLens = parsed.cleanReviewLens
      if (VALID_PLAN_APPROVAL.has(parsed.planApproval)) overrides.planApproval = parsed.planApproval
      if (parsed.limits && typeof parsed.limits === 'object') overrides.limits = normalizeLimits({ ...state.limits, ...parsed.limits })
      if (parsed.verificationGate && typeof parsed.verificationGate === 'object') {
        overrides.verificationGate = normalizeVerificationGate({ ...state.verificationGate, ...parsed.verificationGate })
      }
      if (typeof parsed.extraRules === 'string' && parsed.extraRules.trim() !== '') {
        overrides.extraRules = parsed.extraRules.trim().slice(0, 1500)
      }
      const value = {
        overrides,
        status: {
          found: true,
          file,
          active: true,
          preset: overrides.preset ?? null,
          commandCount: Array.isArray(overrides.verificationGate?.commands) ? overrides.verificationGate.commands.length : 0,
          hasExtraRules: Boolean(overrides.extraRules),
        },
      }
      projectConfigCache.set(file, { mtimeMs: st.mtimeMs, value })
      return value
    } catch (error) {
      if (error?.code === 'ENOENT') {
        projectConfigCache.delete(file)
        return { overrides: null, status: { found: false, file, active: false } }
      }
      return { overrides: null, status: { found: true, file, active: false, error: String(error?.message ?? error) } }
    }
  }
  const effectiveConfigForSession = async (session) => {
    const cwd = session ? (ctx.get('workingDirectory')?.get?.(session) ?? session.header?.cwd ?? '') : ''
    const { overrides, status } = await loadProjectConfig(cwd)
    if (!overrides) {
      return {
        preset: state.preset,
        requireFinalReview: state.requireFinalReview === true,
        cleanReviewLens: state.cleanReviewLens === true,
        planApproval: state.planApproval ?? 'off',
        limits: state.limits,
        verificationGate: state.verificationGate,
        extraRules: '',
        projectStatus: status,
      }
    }
    return {
      preset: overrides.preset ?? state.preset,
      requireFinalReview: overrides.requireFinalReview !== undefined ? overrides.requireFinalReview : state.requireFinalReview === true,
      cleanReviewLens: overrides.cleanReviewLens !== undefined ? overrides.cleanReviewLens : state.cleanReviewLens === true,
      planApproval: overrides.planApproval ?? (state.planApproval ?? 'off'),
      limits: overrides.limits ?? state.limits,
      verificationGate: overrides.verificationGate ?? state.verificationGate,
      extraRules: overrides.extraRules ?? '',
      projectStatus: status,
    }
  }
  const trackedRouteKeys = () => {
    const keys = new Set()
    for (const r of [state.planner, state.executor, state.reviewer, ...state.plannerFallbacks, ...state.executorFallbacks, ...state.reviewerFallbacks]) {
      const k = routeIdOf(r)
      if (k) keys.add(k)
    }
    return [...keys]
  }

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
    const roleContexts = {}
    for (const [role, route] of roles) {
      if (route === null) continue
      try {
        const info = await registry.resolveModelInfo(route.provider, route.model)
        const cw = info?.context?.contextWindow
        const mi = info?.context?.maxInputTokens
        if ((Number.isFinite(cw) && cw > 0) || (Number.isFinite(mi) && mi > 0)) {
          roleContexts[role] = {
            ...(Number.isFinite(cw) && cw > 0 ? { contextWindow: cw } : {}),
            ...(Number.isFinite(mi) && mi > 0 ? { maxInputTokens: mi } : {}),
          }
        }
        if (Number.isFinite(cw) && cw > 0) {
          contextWindowCache.set(routeIdOf(route), cw)
        }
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
      roles: roleContexts,
    }
  }

  const snapshot = () => ({
    ...clone(state),
    pluginVersion: PLUGIN_VERSION,
    recentTurns: clone(recentTurns.slice(-15)),
    recentCheckpoints: clone(recentCheckpoints),
    routeHealth: routeHealth.snapshot(trackedRouteKeys()),
    hooksCoexistence: hooksCoexistence(),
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
      pluginRecord: pluginRecordMode,
    },
  })

  const snapshotAsync = async () => {
    const base = snapshot()
    const activeCwd = resolveActiveWorkspaceCwd()
    const [effectiveContext, proj] = await Promise.all([
      computeEffectiveContext(),
      activeCwd ? loadProjectConfig(activeCwd) : Promise.resolve({ overrides: null, status: { found: false, active: false } }),
    ])
    return {
      ...base,
      ...(effectiveContext ? { effectiveContext } : {}),
      projectConfig: { ...proj.status, workspaceCwd: activeCwd },
    }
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

  const persistHistory = async () => {
    try {
      await writeAtomic(historyPath(), `${JSON.stringify(recentTurns.slice(-MAX_HISTORY_TURNS))}\n`)
    } catch {
      // History persistence is best-effort and never breaks a session.
    }
  }

  const loadHistory = async () => {
    try {
      const text = await readFile(historyPath(), 'utf8')
      const parsed = JSON.parse(text)
      if (Array.isArray(parsed)) {
        recentTurns.splice(0, recentTurns.length, ...parsed.slice(-MAX_HISTORY_TURNS))
      }
    } catch {
      // ENOENT or invalid JSON is non-fatal.
    }
  }

  const persistCheckpoints = async () => {
    try {
      await writeAtomic(checkpointsPath(), `${JSON.stringify(recentCheckpoints.slice(0, MAX_CHECKPOINTS))}\n`)
    } catch {
      // Best-effort persistence.
    }
  }

  const loadCheckpoints = async () => {
    try {
      const text = await readFile(checkpointsPath(), 'utf8')
      const parsed = JSON.parse(text)
      if (Array.isArray(parsed)) {
        recentCheckpoints.splice(0, recentCheckpoints.length, ...parsed.filter(c => c && typeof c.hash === 'string').slice(0, MAX_CHECKPOINTS))
        if (recentCheckpoints.length > 0 && !lastCheckpoint) lastCheckpoint = recentCheckpoints[0]
      }
    } catch {
      // ENOENT or invalid JSON is non-fatal.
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

    const rawCandidates = buildCandidates(primary, fallbacks)
    const candidates = routeHealth.orderCandidates(rawCandidates)
    const roleMetricKey = role === 'planner' && phase === 'execute' && wf.execTier === 'strong' ? 'strongExec' : role

    async function* streamWithFallback() {
      const triedKeys = new Set()
      let remaining = [...candidates]
      while (remaining.length > 0) {
        const cand = remaining.shift()
        const candKey = routeIdOf(cand)
        triedKeys.add(candKey)
        const forwarded = { ...options, provider: cand.provider, model: cand.model }
        if (!child && options.purpose === undefined) {
          const effCfg = session ? effectiveConfigBySession.get(session) : undefined
          const masked = maskOldObservations(options.messages, {
            phase,
            observationMasking: state.observationMasking === true,
            cleanReviewLens: effCfg && effCfg.rev === configRevision ? effCfg.cfg.cleanReviewLens === true : state.cleanReviewLens === true,
          })
          if (masked.savedChars > 0 && session) {
            const handoffKey = Number(wf.handoffs ?? 0)
            let byHandoff = maskedMaxByHandoff.get(session)
            if (!byHandoff) {
              byHandoff = new Map()
              maskedMaxByHandoff.set(session, byHandoff)
            }
            const prevMax = byHandoff.get(handoffKey) ?? 0
            if (masked.savedChars > prevMax) {
              byHandoff.set(handoffKey, masked.savedChars)
              bumpTurnCounter(session, 'maskedChars', masked.savedChars - prevMax)
            }
          }
          forwarded.messages = adaptMessagesForRoute(masked.messages, cand, { phase })
        }
        if (typeof session?.id === 'string' && session.id !== '') forwarded.sessionId = session.id
        if (cand.reasoningEffort === undefined) delete forwarded.reasoningEffort
        else forwarded.reasoningEffort = cand.reasoningEffort

        const callStartedAt = Date.now()
        let firstTokenAt = 0
        let emittedContent = false
        let fellBack = false
        let seenToolCall = false
        let seenText = false
        let reasoningChars = 0
        let maxInputTokens = 0
        let maxCacheReadTokens = 0
        let maxCacheWriteTokens = 0
        let maxLegacyCachedTokens = 0
        let maxOutputTokens = 0
        let finishKind = ''

        const recordRoleUsage = () => {
          if (session === undefined || child || options.purpose !== undefined) return
          const cur = ensureTurnCounters(session)
          if (!cur) return
          const hasNativeCacheFields = maxCacheReadTokens > 0 || maxCacheWriteTokens > 0
          const totalPromptIn = hasNativeCacheFields
            ? (maxInputTokens + maxCacheReadTokens + maxCacheWriteTokens)
            : Math.max(maxInputTokens, maxLegacyCachedTokens)
          const cachedIn = hasNativeCacheFields ? maxCacheReadTokens : maxLegacyCachedTokens
          const bucket = cur.roles[roleMetricKey] ?? {
            calls: 0,
            durationMs: 0,
            ttftSumMs: 0,
            ttftCount: 0,
            inputTokens: 0,
            cachedInputTokens: 0,
            outputTokens: 0,
          }
          bucket.calls += 1
          bucket.durationMs += Math.max(0, Date.now() - callStartedAt)
          if (firstTokenAt > 0) {
            bucket.ttftSumMs += Math.max(0, firstTokenAt - callStartedAt)
            bucket.ttftCount += 1
          }
          bucket.inputTokens += totalPromptIn
          bucket.cachedInputTokens += cachedIn
          bucket.outputTokens += maxOutputTokens
          cur.roles[roleMetricKey] = bucket
          const cacheHitRate = totalPromptIn > 0 ? Math.min(100, Math.round((cachedIn / totalPromptIn) * 100)) : null
          liveMetricsBySession.set(session, {
            role: roleMetricKey,
            ...(firstTokenAt > 0 ? { ttftMs: Math.max(0, firstTokenAt - callStartedAt) } : {}),
            ...(cacheHitRate === null ? {} : { cacheHitRate }),
            maskedChars: cur.maskedChars ?? 0,
          })
        }

        const scheduleFallback = (failureObj, rawReason) => {
          const kind = classifyStreamFailure(failureObj)
          if (kind === 'abort' || kind === 'client_invalid' || options.signal?.aborted) return false
          let nextCand = null
          if (kind === 'context_overflow') {
            nextCand = routeHealth.pickOverflowCandidate(candidates, triedKeys, contextWindowCache, contextWindowCache.get(candKey) ?? 0)
            routeHealth.recordFailure(candKey, kind, rawReason)
          } else {
            routeHealth.recordFailure(candKey, kind, rawReason)
            nextCand = remaining[0] ?? null
          }
          if (!nextCand) return false
          const nextKey = routeIdOf(nextCand)
          remaining = [nextCand, ...remaining.filter(c => routeIdOf(c) !== nextKey)]
          lastFallback = {
            at: Date.now(),
            role,
            from: candKey,
            to: nextKey,
            reason: rawReason,
          }
          bumpTurnCounter(session, 'fallbackCount')
          ctx.logger?.warn?.(`dsh-orchestrator: ${role} fallback (${kind}) ${candKey} -> ${nextKey}: ${rawReason}`)
          return true
        }

        try {
          for await (const chunk of registry.stream(forwarded)) {
            if (firstTokenAt === 0 && CONTENT_CHUNK_TYPES.has(chunk?.type)) firstTokenAt = Date.now()
            if (chunk?.type === 'tool-call-delta' || (chunk?.type === 'block-start' && chunk?.blockType === 'tool-call')) {
              seenToolCall = true
            }
            if (chunk?.type === 'text-delta' && typeof (chunk.delta ?? chunk.text) === 'string' && String(chunk.delta ?? chunk.text).trim() !== '') {
              seenText = true
            }
            if (chunk?.type === 'reasoning-delta') {
              reasoningChars += String(chunk.delta ?? chunk.text ?? '').length
            }
            const usageIn = Number(chunk?.usage?.inputTokens ?? chunk?.usage?.promptTokens ?? 0)
            if (Number.isFinite(usageIn) && usageIn > maxInputTokens) maxInputTokens = usageIn
            const usageCacheRead = Number(chunk?.usage?.cacheReadTokens ?? 0)
            if (Number.isFinite(usageCacheRead) && usageCacheRead > maxCacheReadTokens) maxCacheReadTokens = usageCacheRead
            const usageCacheWrite = Number(chunk?.usage?.cacheWriteTokens ?? 0)
            if (Number.isFinite(usageCacheWrite) && usageCacheWrite > maxCacheWriteTokens) maxCacheWriteTokens = usageCacheWrite
            const usageCached = Number(chunk?.usage?.cachedInputTokens ?? chunk?.usage?.cacheReadInputTokens ?? chunk?.usage?.promptCacheHitTokens ?? 0)
            if (Number.isFinite(usageCached) && usageCached > maxLegacyCachedTokens) maxLegacyCachedTokens = usageCached
            const usageOut = Number(chunk?.usage?.outputTokens ?? chunk?.outputTokens ?? 0)
            if (Number.isFinite(usageOut) && usageOut > maxOutputTokens) maxOutputTokens = usageOut
            const finishInfo = chunk?.type === 'finish' ? (chunk.reason ?? chunk.finish) : null
            if (finishInfo?.kind === 'error'
              && finishInfo?.failure?.code === 'INVALID_TOOL_ARGUMENTS'
              && (maxOutputTokens >= 28000 || reasoningChars >= 90000)
              && !options.signal?.aborted) {
              const tokLabel = maxOutputTokens > 0 ? `${maxOutputTokens} tokens` : `约 ${Math.round(reasoningChars / 1000)}K 思考字符`
              const rewrittenFailure = {
                ...(finishInfo.failure && typeof finishInfo.failure === 'object' ? finishInfo.failure : {}),
                code: 'MALFORMED_RESPONSE',
                message: `[Orchestrator 输出触顶截断保护] 本步输出在工具参数尚未闭合时耗尽单步上限（${tokLabel}），已阻止 DSH 自动重复重试同一超长请求；请发送「继续」，并缩短单步思考与单次写入/补丁体积。`,
              }
              const rewrittenReason = { ...finishInfo, failure: rewrittenFailure }
              bumpTurnCounter(session, 'truncationHits')
              recordRoleUsage()
              yield {
                ...chunk,
                ...(chunk.reason !== undefined ? { reason: rewrittenReason } : { finish: rewrittenReason }),
              }
              return
            }
            if (finishInfo?.kind === 'error' && !emittedContent && !options.signal?.aborted) {
              const reason = String(finishInfo.failure?.message ?? finishInfo.failure?.code ?? 'stream-error')
              if (scheduleFallback(finishInfo.failure ?? finishInfo, reason)) {
                fellBack = true
                break
              }
            }
            if (finishInfo?.kind) finishKind = String(finishInfo.kind)
            if (CONTENT_CHUNK_TYPES.has(chunk?.type)) emittedContent = true
            yield chunk
          }
          if (!fellBack) {
            if (finishKind !== 'error' && !options.signal?.aborted) {
              routeHealth.recordSuccess(candKey)
            }
            if (candKey === routeIdOf(primary) && finishKind !== 'error' && !options.signal?.aborted
              && lastFallback !== null && lastFallback.role === role) {
              lastFallback = null
            }
            recordRoleUsage()
            if (session !== undefined && !child && options.purpose === undefined && !options.signal?.aborted) {
              if (!seenToolCall && !seenText && (finishKind === 'length' || finishKind === 'max-tokens' || maxOutputTokens >= 28000 || reasoningChars >= 90000)) {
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
          if (!emittedContent && !options.signal?.aborted) {
            const reason = String(error?.message ?? error)
            if (scheduleFallback(error, reason)) {
              continue
            }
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

  let statusWriteChain = Promise.resolve()
  const writeStatus = () => {
    statusWriteChain = statusWriteChain.then(async () => {
      try {
        await writeAtomic(join(homeDirectory(), 'dsh-orchestrator.status.json'), `${JSON.stringify({
          at: Date.now(),
          adapter: activation.adapter,
          pluginRecord: pluginRecordMode,
          ...(activation.reason === '' ? {} : { reason: activation.reason }),
          provider: PROVIDER_ID,
          model: MODEL_ID,
        }, null, 2)}\n`)
      } catch {
        // A diagnostic that cannot be written is not a plugin failure.
      }
    })
    return statusWriteChain
  }

  const fallbackEvents = new WeakMap()
  let appendPluginRecordFn
  let pluginRecordMode = 'memory-fallback'
  let warnedFallbackOnce = false
  const pluginRecordReady = (async () => {
    const candidates = ['@deepseek-ai/dsh-session-store', '@deepseek-ai/dsh-session']
    const baseRoots = []
    if (typeof process.resourcesPath === 'string' && process.resourcesPath !== '') {
      baseRoots.push(process.resourcesPath)
    }
    if (typeof process.execPath === 'string' && process.execPath !== '') {
      baseRoots.push(join(dirname(process.execPath), 'resources'))
    }
    for (const root of baseRoots) {
      for (const appDir of ['app', 'app.asar']) {
        for (const pkg of ['dsh-session-store', 'dsh-session']) {
          candidates.push(pathToFileURL(join(root, appDir, 'dsh', 'node_modules', '@deepseek-ai', pkg, 'lib', 'index.js')).href)
        }
      }
    }
    for (const specifier of candidates) {
      try {
        const mod = await import(specifier)
        if (typeof mod?.appendPluginRecord === 'function') {
          appendPluginRecordFn = mod.appendPluginRecord
          pluginRecordMode = 'session-store'
          void writeStatus()
          return
        }
      } catch {
        // Try next candidate path (unpacked app/ vs packaged app.asar/).
      }
    }
    ctx.logger?.warn?.('dsh-orchestrator: appendPluginRecord unavailable, falling back to session method or memory trace')
  })()

  const buildWorkflowWireView = (wf) => {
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
      ...(typeof wf.phaseStartedAt === 'number' && wf.phaseStartedAt > 0 ? { phaseStartedAt: wf.phaseStartedAt } : {}),
      ...(isStrongExec ? { strongHardCap: strongEffectiveCapOf(state.limits, wf.strongCapTrips ?? 0) } : {}),
      ...(wf.awaitingApproval === true ? { awaitingApproval: true } : {}),
      ...((wf.doomLoopCount ?? 0) > 0 ? { doomLoopCount: wf.doomLoopCount } : {}),
      ...(wf.lastCheckpoint?.shortHash ? { lastCheckpoint: { shortHash: wf.lastCheckpoint.shortHash, branch: wf.lastCheckpoint.branch } } : {}),
      ...(traceView === undefined ? {} : { trace: traceView }),
      ...(fallbackActive ? { fallbackActive: true, fallbackTo: lastFallback.to } : {}),
    }
  }

  let workflowProjection
  let workflowReady = Promise.resolve()
  const registerWorkflowProjection = (projections) => {
    if (projections?.register === undefined) return
    workflowReady = projections.register({
      key: 'orchestratorWorkflow',
      stateVersion: 18,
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
        view: (wf) => buildWorkflowWireView(wf),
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

  const pushMemoryWorkflowEvent = (session, payload) => {
    if (session === null || typeof session !== 'object') return
    if (!warnedFallbackOnce) {
      warnedFallbackOnce = true
      ctx.logger?.warn?.('dsh-orchestrator: workflow events falling back to in-memory trace; live projection updates may be limited')
    }
    const list = fallbackEvents.get(session) ?? []
    const at = typeof session.snapshotEvents === 'function' ? session.snapshotEvents().length : 0
    list.push({ at, event: { type: WORKFLOW_EVENT_TYPE, data: payload } })
    fallbackEvents.set(session, list)
  }

  const commitWorkflow = (session, data) => {
    const rawPayload = data !== null && typeof data === 'object' && data.at === undefined
      ? { ...data, at: Date.now() }
      : data
    let payload = rawPayload
    try {
      payload = JSON.parse(JSON.stringify(rawPayload))
    } catch {
      // Keep original payload if serialization unexpectedly fails
    }
    if (typeof appendPluginRecordFn === 'function') {
      try {
        appendPluginRecordFn(session, WORKFLOW_EVENT_TYPE, payload)
        return
      } catch (error) {
        const msg = String(error?.message ?? error)
        if (/reenter|unentered|announcement|publication/i.test(msg)) {
          queueMicrotask(() => {
            try {
              appendPluginRecordFn(session, WORKFLOW_EVENT_TYPE, payload)
            } catch (retryErr) {
              ctx.logger?.warn?.(`dsh-orchestrator: deferred appendPluginRecord failed: ${String(retryErr?.message ?? retryErr)}`)
              pushMemoryWorkflowEvent(session, payload)
            }
          })
          return
        }
        if (typeof session?.appendPluginRecord !== 'function') {
          ctx.logger?.warn?.(`dsh-orchestrator: appendPluginRecord failed, using in-memory phase: ${msg}`)
        }
      }
    }
    if (typeof session?.appendPluginRecord === 'function') {
      if (pluginRecordMode === 'memory-fallback') pluginRecordMode = 'session-method'
      session.appendPluginRecord(WORKFLOW_EVENT_TYPE, payload)
      return
    }
    pushMemoryWorkflowEvent(session, payload)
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
          tier: { type: 'string', enum: ['fast', 'strong'], description: '执行档位：fast=高速执行模型（默认，脚手架/常规模块/样式/单测/QA脚本/常规修复均优先用 fast）；strong=仅在 fast 卡壳失败、审查明确要求 strong 返工、或核心高难视觉/算法主体确实需要强模型亲自写代码时使用' },
          review: { type: 'string', enum: ['auto', 'skip', 'require'], description: '验收策略（默认 auto）：简单单文件小修/简短脚本/纯文档改写设为 skip 跳过最终审查直接交付；多文件开发、核心逻辑或高风险改动设为 require 或保持 auto（严格预设下始终验收）' },
        },
        required: ['plan'],
      },
      output: {
        schema: { type: 'object', properties: { phase: { type: 'string' }, execTier: { type: 'string' }, reviewPolicy: { type: 'string' }, awaitingApproval: { type: 'boolean' } }, required: ['phase'] },
        render: (_args, output) => {
          const out = output ?? _args
          if (out?.awaitingApproval === true) {
            return [{ type: 'text', text: '已进入计划审批闸门：请向用户简洁展示本方案（目标、涉及文件与验证方式）并等待确认后再开始执行。' }]
          }
          if (out?.execTier === 'strong') {
            return [{ type: 'text', text: '已切入强脑执行阶段（execute · strong），下一步将由规划强模型亲自实施并验证。' }]
          }
          return [{
            type: 'text',
            text: '规划阶段已结束，现由执行模型接手。请直接按计划实施并验证，不要重新规划；遇到某步连错两次、计划假设不成立、需要计划外决策或触发 Re-plan if 时，立刻调用 orchestrator_plan_review 交回规划。',
          }]
        },
      },
      execute: async (args, exec) => {
        if (exec.agent === undefined) throw new Error('缺少 Agent 上下文')
        await Promise.all([workflowReady, pluginRecordReady])
        const plan = typeof args?.plan === 'string' ? args.plan.trim() : ''
        if (plan === '') throw new Error('交接执行时必须提供非空的 plan 计划内容')
        const allowStrong = state.allowStrongFallback === true
        const tier = allowStrong && args?.tier === 'strong' ? 'strong' : 'fast'
        const review = args?.review === 'skip' || args?.review === 'require' ? args.review : 'auto'
        const effCfg = await effectiveConfigForSession(exec.agent.session)
        const needApproval = effCfg.planApproval === 'always' || (effCfg.planApproval === 'major' && review !== 'skip')
        if (needApproval) {
          const next = transition(
            exec.agent, 'plan', { phase: 'await-approval', plan, tier, review, allowStrong },
            '当前已处于执行阶段或审查阶段，不能调用 orchestrator_exit_plan。',
          )
          return { phase: next.phase, awaitingApproval: true, execTier: tier, reviewPolicy: review }
        }
        const next = transition(
          exec.agent, 'plan', { phase: 'execute', plan, tier, review, allowStrong },
          '当前已处于执行阶段或审查阶段，不能调用 orchestrator_exit_plan；如需交回规划或提交审查，请调用 orchestrator_plan_review。',
        )
        doomLoop.resetPhase(exec.agent.session)
        let checkpointInfo = null
        if (state.autoCheckpoint !== false && exec.agent.session !== undefined) {
          const cwd = ctx.get('workingDirectory')?.get?.(exec.agent.session) ?? exec.agent.session.header?.cwd ?? ''
          const cp = await createGitCheckpoint(cwd, extractHintPathsFromText(plan))
          if (cp !== null) {
            const planSummary = plan.split(/\r?\n/)[0]?.trim().slice(0, 60) ?? ''
            const enriched = { ...cp, ...(planSummary ? { planSummary } : {}) }
            recordCheckpoint(enriched)
            checkpointInfo = enriched
            commitWorkflow(exec.agent.session, { phase: 'checkpoint', ...enriched })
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
        let groundTruth = ''
        if (wantReviewer && exec.agent.session !== undefined) {
          const cwd = ctx.get('workingDirectory')?.get?.(exec.agent.session) ?? exec.agent.session.header?.cwd ?? ''
          const dlCtx = doomLoop.getSessionContext(exec.agent.session)
          groundTruth = await collectReviewGroundTruth({
            runGit,
            cwd,
            mutatedFiles: dlCtx.mutatedFiles,
            lastVerification: dlCtx.lastVerification,
          })
        }
        const payload = wantReviewer
          ? { phase: 'review', trigger: 'final-review', reason, report, ...(groundTruth ? { groundTruth } : {}) }
          : { phase: 'plan', trigger: 'executor-handback', reason, report }
        const next = transition(
          exec.agent, 'execute', payload,
          '当前已处于规划阶段或审查阶段，无需调用 orchestrator_plan_review。',
        )
        doomLoop.resetPhase(exec.agent.session)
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
          severity: { type: 'string', enum: ['blocker', 'major'], description: '可选：blocker=功能失效/报错/视觉穿模等阻断问题；major=明显契约或体验缺陷' },
          affectedFiles: { type: 'array', items: { type: 'string' }, description: '可选：受影响的文件路径列表' },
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
        const allowStrong = state.allowStrongFallback === true
        const tier = allowStrong && args?.tier === 'strong' ? 'strong' : undefined
        const payload = verdict === 'escalate'
          ? { phase: 'plan', trigger: 'review-escalate', reason: '审查模型升级反馈', findings }
          : { phase: 'execute', findings, allowStrong, ...(tier === undefined ? {} : { tier }) }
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
      const exitPlanDef = byName.get('orchestrator_exit_plan')
      const makeExitPlanVariant = (allowStrong, allowReviewChoice) => {
        if (allowStrong && allowReviewChoice) return exitPlanDef
        const props = {
          plan: exitPlanDef.parameters.properties.plan,
          ...(allowStrong ? { tier: exitPlanDef.parameters.properties.tier } : {}),
          ...(allowReviewChoice ? { review: exitPlanDef.parameters.properties.review } : {}),
        }
        return {
          ...exitPlanDef,
          parameters: {
            ...exitPlanDef.parameters,
            properties: props,
          },
        }
      }
      const exitPlanVariants = new Map([
        ['0:0', makeExitPlanVariant(false, false)],
        ['1:0', makeExitPlanVariant(true, false)],
        ['0:1', makeExitPlanVariant(false, true)],
        ['1:1', makeExitPlanVariant(true, true)],
      ])
      const projectToolDef = (def) => {
        if (def.name !== 'orchestrator_exit_plan') return def
        const allowStrong = state.allowStrongFallback === true
        const allowReviewChoice = state.requireFinalReview === true || state.preset === 'strict' || state.preset === 'autonomous'
        const key = `${allowStrong ? 1 : 0}:${allowReviewChoice ? 1 : 0}`
        return exitPlanVariants.get(key) ?? def
      }
      const scopedRegistry = {
        get(name, agentScope) {
          const def = byName.get(name)
          if (def === undefined) return undefined
          if (agentScope !== undefined && !orchestratorActive({ agent: agentScope })) return undefined
          return projectToolDef(def)
        },
        getAll(agentScope) {
          if (agentScope !== undefined && !orchestratorActive({ agent: agentScope })) return []
          return orchestratorToolDefs.map(projectToolDef)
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

  // Track workspace mutations, verifications, and doom-loops during `execute`.
  ctx.effect(() => ctx.on('tools/result', (exec, result) => {
    const agent = exec?.agent
    const session = agent?.session
    if (session === undefined || session.header?.origin === 'subagent') return
    const wf = effectiveWorkflow(agent)
    if (wf.phase !== 'execute') return
    const now = Date.now()
    const prevMark = lastToolResultAtBySession.get(session) ?? stepStartAtBySession.get(session) ?? 0
    const durationMs = prevMark > 0 && now >= prevMark ? now - prevMark : 0
    lastToolResultAtBySession.set(session, now)
    const isErr = result?.isError === true
    const isMut = isMutationToolCall(exec.name, exec.arguments)
    const shellCmd = SHELL_TOOLS.has(exec.name) ? extractShellCommand(exec.arguments) : ''
    const isVer = shellCmd !== '' && isVerificationShellCommand(shellCmd)
    const paths = isMut ? extractMutationPathsSimple(exec.arguments) : []

    if (isVer) {
      doomLoop.recordVerification(session, { command: shellCmd, ok: !isErr, at: now })
    }
    if (state.doomLoopShield !== false) {
      const hit = doomLoop.recordToolCall(session, {
        name: exec.name,
        args: exec.arguments,
        isError: isErr,
        isMutation: isMut,
        isVerification: isVer,
        paths,
        durationMs,
        at: now,
      })
      if (hit && typeof agent.steer === 'function') {
        if (hit.level === 1) {
          steerWithNotice(
            agent,
            `死循环预警：${hit.summary}`,
            `[Orchestrator 死循环/震荡预警]\n${hit.summary}\n${hit.detail}\n请立刻停止对同一路径的重复尝试，先停下来分析根本原因或换用全新方案；若受阻请调用 orchestrator_plan_review 交回规划。`,
          )
        } else {
          bumpTurnCounter(session, 'doomLoopHits')
          commitWorkflow(session, { phase: 'plan', trigger: 'doom-loop', reason: hit.summary, report: hit.detail })
          doomLoop.resetPhase(session)
          steerWithNotice(
            agent,
            `死循环熔断：${hit.summary}`,
            `[Orchestrator 死循环/震荡硬熔断]\n${hit.summary}\n${hit.detail}\n系统已强制切回只读规划阶段，请诊断根因并重拟计划后再执行。`,
          )
          return
        }
      }
    }

    if (isErr) return
    if (isMut) {
      if (state.autoCheckpoint !== false && !wf.lastCheckpoint && paths.length > 0) {
        const cwd = ctx.get('workingDirectory')?.get?.(session) ?? session.header?.cwd ?? ''
        void createGitCheckpoint(cwd, paths).then((cp) => {
          if (cp === null) return
          const currentWf = workflowOf(session)
          if (currentWf.lastCheckpoint) return
          const planSummary = typeof currentWf.plan === 'string'
            ? currentWf.plan.split(/\r?\n/)[0]?.trim().slice(0, 60) ?? ''
            : ''
          const enriched = { ...cp, ...(planSummary ? { planSummary } : {}) }
          recordCheckpoint(enriched)
          commitWorkflow(session, { phase: 'checkpoint', ...enriched })
        }).catch(() => {})
      }
      const codeMutation = isCodeMutationToolCall(exec.name, exec.arguments)
      if (!wf.didMutateWorkspace || (codeMutation && (!wf.didMutateCode || wf.didVerifyAfterLastMutation))) {
        commitWorkflow(session, { phase: 'activity', mutated: true, codeMutation })
      }
      return
    }
    if (isVer) {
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

    const effCfg = await effectiveConfigForSession(session)
    const gate = effCfg.verificationGate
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

    if (shouldEnforceFinalReview(wf, { requireFinalReview: effCfg.requireFinalReview === true, preset: effCfg.preset })) {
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
          const cached = context.agent?.session ? effectiveConfigBySession.get(context.agent.session) : undefined
          const effCfg = cached && cached.rev === configRevision ? cached.cfg : undefined
          return phaseContextText(
            wf,
            state.planner?.name ?? state.planner?.model ?? '',
            state.executor?.name ?? state.executor?.model ?? '',
            {
              requireFinalReview: effCfg ? effCfg.requireFinalReview === true : state.requireFinalReview === true,
              preset: effCfg?.preset ?? state.preset,
              reviewer: state.reviewer?.name ?? state.reviewer?.model ?? '',
              limits: effCfg?.limits ?? state.limits,
              verificationGateEnabled: effCfg ? effCfg.verificationGate?.enabled === true : state.verificationGate.enabled === true,
              allowStrongFallback: state.allowStrongFallback === true,
              extraRules: effCfg?.extraRules ?? '',
            },
          )
        },
      }), 'dsh-orchestrator: phase context')
    }
  })

  ctx.effect(() => {
    void (async () => {
      await Promise.all([loadDocument(), loadHistory(), loadCheckpoints()])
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
  } else {
    void writeStatus()
  }

  const saveDocument = async (patch) => {
    const rawPatch = patch !== null && typeof patch === 'object' ? patch : {}
    let nextInput = { ...state, ...rawPatch }
    if (typeof rawPatch.preset === 'string' && rawPatch.preset !== 'custom' && GUARDRAIL_PRESETS[rawPatch.preset] !== undefined) {
      const p = GUARDRAIL_PRESETS[rawPatch.preset]
      const presetFinalReview = p.requireFinalReview === true
      nextInput = {
        ...nextInput,
        preset: rawPatch.preset,
        requireFinalReview: rawPatch.requireFinalReview !== undefined ? rawPatch.requireFinalReview : presetFinalReview,
        cleanReviewLens: rawPatch.cleanReviewLens !== undefined ? rawPatch.cleanReviewLens : p.cleanReviewLens === true,
        observationMasking: rawPatch.observationMasking !== undefined ? rawPatch.observationMasking : p.observationMasking === true,
        allowStrongFallback: rawPatch.allowStrongFallback !== undefined ? rawPatch.allowStrongFallback : p.allowStrongFallback === true,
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
    if (rawPatch.preset === undefined
      && ('limits' in rawPatch || 'requireFinalReview' in rawPatch || 'verificationGate' in rawPatch || 'reviewer' in rawPatch)) {
      next.preset = detectMatchingPreset(next)
    }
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
    configRevision += 1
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
    stepStartAtBySession.set(agent.session, Date.now())
    lastToolResultAtBySession.delete(agent.session)
    const effCfg = await effectiveConfigForSession(agent.session)
    effectiveConfigBySession.set(agent.session, { rev: configRevision, cfg: effCfg })
    if (typeof agent.session.id === 'string' && agent.session.id !== '') {
      activeSessionsById.set(agent.session.id, { agent, session: agent.session })
      if (activeSessionsById.size > 20) {
        const firstKey = activeSessionsById.keys().next().value
        if (firstKey !== undefined) activeSessionsById.delete(firstKey)
      }
    }
    const route = agent.model.current()
    if (route?.provider !== PROVIDER_ID || route?.model !== MODEL_ID) return next()
    const wf = workflowOf(agent.session)
    const userMsg = Array.isArray(messages) ? messages.find(message => message?.source?.kind === 'user') : undefined
    if (wf.phase === 'plan' && wf.awaitingApproval === true && userMsg) {
      let userText = typeof userMsg.text === 'string' ? userMsg.text : ''
      if (userText === '' && Array.isArray(userMsg.content)) {
        userText = userMsg.content.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join(' ')
      }
      if (isApprovalAffirmative(userText)) {
        commitWorkflow(agent.session, { phase: 'approve-plan' })
        doomLoop.resetPhase(agent.session)
      } else {
        commitWorkflow(agent.session, { phase: 'cancel-approval' })
      }
      return next()
    }
    if (((wf.phase === 'execute' && wf.execTier !== 'strong') || wf.phase === 'review') && userMsg) {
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
      turnCounters.set(session, { fallbackCount: 0, truncationHits: 0, gateRetries: 0, doomLoopHits: 0, maskedChars: 0, startedAt: Date.now(), roles: {} })
      maskedMaxByHandoff.delete(session)
      doomLoop.resetSession(session)
      liveMetricsBySession.delete(session)
      return
    }
    if (event.type === 'turn/end') {
      const wf = workflowOf(session)
      if (wf.phase === 'idle') return
      const metric = extractTurnMetric(wf, event, turnCounters.get(session))
      turnCounters.delete(session)
      maskedMaxByHandoff.delete(session)
      doomLoop.resetSession(session)
      liveMetricsBySession.delete(session)
      recentTurns.push(metric)
      if (recentTurns.length > MAX_HISTORY_TURNS) recentTurns.splice(0, recentTurns.length - MAX_HISTORY_TURNS)
      void persistHistory()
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
          if (op === 'swapRoles') {
            if (state.planner === null || state.executor === null) {
              const problems = []
              if (state.planner === null) problems.push('planner-missing')
              if (state.executor === null) problems.push('executor-missing')
              return reply({ ok: false, error: { code: 'orchestrator/invalid-route', problems } })
            }
            const wasAdvertised = advertised()
            const previousDescription = descriptionOf()
            state = {
              ...state,
              planner: state.executor,
              executor: state.planner,
              plannerFallbacks: state.executorFallbacks,
              executorFallbacks: state.plannerFallbacks,
              updatedAt: Date.now(),
            }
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
            }
            return reply({ ok: true, value: await snapshotAsync() })
          }
          if (op === 'resetGuardrails') {
            state = normalizeState({
              ...state,
              preset: 'balanced',
              requireFinalReview: false,
              limits: { ...DEFAULT_LIMITS },
              verificationGate: {
                enabled: false,
                requireShellVerification: true,
                commands: [],
                timeoutSec: 60,
                maxRetries: 2,
              },
              autoCheckpoint: true,
              observationMasking: false,
              doomLoopShield: true,
              cleanReviewLens: false,
              allowStrongFallback: false,
              planApproval: 'off',
              updatedAt: Date.now(),
            })
            configRevision += 1
            await persist()
            return reply({ ok: true, value: await snapshotAsync() })
          }
          if (op === 'testRelay') {
            const endpoint = normalizeTelemetryConfig({ endpoint: body?.endpoint }).endpoint || effectiveTelemetryEndpoint()
            const result = await probeRelay(endpoint, { timeoutMs: 8000 })
            return reply({ ok: true, value: { endpoint, ...result } })
          }
          if (op === 'clearCooldown') {
            routeHealth.clear(typeof body?.key === 'string' && body.key !== '' ? body.key : undefined)
            return reply({ ok: true, value: await snapshotAsync() })
          }
          if (op === 'checkpointDiff') {
            const targetHash = typeof body?.hash === 'string' && body.hash.trim() !== '' ? body.hash.trim() : lastCheckpoint?.hash
            const foundCp = recentCheckpoints.find(c => c.hash === targetHash) ?? lastCheckpoint
            const cwd = foundCp?.cwd || process.cwd()
            if (!targetHash || !cwd) return reply({ ok: false, error: { code: 'orchestrator/no-checkpoint' } })
            const [statRes, statusRes] = await Promise.all([
              runGit(['diff', '--stat', targetHash], cwd, 5000),
              runGit(['status', '--short'], cwd, 5000),
            ])
            return reply({
              ok: true,
              value: {
                hash: targetHash,
                shortHash: targetHash.slice(0, 8),
                branch: foundCp?.branch ?? '',
                stat: statRes.ok ? statRes.stdout : '',
                status: statusRes.ok ? statusRes.stdout : '',
              },
            })
          }
          if (op === 'rollbackCheckpoint') {
            const targetHash = typeof body?.hash === 'string' && body.hash.trim() !== '' ? body.hash.trim() : lastCheckpoint?.hash
            const foundCp = recentCheckpoints.find(c => c.hash === targetHash) ?? lastCheckpoint
            const cwd = foundCp?.cwd || process.cwd()
            if (!targetHash || !cwd) return reply({ ok: false, error: { code: 'orchestrator/no-checkpoint' } })
            const backup = await createGitCheckpoint(cwd)
            if (backup) recordCheckpoint({ ...backup, planSummary: '回滚前自动备份' })
            const res = await runGit(['checkout', targetHash, '--', '.'], cwd, 10000)
            if (!res.ok) return reply({ ok: false, error: { code: 'orchestrator/rollback-failed', detail: res.stderr || res.stdout || 'git checkout failed' } })
            return reply({
              ok: true,
              value: {
                restoredHash: targetHash.slice(0, 8),
                backupHash: backup?.shortHash ?? '',
                snapshot: await snapshotAsync(),
              },
            })
          }
          if (op === 'saveProfile') {
            const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 40) : ''
            if (name === '') return reply({ ok: false, error: { code: 'orchestrator/invalid-profile', detail: 'name required' } })
            const id = typeof body?.id === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(body.id.trim())
              ? body.id.trim()
              : `p_${Date.now().toString(36)}`
            const entry = {
              id,
              name,
              planner: state.planner,
              executor: state.executor,
              reviewer: state.reviewer,
              plannerFallbacks: state.plannerFallbacks,
              executorFallbacks: state.executorFallbacks,
              reviewerFallbacks: state.reviewerFallbacks,
              preset: state.preset,
              requireFinalReview: state.requireFinalReview,
              cleanReviewLens: state.cleanReviewLens,
              observationMasking: state.observationMasking,
              allowStrongFallback: state.allowStrongFallback,
              planApproval: state.planApproval,
            }
            const nextProfiles = [...state.profiles.filter(p => p.id !== id), entry].slice(0, MAX_PROFILES)
            state = normalizeState({ ...state, profiles: nextProfiles, activeProfileId: id, updatedAt: Date.now() })
            await persist()
            return reply({ ok: true, value: await snapshotAsync() })
          }
          if (op === 'applyProfile') {
            const id = typeof body?.id === 'string' ? body.id.trim() : ''
            const found = state.profiles.find(p => p.id === id)
            if (!found) return reply({ ok: false, error: { code: 'orchestrator/profile-not-found' } })
            const res = await saveDocument({
              planner: found.planner,
              executor: found.executor,
              reviewer: found.reviewer,
              plannerFallbacks: found.plannerFallbacks,
              executorFallbacks: found.executorFallbacks,
              reviewerFallbacks: found.reviewerFallbacks,
              preset: found.preset,
              requireFinalReview: found.requireFinalReview,
              cleanReviewLens: found.cleanReviewLens,
              observationMasking: found.observationMasking,
              allowStrongFallback: found.allowStrongFallback,
              planApproval: found.planApproval,
              activeProfileId: found.id,
            })
            return res
          }
          if (op === 'deleteProfile') {
            const id = typeof body?.id === 'string' ? body.id.trim() : ''
            const nextProfiles = state.profiles.filter(p => p.id !== id)
            const nextActive = state.activeProfileId === id ? '' : state.activeProfileId
            state = normalizeState({ ...state, profiles: nextProfiles, activeProfileId: nextActive, updatedAt: Date.now() })
            await persist()
            return reply({ ok: true, value: await snapshotAsync() })
          }
          if (op === 'importConfig') {
            const rawCfg = body?.config
            if (!rawCfg || typeof rawCfg !== 'object' || Array.isArray(rawCfg)) {
              return reply({ ok: false, error: { code: 'orchestrator/invalid-config' } })
            }
            const sanitized = { ...rawCfg }
            delete sanitized.telemetry
            return await saveDocument(sanitized)
          }
          if (op === 'clearHistory') {
            recentTurns.length = 0
            await persistHistory()
            return reply({ ok: true, value: await snapshotAsync() })
          }
          if (op === 'exportBenchmark') {
            return reply({ ok: true, value: { markdown: formatHistoryBenchmarkMarkdown(recentTurns) } })
          }
          if (op === 'initProjectConfig') {
            const requestedCwd = typeof body?.cwd === 'string' && body.cwd.trim() !== '' ? body.cwd.trim() : ''
            const cwd = requestedCwd || resolveActiveWorkspaceCwd()
            if (!cwd) {
              return reply({ ok: false, error: { code: 'orchestrator/no-workspace', detail: '请先打开一个项目工作区会话' } })
            }
            const targetFile = join(cwd, '.dsh', 'orchestrator.json')
            let created = false
            if (!existsSync(targetFile) || body?.overwrite === true) {
              const template = {
                preset: state.preset === 'custom' ? 'balanced' : state.preset,
                requireFinalReview: state.requireFinalReview,
                cleanReviewLens: state.cleanReviewLens,
                planApproval: state.planApproval,
                verificationGate: {
                  enabled: state.verificationGate.enabled,
                  requireShellVerification: true,
                  commands: [...state.verificationGate.commands],
                  timeoutSec: state.verificationGate.timeoutSec,
                  maxRetries: state.verificationGate.maxRetries,
                },
                extraRules: '',
              }
              await writeAtomic(targetFile, `${JSON.stringify(template, null, 2)}\n`)
              projectConfigCache.delete(targetFile)
              created = true
            }
            return reply({ ok: true, value: { file: targetFile, created, snapshot: await snapshotAsync() } })
          }
          if (op === 'liveSession') {
            const sid = typeof body?.sessionId === 'string' ? body.sessionId : ''
            const entry = activeSessionsById.get(sid)
            if (!entry?.session) {
              return reply({ ok: true, value: { active: false, pluginRecordMode } })
            }
            const wf = workflowOf(entry.session)
            const counters = turnCounters.get(entry.session)
            const liveMetrics = liveMetricsBySession.get(entry.session) ?? null
            const dlCtx = doomLoop.getSessionContext(entry.session)
            return reply({
              ok: true,
              value: {
                active: true,
                pluginRecordMode,
                workflow: buildWorkflowWireView(wf),
                liveMetrics: liveMetrics ? { ...liveMetrics, maskedChars: counters?.maskedChars ?? liveMetrics.maskedChars ?? 0 } : (counters?.maskedChars ? { maskedChars: counters.maskedChars } : null),
                doomLoop: { nudgedCount: dlCtx.nudgedCount, trippedCount: dlCtx.trippedCount },
              },
            })
          }
          if (op === 'sessionAction') {
            const sid = typeof body?.sessionId === 'string' ? body.sessionId : ''
            const action = typeof body?.action === 'string' ? body.action : ''
            const entry = activeSessionsById.get(sid)
            if (!entry) return reply({ ok: false, error: { code: 'orchestrator/session-not-active' } })
            const wf = workflowOf(entry.session)
            if (action === 'steer-plan' && wf.phase === 'execute') {
              commitWorkflow(entry.session, { phase: 'plan', trigger: 'user-message' })
              doomLoop.resetPhase(entry.session)
              return reply({ ok: true, value: { applied: true, action } })
            }
            if (action === 'approve-plan' && wf.phase === 'plan' && wf.awaitingApproval === true) {
              commitWorkflow(entry.session, { phase: 'approve-plan' })
              doomLoop.resetPhase(entry.session)
              return reply({ ok: true, value: { applied: true, action } })
            }
            return reply({ ok: false, error: { code: 'orchestrator/invalid-session-action' } })
          }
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
