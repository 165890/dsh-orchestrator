import { execFile } from 'node:child_process'
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'

export const DEFAULT_FEEDBACK_ENDPOINT = 'https://dsh-tribrain-relay.machg-dsh.workers.dev'
export const GITHUB_ISSUES_NEW_URL = 'https://github.com/165890/dsh-orchestrator/issues/new'

export function sanitizeText(text, maxLen = 200) {
  if (typeof text !== 'string') return ''
  const cleaned = text
    .replace(/\\\\[^\s"'`<>|]+/g, '<path>')
    .replace(/[A-Za-z]:\\[^\s"'`<>|]+/g, '<path>')
    .replace(/\/(?:Users|home)\/[^\s"'`<>|]+/g, '<path>')
    .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}/g, '<redacted>')
    .replace(/(?:sk-|ghp_|gho_|github_pat_|pat_|npm_|AIza|xox[baprs]-|Bearer\s+)[A-Za-z0-9._-]{8,}/gi, '<redacted>')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>')
    .trim()
  if (cleaned.length <= maxLen) return cleaned
  return `${cleaned.slice(0, maxLen)}…`
}

export function normalizeTelemetryConfig(raw) {
  const src = raw !== null && typeof raw === 'object' ? raw : {}
  const rawEp = typeof src.endpoint === 'string' ? src.endpoint.trim().replace(/\/+$/, '') : ''
  const endpoint = /^https?:\/\/.+$/i.test(rawEp) ? rawEp : ''
  const rawId = typeof src.installId === 'string' ? src.installId.trim() : ''
  const installId = /^[a-zA-Z0-9-]{8,64}$/.test(rawId) ? rawId : ''
  return {
    enabled: src.enabled === true,
    endpoint,
    ...(installId === '' ? {} : { installId }),
  }
}

function summarizeRole(route, fallbacks) {
  if (route === null || route === undefined) return null
  return {
    provider: String(route.provider ?? ''),
    model: String(route.model ?? ''),
    ...(route.reasoningEffort ? { reasoningEffort: String(route.reasoningEffort) } : {}),
    fallbackCount: Array.isArray(fallbacks) ? fallbacks.length : 0,
  }
}

export function extractTurnMetric(wf, turnEndEvent, counters = {}) {
  const src = wf?.lastTurnSummary && typeof wf.lastTurnSummary === 'object' ? wf.lastTurnSummary : wf
  const reason = turnEndEvent?.data?.reason
  const outcome = typeof reason?.kind === 'string' && reason.kind !== '' ? reason.kind : 'completed'
  const rawCode = reason?.error?.code ?? reason?.failure?.code ?? ''
  const errorCode = typeof rawCode === 'string' && rawCode !== '' ? sanitizeText(rawCode, 40) : ''
  const startedAt = Number(counters?.startedAt ?? 0)
  const evTime = Number(turnEndEvent?.time ?? 0)
  const durationMs = startedAt > 0 && evTime >= startedAt
    ? evTime - startedAt
    : (startedAt > 0 ? Math.max(0, Date.now() - startedAt) : 0)
  let totalInput = 0
  let totalCached = 0
  let roleBreakdown
  const rawRoles = counters?.roles
  if (rawRoles && typeof rawRoles === 'object') {
    roleBreakdown = {}
    for (const key of ['planner', 'executor', 'strongExec', 'reviewer']) {
      const r = rawRoles[key]
      if (!r || !r.calls) continue
      const inp = Number(r.inputTokens ?? 0)
      const cached = Number(r.cachedInputTokens ?? 0)
      totalInput += inp
      totalCached += cached
      roleBreakdown[key] = {
        calls: Number(r.calls),
        durationMs: Math.round(Number(r.durationMs ?? 0)),
        ttftAvgMs: r.ttftCount > 0 ? Math.round(Number(r.ttftSumMs ?? 0) / r.ttftCount) : 0,
        inputTokens: Math.round(inp),
        cachedInputTokens: Math.round(cached),
        outputTokens: Math.round(Number(r.outputTokens ?? 0)),
        cacheHitRate: inp > 0 ? Math.min(100, Math.round((cached / inp) * 100)) : null,
      }
    }
    if (Object.keys(roleBreakdown).length === 0) roleBreakdown = undefined
  }
  const cacheHitRate = totalInput > 0 ? Math.min(100, Math.round((totalCached / totalInput) * 100)) : null
  return {
    at: Date.now(),
    outcome,
    ...(errorCode === '' ? {} : { errorCode }),
    handoffs: Number(src?.handoffs ?? 0),
    cycles: Number(src?.cycles ?? 0),
    planSteps: Number(src?.planSteps ?? 0),
    execSteps: Number(src?.execSteps ?? 0),
    reviewSteps: Number(src?.reviewSteps ?? 0),
    execTier: src?.execTier === 'strong' ? 'strong' : 'fast',
    reviewPolicy: src?.reviewPolicy === 'skip' || src?.reviewPolicy === 'require' ? src.reviewPolicy : 'auto',
    reviewRounds: Number(src?.reviewRounds ?? 0),
    durationMs,
    fallbackCount: Number(counters?.fallbackCount ?? 0),
    truncationHits: Number(counters?.truncationHits ?? 0),
    gateRetries: Number(counters?.gateRetries ?? 0),
    doomLoopHits: Number(counters?.doomLoopHits ?? src?.doomLoopCount ?? 0),
    maskedChars: Number(counters?.maskedChars ?? 0),
    ...(cacheHitRate === null ? {} : { cacheHitRate }),
    ...(roleBreakdown === undefined ? {} : { roleBreakdown }),
  }
}

export function buildSanitizedDiagnostics({ pluginVersion, state, effectiveContext, lastFallback, recentTurns }) {
  const s = state && typeof state === 'object' ? state : {}
  const gate = s.verificationGate && typeof s.verificationGate === 'object' ? s.verificationGate : {}
  const turns = Array.isArray(recentTurns) ? recentTurns.slice(-5) : []
  return {
    generatedAt: new Date().toISOString(),
    pluginVersion: String(pluginVersion ?? '3.0.0'),
    nodeVersion: process.version,
    platform: process.platform,
    enabled: s.enabled === true,
    preset: String(s.preset ?? 'balanced'),
    requireFinalReview: s.requireFinalReview === true,
    autoCheckpoint: s.autoCheckpoint !== false,
    limits: s.limits ?? {},
    verificationGate: {
      enabled: gate.enabled === true,
      requireShellVerification: gate.requireShellVerification !== false,
      customCommandCount: Array.isArray(gate.commands) ? gate.commands.length : 0,
      maxRetries: Number(gate.maxRetries ?? 2),
    },
    roles: {
      planner: summarizeRole(s.planner, s.plannerFallbacks),
      executor: summarizeRole(s.executor, s.executorFallbacks),
      reviewer: summarizeRole(s.reviewer, s.reviewerFallbacks),
    },
    ...(effectiveContext ? {
      effectiveContext: {
        contextWindow: effectiveContext.contextWindow ?? null,
        bottleneckRole: effectiveContext.bottleneckRole ?? null,
      },
    } : {}),
    ...(lastFallback ? {
      lastFallback: {
        role: String(lastFallback.role ?? ''),
        from: String(lastFallback.from ?? ''),
        to: String(lastFallback.to ?? ''),
        reason: sanitizeText(lastFallback.reason ?? '', 140),
        at: Number(lastFallback.at ?? 0),
      },
    } : {}),
    recentTurns: turns,
  }
}

function formatDurationHuman(ms) {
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

export function formatDiagnosticsMarkdown(diag, options = {}) {
  const lines = []
  const msg = typeof options?.message === 'string' ? sanitizeText(options.message, 2000) : ''
  const cat = typeof options?.category === 'string' ? options.category : ''
  if (cat) lines.push(`- **类型 / Category**: \`${cat}\``)
  if (msg) lines.push('', '### 问题描述 / Description', msg)
  lines.push(
    '',
    '### 运行环境与配置（已自动脱敏）',
    `- **插件版本**: \`dsh-tribrain@${diag.pluginVersion}\``,
    `- **系统 / Node**: \`${diag.platform}\` / \`${diag.nodeVersion}\``,
    `- **预设 / 总开关**: \`${diag.preset}\` / \`enabled=${diag.enabled}\` / \`finalReview=${diag.requireFinalReview}\``,
  )
  const fmtRole = (label, r) => (r
    ? `- **${label}**: \`${r.provider}/${r.model}\`${r.reasoningEffort ? ` (${r.reasoningEffort})` : ''}${r.fallbackCount > 0 ? ` · ${r.fallbackCount} fallbacks` : ''}`
    : `- **${label}**: _(未配置)_`)
  lines.push(
    fmtRole('规划模型', diag.roles?.planner),
    fmtRole('执行模型', diag.roles?.executor),
    fmtRole('审查模型', diag.roles?.reviewer),
  )
  if (diag.effectiveContext?.contextWindow) {
    lines.push(`- **有效上下文窗口**: \`${diag.effectiveContext.contextWindow}\` (瓶颈: \`${diag.effectiveContext.bottleneckRole ?? '-'}\`)`)
  }
  lines.push(`- **验证门禁**: \`enabled=${diag.verificationGate?.enabled}\`, \`customCommands=${diag.verificationGate?.customCommandCount ?? 0}\``)
  if (diag.lastFallback) {
    lines.push(`- **最近降级**: \`${diag.lastFallback.role}\` \`${diag.lastFallback.from} -> ${diag.lastFallback.to}\` (${diag.lastFallback.reason})`)
  }
  if (Array.isArray(diag.recentTurns) && diag.recentTurns.length > 0) {
    lines.push('', '### 最近回合数值指标（不含聊天内容与路径）', '| 结果 | 耗时 | 步数(规/执/审) | 缓存命中 | 执行档 | 交接 | 审查轮 | 降级/截断/门禁/死循环 |', '| --- | ---: | --- | ---: | --- | ---: | ---: | --- |')
    for (const t of diag.recentTurns) {
      const stepsText = `${t.planSteps ?? 0}/${t.execSteps ?? 0}/${t.reviewSteps ?? 0}`
      const cacheText = typeof t.cacheHitRate === 'number' ? `${t.cacheHitRate}%` : '-'
      const alerts = `${t.fallbackCount ?? 0}/${t.truncationHits ?? 0}/${t.gateRetries ?? 0}/${t.doomLoopHits ?? 0}`
      lines.push(`| ${t.outcome}${t.errorCode ? ` (${t.errorCode})` : ''} | ${formatDurationHuman(t.durationMs)} | ${stepsText} | ${cacheText} | ${t.execTier} | ${t.handoffs} | ${t.reviewRounds} | ${alerts} |`)
    }
  }
  lines.push('', '> 本诊断报告仅包含脱敏后的插件版本、模型配置与回合数值指标，不包含任何对话正文、源码或本地路径。')
  return lines.join('\n')
}

export function formatHistoryBenchmarkMarkdown(turns = []) {
  const list = Array.isArray(turns) ? turns : []
  if (list.length === 0) return '暂无多脑回合记录。'
  const totalDur = list.reduce((s, t) => s + Number(t.durationMs || 0), 0)
  const cacheItems = list.filter(t => typeof t.cacheHitRate === 'number')
  const avgCache = cacheItems.length > 0
    ? Math.round(cacheItems.reduce((s, t) => s + t.cacheHitRate, 0) / cacheItems.length)
    : null
  const lines = [
    '# dsh-tribrain 性能与健康对比报告（已脱敏）',
    `- **统计回合**: ${list.length}`,
    `- **平均耗时**: ${formatDurationHuman(totalDur / list.length)}`,
    ...(avgCache === null ? [] : [`- **平均缓存命中率**: ${avgCache}%`]),
    '',
    '| 结果 | 耗时 | 步数(规/执/审) | 缓存命中 | 档位 | 交接 | 告警(降/截/门/环) |',
    '| --- | ---: | --- | ---: | --- | ---: | --- |',
  ]
  for (const t of [...list].reverse()) {
    const stepsText = `${t.planSteps ?? 0}/${t.execSteps ?? 0}/${t.reviewSteps ?? 0}`
    const cacheText = typeof t.cacheHitRate === 'number' ? `${t.cacheHitRate}%` : '-'
    const alerts = `${t.fallbackCount ?? 0}/${t.truncationHits ?? 0}/${t.gateRetries ?? 0}/${t.doomLoopHits ?? 0}`
    lines.push(`| ${t.outcome}${t.errorCode ? ` (${t.errorCode})` : ''} | ${formatDurationHuman(t.durationMs)} | ${stepsText} | ${cacheText} | ${t.execTier} | ${t.handoffs ?? 0} | ${alerts} |`)
  }
  return lines.join('\n')
}

export function buildGitHubIssueUrl({ category = 'bug', message = '', diagMarkdown = '' }) {
  const prefixMap = { bug: '[Bug]', slow: '[Perf]', feature: '[Feature]' }
  const labelMap = { bug: 'bug', slow: 'performance', feature: 'enhancement' }
  const prefix = prefixMap[category] ?? '[Feedback]'
  const firstLine = sanitizeText(message, 80).split(/\r?\n/)[0]?.trim() ?? ''
  const title = `${prefix} ${firstLine || 'dsh-tribrain feedback'}`
  let body = diagMarkdown || sanitizeText(message, 2000)
  if (encodeURIComponent(body).length > 3800) {
    body = `${body.slice(0, 2200)}\n\n…(truncated)`
  }
  const params = new URLSearchParams({
    title,
    labels: labelMap[category] ?? 'bug',
    body,
  })
  return `${GITHUB_ISSUES_NEW_URL}?${params.toString()}`
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])
const OS_PROXY_CACHE_TTL_MS = 30_000
let osProxyCache = { at: 0, proxyUrl: '', override: '' }

function normalizeHttpProxyUrl(raw) {
  if (typeof raw !== 'string') return ''
  let val = raw.trim()
  if (val === '') return ''
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(val)) val = `http://${val}`
  try {
    const u = new URL(val)
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname) return ''
    return u.toString().replace(/\/+$/, '')
  } catch {
    return ''
  }
}

export function parseWindowsProxyServer(raw) {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (trimmed === '') return ''
  if (trimmed.includes('=')) {
    const entries = trimmed.split(';').map((s) => s.trim()).filter(Boolean)
    const map = {}
    for (const entry of entries) {
      const idx = entry.indexOf('=')
      if (idx <= 0) continue
      const scheme = entry.slice(0, idx).trim().toLowerCase()
      const addr = entry.slice(idx + 1).trim()
      if (addr !== '') map[scheme] = addr
    }
    const picked = map.https ?? map.http ?? ''
    return picked === '' ? '' : normalizeHttpProxyUrl(picked)
  }
  return normalizeHttpProxyUrl(trimmed)
}

export function shouldBypassProxy(targetUrl, noProxyList = '') {
  let host = ''
  try {
    host = new URL(targetUrl).hostname.toLowerCase()
  } catch {
    return true
  }
  if (host === '' || LOOPBACK_HOSTS.has(host)) return true
  if (typeof noProxyList !== 'string' || noProxyList.trim() === '') return false
  const patterns = noProxyList.split(/[,;]/).map((s) => s.trim().toLowerCase()).filter(Boolean)
  for (const pat of patterns) {
    if (pat === '*') return true
    if (pat === '<local>') {
      if (!host.includes('.')) return true
      continue
    }
    const cleanPat = pat.replace(/:\d+$/, '')
    if (cleanPat === '') continue
    if (host === cleanPat) return true
    if (cleanPat.startsWith('*.')) {
      const suffix = cleanPat.slice(1)
      if (host.endsWith(suffix) || host === cleanPat.slice(2)) return true
    } else if (cleanPat.startsWith('.')) {
      if (host.endsWith(cleanPat) || host === cleanPat.slice(1)) return true
    }
  }
  return false
}

function execFileText(cmd, args, timeout = 1500) {
  return new Promise((resolve) => {
    execFile(cmd, args, { encoding: 'utf8', timeout }, (err, stdout) => {
      resolve(err ? '' : String(stdout ?? ''))
    })
  })
}

async function readOsProxyCached() {
  const now = Date.now()
  if (now - osProxyCache.at < OS_PROXY_CACHE_TTL_MS) return osProxyCache
  let proxyUrl = ''
  let override = ''
  if (process.platform === 'win32') {
    const out = await execFileText('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'])
    const enableMatch = out.match(/ProxyEnable\s+REG_DWORD\s+(0x[0-9a-fA-F]+|\d+)/i)
    const enabled = enableMatch ? Number(enableMatch[1]) === 1 : false
    if (enabled) {
      const srvMatch = out.match(/ProxyServer\s+REG_SZ\s+([^\r\n]+)/i)
      if (srvMatch?.[1]) proxyUrl = parseWindowsProxyServer(srvMatch[1])
      const ovrMatch = out.match(/ProxyOverride\s+REG_SZ\s+([^\r\n]+)/i)
      if (ovrMatch?.[1]) override = ovrMatch[1].trim()
    }
  } else if (process.platform === 'darwin') {
    const out = await execFileText('scutil', ['--proxy'])
    if (/HTTPSEnable\s*:\s*1/.test(out)) {
      const h = out.match(/HTTPSProxy\s*:\s*(\S+)/)?.[1]
      const p = out.match(/HTTPSPort\s*:\s*(\d+)/)?.[1]
      if (h && p) proxyUrl = normalizeHttpProxyUrl(`${h}:${p}`)
    } else if (/HTTPEnable\s*:\s*1/.test(out)) {
      const h = out.match(/HTTPProxy\s*:\s*(\S+)/)?.[1]
      const p = out.match(/HTTPPort\s*:\s*(\d+)/)?.[1]
      if (h && p) proxyUrl = normalizeHttpProxyUrl(`${h}:${p}`)
    }
  }
  osProxyCache = { at: now, proxyUrl, override }
  return osProxyCache
}

export async function detectSystemProxy(targetUrl) {
  let target
  try {
    target = new URL(targetUrl)
  } catch {
    return ''
  }
  const envNoProxy = process.env.NO_PROXY || process.env.no_proxy || ''
  if (shouldBypassProxy(targetUrl, envNoProxy)) return ''
  const envCandidates = target.protocol === 'https:'
    ? [process.env.HTTPS_PROXY, process.env.https_proxy, process.env.HTTP_PROXY, process.env.http_proxy]
    : [process.env.HTTP_PROXY, process.env.http_proxy]
  for (const cand of envCandidates) {
    const normalized = normalizeHttpProxyUrl(cand)
    if (normalized !== '') return normalized
  }
  const osProxy = await readOsProxyCached()
  if (osProxy.proxyUrl === '') return ''
  if (shouldBypassProxy(targetUrl, osProxy.override)) return ''
  return osProxy.proxyUrl
}

function safeParseJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

async function postJsonDirect(targetUrl, bodyStr, timeoutMs) {
  const res = await fetch(targetUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: bodyStr,
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await res.text().catch(() => '')
  return {
    ok: res.ok,
    status: res.status,
    text,
    json: safeParseJson(text),
  }
}

function postJsonViaProxy(targetUrl, proxyUrl, bodyStr, timeoutMs) {
  const target = new URL(targetUrl)
  const proxy = new URL(proxyUrl)
  const targetPort = target.port ? Number(target.port) : (target.protocol === 'https:' ? 443 : 80)
  const proxyPort = proxy.port ? Number(proxy.port) : (proxy.protocol === 'https:' ? 443 : 80)
  const proxyAuth = (proxy.username || proxy.password)
    ? `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}`
    : ''

  return new Promise((resolve, reject) => {
    let settled = false
    let activeReq = null
    let activeSocket = null
    const timer = setTimeout(() => {
      finishError(new Error('timeout'))
    }, timeoutMs)

    const cleanup = () => {
      clearTimeout(timer)
    }
    const finishOk = (val) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(val)
    }
    const finishError = (err) => {
      if (settled) return
      settled = true
      cleanup()
      try { activeReq?.destroy() } catch {}
      try { activeSocket?.destroy() } catch {}
      reject(err)
    }

    if (target.protocol === 'http:') {
      const headers = {
        host: target.host,
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(bodyStr),
        ...(proxyAuth ? { 'proxy-authorization': proxyAuth } : {}),
      }
      const req = http.request({
        host: proxy.hostname,
        port: proxyPort,
        method: 'POST',
        path: targetUrl,
        headers,
      }, (res) => {
        let data = ''
        res.on('data', (c) => { data += c })
        res.on('end', () => {
          const status = res.statusCode ?? 0
          finishOk({ ok: status >= 200 && status < 300, status, text: data, json: safeParseJson(data) })
        })
        res.on('error', finishError)
      })
      activeReq = req
      req.on('error', finishError)
      req.write(bodyStr)
      req.end()
      return
    }

    const connectReq = http.request({
      host: proxy.hostname,
      port: proxyPort,
      method: 'CONNECT',
      path: `${target.hostname}:${targetPort}`,
      headers: {
        host: `${target.hostname}:${targetPort}`,
        ...(proxyAuth ? { 'proxy-authorization': proxyAuth } : {}),
      },
    })
    activeReq = connectReq
    connectReq.on('error', finishError)
    connectReq.on('connect', (res, socket) => {
      activeSocket = socket
      socket.on('error', finishError)
      if (res.statusCode !== 200) {
        finishError(new Error(`Proxy CONNECT HTTP ${res.statusCode}`))
        return
      }
      const tlsSocket = tls.connect({ socket, servername: target.hostname })
      activeSocket = tlsSocket
      tlsSocket.on('error', finishError)
      const hreq = https.request({
        hostname: target.hostname,
        port: targetPort,
        path: `${target.pathname}${target.search}`,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(bodyStr),
          connection: 'close',
        },
        createConnection: () => tlsSocket,
      }, (hres) => {
        let data = ''
        hres.on('data', (c) => { data += c })
        hres.on('end', () => {
          const status = hres.statusCode ?? 0
          finishOk({ ok: status >= 200 && status < 300, status, text: data, json: safeParseJson(data) })
        })
        hres.on('error', finishError)
      })
      activeReq = hreq
      hreq.on('error', finishError)
      hreq.write(bodyStr)
      hreq.end()
    })
    connectReq.end()
  })
}

function isTransientProxyError(err) {
  const code = String(err?.code ?? '')
  const msg = String(err?.message ?? '')
  return /ECONNRESET|socket disconnected|EPIPE|ETIMEDOUT|hang up/i.test(`${code} ${msg}`)
}

export async function postJson(targetUrl, payload, options = {}) {
  const timeoutMs = Number(options.timeoutMs ?? 10000)
  const bodyStr = JSON.stringify(payload)
  const proxyUrl = options.proxyUrl !== undefined ? options.proxyUrl : await detectSystemProxy(targetUrl)
  if (proxyUrl !== '') {
    try {
      return await postJsonViaProxy(targetUrl, proxyUrl, bodyStr, timeoutMs)
    } catch (proxyErr) {
      if (isTransientProxyError(proxyErr)) {
        await new Promise((r) => setTimeout(r, 300))
        try {
          return await postJsonViaProxy(targetUrl, proxyUrl, bodyStr, timeoutMs)
        } catch (retryErr) {
          proxyErr = retryErr
        }
      }
      try {
        return await postJsonDirect(targetUrl, bodyStr, Math.min(timeoutMs, 6000))
      } catch (directErr) {
        const proxyMsg = String(proxyErr?.message ?? proxyErr)
        const directMsg = String(directErr?.message ?? directErr)
        if (/abort|timeout/i.test(directMsg) && !/abort|timeout/i.test(proxyMsg)) {
          throw new Error(`proxy: ${proxyMsg}; direct: ${directMsg}`)
        }
        throw directErr ?? proxyErr
      }
    }
  }
  return postJsonDirect(targetUrl, bodyStr, timeoutMs)
}

function optionsViaProxy(targetUrl, proxyUrl, timeoutMs) {
  const target = new URL(targetUrl)
  const proxy = new URL(proxyUrl)
  const targetPort = target.port ? Number(target.port) : (target.protocol === 'https:' ? 443 : 80)
  const proxyPort = proxy.port ? Number(proxy.port) : (proxy.protocol === 'https:' ? 443 : 80)
  const proxyAuth = (proxy.username || proxy.password)
    ? `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}`
    : ''

  return new Promise((resolve, reject) => {
    let settled = false
    let activeReq = null
    let activeSocket = null
    const timer = setTimeout(() => {
      finishError(new Error('timeout'))
    }, timeoutMs)

    const cleanup = () => {
      clearTimeout(timer)
    }
    const finishOk = (val) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(val)
    }
    const finishError = (err) => {
      if (settled) return
      settled = true
      cleanup()
      try { activeReq?.destroy() } catch {}
      try { activeSocket?.destroy() } catch {}
      reject(err)
    }

    if (target.protocol === 'http:') {
      const req = http.request({
        host: proxy.hostname,
        port: proxyPort,
        method: 'OPTIONS',
        path: targetUrl,
        headers: {
          host: target.host,
          ...(proxyAuth ? { 'proxy-authorization': proxyAuth } : {}),
        },
      }, (res) => {
        res.resume()
        res.on('end', () => finishOk(res.statusCode ?? 0))
        res.on('error', finishError)
      })
      activeReq = req
      req.on('error', finishError)
      req.end()
      return
    }

    const connectReq = http.request({
      host: proxy.hostname,
      port: proxyPort,
      method: 'CONNECT',
      path: `${target.hostname}:${targetPort}`,
      headers: {
        host: `${target.hostname}:${targetPort}`,
        ...(proxyAuth ? { 'proxy-authorization': proxyAuth } : {}),
      },
    })
    activeReq = connectReq
    connectReq.on('error', finishError)
    connectReq.on('connect', (res, socket) => {
      activeSocket = socket
      socket.on('error', finishError)
      if (res.statusCode !== 200) {
        finishError(new Error(`Proxy CONNECT HTTP ${res.statusCode}`))
        return
      }
      const tlsSocket = tls.connect({ socket, servername: target.hostname })
      activeSocket = tlsSocket
      tlsSocket.on('error', finishError)
      const hreq = https.request({
        hostname: target.hostname,
        port: targetPort,
        path: `${target.pathname}${target.search}`,
        method: 'OPTIONS',
        headers: { connection: 'close' },
        createConnection: () => tlsSocket,
      }, (hres) => {
        hres.resume()
        hres.on('end', () => finishOk(hres.statusCode ?? 0))
        hres.on('error', finishError)
      })
      activeReq = hreq
      hreq.on('error', finishError)
      hreq.end()
    })
    connectReq.end()
  })
}

export async function probeRelay(baseUrl, options = {}) {
  const startedAt = Date.now()
  const cleanBase = String(baseUrl ?? '').trim().replace(/\/+$/, '')
  if (!/^https?:\/\/.+$/i.test(cleanBase)) {
    return { ok: false, status: 0, latencyMs: 0, viaProxy: false, detail: 'invalid endpoint URL' }
  }
  const targetUrl = `${cleanBase}/feedback`
  const timeoutMs = Number(options.timeoutMs ?? 8000)
  const proxyUrl = options.proxyUrl !== undefined ? options.proxyUrl : await detectSystemProxy(targetUrl)

  if (proxyUrl !== '') {
    try {
      const status = await optionsViaProxy(targetUrl, proxyUrl, timeoutMs)
      return {
        ok: status >= 200 && status < 400,
        status,
        latencyMs: Date.now() - startedAt,
        viaProxy: true,
        detail: status >= 200 && status < 400 ? 'ok' : `HTTP ${status}`,
      }
    } catch (proxyErr) {
      try {
        const res = await fetch(targetUrl, {
          method: 'OPTIONS',
          signal: AbortSignal.timeout(Math.min(timeoutMs, 5000)),
        })
        const status = res.status
        return {
          ok: status >= 200 && status < 400,
          status,
          latencyMs: Date.now() - startedAt,
          viaProxy: false,
          detail: status >= 200 && status < 400 ? 'ok' : `HTTP ${status}`,
        }
      } catch (directErr) {
        const msg = `${proxyErr?.message ?? proxyErr}; direct: ${directErr?.message ?? directErr}`
        return {
          ok: false,
          status: 0,
          latencyMs: Date.now() - startedAt,
          viaProxy: true,
          detail: sanitizeText(msg, 120),
        }
      }
    }
  }

  try {
    const res = await fetch(targetUrl, {
      method: 'OPTIONS',
      signal: AbortSignal.timeout(timeoutMs),
    })
    const status = res.status
    return {
      ok: status >= 200 && status < 400,
      status,
      latencyMs: Date.now() - startedAt,
      viaProxy: false,
      detail: status >= 200 && status < 400 ? 'ok' : `HTTP ${status}`,
    }
  } catch (err) {
    return {
      ok: false,
      status: 0,
      latencyMs: Date.now() - startedAt,
      viaProxy: false,
      detail: sanitizeText(String(err?.message ?? err), 120),
    }
  }
}
