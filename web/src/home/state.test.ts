import { describe, expect, it } from 'vitest'
import { nextAlarmWords, roomView, SWITCHABLE, whenWords } from './state'
import type { HomeSnapshot } from './types'

const ok = { ok: true, detail: '' }
const entity = (id: string, areaId = 'bedroom') => ({ id, domain: id.split('.')[0], name: id, areaId, state: 'on', available: true, attrs: {} })

describe('the room', () => {
  it('offers a switch only for domains the bridge lets it turn on and off', () => {
    // home/allowlist.ts SERVICES: light, switch and input_boolean take turn_on/turn_off; fan does not.
    expect(SWITCHABLE).toEqual(['light', 'switch', 'input_boolean'])
    const snap: HomeSnapshot = {
      areas: [{ id: 'bedroom', name: 'Bedroom' }],
      entities: [entity('light.lamp'), entity('switch.plug'), entity('fan.ceiling'), entity('input_boolean.guest')],
      scenes: [], media: [], automations: [], nextAlarm: null,
      health: { ha: ok, satellite: ok, speaker: ok }, generatedAt: '',
    }
    expect(roomView(snap, 'bedroom').lights.map((e) => e.id)).toEqual(['light.lamp', 'input_boolean.guest', 'switch.plug'])
  })
})

describe('the Home card\'s next alarm', () => {
  // 01:25 UTC on the 28th is 20:25 on the 27th in New York; the alarm rings at 06:30 on HA's clock (UTC).
  const now = new Date('2026-11-28T01:25:00Z')
  const alarm = { id: 'wake', label: 'Wake', at: '2026-11-28T06:30:00.000Z', timeZone: 'UTC' }
  const time = (iso: string, tz: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: tz })

  it('reads on Home Assistant\'s clock, as the Alarms page does, and names the zone when the device is elsewhere', () => {
    const words = nextAlarmWords(alarm, now, 'America/New_York')
    expect(words.when).toBe(`Today ${time(alarm.at, 'UTC')}`)
    expect(words.when).toContain('6:30')
    expect(words.note).toBe("On Home Assistant's clock (UTC)")
  })

  it('has no note when the device shares Home Assistant\'s zone', () => {
    expect(nextAlarmWords(alarm, now, 'UTC')).toEqual({ when: `Today ${time(alarm.at, 'UTC')}`, note: null })
  })

  it('would have read as tomorrow at 1:30 on the device\'s clock (the bug this replaces)', () => {
    expect(whenWords(alarm.at, now, 'America/New_York')).toBe(`Tomorrow ${time(alarm.at, 'America/New_York')}`)
  })

  it('falls back to the device\'s clock, with no note, from a bridge that sends no zone or a zone it cannot read', () => {
    const { timeZone: _, ...old } = alarm
    expect(nextAlarmWords(old, now, 'America/New_York')).toEqual({ when: whenWords(alarm.at, now), note: null })
    expect(nextAlarmWords({ ...alarm, timeZone: 'Not/AZone' }, now, 'America/New_York').note).toBeNull()
  })

  it('steps whole days in the zone, not 24-hour spans', () => {
    // 23:30 UTC on Saturday is "Sat" from Thursday morning in UTC, though under 72 hours away.
    expect(whenWords('2026-11-28T23:30:00Z', new Date('2026-11-26T08:00:00Z'), 'UTC')).toMatch(/^Sat /)
  })
})
