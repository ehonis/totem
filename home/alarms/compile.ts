// home/alarms/compile.ts — an alarm spec as Home Assistant config.
//
// Each alarm becomes one automation, `totem_alarm_<id>` (and `_sunrise` for its light
// ramp), that rings from HA alone
// (docs/home-design.md invariant 1): its time triggers, its day, skip and away-day
// conditions, and one call to the shared script `script.totem_alarm_ring`, which owns
// the sound, the volume ramp, escalation, snooze and the dismiss actions and fires
// `totem_alarm_ringing|snoozed|dismissed`. Totem installs that script and keeps it
// current (RING_SCRIPT_VERSION).
//
// Pure and deterministic: the same spec and context give the same config, byte for
// byte, so a re-sync can compare what HA holds with what it should hold (HA stores and
// returns it unchanged).
//
// Nothing here is taken from outside as config: the engine compiles specs that
// spec.ts checked, whose text fields cannot hold a template.
import { addDays } from '../../dates/day-keys.ts'
import { WEEKDAYS } from './spec.ts'

export const ALARM_PREFIX = 'totem_alarm_'
export const RING_SCRIPT_ID = 'totem_alarm_ring'
export const RING_SCRIPT_ENTITY = `script.${RING_SCRIPT_ID}`
export const AWAY_ENTITY = 'input_text.totem_away_days'
export const RING_SCRIPT_VERSION = 4
export const EVENTS = Object.freeze({
  ringing: 'totem_alarm_ringing',
  snoozed: 'totem_alarm_snoozed',
  dismissed: 'totem_alarm_dismissed',
  // What snooze and dismiss send, from Totem, a voice intent or HA's own UI:
  // { action: 'snooze' | 'dismiss', alarm_id? } (no id: whichever is ringing).
  // A dismiss may add `quiet: true` (the alarm was deleted or turned off: end it without the
  // dismiss actions) and, with no id, `all: true` (a snoozed run takes it beside others too).
  // An older ring script ignores both: a quiet dismiss is then an ordinary one.
  command: 'totem_alarm_command',
})
// The local media the ring script falls back to when Music Assistant or Spotify does
// not start. Both are files in HA's /media folder (the infra stack ships them).
export const DEFAULT_TONE_MEDIA = 'media-source://media_source/local/totem/alarm-tone.flac'
export const DEFAULT_BROWN_MEDIA = 'media-source://media_source/local/brown-noise/brown-noise-loop.flac'
// The harsher tone escalation switches to (the infra stack ships it beside the tone).
export const DEFAULT_ESCALATE_MEDIA = 'media-source://media_source/local/totem/alarm-tone-escalate.flac'

// Seconds: a volume step, how long Music Assistant gets to start playing before the
// local fallback, how long the local file gets before the satellite announces, and how
// long one round rings before it gives up.
const STEP = 10
const MA_START = 8
const LOCAL_START = 5
const MAX_ROUND = 60 * 60 // past the longest escalation (45 minutes, spec.ts)

export const automationId = (alarmId) => `${ALARM_PREFIX}${alarmId}`
export const sunriseId = (alarmId) => `${ALARM_PREFIX}${alarmId}_sunrise`

const tmpl = (value_template) => ({ condition: 'template', value_template })

/** "06:30" minus `minutes`: the wall-clock time and how many days earlier it falls. */
function before(time, minutes) {
  const [h, m] = time.split(':').map(Number)
  let total = h * 60 + m - minutes
  let shift = 0
  while (total < 0) { total += 24 * 60; shift += 1 }
  const hh = String(Math.floor(total / 60)).padStart(2, '0')
  const mm = String(total % 60).padStart(2, '0')
  return { at: `${hh}:${mm}:00`, shift }
}

/**
 * The conditions for one trigger. `shift` is how many days before the alarm's own day
 * the trigger fires (a sunrise ramp before a 00:10 alarm starts the evening before),
 * so every day check is made against the alarm's day, not the trigger's.
 */
function dayConditions(alarm, id, shift) {
  const out: Record<string, any>[] = [{ condition: 'trigger', id }]
  if (alarm.date) out.push(tmpl(`{{ now().date().isoformat() == '${addDays(alarm.date, -shift)}' }}`))
  else out.push({ condition: 'time', weekday: alarm.days.map((d) => WEEKDAYS[(WEEKDAYS.indexOf(d) - shift + 7) % 7]) })
  if (alarm.skipNext) out.push(tmpl(`{{ now().date().isoformat() != '${addDays(alarm.skipNext, -shift)}' }}`))
  // A stale or empty helper fails toward ringing: only a day key listed there skips.
  if (alarm.skipAway) {
    const day = shift ? `(now().date() + timedelta(days=${shift}))` : 'now().date()'
    out.push(tmpl(`{{ ${day}.isoformat() not in states('${AWAY_ENTITY}').split(',') }}`))
  }
  return out
}

/**
 * The trigger: `{{ now() >= today_at(time) }}` for an hour, compared as instants. A
 * template trigger fires when its template turns true, and this one turns true once a
 * day, so HA alone rings exactly once on both DST nights (HA's plain time trigger skips
 * or doubles a time a DST night repeats or skips). `today_at` resolves a skipped time
 * past the gap and a repeated one to its first occurrence, as spec.ts `instantOn` does.
 * A trigger set up while its template is already true (HA restarting, the automation
 * rewritten at 06:42 for 06:30) does not fire: a late ring is the backup's to make.
 */
export function timeTrigger(time, id, { days = 0, minutesBefore = 0 } = {}) {
  const at = days ? `today_at('${time}') + timedelta(days=${days})` : `today_at('${time}')`
  const minus = minutesBefore ? ` - ${minutesBefore * 60}` : ''
  return {
    trigger: 'template',
    value_template: `{% set t = as_timestamp(${at})${minus} %}{{ t <= as_timestamp(now()) < t + 3600 }}`,
    id,
  }
}

const ringVariables = (alarm, ctx) => ({
  alarm_id: alarm.id,
  label: alarm.label || 'Alarm',
  speaker: alarm.voice?.speaker ?? (ctx.speaker || ''),
  // A voice alarm can ring on a different satellite from the configured pair.
  default_speaker: ctx.speaker || '',
  ma_player: ctx.maPlayer || '',
  satellite: alarm.voice?.satellite || ctx.satellite || '',
  kind: alarm.sound.kind,
  playlist: alarm.sound.playlist || '',
  tone_media: ctx.toneMedia || DEFAULT_TONE_MEDIA,
  brown_media: ctx.brownMedia || DEFAULT_BROWN_MEDIA,
  escalate_media: ctx.escalateMedia || DEFAULT_ESCALATE_MEDIA,
  start_volume: alarm.volume.start,
  max_volume: alarm.volume.max,
  ramp_seconds: Math.round(alarm.volume.rampMinutes * 60),
  escalate_seconds: alarm.escalate.afterMinutes * 60,
  escalate_lights: alarm.escalate.lights,
  snooze_seconds: alarm.snooze.minutes * 60,
  snooze_max: alarm.snooze.max,
  dismiss_lights: alarm.dismiss.lights,
  dismiss_weather: alarm.dismiss.weather || '',
  dismiss_calendars: alarm.dismiss.calendars,
  dismiss_playlist: alarm.dismiss.playlist || '',
})

const describe = (alarm) => `${alarm.label ? `${alarm.label}, ` : ''}${alarm.date ? `once on ${alarm.date}` : alarm.days.join(' ')} at ${alarm.time}`

/**
 * The automation that rings one alarm. `ctx` names the entities the ring uses, resolved
 * by the engine: { speaker, maPlayer, satellite, toneMedia, brownMedia }. Its only
 * trigger is the ring, so its `last_triggered` is HA's own record of the ring (the
 * backup reads it); the sunrise ramp is a second automation (compileSunrise).
 */
export function compileAlarm(alarm, ctx = {}) {
  const at = alarm.voice?.at
  const conditions = dayConditions(alarm, 'ring', 0)
  // Relative wakes retain seconds. On a repeated hour only the requested instant matches.
  if (at) conditions.push(tmpl(`{{ -5 <= as_timestamp(now()) - ${at / 1000} < 60 }}`))
  const actions: Record<string, any>[] = [{ action: 'script.turn_on', target: { entity_id: RING_SCRIPT_ENTITY }, data: { variables: ringVariables(alarm, ctx) } }]
  // A one-off alarm turns its own automation off once it has fired: HA alone disarms it.
  if (alarm.date) actions.push({ action: 'automation.turn_off', target: { entity_id: '{{ this.entity_id }}' }, data: { stop_actions: false } })
  return {
    id: automationId(alarm.id),
    // HA makes the entity id from the alias on creation: automation.totem_alarm_<id>.
    alias: `Totem alarm ${alarm.id}`,
    description: `Managed by Totem: ${describe(alarm)}. Edit it in Totem; changes made here are overwritten.`,
    mode: 'single',
    // On whenever HA loads it: HA otherwise restores the last on/off by entity id, so an
    // alarm re-created under the id of a one-off that turned itself off would stay off.
    initial_state: true,
    triggers: [at ? { trigger: 'time', at: `${alarm.time}:${new Date(at).toISOString().slice(17, 19)}`, id: 'ring' } : timeTrigger(alarm.time, 'ring')],
    conditions,
    actions,
  }
}

/** The sunrise ramp's own automation, `totem_alarm_<id>_sunrise`, or null. */
export function compileSunrise(alarm) {
  if (!alarm.sunrise) return null
  const { shift } = before(alarm.time, alarm.sunrise.minutes)
  return {
    id: sunriseId(alarm.id),
    alias: `Totem alarm ${alarm.id} sunrise`,
    description: `Managed by Totem: the sunrise ramp for ${describe(alarm)}. Edit it in Totem; changes made here are overwritten.`,
    mode: 'single',
    initial_state: true,
    // The ring's own instant less the ramp, not the wall-clock time the ramp would start
    // at: on a spring-forward night "06:30 less 60 minutes" would land on the ring itself.
    triggers: [timeTrigger(alarm.time, 'sunrise', { days: shift, minutesBefore: alarm.sunrise.minutes })],
    conditions: dayConditions(alarm, 'sunrise', shift),
    actions: [
      { action: 'light.turn_on', target: { entity_id: alarm.sunrise.lights }, data: { brightness_pct: 1, color_temp_kelvin: 2200 }, continue_on_error: true },
      { action: 'light.turn_on', target: { entity_id: alarm.sunrise.lights }, data: { brightness_pct: 100, color_temp_kelvin: 4000, transition: alarm.sunrise.minutes * 60 }, continue_on_error: true },
    ],
  }
}

/** Every automation one alarm needs in HA. */
export const compileAll = (alarm, ctx) => [compileAlarm(alarm, ctx), compileSunrise(alarm)].filter(Boolean)

// ---- the shared ring script ------------------------------------------------------

// The harsher escalation tone (falling back to the tone for an automation compiled before it existed).
const ESCALATE = "(escalate_media if escalate_media is defined and escalate_media else tone_media)"
// The local file a ring plays: the harsh tone once escalated, else brown noise or the tone.
const LOCAL_MEDIA = `{{ ${ESCALATE} if escalated else (brown_media if kind == 'brown' else tone_media) }}`

const playing = (entity) => `{{ is_state(${entity}, 'playing') }}`

// Read HA's cache only. The player may report a position anchored some time ago.
// A native speaker can report the MA stream URL, so keep the queue's URI instead.
const snapshot = (player) => `
  {% set p = ${player} %}
  {% set active = p and is_state(p, 'playing') %}
  {% set media = state_attr(p, 'media_content_id') if active else none %}
  {% set alarm_tone = media in [tone_media, ${ESCALATE}] or '/totem/alarm-tone' in media | string %}
  {% if alarm_tone %}{% set media = none %}{% endif %}
  {% set position = state_attr(p, 'media_position') if media else none %}
  {% set duration = state_attr(p, 'media_duration') if position is number else none %}
  {% if duration is number %}
    {% set updated = as_timestamp(state_attr(p, 'media_position_updated_at'), ring_started) %}
    {% set position = position + [0, ring_started - updated] | max %}
    {% if position >= duration %}{% set position = none %}{% endif %}
  {% endif %}
  {{ dict(player=p, queue=state_attr(p, 'active_queue') if active and not alarm_tone else none,
          volume=state_attr(p, 'volume_level') if p and not alarm_tone else none,
          media=media, type=state_attr(p, 'media_content_type') if media else none,
          mode=state_attr(p, 'repeat') if p else none, position=position) }}`

const rememberPlayback = {
  variables: {
    used_speaker: false,
    use_ma: "{{ kind == 'spotify' and ma_player != '' and states(ma_player) not in ['unavailable', 'unknown'] }}",
    // Voice PE exposes <device>_media_player, while Music Assistant can expose
    // the same speaker as <device>. This fallback is for resuming audio only.
    queue_player: `{% set alias = speaker | regex_replace('_media_player$', '') %}
      {% set local_queue = alias and alias != speaker and state_attr(alias, 'mass_player_type') %}
      {{ alias if local_queue and not use_ma and (not ma_player or speaker != default_speaker | default('')) else ma_player }}`,
    native_before: snapshot('speaker'),
    ma_before: snapshot('queue_player'),
  },
}

const restoreCall = (service, data = {}) => ({
  action: `media_player.${service}`, target: { entity_id: '{{ prior.player }}' }, data, continue_on_error: true,
})

const restoreVolume = (used, before) => ({
  if: [tmpl(`{{ ${used} and ${before}.volume is number }}`)],
  then: [{ action: 'media_player.volume_set', target: { entity_id: `{{ ${before}.player }}` }, data: { volume_level: `{{ ${before}.volume }}` }, continue_on_error: true }],
})

// Both the alarm stop and the native speaker taking over from MA can arrive
// after the service returns. A late stop would silence the restored track.
const waitForInterruption = {
  wait_template: `{{ not restore_audio or (
    (not playing_on or not is_state(playing_on, 'playing')) and
    (not used_speaker or use_ma or not (ma_before.media or ma_before.queue)
      or queue_player == speaker or not is_state(queue_player, 'playing'))) }}`,
  timeout: { seconds: 2 }, continue_on_timeout: true,
}

// A tone on the native speaker leaves MA's queue intact. Give it a chance
// to resume before falling back to the captured item. A playlist alarm (or
// local file played on MA itself) replaced the queue, so never press Play there.
const restorePlayback = {
  repeat: {
    // An HA-backed queue can name its physical player. For opaque queue ids,
    // require a matching alias or the default speaker and an interruption.
    for_each: `{% set queue = ma_before.queue %}
      {% set named = queue is string and queue.startswith('media_player.') and queue != queue_player %}
      {% set paired = speaker == queue if named else queue_player != ma_player or speaker == default_speaker | default('') %}
      {% if paired and not use_ma and speaker != queue_player and (ma_before.media or ma_before.queue) and is_state(queue_player, 'playing') %}
        {{ [] }}
      {% elif speaker == queue_player or (paired and (ma_before.media or ma_before.queue)) %}
        {{ [ma_before] }}
      {% else %}
        {% set interrupted = use_ma and paired and native_before.media and not is_state(speaker, 'playing') %}
        {{ ([ma_before] if use_ma else []) + ([native_before] if used_speaker or interrupted else []) }}
      {% endif %}`,
    sequence: [
      { variables: {
        prior: '{{ repeat.item }}',
        // Some players mirror the native alarm as their current item. In
        // that case Play could restart the tone, even after media_stop.
        intact_queue: `{% set current = state_attr(prior.player, 'media_content_id') %}
          {{ prior.player == queue_player and speaker != queue_player and not use_ma
             and (not current or current == prior.media) }}`,
      } },
      {
        if: [tmpl("{{ restore_audio and (prior.media or (intact_queue and prior.queue)) and prior.media != playlist }}")],
        then: [
          {
            if: [tmpl('{{ intact_queue }}')],
            then: [
              restoreCall('media_play'),
              { wait_template: playing('prior.player'), timeout: { seconds: MA_START }, continue_on_timeout: true },
            ],
          },
          {
            if: [tmpl("{{ prior.media and (not intact_queue or not is_state(prior.player, 'playing')) }}")],
            then: [
              restoreCall('play_media', {
                media_content_id: '{{ prior.media }}', media_content_type: "{{ prior.type or 'music' }}", enqueue: 'replace',
              }),
              { wait_template: `{{ is_state(prior.player, 'playing') and state_attr(prior.player, 'media_content_id') in [none, prior.media] }}`,
                timeout: { seconds: LOCAL_START }, continue_on_timeout: true },
            ],
          },
        ],
      },
      {
        // Someone may have started something else while the queue was resuming.
        if: [tmpl(`{{ restore_audio and (prior.media or prior.queue or use_ma)
          and (not is_state(prior.player, 'playing') or state_attr(prior.player, 'media_content_id') in [none, prior.media]) }}`)],
        then: [
          {
            if: [tmpl("{{ prior.position is number and prior.position > 0 and is_state(prior.player, 'playing') and state_attr(prior.player, 'supported_features') | int(0) | bitwise_and(2) != 0 }}")],
            then: [restoreCall('media_seek', { seek_position: '{{ prior.position }}' })],
          },
          {
            if: [tmpl("{{ prior.mode in ['one', 'all', 'off'] }}")],
            then: [restoreCall('repeat_set', { repeat: '{{ prior.mode }}' })],
          },
        ],
      },
    ],
  },
}

/** Start the sound: Music Assistant for Spotify, else (or when it fails) a local file on the speaker. */
const startSound = (media) => [
  { variables: { playing_on: '' } },
  {
    if: [tmpl('{{ use_ma }}')],
    then: [
      { action: 'media_player.volume_set', target: { entity_id: '{{ ma_player }}' }, data: { volume_level: '{{ start_volume }}' }, continue_on_error: true },
      { action: 'music_assistant.play_media', target: { entity_id: '{{ ma_player }}' }, data: { media_id: '{{ playlist }}', enqueue: 'replace' }, continue_on_error: true },
      // Music Assistant keeps the player's repeat mode, and the brown-noise loop leaves it on one.
      { action: 'media_player.repeat_set', target: { entity_id: '{{ ma_player }}' }, data: { repeat: 'off' }, continue_on_error: true },
      { wait_template: playing('ma_player'), timeout: { seconds: MA_START }, continue_on_timeout: true },
      { variables: { playing_on: "{{ ma_player if wait.completed else '' }}" } },
    ],
  },
  // Not Music Assistant: a file in HA's media folder played straight on the speaker.
  {
    if: [tmpl("{{ playing_on == '' and speaker != '' }}")],
    then: [
      { variables: { used_speaker: true } },
      { action: 'media_player.volume_set', target: { entity_id: '{{ speaker }}' }, data: { volume_level: '{{ start_volume }}' }, continue_on_error: true },
      { action: 'media_player.play_media', target: { entity_id: '{{ speaker }}' }, data: { media_content_id: media, media_content_type: 'music' }, continue_on_error: true },
      { wait_template: playing('speaker'), timeout: { seconds: LOCAL_START }, continue_on_timeout: true },
      { variables: { playing_on: "{{ speaker if wait.completed else '' }}" } },
    ],
  },
]

const stopSound = [
  { if: [tmpl("{{ playing_on != '' }}")], then: [{ action: 'media_player.media_stop', target: { entity_id: '{{ playing_on }}' }, continue_on_error: true }] },
]

// The last resort needs nothing but the satellite: HA's announce, with its chime, spoken by Piper.
const announce = (message) => ({
  if: [tmpl("{{ satellite != '' }}")],
  then: [{ action: 'assist_satellite.announce', target: { entity_id: '{{ satellite }}' }, data: { message, preannounce: true }, continue_on_error: true }],
})

// Whether the command just heard asks for a quiet dismiss (no dismiss actions).
const QUIET = "{{ wait.trigger.event.data.get('quiet', false) | bool(false) }}"
// A command for this alarm (or for whichever rings: no id), naming one of `actions`.
const commandFor = (actions) => `{{ wait.trigger is not none and wait.trigger.event.data.get('alarm_id') in [alarm_id, none, ''] and wait.trigger.event.data.get('action') in ${JSON.stringify(actions).replaceAll('"', "'").replaceAll(',', ', ')} }}`

/** The script every alarm calls. Its config is compared whole on each sync, so a hand edit in HA is put back. */
export function ringScript() {
  const finishRound = [
    {
      if: [tmpl("{{ command == 'snooze' }}")],
      then: [
        { variables: { snoozes: '{{ snoozes + 1 }}', snooze_until: '{{ now().timestamp() + snooze_seconds }}' } },
        { event: EVENTS.snoozed, event_data: { alarm_id: '{{ alarm_id }}', snoozes: '{{ snoozes }}', minutes: '{{ (snooze_seconds / 60) | round(0) }}', seconds: '{{ snooze_seconds }}' } },
        // A dismiss during the snooze ends it; anything else waits out the rest.
        {
          repeat: {
            until: "{{ command == 'dismiss' or now().timestamp() >= snooze_until }}",
            sequence: [
              { wait_for_trigger: [{ trigger: 'event', event_type: EVENTS.command }], timeout: '{{ [1, snooze_until - now().timestamp()] | max | int }}', continue_on_timeout: true },
              // An unnamed dismiss is for the sounding alarm when another run is active.
              { if: [
                tmpl(commandFor(['dismiss'])),
                tmpl(`{{ wait.trigger.event.data.get('alarm_id') == alarm_id or state_attr('${RING_SCRIPT_ENTITY}', 'current') | int(0) <= 1 or wait.trigger.event.data.get('all', false) | bool(false) }}`),
              ], then: [{ variables: { command: 'dismiss', quiet: QUIET } }] },
            ],
          },
        },
      ],
      else: [{ variables: { done: true } }],
    },
    { if: [tmpl("{{ command == 'dismiss' }}")], then: [{ variables: { done: true } }] },
    {
      if: [tmpl('{{ done }}')],
      then: [
        { event: EVENTS.dismissed, event_data: { alarm_id: '{{ alarm_id }}', by: "{{ ('cancelled' if quiet else 'owner') if command == 'dismiss' else 'timeout' }}", snoozes: '{{ snoozes }}' } },
      ],
    },
  ]

  const ringRound = [
    { variables: { ring_started: '{{ now().timestamp() }}', command: '', escalated: false } },
    { event: EVENTS.ringing, event_data: { alarm_id: '{{ alarm_id }}', snoozes: '{{ snoozes }}' } },
    rememberPlayback,
    ...startSound("{{ brown_media if kind == 'brown' else tone_media }}"),
    {
      repeat: {
        until: `{{ command != '' or (now().timestamp() - ring_started) > ${MAX_ROUND} }}`,
        sequence: [
          { variables: { elapsed: '{{ now().timestamp() - ring_started }}' } },
          // Escalation: the harsh local tone at full volume, and the lights to 100% until dismissed.
          {
            if: [tmpl('{{ not escalated and escalate_seconds > 0 and elapsed >= escalate_seconds }}')],
            then: [
              { variables: { escalated: true } },
              ...stopSound,
              { variables: { playing_on: '' } },
              {
                if: [tmpl("{{ speaker != '' }}")],
                then: [
                  { variables: { used_speaker: true } },
                  { action: 'media_player.play_media', target: { entity_id: '{{ speaker }}' }, data: { media_content_id: `{{ ${ESCALATE} }}`, media_content_type: 'music' }, continue_on_error: true },
                  { wait_template: playing('speaker'), timeout: { seconds: LOCAL_START }, continue_on_timeout: true },
                  { variables: { playing_on: "{{ speaker if wait.completed else '' }}" } },
                  // The escalation file missing or not starting: the ordinary tone, at full volume, rather than nothing.
                  {
                    if: [tmpl("{{ playing_on == '' }}")],
                    then: [
                      { action: 'media_player.play_media', target: { entity_id: '{{ speaker }}' }, data: { media_content_id: '{{ tone_media }}', media_content_type: 'music' }, continue_on_error: true },
                      { wait_template: playing('speaker'), timeout: { seconds: LOCAL_START }, continue_on_timeout: true },
                      { variables: { playing_on: "{{ speaker if wait.completed else '' }}" } },
                    ],
                  },
                ],
              },
              { if: [tmpl('{{ escalate_lights | count > 0 }}')], then: [{ action: 'light.turn_on', target: { entity_id: '{{ escalate_lights }}' }, data: { brightness_pct: 100 }, continue_on_error: true }] },
            ],
          },
          // Still playing? A file that ended or a player that dropped out is started again;
          // if it stays silent, Music Assistant falls to the local file and the file to the announce.
          {
            if: [tmpl("{{ playing_on != '' and not is_state(playing_on, 'playing') }}")],
            then: [
              {
                if: [tmpl("{{ playing_on == ma_player }}")],
                then: [{ action: 'music_assistant.play_media', target: { entity_id: '{{ ma_player }}' }, data: { media_id: '{{ playlist }}', enqueue: 'replace' }, continue_on_error: true }],
                else: [{ action: 'media_player.play_media', target: { entity_id: '{{ playing_on }}' }, data: { media_content_id: LOCAL_MEDIA, media_content_type: 'music' }, continue_on_error: true }],
              },
              // A player paused from outside loads the media but stays paused until told to play.
              { action: 'media_player.media_play', target: { entity_id: '{{ playing_on }}' }, continue_on_error: true },
              { wait_template: '{{ is_state(playing_on, \'playing\') }}', timeout: { seconds: LOCAL_START }, continue_on_timeout: true },
              {
                if: [tmpl('{{ not wait.completed }}')],
                then: [{
                  if: [tmpl("{{ playing_on == ma_player and speaker != '' and speaker != ma_player }}")],
                  then: [
                    { variables: { used_speaker: true } },
                    { action: 'media_player.play_media', target: { entity_id: '{{ speaker }}' }, data: { media_content_id: LOCAL_MEDIA, media_content_type: 'music' }, continue_on_error: true },
                    { wait_template: playing('speaker'), timeout: { seconds: LOCAL_START }, continue_on_timeout: true },
                    { variables: { playing_on: "{{ speaker if wait.completed else '' }}" } },
                  ],
                  else: [{ variables: { playing_on: '' } }],
                }],
              },
            ],
          },
          // Nothing playing and a speaker to play on: try the local file again each step
          // (a speaker that was briefly unavailable comes back) before announcing.
          {
            if: [tmpl("{{ playing_on == '' and speaker != '' }}")],
            then: [
              { variables: { used_speaker: true } },
              { action: 'media_player.play_media', target: { entity_id: '{{ speaker }}' }, data: { media_content_id: LOCAL_MEDIA, media_content_type: 'music' }, continue_on_error: true },
              { action: 'media_player.media_play', target: { entity_id: '{{ speaker }}' }, continue_on_error: true },
              { wait_template: playing('speaker'), timeout: { seconds: LOCAL_START }, continue_on_timeout: true },
              { variables: { playing_on: "{{ speaker if wait.completed else '' }}" } },
            ],
          },
          {
            if: [tmpl("{{ playing_on != '' }}")],
            then: [{
              action: 'media_player.volume_set',
              target: { entity_id: '{{ playing_on }}' },
              data: { volume_level: '{{ 1 if escalated else ([max_volume, start_volume + (max_volume - start_volume) * (elapsed / ramp_seconds if ramp_seconds > 0 else 1)] | min) | round(2) }}' },
              continue_on_error: true,
            }],
            // Nothing is playing (no speaker, no media): say it out loud each step.
            else: [announce("{{ label }}. It's time to get up.")],
          },
          { wait_for_trigger: [{ trigger: 'event', event_type: EVENTS.command }], timeout: { seconds: STEP }, continue_on_timeout: true },
          { if: [tmpl(commandFor(['snooze', 'dismiss']))], then: [{ variables: { command: '{{ wait.trigger.event.data.action }}', quiet: QUIET } }] },
          // Past the snooze limit a snooze is ignored: it keeps ringing until dismissed.
          { if: [tmpl("{{ command == 'snooze' and snoozes >= snooze_max }}")], then: [{ variables: { command: '' } }] },
        ],
      },
    },
    ...stopSound,
    // Report the outcome and listen for a dismiss during snooze immediately,
    // even if a player is slow to resume. The next round waits for both.
    { variables: { restore_audio: "{{ command != 'dismiss' or dismiss_playlist == '' or quiet }}" } },
    { parallel: [
      { sequence: finishRound },
      { sequence: [restoreVolume('use_ma', 'ma_before'), restoreVolume('used_speaker', 'native_before'), waitForInterruption, restorePlayback] },
    ] },
  ]

  const dismissActions = [
    { if: [tmpl('{{ dismiss_lights | count > 0 }}')], then: [{ action: 'light.turn_on', target: { entity_id: '{{ dismiss_lights }}' }, data: { brightness_pct: 100, color_temp_kelvin: 4000 }, continue_on_error: true }] },
    { if: [tmpl('{{ dismiss_calendars | count > 0 }}')], then: [{ action: 'calendar.get_events', target: { entity_id: '{{ dismiss_calendars }}' }, data: { end_date_time: "{{ today_at('23:59:59') }}" }, response_variable: 'agenda', continue_on_error: true }] },
    {
      if: [tmpl("{{ dismiss_weather != '' or dismiss_calendars | count > 0 }}")],
      then: [announce([
        '{%- set out = namespace(text="Good morning.", items=[]) -%}',
        "{%- if dismiss_weather != '' and states(dismiss_weather) not in ['unavailable', 'unknown'] -%}",
        "{%- set out.text = out.text ~ \" It's \" ~ states(dismiss_weather) | replace('partlycloudy', 'partly cloudy') | replace('clear-night', 'clear') | replace('-', ' ') ~ ' and ' ~ (state_attr(dismiss_weather, 'temperature') | float(0) | round(0) | int) ~ ' degrees.' -%}",
        '{%- endif -%}',
        '{%- if dismiss_calendars | count > 0 -%}',
        '{%- for cal in ((agenda if agenda is defined and agenda else {}).values()) -%}{%- set out.items = out.items + cal.get("events", []) -%}{%- endfor -%}',
        "{%- set items = out.items | sort(attribute='start') -%}",
        "{%- if items | count == 0 -%}{%- set out.text = out.text ~ ' Nothing on the calendar today.' -%}",
        "{%- else -%}{%- set first = items[0] -%}{%- set out.text = out.text ~ ' You have ' ~ (items | count) ~ (' thing' if items | count == 1 else ' things') ~ ' today. First, ' ~ first.summary ~ ((' at ' ~ as_datetime(first.start).strftime('%-I:%M %p')) if 'T' in first.start else '') ~ '.' -%}",
        '{%- endif -%}{%- endif -%}',
        '{{ out.text }}',
      ].join(''))],
    },
    {
      if: [tmpl("{{ dismiss_playlist != '' and ma_player != '' and states(ma_player) not in ['unavailable', 'unknown'] }}")],
      then: [
        { action: 'music_assistant.play_media', target: { entity_id: '{{ ma_player }}' }, data: { media_id: '{{ dismiss_playlist }}', enqueue: 'replace' }, continue_on_error: true },
        { action: 'media_player.repeat_set', target: { entity_id: '{{ ma_player }}' }, data: { repeat: 'off' }, continue_on_error: true },
      ],
    },
  ]

  const field = (description, example) => ({ description, example, selector: { text: {} } })
  return {
    alias: 'Totem alarm ring',
    description: `Installed by Totem (ring script v${RING_SCRIPT_VERSION}). Every Totem alarm calls it. Edit alarms in Totem; changes made here are overwritten.`,
    icon: 'mdi:alarm',
    mode: 'parallel',
    max: 10,
    fields: {
      alarm_id: field('The alarm ringing', 'wake_0630_abcd'),
      label: field('Spoken when nothing else can play', 'Alarm'),
      speaker: field('The media player local sounds play on', 'media_player.voice_pe'),
      ma_player: field('The Music Assistant player for Spotify', ''),
      satellite: field('The voice satellite that announces', 'assist_satellite.voice_pe'),
      kind: field('tone, spotify or brown', 'tone'),
    },
    sequence: [
      { variables: { snoozes: 0, done: false, command: '', quiet: false, playing_on: '' } },
      { repeat: { until: '{{ done }}', sequence: ringRound } },
      { if: [tmpl("{{ command == 'dismiss' and not quiet }}")], then: dismissActions },
    ],
  }
}

/** Stable JSON: keys sorted, so two configs compare by content. */
export function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`
  return JSON.stringify(value ?? null)
}
