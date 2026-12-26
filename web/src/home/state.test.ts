import { describe, expect, it } from 'vitest'
import { BROWN_NOISE_MEDIA, brownNoiseCalls, defaultRoom, nextAlarmWords, roomsOf, roomView, sourceLabel, SWITCHABLE, whenWords } from './state'
import type { HomeEntity, HomeSnapshot } from './types'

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

describe('a voice satellite\'s switches', () => {
  const thing = (id: string, name: string, areaId: string | null = 'bedroom'): HomeEntity => ({ ...entity(id), name, areaId })
  const snap = (entities: HomeEntity[]): HomeSnapshot => ({
    areas: [{ id: 'bedroom', name: 'Bedroom' }, { id: 'hall', name: 'Hall' }], entities, scenes: [], media: [], automations: [], nextAlarm: null,
    health: { ha: ok, satellite: ok, speaker: ok }, generatedAt: '',
  })
  const satellite = thing('assist_satellite.bedside_voice_assist_satellite', 'Bedside voice Assist satellite')
  const mute = thing('switch.bedside_voice_mute', 'Bedside voice Mute')
  const wake = thing('switch.bedside_voice_wake_sound', 'Bedside voice Wake sound')
  const lamp = thing('light.lamp', 'Lamp')

  it('are not in the lights, nor in a count of them', () => {
    expect(roomView(snap([satellite, mute, wake, lamp]), 'bedroom').lights).toEqual([lamp])
  })

  it('are known by their name when their ids were changed', () => {
    const renamed = [thing('switch.quiet', 'Bedside voice Mute'), thing('switch.chime', 'bedside voice wake sound')]
    expect(roomView(snap([satellite, ...renamed, lamp]), 'bedroom').lights).toEqual([lamp])
  })

  it('do not take other switches with them', () => {
    const others = [
      thing('switch.bedside_voice_lamp', 'Bedside voice lamp'), // a plug named after the satellite
      thing('switch.tv_mute', 'TV Mute'), // a mute that is not the satellite's
      thing('light.bedside_voice_led_ring', 'Bedside voice LED Ring'),
    ]
    expect(roomView(snap([satellite, mute, ...others]), 'bedroom').lights.map((e) => e.id).sort()).toEqual(others.map((e) => e.id).sort())
    // With no satellite there is nothing for them to belong to.
    expect(roomView(snap([mute, wake]), 'bedroom').lights).toHaveLength(2)
  })

  it('make no room of their own and do not choose the one Home opens on', () => {
    const stray = [satellite, { ...mute, areaId: null }, { ...wake, areaId: null }, thing('light.hall', 'Hall light', 'hall')]
    expect(roomsOf(snap(stray)).map((r) => r.name)).toEqual(['Bedroom', 'Hall'])
    expect(defaultRoom(snap([satellite, mute, wake, thing('light.hall', 'Hall light', 'hall')]), undefined)).toBe('hall')
  })
})

describe('a room\'s speakers', () => {
  const speaker = (id: string, name: string, state = 'idle') => ({ id: `media_player.${id}`, name, state })
  const snap = (list: [string, string, string | null, string?][]): HomeSnapshot => ({
    areas: [{ id: 'bedroom', name: 'Bedroom' }], scenes: [], automations: [], nextAlarm: null, health: { ha: ok, satellite: ok, speaker: ok }, generatedAt: '',
    entities: list.map(([id, , area]) => ({ ...entity(`media_player.${id}`), areaId: area })),
    media: list.map(([id, name, , state]) => speaker(id, name, state)),
  })
  const names = (s: HomeSnapshot) => { const v = roomView(s, 'bedroom'); return { on: v.speakers.map((x) => x.name), offline: v.offline.map((x) => x.name) } }

  it('keep the ones Home Assistant can\'t reach apart; one merely turned off can still be used', () => {
    expect(names(snap([['a', 'Desk', 'bedroom'], ['b', 'Hall', null, 'unavailable'], ['c', 'TV', null, 'off'], ['d', 'Patio', null, 'unavailable']])))
      .toEqual({ on: ['Desk', 'TV'], offline: ['Hall', 'Patio'] })
  })

  it('with one name are told apart by room, across the fold too, and by number in one room', () => {
    expect(names(snap([['a', 'Shelf', 'bedroom'], ['b', 'shelf', null], ['c', 'Desk', 'bedroom']])).on).toEqual(['Shelf · Bedroom', 'shelf · No room', 'Desk'])
    expect(names(snap([['a', 'Shelf', 'bedroom'], ['b', 'Shelf', null, 'unavailable']]))).toEqual({ on: ['Shelf · Bedroom'], offline: ['Shelf · No room'] })
    // Spaces nobody can see are no difference.
    expect(names(snap([['a', 'Shelf', 'bedroom'], ['b', 'Shelf ', 'bedroom'], ['c', 'Book  shelf', null], ['d', ' Book shelf', null]])).on)
      .toEqual(['Shelf · Bedroom 1', 'Shelf · Bedroom 2', 'Book shelf · No room 1', 'Book shelf · No room 2'])
    // The number follows the entity id, not the order they arrive in.
    expect(names(snap([['b', 'Shelf', 'bedroom'], ['a', 'Shelf', 'bedroom']])).on).toEqual(['Shelf · Bedroom 2', 'Shelf · Bedroom 1'])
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

describe('brown noise', () => {
  const speaker = { id: 'media_player.bedroom', name: 'Bedroom', state: 'idle' }
  it('replaces a Music Assistant queue and repeats the loop, as totem-home\'s script does', () => {
    expect(brownNoiseCalls({ ...speaker, canEnqueue: true, canRepeat: true })).toEqual([
      { service: 'play_media', data: { media_content_id: BROWN_NOISE_MEDIA, media_content_type: 'music', enqueue: 'replace' } },
      { service: 'repeat_set', data: { repeat: 'one' } },
    ])
  })
  it('plays the file once on a player that has no queue or repeat', () => {
    expect(brownNoiseCalls(speaker)).toEqual([{ service: 'play_media', data: { media_content_id: BROWN_NOISE_MEDIA, media_content_type: 'music' } }])
  })
  it('calls a streamed brown-noise track Spotify, not the loop', () => {
    expect(sourceLabel({ ...speaker, state: 'playing', title: 'Brown Noise Loop (No Fade)', source: 'spotify' })).toBe('Spotify')
    expect(sourceLabel({ ...speaker, state: 'playing', title: 'Brown noise (loop)', source: 'local' })).toBe('Brown noise')
  })
})
