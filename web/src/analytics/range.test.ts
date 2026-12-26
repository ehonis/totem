import { describe, expect, it } from 'vitest'
import {
  DEFAULT_VIEW, UNITS, addDays, canGoForward, checkDates, isDay, monthLabel, rangeLabel, rangeOf, readView, readable, spanLabel, step, toToday, todayIn, viewQuery, withUnit,
  type Unit, type View,
} from './range'

const TODAY = '2026-06-10'
const view = (unit: Unit, on: string | null = null, from: string | null = null): View => ({ unit, on, from, compare: true })
const days = (v: View, today = TODAY) => { const r = rangeOf(v, today); return `${r.from} ${r.to} ${r.days}` }

describe('the days a period covers', () => {
  it('ends today, and never after it', () => {
    expect(days(view('day'))).toBe('2026-06-10 2026-06-10 1')
    expect(days(view('week'))).toBe('2026-06-04 2026-06-10 7')
    expect(days(view('month'))).toBe('2026-06-01 2026-06-10 10')
    expect(days(view('30d'))).toBe('2026-05-12 2026-06-10 30')
    expect(days(view('90d'))).toBe('2026-03-13 2026-06-10 90')
    for (const { id } of UNITS) expect(rangeOf(view(id, '2027-01-01', '2026-06-01'), TODAY).to).toBe(TODAY)
  })

  it('takes whole months, of any length', () => {
    expect(days(view('month', '2026-02-11'))).toBe('2026-02-01 2026-02-28 28')
    expect(days(view('month', '2024-02-11'))).toBe('2024-02-01 2024-02-29 29')
    expect(days(view('month', '2025-12-31'))).toBe('2025-12-01 2025-12-31 31')
  })

  it('counts a week the clocks change in as seven days', () => {
    expect(days(view('week', '2026-03-10'))).toBe('2026-03-04 2026-03-10 7')
    expect(addDays('2026-03-07', 2)).toBe('2026-03-09')
    expect(addDays('2026-11-01', 1)).toBe('2026-11-02')
  })
})

describe('stepping', () => {
  it('goes back by the whole period, with no day missed or seen twice', () => {
    for (const { id } of UNITS) {
      const start = withUnit(view('30d'), id, TODAY)
      const back = rangeOf(step(start, -1, TODAY), TODAY)
      expect(addDays(back.to, 1), id).toBe(rangeOf(start, TODAY).from)
      if (id !== 'month') expect(back.days, id).toBe(rangeOf(start, TODAY).days)
    }
  })

  it('comes forward to where it was, and stops at today', () => {
    for (const { id } of UNITS) {
      const start = withUnit(view('30d'), id, TODAY)
      const again = step(step(step(start, -1, TODAY), -1, TODAY), 1, TODAY)
      expect(rangeOf(again, TODAY), id).toEqual(rangeOf(step(start, -1, TODAY), TODAY))
      expect(rangeOf(step(again, 1, TODAY), TODAY), id).toEqual(rangeOf(start, TODAY))
      expect(canGoForward(start, TODAY), id).toBe(false)
      expect(canGoForward(again, TODAY), id).toBe(true)
    }
    // Two days from today, a week forward is the last full week and not one with days to come.
    expect(days(step(view('week', '2026-06-08'), 1, TODAY))).toBe('2026-06-04 2026-06-10 7')
  })

  it('goes through months by the calendar, over a year end', () => {
    let v = view('month')
    const seen: string[] = []
    for (let i = 0; i < 7; i++) { v = step(v, -1, TODAY); seen.push(rangeLabel(v, TODAY)) }
    expect(seen).toEqual(['May', 'April', 'March', 'February', 'January', 'December 2025', 'November 2025'])
    expect(rangeLabel(step(v, 1, TODAY), TODAY)).toBe('December 2025')
  })

  it('a period that ends today still ends today tomorrow', () => {
    const v = step(step(view('week'), -1, TODAY), 1, TODAY)
    expect(v.on).toBeNull()
    expect(rangeOf(v, '2026-06-11').to).toBe('2026-06-11')
    expect(rangeOf(toToday(view('month', '2026-01-05'), TODAY), TODAY).to).toBe(TODAY)
    expect(days(toToday(view('custom', '2026-01-10', '2026-01-01'), TODAY))).toBe('2026-06-01 2026-06-10 10')
  })

  it('another length ends on the same day', () => {
    const april = view('month', '2026-04-02')
    expect(days(withUnit(april, 'week', TODAY))).toBe('2026-04-24 2026-04-30 7')
    expect(days(withUnit(april, 'custom', TODAY))).toBe('2026-04-01 2026-04-30 30')
  })
})

describe('names', () => {
  it('says the year only when it is another one', () => {
    expect(rangeLabel(view('day'), TODAY)).toBe('Today')
    expect(rangeLabel(view('day', '2026-06-09'), TODAY)).toBe('Yesterday')
    expect(rangeLabel(view('day', '2026-06-05'), TODAY)).toBe('Fri, Jun 5')
    expect(rangeLabel(view('week'), TODAY)).toBe('Jun 4 – 10')
    expect(rangeLabel(view('30d'), TODAY)).toBe('May 12 – Jun 10')
    expect(spanLabel({ from: '2025-12-28', to: '2026-01-03' }, TODAY)).toBe('Dec 28, 2025 – Jan 3, 2026')
    expect(spanLabel({ from: '2025-05-02', to: '2025-05-08' }, TODAY)).toBe('May 2 – 8, 2025')
    expect(readable('Kept since 2026-04-01, and 2026-02-31 is not a day.', TODAY)).toBe('Kept since Apr 1, and 2026-02-31 is not a day.')
  })
})

describe('chosen dates', () => {
  it('are refused with what is wrong, as the bridge would refuse them', () => {
    expect(checkDates('2026-05-01', '2026-06-10', TODAY)).toBeNull()
    expect(checkDates('2026-06-02', '2026-06-01', TODAY)).toMatch(/after the end/)
    expect(checkDates('2026-06-01', '2026-06-11', TODAY)).toMatch(/after today/)
    expect(checkDates('', '2026-06-01', TODAY)).toMatch(/Choose a start/)
    expect(checkDates('2025-05-07', TODAY, TODAY)).toBeNull()
    expect(checkDates('2025-05-06', TODAY, TODAY)).toMatch(/400 days/)
    expect(isDay('2026-02-31')).toBe(false)
  })
})

describe('the address', () => {
  it('holds every view and gives it back unchanged', () => {
    expect(viewQuery(DEFAULT_VIEW)).toBe('')
    const views = [DEFAULT_VIEW, view('day', '2026-05-01'), view('month', '2026-02-28'), { ...view('90d'), compare: false }, view('custom', '2026-05-20', '2026-05-01')]
    for (const v of views) expect(readView(viewQuery(v))).toEqual(v)
    expect(viewQuery(views[4])).toBe('?range=custom&from=2026-05-01&to=2026-05-20')
  })

  it('reads anything else as the last 30 days', () => {
    for (const bad of ['?range=decade', '?range=custom', '?range=custom&from=2026-05-20&to=2026-05-01', '?range=custom&from=x&to=2026-05-01', '?on=2026-02-31', '?range=custom&from=2020-01-01&to=2026-05-01', '?thread=abc'])
      expect(readView(bad), bad).toEqual(DEFAULT_VIEW)
  })
})

it('today is the owner’s, whatever zone the device is in', () => {
  const now = new Date('2026-06-10T03:30:00Z')
  expect(todayIn('America/New_York', now)).toBe('2026-06-09')
  expect(todayIn('Asia/Tokyo', now)).toBe('2026-06-10')
  expect(isDay(todayIn('Not/AZone', now))).toBe(true)
})

it('names a month, with its year when that is not this one', () => {
  expect(monthLabel('2026-05', TODAY)).toBe('May')
  expect(monthLabel('2025-12', TODAY)).toBe('December 2025')
})
