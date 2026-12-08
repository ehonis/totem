import { afterEach, describe, expect, it } from 'vitest'

import { addDays, dateKey, dateLabel, dueChange, dueDateChoices, dueMark, dueText, dueTone, dueWhenRank, isDayKey } from './format'

// Monday 14 September 2026, 15:06 local.
const NOW = new Date(2026, 8, 14, 15, 6)

const ORIGINAL_TZ = process.env.TZ
afterEach(() => {
  if (ORIGINAL_TZ === undefined) delete process.env.TZ
  else process.env.TZ = ORIGINAL_TZ
})
/** New York, checked: its clocks spring forward on 8 March 2026 and fall back on 1 November. */
function inNewYork() {
  process.env.TZ = 'America/New_York'
  const offsets = [new Date(2026, 0, 15, 12).getTimezoneOffset(), new Date(2026, 6, 15, 12).getTimezoneOffset()]
  expect(offsets, 'the runtime must honour TZ for these tests to mean anything').toEqual([300, 240])
}

describe('day keys', () => {
  it('addDays steps calendar days, across months, years and both clock changes', () => {
    inNewYork()
    expect(addDays('2026-11-04', 1)).toBe('2026-11-05')
    expect(addDays('2026-11-30', 1)).toBe('2026-12-01')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
    expect(addDays('2026-03-07', 1)).toBe('2026-03-08')
    expect(addDays('2026-03-08', 1)).toBe('2026-03-09')
    expect(addDays('2026-11-01', 1)).toBe('2026-11-02')
    expect(addDays('2026-10-25', 14)).toBe('2026-11-08')
    expect(() => addDays('11/04/2026', 1)).toThrow(RangeError)
  })

  it('isDayKey accepts only real days', () => {
    expect(isDayKey('2026-11-04')).toBe(true)
    expect(isDayKey('2028-02-29')).toBe(true)
    expect(isDayKey('2026-02-29')).toBe(false)
    expect(isDayKey('2026-13-01')).toBe(false)
    expect(isDayKey('11/23/2026')).toBe(false)
    expect(isDayKey('')).toBe(false)
    expect(isDayKey(null)).toBe(false)
  })

  it('dateKey and dateLabel read the local calendar', () => {
    expect(dateKey(new Date(2026, 8, 14, 23, 59))).toBe('2026-09-14')
    expect(dateLabel('2026-09-14')).toBe(new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(2026, 8, 14)))
  })
})

describe('dueText', () => {
  it('says Today, Tomorrow, the overdue date, or the date', () => {
    expect(dueText('2026-09-14', NOW)).toBe('Today')
    expect(dueText('2026-09-15', NOW)).toBe('Tomorrow')
    expect(dueText('2026-09-10', NOW)).toBe(`Overdue · ${dateLabel('2026-09-10')}`)
    expect(dueText('2026-09-20', NOW)).toBe(dateLabel('2026-09-20'))
  })

  it('gives a finished task only its date', () => {
    expect(dueText('2026-09-10', NOW, 'done')).toBe(dateLabel('2026-09-10'))
    expect(dueText('2026-09-14', NOW, 'done')).toBe(dateLabel('2026-09-14'))
    expect(dueText('2026-09-15', NOW, 'done')).toBe(dateLabel('2026-09-15'))
  })

  it('treats a "doing" task as open', () => {
    expect(dueText('2026-09-14', NOW, 'doing')).toBe('Today')
  })

  it('finds tomorrow by calendar day on the nights the clocks change', () => {
    inNewYork()
    // 23:30 before the 23-hour day: 24 hours on is already the day after tomorrow.
    expect(dueText('2026-03-08', new Date(2026, 2, 7, 23, 30))).toBe('Tomorrow')
    // 00:30 on the 25-hour day: 24 hours on is still today.
    expect(dueText('2026-11-02', new Date(2026, 10, 1, 0, 30))).toBe('Tomorrow')
  })

  it('dueTone has nothing to say about a finished task', () => {
    expect(dueTone('2026-09-10', NOW, 'done')).toBe('')
    expect(dueTone(null, NOW, 'todo')).toBe('')
    expect(dueTone('2026-09-10', NOW, 'todo')).toBe('overdue')
  })
})

describe('dueDateChoices', () => {
  it('offers Today, Tomorrow and next Monday as day keys', () => {
    expect(dueDateChoices(NOW).map(({ label, key }) => [label, key])).toEqual([
      ['Today', '2026-09-14'], ['Tomorrow', '2026-09-15'], ['Next week', '2026-09-21'],
    ])
    expect(dueDateChoices(NOW)[1].detail).toBe(dateLabel('2026-09-15'))
  })

  it('counts by calendar day on the nights the clocks change', () => {
    inNewYork()
    expect(dueDateChoices(new Date(2026, 2, 7, 23, 30)).map((item) => item.key)).toEqual(['2026-03-07', '2026-03-08', '2026-03-09'])
    expect(dueDateChoices(new Date(2026, 10, 1, 0, 30)).map((item) => item.key)).toEqual(['2026-11-01', '2026-11-02', '2026-11-02'])
  })
})

describe('a part of the due day', () => {
  it('reads after the day, except on an overdue task', () => {
    expect(dueText('2026-09-14', NOW, 'todo', 'morning')).toBe('Today · Morning')
    expect(dueText('2026-09-15', NOW, 'todo', 'night')).toBe('Tomorrow · Night')
    expect(dueText('2026-09-20', NOW, 'todo', 'midday')).toBe(`${dateLabel('2026-09-20')} · Midday`)
    expect(dueText('2026-09-10', NOW, 'todo', 'midday')).toBe(`Overdue · ${dateLabel('2026-09-10')}`)
    expect(dueText('2026-09-14', NOW, 'todo', null)).toBe('Today')
  })

  it('ranks morning, midday, night, then anything else', () => {
    expect(['night', null, 'morning', 'midday', 'bogus'].map(dueWhenRank)).toEqual([2, 3, 0, 1, 3])
  })

  it('a change keeps the part of the day with a new date, clears it with the date, and lands a lone one on today', () => {
    const task = { dueDate: '2026-09-20', dueWhen: 'night' as const }
    expect(dueChange(task, { dueDate: '2026-09-21' }, NOW)).toEqual({ dueDate: '2026-09-21', dueWhen: 'night' })
    expect(dueChange(task, { dueDate: null }, NOW)).toEqual({ dueDate: null, dueWhen: null })
    expect(dueChange(task, { dueWhen: null }, NOW)).toEqual({ dueDate: '2026-09-20', dueWhen: null })
    expect(dueChange({ dueDate: null }, { dueWhen: 'morning' }, NOW)).toEqual({ dueDate: '2026-09-14', dueWhen: 'morning' })
    expect(dueChange({ dueDate: null }, { dueWhen: null }, NOW)).toEqual({ dueDate: null, dueWhen: null })
    // An overdue task shows only its day, so a part of the day picked on it moves it to today.
    expect(dueChange({ dueDate: '2026-09-10' }, { dueWhen: 'night' }, NOW)).toEqual({ dueDate: '2026-09-14', dueWhen: 'night' })
    expect(dueChange({ dueDate: '2026-09-10', status: 'done' }, { dueWhen: 'night' }, NOW)).toEqual({ dueDate: '2026-09-10', dueWhen: 'night' })
    expect(dueChange({ dueDate: '2026-09-10', dueWhen: 'night' }, { dueWhen: null }, NOW)).toEqual({ dueDate: '2026-09-10', dueWhen: null })
  })

  it('marks a row by its group: Today shows only the part of the day, Overdue only the day', () => {
    expect(dueMark('2026-09-14', 'morning', 'today', NOW)).toEqual({ text: 'Morning', tone: 'today', when: 'morning' })
    expect(dueMark('2026-09-14', null, 'today', NOW)).toBeNull()
    expect(dueMark('2026-09-10', 'night', 'overdue', NOW)).toEqual({ text: dateLabel('2026-09-10'), tone: 'overdue', when: null })
    expect(dueMark('2026-09-15', 'night', 'upcoming', NOW)).toEqual({ text: 'Tomorrow · Night', tone: 'upcoming', when: 'night' })
    expect(dueMark(null, 'night', 'upcoming', NOW)).toBeNull()
  })
})
