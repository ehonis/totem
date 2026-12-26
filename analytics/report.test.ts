// Run with: node --test analytics/report.test.ts
//
// The days a request covers, and what every section says about them.
import test from 'node:test'
import assert from 'node:assert/strict'
import { MIN_DAYS, risesTogether } from './insights.ts'
import { dayStart, localClock, parseRange } from './range.ts'
import { createReport } from './report.ts'

const TZ = 'America/New_York'
const at = (iso: string) => Date.parse(iso)
/** 3pm on 10 June, local. */
const NOW = at('2026-06-10T19:00:00Z')
const range = (from: string, to: string, compare: string | null = 'previous', now = NOW) => parseRange({ from, to, compare }, { now, tz: TZ })

test('a range is refused when it is not days, reversed, in the future or over 400 days', () => {
  const refused = (from: any, to: any, why: RegExp, compare?: string) =>
    assert.throws(() => parseRange({ from, to, compare }, { now: NOW, tz: TZ }), (e: any) => e.status === 400 && why.test(e.message), `${from}..${to}`)
  refused(null, '2026-06-10', /YYYY-MM-DD/)
  refused('2026-02-30', '2026-06-10', /YYYY-MM-DD/)
  refused('2026-06-1', '2026-06-10', /YYYY-MM-DD/)
  refused('2026-06-05', '2026-06-04', /after/)
  refused('2026-06-05', '2026-06-11', /future/)
  refused('2025-05-06', '2026-06-10', /400/) // 401 days
  refused('2026-06-01', '2026-06-10', /compare/, 'year')
  assert.equal(range('2025-05-07', '2026-06-10').days, 400)
  // Tomorrow in UTC, still today where the owner is.
  assert.equal(range('2026-06-10', '2026-06-10', null, at('2026-06-11T03:30:00Z')).partial, true)
  refused('2026-06-10', '2026-06-11', /future/)
})

test('the previous period is as many days, ending the day before', () => {
  assert.deepEqual(range('2026-06-04', '2026-06-10').previous, { from: '2026-05-28', to: '2026-06-03' })
  assert.equal(range('2026-06-04', '2026-06-10', null).previous, null)
})

test('weeks the clocks change in have their seven days, and each day its own hours', () => {
  const spring = range('2026-03-05', '2026-03-11')
  assert.deepEqual(spring.dates, ['2026-03-05', '2026-03-06', '2026-03-07', '2026-03-08', '2026-03-09', '2026-03-10', '2026-03-11'])
  assert.equal(new Set(range('2025-10-30', '2025-11-05').dates).size, 7)
  const hours = (day: string, next: string) => (dayStart(next, TZ) - dayStart(day, TZ)) / 3_600_000
  assert.deepEqual([hours('2026-03-08', '2026-03-09'), hours('2025-11-02', '2025-11-03'), hours('2026-06-01', '2026-06-02')], [23, 25, 24])
  const clock = localClock(TZ)
  assert.deepEqual(clock(at('2026-03-09T03:59:00Z')), { day: '2026-03-08', hour: 23, minute: 23 * 60 + 59 })
  assert.deepEqual(clock(at('2026-03-09T04:00:00Z')).day, '2026-03-09')
  // Both 1:30s of the night they go back are that one day, at that time of day.
  assert.deepEqual([clock(at('2025-11-02T05:30:00Z')), clock(at('2025-11-02T06:30:00Z'))], Array(2).fill({ day: '2025-11-02', hour: 1, minute: 90 }))
  assert.equal(dayStart('2026-06-01', 'Asia/Kathmandu'), at('2026-05-31T18:15:00Z'))
})

test('a day before anything was recorded is null, a quiet one is 0', () => {
  const report = createReport(range('2026-06-04', '2026-06-08'), { since: '2026-06-05', until: '2026-06-07' })
  report.series('n', 'N', 'times').add('2026-06-06', 3)
  const out = report.done()
  assert.deepEqual(out.series[0].values, [null, 0, 3, 0, null])
  assert.equal(out.series[0].total, 3)
  assert.deepEqual(out.coverage, { since: '2026-06-05', until: '2026-06-07', gaps: [], note: null })

  const never = createReport(range('2026-06-04', '2026-06-08'))
  never.series('n', 'N', 'times')
  assert.deepEqual([never.done().series[0].total, never.done().series[0].values], [null, [null, null, null, null, null]])
  assert.equal(never.done().previous, null)
})

test('a day missed in between is a gap, not a 0, and nothing is compared across one', () => {
  const missed = new Set(['2026-06-05', '2026-06-06'])
  const build = (from: string, to: string) => {
    const report = createReport(range(from, to), { since: '2026-01-01', recorded: (day) => !missed.has(day) })
    const line = report.series('n', 'N', 'times')
    for (const day of ['2026-05-30', '2026-06-04', '2026-06-08']) line.add(day, 2)
    return report.done()
  }
  const out = build('2026-06-04', '2026-06-08')
  assert.deepEqual(out.series[0].values, [2, null, null, 0, 2])
  assert.deepEqual(out.coverage.gaps, [{ from: '2026-06-05', to: '2026-06-06' }])
  assert.equal(out.series[0].previousTotal, null)
  assert.equal(build('2026-06-07', '2026-06-08').series[0].previousTotal, null, 'the gap is in the earlier two days')
  assert.equal(build('2026-06-01', '2026-06-04').series[0].previousTotal, 2)
})

test('today is set against the earlier period cut at this time of day', () => {
  const report = createReport(range('2026-06-09', '2026-06-10'), { since: '2026-01-01' })
  const line = report.series('n', 'N', 'times')
  line.add('2026-06-10', 5, { minute: 60 })
  line.add('2026-06-07', 10, { minute: 23 * 60 }) // a whole day: counts
  line.add('2026-06-08', 100, { minute: 15 * 60 }) // 3pm, as now
  line.add('2026-06-08', 1000, { minute: 15 * 60 + 1 }) // later than now
  const out = report.done()
  assert.deepEqual([out.series[0].total, out.series[0].previousTotal], [5, 110])
  assert.deepEqual(out.previous, { from: '2026-06-07', to: '2026-06-08', basis: 'same-time' })
  // The same days once they are over are compared whole.
  const whole = createReport(range('2026-06-08', '2026-06-09'), { since: '2026-01-01' })
  whole.series('n', 'N', 'times').add('2026-06-07', 1, { minute: 23 * 60 })
  assert.deepEqual([whole.done().series[0].previousTotal, whole.done().previous!.basis], [1, 'full'])
})

test('a figure with no time of day is compared over complete days only', () => {
  const build = (from: string, to: string) => {
    const report = createReport(range(from, to), { since: '2026-01-01', basis: 'complete-days' })
    const line = report.series('n', 'N', 'times')
    for (const [day, n] of [['2026-06-10', 1], ['2026-06-09', 20], ['2026-06-08', 300], ['2026-06-07', 4000]] as const) line.add(day, n)
    return report.done()
  }
  const { series: [line], previous } = build('2026-06-09', '2026-06-10')
  // The total still holds today; what is set against the earlier day is yesterday alone.
  assert.deepEqual([line.total, line.compared, line.previousTotal, previous!.basis], [21, 20, 4000, 'complete-days'])
  const today = build('2026-06-10', '2026-06-10')
  assert.deepEqual([today.series[0].previousTotal, today.previous], [null, null], 'today alone has no complete day')
})

test('nothing is compared with a period from before it was recorded', () => {
  const report = createReport(range('2026-06-04', '2026-06-08'), { since: '2026-06-01' })
  const line = report.series('n', 'N', 'times')
  line.add('2026-06-02', 5)
  const out = report.done()
  assert.deepEqual([out.series[0].previousTotal, out.previous], [null, null])

  const later = createReport(range('2026-06-04', '2026-06-08'), { since: '2026-01-01' })
  later.series('a', 'A', 'times', { since: '2026-06-06' })
  later.series('b', 'B', 'times', { compareFrom: '2026-06-02' })
  later.series('c', 'C', 'times', { since: null })
  const [a, b, c] = later.done().series
  assert.deepEqual([a.values, a.since, a.previousTotal], [[null, null, 0, 0, 0], '2026-06-06', null])
  assert.deepEqual([b.values, b.previousTotal], [[0, 0, 0, 0, 0], null])
  assert.deepEqual([c.values, c.total], [[null, null, null, null, null], null])
})

test('means, medians and peaks of a day with nothing are null, never 0', () => {
  const report = createReport(range('2026-06-07', '2026-06-08'), { since: '2026-01-01' })
  for (const kind of ['mean', 'median', 'max'] as const) {
    const line = report.series(kind, kind, 'ms', { kind })
    for (const v of [1, 2, 9]) line.add('2026-06-08', v)
    line.add('2026-06-05', -4)
  }
  assert.deepEqual(report.done().series.map((s) => [s.values, s.total, s.previousTotal]), [[[null, 4], 4, -4], [[null, 2], 2, -4], [[null, 9], 9, -4]])
})

test('a finding needs its days and a real tendency, and says how many days it rests on', () => {
  const say = (pairs: [number, number][]) => risesTogether({ id: 'x', pairs, text: (n) => `${n} days` })
  const rising = (n: number) => Array.from({ length: n }, (_, i): [number, number] => [i, i + (i % 3)])
  assert.deepEqual(say(rising(MIN_DAYS)), { id: 'x', text: `${MIN_DAYS} days`, n: MIN_DAYS })
  assert.equal(say(rising(MIN_DAYS - 1)), null, 'too few days')
  assert.equal(say(rising(60).map(([a, b]) => [a, -b])), null, 'they fall together')
  assert.equal(say(rising(60).map(([a], i) => [a, (i * 37) % 11])), null, 'no more than chance')
  assert.equal(say(rising(60).map(([a]) => [a, 0])), null, 'one side never varies')
})

