import test from 'node:test'
import assert from 'node:assert/strict'
import { parseRange } from './range.ts'
import { t3Usage } from './sections/t3.ts'

const tz = 'America/Chicago'
const range = parseRange({ from: '2026-05-02', to: '2026-05-03', compare: 'previous' }, { tz, now: Date.parse('2026-05-04T12:00Z') })
const fingerprint = { provider: 'claude', hostId: 'host', resolvedHomePath: '/private', volumeId: 'volume' }
const source = { fingerprint, status: 'ok', distinctSessions: 1 }
const bucket = {
  day: range.from, provider: 'claude', sourcePath: '/private', model: 'model', records: 5, unpricedRecords: 1,
  totals: { uncachedInputTokens: 10, cachedInputTokens: 30, cacheCreationTokens: 5, outputTokens: 7, reasoningTokens: 4 },
  costUsd: 2, categoryCostUsd: { input: .5, cacheRead: .25, cacheWrite: .5, output: .25 },
  cacheSavingsUsd: 1.2, pricedCachedInputTokens: 20, fastCostUsd: .8, speedPremiumUsd: .4,
}
const summary = { contractVersion: 6, timeZone: tz, sinceDay: range.from, untilDay: range.to, readAt: '2026-05-04T11:00Z',
  sources: [source], buckets: [bucket, { ...bucket, day: range.to }] }
const before = { ...summary, sinceDay: range.previous.from, untilDay: range.previous.to, buckets: [{ ...bucket, day: range.previous.from }] }
const machine = { days: 92, summaries: [summary, before] }
const ask = (machines: unknown[]) => t3Usage(range, { input: { machines } } as any)

test('matches T3 token and dollar categories, provider sessions and the preceding dates', async () => {
  const r = await ask([machine, machine])
  const line = (id: string) => r.series.find(s => s.id === id)
  assert.equal(line('tokens').total, 104)
  assert.equal(line('tokens').previousTotal, 52)
  assert.deepEqual(line('cost').values, [2, 2])
  assert.equal(line('unpriced').total, 2)
  assert.equal(r.breakdowns.pricedCache, 40)
  assert.deepEqual(r.breakdowns.sessions, { claude: 1 })
  assert.deepEqual(r.breakdowns.types, { input: 1, cacheRead: .5, cacheWrite: 1, output: .5, other: 1 })
  assert.deepEqual(r.breakdowns.speed, { standard: 2.4, fast: 1.6, ultrafast: 0 })
  assert.equal(r.breakdowns.premium, .8)
  assert.doesNotMatch(JSON.stringify(r), /private|hostId|volumeId/)
})

test('a newer partial reading adds only missing cells from the same physical source', async () => {
  const shared = { ...fingerprint, physicalSourceId: 'shared' }
  const first = { ...summary, sources: [{ ...source, fingerprint: shared }] }
  const next = { ...summary, readAt: '2026-05-04T11:30Z', sources: [{ ...source, fingerprint: { ...shared, hostId: 'other' }, status: 'partial', distinctSessions: 3 }],
    buckets: [bucket, { ...bucket, model: 'other' }] }
  const r = await ask([next, first].map(s => ({ days: 92, summaries: [s] })))
  assert.deepEqual(r.series[0].values, [4, 2])
  assert.deepEqual(r.breakdowns.sessions, { claude: 3 })
})

test('refused, wrong-zone and expired days do not become zero usage or a fair comparison', async () => {
  const unsupported = await ask([{ ...machine, summaries: [{ ...summary, contractVersion: 7 }] }])
  assert.match(unsupported.coverage.note, /supported usage version/)
  const wrong = { ...machine, summaries: [{ ...summary, timeZone: 'UTC' }] }
  const missing = await ask([null, wrong])
  assert.equal(missing.coverage.since, null)
  assert.match(missing.coverage.note, /did not answer/)
  const partial = await ask([machine, wrong])
  assert.equal(partial.breakdowns.partial, true)
  assert.equal(partial.previous, null)
  const short = await ask([{ ...machine, days: 2 }])
  assert.deepEqual(short.series[0].values, [null, 2])
  assert.equal(short.breakdowns.sessions, null)
})

test('keeps the longer history when another computer only retains two days', async () => {
  const other = { ...summary, sources: [{ ...source, fingerprint: { ...fingerprint, hostId: 'other' } }] }
  const r = await ask([machine, { days: 2, summaries: [other] }])
  assert.deepEqual(r.series[0].values, [2, 4])
  assert.equal(r.breakdowns.limitedBefore, range.to)
  assert.equal(r.previous, null)
})

test('refreshing sources and unavailable comparisons leave the selected period intact', async () => {
  const r = await ask([{ days: 92, summaries: [{ ...summary, sources: [{ ...source, refreshing: true }] }] }])
  assert.equal(r.breakdowns.partial, true)
  assert.match(r.coverage.note, /did not answer/)
  assert.equal(r.series[0].total, 4)
  const only = await ask([{ days: 92, summaries: [summary] }])
  assert.equal(only.series[0].total, 4)
  assert.equal(only.previous, null)
  assert.equal(only.breakdowns.comparisonFailed, true)
  const mixed = await ask([machine])
  assert.equal(mixed.series[0].previousTotal, null)
  assert.equal(mixed.series[1].previousTotal, 52)
})

test('a newer scan of a shared account owns its days without losing the longer history', async () => {
  const newer = { ...summary, readAt: '2026-05-04T11:30Z', buckets: [{ ...bucket, day: range.to, costUsd: 3 }] }
  const r = await ask([machine, { days: 2, summaries: [newer] }])
  assert.deepEqual(r.series[0].values, [2, 3])
  assert.equal(r.breakdowns.sessions, null)
})

test('pricing gaps on days excluded from both sides leave complete-day comparisons intact', async () => {
  const live = parseRange({ from: range.from, to: range.to, compare: 'previous' }, { tz, now: Date.parse('2026-05-03T12:00Z') })
  const summaries = [summary, before].map(s => ({ ...s, buckets: [
    { ...bucket, day: s.sinceDay, unpricedRecords: 0, pricedCachedInputTokens: 30 },
    { ...bucket, day: s.untilDay },
  ] }))
  const r = await t3Usage(live, { input: { machines: [{ days: 92, summaries }] } } as any)
  assert.equal(r.series.find(l => l.id === 'cost').previousTotal, 2)
  assert.equal(r.series.find(l => l.id === 'savings').previousTotal, 1.2)
  assert.equal(r.series.find(l => l.id === 'unpriced').total, 1)
})

test('older partial scans contribute only early days and flag incomplete history', async () => {
  const older = { ...summary, sources: [{ ...source, status: 'partial' }] }
  const r = await ask([{ days: 92, summaries: [older] }, { days: 2, summaries: [{ ...summary, readAt: '2026-05-04T11:30Z' }] }])
  assert.deepEqual(r.series[0].values, [2, 2])
  assert.equal(r.breakdowns.partial, true)
})

test('a failed comparison is retryable, a retention cutoff is not', async () => {
  const failed = await ask([{ days: 92, summaries: [summary] }])
  assert.match(failed.coverage.note, /did not answer for the comparison/)
  const short = await ask([{ days: 3, summaries: [summary] }])
  assert.equal(short.coverage.note, null)
  assert.equal(short.breakdowns.comparisonMissing, false)
  assert.equal(short.breakdowns.comparisonFailed, false)
})
