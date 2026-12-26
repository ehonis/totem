// Run with: node --test home/alarms/spec.test.ts
// The alarm spec, when it rings (day keys, DST), and the HA config it compiles to.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { addDays, todayKey } from '../../dates/day-keys.ts'
import { instantOn, nextRing, normalizeAlarm, ringsBetween, ringsOn } from './spec.ts'
import { AWAY_ENTITY, RING_SCRIPT_ENTITY, compileAlarm, compileAll, compileSunrise, ringScript, stableJson } from './compile.ts'

const NY = 'America/New_York'
const EVERY_DAY = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const at = (iso) => Date.parse(iso)
const daily = (time, extra = {}) => normalizeAlarm({ id: 'wake', time, days: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'], ...extra })
const CTX = { speaker: 'media_player.voice_pe', satellite: 'assist_satellite.voice_pe', maPlayer: 'media_player.bedroom_ma' }

test('a spec fills its defaults and refuses anything HA could read as a template or a stranger entity', () => {
  const a = normalizeAlarm({ time: '06:30', days: ['fri', 'mon'] })
  assert.match(a.id, /^wake_0630_[a-z0-9]{4}$/)
  assert.deepEqual(a.days, ['mon', 'fri'], 'days in week order')
  assert.equal(a.enabled, true)
  assert.equal(a.skipAway, true)
  assert.equal(a.phoneAlert, false, 'the phone alert is off by default')
  assert.deepEqual(a.sound, { kind: 'tone', playlist: null })
  const refuse = (input, re) => assert.throws(() => normalizeAlarm(input), re)
  refuse({ time: '6:30', days: ['mon'] }, /HH:MM/)
  refuse({ time: '06:30' }, /either days/)
  refuse({ time: '06:30', days: ['mon'], date: '2026-12-01' }, /either days/)
  refuse({ time: '06:30', date: '2026-02-30' }, /date must be a day/)
  refuse({ time: '06:30', days: ['mon'], label: '{{ states("sensor.secret") }}' }, /label/)
  refuse({ time: '06:30', days: ['mon'], label: 'wake {% if %}' }, /label/)
  refuse({ time: '06:30', days: ['mon'], sound: { kind: 'spotify', playlist: '{{ x }}' } }, /playlist/)
  refuse({ time: '06:30', days: ['mon'], sunrise: { minutes: 20, lights: ['switch.fan_plug'] } }, /light entity id/)
  refuse({ time: '06:30', days: ['mon'], dismiss: { weather: 'sensor.x' } }, /weather entity id/)
  refuse({ time: '06:30', days: ['mon'], escalate: { lights: ['light.Lamp'] } }, /light entity id/)
  refuse({ time: '06:30', days: ['mon'], volume: { start: 0.9, max: 0.5 } }, /start must not be above/)
  // Raw HA config is not a spec.
  refuse({ time: '06:30', days: ['mon'], triggers: [{ trigger: 'time', at: '06:30:00' }] }, /no field "triggers"/)
  refuse({ time: '06:30', days: ['mon'], sound: { kind: 'tone', media_content_id: 'x' } }, /no field/)
  // An id that would be another alarm's sunrise automation, an escalation past the ring round.
  refuse({ id: 'work_sunrise', time: '06:30', days: ['mon'] }, /_sunrise/)
  refuse({ time: '06:30', days: ['mon'], escalate: { afterMinutes: 50 } }, /from 0 to 45/)
  // A one-off already past is refused, not armed to never ring.
  const now = new Date('2026-12-01T12:00:00Z')
  assert.throws(() => normalizeAlarm({ time: '06:30', date: '2026-12-01' }, { now, tz: 'UTC' }), /already passed/)
  assert.equal(normalizeAlarm({ time: '13:00', date: '2026-12-01' }, { now, tz: 'UTC' }).date, '2026-12-01')
  assert.equal(normalizeAlarm({ time: '06:30', date: '2026-12-01', enabled: false }, { now, tz: 'UTC' }).enabled, false, 'a rung one-off can still be edited off')
})

test('an edit keeps what it does not name, and switching between days and a date clears the other', () => {
  const a = normalizeAlarm({ id: 'wake', time: '06:30', days: ['mon'], label: 'Work' })
  const b = normalizeAlarm({ date: '2026-12-01' }, { previous: a })
  assert.equal(b.label, 'Work')
  assert.equal(b.days, null)
  assert.equal(b.date, '2026-12-01')
  const c = normalizeAlarm({ days: ['tue'] }, { previous: b })
  assert.equal(c.date, null)
  assert.deepEqual(c.days, ['tue'])
})

test('a DST night neither skips nor doubles a ring: day keys and wall-clock times, never instant + 24 h', () => {
  // Spring forward (2026-03-08, 02:00 → 03:00): a 02:30 alarm rings once, past the gap.
  const early = daily('02:30')
  const spring = ringsBetween(early, at('2026-03-07T00:00:00Z'), at('2026-03-10T00:00:00Z'), NY)
  assert.deepEqual(spring.map((r) => r.dayKey), ['2026-03-07', '2026-03-08', '2026-03-09'])
  assert.equal(new Date(spring[1].at).toISOString(), '2026-03-08T07:30:00.000Z', '03:30 EDT, the gap’s length later')
  // A 07:00 alarm the morning after the change is 07:00 EDT (11:00Z), not 12:00Z.
  const seven = daily('07:00')
  assert.equal(new Date(nextRing([seven], at('2026-03-07T20:00:00Z'), NY).at).toISOString(), '2026-03-08T11:00:00.000Z')
  // Fall back (2026-11-01, 02:00 → 01:00): 01:30 happens twice; it rings once, the first time.
  const one = daily('01:30')
  const fall = ringsBetween(one, at('2026-10-31T12:00:00Z'), at('2026-11-02T12:00:00Z'), NY)
  assert.deepEqual(fall.map((r) => r.dayKey), ['2026-11-01', '2026-11-02'])
  assert.equal(new Date(fall[0].at).toISOString(), '2026-11-01T05:30:00.000Z', '01:30 EDT, before the clocks go back')
  assert.equal(instantOn('2026-11-02', '07:00', NY), at('2026-11-02T12:00:00Z'))
})

test('away days, skip-next, a one-off date and a disabled alarm decide whether a day rings', () => {
  const a = daily('07:00')
  assert.equal(ringsOn(a, '2026-12-02'), true)
  assert.equal(ringsOn(a, '2026-12-02', { awayDays: ['2026-12-02'] }), false)
  assert.equal(ringsOn({ ...a, skipAway: false }, '2026-12-02', { awayDays: ['2026-12-02'] }), true)
  assert.equal(ringsOn({ ...a, skipNext: '2026-12-02' }, '2026-12-02'), false)
  assert.equal(ringsOn({ ...a, enabled: false }, '2026-12-02'), false)
  const once = normalizeAlarm({ id: 'once', time: '07:00', date: '2026-12-03' })
  assert.deepEqual(['2026-12-02', '2026-12-03', '2026-12-04'].map((d) => ringsOn(once, d)), [false, true, false])
  const next = nextRing([a], at('2026-12-01T12:00:00Z'), 'UTC', { awayDays: ['2026-12-02', '2026-12-03'] })
  assert.equal(next.dayKey, '2026-12-04')
})

test('compile is deterministic, and HA keeps what it is given, so a re-sync compares byte for byte', () => {
  const spec = normalizeAlarm({
    id: 'work', label: 'Work days', time: '06:30', days: ['mon', 'tue', 'wed', 'thu', 'fri'],
    sound: { kind: 'spotify', playlist: 'spotify:playlist:37i9dQZF1DX0UrRvztWcAU' },
    sunrise: { minutes: 20, lights: ['light.bedroom_lamp'] },
    escalate: { afterMinutes: 8, lights: ['light.desk_lamp'] },
    dismiss: { lights: ['light.bedroom_lamp'], weather: 'weather.home', calendars: ['calendar.personal'] },
    skipNext: '2026-12-02',
  })
  const one = compileAll(spec, CTX)
  const two = compileAll(structuredClone(spec), { ...CTX })
  assert.equal(JSON.stringify(one), JSON.stringify(two), 'same spec, same bytes')
  assert.equal(stableJson(JSON.parse(JSON.stringify(one))), stableJson(one), 'a JSON round trip (what HA stores) compares equal')
  assert.equal(stableJson(ringScript()), stableJson(ringScript()))
  assert.deepEqual(one.map((c) => c.id), ['totem_alarm_work', 'totem_alarm_work_sunrise'])
  const [ring, sunrise] = one
  assert.equal(ring.alias, 'Totem alarm work', 'HA names the entity automation.totem_alarm_work')
  // The ring automation has only the ring trigger: its last_triggered is HA's record of the ring.
  assert.deepEqual(ring.triggers.map((t) => t.id), ['ring'])
  assert.deepEqual(sunrise.triggers.map((t) => t.id), ['sunrise'])
  assert.ok('value_template' in sunrise.triggers[0])
  assert.match(sunrise.triggers[0].value_template, /as_timestamp\(today_at\('06:30'\)\) - 1200 /)
  assert.ok(!JSON.stringify(sunrise).includes('script.turn_on'), 'the ramp never rings')
  const text = JSON.stringify(ring)
  assert.match(text, /totem_away_days/)
  assert.match(text, /!= '2026-12-02'/)
  assert.ok(text.includes(RING_SCRIPT_ENTITY))
  // The spec's own text holds no template opener anywhere it went.
  assert.doesNotMatch(JSON.stringify(ring.actions[0].data.variables), /\{\{|\{%|\{#/)
  assert.equal(compileSunrise(normalizeAlarm({ time: '06:30', days: ['mon'] })), null)
})

// HA's template trigger, step by step: `today_at(time)` is datetime.combine(today, time)
// in HA's zone (a skipped time lands past the gap, a repeated one is its first), which is
// spec.ts instantOn; the trigger fires each time the template turns from false to true.
function templateFires(trigger, tz, fromIso, toIso) {
  const m = /^\{% set t = as_timestamp\(today_at\('(\d\d:\d\d)'\)(?: \+ timedelta\(days=(\d)\))?\)(?: - (\d+))? %\}\{\{ t <= as_timestamp\(now\(\)\) < t \+ 3600 \}\}$/.exec(trigger.value_template)
  assert.ok(m, trigger.value_template)
  const [, time, days = '0', minus = '0'] = m
  const fires = []
  let before = null
  for (let ms = Date.parse(fromIso); ms <= Date.parse(toIso); ms += 60_000) {
    const t = instantOn(addDays(todayKey(new Date(ms), tz), Number(days)), time, tz) - Number(minus) * 1000
    const on = t <= ms && ms < t + 3_600_000
    if (on && before === false) fires.push(new Date(ms).toISOString())
    before = on
  }
  return fires
}

test('the compiled trigger rings exactly once on both DST nights, and at midnight', () => {
  const trig = (time) => compileAlarm(daily(time), CTX).triggers[0]
  // Spring forward, 2026-03-08 02:00 → 03:00: 02:30 does not exist; it rings once, at 03:30 EDT.
  assert.deepEqual(templateFires(trig('02:30'), NY, '2026-03-07T05:00:00Z', '2026-03-10T05:00:00Z'),
    ['2026-03-07T07:30:00.000Z', '2026-03-08T07:30:00.000Z', '2026-03-09T06:30:00.000Z'])
  // Fall back, 2026-11-01 02:00 → 01:00: 01:30 happens twice; it rings once, the first time.
  assert.deepEqual(templateFires(trig('01:30'), NY, '2026-10-31T04:00:00Z', '2026-11-03T04:00:00Z'),
    ['2026-10-31T05:30:00.000Z', '2026-11-01T05:30:00.000Z', '2026-11-02T06:30:00.000Z'])
  // A time either side of the change, and midnight, ring once a day too.
  for (const time of ['00:00', '01:59', '03:00', '07:00', '23:59']) {
    for (const [from, to] of [['2026-03-06T05:00:00Z', '2026-03-10T05:00:00Z'], ['2026-10-30T04:00:00Z', '2026-11-03T05:00:00Z']]) {
      const fires = templateFires(trig(time), NY, from, to)
      const days = fires.map((f) => todayKey(new Date(f), NY))
      assert.equal(new Set(days).size, days.length, `${time}: at most once a day (${fires})`)
      for (const f of fires) assert.equal(Date.parse(f), instantOn(todayKey(new Date(f), NY), time, NY), `${time} fires when the backup expects it`)
    }
  }
  // Each fire is the instant the backup expects, so its last_triggered is "on time".
  assert.equal(instantOn('2026-03-08', '02:30', NY), at('2026-03-08T07:30:00Z'))
  assert.equal(addDays('2026-03-08', 1), '2026-03-09')
})

test('the sunrise ramp starts its minutes before the ring’s instant, even on a spring-forward night', () => {
  // 03:30 with a 60-minute ramp: 02:30 does not exist on 2026-03-08; the ramp starts an
  // hour before the ring (06:30Z), not at the ring itself.
  const spec = normalizeAlarm({ id: 's', time: '03:30', days: ['sat', 'sun', 'mon'], sunrise: { minutes: 60, lights: ['light.bedroom_lamp'] } })
  const ramp = templateFires(compileSunrise(spec).triggers[0], NY, '2026-03-07T05:00:00Z', '2026-03-09T12:00:00Z')
  const ring = templateFires(compileAlarm(spec, CTX).triggers[0], NY, '2026-03-07T05:00:00Z', '2026-03-09T12:00:00Z')
  assert.deepEqual(ring, ['2026-03-07T08:30:00.000Z', '2026-03-08T07:30:00.000Z', '2026-03-09T07:30:00.000Z'])
  assert.deepEqual(ramp, ['2026-03-07T07:30:00.000Z', '2026-03-08T06:30:00.000Z', '2026-03-09T06:30:00.000Z'])
  // A ramp that starts the evening before fires once, 30 minutes before a 00:10 ring.
  const late = normalizeAlarm({ id: 'l', time: '00:10', days: EVERY_DAY, sunrise: { minutes: 30, lights: ['light.bedroom_lamp'] } })
  assert.deepEqual(templateFires(compileSunrise(late).triggers[0], NY, '2026-10-31T00:00:00Z', '2026-11-02T06:00:00Z'),
    ['2026-10-31T03:40:00.000Z', '2026-11-01T03:40:00.000Z', '2026-11-02T04:40:00.000Z'])
})

test('a sunrise ramp that starts the evening before checks the alarm’s day, not the trigger’s', () => {
  const spec = normalizeAlarm({ id: 'late', time: '00:10', days: ['mon'], sunrise: { minutes: 30, lights: ['light.bedroom_lamp'] } })
  const ring = compileAlarm(spec, CTX)
  const sunrise = compileSunrise(spec)
  assert.match(sunrise.triggers[0].value_template, /as_timestamp\(today_at\('00:10'\) \+ timedelta\(days=1\)\) - 1800 /)
  assert.deepEqual(ring.conditions.find((c) => c.condition === 'time').weekday, ['mon'])
  assert.deepEqual(sunrise.conditions.find((c) => c.condition === 'time').weekday, ['sun'], 'Sunday evening for a Monday alarm')
  assert.ok(sunrise.conditions.some((c) => c.value_template?.includes('now().date() + timedelta(days=1)') && c.value_template.includes(AWAY_ENTITY)))
  const once = normalizeAlarm({ id: 'o', time: '00:10', date: '2026-12-01', sunrise: { minutes: 30, lights: ['light.bedroom_lamp'] } })
  assert.ok(compileAlarm(once, CTX).conditions.some((c) => c.value_template?.includes("== '2026-12-01'")))
  assert.ok(compileSunrise(once).conditions.some((c) => c.value_template?.includes("== '2026-11-30'")))
})

test('a one-off alarm turns its own automation off in HA when it fires; a repeating one does not', () => {
  const once = compileAlarm(normalizeAlarm({ id: 'o', time: '07:00', date: '2026-12-01' }), CTX)
  assert.ok(once.actions.some((s) => s.action === 'automation.turn_off' && s.target.entity_id === '{{ this.entity_id }}' && s.data.stop_actions === false))
  const repeating = compileAlarm(normalizeAlarm({ id: 'd', time: '07:00', days: ['mon'] }), CTX)
  assert.ok(!JSON.stringify(repeating).includes('automation.turn_off'))
})

test('the ring script falls back to a local file and then the satellite’s announce, never needing Music Assistant', () => {
  const text = JSON.stringify(ringScript())
  // Music Assistant only when its player is up, with a few seconds to start playing.
  assert.match(text, /kind == 'spotify' and ma_player != '' and states\(ma_player\) not in \['unavailable', 'unknown'\]/)
  assert.match(text, /music_assistant\.play_media/)
  // The brown-noise loop leaves Music Assistant's player on repeat-one, which a new queue keeps.
  assert.ok(text.indexOf('"action":"media_player.repeat_set","target":{"entity_id":"{{ ma_player }}"},"data":{"repeat":"off"}') > text.indexOf('music_assistant.play_media'))
  assert.match(text, /"wait_template":"\{\{ is_state\(ma_player, 'playing'\) \}\}","timeout":\{"seconds":8\}/)
  // Otherwise a file from HA's media folder straight on the speaker…
  assert.match(text, /playing_on == '' and speaker != ''/)
  assert.match(text, /media_player\.play_media/)
  // …and when nothing plays at all, the satellite says so out loud.
  assert.match(text, /assist_satellite\.announce/)
  for (const event of ['totem_alarm_ringing', 'totem_alarm_snoozed', 'totem_alarm_dismissed', 'totem_alarm_command']) assert.ok(text.includes(event), event)
  // Every step checks the sound is still playing: a file that ended is played again, and a
  // player that stays silent falls to the next source.
  assert.match(text, /playing_on != '' and not is_state\(playing_on, 'playing'\)/)
  assert.match(text, /playing_on == ma_player and speaker != '' and speaker != ma_player/)
  // At the start, and again on every step while nothing plays: the local file before the announce.
  assert.equal(text.split("playing_on == '' and speaker != ''").length - 1, 2)
  // Escalation switches to the harsher tone the stack ships, not the tone again.
  const ring = compileAlarm(daily('07:00'), CTX)
  assert.equal(ring.actions[0].data.variables.escalate_media, 'media-source://media_source/local/totem/alarm-tone-escalate.flac')
  const escalation = JSON.stringify((ringScript().sequence[1] as any).repeat.sequence.find((x) => x.repeat).repeat.sequence[1].then)
  assert.match(escalation, /escalate_media if escalate_media is defined and escalate_media else tone_media/)
  // The ordinary tone only as the fallback, after the escalation file did not start.
  assert.ok(escalation.indexOf('escalate_media if') < escalation.indexOf('"media_content_id":"{{ tone_media }}"'))
  assert.match(escalation, /"\{\{ playing_on == '' \}\}"[^]*\{\{ tone_media \}\}/)
  // A player paused from outside is told to play again, not just handed the media.
  const ringing = (ringScript().sequence[1] as any).repeat.sequence.find((x) => x.repeat).repeat.sequence
  assert.equal(JSON.stringify(ringing).split('media_player.media_play').length - 1, 2)
  // One ring round outlasts the longest escalation.
  assert.match(text, /> 3600 \}\}/)
})

test('each round saves playback before changing volume, then restores once beside the snooze listener', () => {
  const spec = daily('07:00')
  spec.voice = { satellite: 'assist_satellite.second', speaker: 'media_player.second' }
  const vars = compileAlarm(spec, CTX).actions[0].data.variables
  assert.equal(vars.speaker, 'media_player.second')
  assert.equal(vars.default_speaker, CTX.speaker)
  const round = (ringScript().sequence[1] as any).repeat.sequence
  const snapshot = round.findIndex((step) => step.variables?.native_before)
  assert.ok(snapshot > 0 && snapshot < round.findIndex((step) => JSON.stringify(step).includes('media_player.volume_set')))
  assert.match(round[snapshot].variables.ma_before, /is_state\(p, 'playing'\)/)
  assert.match(round.at(-2).variables.restore_audio, /dismiss_playlist == ''/)
  const [listener, restore] = round.at(-1).parallel
  assert.match(JSON.stringify(listener), /totem_alarm_snoozed/)
  assert.match(JSON.stringify(listener), /totem_alarm_dismissed/)
  assert.doesNotMatch(JSON.stringify(listener), /media_player\./)
  const actions = JSON.stringify(restore)
  assert.ok(actions.indexOf('media_player.volume_set') < actions.indexOf('media_player.media_play'))
  assert.match(actions, /media_player\.play_media/)
  assert.match(actions, /media_player\.repeat_set/)
  assert.match(actions, /media_player\.media_seek/)
})

// Set TEST_HA_IMAGE=ghcr.io/home-assistant/home-assistant:2026.11.3 to exercise the
// real script runner and Jinja against fake media players in an offline container.
test('Home Assistant runs the compiled snooze and dismiss playback fixtures', { skip: !process.env.TEST_HA_IMAGE }, () => {
  const fixture = fileURLToPath(new URL('./playback.fixture.py', import.meta.url))
  const vars = compileAlarm(daily('07:00'), { ...CTX, speaker: CTX.maPlayer + '_media_player' }).actions[0].data.variables
  execFileSync('docker', ['run', '--rm', '-i', '--pull=never', '--network=none', '-v', `${fixture}:/fixture.py:ro`,
    '--entrypoint', 'python', process.env.TEST_HA_IMAGE, '/fixture.py'], {
    input: JSON.stringify([ringScript(), vars]),
  })
})
