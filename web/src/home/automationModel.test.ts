import { describe, expect, it } from 'vitest'
import {
  blankAutomation, describeRow, editRow, moveRow, newRow, parseRaw, readAutomation, removeRow, restoreRow, touch, writeAutomation,
  type ActionFields, type TriggerFields,
} from './automationModel'
import type { HomeAutomationConfig } from './types'

// An automation as HA hands it back, with keys and steps the friendly editor does not know.
const FROM_HA: HomeAutomationConfig = {
  id: '1700000000001',
  alias: 'Evening',
  description: 'Lamps at dusk',
  mode: 'restart',
  max_exceeded: 'silent',
  variables: { level: 60 },
  triggers: [
    { trigger: 'time', at: '7:00:00', id: 'morning' },
    { trigger: 'sun', event: 'sunset', offset: '-00:30:00' },
    { trigger: 'template', value_template: '{{ is_state("sun.sun", "below_horizon") }}' },
  ],
  conditions: [
    { condition: 'time', after: '06:00:00', weekday: 'sat' },
    { condition: 'or', conditions: [{ condition: 'state', entity_id: 'switch.fan_plug', state: 'off' }] },
  ],
  actions: [
    { action: 'light.turn_on', target: { entity_id: 'light.bedroom_lamp' }, data: { brightness_pct: 40, transition: 5 }, continue_on_error: true },
    { delay: { minutes: 5 } },
    { choose: [{ conditions: [], sequence: [{ action: 'scene.turn_on', target: { entity_id: 'scene.bedtime' } }] }] },
    { action: 'notify.notify', data: { message: 'Dusk' } },
  ],
}

describe('the automations editor model', () => {
  it('writes back exactly what it read when nothing was touched', () => {
    expect(writeAutomation(readAutomation(FROM_HA))).toEqual(FROM_HA)
  })

  it('keeps the spellings it read: trigger/platform/service, single objects', () => {
    const legacy: HomeAutomationConfig = {
      alias: 'Legacy',
      trigger: { platform: 'state', entity_id: 'light.desk_lamp', to: 'on' },
      action: [{ service: 'light.turn_off', entity_id: 'light.kitchen' }],
    }
    expect(writeAutomation(readAutomation(legacy))).toEqual(legacy)

    const m = readAutomation(legacy)
    const trig = m.triggers[0]
    const act = m.actions[0]
    const edited = writeAutomation({
      ...m,
      triggers: editRow(m.triggers, trig.uid, { ...(trig.fields as Extract<TriggerFields, { kind: 'state' }>), to: 'off' }),
      actions: editRow(m.actions, act.uid, { ...(act.fields as Extract<ActionFields, { kind: 'light' }>), entities: ['light.kitchen', 'light.desk_lamp'] }),
    })
    expect(edited).toEqual({
      alias: 'Legacy',
      trigger: [{ platform: 'state', entity_id: 'light.desk_lamp', to: 'off' }],
      action: [{ service: 'light.turn_off', entity_id: ['light.kitchen', 'light.desk_lamp'] }],
    })
  })

  it('keeps every unknown key through an edit in the friendly editor', () => {
    const m = readAutomation(FROM_HA)
    expect(m.triggers.map((r) => r.fields.kind)).toEqual(['time', 'sun', 'other'])
    expect(m.conditions.map((r) => r.fields.kind)).toEqual(['time', 'other'])
    expect(m.actions.map((r) => r.fields.kind)).toEqual(['light', 'delay', 'other', 'other'])

    const [time, sun] = m.triggers
    const [light, delay] = m.actions
    const out = writeAutomation({
      ...m,
      alias: 'Evening lamps',
      triggers: editRow(editRow(m.triggers, time.uid, { kind: 'time', at: '07:15' }), sun.uid, { kind: 'sun', event: 'sunset', offsetMin: -45 }),
      actions: editRow(
        editRow(m.actions, light.uid, { ...(light.fields as Extract<ActionFields, { kind: 'light' }>), brightness: 70 }),
        delay.uid, { kind: 'delay', seconds: 600 },
      ),
    })

    expect(out).toEqual({
      ...FROM_HA,
      alias: 'Evening lamps',
      triggers: [
        { trigger: 'time', at: '07:15:00', id: 'morning' },
        { trigger: 'sun', event: 'sunset', offset: '-00:45:00' },
        FROM_HA.triggers![2],
      ],
      actions: [
        { action: 'light.turn_on', target: { entity_id: 'light.bedroom_lamp' }, data: { brightness_pct: 70, transition: 5 }, continue_on_error: true },
        { delay: { minutes: 10 } },
        FROM_HA.actions![2],
        FROM_HA.actions![3],
      ],
    })
    // The model never wrote into what it read.
    expect(m.base).toEqual(FROM_HA)
  })

  it('adds and removes rows without touching the others', () => {
    const m = readAutomation(FROM_HA)
    const added = touch(m, 'actions', [...m.actions.filter((r) => r.fields.kind !== 'delay'), newRow<ActionFields>({ kind: 'scene', scene: 'scene.bedtime' })])
    const out = writeAutomation(added)
    expect(out.actions).toEqual([FROM_HA.actions![0], FROM_HA.actions![2], FROM_HA.actions![3], { action: 'scene.turn_on', target: { entity_id: 'scene.bedtime' } }])
    expect(out.triggers).toEqual(FROM_HA.triggers)
    expect(out.variables).toEqual({ level: 60 })
  })

  it('writes a new automation in the current spelling', () => {
    const m = blankAutomation()
    const out = writeAutomation({
      ...touch(touch(m, 'triggers', [newRow<TriggerFields>({ kind: 'sun', event: 'sunrise', offsetMin: 10 })]), 'actions',
        [newRow<ActionFields>({ kind: 'media', service: 'volume_set', entities: ['media_player.voice_pe'], volume: 35, content: '' })]),
      alias: 'Wake',
    })
    expect(out).toEqual({
      alias: 'Wake', description: '', mode: 'single', conditions: [],
      triggers: [{ trigger: 'sun', event: 'sunrise', offset: '00:10:00' }],
      actions: [{ action: 'media_player.volume_set', target: { entity_id: 'media_player.voice_pe' }, data: { volume_level: 0.35 } }],
    })
  })

  it('leaves a row the form cannot fully show to the raw view', () => {
    const extra: HomeAutomationConfig = {
      alias: 'Extras',
      triggers: [
        { trigger: 'state', entity_id: 'light.desk_lamp', to: 'on', for: { minutes: 5 } },
        { trigger: 'state', entity_id: 'media_player.voice_pe', attribute: 'volume_level' },
        { trigger: 'state', entity_id: 'switch.fan_plug', not_to: 'unavailable' },
        { trigger: 'time', at: '07:00:00', weekday: ['mon'] },
        { trigger: 'time', at: '07:00:00', enabled: false },
        { trigger: 'state', entity_id: 'light.desk_lamp', to: 'on', id: 'lamp' },
      ],
      conditions: [
        { condition: 'state', entity_id: 'switch.fan_plug', state: 'on', match: 'any' },
        { condition: 'state', entity_id: 'switch.fan_plug', state: 'on', for: '00:05:00' },
        { condition: 'time', after: '06:00:00' },
      ],
      actions: [
        { action: 'light.turn_on', target: { entity_id: 'light.ceiling' }, data: { rgb_color: [255, 0, 0] } },
        { action: 'light.turn_on', target: { entity_id: 'light.ceiling' }, data: { brightness_pct: 50, transition: 2 }, metadata: {} },
        { action: 'media_player.play_media', target: { entity_id: 'media_player.voice_pe' }, data: { media: { media_content_id: 'x' } } },
        { action: 'media_player.volume_set', target: { entity_id: 'media_player.voice_pe' }, data: { volume_level: 0.3 } },
        { action: 'assist_satellite.announce', target: { entity_id: 'assist_satellite.voice_pe' }, data: { message: 'Hi', preannounce: false } },
        { action: 'light.turn_off', target: { entity_id: 'light.ceiling' }, enabled: false },
        { delay: '00:01:00', enabled: false },
      ],
    }
    const m = readAutomation(extra)
    expect(m.triggers.map((r) => r.fields.kind)).toEqual(['other', 'other', 'other', 'other', 'other', 'state'])
    expect(m.conditions.map((r) => r.fields.kind)).toEqual(['other', 'other', 'time'])
    expect(m.actions.map((r) => r.fields.kind)).toEqual(['other', 'light', 'other', 'media', 'other', 'other', 'other'])
    expect(writeAutomation(m)).toEqual(extra)
  })

  it('reads the raw view as an object with a name, or says why not', () => {
    expect(parseRaw('{"alias":"x","triggers":[]}')).toEqual({ config: { alias: 'x', triggers: [] } })
    expect(parseRaw('[1]')).toHaveProperty('error')
    expect(parseRaw('{"triggers":[]}')).toHaveProperty('error')
    expect(parseRaw('{')).toHaveProperty('error')
  })

  it('puts a removed row back after the row it followed, wherever that row went', () => {
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(() => newRow<ActionFields>({ kind: 'delay', seconds: 1 }))
    const { rows, removed } = removeRow([a, b, c, d], c.uid)
    expect(rows).toEqual([a, b, d])
    expect(removed).toEqual({ row: c, after: b.uid })
    // b moved to the end meanwhile: c follows it there, not back at index 2.
    expect(restoreRow(moveRow(rows, 1, 2), removed!)).toEqual([a, d, b, c])
    // b was removed too: c goes last rather than at a stale index.
    expect(restoreRow([a, d], removed!)).toEqual([a, d, c])
    // The first row comes back first; a row already back is not doubled.
    const first = removeRow([a, b], a.uid).removed!
    expect(restoreRow([b], first)).toEqual([a, b])
    expect(restoreRow([a, b], first)).toEqual([a, b])
  })

  it('names a step in a few words for its Undo toast', () => {
    const name = (id: string) => ({ 'light.desk_lamp': 'Desk lamp', 'scene.bedtime': 'Bedtime' } as Record<string, string>)[id] ?? id
    expect(describeRow({ kind: 'delay', seconds: 30 })).toBe('Wait 30 s')
    expect(describeRow({ kind: 'delay', seconds: 3660 })).toBe('Wait 1 h 1 min')
    expect(describeRow({ kind: 'time', at: '07:00:00' })).toBe('At 07:00')
    expect(describeRow({ kind: 'sun', event: 'sunset', offsetMin: -20 })).toBe('20 min before sunset')
    expect(describeRow({ kind: 'light', service: 'turn_on', entities: ['light.desk_lamp'], brightness: 60, kelvin: null }, name)).toBe('Lights on: Desk lamp')
    expect(describeRow({ kind: 'scene', scene: 'scene.bedtime' }, name)).toBe('Scene Bedtime')
    expect(describeRow({ kind: 'time', after: '22:00:00', before: '', weekdays: [] })).toBe('After 22:00')
    expect(describeRow({ kind: 'time', after: '22:00:00', before: '06:30:00', weekdays: [] })).toBe('22:00–06:30')
    expect(describeRow({ kind: 'other' })).toBe('a step')
  })
})
