// home/mcp.ts — Home Assistant for agents: totem_home_* on /mcp, home__* in the gateway.
//
// Agents control devices and edit automations (docs/home-design.md invariant 6);
// they get no admin power: no pairing, integrations, areas or HA config. Service
// calls go through the same allowlist as the dashboard's (home/allowlist.ts),
// and so do the service calls inside an automation an agent writes. The bridge
// lists these only while HA_URL and HA_TOKEN are set.
import { BROWN_NOISE_ON, SLEEP_SOUNDS, brownNoise } from './brown-noise.ts'

const READ = Object.freeze({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false })
// Turning a light on twice leaves it on, but a toggle or a script is not idempotent,
// and a call can undo the owner's own setting.
const CONTROL = Object.freeze({ readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false })
const EDIT = Object.freeze({ readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false })
const S = { type: 'string' }
const B = { type: 'boolean' }
const N = { type: 'number' }
const O = { type: 'object' }
const output = (properties, required) => ({
  type: 'object', properties: { fetchedAt: S, ...properties }, required: ['fetchedAt', ...required],
})
const ENTITY = { ...O, description: '{ id, domain, name, areaId, state, available, attrs }: attrs is a per-domain allowlist of HA attributes.' }
const AUTOMATION = { ...O, description: '{ id, entityId, name, enabled, lastTriggered, ownedByTotem, editable }: id is the config id the other tools take.' }
const ALARM = { ...O, description: '{ id, label, enabled, time, days | date, sound, volume, escalate, sunrise, snooze, dismiss, skipAway, phoneAlert, skipNext, summary, nextAt }' }
const DELETE = Object.freeze({ readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false })
const ALARM_SPEC = {
  ...O,
  description: 'An alarm. Required for a new one: time ("06:30", 24-hour local time) and either days (["mon","tue","wed","thu","fri"]; sun…sat) or date ("YYYY-MM-DD", rings once). '
    + 'Optional: id (to edit an existing alarm; omitted fields keep their value), label (≤60 chars, spoken), enabled, '
    + 'sound { kind: "tone" | "spotify" | "brown", playlist (spotify only: a Music Assistant URI like spotify:playlist:… or a name) }, '
    + 'volume { start 0.01–1, max 0.05–1, rampMinutes 0–30 }, escalate { afterMinutes 0–60 (0 = never), lights: ["light.x"] }, '
    + 'sunrise { minutes 1–60 before, lights: ["light.x"] } or null, snooze { minutes 1–30, max 0–10 }, '
    + 'dismiss { lights: ["light.x"], weather: "weather.x", calendars: ["calendar.x"], playlist }, skipAway (default true: no ring on the owner\'s away days), '
    + 'phoneAlert (default false: a time-sensitive push when it rings), skipNext ("YYYY-MM-DD" or null). Entity ids must exist in Home Assistant (totem_home_list_entities).',
}

export const HOME_MCP_TOOL_DEFINITIONS = Object.freeze([
  {
    name: 'totem_home_get_state',
    title: 'Read a Home Assistant entity',
    description: 'The current state of one Home Assistant entity (a light, switch, speaker, sensor…) by entity id, e.g. light.bedroom_lamp. Use totem_home_list_entities to find an id.',
    inputSchema: { type: 'object', properties: { entityId: { ...S, description: 'The entity id, domain.object_id.' } }, required: ['entityId'], additionalProperties: false },
    annotations: READ,
    outputSchema: output({ entity: { type: ['object', 'null'], description: `${ENTITY.description} Null when HA has no such entity.` } }, ['entity']),
  },
  {
    name: 'totem_home_list_entities',
    title: 'List Home Assistant entities',
    description: 'Entities in the owner\'s Home Assistant with their current state, filtered by domain (light, switch, scene, media_player, sensor…), area id, or words in the name. Also returns the areas.',
    inputSchema: {
      type: 'object',
      properties: {
        domain: { ...S, description: 'Only this domain, e.g. light.' },
        areaId: { ...S, description: 'Only this area (ids are in `areas`).' },
        query: { ...S, description: 'Words that must all appear in the name or id.' },
        limit: { ...N, description: 'At most this many (default 200, max 1000).' },
      },
      additionalProperties: false,
    },
    annotations: READ,
    outputSchema: output({
      entities: { type: 'array', items: ENTITY },
      count: { ...N, description: 'How many matched, before the limit.' },
      truncated: B,
      areas: { type: 'array', items: O, description: '{ id, name }' },
    }, ['entities', 'count']),
  },
  {
    name: 'totem_home_call_service',
    title: 'Control a Home Assistant device',
    description: 'Call a Home Assistant service to control a device: light.turn_on (data: brightness_pct, color_temp_kelvin), switch.toggle, scene.turn_on, media_player.volume_set, script.turn_on, input_text.set_value, tts.speak and so on. '
      + 'Only these domains are allowed: light, switch, scene, script, media_player, input_boolean, input_number, input_select, input_text, input_datetime, button, timer, automation (turn_on, turn_off, trigger, reload only), music_assistant, tts, assist_satellite. '
      + 'Anything else (homeassistant.*, shell_command.*, config changes) is refused, and so are the alarm engine\'s automations and helpers (totem_alarm_*, input_text.totem_*) and configuration buttons. '
      + 'Automation, input_text and button calls must name their entities in entity_id. '
      + 'Brown noise, any other sleep or background noise (white, fan, airplane, sleep sounds), rain and ocean sounds are totem_home_brown_noise, never music_assistant.play_media: a search for one is refused, because it would stream through the owner\'s Spotify.',
    inputSchema: {
      type: 'object',
      properties: {
        domain: { ...S, description: 'e.g. light' },
        service: { ...S, description: 'e.g. turn_on' },
        target: { ...O, description: '{ entity_id, area_id, device_id }: a string or a list of strings each.' },
        data: { ...O, description: 'The service\'s fields, e.g. { "brightness_pct": 40 }.' },
      },
      required: ['domain', 'service'],
      additionalProperties: false,
    },
    annotations: CONTROL,
    outputSchema: output({ ok: B, domain: S, service: S, changed: { type: 'array', items: ENTITY, description: 'The entities HA says changed.' } }, ['ok']),
  },
  {
    name: 'totem_home_brown_noise',
    title: 'Play or stop brown noise, rain or ocean sounds',
    description: `Start or stop brown noise on the voice satellite's speaker: the local loop Home Assistant plays on repeat (${BROWN_NOISE_ON}), with no internet and no music service. `
      + `sound rain or ocean plays those local loops instead (${SLEEP_SOUNDS.rain}, ${SLEEP_SOUNDS.ocean}); use them for rain or ocean and wave sounds. `
      + 'Use it whenever brown noise or any other sleep or background noise is asked for (white noise, fan or airplane noise, sleep sounds): this loop is the one noise here. Never search Music Assistant or Spotify for one. stop stops that speaker, whatever it is playing. '
      + '`started` names the script Home Assistant started; it does not wait for the sound. To change the volume, use totem_home_call_service media_player.volume_set on the speaker.',
    inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['start', 'stop'] }, sound: { type: 'string', enum: ['brown', 'rain', 'ocean'], description: 'Which loop start plays. Default brown, which is also every other noise (white, fan, airplane, sleep sounds).' } }, required: ['action'], additionalProperties: false },
    annotations: CONTROL,
    outputSchema: output({ ok: B, started: S, error: S }, ['ok']),
  },
  {
    name: 'totem_home_list_automations',
    title: 'List Home Assistant automations',
    description: 'Every automation in the owner\'s Home Assistant: name, whether it is on, when it last ran, and whether Totem made it (alarms are Totem\'s, with ids starting totem_alarm_). Pass withConfig to include each editable automation\'s full config.',
    inputSchema: { type: 'object', properties: { withConfig: { ...B, description: 'Also read each editable automation\'s config (slower).' } }, additionalProperties: false },
    annotations: READ,
    outputSchema: output({ automations: { type: 'array', items: AUTOMATION }, count: N }, ['automations', 'count']),
  },
  {
    name: 'totem_home_upsert_automation',
    title: 'Create or replace a Home Assistant automation',
    description: 'Write a Home Assistant automation (HA\'s own config format: alias, description, triggers, conditions, actions, mode). Without id it creates a new one with a totem_ id; with id it replaces that automation whole, so read it first with totem_home_list_automations withConfig. '
      + 'Every service the actions call must pass the same allowlist as totem_home_call_service, and service names must be written out (no templates). Alarm automations (ids starting totem_alarm_) belong to the alarm tools and are refused here. Webhook triggers, blueprints and event steps are refused.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { ...S, description: 'The automation\'s config id, to replace it. Omit to create.' },
        config: { ...O, description: '{ alias, description?, triggers: [...], conditions?: [...], actions: [...], mode? }' },
      },
      required: ['config'],
      additionalProperties: false,
    },
    annotations: EDIT,
    outputSchema: output({ ok: B, id: S, created: B }, ['ok', 'id']),
  },
  {
    name: 'totem_home_set_automation_enabled',
    title: 'Turn a Home Assistant automation on or off',
    description: 'Enable or disable one automation by its config id (or entity id). A disabled automation does not run until it is enabled again.',
    inputSchema: { type: 'object', properties: { id: S, enabled: B }, required: ['id', 'enabled'], additionalProperties: false },
    annotations: EDIT,
    outputSchema: output({ ok: B, id: S, entityId: S, enabled: { type: ['boolean', 'null'] } }, ['ok', 'id']),
  },
  {
    name: 'totem_home_list_alarms',
    title: 'List alarms',
    description: 'The owner\'s alarms (they ring from Home Assistant on the bedroom speaker): each one\'s time, days or date, sound, options, and when it rings next, plus the next alarm overall.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: READ,
    outputSchema: output({ alarms: { type: 'array', items: ALARM }, nextAlarm: { type: ['object', 'null'], description: '{ id, label, at }: the next ring of any alarm.' } }, ['alarms']),
  },
  {
    name: 'totem_home_set_alarm',
    title: 'Set an alarm',
    description: 'Create an alarm, or change one by passing its id (read it first with totem_home_list_alarms). '
      + 'Totem compiles it into a Home Assistant automation that rings even when Totem is down. Set enabled false to turn one off without deleting it.',
    inputSchema: { type: 'object', properties: { alarm: ALARM_SPEC }, required: ['alarm'], additionalProperties: false },
    annotations: EDIT,
    outputSchema: output({ alarm: ALARM, created: B, synced: { ...B, description: 'Whether Home Assistant has it now; false means it is saved and will be sent when HA is back.' }, error: S }, ['alarm', 'created', 'synced']),
  },
  {
    name: 'totem_home_delete_alarm',
    title: 'Delete an alarm',
    description: 'Delete one alarm by id, in Totem and in Home Assistant. To skip it for a while, set it with enabled false instead.',
    inputSchema: { type: 'object', properties: { id: S }, required: ['id'], additionalProperties: false },
    annotations: DELETE,
    outputSchema: output({ ok: B, id: S, synced: B, error: S }, ['ok', 'id']),
  },
])

export const HOME_MCP_TOOL_NAMES = HOME_MCP_TOOL_DEFINITIONS.map((d) => d.name)

const stamp = (payload) => ({ fetchedAt: new Date().toISOString(), ...payload })

/** Handlers take `(args, ctx)`: ctx is { actor, channel } for the audit the service writes. */
export function createHomeMcpTools({ service, alarms = null }) {
  const engine = () => {
    if (!alarms) throw new Error('alarms are not available')
    return alarms
  }
  return {
    totem_home_list_alarms: async () => {
      const { alarms: list, nextAlarm } = engine().list()
      return stamp({ alarms: list, nextAlarm })
    },
    // A spec, never HA config: the engine checks it and compiles the automation itself.
    totem_home_set_alarm: async ({ alarm }: Record<string, any> = {}, ctx?) => {
      if (!alarm || typeof alarm !== 'object' || Array.isArray(alarm)) throw new Error('alarm must be an object')
      return stamp(await engine().set(alarm, ctx))
    },
    totem_home_delete_alarm: async ({ id }: Record<string, any> = {}, ctx?) => stamp(await engine().remove(id, ctx)),
    totem_home_get_state: async ({ entityId }: { entityId?: string } = {}) => stamp({ entity: await service.getState(entityId) }),
    totem_home_list_entities: async (args = {}) => stamp(await service.listEntities(args)),
    totem_home_call_service: async ({ domain, service: name, target, data }: Record<string, any> = {}, ctx?) => stamp(await service.callService({ domain, service: name, target, data }, ctx)),
    totem_home_brown_noise: async ({ action, sound = 'brown' }: Record<string, any> = {}, ctx?) => {
      if (action !== 'start' && action !== 'stop') throw new Error('action must be start or stop')
      if (!['brown', 'rain', 'ocean'].includes(sound)) throw new Error('sound must be brown, rain or ocean')
      return stamp(await brownNoise(service, { on: action === 'start', sound }, ctx))
    },
    totem_home_list_automations: async ({ withConfig = false } = {}) => {
      const automations = await service.listAutomations()
      if (withConfig) {
        await Promise.all(automations.filter((a) => a.editable).map(async (a) => {
          try { a.config = (await service.getAutomation(a.id)).config } catch (e) { a.configError = e?.message || 'could not read' }
        }))
      }
      return stamp({ automations, count: automations.length })
    },
    totem_home_upsert_automation: async ({ id, config }: Record<string, any> = {}, ctx?) => stamp(await service.upsertAutomation({ id: id || null, config }, ctx)),
    totem_home_set_automation_enabled: async ({ id, enabled }: Record<string, any> = {}, ctx?) => {
      if (typeof enabled !== 'boolean') throw new Error('enabled must be true or false')
      return stamp(await service.runAutomation(id, enabled ? 'enable' : 'disable', ctx))
    },
  }
}
