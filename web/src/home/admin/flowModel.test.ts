// The config-flow renderer model against steps recorded from a real Home Assistant
// (fixtures/flows.json: Met.no, Spotify, Govee, Philips Hue, ZHA, Template).
import { describe, expect, it } from 'vitest'
import recorded from './fixtures/flows.json'
import refused from './fixtures/errors.json'
import {
  areaUse, backingUp, backupDone, backupOutcome, carryValues, errorField, flowErrors, ownerWords, fieldsOf, fillPlaceholders, humanize, initialValues, inlineParts, needsRegistry,
  optionsFor, plainText, searchIntegrations, secondsLeft, sizeWords, toInput, validate, viewOf, type FlowField,
} from './flowModel'
import type { AdminRegistry, FlowAnswer, SystemStatus } from './types'

const flows = (recorded as unknown as { flows: Record<string, FlowAnswer> }).flows
const flow = (key: string) => {
  const f = flows[key]
  if (!f) throw new Error(`no fixture ${key}`)
  return f
}
const field = (fields: FlowField[], name: string) => {
  const f = fields.find((x) => x.name === name)
  if (!f) throw new Error(`no field ${name}`)
  return f
}

describe('recorded steps from four-plus integrations', () => {
  it('Met.no: a location and a number with its unit, labelled from HA’s strings', () => {
    const view = viewOf(flow('met.user'))
    if (view.kind !== 'form') throw new Error(view.kind)
    expect(view.text.title).toBe('Location')
    expect(view.text.description).toBe('Meteorologisk institutt')
    expect(view.fields.map((f) => [f.name, f.kind, f.label, f.required])).toEqual([
      ['location', 'location', 'Location', true],
      ['elevation', 'number', 'Elevation', true],
    ])
    const elevation = field(view.fields, 'elevation')
    if (elevation.kind !== 'number') throw new Error()
    expect([elevation.unit, elevation.integer]).toEqual(['m', true])
    const values = initialValues(flow('met.user').step, view.fields)
    expect(values).toEqual({ location: { latitude: 0, longitude: 0 }, elevation: 0 })
    expect(validate(view.fields, values)).toEqual({})
    expect(toInput(view.fields, { location: { latitude: '52.1', longitude: '4.3' }, elevation: '5' })).toEqual({ location: { latitude: 52.1, longitude: 4.3 }, elevation: 5 })
    expect(validate(view.fields, { location: { latitude: 95, longitude: 0 }, elevation: 'high' })).toEqual({
      location: expect.stringMatching(/latitude/),
      elevation: 'Elevation must be a number',
    })
  })

  it('Met.no: the entry it made', () => {
    const view = viewOf(flow('met.created'))
    expect(view.kind).toBe('done')
    if (view.kind !== 'done') return
    expect(view.text.title).toBe('Meteorologisk institutt (Met.no) added')
    expect(view.entryTitle).toBe('Met.no (52.0, 4.0)')
  })

  it('Spotify: no credentials is an abort in HA’s shared words; with them, a page to open', () => {
    const abort = viewOf(flow('spotify.missing_credentials'))
    expect(abort).toMatchObject({ kind: 'abort', reason: 'missing_credentials', text: { title: "Couldn't add Spotify", description: 'The integration requires application credentials.' } })
    const ext = viewOf(flow('spotify.external'))
    if (ext.kind !== 'external') throw new Error(ext.kind)
    expect(ext.url).toMatch(/^https:\/\/accounts\.spotify\.com\/authorize\?/)
    expect(ext.text.title).toBe('Sign in to Spotify')
  })

  it('Govee: a confirm step with no fields, then no devices found', () => {
    const confirm = viewOf(flow('govee.confirm'))
    expect(confirm).toMatchObject({ kind: 'form', fields: [], text: { description: 'Do you want to start setup?' } })
    expect(viewOf(flow('govee.no_devices'))).toMatchObject({ kind: 'abort', text: { description: 'No devices found on the network' } })
  })

  it('Philips Hue: a host field with its help, and a failed connection', () => {
    const view = viewOf(flow('hue.manual'))
    if (view.kind !== 'form') throw new Error(view.kind)
    expect(view.text.title).toBe('Manually configure a Hue bridge')
    expect(view.fields[0]).toMatchObject({ kind: 'text', name: 'host', label: 'Host', help: 'The hostname or IP address of your Hue bridge.', secret: false, required: true })
    expect(validate(view.fields, {})).toEqual({ host: 'Host is needed' })
    expect(toInput(view.fields, { host: '  hue.local ' })).toEqual({ host: 'hue.local' })
    expect(viewOf(flow('hue.cannot_connect'))).toMatchObject({ kind: 'abort', text: { description: 'Failed to connect' } })
  })

  it('ZHA: the serial port is a pick list of the ports HA sees, a typed path the fallback; a select; ints; a base error', () => {
    const port = viewOf(flow('zha.choose_serial_port'))
    if (port.kind !== 'form') throw new Error(port.kind)
    expect(port.fields[0]).toMatchObject({ kind: 'select', custom: true, options: [], label: 'Serial device path' })
    expect(toInput(port.fields, { path: '/dev/ttyUSB0' })).toEqual({ path: '/dev/ttyUSB0' })
    const withPorts = { ...flow('zha.choose_serial_port'), step: { ...flow('zha.choose_serial_port').step, choices: { path: [{ value: '/dev/ttyACM0', label: 'SkyConnect (/dev/ttyACM0)' }] } } }
    const picked = viewOf(withPorts)
    if (picked.kind !== 'form') throw new Error(picked.kind)
    expect(picked.fields[0]).toMatchObject({ kind: 'select', custom: true, options: [{ value: '/dev/ttyACM0', label: 'SkyConnect (/dev/ttyACM0)' }] })

    const radio = viewOf(flow('zha.pick_radio'))
    if (radio.kind !== 'form') throw new Error(radio.kind)
    const radioType = field(radio.fields, 'radio_type')
    if (radioType.kind !== 'select') throw new Error(radioType.kind)
    expect(radioType.options).toHaveLength(6)
    expect(radioType.options[0].value).toMatch(/^EZSP/)

    const config = viewOf(flow('zha.port_config'))
    if (config.kind !== 'form') throw new Error(config.kind)
    expect(config.text.title).toBe('Serial port settings')
    expect(config.fields.map((f) => f.kind)).toEqual(['text', 'number', 'select'])
    expect(initialValues(flow('zha.port_config').step, config.fields)).toEqual({ path: '/dev/ttyUSB0', baudrate: 115200, flow_control: 'none' })
    expect(validate(config.fields, { path: '/dev/ttyUSB0', baudrate: '115200.5', flow_control: 'none' })).toEqual({ baudrate: 'Serial port speed must be a whole number' })

    const failed = viewOf(flow('zha.port_config_error'))
    expect(failed).toMatchObject({ kind: 'form', baseError: 'Failed to connect' })
  })

  it('Template: a menu with HA’s option names, then a form with a section and a device selector', () => {
    const menu = viewOf(flow('template.menu'))
    if (menu.kind !== 'menu') throw new Error(menu.kind)
    expect(menu.text.title).toBe('Template helper')
    expect(menu.options.find((o) => o.value === 'binary_sensor')?.label).toBe('Binary sensor')
    expect(menu.options).toHaveLength(20)

    const sensor = viewOf(flow('template.sensor'))
    if (sensor.kind !== 'form') throw new Error(sensor.kind)
    expect(sensor.lastStep).toBe(true)
    expect(sensor.fields.map((f) => [f.name, f.kind])).toEqual([
      ['name', 'text'], ['state', 'unknown'], ['device_class', 'unknown'], ['state_class', 'unknown'],
      ['unit_of_measurement', 'unknown'], ['device_id', 'device'], ['additional_options', 'section'],
    ])
    const section = field(sensor.fields, 'additional_options')
    if (section.kind !== 'section') throw new Error()
    expect(section.label).toBe('Additional options')
    expect(section.fields[0]).toMatchObject({ name: 'availability', label: 'Availability' })
    expect(needsRegistry(sensor.fields)).toBe(true)
    const values = { ...initialValues(flow('template.sensor').step, sensor.fields), name: 'Room temp', state: '{{ 21 }}' }
    expect(validate(sensor.fields, values)).toEqual({})
    expect(toInput(sensor.fields, values)).toEqual({ name: 'Room temp', state: '{{ 21 }}' })
    expect(toInput(sensor.fields, { ...values, additional_options: { availability: '{{ true }}' } }).additional_options).toEqual({ availability: '{{ true }}' })
  })
})

describe('selectors and types no recording had', () => {
  const step = (dataSchema: unknown[], extra: Record<string, unknown> = {}): FlowAnswer => ({
    step: { type: 'form', flowId: 'f', handler: 'demo', stepId: 'user', dataSchema, errors: {}, placeholders: {}, menuOptions: null, url: null, progressAction: null, reason: null, title: null, lastStep: false, translationDomain: null, ...extra } as FlowAnswer['step'],
    strings: {
      'component.demo.config.step.user.title': 'Connect to {host}',
      'component.demo.config.step.user.description': 'See [the docs](https://example.com/docs) for **{host}**.',
      'component.demo.config.error.invalid_auth': 'Invalid authentication',
      'component.demo.selector.mode.options.fast': 'Fast mode',
      'component.demo.config.progress.wait_for_device': 'Waiting for {name}…',
    },
    integration: 'Demo',
  })

  it('password, text types, booleans, multi-selects, durations, entities and areas', () => {
    const answer = step([
      { type: 'string', name: 'password', required: true },
      { name: 'token', selector: { text: { type: 'password' } }, required: true },
      { name: 'email', selector: { text: { type: 'email', multiline: false } } },
      { type: 'boolean', name: 'verify_ssl', default: true },
      { type: 'multi_select', name: 'zones', options: { a: 'Zone A', b: 'Zone B' }, default: ['a'] },
      { name: 'mode', selector: { select: { options: ['fast', 'slow'], translation_key: 'mode' } } },
      { name: 'scan', selector: { duration: { enable_day: false } } },
      { name: 'light', selector: { entity: { filter: [{ domain: 'light' }], multiple: true } } },
      { name: 'room', selector: { area: {} } },
      { name: 'level', selector: { number: { min: 0, max: 100, step: 1, mode: 'slider' } } },
      { type: 'constant', name: 'version', value: 2 },
    ], { errors: { token: 'invalid_auth' }, placeholders: { host: 'bridge.local' } })
    const view = viewOf(answer)
    if (view.kind !== 'form') throw new Error(view.kind)
    expect(view.text.title).toBe('Connect to bridge.local')
    expect(view.text.description).toBe('See the docs for bridge.local.')
    expect(view.text.links).toEqual([{ text: 'the docs', url: 'https://example.com/docs' }])
    const f = Object.fromEntries(view.fields.map((x) => [x.name, x]))
    expect(f.password).toMatchObject({ kind: 'text', secret: true, inputType: 'password', label: 'Password' })
    expect(f.token).toMatchObject({ kind: 'text', secret: true, error: 'Invalid authentication' })
    expect(f.email).toMatchObject({ kind: 'text', inputType: 'email', label: 'Email' })
    expect(f.verify_ssl).toMatchObject({ kind: 'boolean', label: 'Verify SSL' })
    expect(f.zones).toMatchObject({ kind: 'select', multiple: true, options: [{ value: 'a', label: 'Zone A' }, { value: 'b', label: 'Zone B' }] })
    expect(f.mode).toMatchObject({ kind: 'select', options: [{ value: 'fast', label: 'Fast mode' }, { value: 'slow', label: 'slow' }] })
    expect(f.scan).toMatchObject({ kind: 'duration', days: false })
    expect(f.light).toMatchObject({ kind: 'entity', multiple: true, domains: ['light'] })
    expect(f.level).toMatchObject({ kind: 'number', min: 0, max: 100, slider: true, integer: true })

    const values = initialValues(answer.step, view.fields)
    expect(values).toEqual({ verify_ssl: true, zones: ['a'], light: [] })
    expect(validate(view.fields, values)).toEqual({ password: 'Password is needed', token: 'Token is needed' })
    const input = toInput(view.fields, { ...values, password: ' pa ss ', token: 't', scan: { hours: '1', minutes: '', seconds: '30' }, level: '150', room: 'bedroom' })
    expect(input).toEqual({ password: ' pa ss ', token: 't', verify_ssl: true, zones: ['a'], scan: { hours: 1, seconds: 30 }, level: 150, room: 'bedroom', version: 2 })
    expect(validate(view.fields, { ...values, password: 'x', token: 'y', level: 150 })).toEqual({ level: 'Level must be at most 100' })

    const registry: AdminRegistry = {
      areas: [{ id: 'kitchen', name: 'Kitchen' }, { id: 'bedroom', name: 'Bedroom' }],
      devices: [{ id: 'd1', name: 'Lamp', ownName: null, areaId: null, manufacturer: null, model: null, integration: 'zha', entityIds: ['light.lamp'] }],
      entities: [
        { id: 'light.lamp', domain: 'light', name: 'Lamp', ownName: null, areaId: null, deviceId: 'd1', disabled: false },
        { id: 'switch.fan', domain: 'switch', name: 'Fan', ownName: null, areaId: null, deviceId: null, disabled: false },
      ],
    }
    expect(optionsFor(f.light, registry)).toEqual([{ value: 'light.lamp', label: 'Lamp' }])
    expect(optionsFor(f.room, registry).map((o) => o.label)).toEqual(['Bedroom', 'Kitchen'])
  })

  it('progress, external_done and an unknown step type', () => {
    expect(viewOf(step([], { type: 'progress', progressAction: 'wait_for_device', placeholders: { name: 'the bridge' } }))).toMatchObject({ kind: 'progress', text: { description: 'Waiting for the bridge…' } })
    expect(viewOf(step([], { type: 'external_done' })).kind).toBe('progress')
    expect(viewOf(step([], { type: 'show_progress_v9' }))).toMatchObject({ kind: 'unknown', type: 'show_progress_v9' })
  })
})

describe('helpers', () => {
  it('words and numbers', () => {
    expect(humanize('api_key')).toBe('API key')
    expect(humanize('no_devices_found')).toBe('No devices found')
    expect(fillPlaceholders('Hi {name}, {missing}', { name: 'there' })).toBe('Hi there, {missing}')
    expect(plainText('**Bold** and `code`<br>next').text).toBe('Bold and `code`\nnext')
    expect(inlineParts('Path or `socket://` address')).toEqual([{ text: 'Path or ', code: false }, { text: 'socket://', code: true }, { text: ' address', code: false }])
    expect(searchIntegrations([{ domain: 'met', name: 'Meteorologisk institutt (Met.no)' }, { domain: 'hue', name: 'Philips Hue' }], 'philips hue').map((i) => i.domain)).toEqual(['hue'])
    expect(searchIntegrations([{ domain: 'govee_light_local', name: 'Govee lights local' }], 'light local')).toHaveLength(1)
    expect(secondsLeft('2026-01-01T00:01:00Z', Date.parse('2026-01-01T00:00:00.5Z'))).toBe(60)
    expect(secondsLeft('2026-01-01T00:01:00Z', Date.parse('2026-01-01T00:05:00Z'))).toBe(0)
    expect(secondsLeft(null, 0)).toBe(0)
    expect(sizeWords(51200)).toBe('50 KB')
    expect(sizeWords(1.4 * 1024 ** 3)).toBe('1.4 GB')
    expect(sizeWords(null)).toBe('')
  })
})

describe('review round 1', () => {
  it('keeps what was typed when HA shows the same form again with an error', () => {
    const before = flow('zha.port_config').step
    const after = flow('zha.port_config_error').step
    const fields = fieldsOf(after, flow('zha.port_config_error').strings)
    const typed = { path: '/dev/ttyACM0', baudrate: '460800', flow_control: 'hardware' }
    expect(carryValues(before, after, typed, fields)).toEqual(typed)
    // Another step: HA's suggestions, not the last step's values.
    expect(carryValues(flow('zha.pick_radio').step, after, { radio_type: 'x' }, fields)).toEqual({ path: '/dev/ttyUSB0', baudrate: 115200, flow_control: 'software' })
  })

  it('puts HA’s 400 for malformed input on the field it names', () => {
    const fields = fieldsOf(flow('zha.port_config').step, {})
    expect(errorField("Home Assistant answered 400: User input malformed: expected int for dictionary value @ data['baudrate']", fields)).toBe('baudrate')
    expect(errorField("… @ data['nope']", fields)).toBe(null)
    expect(errorField('Home Assistant did not answer in time', fields)).toBe(null)
  })

  it('takes typed values for a free-form multi-select (custom values, nothing to pick)', () => {
    const view = viewOf({ ...flow('hue.manual'), step: { ...flow('hue.manual').step, dataSchema: [{ name: 'known_hosts', selector: { select: { options: [], multiple: true, custom_value: true } } }] } })
    if (view.kind !== 'form') throw new Error(view.kind)
    expect(toInput(view.fields, { known_hosts: '192.0.2.5\n 192.0.2.6, ' })).toEqual({ known_hosts: ['192.0.2.5', '192.0.2.6'] })
  })

  const status = (backup: Partial<SystemStatus['backup']>): SystemStatus => ({ components: [], updates: [], backup: { error: null, state: 'idle', last: null, count: 0, lastAutomatic: null, nextAutomatic: null, ...backup } })
  const b = (id: string, at: string) => ({ id, name: id, at, size: 1, agents: 1, failed: false })

  it('a backup is done when HA is idle with a newer one, whatever the count (retention)', () => {
    const before = b('old', '2026-11-26T00:00:00.000Z')
    expect(backupDone(before, status({ state: 'create_backup', last: before, count: 3 }))).toBe(false)
    expect(backupDone(before, status({ last: before, count: 3 }))).toBe(false)
    // Retention deleted the oldest as the new one landed: the count stayed at 3.
    expect(backupDone(before, status({ last: b('new', '2026-11-27T00:00:00.000Z'), count: 3 }))).toBe(true)
    expect(backupDone(null, status({ last: b('first', '2026-11-27T00:00:00.000Z'), count: 1 }))).toBe(true)
    expect(backupDone(null, status({ error: 'unreachable' }))).toBe(false)
    expect(backingUp(status({ state: 'create_backup' }))).toBe(true)
    expect(backingUp(status({}))).toBe(false)
  })

  it('an area’s use is HA’s count, hidden things named', () => {
    const registry: AdminRegistry = {
      areas: [],
      devices: [{ id: 'd', name: 'Lamp', ownName: null, areaId: 'study', manufacturer: null, model: null, integration: 'zha', entityIds: [] }],
      entities: [],
    }
    expect(areaUse({ id: 'study', name: 'Study', count: 3, hidden: 2 }, registry)).toEqual({ used: 3, words: "1 in it · 2 hidden items (Home Assistant's own)" })
    expect(areaUse({ id: 'den', name: 'Den', count: 1, hidden: 1 }, registry)).toEqual({ used: 1, words: "1 hidden item (Home Assistant's own)" })
    expect(areaUse({ id: 'hall', name: 'Hall', count: 0, hidden: 0 }, registry)).toEqual({ used: 0, words: 'Empty' })
    expect(areaUse({ id: 'study', name: 'Study' }, registry).used).toBe(1)
  })
})

describe('review round 2', () => {
  it('puts HA 2026.11’s real refusals on their fields (recorded 400 bodies)', () => {
    const esphome = refused['esphome.user'] as unknown as Record<string, unknown>
    const espFields = fieldsOf({ ...flow('hue.manual').step, handler: 'esphome', stepId: 'user', dataSchema: esphome.data_schema as never }, {})
    expect(flowErrors(refused['esphome.port'].body.errors as never, espFields)).toEqual({ fields: { port: 'Enter a whole number' }, base: null })
    const met = fieldsOf(flow('met.user').step, {})
    expect(flowErrors(refused['met.latitude'].body.errors as never, met)).toEqual({ fields: { location: 'invalid latitude' }, base: null })
    expect(flowErrors(refused['met.elevation'].body.errors as never, met)).toEqual({ fields: { elevation: 'Enter a number' }, base: null })
    // Nothing to put it on: one line for the form, in words, never raw JSON.
    expect(flowErrors({ base: ['cannot_connect'], other: 'nope' }, met)).toEqual({ fields: {}, base: "Home Assistant didn't accept that: cannot_connect; nope" })
    expect(flowErrors(null, met)).toEqual({ fields: {}, base: null })
  })

  it('a backup that went idle with nothing new is failed, not still running', () => {
    const idle = (backup: Partial<SystemStatus['backup']>): SystemStatus => ({ components: [], updates: [], backup: { error: null, state: 'idle', last: null, count: 0, lastAutomatic: null, nextAutomatic: null, ...backup } })
    const old = { id: 'old', name: 'old', at: '2026-11-26T00:00:00.000Z', size: 1, agents: 1, failed: false }
    const before = idle({ last: old, lastEvent: { state: 'completed', reason: null } }).backup
    expect(backupOutcome(before, idle({ state: 'create_backup', last: old }), true)).toBe('running')
    expect(backupOutcome(before, idle({ last: old }), true)).toBe('failed')
    expect(backupOutcome(before, idle({ last: old }), false)).toBe('running')
    expect(backupOutcome(before, idle({ last: old, lastEvent: { state: 'failed', reason: 'upload_failed' } }), false)).toBe('failed')
    expect(backupOutcome(before, idle({ last: { ...old, id: 'new', at: '2026-11-27T00:00:00.000Z' } }), true)).toBe('done')
  })
})

describe('review round 3', () => {
  it('says HA’s refusals in the owner’s words, and leaves the rest as HA wrote them', () => {
    expect(ownerWords('expected int')).toBe('Enter a whole number')
    expect(ownerWords('expected float')).toBe('Enter a number')
    expect(ownerWords('value must be at most 65535')).toBe('Enter 65535 or less')
    expect(ownerWords('required key not provided')).toBe('This is needed')
    expect(ownerWords('invalid latitude')).toBe('invalid latitude')
  })
})
