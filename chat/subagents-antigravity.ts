// chat/subagents-antigravity.ts — Antigravity (`agy`) transcript parsing and
// native `invoke_subagent` lifecycle tracking.
//
// Extracted from chat/subagents.ts and bridge.ts so spawnAntigravityStream
// stays thin and the sub-agent state machine is unit-testable without booting
// a bridge.

import { fileURLToPath } from 'node:url'
import { truncate, resultText, chatToolFromAntigravity } from './tools.ts'

const STEP_TEXT = 4000
const STEP_INPUT = 2000
const STEP_OUTPUT = 3000
const AGENT_SUMMARY = 6000
const CLOCK_SLACK_MS = 5000

const clipStep = (s) => {
  const out = { ...s }
  if (out.text) out.text = truncate(out.text, STEP_TEXT)
  if (out.input) out.input = truncate(out.input, STEP_INPUT)
  if (out.output) out.output = truncate(out.output, STEP_OUTPUT)
  if (out.detail) out.detail = truncate(out.detail, 400)
  return out
}

const toolStep = (id, card, extra = {}) => clipStep({
  id, kind: 'tool', title: card.title, ...(card.detail ? { detail: card.detail } : {}),
  ...(card.kind ? { tool: card.kind } : {}), ...(card.server ? { server: card.server } : {}),
  ...(card.input ? { input: card.input } : {}), ...extra,
})

// Antigravity (`agy`) stores tool call args in transcript.jsonl as JSON-encoded strings.
function decodeAgyArgs(raw) {
  if (!raw || typeof raw !== 'object') return {}
  const out = {}
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string') {
      try { out[k] = JSON.parse(v) } catch { out[k] = v }
    } else out[k] = v
  }
  return out
}

function cleanAgyOutput(text) {
  return String(text || '').replace(/^(?:(?:Created|Completed) At:[^\n]*\n)+/, '').trim()
}

/** Extract the human prompt from an Antigravity `USER_INPUT` or subagent `SYSTEM_MESSAGE`. */
export function extractAgyPrompt(content) {
  const text = String(content || '')
  const req = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(text)
  if (req) return req[1].trim()
  const msg = /\[Message\][^\n]*?\bcontent=([\s\S]*?)(?:\n<\/SYSTEM_MESSAGE>|$)/.exec(text)
  if (msg) return msg[1].trim()
  return text.trim()
}

/**
 * One line of an Antigravity (`agy`) `transcript.jsonl` as agent steps and facts.
 * Each `PLANNER_RESPONSE` at `step_index` N lists its `tool_calls`, whose `GENERIC`
 * results follow at `step_index` N+1, N+2, … in order, so matching ids fold cleanly.
 */
export function antigravityRecordSteps(record, at = Date.now()) {
  const steps = []
  const patch: Record<string, any> = {}
  if (!record || typeof record !== 'object') return { steps, patch }
  const ts = Date.parse(record.created_at || '') || at
  const idx = Number.isFinite(record.step_index) ? record.step_index : 0
  if (record.type === 'PLANNER_RESPONSE') {
    if (typeof record.model === 'string' && record.model.trim()) patch.model = record.model.trim()
    const tokens = (Number(record.input_tokens) || 0) + (Number(record.cache_read_tokens) || 0) + (Number(record.output_tokens) || 0)
    if (tokens > 0) patch.tokens = tokens
    if (typeof record.thinking === 'string' && record.thinking.trim()) {
      steps.push(clipStep({ id: `agy:${idx}:thinking`, kind: 'thinking', text: record.thinking.trim(), at: ts }))
    }
    // Skip content from a failed API response (e.g. "unexpected EOF") so it does
    // not overwrite the sub-agent's answer.
    if (record.status !== 'ERROR' && typeof record.content === 'string' && record.content.trim()) {
      steps.push(clipStep({ id: `agy:${idx}:text`, kind: 'text', text: record.content.trim(), at: ts }))
    }
    if (Array.isArray(record.tool_calls)) {
      record.tool_calls.forEach((tc, j) => {
        const name = String(tc?.name || 'tool')
        const card = chatToolFromAntigravity({
          step_index: idx + 1 + j,
          tool_name: name,
          tool_info: { name, parameters: decodeAgyArgs(tc?.args) },
        }, 'start')
        steps.push(toolStep(`agy:${idx + 1 + j}`, card, { status: 'running', at: ts }))
      })
    }
  } else if (record.type === 'GENERIC') {
    const failed = record.status === 'ERROR' || record.status === 'CANCELED' || Boolean(record.error)
    const output = failed ? String(record.error || cleanAgyOutput(record.content)) : cleanAgyOutput(record.content)
    steps.push(clipStep({
      id: `agy:${idx}`,
      kind: 'tool',
      status: failed ? 'error' : 'done',
      ...(output ? { output } : {}),
      endedAt: ts,
    }))
  }
  return { steps, patch }
}

/**
 * Subagent notices inside an Antigravity parent's `SYSTEM_MESSAGE` transcript record.
 * - `sender=system` idle/failure notices are terminal (`terminal: true`).
 * - `sender=<childId>` direct messages via `send_message` are non-terminal
 *   (`terminal: false`): they update the child's progress/summary without stopping
 *   its watcher, so any follow-up work or later failure is still recorded.
 */
export function antigravitySubagentNotices(record) {
  if (record?.type !== 'SYSTEM_MESSAGE' || typeof record.content !== 'string') return []
  // Greedy outer match preserves replies that quote `</SYSTEM_MESSAGE>`.
  const inner = /<SYSTEM_MESSAGE>([\s\S]*)<\/SYSTEM_MESSAGE>/.exec(record.content)?.[1] ?? record.content
  // Split only on complete transcript message headers so literal "[Message] ..." in a body stays intact.
  const chunks = inner.split(/(?:^|\n)(?=\[Message\]\s+timestamp=\S+\s+sender=\S+\s+[^\n]*?\bcontent=)/).filter((c) => c.trim().startsWith('[Message]'))
  const out = []
  for (const chunk of chunks) {
    // Non-greedy before `content=` so a first line mentioning `content=` stays intact.
    const m = /^\[Message\][^\n]*?\bsender=([^\s]+)\s+[^\n]*?\bcontent=([\s\S]*)$/.exec(chunk.trim())
    if (!m) continue
    const sender = m[1].trim()
    const body = m[2].trim()
    if (sender === 'system') {
      const idle = /^Subagent\s+([0-9a-f-]+)\s+has gone idle\.(?:\s*This was the subagent's most recent response:\s*([\s\S]*))?$/i.exec(body)
      if (idle) {
        out.push({ childId: idle[1], terminal: true, error: false, summary: (idle[2] || '').trim() })
        continue
      }
      const fail = /^Subagent\s+([0-9a-f-]+)\s+(?:failed|errored|was stopped|stopped|terminated|exited|crashed)[\s.:,-]*([\s\S]*)$/i.exec(body)
      if (fail) {
        out.push({ childId: fail[1], terminal: true, error: true, summary: (fail[2] || body).trim() })
      }
    } else if (/^[0-9a-f]{8}-[0-9a-f-]{8,}$/i.test(sender)) {
      out.push({ childId: sender, terminal: false, error: false, summary: body })
    }
  }
  return out
}

const filePathFromUri = (uri) => {
  if (typeof uri !== 'string' || !uri.startsWith('file://')) return ''
  try { return fileURLToPath(uri) } catch { return '' }
}

const firstLine = (s) => truncate(String(s || '').split('\n').map((l) => l.trim()).find(Boolean) || '', 200)

/**
 * Per Antigravity turn: tracks native `invoke_subagent` calls, tails each child's
 * `transcript.jsonl`, listens for terminal/progress notices in the parent's
 * transcript, and settles every open child when the turn finishes.
 */
export function createAntigravitySubagentWatch({
  idPrefix = 'agy',
  startedAt = Date.now(),
  env = process.env,
  onAgent = null,
  onTool = null,
  onActivity = null,
  watchSessionLog,
  log = () => {},
}) {
  const started = new Map() // toolId -> entry
  const byChildId = new Map() // child conversation_id -> entry
  const pendingNotices = new Map() // childId -> notices seen before child launch registered
  let sessionId = ''
  let parentLog = null

  const emitTool = (t) => onTool?.(t)
  const emitAgent = (ev) => onAgent?.(ev)
  const emitActivity = (a) => onActivity?.(a)

  const settle = (entry, status, summaryText = '') => {
    if (entry.settled) return
    entry.settled = true
    const summary = summaryText || entry.lastMessage || entry.lastText || ''
    emitAgent({
      toolId: entry.toolId,
      agent: { status, endedAt: Date.now(), ...(summary ? { summary: truncate(summary, AGENT_SUMMARY) } : {}) },
    })
    emitTool({
      id: entry.toolId,
      phase: 'end',
      status: status === 'done' ? 'done' : 'error',
      ...(summary ? { output: resultText(summary) } : {}),
    })
  }

  const applyNotice = (child, notice) => {
    if (!child || child.settled || child.settling) return
    if (!notice.terminal) {
      if (notice.summary) {
        child.lastMessage = notice.summary
        emitAgent({ toolId: child.toolId, agent: { progress: firstLine(notice.summary) } })
      }
      return
    }
    const status = notice.error ? 'error' : 'done'
    if (child.watcher) {
      const w = child.watcher
      child.watcher = null
      // Mark settling immediately so a second notice never double-stops.
      child.settling = w.stop().catch(() => {}).finally(() => settle(child, status, notice.summary))
    } else {
      settle(child, status, notice.summary)
    }
  }

  const onParentRecord = (r) => {
    const recTime = Date.parse(r?.created_at || '')
    if (Number.isFinite(recTime) && recTime < startedAt - CLOCK_SLACK_MS) return
    for (const notice of antigravitySubagentNotices(r)) {
      const child = byChildId.get(notice.childId)
      if (child) {
        applyNotice(child, notice)
      } else {
        const slot = pendingNotices.get(notice.childId) || { progress: null, terminal: null }
        if (notice.terminal) { if (!slot.terminal) slot.terminal = notice }
        else slot.progress = notice
        pendingNotices.set(notice.childId, slot)
      }
    }
  }

  // Always read from the start (filtering by childId + startedAt) so a fast child
  // on a resumed chat never races past `fromEnd`.
  const ensureParentLog = () => {
    if (parentLog || !onAgent || !sessionId) return
    parentLog = watchSessionLog({
      provider: 'antigravity', threadId: sessionId, startedAt, env, log, onRecord: onParentRecord,
    })
  }

  function session(id) {
    if (!id || id === sessionId) return
    sessionId = id
    if (byChildId.size) ensureParentLog()
  }

  function flush() {
    parentLog?.flush?.()
  }

  /** Handle one `step_update` containing `subagent_info.subagents`. */
  function step(su) {
    const subs = Array.isArray(su?.subagent_info?.subagents) ? su.subagent_info.subagents : null
    if (!subs?.length) return false
    const failed = su.state === 'ERROR'
    const launched = su.state === 'DONE'
    subs.forEach((sub, i) => {
      const toolId = i === 0 ? `${idPrefix}-${su.step_index ?? 0}` : `${idPrefix}-${su.step_index ?? 0}-${i}`
      const title = sub.role || sub.type_name || 'Subagent'
      const prompt = sub.initial_prompt || ''
      let entry = started.get(toolId)
      if (!entry) {
        entry = { toolId, childId: '', settled: false, lastText: '', lastMessage: '', watcher: null, settling: null }
        started.set(toolId, entry)
        emitActivity(`Ran a sub-agent: ${title}`)
        emitTool({
          id: toolId, phase: 'start', kind: su.tool_name || 'invoke_subagent',
          title: 'Ran a sub-agent', detail: title, ...(prompt ? { input: truncate(prompt, 4000) } : {}),
        })
        emitAgent({
          toolId,
          agent: {
            provider: 'antigravity', via: 'subagent', name: sub.type_name || '',
            title, prompt, status: 'running', startedAt: Date.now(),
          },
        })
      }
      if (failed) {
        const errInfo = su.tool_info?.error
        const errText = errInfo ? (typeof errInfo === 'string' ? errInfo : errInfo.message || JSON.stringify(errInfo)) : ''
        settle(entry, 'error', errText)
        return
      }
      if (launched) {
        const childId = sub.conversation_id || ''
        if (childId && !entry.childId) {
          entry.childId = childId
          byChildId.set(childId, entry)
        }
        const logPath = filePathFromUri(sub.log_uri)
        if (onAgent && !entry.watcher && !entry.settled && !entry.settling && (logPath || childId)) {
          entry.watcher = watchSessionLog({
            provider: 'antigravity', threadId: childId, logPath, startedAt, env, log,
            onStep: (s) => {
              if (s.kind === 'text' && s.text) entry.lastText = s.text
              emitAgent({ toolId, step: s })
            },
            onPatch: (patch) => emitAgent({ toolId, agent: patch }),
          })
          ensureParentLog()
        }
        if (childId && pendingNotices.has(childId)) {
          const slot = pendingNotices.get(childId)
          pendingNotices.delete(childId)
          if (slot.progress) applyNotice(entry, slot.progress)
          if (slot.terminal) applyNotice(entry, slot.terminal)
        }
      }
    })
    return true
  }

  /** Drain all watchers and settle any children still running when the turn ends. */
  async function close({ stopped = false, timedOut = false, turnFailed = false, sawResult = false } = {}) {
    await parentLog?.stop().catch(() => {})
    pendingNotices.clear()
    await Promise.all([...started.values()].map((e) => e.settling).filter(Boolean))
    let agentsOut = 0
    for (const entry of started.values()) {
      if (entry.watcher) {
        const w = entry.watcher
        entry.watcher = null
        await w.stop().catch(() => {})
      }
      if (entry.settled) continue
      const aborted = Boolean(stopped || timedOut || turnFailed || !sawResult)
      if (aborted) {
        agentsOut += 1
        settle(entry, turnFailed ? 'error' : 'stopped')
      } else {
        settle(entry, 'done')
      }
    }
    return agentsOut
  }

  return { session, step, flush, close }
}
