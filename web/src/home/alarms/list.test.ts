import { describe, expect, it } from 'vitest'
import { awayDaysOf, groupAlarms, isPast, nextWords, normalizeAlarm, ringAt, ringingWords, ringsWords, rowWords, setAgain, setWords, skippableRing, type RingNow } from './model'
import type { AlarmRingState, AlarmView } from './types'

const NY = 'America/New_York'
const at = (iso: string) => Date.parse(iso)
// 10:00 on Friday 27 November 2026 in New York.
const NOW = at('2026-11-27T15:00:00Z')
const alarm = (spec: object, over: Partial<AlarmView> = {}): AlarmView =>
  ({ ...normalizeAlarm({ time: '06:30', ...spec }), summary: '', nextAt: null, backupRinging: false, ring: null, missed: false, ...over })
const spent = (over: Partial<AlarmView> = {}, spec: object = {}) => alarm({ id: 'spent', date: '2026-11-20', enabled: false, ...spec }, over)
const heard = (state: AlarmRingState['state'], iso: string): AlarmRingState => ({ id: 'spent', state, at: iso, snoozes: 0 })

describe('Past', () => {
  it('takes a one-off from the same time the day after it was due, and not a minute sooner', () => {
    const yesterday = spent({}, { date: '2026-11-26', time: '10:00' })
    expect(isPast(yesterday, NOW - 60_000, NY)).toBe(false)
    expect(isPast(yesterday, NOW, NY)).toBe(true)
  })

  it('steps the day in the alarm\'s zone, so a DST night is 23 or 25 hours, not a day early or late', () => {
    // Clocks go forward on Sunday 8 March 2026: 06:30 Saturday (EST) to 06:30 Sunday (EDT) is 23 hours.
    const spring = spent({}, { date: '2026-03-07' })
    expect(isPast(spring, at('2026-03-08T10:29:00Z'), NY)).toBe(false)
    expect(isPast(spring, at('2026-03-08T10:30:00Z'), NY)).toBe(true)
    // And back on Sunday 1 November: 25 hours.
    const autumn = spent({}, { date: '2026-10-31' })
    expect(isPast(autumn, at('2026-11-01T11:29:00Z'), NY)).toBe(false)
    expect(isPast(autumn, at('2026-11-01T11:30:00Z'), NY)).toBe(true)
  })

  it('never takes one that is ringing, snoozed or on its backup, however old its date', () => {
    for (const state of ['ringing', 'snoozed', 'backup'] as const) {
      expect(isPast(spent({ ring: heard(state, '2026-11-27T14:30:00Z') }), NOW, NY), state).toBe(false)
      expect(isPast(spent(), NOW, NY, heard(state, '2026-11-27T14:30:00Z')), `${state}, from the stream`).toBe(false)
    }
    expect(isPast(spent({ backupRinging: true }), NOW, NY)).toBe(false)
    expect(isPast(spent({ ring: heard('dismissed', '2026-11-27T14:30:00Z') }), NOW, NY)).toBe(true)
  })

  it('never takes one that was missed, by the bridge\'s word or by the event', () => {
    expect(isPast(spent({ missed: true }), NOW, NY)).toBe(false)
    expect(isPast(spent(), NOW, NY, heard('missed', '2026-11-20T11:33:00Z'))).toBe(false)
    // Heard of an earlier day, before it was set again and rang.
    expect(isPast(spent(), NOW, NY, heard('missed', '2026-11-18T11:33:00Z'))).toBe(true)
  })

  it('never takes one still on (nobody has said it rang), one still ahead, or a repeating one', () => {
    expect(isPast(spent({}, { enabled: true }), NOW, NY)).toBe(false)
    expect(isPast(spent({}, { date: '2026-12-20' }), NOW, NY)).toBe(false)
    expect(isPast(alarm({ id: 'r', days: ['mon'], enabled: false }), NOW, NY)).toBe(false)
  })

  it('takes nothing from a bridge too old to say what was missed', () => {
    const { missed: _, ...old } = spent()
    expect(isPast(old, NOW, NY)).toBe(false)
    expect(groupAlarms([old], NOW, NY).off).toEqual([old])
  })
})

describe('the list\'s order', () => {
  it('puts the next alarm first, then on, off and past, each alarm once and none changed', () => {
    const list = [
      spent({}, { id: 'old', date: '2026-11-10' }),
      alarm({ id: 'off', days: ['sat'], enabled: false, time: '05:00' }),
      alarm({ id: 'week', days: ['mon'] }, { nextAt: '2026-11-30T11:30:00Z' }),
      spent({}, { id: 'newer' }),
      spent({ missed: true }, { id: 'missed' }),
      alarm({ id: 'soon', date: '2026-11-28' }, { nextAt: '2026-11-28T11:30:00Z' }),
      alarm({ id: 'away', days: ['sun'] }),
    ]
    const before = structuredClone(list)
    const g = groupAlarms(list, NOW, NY)
    expect(g.next?.id).toBe('soon')
    expect(g.on.map((a) => a.id)).toEqual(['week', 'away'])
    expect(g.off.map((a) => a.id)).toEqual(['missed', 'off'])
    expect(g.past.map((a) => a.id)).toEqual(['newer', 'old'])
    expect([g.next, ...g.on, ...g.off, ...g.past]).toHaveLength(list.length)
    expect(list).toEqual(before)
  })

  it('has no next alarm when nothing that is on will ring', () => {
    const quiet = alarm({ id: 'away', days: ['sun'] })
    expect(groupAlarms([quiet], NOW, NY)).toEqual({ next: null, on: [quiet], off: [], past: [] })
  })

  it('takes the bridge\'s null as nothing coming for a repeating alarm, and finds a one-off past its eight days', () => {
    expect(ringAt(alarm({ id: 'a', days: ['sat'] }), NOW, NY)).toBeNull()
    expect(ringAt(alarm({ id: 'a', date: '2026-12-20' }), NOW, NY)).toBe(at('2026-12-20T11:30:00Z'))
    expect(nextWords(alarm({ id: 'a', date: '2026-12-20' }), NOW, NY)).toMatchObject({ when: 'Sun 20 Dec at 6:30 AM', until: 'in 22 days' })
  })
})

describe('away days', () => {
  const awayDays = ['2026-12-08']
  // Twelve days out, on a day he is away: the bridge looks eight days ahead and says null.
  const trip = alarm({ id: 'trip', date: '2026-12-08', label: 'Trip' })
  const daily = (nextAt: string) => alarm({ id: 'daily', days: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] }, { nextAt })

  it('never lead the page with a one-off Home Assistant will skip, however far ahead', () => {
    expect(groupAlarms([trip], NOW, NY, {}, { awayDays })).toEqual({ next: null, on: [trip], off: [], past: [] })
    expect(rowWords(trip, NOW, NY, { awayDays }).detail).toBe('Tue 8 Dec · Away that day, so it won\'t ring')
    expect(nextWords(trip, NOW, NY, { awayDays })).toEqual({ when: 'Away that day, so it won\'t ring', until: null, skipped: null })
    // Told to ring on away days, or on a day he is home, it leads.
    expect(groupAlarms([{ ...trip, skipAway: false }], NOW, NY, {}, { awayDays }).next?.id).toBe('trip')
    expect(groupAlarms([{ ...trip, date: '2026-12-09' }], NOW, NY, {}, { awayDays }).next?.id).toBe('trip')
  })

  it('leave a far one-off reading the same as a page left open crosses eight days', () => {
    const edge = at('2026-12-08T11:30:00Z') - 8 * 86_400_000
    for (const [now, days] of [[edge - 10_000, 8], [edge + 50_000, 7]]) {
      expect(ringAt(trip, now, NY), new Date(now).toISOString()).toBe(at('2026-12-08T11:30:00Z'))
      expect(rowWords(trip, now, NY).detail).toBe(`Tue 8 Dec · Rings in ${days} days`)
      expect(groupAlarms([trip], now, NY).next?.id).toBe('trip')
      expect(ringAt(trip, now, NY, { awayDays })).toBeNull()
    }
  })

  it('count when a ring given has passed and the next is worked out here', () => {
    const now = at('2026-12-07T12:00:00Z')
    const open = daily('2026-12-07T11:30:00Z')
    expect(ringAt(open, now, NY)).toBe(at('2026-12-08T11:30:00Z'))
    expect(ringAt(open, now, NY, { awayDays })).toBe(at('2026-12-09T11:30:00Z'))
    expect(rowWords(open, now, NY, { awayDays }).detail).toBe('Rings Wednesday')
    expect(nextWords(open, now, NY, { awayDays }).when).toBe('Wednesday at 6:30 AM')
    expect(skippableRing(open, now, NY, { awayDays })?.dayKey).toBe('2026-12-09')
  })

  it('come from the bridge\'s answer; while it has none, its null inside eight days is taken as an away day', () => {
    expect(awayDaysOf({ away: { value: '2026-12-08,2026-12-09' } })).toEqual(['2026-12-08', '2026-12-09'])
    expect(awayDaysOf({ away: { value: '' } })).toEqual([])
    expect(awayDaysOf({ away: null })).toBeNull()
    expect(awayDaysOf(null)).toBeNull()
    const near = alarm({ id: 'near', date: '2026-11-29' })
    expect(ringAt(near, NOW, NY, { awayDays: null })).toBeNull()
    expect(ringAt(near, NOW, NY, { awayDays: [] })).toBe(at('2026-11-29T11:30:00Z'))
    expect(ringAt(trip, NOW, NY, { awayDays: null })).toBe(at('2026-12-08T11:30:00Z'))
  })

  it('are said when an alarm is set for one', () => {
    const said = (days: string[]) => { const w = nextWords(trip, NOW, NY, { awayDays: days }); return [ringsWords(w), setWords(w)] }
    expect(said([])).toEqual(['Rings Tue 8 Dec at 6:30 AM, in 10 days', 'Alarm set for Tue 8 Dec at 6:30 AM'])
    expect(said(awayDays)).toEqual(['Away that day, so it won\'t ring', 'Alarm set. Away that day, so it won\'t ring'])
  })
})

describe('a row\'s words', () => {
  const words = (a: AlarmView, opts = {}) => { const w = rowWords(a, NOW, NY, opts); return `${w.title} | ${w.detail}` }
  const next = { nextAt: '2026-11-28T11:30:00Z' }

  it('say the day as people do, and when it rings', () => {
    expect(words(alarm({ id: 'a', date: '2026-11-28' }, next))).toBe('Tomorrow | Rings in 20 h 30 min')
    expect(words(alarm({ id: 'a', date: '2026-11-28', label: 'Flight' }, next))).toBe('Flight | Tomorrow · Rings in 20 h 30 min')
    expect(words(alarm({ id: 'a', days: ['mon', 'tue', 'wed', 'thu', 'fri'], label: 'Work' }, { nextAt: '2026-11-30T11:30:00Z' }))).toBe('Work | Weekdays · Rings Monday')
    expect(words(alarm({ id: 'a', days: ['sat', 'sun'] }, next))).toBe('Weekends | Rings tomorrow')
    expect(words(alarm({ id: 'a', days: ['sat', 'sun'], skipNext: '2026-11-28' }, { nextAt: '2026-11-29T11:30:00Z' }))).toBe('Weekends | Skipping tomorrow, then Sunday')
    expect(words(alarm({ id: 'a', days: ['sat'] }))).toBe('Sat | Not ringing this week')
  })

  it('lead with the day for the next alarm', () => {
    expect(words(alarm({ id: 'a', days: ['sat', 'sun'], label: 'Run' }, next), { lead: true })).toBe('Tomorrow | Run · Weekends')
    expect(words(alarm({ id: 'a', date: '2026-11-28' }, next), { lead: true })).toBe('Tomorrow | ')
  })

  it('leave off to the heading and the switch, and never claim a spent one rang', () => {
    expect(words(alarm({ id: 'a', days: ['sat'], enabled: false }))).toBe('Sat | ')
    expect(words(spent())).toBe('Fri 20 Nov | ')
    expect(words(spent({}, { date: '2026-11-27', label: 'Nap' }))).toBe('Nap | Today · Already passed')
    expect(words(spent({}, { date: '2026-11-26', time: '23:00', enabled: true }))).toBe('Yesterday | Already passed')
  })

  it('say it was missed, or that it is ringing now', () => {
    expect(rowWords(spent({ missed: true }), NOW, NY)).toEqual({ title: 'Fri 20 Nov', detail: 'Missed', missed: true })
    const live: RingNow = { id: 'spent', state: 'snoozed', backup: false, since: NOW, until: NOW + 60_000, snoozes: 1, assumed: false }
    const today = spent({}, { date: '2026-11-27' })
    expect(words(today, { live })).toBe('Today | Snoozed')
    expect(words(today, { live: { ...live, state: 'ringing' } })).toBe('Today | Ringing now')
    // Still on for the moment before the bridge turns it off.
    const on = spent({}, { date: '2026-11-27', enabled: true })
    expect(words(on, { live: { ...live, state: 'ringing' } })).toBe('Today | Ringing now')
    expect(words(on)).toBe('Today | Already passed')
    // One that repeats keeps its next ring: its card says it is ringing.
    expect(words(alarm({ id: 'a', days: ['sat', 'sun'] }, next), { live: { ...live, state: 'ringing' } })).toBe('Weekends | Rings tomorrow')
  })

  it('name the clock when a clock change moves the ring off the row\'s time', () => {
    // 02:30 does not exist in New York on 8 March 2026: it rings at 03:30.
    const now = at('2026-03-08T03:00:00Z')
    expect(rowWords(alarm({ id: 'a', time: '02:30', date: '2026-03-08' }, { nextAt: '2026-03-08T07:30:00Z' }), now, NY).detail).toBe('Rings in 4 h 30 min, at 3:30 AM')
  })

  it('say what the ringing card is doing', () => {
    const ring: RingNow = { id: 'a', state: 'ringing', backup: false, since: at('2026-11-27T11:30:00Z'), until: null, snoozes: 0, assumed: false }
    expect(ringingWords(ring, NY)).toBe('Ringing since 6:30 AM')
    expect(ringingWords({ ...ring, assumed: true }, NY)).toBe('Ringing since 6:30 AM, from the alert')
    expect(ringingWords({ ...ring, state: 'snoozed', until: at('2026-11-27T11:39:00Z') }, NY)).toBe('Snoozed. Rings again at 6:39 AM')
    expect(ringingWords({ ...ring, backup: true }, NY)).toMatch(/^Backup ringing\. /)
  })
})

describe('using a past alarm again', () => {
  it('sets only its day and its switch: today while its time is ahead, else tomorrow', () => {
    expect(setAgain(spent(), NOW, NY)).toEqual({ date: '2026-11-28', enabled: true })
    expect(setAgain(spent({}, { time: '22:00' }), NOW, NY)).toEqual({ date: '2026-11-27', enabled: true })
  })
})
