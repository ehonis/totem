// The owner's Home Assistant: read entities, control devices through the bridge's allowlist,
// edit automations and alarms. No admin tools. Listed only while HA_URL and HA_TOKEN are set
// (home/mcp.ts).
import { BROWN_NOISE_ON, SLEEP_SOUNDS } from '../../home/brown-noise.ts'
import { ANN, S_BOOL, S_NUM, S_OBJ, S_STR, output, type ToolFamily } from './tool.ts'

const ENTITY = { ...S_OBJ, description: '{ id, domain, name, areaId, state, available, attrs }: attrs is a per-domain allowlist of HA attributes.' }
const AUTOMATION = { ...S_OBJ, description: '{ id, entityId, name, enabled, lastTriggered, ownedByTotem, editable }: id is the config id the other tools take.' }
const ALARM = { ...S_OBJ, description: '{ id, label, enabled, time, days | date, sound, volume, escalate, sunrise, snooze, dismiss, skipAway, phoneAlert, skipNext, summary, nextAt }' }
const ALARM_SPEC = {
  ...S_OBJ,
  description: 'An alarm. Required for a new one: time ("06:30", 24-hour local time) and either days (["mon","tue","wed","thu","fri"]; sun…sat) or date ("YYYY-MM-DD", rings once). '
    + 'Optional: id (to edit an existing alarm; omitted fields keep their value), label (≤60 chars, spoken), enabled, '
    + 'sound { kind: "tone" | "spotify" | "brown", playlist (spotify only: a Music Assistant URI like spotify:playlist:… or a name) }, '
    + 'volume { start 0.01–1, max 0.05–1, rampMinutes 0–30 }, escalate { afterMinutes 0–60 (0 = never), lights: ["light.x"] }, '
    + 'sunrise { minutes 1–60 before, lights: ["light.x"] } or null, snooze { minutes 1–30, max 0–10 }, '
    + 'dismiss { lights: ["light.x"], weather: "weather.x", calendars: ["calendar.x"], playlist }, skipAway (default true: no ring on the owner\'s away days), '
    + 'phoneAlert (default false: a time-sensitive push when it rings), skipNext ("YYYY-MM-DD" or null). Entity ids must exist in Home Assistant (totem_home_list_entities).',
}

export const home: ToolFamily = {
  id: 'home',
  gateway: 'bridge',
  about: 'The owner\'s Home Assistant (lights, scenes, speakers, automations), via the Totem bridge',
  gatewayInstructions: 'home__* (when present) are the owner\'s Home Assistant: home__list_entities and home__get_state read '
    + 'lights, switches, speakers and sensors, home__call_service controls them (only device domains; '
    + 'nothing that administers Home Assistant), and home__list_automations, home__save_automation and '
    + 'home__set_automation_enabled edit automations. Brown noise, and any other sleep or background noise '
    + '(white noise, fan or airplane noise, sleep sounds), is home__play_noise, the local loop, and so are rain and '
    + 'ocean sounds (its sound rain or ocean); never search Music Assistant or Spotify for one.',
  tools: [
    {
      name: 'totem_home_get_state',
      title: 'Read a Home Assistant entity',
      description: 'The current state of one Home Assistant entity (a light, switch, speaker, sensor…) by entity id, e.g. light.bedroom_lamp. Use totem_home_list_entities to find an id.',
      inputSchema: { type: 'object', properties: { entityId: { ...S_STR, description: 'The entity id, domain.object_id.' } }, required: ['entityId'], additionalProperties: false },
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
      outputSchema: output({ entity: { type: ['object', 'null'], description: `${ENTITY.description} Null when HA has no such entity.` } }, ['entity']),
    },
    {
      name: 'totem_home_list_entities',
      title: 'List Home Assistant entities',
      description: 'Entities in the owner\'s Home Assistant with their current state, filtered by domain (light, switch, scene, media_player, sensor…), area id, or words in the name. Also returns the areas.',
      inputSchema: {
        type: 'object',
        properties: {
          domain: { ...S_STR, description: 'Only this domain, e.g. light.' },
          areaId: { ...S_STR, description: 'Only this area (ids are in `areas`).' },
          query: { ...S_STR, description: 'Words that must all appear in the name or id.' },
          limit: { ...S_NUM, description: 'At most this many (default 200, max 1000).' },
        },
        additionalProperties: false,
      },
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
      outputSchema: output({
        entities: { type: 'array', items: ENTITY },
        count: { ...S_NUM, description: 'How many matched, before the limit.' },
        truncated: S_BOOL,
        areas: { type: 'array', items: S_OBJ, description: '{ id, name }' },
      }, ['entities', 'count']),
    },
    {
      name: 'totem_home_call_service',
      title: 'Control a Home Assistant device',
      description: 'Call a Home Assistant service to control a device: light.turn_on (data: brightness_pct, color_temp_kelvin), switch.toggle, scene.turn_on, media_player.volume_set, script.turn_on, input_text.set_value, tts.speak and so on. '
        + 'Only these domains are allowed: light, switch, scene, script, media_player, input_boolean, input_number, input_select, input_text, input_datetime, button, timer, automation (turn_on, turn_off, trigger, reload only), music_assistant, tts, assist_satellite. '
        + 'Anything else (homeassistant.*, shell_command.*, config changes) is refused, and so are the alarm engine\'s automations and helpers (totem_alarm_*, input_text.totem_*) and configuration buttons. '
        + 'Automation, input_text and button calls must name their entities in entity_id. '
        + 'Brown noise, any other sleep or background noise (white, fan, airplane, sleep sounds), rain and ocean sounds are totem_home_play_noise, never music_assistant.play_media: a search for one is refused, because it would stream through the owner\'s Spotify.',
      inputSchema: {
        type: 'object',
        properties: {
          domain: { ...S_STR, description: 'e.g. light' },
          service: { ...S_STR, description: 'e.g. turn_on' },
          target: { ...S_OBJ, description: '{ entity_id, area_id, device_id }: a string or a list of strings each.' },
          data: { ...S_OBJ, description: 'The service\'s fields, e.g. { "brightness_pct": 40 }.' },
        },
        required: ['domain', 'service'],
        additionalProperties: false,
      },
      annotations: ANN.editLocal,
      voice: { chat: true, live: true },
      outputSchema: output({ ok: S_BOOL, domain: S_STR, service: S_STR, changed: { type: 'array', items: ENTITY, description: 'The entities HA says changed.' } }, ['ok']),
    },
    {
      name: 'totem_home_play_noise',
      title: 'Play or stop brown noise, rain or ocean sounds',
      description: `Start or stop brown noise on the voice satellite's speaker: the local loop Home Assistant plays on repeat (${BROWN_NOISE_ON}), with no internet and no music service. `
        + `sound rain or ocean plays those local loops instead (${SLEEP_SOUNDS.rain}, ${SLEEP_SOUNDS.ocean}); use them for rain or ocean and wave sounds. `
        + 'Use it whenever brown noise or any other sleep or background noise is asked for (white noise, fan or airplane noise, sleep sounds): this loop is the one noise here. Never search Music Assistant or Spotify for one. stop stops that speaker, whatever it is playing. '
        + '`started` names the script Home Assistant started; it does not wait for the sound. To change the volume, use totem_home_call_service media_player.volume_set on the speaker.',
      inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['start', 'stop'] }, sound: { type: 'string', enum: ['brown', 'rain', 'ocean'], description: 'Which loop start plays. Default brown, which is also every other noise (white, fan, airplane, sleep sounds).' } }, required: ['action'], additionalProperties: false },
      annotations: ANN.editLocal,
      voice: { chat: true, live: true },
      outputSchema: output({ ok: S_BOOL, started: S_STR, error: S_STR }, ['ok']),
    },
    {
      name: 'totem_home_list_automations',
      title: 'List Home Assistant automations',
      description: 'Every automation in the owner\'s Home Assistant: name, whether it is on, when it last ran, and whether Totem made it (alarms are Totem\'s, with ids starting totem_alarm_). Pass withConfig to include each editable automation\'s full config.',
      inputSchema: { type: 'object', properties: { withConfig: { ...S_BOOL, description: 'Also read each editable automation\'s config (slower).' } }, additionalProperties: false },
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
      outputSchema: output({ automations: { type: 'array', items: AUTOMATION }, count: S_NUM }, ['automations', 'count']),
    },
    {
      name: 'totem_home_save_automation',
      title: 'Create or replace a Home Assistant automation',
      description: 'Write a Home Assistant automation (HA\'s own config format: alias, description, triggers, conditions, actions, mode). Without id it creates a new one with a totem_ id; with id it replaces that automation whole, so read it first with totem_home_list_automations withConfig. '
        + 'Every service the actions call must pass the same allowlist as totem_home_call_service, and service names must be written out (no templates). Alarm automations (ids starting totem_alarm_) belong to the alarm tools and are refused here. Webhook triggers, blueprints and event steps are refused.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { ...S_STR, description: 'The automation\'s config id, to replace it. Omit to create.' },
          config: { ...S_OBJ, description: '{ alias, description?, triggers: [...], conditions?: [...], actions: [...], mode? }' },
        },
        required: ['config'],
        additionalProperties: false,
      },
      annotations: ANN.replaceLocal,
      voice: { chat: true, live: true },
      outputSchema: output({ ok: S_BOOL, id: S_STR, created: S_BOOL }, ['ok', 'id']),
    },
    {
      name: 'totem_home_set_automation_enabled',
      title: 'Turn a Home Assistant automation on or off',
      description: 'Enable or disable one automation by its config id (or entity id). A disabled automation does not run until it is enabled again.',
      inputSchema: { type: 'object', properties: { id: S_STR, enabled: S_BOOL }, required: ['id', 'enabled'], additionalProperties: false },
      annotations: ANN.replaceLocal,
      voice: { chat: true, live: true },
      outputSchema: output({ ok: S_BOOL, id: S_STR, entityId: S_STR, enabled: { type: ['boolean', 'null'] } }, ['ok', 'id']),
    },
    {
      name: 'totem_home_list_alarms',
      title: 'List alarms',
      description: 'The owner\'s alarms (they ring from Home Assistant on the bedroom speaker): each one\'s time, days or date, sound, options, and when it rings next, plus the next alarm overall.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
      outputSchema: output({
        alarms: { type: 'array', items: ALARM },
        nextAlarm: { type: ['object', 'null'], description: '{ id, label, at }: the next ring of any alarm.' },
        orphans: { type: 'array', items: S_OBJ, description: '{ id, state, at }: rings Home Assistant reported for alarms that are deleted, still ringing or snoozed. Stop one with totem_home_dismiss_alarm.' },
      }, ['alarms']),
    },
    {
      name: 'totem_home_set_alarm',
      title: 'Set an alarm',
      description: 'Create an alarm, or change one by passing its id (read it first with totem_home_list_alarms). '
        + 'Totem compiles it into a Home Assistant automation that rings even when Totem is down. Set enabled false to turn one off without deleting it.',
      inputSchema: { type: 'object', properties: { alarm: ALARM_SPEC }, required: ['alarm'], additionalProperties: false },
      annotations: ANN.replaceLocal,
      voice: { chat: true, live: true },
      outputSchema: output({ alarm: ALARM, created: S_BOOL, synced: { ...S_BOOL, description: 'Whether Home Assistant has it now; false means it is saved and will be sent when HA is back.' }, error: S_STR }, ['alarm', 'created', 'synced']),
    },
    {
      name: 'totem_home_delete_alarm',
      title: 'Delete an alarm',
      description: 'Delete one alarm by id, in Totem and in Home Assistant. One ringing or snoozed is dismissed first. To skip it for a while, set it with enabled false instead.',
      inputSchema: { type: 'object', properties: { id: S_STR }, required: ['id'], additionalProperties: false },
      annotations: ANN.replaceLocal,
      voice: { chat: true, live: true },
      outputSchema: output({ ok: S_BOOL, id: S_STR, ringDismissed: { ...S_BOOL, description: 'Whether a ring of it was dismissed first.' }, synced: S_BOOL, error: S_STR }, ['ok', 'id']),
    },
    {
      name: 'totem_home_dismiss_alarm',
      title: 'Dismiss a ringing alarm',
      description: 'Stop an alarm that is ringing or snoozed. With the id of an alarm Totem has, as its dismiss button does (its lights, briefing and playlist run). '
        + 'With the id of one already deleted that Home Assistant still rings (totem_home_list_alarms lists those as orphans), it is stopped quietly. '
        + 'With no id, every ring is stopped quietly, without any dismiss actions: the backup ringer, each alarm heard ringing or snoozed, and whatever else the ring script is sounding. '
        + 'To stop the owner\'s morning alarm as usual, pass its id.',
      inputSchema: { type: 'object', properties: { id: { ...S_STR, minLength: 1, description: 'The alarm id. Omit to stop every ring.' } }, additionalProperties: false },
      annotations: ANN.editLocal,
      voice: { chat: true, live: true },
      outputSchema: output({
        ok: S_BOOL, id: S_STR, sentToHa: S_BOOL, stoppedBackup: S_BOOL,
        action: S_STR,
        deleted: { ...S_BOOL, description: 'The alarm was already deleted; the dismiss was sent to Home Assistant anyway.' },
        heard: { ...S_BOOL, description: 'With a deleted alarm: whether Totem heard that alarm ringing. False means some ring was going and the dismiss may not have matched it: call with no id to stop every ring.' },
        dismissed: { type: 'array', items: S_STR, description: 'With no id: the alarms Home Assistant confirmed dismissed.' },
        unconfirmed: { type: 'array', items: S_STR, description: 'With no id: alarms heard ringing that Home Assistant has not confirmed dismissed (ok is false then).' },
      }, ['ok', 'sentToHa', 'stoppedBackup']),
    },
  ],
}
