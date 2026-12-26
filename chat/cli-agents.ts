// chat/cli-agents.ts — another agent CLI a chat's agent runs from a shell
// (`codex exec "…"`, `agy -p "…"`), followed into its tool card.
//
// chat/subagents.ts spots the CLIs in a command (`detectAgentClis`) and tails a
// session log (`watchSessionLog`); this keeps one agent per CLI for the run:
// which card it is on, when it started and when it is over.

import { truncate } from './tools.ts'
import { AGENT_PROMPT, AGENT_SUMMARY, agentLabel, antigravitySubagentNotices, detectAgentClis, extractAgyPrompt, isClaudeAgentTool, sessionRoots, textOf, watchSessionLog } from './subagents.ts'

type CliAgent = {
  watcher: ReturnType<typeof watchSessionLog> | null
  provider: string
  bg: boolean
  lastAt: number
  commandEndedAt: number
  commandStatus: string
  // Its last answer, once read: a close that is stopping the tail then reports it.
  answer: string | null
  // Sub-agents the child started, and those it has heard back from: its own last answer waits on them.
  childrenStarted: number
  childrenHeard: Set<string>
  childrenUnknown: boolean
  // Step indexes where an `invoke_subagent` call's result will land.
  launches: Set<number>
}

/**
 * Per chat run: watches tool cards for commands that start another agent CLI,
 * and for each one tails that CLI's own log into the card. `emit` receives
 * `agent` events ({ toolId, agent, step }); `emitTool` opens and ends the card
 * of each CLI after a command's first (`<command id>.2`, …).
 *
 * A CLI run in the background outlives its command: its agent stays running
 * until its log's last answer (`isFinalRecord`), `idleMs` without a new record,
 * `logGraceMs` after the command with no log found, or the run's end.
 */
// `tail: false`: the CLI runs on another computer (docs/agent-hosts.md), so its
// session log is not on this disk; the card says there is no live log.
export function createCliAgentWatch({ emit, emitTool = null, env = process.env, log = () => {}, tail = true, idleMs = CLI_IDLE_MS, logGraceMs = CLI_LOG_GRACE_MS }: Record<string, any>) {
  const live = new Map<string, CliAgent>()
  const commands = new Map<string, string[]>() // command id → its extra cards
  const finishing = new Set() // in-flight finish() promises, awaited by close()
  let sweepTimer = null

  function open(toolId, hit, startedAt, bg) {
    const title = firstLine(hit.prompt) || (hit.source ? `Prompt from ${hit.source}` : `Ran ${agentLabel(hit.provider)}`)
    emit({ toolId, agent: { provider: hit.provider, via: 'cli', title, prompt: hit.prompt, ...(hit.model ? { model: hit.model } : {}), status: 'running', startedAt } })
    const canTail = tail && !hit.noLog && sessionRoots(hit.provider, env).length > 0
    const entry: CliAgent = { watcher: null, provider: hit.provider, bg: bg && canTail, lastAt: startedAt, commandEndedAt: 0, commandStatus: '', answer: null, childrenStarted: 0, childrenHeard: new Set(), childrenUnknown: false, launches: new Set() }
    // The prompt as the child got it, which the command may only have named
    // ("$(cat brief.txt)") or begun.
    let asked = false
    const onRecord = (r) => {
      entry.lastAt = Date.now()
      if (!asked) {
        const text = askedText(hit.provider, r)
        if (text != null) {
          asked = true
          if (text && text.length > hit.prompt.length) emit({ toolId, agent: { prompt: truncate(text, AGENT_PROMPT), title: firstLine(text) } })
        }
      }
      countChildren(entry, r)
      if (entry.bg && isFinalRecord(hit.provider, r) && entry.childrenHeard.size >= entry.childrenStarted && !entry.childrenUnknown) {
        entry.answer = finalText(hit.provider, r)
        settle(toolId, 'done', entry.answer)
      }
    }
    entry.watcher = canTail
      ? watchSessionLog({
        provider: hit.provider, prompt: hit.prompt, threadId: hit.threadId || '',
        // For explicit CLI resumes, filter by turn start time instead of seeking EOF
        // so fast records written before the first poll are not skipped.
        sinceAt: hit.threadId ? startedAt - 1000 : 0,
        startedAt, env, log, onRecord,
        onStep: (step) => emit({ toolId, step }),
        onPatch: (patch) => emit({ toolId, agent: patch }),
      })
      : null
    if (!canTail) emit({ toolId, agent: { log: hit.noLog ? 'off' : 'none' } })
    live.set(toolId, entry)
  }

  function tool(t) {
    if (!t?.id) return
    if (t.phase !== 'end') {
      if (commands.has(t.id) || t.kind !== 'command') return
      const hits = detectAgentClis(t.input || t.detail || '')
      if (!hits.length) return
      const startedAt = Date.now()
      const [first, ...more] = emitTool ? hits : hits.slice(0, 1)
      open(t.id, first, startedAt, !!(first.bg || t.background))
      const extras = more.map((hit, i) => {
        const id = `${t.id}.${i + 2}`
        emitTool({ id, phase: 'start', kind: 'agent', title: `Ran ${agentLabel(hit.provider)}`, detail: firstLine(hit.prompt) || (hit.source ? `Prompt from ${hit.source}` : '') })
        open(id, hit, startedAt, !!(hit.bg || t.background))
        return id
      })
      commands.set(t.id, extras)
      return
    }
    ended(t.id, t.status === 'error' ? 'error' : 'done', t.output || '')
  }

  // The command is over. A CLI it waited for ends with it; one it put in the
  // background goes on, even after a failure, and may outlive a steer's kill
  // (that depends on the process group the parent CLI gives its shell).
  function ended(commandId, status, output) {
    const extras = commands.get(commandId)
    if (!extras) return
    commands.delete(commandId)
    const now = Date.now()
    const soleCli = !extras.length
    for (const id of [commandId, ...extras]) {
      const entry = live.get(id)
      const goesOn = !!entry?.bg
      // An extra whose agent already answered stays done whatever the command did.
      if (id !== commandId) emitTool?.({ id, phase: 'end', status: !entry || goesOn || status === 'done' ? 'done' : 'error' })
      if (!entry) continue
      if (goesOn) { entry.commandEndedAt = now; entry.commandStatus = status; armSweep(); continue }
      live.delete(id)
      track(finish(id, entry, status, soleCli ? output : ''))
    }
  }

  function settle(id, status, summary = '') {
    const entry = live.get(id)
    if (!entry) return
    live.delete(id)
    // Not awaited: a record calls this from inside the log read that stop() waits for.
    track(finish(id, entry, status, summary))
  }

  // Background CLIs past their command: no log found in `logGraceMs` (it never
  // started, maybe because the command failed, or its log is not one we can tell
  // apart), or none written in `idleMs`.
  function armSweep() {
    if (sweepTimer) return
    sweepTimer = setInterval(() => {
      const now = Date.now()
      for (const [id, entry] of live) {
        if (!entry.commandEndedAt) continue
        if (!entry.watcher?.file && now - entry.commandEndedAt >= logGraceMs) settle(id, entry.commandStatus)
        else if (now - Math.max(entry.lastAt, entry.commandEndedAt) >= idleMs) settle(id, 'stopped')
      }
      if (![...live.values()].some((e) => e.commandEndedAt)) { clearInterval(sweepTimer); sweepTimer = null }
    }, Math.max(50, Math.min(15_000, logGraceMs / 4, idleMs / 4)))
    sweepTimer.unref?.()
  }

  function track(p) {
    finishing.add(p)
    p.finally(() => finishing.delete(p))
    return p
  }

  /** A steer interrupted the parent: the command it was running is cut off. */
  function cut(toolId) {
    ended(toolId, 'stopped', '')
  }

  async function finish(toolId, entry, status, output) {
    if (entry.watcher) await entry.watcher.stop().catch(() => {})
    // Its last answer may come in that last read of the log.
    if (entry.answer != null) { status = 'done'; output = entry.answer }
    const endedAt = Date.now()
    emit({ toolId, agent: { status, endedAt, ...(output ? { summary: truncate(output, AGENT_SUMMARY) } : {}) } })
  }

  /** The run is over: settle every delegation still open and wait for any already finishing. */
  async function close(status = 'done') {
    const open = [...live.entries()]
    live.clear()
    commands.clear()
    if (sweepTimer) { clearInterval(sweepTimer); sweepTimer = null }
    const runStatus = status === 'error' ? 'error' : status === 'stopped' ? 'stopped' : 'done'
    await Promise.all([
      ...finishing,
      ...open.map(([id, entry]) => {
        if (!entry.commandEndedAt) return finish(id, entry, runStatus, '')
        // Past its command and not answered: Totem only stops watching it.
        if (entry.watcher?.file) return finish(id, entry, 'stopped', 'Still running when the reply ended.')
        return finish(id, entry, entry.commandStatus === 'done' ? 'stopped' : entry.commandStatus, '')
      }),
    ])
  }

  return { tool, cut, close }
}

// A background CLI's log quiet this long is taken as a run that stopped.
const CLI_IDLE_MS = 20 * 60_000
// A background CLI with no log found this long after its command is settled without one.
const CLI_LOG_GRACE_MS = 60_000

// The record a CLI writes when its turn is over.
function isFinalRecord(provider, r) {
  if (provider === 'codex') return r?.type === 'event_msg' && r.payload?.type === 'task_complete'
  if (provider === 'claude') return r?.type === 'assistant' && !r.isSidechain && r.message?.stop_reason === 'end_turn'
  if (provider === 'antigravity') return r?.type === 'PLANNER_RESPONSE' && r.status === 'DONE' && !(Array.isArray(r.tool_calls) && r.tool_calls.length)
  return false
}

// The answer a final record carries, for the card's summary (Codex's comes as a step patch).
function finalText(provider, r) {
  if (provider === 'antigravity') return typeof r.content === 'string' ? r.content.trim() : ''
  if (provider === 'claude') return textOf(Array.isArray(r.message?.content) ? r.message.content.filter((b) => b?.type === 'text') : []).trim()
  return ''
}

// An Antigravity child says "waiting for the subagents" in a step that looks
// final, and answers once each has gone idle or messaged it. Claude Code's background
// agents report in a way its session log does not show, so after one only the
// idle timeout or the run's end settles it.
function countChildren(entry: CliAgent, r) {
  if (entry.provider === 'antigravity') {
    // Call j of the planner step at index n has its result at n + 1 + j.
    if (r?.type === 'PLANNER_RESPONSE' && Array.isArray(r.tool_calls)) {
      r.tool_calls.forEach((c, j) => {
        if (c?.name !== 'invoke_subagent') return
        entry.launches.add(Number(r.step_index) + 1 + j)
        entry.childrenStarted++
      })
    }
    // A launch that failed never answers.
    if (r?.type === 'GENERIC' && entry.launches.delete(Number(r.step_index)) && r.status !== 'DONE') entry.childrenStarted = Math.max(0, entry.childrenStarted - 1)
    // A child answers by going idle or by a message of its own.
    for (const n of antigravitySubagentNotices(r)) entry.childrenHeard.add(n.childId)
  } else if (entry.provider === 'claude' && r?.type === 'assistant' && Array.isArray(r.message?.content)) {
    if (r.message.content.some((b) => b?.type === 'tool_use' && isClaudeAgentTool(b.name) && b.input?.run_in_background)) entry.childrenUnknown = true
  }
}

// A session log record's prompt text if the record is the prompt, else null.
function askedText(provider, r) {
  if (provider === 'codex') {
    const p = r?.type === 'event_msg' ? r.payload : null
    if (p?.type === 'user_message') return String(p.message || '').trim()
    if (p?.type === 'item_completed' && p.item?.type === 'UserMessage') return textOf(p.item.content).trim()
    return null
  }
  if (provider === 'claude' && r?.type === 'user' && r.message && !r.isSidechain) {
    const c = r.message.content
    return (typeof c === 'string' ? c : textOf(c)).trim()
  }
  if (provider === 'antigravity' && r?.type === 'USER_INPUT' && r.content) {
    return extractAgyPrompt(r.content)
  }
  return null
}

const firstLine = (s) => truncate(String(s || '').split('\n').map((l) => l.trim()).find(Boolean) || '', 140)
