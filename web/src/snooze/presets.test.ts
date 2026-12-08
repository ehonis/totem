import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as bridge from '../../../chat/snooze-presets.ts'
import {
  DEFAULT_CHAT_SNOOZE_PRESETS, DEFAULT_TASK_SNOOZE_PRESETS, MAX_SNOOZE_IN_DAYS, MAX_SNOOZE_PRESETS, MAX_SNOOZE_PRESET_MINUTES, MIN_SNOOZE_IN_DAYS, SNOOZE_PRESET_DAYS,
  nextSnoozeCandidate, pickSnoozePreset, reconcileSnoozeDraft, snoozeAmountHint, snoozeDroppedMessage, snoozePassedMessage, snoozeTimeLabel, resolveSnoozePreset, resolveSnoozePresets, sameSnoozePresets, snoozeMenuSummary, snoozePresetsError,
  snoozePresetsOrDefault, snoozeRowPreviews, snoozeWhenChoices, sortSnoozeRows, withSnoozeWhen, type SnoozePresetSetting,
} from './presets'

const ORIGINAL_TZ = process.env.TZ
beforeAll(() => { process.env.TZ = 'America/New_York' })
afterAll(() => { if (ORIGINAL_TZ === undefined) delete process.env.TZ; else process.env.TZ = ORIGINAL_TZ })

// Wednesday 2 December 2026, local time.
const wed = (h: number, m = 0, s = 0) => new Date(2026, 11, 2, h, m, s)
const ids = (now: Date, presets: readonly SnoozePresetSetting[]) => resolveSnoozePresets(now, presets).map((c) => c.id)
const wake = (setting: SnoozePresetSetting, now: Date) => new Date(resolveSnoozePreset(setting, now)!.until)

describe('the default menus', () => {
  it('offer 1 PM and 5:30 PM today in the morning', () => {
    expect(new Date(2026, 0, 1).getTimezoneOffset(), 'the runtime must honour TZ for these tests to mean anything').toBe(300)
    const chat = resolveSnoozePresets(wed(10, 5), DEFAULT_CHAT_SNOOZE_PRESETS)
    expect(chat.map((c) => c.label)).toEqual(['In 1 hour', 'This afternoon', 'In 3 hours', 'This evening', 'Tomorrow', 'Next week'])
    // At 10:00 sharp, "In 3 hours" is 1 PM too: one row per wake minute, the first in the list kept (T3).
    expect(resolveSnoozePresets(wed(10), DEFAULT_CHAT_SNOOZE_PRESETS).filter((c) => c.until === wed(13).getTime()).map((c) => c.label)).toEqual(['In 3 hours'])
    expect(chat.find((c) => c.id === 'at:today:13:00')!.until).toBe(wed(13).getTime())
    expect(chat.find((c) => c.id === 'at:today:17:30')!.until).toBe(wed(17, 30).getTime())
    const tasks = resolveSnoozePresets(wed(10), DEFAULT_TASK_SNOOZE_PRESETS)
    expect(tasks.map((c) => c.label)).toEqual(['This afternoon', 'This evening', 'Tomorrow', 'In 3 days', 'In a week'])
    expect(tasks.map((c) => new Date(c.until))).toEqual([wed(13), wed(17, 30), new Date(2026, 11, 3, 9), new Date(2026, 11, 5, 9), new Date(2026, 11, 9, 9)])
  })

  it('leave out a today time that has passed, at 14:00 and at 18:00', () => {
    expect(ids(wed(14), DEFAULT_TASK_SNOOZE_PRESETS)).toEqual(['at:today:17:30', 'at:tomorrow:09:00', 'in:3:09:00', 'in:7:09:00'])
    expect(ids(wed(18), DEFAULT_TASK_SNOOZE_PRESETS)).toEqual(['at:tomorrow:09:00', 'in:3:09:00', 'in:7:09:00'])
    expect(ids(wed(18), DEFAULT_CHAT_SNOOZE_PRESETS)).toEqual(['after:60', 'after:180', 'at:tomorrow:09:00', 'at:monday:09:00'])
  })

  it('leave out a today time under a minute away', () => {
    expect(ids(wed(12, 59, 1), DEFAULT_TASK_SNOOZE_PRESETS)).not.toContain('at:today:13:00')
    expect(ids(wed(12, 58, 59), DEFAULT_TASK_SNOOZE_PRESETS)).toContain('at:today:13:00')
  })

  it('name the wake day where the label does not', () => {
    const chat = resolveSnoozePresets(wed(23), DEFAULT_CHAT_SNOOZE_PRESETS)
    const day = (d: Date) => d.toLocaleDateString(undefined, { weekday: 'short' })
    expect(chat.find((c) => c.id === 'after:60')!.when).toMatch(new RegExp(`^${day(new Date(2026, 11, 3))} `))
    expect(chat.find((c) => c.id === 'at:tomorrow:09:00')!.when).not.toMatch(/Thu/)
    expect(chat.find((c) => c.id === 'at:monday:09:00')!.when).toMatch(/^Mon /)
    const week = resolveSnoozePresets(wed(10), DEFAULT_TASK_SNOOZE_PRESETS).find((c) => c.id === 'in:7:09:00')!
    expect(week.when).toMatch(/Dec 9/)
  })
})

describe('calendar days, not 24 hours', () => {
  it('lands on the wall-clock time across spring forward', () => {
    // Clocks go 2:00 → 3:00 on Sunday 8 March 2026.
    const sat = new Date(2026, 2, 7, 22)
    expect(wake({ kind: 'at', day: 'tomorrow', time: '09:00' }, sat)).toEqual(new Date(2026, 2, 8, 9))
    expect(wake({ kind: 'at', day: 'tomorrow', time: '09:00' }, sat).getHours()).toBe(9)
    expect(wake({ kind: 'at', inDays: 3, time: '09:00' }, new Date(2026, 2, 6, 22)).getHours()).toBe(9)
    expect(wake({ kind: 'at', inDays: 3, time: '09:00' }, new Date(2026, 2, 6, 22)).getDate()).toBe(9)
    // 23 hours from Saturday 9:00 to Sunday 9:00: a 24-hour step would have said 10:00.
    expect(wake({ kind: 'at', day: 'tomorrow', time: '09:00' }, new Date(2026, 2, 7, 9)).getTime() - new Date(2026, 2, 7, 9).getTime()).toBe(23 * 3600_000)
    // A duration is real time: three hours from 1:00 on the short night reads 5:00.
    expect(wake({ kind: 'after', minutes: 180 }, new Date(2026, 2, 8, 1)).getHours()).toBe(5)
  })

  it('lands on the wall-clock time across fall back', () => {
    // Clocks go 2:00 → 1:00 on Sunday 1 November 2026.
    const sat = new Date(2026, 9, 31, 9)
    expect(wake({ kind: 'at', day: 'tomorrow', time: '09:00' }, sat)).toEqual(new Date(2026, 10, 1, 9))
    expect(wake({ kind: 'at', day: 'tomorrow', time: '09:00' }, sat).getTime() - sat.getTime()).toBe(25 * 3600_000)
    expect(wake({ kind: 'at', day: 'monday', time: '09:00' }, sat)).toEqual(new Date(2026, 10, 2, 9))
    expect(wake({ kind: 'at', inDays: 7, time: '09:00' }, new Date(2026, 9, 29, 23, 30))).toEqual(new Date(2026, 10, 5, 9))
  })

  it('steps "in N days" across a month and a year end', () => {
    expect(wake({ kind: 'at', inDays: 3, time: '09:00' }, new Date(2026, 10, 29, 10))).toEqual(new Date(2026, 11, 2, 9))
    expect(wake({ kind: 'at', inDays: 7, time: '09:00' }, new Date(2026, 11, 28, 10))).toEqual(new Date(2027, 0, 4, 9))
    expect(wake({ kind: 'at', inDays: 3, time: '09:00' }, new Date(2027, 1, 27, 10))).toEqual(new Date(2027, 2, 2, 9))
  })
})

describe('weekdays', () => {
  it('Monday on a Monday is next week', () => {
    const monday = new Date(2026, 10, 30, 10)
    const choice = resolveSnoozePreset({ kind: 'at', day: 'monday', time: '09:00' }, monday)!
    expect(new Date(choice.until)).toEqual(new Date(2026, 11, 7, 9))
    expect(choice.label).toBe('Next week')
    // Even before 9:00, it is next Monday, never this morning.
    expect(wake({ kind: 'at', day: 'monday', time: '09:00' }, new Date(2026, 10, 30, 7))).toEqual(new Date(2026, 11, 7, 9))
    expect(resolveSnoozePreset({ kind: 'at', day: 'friday', time: '09:00' }, monday)!.label).toBe('Friday')
    expect(resolveSnoozePreset({ kind: 'at', day: 'monday', time: '10:00' }, new Date(2026, 10, 30, 10))!.label).toBe('Next week')
    expect(resolveSnoozePreset({ kind: 'at', day: 'tuesday', time: '09:00' }, new Date(2026, 11, 1, 10))!.label).toBe('Next Tuesday')
  })

  it('Monday on a Sunday reads Tomorrow and shows once', () => {
    const sunday = new Date(2026, 10, 29, 10)
    const menu = resolveSnoozePresets(sunday, DEFAULT_CHAT_SNOOZE_PRESETS)
    expect(menu.filter((c) => c.until === new Date(2026, 10, 30, 9).getTime())).toHaveLength(1)
    expect(resolveSnoozePreset({ kind: 'at', day: 'monday', time: '09:00' }, sunday)!.label).toBe('Tomorrow')
  })
})

describe('picking', () => {
  it('a duration starts at the pick, a set time keeps the wake the menu showed', () => {
    const opened = wed(10, 1)
    const shown = resolveSnoozePresets(opened, DEFAULT_CHAT_SNOOZE_PRESETS)
    const later = wed(10, 5)
    expect(pickSnoozePreset({ shown, id: 'after:60', now: later, presets: DEFAULT_CHAT_SNOOZE_PRESETS })!.until).toBe(wed(11, 5).getTime())
    expect(pickSnoozePreset({ shown, id: 'at:today:13:00', now: later, presets: DEFAULT_CHAT_SNOOZE_PRESETS })!.until).toBe(wed(13).getTime())
    // A menu left open past its time offers nothing for that row.
    expect(pickSnoozePreset({ shown, id: 'at:today:13:00', now: wed(13, 1), presets: DEFAULT_CHAT_SNOOZE_PRESETS })).toBeUndefined()
  })
})

describe('the stored list', () => {
  const GOOD: unknown[] = [
    null,
    [],
    DEFAULT_CHAT_SNOOZE_PRESETS,
    DEFAULT_TASK_SNOOZE_PRESETS,
    [{ kind: 'after', minutes: 1 }, { kind: 'after', minutes: MAX_SNOOZE_PRESET_MINUTES }],
    SNOOZE_PRESET_DAYS.slice(0, MAX_SNOOZE_PRESETS).map((day) => ({ kind: 'at', day, time: '00:00' })),
    [{ kind: 'at', inDays: MIN_SNOOZE_IN_DAYS, time: '23:59' }, { kind: 'at', inDays: MAX_SNOOZE_IN_DAYS, time: '09:00' }],
  ]
  const BAD: unknown[] = [
    undefined, 'soon', {}, [null], [[]], ['after'],
    [{ kind: 'after', minutes: 0 }], [{ kind: 'after', minutes: 1.5 }], [{ kind: 'after', minutes: MAX_SNOOZE_PRESET_MINUTES + 1 }], [{ kind: 'after', minutes: '60' }],
    [{ kind: 'after', minutes: 60, time: '09:00' }],
    [{ kind: 'at', day: 'today', time: '9:00' }], [{ kind: 'at', day: 'today', time: '24:00' }], [{ kind: 'at', day: 'today', time: '12:60' }], [{ kind: 'at', day: 'today' }],
    [{ kind: 'at', day: 'someday', time: '09:00' }], [{ kind: 'at', day: 'Monday', time: '09:00' }],
    [{ kind: 'at', inDays: 1, time: '09:00' }], [{ kind: 'at', inDays: MAX_SNOOZE_IN_DAYS + 1, time: '09:00' }], [{ kind: 'at', inDays: 2.5, time: '09:00' }],
    [{ kind: 'at', day: 'today', inDays: 3, time: '09:00' }], [{ kind: 'at', time: '09:00' }],
    [{ kind: 'before', minutes: 60 }],
    Array.from({ length: MAX_SNOOZE_PRESETS + 1 }, (_, i) => ({ kind: 'after', minutes: i + 1 })),
  ]

  it('takes valid lists and refuses everything else', () => {
    for (const value of GOOD) expect(snoozePresetsError(value), JSON.stringify(value)).toBeNull()
    for (const value of BAD) expect(snoozePresetsError(value), JSON.stringify(value)).toBeTypeOf('string')
  })

  it('agrees with the bridge, rule for rule and word for word', () => {
    expect(bridge.DEFAULT_CHAT_SNOOZE_PRESETS).toEqual(DEFAULT_CHAT_SNOOZE_PRESETS)
    expect(bridge.DEFAULT_TASK_SNOOZE_PRESETS).toEqual(DEFAULT_TASK_SNOOZE_PRESETS)
    expect([bridge.MAX_SNOOZE_PRESETS, bridge.MAX_SNOOZE_PRESET_MINUTES, bridge.MIN_SNOOZE_IN_DAYS, bridge.MAX_SNOOZE_IN_DAYS]).toEqual([MAX_SNOOZE_PRESETS, MAX_SNOOZE_PRESET_MINUTES, MIN_SNOOZE_IN_DAYS, MAX_SNOOZE_IN_DAYS])
    expect([...bridge.SNOOZE_PRESET_DAYS]).toEqual([...SNOOZE_PRESET_DAYS])
    for (const value of [...GOOD, ...BAD]) expect(bridge.snoozePresetsError(value), JSON.stringify(value)).toBe(snoozePresetsError(value))
  })

  it('reads as the defaults when nothing usable is saved', () => {
    expect(snoozePresetsOrDefault(null, 'chat')).toBe(DEFAULT_CHAT_SNOOZE_PRESETS)
    expect(snoozePresetsOrDefault(undefined, 'task')).toBe(DEFAULT_TASK_SNOOZE_PRESETS)
    expect(snoozePresetsOrDefault([{ kind: 'nope' }], 'task')).toBe(DEFAULT_TASK_SNOOZE_PRESETS)
    const mine = [{ kind: 'after', minutes: 15 }]
    expect(snoozePresetsOrDefault(mine, 'chat')).toBe(mine)
    // An empty list is his choice: menus offer only a custom time.
    expect(snoozePresetsOrDefault([], 'chat')).toEqual([])
  })
})

describe('the editor', () => {
  it('adds the first default or common option not already listed; chats never get "in N days"', () => {
    expect(nextSnoozeCandidate(DEFAULT_CHAT_SNOOZE_PRESETS, 'chat')).toEqual({ kind: 'after', minutes: 30 })
    expect(nextSnoozeCandidate([], 'task')).toEqual(DEFAULT_TASK_SNOOZE_PRESETS[0])
    const chatPicks: SnoozePresetSetting[] = []
    for (let i = 0; i < 12; i++) chatPicks.push(nextSnoozeCandidate(chatPicks, 'chat'))
    expect(chatPicks.some((p) => 'inDays' in p)).toBe(false)
    expect(snoozeWhenChoices('chat')).not.toContain('inDays')
    expect(snoozeWhenChoices('task')).toContain('inDays')
    expect(snoozeWhenChoices('chat', 'inDays')).toContain('inDays')
  })

  it('switches "When" keeping the time or the duration', () => {
    const memory = { minutes: 60, time: '09:00', inDays: 3 }
    expect(withSnoozeWhen({ kind: 'at', day: 'today', time: '13:00' }, 'friday', memory)).toEqual({ kind: 'at', day: 'friday', time: '13:00' })
    expect(withSnoozeWhen({ kind: 'at', day: 'today', time: '13:00' }, 'inDays', memory)).toEqual({ kind: 'at', inDays: 3, time: '13:00' })
    expect(withSnoozeWhen({ kind: 'at', inDays: 5, time: '13:00' }, 'after', { ...memory, minutes: 45 })).toEqual({ kind: 'after', minutes: 45 })
    expect(withSnoozeWhen({ kind: 'after', minutes: 45 }, 'tomorrow', memory)).toEqual({ kind: 'at', day: 'tomorrow', time: '09:00' })
  })

  it('sorts rows as the menu does, passed ones last, and says why a row is not in the menu', () => {
    const list: SnoozePresetSetting[] = [{ kind: 'at', day: 'tomorrow', time: '09:00' }, { kind: 'at', day: 'today', time: '13:00' }, { kind: 'after', minutes: 60 }, { kind: 'at', day: 'tomorrow', time: '09:00' }]
    const sorted = sortSnoozeRows(list, ['a', 'b', 'c', 'd'], wed(14))
    expect(sorted.keys).toEqual(['c', 'a', 'd', 'b'])
    expect(snoozeRowPreviews(sorted.presets, wed(14)).map((p) => (p.tone === 'menu' ? p.label : p.text)))
      .toEqual(['In 1 hour', 'Tomorrow', 'Duplicate of an option above', 'Passed for today'])
    expect(snoozeMenuSummary(DEFAULT_TASK_SNOOZE_PRESETS, wed(14))).toBe('Menu now: This evening · Tomorrow · In 3 days · In a week')
    expect(snoozeMenuSummary([], wed(14))).toBe('Menus offer only a custom time.')
  })

  it('treats a reordered default list as the defaults', () => {
    expect(sameSnoozePresets([...DEFAULT_TASK_SNOOZE_PRESETS].reverse(), DEFAULT_TASK_SNOOZE_PRESETS)).toBe(true)
    expect(sameSnoozePresets(DEFAULT_TASK_SNOOZE_PRESETS.slice(1), DEFAULT_TASK_SNOOZE_PRESETS)).toBe(false)
  })
})

describe('polish', () => {
  it('names the date for a duration a week or more away, as "in N days" does', () => {
    const month = resolveSnoozePreset({ kind: 'after', minutes: 30 * 24 * 60 }, wed(10))!
    expect(month.when).toMatch(/Jan 1, /)
    expect(resolveSnoozePreset({ kind: 'after', minutes: 6 * 24 * 60 }, wed(10))!.when).not.toMatch(/Dec/)
  })

  it('says a passed time in T3\'s words', () => {
    expect(snoozePassedMessage(wed(13).getTime())).toBe(`${snoozeTimeLabel(wed(13))} has passed. Choose another time.`)
  })

  it('says what happened when $snooze\'s time passed before the send', () => {
    expect(snoozeDroppedMessage(wed(13).getTime())).toBe(`${snoozeTimeLabel(wed(13))} had passed, so the chat wasn’t snoozed.`)
  })

  it('says why a typed amount changed', () => {
    expect(snoozeAmountHint(45, 2, 30, 'days')).toBe('Up to 30 days')
    expect(snoozeAmountHint(1, 2, 30, 'days')).toBe('At least 2 days')
    expect(snoozeAmountHint(5, 2, 30, 'days')).toBeNull()
  })

  it('keeps the editor\'s rows for its own saves and adopts anything else', () => {
    const a: SnoozePresetSetting[] = [{ kind: 'after', minutes: 60 }]
    const b: SnoozePresetSetting[] = [{ kind: 'after', minutes: 90 }]
    expect(reconcileSnoozeDraft([a, b], a)).toEqual({ adopt: false, pending: [b] })
    expect(reconcileSnoozeDraft([a, b], b)).toEqual({ adopt: false, pending: [] })
    expect(reconcileSnoozeDraft([a], [{ kind: 'after', minutes: 15 }])).toEqual({ adopt: true })
  })
})
