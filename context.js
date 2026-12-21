/**
 * dsh-tribrain — Context Engineering, Doom-Loop Shield & Ground-Truth Diff (v3.0).
 *
 * - Phase-Boundary Observation Masking (preserves KV cache prefix stability)
 * - Clean Review Lens (folds noisy execution chatter while keeping tool pairing valid)
 * - Deterministic Doom-Loop & File-Thrash Shield (L1 nudge -> L2 circuit-breaker)
 * - Ground-Truth Diff Packet builder for independent adversarial review
 */
import { existsSync, readdirSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'

export const HANDOFF_TOOL_NAMES = new Set([
  'orchestrator_exit_plan',
  'orchestrator_plan_review',
  'orchestrator_review_verdict',
])

const IMAGE_STUB_TEXT = '[执行阶段历史截图已省略，请在审查阶段按需 read_image 最终成品关键截图]'

export function maskOldObservations(messages, options = {}) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { messages, changed: false, maskedCount: 0, savedChars: 0 }
  }
  const phase = typeof options.phase === 'string' ? options.phase : 'plan'
  const observationMasking = options.observationMasking !== false
  const cleanReviewLens = options.cleanReviewLens === true
  const maxToolTextChars = Number.isFinite(options.maxToolTextChars)
    ? Math.max(200, Math.round(options.maxToolTextChars))
    : 2000

  let handoffIdx = -1
  let reviewBoundaryIdx = -1
  let firstUserIdx = -1

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]
    if (firstUserIdx === -1 && msg?.role === 'user') firstUserIdx = i
    if (msg?.role === 'assistant' && Array.isArray(msg.content)) {
      for (const b of msg.content) {
        if (b?.type === 'tool-call' && HANDOFF_TOOL_NAMES.has(b.name)) {
          handoffIdx = i
        }
        if (b?.type === 'tool-call' && b.name === 'orchestrator_plan_review') {
          reviewBoundaryIdx = i
        }
      }
    }
  }

  const protectedToolIndices = new Set()
  if (handoffIdx > 0) {
    let kept = 0
    for (let i = handoffIdx - 1; i >= 0 && kept < 2; i -= 1) {
      if (messages[i]?.role === 'tool') {
        protectedToolIndices.add(i)
        kept += 1
      }
    }
  }

  const isReview = phase === 'review'
  let changed = false
  let maskedCount = 0
  let savedChars = 0

  const next = messages.map((msg, idx) => {
    if (msg === null || typeof msg !== 'object' || !Array.isArray(msg.content)) return msg
    let msgChanged = false
    let nextContent = msg.content

    // 1. Always omit execute-phase historical tool images during review before the handoff boundary.
    if (isReview && reviewBoundaryIdx > 0 && idx < reviewBoundaryIdx && msg.role === 'tool') {
      if (nextContent.some(b => b !== null && typeof b === 'object' && b.type === 'image')) {
        msgChanged = true
        nextContent = nextContent.map((b) => {
          if (b !== null && typeof b === 'object' && b.type === 'image') {
            maskedCount += 1
            return { type: 'text', text: IMAGE_STUB_TEXT }
          }
          return b
        })
      }
    }

    // 2. Clean Review Lens: collapse noisy execution-phase prose & intermediate tool text strictly between first user message and review handoff.
    if (isReview && cleanReviewLens && reviewBoundaryIdx > 0 && idx > firstUserIdx && idx < reviewBoundaryIdx) {
      if (msg.role === 'tool') {
        const mapped = nextContent.map((b) => {
          if (b !== null && typeof b === 'object' && b.type === 'text' && typeof b.text === 'string' && b.text.length > 240 && b.text !== IMAGE_STUB_TEXT) {
            const len = b.text.length
            const stub = `[洁净审查已折叠执行期中间输出 · ${len} chars]`
            savedChars += Math.max(0, len - stub.length)
            maskedCount += 1
            msgChanged = true
            return { ...b, text: stub }
          }
          return b
        })
        if (msgChanged) nextContent = mapped
      } else if (msg.role === 'assistant') {
        const mapped = nextContent.map((b) => {
          if (b !== null && typeof b === 'object' && b.type === 'text' && typeof b.text === 'string' && b.text.length > 320) {
            const len = b.text.length
            const stub = `${b.text.slice(0, 220)}… [洁净审查已折叠执行期过程说明]`
            savedChars += Math.max(0, len - stub.length)
            maskedCount += 1
            msgChanged = true
            return { ...b, text: stub }
          }
          return b
        })
        if (msgChanged) nextContent = mapped
      }
    }

    // 3. Phase-Boundary Observation Masking: fold bulky tool text strictly before last handoff (except last 2 pre-handoff tool results).
    if (observationMasking && handoffIdx > 0 && idx < handoffIdx && !protectedToolIndices.has(idx) && msg.role === 'tool') {
      const mapped = nextContent.map((b) => {
        if (b !== null && typeof b === 'object' && b.type === 'text' && typeof b.text === 'string' && b.text.length > maxToolTextChars && !b.text.startsWith('[洁净审查已折叠') && !b.text.startsWith('[早期阶段工具输出已折叠')) {
          const len = b.text.length
          const head = b.text.slice(0, 260)
          const tail = b.text.slice(-160)
          const stub = `[早期阶段工具输出已折叠 · 原长 ${len} 字符，如需细节请重读]\n${head}\n…\n${tail}`
          savedChars += Math.max(0, len - stub.length)
          maskedCount += 1
          msgChanged = true
          return { ...b, text: stub }
        }
        return b
      })
      if (msgChanged) nextContent = mapped
    }

    if (!msgChanged) return msg
    changed = true
    return { ...msg, content: nextContent }
  })

  return { messages: changed ? next : messages, changed, maskedCount, savedChars }
}

function stableNormalizeValue(val, depth = 0) {
  if (depth > 3) return '…'
  if (val === null || val === undefined) return val
  if (typeof val === 'string') {
    const collapsed = val.trim().replace(/\s+/g, ' ')
    return collapsed.length > 160 ? `${collapsed.slice(0, 160)}…` : collapsed
  }
  if (typeof val !== 'object') return val
  if (Array.isArray(val)) return val.slice(0, 10).map((item) => stableNormalizeValue(item, depth + 1))
  const sorted = {}
  for (const k of Object.keys(val).sort().slice(0, 20)) {
    sorted[k] = stableNormalizeValue(val[k], depth + 1)
  }
  return sorted
}

export function canonicalLoopKey(name, args) {
  let parsed = args
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed)
    } catch {
      return `${name}|${String(stableNormalizeValue(parsed))}`
    }
  }
  try {
    return `${name}|${JSON.stringify(stableNormalizeValue(parsed))}`
  } catch {
    return `${name}|`
  }
}

export function createDoomLoopTracker() {
  const bySession = new WeakMap()

  const ensure = (session) => {
    let st = bySession.get(session)
    if (!st) {
      st = {
        calls: [],
        nudgedCount: 0,
        trippedCount: 0,
        mutatedFiles: new Set(),
        fileMutateCounts: new Map(),
        phaseFileMutates: new Map(),
        verifyCounts: new Map(),
        slowVerifyRuns: 0,
        lastBatchAt: 0,
        lastBatchTool: '',
        batchSeq: 0,
        lastVerification: null,
      }
      bySession.set(session, st)
    }
    return st
  }

  const resetSession = (session) => {
    if (!session || typeof session !== 'object') return
    bySession.delete(session)
  }

  const resetPhase = (session) => {
    if (!session || typeof session !== 'object') return
    const st = bySession.get(session)
    if (!st) return
    st.calls = []
    st.nudgedCount = 0
    st.fileMutateCounts.clear()
    st.phaseFileMutates.clear()
    st.verifyCounts.clear()
    st.slowVerifyRuns = 0
    st.lastBatchAt = 0
    st.lastBatchTool = ''
  }

  const recordVerification = (session, info = {}) => {
    if (!session || typeof session !== 'object') return
    const st = ensure(session)
    st.lastVerification = {
      command: String(info.command ?? '').trim().slice(0, 200),
      ok: info.ok === true,
      at: Number(info.at ?? Date.now()),
    }
    if (info.ok === true) {
      st.fileMutateCounts.clear()
    }
  }

  const normalizeVerifyKey = (args) => {
    let parsed = args
    if (typeof parsed === 'string') {
      try { parsed = JSON.parse(parsed) } catch { return parsed.trim().replace(/\s+/g, ' ').slice(0, 120) }
    }
    const rawCmd = parsed && typeof parsed === 'object'
      ? (parsed.command ?? parsed.cmd ?? parsed.CommandLine ?? '')
      : ''
    return String(rawCmd).trim().replace(/\s+/g, ' ').toLowerCase().slice(0, 120)
  }

  const isReadImageTool = (name) => /^(?:read_image|view_image|inspect_image)$/i.test(name)

  const recordToolCall = (session, payload = {}) => {
    if (!session || typeof session !== 'object') return null
    const name = String(payload.name ?? '')
    if (!name || name.startsWith('orchestrator_')) return null
    const st = ensure(session)
    const isMutation = payload.isMutation === true
    const isVerification = payload.isVerification === true
    const paths = Array.isArray(payload.paths) ? payload.paths.filter(p => typeof p === 'string' && p.trim() !== '') : []
    const at = Number.isFinite(payload.at) ? Number(payload.at) : Date.now()
    const durationMs = Number.isFinite(payload.durationMs) ? Math.max(0, Number(payload.durationMs)) : 0

    if (isMutation) {
      for (const p of paths) {
        st.mutatedFiles.add(p)
        st.fileMutateCounts.set(p, (st.fileMutateCounts.get(p) ?? 0) + 1)
        st.phaseFileMutates.set(p, (st.phaseFileMutates.get(p) ?? 0) + 1)
      }
    }

    const loopKey = canonicalLoopKey(name, payload.args)
    const sameImageBatch = isReadImageTool(name)
      && st.lastBatchTool === name
      && st.lastBatchAt > 0
      && at - st.lastBatchAt <= 2000
      && st.calls.length > 0
      && st.calls[st.calls.length - 1].loopKey !== loopKey
    if (!sameImageBatch) st.batchSeq += 1
    st.lastBatchAt = at
    st.lastBatchTool = name

    st.calls.push({
      name,
      loopKey,
      isMutation,
      isVerification,
      isError: payload.isError === true,
      paths,
      batchId: st.batchSeq,
      isReadImg: isReadImageTool(name),
    })
    if (st.calls.length > 24) st.calls.shift()

    let detected = null

    // 1. Slow Verify / QA Loop: repeated expensive full verification runs inside one execute phase
    // (checked before action-loop so slow QA loops get targeted guidance instead of generic repeat warning)
    if (isVerification) {
      const vKey = normalizeVerifyKey(payload.args) || name
      const vCount = (st.verifyCounts.get(vKey) ?? 0) + 1
      st.verifyCounts.set(vKey, vCount)
      if (durationMs >= 25_000) st.slowVerifyRuns += 1
      if (st.slowVerifyRuns >= 3 || vCount >= 4) {
        const hitCount = Math.max(st.slowVerifyRuns, vCount)
        detected = {
          kind: 'slow-verify-loop',
          extreme: st.slowVerifyRuns >= 5 || vCount >= 6,
          summary: `本执行阶段已重复运行慢速全量验证/QA 命令 ${hitCount} 次`,
          detail: '请立刻停止反复重跑全套慢速 QA，先用快速定向检查汇总并一次性批量修完所有缺陷后，再跑最后 1 次全量验收。',
        }
      }
    }

    // 2. Action Loop: identical normalized tool call >= 3 in last 6, or >= 5 in last 8 (extreme)
    if (!detected) {
      const last8 = st.calls.slice(-8)
      const last6 = st.calls.slice(-6)
      const repeat8 = last8.filter(c => c.loopKey === loopKey).length
      const repeat6 = last6.filter(c => c.loopKey === loopKey).length
      if (repeat8 >= 5 || repeat6 >= 3) {
        detected = {
          kind: 'action-loop',
          extreme: repeat8 >= 5,
          summary: `工具 ${name} 在最近几步内连续重复调用 ${Math.max(repeat8, repeat6)} 次（参数高度一致）`,
          detail: `重复指纹: ${loopKey.slice(0, 180)}`,
        }
      }
    }

    // 3. File Thrash: same file mutated >= 5 times in last 10 calls OR >= 8 times cumulatively in one phase
    if (!detected && isMutation && paths.length > 0) {
      const last10 = st.calls.slice(-10)
      for (const p of paths) {
        const editsInWindow = last10.filter(c => c.isMutation && c.paths.includes(p)).length
        const phaseEdits = st.phaseFileMutates.get(p) ?? 0
        if (editsInWindow >= 5) {
          detected = {
            kind: 'file-thrash',
            extreme: editsInWindow >= 7,
            summary: `文件 ${p} 在最近 10 步内被连续修改 ${editsInWindow} 次且尚未通过验证`,
            detail: `震荡文件: ${p} (连续改动 ${editsInWindow} 次)`,
          }
          break
        }
        if (phaseEdits >= 8) {
          detected = {
            kind: 'file-thrash',
            extreme: phaseEdits >= 10,
            summary: `文件 ${p} 在本执行阶段累计被修改 ${phaseEdits} 次`,
            detail: `震荡文件: ${p} (累计改动 ${phaseEdits} 次，请停止碎片化微调并一次修透)`,
          }
          break
        }
      }
    }

    // 4. (Removed readonly-spin to avoid interrupting legitimate read/screenshot exploration)

    if (!detected) return null
    if (st.nudgedCount === 0 && !detected.extreme) {
      st.nudgedCount += 1
      return {
        kind: detected.kind,
        level: 1,
        summary: detected.summary,
        detail: detected.detail,
      }
    }
    st.trippedCount += 1
    st.nudgedCount = 0
    return {
      kind: detected.kind,
      level: 2,
      summary: detected.summary,
      detail: detected.detail,
    }
  }

  const getSessionContext = (session) => {
    const st = session && typeof session === 'object' ? bySession.get(session) : undefined
    if (!st) {
      return { mutatedFiles: [], lastVerification: null, nudgedCount: 0, trippedCount: 0 }
    }
    return {
      mutatedFiles: [...st.mutatedFiles],
      lastVerification: st.lastVerification,
      nudgedCount: st.nudgedCount,
      trippedCount: st.trippedCount,
    }
  }

  return {
    resetSession,
    resetPhase,
    recordVerification,
    recordToolCall,
    getSessionContext,
  }
}

export async function resolveGitRepoRoot(runGit, cwd, hintPaths = []) {
  if (typeof runGit !== 'function' || typeof cwd !== 'string' || cwd.trim() === '') return ''
  const baseCwd = cwd.trim()
  try {
    const top = await runGit(['rev-parse', '--show-toplevel'], baseCwd, 2000)
    if (top?.ok && typeof top.stdout === 'string' && top.stdout.trim() !== '') {
      return top.stdout.trim()
    }
  } catch {
    // Fall through to nested repo discovery
  }

  const candidates = []
  const seen = new Set()
  const addDir = (dir) => {
    if (!dir) return
    const norm = resolve(dir)
    if (norm === resolve(baseCwd) || seen.has(norm)) return
    seen.add(norm)
    candidates.push(norm)
  }

  if (Array.isArray(hintPaths) && hintPaths.length > 0) {
    for (const raw of hintPaths) {
      if (typeof raw !== 'string' || raw.trim() === '') continue
      const cleaned = raw.trim().replace(/^['"]|['"]$/g, '')
      if (!cleaned) continue
      const full = isAbsolute(cleaned) ? cleaned : join(baseCwd, cleaned)
      addDir(dirname(full))
      const rel = cleaned.replace(/\\/g, '/').replace(/^\.\//, '')
      const firstSeg = rel.split('/')[0]
      if (!isAbsolute(cleaned) && firstSeg && firstSeg !== '..' && firstSeg !== '.') {
        addDir(join(baseCwd, firstSeg))
      }
      if (existsSync(full)) {
        try {
          if (statSync(full).isDirectory()) addDir(full)
        } catch {}
      }
    }
  }

  if (candidates.length === 0) {
    try {
      const entries = readdirSync(baseCwd, { withFileTypes: true })
      const nested = []
      for (const ent of entries) {
        if (!ent.isDirectory()) continue
        const sub = join(baseCwd, ent.name)
        if (!existsSync(join(sub, '.git'))) continue
        let mtimeMs = 0
        try { mtimeMs = statSync(sub).mtimeMs } catch {}
        nested.push({ sub, mtimeMs })
      }
      nested.sort((a, b) => b.mtimeMs - a.mtimeMs)
      for (const item of nested.slice(0, 6)) addDir(item.sub)
    } catch {
      // Ignore unreadable cwd
    }
  }

  for (const dir of candidates) {
    if (!existsSync(dir)) continue
    try {
      const top = await runGit(['rev-parse', '--show-toplevel'], dir, 2000)
      if (top?.ok && typeof top.stdout === 'string' && top.stdout.trim() !== '') {
        return top.stdout.trim()
      }
    } catch {
      // Continue trying remaining candidates
    }
  }
  return ''
}

export async function collectReviewGroundTruth({ runGit, cwd, mutatedFiles = [], lastVerification = null }) {
  const sections = []
  let gitUsed = false

  if (typeof runGit === 'function' && typeof cwd === 'string' && cwd.trim() !== '') {
    try {
      const gitRoot = await resolveGitRepoRoot(runGit, cwd, mutatedFiles)
      if (gitRoot) {
        gitUsed = true
        const [statusRes, statRes, diffRes] = await Promise.all([
          runGit(['status', '--short'], gitRoot, 2500),
          runGit(['diff', '--stat'], gitRoot, 2500),
          runGit(['diff', '--unified=2', '--', '.', ':(exclude)*lock*', ':(exclude)*.min.*'], gitRoot, 2500),
        ])
        const hasStatus = Boolean(statusRes?.ok && statusRes.stdout.trim() !== '')
        if (hasStatus) {
          sections.push(`- **Git 状态**:\n\`\`\`\n${statusRes.stdout.trim().slice(0, 1200)}\n\`\`\``)
        }
        if (statRes?.ok && statRes.stdout.trim() !== '') {
          sections.push(`- **Diff 统计**:\n\`\`\`\n${statRes.stdout.trim().slice(0, 1000)}\n\`\`\``)
        }
        if (diffRes?.ok && diffRes.stdout.trim() !== '') {
          const rawDiff = diffRes.stdout.trim()
          const clippedDiff = rawDiff.length > 3200 ? `${rawDiff.slice(0, 3200)}\n…(diff 已截断)` : rawDiff
          sections.push(`- **关键源码 Diff 摘录**:\n\`\`\`diff\n${clippedDiff}\n\`\`\``)
        } else if (!hasStatus) {
          const showRes = await runGit(['show', '--stat', '--oneline', '-n', '2', 'HEAD'], gitRoot, 2500)
          if (showRes?.ok && showRes.stdout.trim() !== '') {
            sections.push(`- **最近提交摘要（工作树已提交干净）**:\n\`\`\`\n${showRes.stdout.trim().slice(0, 1600)}\n\`\`\``)
          }
        }
      }
    } catch {
      // Non-fatal: fall through to non-git summary
    }
  }

  if (!gitUsed && Array.isArray(mutatedFiles) && mutatedFiles.length > 0) {
    sections.push(`- **本轮修改文件（非 Git 目录）**: ${mutatedFiles.slice(0, 20).map(f => `\`${f}\``).join('、')}`)
  }

  if (lastVerification && typeof lastVerification === 'object' && lastVerification.command) {
    const verdict = lastVerification.ok ? '通过 (exit=0)' : '失败'
    sections.push(`- **宿主实测最近验证命令**: \`${lastVerification.command}\` → **${verdict}**`)
  } else if (sections.length > 0) {
    sections.push('- **宿主实测最近验证命令**: 宿主未观察到本轮最后一次修改后的验证命令执行记录')
  }

  if (sections.length === 0) return ''
  const combined = sections.join('\n')
  return combined.length > 5500 ? `${combined.slice(0, 5500)}\n…(事实包已截断)` : combined
}
