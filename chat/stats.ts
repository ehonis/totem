// Token usage for one chat reply, read from the agent CLI's own stream so the
// reply's stats panel shows what the model reported rather than an estimate.
//
// Each CLI reports it differently (captured 2026-10-07):
//   Claude Code  {type:'result', usage:{input_tokens, cache_creation_input_tokens,
//                cache_read_input_tokens, output_tokens, output_tokens_details:{thinking_tokens}},
//                total_cost_usd, duration_api_ms, ttft_ms}         one per turn; the
//                tokens are that turn's, the cost and API time the whole session's so far
//   Grok Build   {type:'result', usage:{inputTokens, outputTokens, cacheReadTokens,
//                cacheWriteTokens}, duration_api_ms}                one per run
//   Codex        {type:'turn.completed', usage:{input_tokens, cached_input_tokens,
//                output_tokens, reasoning_output_tokens}}           one per turn
//   OpenCode     {type:'step_finish', part:{tokens:{input, output, reasoning,
//                cache:{read, write}}, cost}}                       one per step
//
// Normalised: `input` is every prompt token (cached or not), `cached` the part
// read from cache, `output` every generated token, `reasoning` the part of it
// spent thinking. A field the CLI did not report stays absent, never zero.
//
// Claude's cost and API time are running totals that carry on when a session is
// resumed, so a reply is what they rose by since the reply before it. A total lower
// than the one before means the CLI started counting again, and counts whole. The
// totals themselves are kept beside the reply's own figures (`costTotalUsd`,
// `apiTotalMs`): they are what the next reply is measured from, and their presence
// says the reply's figures are already its own (`correctReplies` below).

const n = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)

/** The usage one stream event carries, or null. */
export function usageFromEvent(event) {
  if (!event || typeof event !== 'object') return null
  const u = event.usage
  if (event.type === 'result' && u && typeof u === 'object') {
    if ('input_tokens' in u || 'output_tokens' in u) {
      return {
        input: n(u.input_tokens) + n(u.cache_creation_input_tokens) + n(u.cache_read_input_tokens),
        cached: n(u.cache_read_input_tokens),
        output: n(u.output_tokens),
        ...(u.output_tokens_details?.thinking_tokens != null ? { reasoning: n(u.output_tokens_details.thinking_tokens) } : {}),
        ...(event.total_cost_usd != null ? { costTotalUsd: n(event.total_cost_usd) } : {}),
        ...(event.duration_api_ms != null ? { apiTotalMs: n(event.duration_api_ms) } : {}),
      }
    }
    return {
      input: n(u.inputTokens) + n(u.cacheReadTokens) + n(u.cacheWriteTokens),
      cached: n(u.cacheReadTokens),
      output: n(u.outputTokens),
      ...(event.duration_api_ms != null ? { apiMs: n(event.duration_api_ms) } : {}),
    }
  }
  if (event.type === 'turn.completed' && u && typeof u === 'object') {
    return {
      input: n(u.input_tokens),
      cached: n(u.cached_input_tokens),
      output: n(u.output_tokens),
      ...(u.reasoning_output_tokens != null ? { reasoning: n(u.reasoning_output_tokens) } : {}),
    }
  }
  const t = event.type === 'step_finish' ? event.part?.tokens : null
  if (t && typeof t === 'object') {
    return {
      input: n(t.input) + n(t.cache?.read) + n(t.cache?.write),
      cached: n(t.cache?.read),
      output: n(t.output) + n(t.reasoning),
      ...(t.reasoning != null ? { reasoning: n(t.reasoning) } : {}),
      ...(event.part.cost != null ? { costUsd: n(event.part.cost) } : {}),
    }
  }
  if (event.event === 'result' && event.result?.usage && typeof event.result.usage === 'object') {
    const au = event.result.usage
    return {
      input: n(au.input_tokens) + n(au.cache_read_tokens),
      cached: n(au.cache_read_tokens),
      output: n(au.output_tokens),
      ...(au.thinking_tokens != null ? { reasoning: n(au.thinking_tokens) } : {}),
      ...(event.result.duration_seconds != null ? { apiMs: Math.round(n(event.result.duration_seconds) * 1000) } : {}),
    }
  }
  return null
}

/** A Claude session's running totals; either may be missing. */
export type SessionTotals = { costTotalUsd?: number; apiTotalMs?: number }

const TOTALS = ['costTotalUsd', 'apiTotalMs'] as const
const microUsd = (v) => Math.round(v * 1e6) / 1e6
const has = (v) => typeof v === 'number' && Number.isFinite(v)

const totalsOf = (u): SessionTotals | null => {
  const out: SessionTotals = {}
  for (const k of TOTALS) if (has(u?.[k])) out[k] = u[k]
  return Object.keys(out).length ? out : null
}

/**
 * Where a session stood. `floor` is there when these totals are an old reply's figure that can
 * be too high (`severalEnds` below): the last total before it that can be relied on, or `{}`.
 */
export type SessionPoint = SessionTotals & { floor?: SessionTotals }

const below = (a: SessionTotals, b: SessionTotals) => TOTALS.some((k) => has(a[k]) && has(b[k]) && a[k]! < b[k]!)

/**
 * The point to measure `now` from, or null when the session began again. A figure that can be
 * too high was, once a later total is lower: it is held to that total, unless the total is
 * also below the last one that can be relied on, which only a new start explains.
 */
function measuredFrom(now: SessionTotals, since: SessionPoint | null): SessionTotals | null {
  if (!since) return null
  const { floor, ...at } = since
  if (!floor) return below(now, at) ? null : at
  if (below(now, floor)) return null
  for (const k of TOTALS) if (has(at[k]) && has(now[k])) at[k] = Math.min(at[k]!, now[k]!)
  return at
}

/** Where the session stands once `now` is reported or saved; `doubtful` when that can be too high. */
function standing(now: SessionTotals, since: SessionPoint | null, doubtful = false): SessionPoint {
  const { floor, ...at } = since || {}
  // Lower even than a figure that may be too high: this reply began the session again.
  const again = below(now, floor || at)
  const point: SessionPoint = again ? { ...now } : { ...at, ...now }
  if (doubtful) point.floor = again ? {} : floor || at
  return point
}

/** What a session's totals rose by, or the whole of them when it began again. */
function rise(now: SessionTotals, since: SessionPoint | null) {
  const from = measuredFrom(now, since)
  return {
    ...(has(now.costTotalUsd) ? { costUsd: microUsd(now.costTotalUsd - (from?.costTotalUsd || 0)) } : {}),
    ...(has(now.apiTotalMs) ? { apiMs: Math.round(now.apiTotalMs - (from?.apiTotalMs || 0)) } : {}),
  }
}

/** Sum two usages; either may be null. Session totals are not summed: the later one stands. */
export function addUsage(a, b) {
  if (!b) return a || null
  if (!a) return { ...b }
  const out = { ...a }
  for (const [k, v] of Object.entries(b)) out[k] = (TOTALS as readonly string[]).includes(k) ? v : (out[k] || 0) + (v as number)
  if (b.costUsd != null) out.costUsd = microUsd(out.costUsd)
  return out
}

/** A running total over a stream's events; `since` is where the resumed session's totals stood. */
export function usageTally(since: SessionPoint | null = null) {
  let total = null
  let last: SessionPoint | null = since
  return {
    add(event) {
      const usage = usageFromEvent(event)
      const now = totalsOf(usage)
      total = addUsage(total, now ? { ...usage, ...rise(now, last) } : usage)
      if (now) last = standing(now, last)
    },
    get() { return total },
  }
}

// ---- Replies already saved ------------------------------------------------
//
// Until 2026-12 a Claude reply was saved with the session's running total as its own
// cost and API time, so the tenth reply of a chat carried the price of all ten.
// Nothing rewrites those files: the figures are put right wherever a chat is read.

// An account id starts with its driver's name (providers/instances.ts). The model does not
// tell: Grok Build and OpenCode run Claude models too, and report each run's own figures.
const isClaude = (provider) => /^claude(?:$|[_-])/.test(provider || '')
const sessionOf = (m) => `${m.provider}@${m.host || ''}`

// A reply Claude ended more than once in: steered, or woken by a sub-agent. Its saved
// figure added several running totals up, so it can be too high to measure from.
const severalEnds = (m) => (m.parts || []).some((p) => p?.type === 'steer' || (p?.type === 'tool' && p.agent))

const doubtful = (m) => !totalsOf(m.stats) && severalEnds(m)

const savedTotals = (m): SessionTotals | null => {
  if (m.role !== 'assistant' || !m.stats || !isClaude(m.provider)) return null
  return totalsOf(m.stats) || totalsOf({ costTotalUsd: m.stats.costUsd, apiTotalMs: m.stats.apiMs })
}

/** Where a chat's Claude session stood after its last reply, for the reply that resumes it. */
export function sessionTotals(messages, provider, host = ''): SessionPoint | null {
  const key = sessionOf({ provider, host })
  let point: SessionPoint | null = null
  for (const m of messages) {
    const now = sessionOf(m) === key ? savedTotals(m) : null
    if (now) point = standing(now, point, doubtful(m))
  }
  return point
}

/** Where the session stood before a reply that kept its totals; null when the reply began it. */
function stoodBefore(stats): SessionTotals | null {
  const at: SessionTotals = {}
  if (has(stats.costTotalUsd)) at.costTotalUsd = microUsd(stats.costTotalUsd - (stats.costUsd || 0))
  if (has(stats.apiTotalMs)) at.apiTotalMs = stats.apiTotalMs - (stats.apiMs || 0)
  return TOTALS.some((k) => at[k]! > 0) ? at : null
}

/**
 * An old figure that can be too high, held to the lowest total the session had after it, up to
 * the first that can be relied on. A total below where the session stood before it is a new start.
 */
function held(now: SessionTotals, since: SessionTotals | null, later): SessionTotals {
  const floor = since && !below(now, since) ? since : {}
  const out = { ...now }
  for (const m of later) {
    const total = savedTotals(m)
    if (!total) continue
    const at = totalsOf(m.stats) ? stoodBefore(m.stats) : total
    if (!at || below(at, floor)) break
    for (const k of TOTALS) if (has(out[k]) && has(at[k])) out[k] = Math.min(out[k]!, at[k]!)
    if (!doubtful(m)) break
  }
  return out
}

const speed = (output, ms) => Math.round((output / (ms / 1000)) * 10) / 10

/**
 * A chat's messages with each old Claude reply's cost, API time and speed its own. Returns
 * the same array when there is nothing to put right; never edits a message it was given,
 * and correcting twice changes nothing, since the totals are then beside the figures.
 *
 * A reply that ended more than once and stands above a later total is measured only up to
 * that: their sum is right, though which of the two spent it is not known.
 */
export function correctReplies<T extends Record<string, any>>(messages: T[]): T[] {
  const last = new Map<string, SessionPoint>()
  let out = messages
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]
    let now = savedTotals(m)
    if (!now) continue
    const key = sessionOf(m)
    const since = last.get(key) || null
    if (totalsOf(m.stats)) { last.set(key, standing(now, since)); continue }
    if (severalEnds(m)) now = held(now, since, messages.slice(i + 1).filter((x) => sessionOf(x) === key))
    last.set(key, standing(now, since))
    const own = rise(now, since)
    const stats: Record<string, any> = { ...m.stats, ...now, ...own }
    if (has(own.apiMs)) {
      if (stats.output && own.apiMs >= 200) stats.tps = speed(stats.output, own.apiMs)
      else delete stats.tps
    }
    if (out === messages) out = [...messages]
    out[i] = { ...m, stats }
  }
  return out
}

/**
 * What a reply keeps: the totals plus time to first token, and output speed
 * over the time the model was generating (the API time when the CLI reports it,
 * else the whole run after the first token, which includes tool waits).
 */
export function replyStats({ usage, startedAt, firstTokenAt, endedAt, tools = 0 }) {
  const out: Record<string, any> = {}
  if (firstTokenAt && startedAt && firstTokenAt >= startedAt) out.ttftMs = firstTokenAt - startedAt
  if (usage) {
    for (const k of ['input', 'cached', 'output', 'reasoning', 'apiMs']) if (usage[k] != null) out[k] = Math.round(usage[k])
    if (usage.costUsd != null) out.costUsd = microUsd(usage.costUsd)
    if (usage.costTotalUsd != null) out.costTotalUsd = microUsd(usage.costTotalUsd)
    if (usage.apiTotalMs != null) out.apiTotalMs = Math.round(usage.apiTotalMs)
    const genMs = usage.apiMs || (firstTokenAt && endedAt ? endedAt - firstTokenAt : 0)
    if (usage.output && genMs >= 200) out.tps = speed(usage.output, genMs)
  }
  if (tools) out.tools = tools
  return Object.keys(out).length ? out : null
}
