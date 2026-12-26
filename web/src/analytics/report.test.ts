import { describe, expect, it } from 'vitest'
import { HUES, REST_HUE, addUp, amount, amountOf, changeOf, comparison, comparisons, habitName, inHours, largest, lineOf, missing, noteOf, paint, recordedOn, refusal, standing, ticks, unanswered, uncompared, weightOf, type Line, type Report } from './report'
import { labelled } from './plot'
import { TODAY, answer } from './testing'

const line = (total: number | null, previousTotal: number | null, extra: Partial<Line> = {}): Line => ({ id: 'x', label: 'X', unit: 'calls', total, previousTotal, ...extra })
const URL_ = '/api/analytics/activity?from=2026-05-12&to=2026-06-10&compare=previous'
const cover = (r: Report, coverage: Partial<Report['coverage']>): Report => ({ ...r, coverage: { ...r.coverage, ...coverage } })

describe('how a figure moved', () => {
  it('sets only the part that was compared against the days before', () => {
    // Today so far is 40 of the 140; the day before was compared whole.
    expect(changeOf(line(140, 100, { compared: 100 }))).toMatchObject({ now: 100, before: 100, text: 'No change' })
    expect(changeOf(line(140, 100))).toMatchObject({ text: '+40%' })
  })

  it('is not told from days that were not recorded, and 0 is a real figure', () => {
    expect(changeOf(line(5, null))).toBeNull()
    expect(changeOf(line(null, 5))).toBeNull()
    expect(changeOf(line(12, 0))).toMatchObject({ text: '+12' })
    expect(changeOf(line(0, 30))).toMatchObject({ text: '−100%' })
  })

  it('moves by an amount while the counts are small, and shares by points', () => {
    expect(changeOf(line(3, 2))).toMatchObject({ text: '+1' })
    expect(changeOf(line(80.1, 63.5, { unit: 'percent' }))).toMatchObject({ text: '+17 points' })
    expect(changeOf(line(4, 3, { unit: 'percent' }))).toMatchObject({ text: '+1 point' })
    expect(changeOf(line(3.4, 3, { unit: 'percent' }))).toMatchObject({ text: '+0.4 points' })
    expect(changeOf(line(1002, 1000))).toMatchObject({ text: '+0.2%' })
  })

  it('of a time of day is later or earlier, however near midnight', () => {
    const bed = { unit: 'minutes from midnight' }
    expect(changeOf(line(15, -10, bed))).toMatchObject({ text: '25 min later' })
    expect(changeOf(line(420, 510, bed))).toMatchObject({ text: '1.5 h earlier' })
    expect(changeOf(line(0, 0, bed))).toMatchObject({ text: 'No change' })
  })

  it('of money or power is none when both read the same, or the move reads as nothing', () => {
    expect(changeOf(line(.224, .226, { unit: 'kWh' }))).toMatchObject({ text: 'No change' })
    expect(changeOf(line(2.204, 2.206, { unit: 'usd' }))).toMatchObject({ text: 'No change' })
    expect(changeOf(line(2.196, 2.199, { unit: 'usd' }))).toMatchObject({ text: 'No change' })
    expect(changeOf(line(.221, .224, { unit: 'kWh' }))).toMatchObject({ text: 'No change' })
    expect(changeOf(line(.82, .84, { unit: 'kWh' }))).toMatchObject({ text: '−0.02 kWh' })
    expect(changeOf(line(2.5, 2.2, { unit: 'usd' }))).toMatchObject({ text: '+$0.30' })
  })

  it('puts a real move ahead of a noisy one, and leaves small ones out', () => {
    expect(weightOf(line(1300, 1000))).toBeGreaterThan(weightOf(line(26, 14)))
    expect(weightOf(line(3, 1))).toBe(0)
    expect(weightOf(line(1050, 1000))).toBe(0)
    expect(weightOf(line(5, null))).toBe(0)
  })
})

it('writes a figure as it is read, and never a missing one as 0', () => {
  expect([amount(null), amount(0), amount(1234), amount(78.4, 'percent'), amount(3.44, 'percent'), amount(.5, 'hours'), amount(0, 'hours'), amount(1500, 'ms'), amount(999_600, 'tokens')])
    .toEqual(['–', '0', '1,234', '78%', '3.4%', '30 min', '0 h', '1.5 s', '1M'])
  expect([amountOf(null, 'calls'), amountOf(1, 'replies'), amountOf(1, 'pull requests'), amountOf(2, 'replies')]).toEqual(['Not recorded', '1 reply', '1 pull request', '2 replies'])
})

describe('what was recorded', () => {
  it('tells never, outside, nothing and some apart', () => {
    for (const [mode, kind] of [['never', 'never'], ['outside', 'outside'], ['nothing', 'nothing'], ['full', 'some'], ['partly', 'some']] as const) expect(standing(answer(URL_, mode)), mode).toBe(kind)
    expect(standing(cover(answer(URL_, 'full'), { until: '2026-05-01' }))).toBe('outside')
  })

  it('names what is missing and nothing when every day is there', () => {
    expect(missing(answer(URL_, 'full'), TODAY)).toEqual([])
    expect(missing(answer(URL_, 'partly'), TODAY)).toEqual(['Records begin May 17.', 'Not recorded: May 22 – 23.', 'Recorded only from May 27: Speaker requests.'])
    const gaps = ['05-13', '05-15', '05-17', '05-19', '05-21'].map((d) => ({ from: `2026-${d}`, to: `2026-${d}` }))
    expect(missing(cover(answer(URL_, 'full'), { gaps, until: '2026-06-01' }), TODAY)).toEqual(['Last recorded Jun 1.', 'Not recorded: May 13, May 15, May 17 and 2 more stretches.'])
    expect(recordedOn(answer(URL_, 'partly'), '2026-05-22')).toBe(false)
  })

  it('says what the changes are measured against, only when something was compared', () => {
    const full = answer(URL_, 'full')
    expect(comparison(full, TODAY)).toBe('Compared with Apr 12 – May 11, up to this time on the last day. Today is left out of Habits done.')
    expect(comparison({ ...full, previous: { ...full.previous!, basis: 'complete-days' } }, TODAY)).toBe('Compared with Apr 12 – May 11. Today is left out until it is over.')
    expect(comparison(answer(URL_, 'partly'), TODAY)).toMatch(/^No comparison: some of these days/)
    // Only the rows of a list could be, by the day in a section that otherwise goes by the time.
    const rows = (basis?: 'complete-days') => ({ ...full, series: full.series.map((l) => ({ ...l, previousTotal: null })), breakdowns: { hours: [1, 2], jobs: [{ ...full.series[0], label: 'Scan', previousTotal: 3, basis }, { ...full.series[0], previousTotal: null }] } })
    expect(comparison(rows(), TODAY)).toBe('Compared with Apr 12 – May 11, up to this time on the last day. The totals have no comparison, since not everything in them was recorded on all of those days.')
    expect(comparison(rows('complete-days'), TODAY)).toMatch(/Today is left out of Scan\. The totals have no/)
    expect(comparison({ ...cover(full, { since: '2026-05-01' }), previous: null }, TODAY)).toBe('No comparison: records begin May 1, too late for the days before these.')
    expect(comparison({ ...answer('/api/analytics/activity?from=2026-06-10&to=2026-06-10'), previous: null }, TODAY)).toBe('Today is compared once it is over.')
  })

  it('says of several sections which ones compare whole days', () => {
    const [activity, habits] = [answer(URL_), answer(URL_.replace('activity', 'habits'))]
    const both = [{ label: 'Activity', report: activity }, { label: 'Habits', report: habits }]
    expect(comparisons(both, TODAY)).toBe('Compared with Apr 12 – May 11, up to this time on the last day. Today is left out of Habits.')
    expect(comparisons(both.slice(1), TODAY)).toBe('Compared with Apr 12 – May 11. Today is left out until it is over.')
    const over = (s: string) => ({ label: s, report: answer(`/api/analytics/${s}?from=2026-05-01&to=2026-05-07&compare=previous`) })
    expect(comparisons([over('activity'), over('habits')], TODAY)).toBe('Compared with Apr 24 – 30.')
    expect(comparisons([{ label: 'Activity', report: answer(URL_, 'partly') }], TODAY)).toBe('')
    const rows = { ...habits, series: habits.series.map((l) => ({ ...l, previousTotal: null })) }
    expect(comparisons([{ label: 'Habits', report: rows }], TODAY)).toBe('Compared with Apr 12 – May 11. Today is left out until it is over.')
  })

  it('tells days a source refused from what else there is to know', () => {
    const note = 'GitHub did not answer for every day; on those, pull requests are not recorded.'
    const dev = answer('/api/analytics/development?from=2026-05-12&to=2026-06-10', 'half')
    expect([refusal(dev), noteOf(dev, TODAY)]).toEqual([note, 'Repositories hidden on the Dev page are listed but left out of the total.'])
    expect(refusal(answer('/api/analytics/development?from=2026-05-12&to=2026-06-10'))).toBe('')
    expect(refusal(answer(URL_))).toBe('')
  })

  it('says a source refused only the days before these when it answered for all of these, and nothing when they are not compared', () => {
    const address = '/api/analytics/development?from=2026-05-12&to=2026-06-10'
    const refusedTo = (r: Report): Report => ({ ...r, coverage: { ...r.coverage, note: answer(address, 'half').coverage.note }, series: r.series.map((l) => ({ ...l, previousTotal: null })) })
    expect(unanswered(refusedTo(answer(`${address}&compare=previous`)))).toBe('GitHub did not answer for every day before these, so there is no comparison.')
    expect(unanswered(refusedTo(answer(address)))).toBe('')
    expect(unanswered(uncompared(refusedTo(answer(`${address}&compare=previous`))))).toBe('')
    for (const mode of ['half', 'refused'] as const) expect(unanswered(answer(`${address}&compare=previous`, mode))).toMatch(/^GitHub did not answer for every day; on those/)
    expect(unanswered(answer(address))).toBe('')
  })

  it('leaves every change out of an answer, and nothing else', () => {
    const was = answer(URL_)
    const plain = uncompared(was)
    expect([...plain.series, ...plain.breakdowns.jobs, ...plain.breakdowns.clients].filter((l) => changeOf(l))).toEqual([])
    expect(plain.breakdowns.hours).toEqual(was.breakdowns.hours)
    expect(plain.series.map((l) => l.total)).toEqual(was.series.map((l) => l.total))
    expect(lineOf(was, 'chats').previousTotal).not.toBeNull()
  })
})

it('names a habit by its group only when another has the same name', () => {
  const [group, one, two, own] = [line(1, 1, { id: 'g', label: 'Evening' }), line(1, 1, { id: 'a', label: 'Read', parentId: 'g' }), line(1, 1, { id: 'b', label: 'Read' }), line(1, 1, { id: 'c', label: 'Walk', parentId: 'g' })]
  expect([one, two, own].map((h) => habitName(h, [group, one, two, own]))).toEqual(['Read (Evening)', 'Read', 'Walk'])
})

describe('lines side by side', () => {
  it('a line keeps its hue when the others change', () => {
    const before = paint(new Map(), ['a', 'b', 'c'])
    expect([...before.values()]).toEqual(HUES.slice(0, 3))
    const after = paint(before, ['c', 'd', 'a'])
    expect([after.get('a'), after.get('c'), after.get('d')]).toEqual([HUES[0], HUES[2], HUES[1]])
    expect(paint(new Map(), ['1', '2', '3', '4', '5', '6', '7']).get('7')).toBe(REST_HUE)
  })

  it('folds the small ones into the rest without losing any', () => {
    const lines = [9, 7, 5, 3].map((n, i) => line(n, 1, { id: `${i}`, values: [n, null] }))
    const out = largest(lines, 3, 'others')
    expect(out.map((l) => [l.label, l.total])).toEqual([['X', 9], ['X', 7], ['2 others', 8]])
    expect(out[2].values).toEqual([8, null])
  })

  it('a sum is compared only when each part is, over the same days', () => {
    expect(addUp('s', 'S', 'calls', [line(5, 3), line(4, null)]).previousTotal).toBeNull()
    expect(changeOf(addUp('s', 'S', 'calls', [line(50, 20, { compared: 30 }), line(10, 10)]))).toMatchObject({ now: 40, before: 30 })
    expect(addUp('s', 'S', 'calls', [line(null, null)]).total).toBeNull()
  })
})

describe('axes', () => {
  it('start at nothing in round steps, whole for things that are counted', () => {
    expect(ticks(0)).toEqual([0, 1])
    expect(ticks(3)).toEqual([0, 1, 2, 3])
    expect(ticks(122)).toEqual([0, 50, 100, 150])
    expect(ticks(.8, false)).toEqual([0, .2, .4, .6, .8])
  })

  it('reach over every reading when they start above or below nothing', () => {
    for (const [least, most] of [[74.1, 75.9], [74, 74], [1200, 2100], [.61, .9], [-6.5, 0], [-3, 12]]) {
      const t = ticks(most, false, least)
      expect(t[0], `${least}`).toBeLessThanOrEqual(least)
      expect(t[t.length - 1], `${most}`).toBeGreaterThanOrEqual(most)
      expect(t.length).toBeLessThan(8)
    }
  })

  it('leave out a label that would run into the next', () => {
    const at = (list: number[]) => labelled(list.map((x, i) => ({ i, at: x, half: 20 })), 0, 200).map((l) => [l.i, l.anchor])
    expect(at([50, 120, 190])).toEqual([[0, 'middle'], [1, 'middle'], [2, 'end']])
    expect(at([50, 145, 190])).toEqual([[0, 'middle'], [2, 'end']])
    expect(at([5, 190])).toEqual([[0, 'start'], [1, 'end']])
  })
})

describe('amounts the reports read', () => {
  it('are times, money, power and days as people say them', () => {
    const at = 'minutes from midnight'
    expect([-15, 0, 395, 720, 1440].map((n) => amount(n, at))).toEqual(['11:45 PM', '12:00 AM', '6:35 AM', '12:00 PM', '12:00 AM'])
    expect([0, .004, 2.2, 789.4, 1234.6].map((n) => amount(n, 'usd'))).toEqual(['$0', '<$0.01', '$2.20', '$789.40', '$1,235'])
    expect([.25, 4.25, 312].map((n) => amount(n, 'kWh'))).toEqual(['0.25 kWh', '4.3 kWh', '312 kWh'])
    expect([.5, 1, 2.5].map((n) => amount(n, 'days'))).toEqual(['12 h', '1 day', '2.5 days'])
    expect(amountOf(3, 'usd')).toBe('$3.00')
    for (const unit of ['usd', 'kWh', 'days', at]) expect(amount(null, unit)).toBe('–')
  })

  it('turn minutes into hours, day by day, and leave what was not recorded', () => {
    expect(inHours(line(90, null, { unit: 'minutes', values: [60, null, 30], compared: 60 }))).toMatchObject({ unit: 'hours', total: 1.5, previousTotal: null, values: [1, null, .5], compared: 1 })
    expect(inHours(line(null, 120, { unit: 'minutes' }))).toMatchObject({ total: null, previousTotal: 2 })
  })
})
