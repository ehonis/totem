// The Home screens' own helpers (logic.ts).
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  automationRow, connectionWord, entityChoices, glowOf, hasMoreControls, hslHex, lightWords, opensAsConfig, roomSummary,
  showing, sortAutomations, withHomeApp,
} from './logic.ts'
import { readAutomation } from '../../lib/home/automationModel.ts'

const light = (over = {}) => ({ id: 'light.lamp', domain: 'light', name: 'Lamp', areaId: 'bed', state: 'on', available: true, attrs: {}, ...over })

test('Home joins the Overview app row after Fleet only when it is set up', () => {
  const apps = [{ id: 'totems' }, { id: 'fleet' }, { id: 'logs' }]
  assert.deepEqual(withHomeApp(apps, false, { id: 'home' }).map((a) => a.id), ['totems', 'fleet', 'logs'])
  assert.deepEqual(withHomeApp(apps, true, { id: 'home' }).map((a) => a.id), ['totems', 'fleet', 'home', 'logs'])
  assert.deepEqual(withHomeApp([{ id: 'a' }], true, { id: 'home' }).map((a) => a.id), ['a', 'home'])
})

test('the connection pill says Offline before Reconnecting, and nothing while both work', () => {
  assert.equal(connectionWord(true, false), null)
  assert.equal(connectionWord(true, true), 'Reconnecting')
  assert.equal(connectionWord(false, true), 'Offline')
})

test('the room line counts lights only, then the climate', () => {
  const view = {
    lights: [light(), light({ id: 'light.b', state: 'off' }), light({ id: 'switch.plug', domain: 'switch' })],
    scenes: [], speakers: [], offline: [],
    climate: [{ ...light({ id: 'sensor.t', domain: 'sensor', state: '21.5' }), attrs: { unit_of_measurement: '°C' } }],
  }
  assert.equal(roomSummary(view), '1 of 2 lights on · 21.5 °C')
  assert.equal(roomSummary({ lights: [], scenes: [], speakers: [], offline: [], climate: [] }), 'Nothing here yet')
  assert.equal(roomSummary({ ...view, lights: [light({ state: 'off' })], climate: [] }), 'Lights off')
})

test('a light row says its state; only a light that dims or colours opens a sheet', () => {
  assert.equal(lightWords(light({ attrs: { brightness: 128 } })), 'On · 50%')
  assert.equal(lightWords(light({ state: 'off' })), 'Off')
  assert.equal(lightWords(light({ available: false })), 'Unavailable')
  assert.equal(hasMoreControls(light({ attrs: { supported_color_modes: ['onoff'] } })), false)
  assert.equal(hasMoreControls(light({ attrs: { supported_color_modes: ['color_temp'] } })), true)
  assert.equal(hasMoreControls(light({ id: 'switch.p', domain: 'switch' })), false)
})

test('the bulb glows in its colour, by its warmth, or amber; not when off', () => {
  assert.equal(glowOf(light({ state: 'off' })), null)
  assert.equal(glowOf(light()), '#e3b341')
  assert.equal(glowOf(light({ attrs: { color_temp_kelvin: 2200, color_mode: 'color_temp' } })), '#ffb547')
  assert.equal(glowOf(light({ attrs: { color_temp_kelvin: 6500, color_mode: 'color_temp' } })), '#cfe3ff')
  assert.equal(glowOf(light({ attrs: { hs_color: [0, 100], color_mode: 'hs' } })), hslHex(0, 100, 62))
  assert.equal(hslHex(0, 100, 50), '#ff0000')
  assert.equal(hslHex(120, 100, 25), '#008000')
})

test('a swatch is lit when the light is near that colour', () => {
  assert.equal(showing(light({ attrs: { hs_color: [358, 85], color_mode: 'hs' } }), [0, 90]), true)
  assert.equal(showing(light({ attrs: { hs_color: [30, 85], color_mode: 'hs' } }), [0, 90]), false)
  assert.equal(showing(light({ attrs: { hs_color: [0, 90], color_mode: 'color_temp' } }), [0, 90]), false)
})

test('automations: alarms first, opening in Alarms; YAML ones not editable', () => {
  const a = (over) => ({ id: 'x', name: 'X', enabled: true, lastTriggered: null, ownedByTotem: false, entityId: 'automation.x', editable: true, ...over })
  const list = sortAutomations([a({ id: 'b', name: 'B' }), a({ id: 'totem_alarm_1', name: 'Z alarm' }), a({ id: 'a', name: 'A' })])
  assert.deepEqual(list.map((x) => x.id), ['totem_alarm_1', 'a', 'b'])
  assert.deepEqual(automationRow(list[0]), { alarm: true, opens: true, meta: 'Alarm · opens in Alarms' })
  assert.equal(automationRow(a({ editable: false })).opens, false)
  assert.match(automationRow(a({ editable: false })).meta, /YAML/)
  assert.deepEqual(automationRow(a({ lastTriggered: new Date(1000).toISOString() }), 1000 + 120_000), { alarm: false, opens: true, meta: 'Ran 2 min ago' })
})

test('the editor opens on the config only when the form can show none of its steps', () => {
  assert.equal(opensAsConfig(readAutomation({ alias: 'a', triggers: [{ trigger: 'template', value_template: '{{ 1 }}' }], actions: [{ choose: [] }] })), true)
  assert.equal(opensAsConfig(readAutomation({ alias: 'a', triggers: [{ trigger: 'time', at: '07:00:00' }], actions: [{ choose: [] }] })), false)
  assert.equal(opensAsConfig(readAutomation({ alias: 'a', triggers: [], actions: [] })), false)
})

test('a picker offers its domains, unchosen, by name', () => {
  const es = [light({ id: 'light.b', name: 'Beta' }), light({ id: 'light.a', name: 'Alpha' }), light({ id: 'switch.c', domain: 'switch', name: 'C' })]
  assert.deepEqual(entityChoices(es, ['light'], ['light.b']).map((e) => e.id), ['light.a'])
})

test('times go to the picker and back as HA writes them', async () => {
  const { timeToDate, dateToTime, typedNumber } = await import('./logic.ts')
  const d = timeToDate('7:05')
  assert.equal(d.getHours(), 7)
  assert.equal(d.getMinutes(), 5)
  assert.equal(dateToTime(d), '07:05:00')
  assert.equal(dateToTime(timeToDate('22:30:15')), '22:30:15')
  assert.equal(typedNumber('', 1, 100), null)
  assert.equal(typedNumber('250', 1, 100), 100)
  assert.equal(typedNumber('abc', 1, 100), null)
  assert.equal(typedNumber('0', 1, 100), 1)
})

test('the picker filter matches every typed word in the name or id', async () => {
  const { filterPick } = await import('./logic.ts')
  const items = [{ id: 'light.desk_lamp', name: 'Desk lamp' }, { id: 'light.bedroom_lamp', name: 'Bedroom lamp' }, { id: 'switch.fan_plug', name: 'Fan' }]
  assert.deepEqual(filterPick(items, '').map((i) => i.id), items.map((i) => i.id))
  assert.deepEqual(filterPick(items, 'LAMP').map((i) => i.id), ['light.desk_lamp', 'light.bedroom_lamp'])
  assert.deepEqual(filterPick(items, 'lamp bed').map((i) => i.id), ['light.bedroom_lamp'])
  assert.deepEqual(filterPick(items, 'switch.').map((i) => i.id), ['switch.fan_plug'])
  assert.deepEqual(filterPick(items, 'garage'), [])
})
