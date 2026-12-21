/**
 * dsh-tribrain — Smart Cooldown Health Router (v3.0).
 *
 * Classifies upstream stream failures, tracks per-route health with
 * Closed -> Open (cooldown) -> Half-Open (probe) transitions, and selects
 * strictly larger context-window candidates on context overflow.
 */

export function routeIdOf(route) {
  if (route === null || typeof route !== 'object') return ''
  const provider = typeof route.provider === 'string' ? route.provider.trim() : ''
  const model = typeof route.model === 'string' ? route.model.trim() : ''
  return provider && model ? `${provider}/${model}` : ''
}

export function classifyStreamFailure(errorOrFailure) {
  const src = errorOrFailure !== null && typeof errorOrFailure === 'object' ? errorOrFailure : { message: String(errorOrFailure ?? '') }
  const code = String(src.code ?? '')
  const message = String(src.message ?? '')
  const status = Number(src.status ?? src.statusCode ?? 0)
  const combined = `${status || ''} ${code} ${message}`

  if (/abort|cancel/i.test(combined)) {
    return 'abort'
  }
  if (/context_length|context length|maximum context|too many tokens|prompt is too long|input_too_long|token limit|exceeds.*context/i.test(combined)) {
    return 'context_overflow'
  }
  if (status === 429 || status === 529 || /\b429\b|\b529\b|rate_limit|rate limit|too many requests|quota|overload|capacity/i.test(combined)) {
    return 'rate_limit'
  }
  if (
    (status === 400 || /invalid_request|bad_request|\b400\b|content_filter|safety/i.test(combined))
    && !/no_adapter|rate|quota|context|token|timeout/i.test(combined)
  ) {
    return 'client_invalid'
  }
  return 'transient_upstream'
}

export function createRouteHealthTracker(options = {}) {
  const failureThreshold = Number.isFinite(options.failureThreshold) ? Math.max(1, Math.round(options.failureThreshold)) : 2
  const rateLimitCooldownMs = Number.isFinite(options.rateLimitCooldownMs) ? Math.max(1000, Number(options.rateLimitCooldownMs)) : 90_000
  const upstreamCooldownMs = Number.isFinite(options.upstreamCooldownMs) ? Math.max(1000, Number(options.upstreamCooldownMs)) : 60_000
  const staleFailureWindowMs = Number.isFinite(options.staleFailureWindowMs) ? Math.max(1000, Number(options.staleFailureWindowMs)) : 300_000

  const entries = new Map()

  const ensureEntry = (key) => {
    let rec = entries.get(key)
    if (!rec) {
      rec = {
        consecutiveFailures: 0,
        cooldownUntil: 0,
        failureCount: 0,
        successCount: 0,
        lastReason: '',
        lastFailureAt: 0,
        lastSuccessAt: 0,
      }
      entries.set(key, rec)
    }
    return rec
  }

  const recordSuccess = (key, now = Date.now()) => {
    if (!key) return
    const rec = ensureEntry(key)
    rec.consecutiveFailures = 0
    rec.cooldownUntil = 0
    rec.successCount += 1
    rec.lastSuccessAt = now
    rec.lastReason = ''
  }

  const recordFailure = (key, kind, reason = '', now = Date.now()) => {
    if (!key) return
    if (kind === 'abort' || kind === 'client_invalid') return
    const rec = ensureEntry(key)
    if (kind === 'context_overflow') {
      rec.lastReason = String(reason || 'context_overflow').slice(0, 140)
      rec.lastFailureAt = now
      return
    }
    if (rec.lastFailureAt > 0 && now - rec.lastFailureAt > staleFailureWindowMs) {
      rec.consecutiveFailures = 0
    }
    rec.consecutiveFailures += 1
    rec.failureCount += 1
    rec.lastFailureAt = now
    rec.lastReason = String(reason || kind).slice(0, 140)
    if (rec.consecutiveFailures >= failureThreshold) {
      rec.cooldownUntil = now + (kind === 'rate_limit' ? rateLimitCooldownMs : upstreamCooldownMs)
    }
  }

  const isCooling = (key, now = Date.now()) => {
    const rec = entries.get(key)
    if (!rec) return false
    return rec.cooldownUntil > now
  }

  const orderCandidates = (candidates, now = Date.now()) => {
    if (!Array.isArray(candidates) || candidates.length <= 1) return Array.isArray(candidates) ? [...candidates] : []
    const ready = []
    const cooling = []
    for (const cand of candidates) {
      const key = routeIdOf(cand)
      if (isCooling(key, now)) cooling.push(cand)
      else ready.push(cand)
    }
    return [...ready, ...cooling]
  }

  const pickOverflowCandidate = (candidates, triedKeysSet, contextWindowMap, failedWindow) => {
    if (!Array.isArray(candidates) || candidates.length === 0) return null
    const untried = candidates.filter((c) => {
      const key = routeIdOf(c)
      return key !== '' && !triedKeysSet.has(key)
    })
    if (untried.length === 0) return null

    const getCw = (c) => {
      const key = routeIdOf(c)
      const val = contextWindowMap instanceof Map ? contextWindowMap.get(key) : contextWindowMap?.[key]
      return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : 0
    }

    const baseWin = typeof failedWindow === 'number' && Number.isFinite(failedWindow) && failedWindow > 0 ? failedWindow : 0
    if (baseWin > 0) {
      const strictlyLarger = untried.filter((c) => getCw(c) > baseWin)
      if (strictlyLarger.length > 0) {
        strictlyLarger.sort((a, b) => getCw(b) - getCw(a))
        return strictlyLarger[0]
      }
    }
    const withKnown = untried.filter((c) => getCw(c) > 0)
    if (withKnown.length > 0) {
      withKnown.sort((a, b) => getCw(b) - getCw(a))
      return withKnown[0]
    }
    return untried[0]
  }

  const snapshot = (keys = [], now = Date.now()) => {
    const out = {}
    const keySet = new Set(Array.isArray(keys) ? keys.filter(Boolean) : [])
    for (const [k, rec] of entries.entries()) {
      if (rec.cooldownUntil > now || rec.consecutiveFailures > 0) keySet.add(k)
    }
    for (const key of keySet) {
      const rec = entries.get(key)
      if (!rec) {
        out[key] = {
          state: 'healthy',
          consecutiveFailures: 0,
          remainingCooldownSec: 0,
          failureCount: 0,
          successCount: 0,
          lastReason: '',
          lastFailureAt: 0,
          lastSuccessAt: 0,
        }
        continue
      }
      const remainingMs = Math.max(0, rec.cooldownUntil - now)
      const state = remainingMs > 0
        ? 'cooldown'
        : (rec.consecutiveFailures > 0 ? 'degraded' : 'healthy')
      out[key] = {
        state,
        consecutiveFailures: rec.consecutiveFailures,
        remainingCooldownSec: Math.ceil(remainingMs / 1000),
        failureCount: rec.failureCount,
        successCount: rec.successCount,
        lastReason: rec.lastReason,
        lastFailureAt: rec.lastFailureAt,
        lastSuccessAt: rec.lastSuccessAt,
      }
    }
    return out
  }

  const clear = (key) => {
    if (typeof key === 'string' && key !== '') entries.delete(key)
    else entries.clear()
  }

  return {
    recordSuccess,
    recordFailure,
    isCooling,
    orderCandidates,
    pickOverflowCandidate,
    snapshot,
    clear,
  }
}
