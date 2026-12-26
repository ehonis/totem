import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { usageFromEvent, usageTally, addUsage, replyStats, correctReplies, sessionTotals } from './stats.ts'
import { createThreadStore, normalizeMessage } from './store.ts'

// Final events as each CLI printed them on 2026-10-07 (trimmed to the fields read).
const CLAUDE = { type: 'result', result: 'hi', total_cost_usd: 0.061093, duration_api_ms: 1459, usage: { input_tokens: 10, cache_creation_input_tokens: 29921, cache_read_input_tokens: 0, output_tokens: 38, output_tokens_details: { thinking_tokens: 31 } } }
const CURSOR = { type: 'result', subtype: 'success', duration_ms: 2171, duration_api_ms: 2171, result: 'hi', usage: { inputTokens: 11286, outputTokens: 22, cacheReadTokens: 3840, cacheWriteTokens: 0 } }
const CODEX = { type: 'turn.completed', usage: { input_tokens: 15129, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 5, reasoning_output_tokens: 0 } }
const OPENCODE = { type: 'step_finish', part: { tokens: { input: 900, output: 40, reasoning: 10, cache: { read: 100, write: 0 } }, cost: 0.002 } }

test('each CLI\'s usage reads into one shape', () => {
  assert.deepEqual(usageFromEvent(CLAUDE), { input: 29931, cached: 0, output: 38, reasoning: 31, costTotalUsd: 0.061093, apiTotalMs: 1459 })
  assert.deepEqual(usageFromEvent(CURSOR), { input: 15126, cached: 3840, output: 22, apiMs: 2171 })
  assert.deepEqual(usageFromEvent(CODEX), { input: 15129, cached: 0, output: 5, reasoning: 0 })
  assert.deepEqual(usageFromEvent(OPENCODE), { input: 1000, cached: 100, output: 50, reasoning: 10, costUsd: 0.002 })
})

test('events without usage are ignored', () => {
  for (const e of [null, {}, { type: 'result', result: 'x' }, { type: 'assistant', usage: { input_tokens: 5 } }, { type: 'step_finish', part: {} }]) {
    assert.equal(usageFromEvent(e), null)
  }
})

test('a run with several turns (steers, steps) sums them', () => {
  const tally = usageTally()
  tally.add({ type: 'thread.started' })
  tally.add(OPENCODE)
  tally.add(OPENCODE)
  assert.deepEqual(tally.get(), { input: 2000, cached: 200, output: 100, reasoning: 20, costUsd: 0.004 })
  assert.equal(addUsage(null, null), null)
  assert.deepEqual(addUsage(null, { output: 3 }), { output: 3 })
})

test('reply stats: first token, speed over API time, else over the run after the first token', () => {
  const tally = usageTally()
  tally.add(CLAUDE)
  const claude = replyStats({ usage: tally.get(), startedAt: 1000, firstTokenAt: 2300, endedAt: 2500, tools: 2 })
  assert.equal(claude.ttftMs, 1300)
  assert.equal(claude.tps, 26) // 38 tokens over 1.459 s of API time
  assert.equal(claude.tools, 2)
  assert.equal(claude.costUsd, 0.061093)
  const codex = replyStats({ usage: { input: 100, cached: 0, output: 500 }, startedAt: 0, firstTokenAt: 1000, endedAt: 6000 })
  assert.equal(codex.tps, 100)
  // Nothing reported, nothing measured: no stats at all rather than zeros.
  assert.equal(replyStats({ usage: null, startedAt: 0, firstTokenAt: 0, endedAt: 10 }), null)
})

test('the thread store keeps effort and stats, and drops junk', () => {
  const out = normalizeMessage({ id: 'a', role: 'assistant', content: 'hi', createdAt: 1, effort: 'high', stats: { tps: 42.5, cached: 0, output: 'lots', input: -1, bogus: 3 } })
  assert.equal(out.effort, 'high')
  assert.deepEqual(out.stats, { cached: 0, tps: 42.5 })
  assert.equal(normalizeMessage({ id: 'b', role: 'assistant', content: '', createdAt: 1, stats: { bogus: 1 } }).stats, undefined)
})

test('Antigravity result events normalize tokens, cached input, thinking and API duration', () => {
  const u = usageFromEvent({
    event: 'result',
    result: {
      status: 'SUCCESS',
      duration_seconds: 2.5,
      usage: { input_tokens: 2248, cache_read_tokens: 14457, output_tokens: 97, thinking_tokens: 58 },
    },
  })
  assert.deepEqual(u, { input: 16705, cached: 14457, output: 97, reasoning: 58, apiMs: 2500 })
})

// ---- Claude's running totals --------------------------------------------------

const result = (cost: number, ms: number, output = 100) => ({ type: 'result', total_cost_usd: cost, duration_api_ms: ms, usage: { input_tokens: 1, output_tokens: output } })

test('a resumed Claude session: a reply is what the totals rose by, across every result it ends with', () => {
  const tally = usageTally({ costTotalUsd: 1, apiTotalMs: 60_000 })
  tally.add(result(1.25, 65_000))
  tally.add(result(1.5, 71_000)) // steered: a second turn in the same reply
  const { costUsd, apiMs, output, costTotalUsd, apiTotalMs } = tally.get()
  assert.deepEqual({ costUsd, apiMs, output, costTotalUsd, apiTotalMs }, { costUsd: 0.5, apiMs: 11_000, output: 200, costTotalUsd: 1.5, apiTotalMs: 71_000 })
  const stats = replyStats({ usage: tally.get(), startedAt: 0, firstTokenAt: 0, endedAt: 0 })
  assert.equal(stats.tps, 18.2, '200 tokens over 11 s, not over the 71 s the session has run')
})

test('a total lower than the one before counts whole: the CLI started counting again', () => {
  const tally = usageTally({ costTotalUsd: 5, apiTotalMs: 90_000 })
  tally.add(result(0.2, 95_000)) // only one of the two dropped: both began again
  assert.equal(tally.get().costUsd, 0.2)
  assert.equal(tally.get().apiMs, 95_000)
})

const old = (costUsd: number, apiMs: number, more: Record<string, any> = {}) => ({ role: 'assistant', provider: 'claude', stats: { output: 100, costUsd, apiMs, tps: 1, ttftMs: 5 }, ...more })
const costs = (messages: any[]) => correctReplies(messages).map((m) => m.stats?.costUsd)

test('replies saved with the session\'s total are given their own cost, time and speed', () => {
  const messages: any[] = [old(0.1, 2_000), { role: 'user' }, old(0.3, 6_000), old(0.7, 8_000), old(0.2, 1_000), old(0.25, 3_000)]
  const before = structuredClone(messages)
  const fixed = correctReplies(messages)
  assert.deepEqual(fixed.map((m) => m.stats?.costUsd), [0.1, undefined, 0.2, 0.4, 0.2, 0.05])
  assert.deepEqual(fixed.map((m) => m.stats?.apiMs), [2_000, undefined, 4_000, 2_000, 1_000, 2_000])
  assert.deepEqual(fixed.map((m) => m.stats?.tps), [50, undefined, 25, 50, 100, 50])
  assert.equal(fixed[0].stats.ttftMs, 5, 'the rest of its figures stay')
  assert.deepEqual(messages, before, 'the messages handed in are not edited')
  assert.deepEqual(correctReplies(fixed), fixed, 'correcting twice changes nothing')
})

test('accounts, computers and other CLIs are each measured on their own', () => {
  assert.deepEqual(costs([old(1, 1000), old(2, 2000, { provider: 'claude_work' }), old(3, 3000, { host: 'laptop' }), old(1.5, 1500)]), [1, 2, 3, 0.5])
  // Every other CLI already reports the run's own figures.
  const opencode = [{ role: 'assistant', provider: 'opencode', stats: { costUsd: 0.5 } }, { role: 'assistant', provider: 'opencode', stats: { costUsd: 0.6 } }]
  assert.equal(correctReplies(opencode), opencode, 'nothing to put right: the same array')
})

test('a reply saved after the fix is left alone, and the next old one is measured from its total', () => {
  const fresh = old(0.2, 2_000, { stats: { costUsd: 0.2, apiMs: 2_000, costTotalUsd: 1.2, apiTotalMs: 12_000 } })
  assert.deepEqual(costs([old(1, 10_000), fresh, old(1.5, 13_000)]), [1, 0.2, 0.3])
})

test('an old steered reply that added totals up is held to the next reply\'s total', () => {
  // Two results at $1.0 and $1.4 were saved as $2.4; the reply after stood at $1.6.
  const steered = old(2.4, 24_000, { parts: [{ type: 'steer' }] })
  assert.deepEqual(costs([old(0.8, 8_000), steered, old(1.6, 16_000)]), [0.8, 0.8, 0])
  assert.deepEqual(costs([steered]), [2.4], 'with nothing after it, there is nothing to hold it to')
})

test('where a session stands comes from its own last reply, old or new', () => {
  const messages = [old(1, 10_000), old(3, 5_000, { provider: 'claude_work' }), { role: 'user' }]
  assert.deepEqual(sessionTotals(messages, 'claude'), { costTotalUsd: 1, apiTotalMs: 10_000 })
  assert.deepEqual(sessionTotals(messages, 'claude_work'), { costTotalUsd: 3, apiTotalMs: 5_000 })
  assert.equal(sessionTotals(messages, 'claude', 'laptop'), null)
  assert.equal(sessionTotals(messages, 'codex'), null)
})

const steered = { parts: [{ type: 'steer' }] }
const woken = { parts: [{ type: 'tool', agent: { status: 'done' } }] }
const api = (usd: number) => Math.round(usd * 10_000)
/** The reply that resumes a chat's session, saved as the bridge does; `ends` are the totals Claude reported in it. */
const resumed = (messages: any[], ...ends: number[]) => {
  const tally = usageTally(sessionTotals(messages, 'claude'))
  for (const usd of ends) tally.add(result(usd, api(usd)))
  return { role: 'assistant', provider: 'claude', parts: [], stats: replyStats({ usage: tally.get(), startedAt: 0, firstTokenAt: 1, endedAt: 9 }) }
}
const sum = (messages: any[]) => Math.round(correctReplies(messages).reduce((n, m) => n + m.stats.costUsd, 0) * 1e6) / 1e6

test('the first reply after an old steered or woken one is not charged for the whole session', () => {
  const oldAt = (usd: number, more = {}) => old(usd, api(usd), more)
  // What the session stood at after each reply; an old reply that ended twice was saved with both added up.
  for (const more of [steered, woken]) {
    const before = [oldAt(1), oldAt(1.5 + 2, more)]
    const next = resumed(before, 2.3)
    assert.deepEqual([next.stats.costUsd, next.stats.apiMs, next.stats.costTotalUsd], [0, 0, 2.3], 'a drop to $2.30 is not a new start: the session stood at $1 or more')
    assert.deepEqual(correctReplies([...before, next]).map((m) => [m.stats.costUsd, m.stats.apiMs]), [[1, 10_000], [1.3, 13_000], [0, 0]])
    const then = resumed([...before, next], 2.5)
    assert.equal(then.stats.costUsd, 0.2)
    assert.equal(sum([...before, next, then]), 2.5)
  }
  // The new reply ends twice itself; two old ones in a row; one with nothing before it.
  const twice = [oldAt(1), oldAt(3.5, steered)]
  assert.equal(sum([...twice, resumed(twice, 2.3, 2.6)]), 2.6)
  const row = [oldAt(1), oldAt(3.5, steered), oldAt(5.5, woken)]
  assert.equal(sum([...row, resumed(row, 3.3)]), 3.3)
  assert.equal(sum([...row, oldAt(3.3)]), 3.3, 'and the same between old replies')
  const alone = [oldAt(3.5, steered)]
  assert.equal(sum([...alone, resumed(alone, 2.3)]), 2.3)
})

test('a total below the last one to rely on is a new start, and counts whole', () => {
  const before = [old(1, 10_000), old(3.5, 35_000, steered)]
  const next = resumed(before, 0.4)
  assert.deepEqual([next.stats.costUsd, next.stats.apiMs], [0.4, 4_000])
  assert.deepEqual(costs([...before, next]), [1, 2.5, 0.4], 'and the old reply is not held to it')
  // The steered reply began again itself ($0.30, then $0.50): what follows is measured from there.
  const again = [old(1, 10_000), old(0.8, 8_000, steered)]
  assert.equal(resumed(again, 0.6).stats.costUsd, 0)
  assert.equal(sum([...again, resumed(again, 0.6)]), 1.6)
})

test('the thread store hands out each reply\'s own cost, and leaves the file as it was', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'reply-cost-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const saves: string[] = []
  const store = createThreadStore({ dir, onSave: (id) => saves.push(id) })
  const file = join(dir, 'c.json')
  writeFileSync(file, JSON.stringify({ id: 'c', messages: [old(1, 1_000, { id: 'a', createdAt: 1 }), old(1.5, 2_000, { id: 'b', createdAt: 2 })] }))
  const before = readFileSync(file, 'utf8')
  const seen = (thread: any) => thread.messages.map((m: any) => m.stats.costUsd)
  assert.deepEqual(seen(await store.get('c')), [1, 0.5])
  assert.deepEqual(seen((await store.list())[0]), [1, 0.5])
  assert.deepEqual(seen(await store.page('c', { turns: 5 })), [1, 0.5])
  assert.equal(readFileSync(file, 'utf8'), before)
  assert.deepEqual(saves, [], 'a read is not a save')
  // Saving it for another reason keeps the figures as they were recorded.
  assert.deepEqual(seen(await store.put('c', { title: 'Renamed' })), [1, 0.5])
  assert.deepEqual(seen(JSON.parse(readFileSync(file, 'utf8'))), [1, 1.5])
  assert.deepEqual(saves, ['c'])
})
