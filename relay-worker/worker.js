/**
 * Free Cloudflare Worker relay for dsh-tribrain feedback & opt-in anonymous telemetry.
 *
 * Environment bindings (configure in Cloudflare Dashboard or wrangler.toml):
 * - Secrets:
 *   - GITHUB_TOKEN    (optional, fine-grained PAT with Issues: Write on target repo)
 *   - STATS_TOKEN     (required for GET /stats)
 *   - FEISHU_WEBHOOK  (optional, Feishu/Lark bot webhook URL for instant alerts)
 * - Plain Vars:
 *   - GITHUB_REPO     (default: "165890/dsh-orchestrator")
 * - KV Namespace Binding:
 *   - TELEMETRY_KV    (stores aggregated daily metrics + rate-limit keys)
 */

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type, authorization',
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...CORS_HEADERS },
  })
}

async function readBoundedJson(request, maxBytes) {
  const len = Number(request.headers.get('content-length') || 0)
  if (len > maxBytes) return { error: 'payload-too-large', status: 413 }
  const text = await request.text()
  if (new TextEncoder().encode(text).length > maxBytes) return { error: 'payload-too-large', status: 413 }
  try {
    return { data: JSON.parse(text) }
  } catch {
    return { error: 'invalid-json', status: 400 }
  }
}

async function checkRateLimit(kv, ip, prefix, maxHits = 5, ttlSec = 600) {
  if (!kv) return true
  const key = `rl:${prefix}:${ip}`
  const cur = Number((await kv.get(key)) || '0')
  if (cur >= maxHits) return false
  await kv.put(key, String(cur + 1), { expirationTtl: ttlSec })
  return true
}

function dayKey(ts = Date.now()) {
  return new Date(ts).toISOString().slice(0, 10)
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS })
    }
    const url = new URL(request.url)
    const ip = request.headers.get('cf-connecting-ip') || 'unknown'

    if (request.method === 'POST' && url.pathname === '/feedback') {
      if (!(await checkRateLimit(env.TELEMETRY_KV, ip, 'fb', 5, 600))) {
        return json({ ok: false, error: 'rate-limited' }, 429)
      }
      const parsed = await readBoundedJson(request, 16 * 1024)
      if (parsed.error) return json({ ok: false, error: parsed.error }, parsed.status)
      const body = parsed.data ?? {}
      const id = `fb_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`
      const category = ['bug', 'slow', 'feature'].includes(body.category) ? body.category : 'bug'
      const message = String(body.message ?? '').slice(0, 3000)
      const markdown = String(body.markdown ?? '').slice(0, 8000)
      const pluginVersion = String(body.pluginVersion ?? '').slice(0, 32)
      if (!message && !markdown) return json({ ok: false, error: 'empty-feedback' }, 400)

      let issueUrl = ''
      const repo = env.GITHUB_REPO || '165890/dsh-orchestrator'
      const titleFirst = (message.split(/\r?\n/)[0] || `User ${category} report`).slice(0, 80)
      const issueBody = `${message ? `${message}\n\n` : ''}${markdown || ''}`.trim()

      if (env.GITHUB_TOKEN) {
        const ghRes = await fetch(`https://api.github.com/repos/${repo}/issues`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${env.GITHUB_TOKEN}`,
            accept: 'application/vnd.github+json',
            'user-agent': 'dsh-tribrain-relay',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            title: `[${category}] ${titleFirst}`,
            body: issueBody,
            labels: ['user-feedback', category === 'slow' ? 'performance' : (category === 'feature' ? 'enhancement' : 'bug')],
          }),
        })
        if (ghRes.ok) {
          const created = await ghRes.json()
          issueUrl = created.html_url || ''
        }
      }

      if (env.TELEMETRY_KV) {
        const record = { id, at: Date.now(), category, pluginVersion, message, markdown, issueUrl }
        await env.TELEMETRY_KV.put(`fb:${record.at}:${id}`, JSON.stringify(record), { expirationTtl: 90 * 86400 })
      }

      if (env.FEISHU_WEBHOOK) {
        const alertText = `[dsh-tribrain ${category}] ${titleFirst}\n${issueUrl || message.slice(0, 300)}`
        await fetch(env.FEISHU_WEBHOOK, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ msg_type: 'text', content: { text: alertText } }),
        }).catch(() => {})
      }

      return json({ ok: true, issueUrl, id })
    }

    if (request.method === 'POST' && url.pathname === '/telemetry') {
      if (!(await checkRateLimit(env.TELEMETRY_KV, ip, 'tm', 60, 600))) {
        return json({ ok: false, error: 'rate-limited' }, 429)
      }
      const parsed = await readBoundedJson(request, 4 * 1024)
      if (parsed.error) return json({ ok: false, error: parsed.error }, parsed.status)
      const body = parsed.data ?? {}
      const metric = body.metric ?? {}
      if (env.TELEMETRY_KV) {
        const key = `day:${dayKey()}`
        const raw = await env.TELEMETRY_KV.get(key)
        const agg = raw ? JSON.parse(raw) : {
          turns: 0,
          outcomes: {},
          presets: {},
          versions: {},
          sumDurationMs: 0,
          sumExecSteps: 0,
          fallbacks: 0,
          truncations: 0,
          gateRetries: 0,
        }
        agg.turns += 1
        const out = String(metric.outcome || 'unknown')
        agg.outcomes[out] = (agg.outcomes[out] || 0) + 1
        const preset = String(body.preset || 'unknown')
        agg.presets[preset] = (agg.presets[preset] || 0) + 1
        const ver = String(body.pluginVersion || 'unknown')
        agg.versions[ver] = (agg.versions[ver] || 0) + 1
        agg.sumDurationMs += Math.max(0, Number(metric.durationMs || 0))
        agg.sumExecSteps += Math.max(0, Number(metric.execSteps || 0))
        agg.fallbacks += Math.max(0, Number(metric.fallbackCount || 0))
        agg.truncations += Math.max(0, Number(metric.truncationHits || 0))
        agg.gateRetries += Math.max(0, Number(metric.gateRetries || 0))
        await env.TELEMETRY_KV.put(key, JSON.stringify(agg), { expirationTtl: 30 * 86400 })
      }
      return json({ ok: true })
    }

    if (request.method === 'GET' && url.pathname === '/feedback') {
      const auth = request.headers.get('authorization') || ''
      if (!env.STATS_TOKEN || auth !== `Bearer ${env.STATS_TOKEN}`) {
        return json({ ok: false, error: 'unauthorized' }, 401)
      }
      const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit') || 20)))
      const items = []
      if (env.TELEMETRY_KV) {
        const listed = await env.TELEMETRY_KV.list({ prefix: 'fb:', limit: 100 })
        const sortedKeys = (listed.keys ?? []).sort((a, b) => b.name.localeCompare(a.name)).slice(0, limit)
        for (const k of sortedKeys) {
          const raw = await env.TELEMETRY_KV.get(k.name)
          if (raw) {
            try { items.push(JSON.parse(raw)) } catch {}
          }
        }
      }
      return json({ ok: true, count: items.length, items })
    }

    if (request.method === 'GET' && url.pathname === '/stats') {
      const auth = request.headers.get('authorization') || ''
      if (!env.STATS_TOKEN || auth !== `Bearer ${env.STATS_TOKEN}`) {
        return json({ ok: false, error: 'unauthorized' }, 401)
      }
      const days = Math.min(30, Math.max(1, Number(url.searchParams.get('days') || 7)))
      const out = {}
      if (env.TELEMETRY_KV) {
        for (let i = 0; i < days; i += 1) {
          const d = dayKey(Date.now() - i * 86400_000)
          const raw = await env.TELEMETRY_KV.get(`day:${d}`)
          if (raw) out[d] = JSON.parse(raw)
        }
      }
      return json({ ok: true, days: out })
    }

    return json({ ok: false, error: 'not-found' }, 404)
  },
}
