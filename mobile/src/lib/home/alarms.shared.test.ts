// The alarm editor's shared logic (web/src/home/alarms/{types,model}.ts, copied byte
// for byte to mobile/src/lib/home/alarms/): the copies match, the model accepts and
// refuses exactly what the bridge's home/alarms/spec.ts does, with its messages, and
// works out the same rings, across DST nights and midnight.
// Run with `node --test mobile/src/lib/home/alarms.shared.test.ts` (also in the root test).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as server from '../../../../home/alarms/spec.ts'

const repo = join(dirname(fileURLToPath(import.meta.url)), '../../../..')
const read = (path) => readFileSync(join(repo, path), 'utf8')
const model = await import('./alarms/model.ts')

for (const file of ['types.ts', 'model.ts']) {
  test(`mobile/src/lib/home/alarms/${file} is web/src/home/alarms/${file}, byte for byte`, () => {
    assert.equal(read(`mobile/src/lib/home/alarms/${file}`), read(`web/src/home/alarms/${file}`), `the app's alarms/${file} has drifted from the web's`)
  })
}

test('the model imports nothing but its types', () => {
  const source = read('web/src/home/alarms/model.ts')
  const from = [...source.matchAll(/^\s*(?:import|export)\b[^'"\n]*?from\s+['"]([^'"]+)['"]/gm)]
  for (const [line, path] of from) {
    assert.equal(path, './types')
    assert.match(line, /^\s*import type\b/)
  }
})

const NY = 'America/New_York'
const NOW = new Date('2026-11-27T15:00:00Z')
const OPTS = { now: NOW, tz: NY }
const ALL = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

/** What a side answers: the normalized spec, or the message it refuses with. */
const outcome = (fn) => {
  try { return { ok: fn() } } catch (e) { return { refused: e.message } }
}
const same = (input, opts = OPTS) => {
  const theirs = outcome(() => server.normalizeAlarm(structuredClone(input), opts))
  const ours = outcome(() => model.normalizeAlarm(structuredClone(input), opts))
  assert.deepEqual(ours, theirs, `differs from the bridge for ${JSON.stringify(input)}`)
  return ours
}

// Every field the bridge takes, set to something other than its default.
const FULL = {
  id: 'work_0615',
  label: "Work: Mon-Fri (early!) & gym",
  enabled: true,
  time: '06:15',
  days: ['fri', 'mon', 'wed'],
  sound: { kind: 'spotify', playlist: 'spotify:playlist:37i9dQZF1DX0XUsuxWHRQd' },
  volume: { start: 0.2, max: 0.9, rampMinutes: 12 },
  escalate: { afterMinutes: 20, lights: ['light.bedroom', 'light.hall', 'light.bedroom'] },
  sunrise: { minutes: 30, lights: ['light.bedside'] },
  snooze: { minutes: 5, max: 6 },
  dismiss: { lights: ['light.kitchen'], weather: 'weather.home', calendars: ['calendar.work', 'calendar.home'], playlist: 'library://playlist/12' },
  skipAway: false,
  phoneAlert: true,
  skipNext: '2026-11-30',
}

test('every field the bridge accepts round-trips through the model as the bridge stores it', () => {
  const full = same(FULL).ok
  assert.ok(full, 'the full spec is accepted')
  assert.deepEqual(full.days, ['mon', 'wed', 'fri'])
  assert.deepEqual(full.escalate.lights, ['light.bedroom', 'light.hall'], 'duplicates dropped')
  // What the editor sends back is taken unchanged.
  assert.deepEqual(same(model.alarmPayload(full, { isNew: false })).ok, full)
  const fresh = model.alarmPayload(full, { isNew: true })
  assert.equal('id' in fresh, false, 'a new alarm leaves its id to the bridge')
  assert.deepEqual({ ...same({ ...fresh, id: 'x1' }).ok, id: full.id }, full)

  const accepted = [
    { time: '00:00', days: ['sun'], id: 'a' },
    { id: 'b', time: '23:59', days: ALL, label: '  Early  ' },
    { id: 'c', time: '07:00', date: '2026-12-01' },
    { id: 'd', time: '07:00', days: ['mon'], sound: { kind: 'brown' } },
    { id: 'e', time: '07:00', days: ['mon'], sound: { kind: 'tone', playlist: null } },
    { id: 'f', time: '07:00', days: ['mon'], volume: { start: 0.01, max: 0.05, rampMinutes: 0 } },
    { id: 'g', time: '07:00', days: ['mon'], volume: { start: 1, max: 1, rampMinutes: 30 } },
    { id: 'h', time: '07:00', days: ['mon'], escalate: { afterMinutes: 0 }, snooze: { minutes: 30, max: 0 } },
    { id: 'i', time: '07:00', days: ['mon'], escalate: { afterMinutes: 44.6 }, snooze: { minutes: 1.4, max: 10 } },
    { id: 'j', time: '07:00', days: ['mon'], sunrise: { minutes: 1, lights: ['light.a'] } },
    { id: 'k', time: '07:00', days: ['mon'], sunrise: null, dismiss: { weather: '', playlist: '' } },
    { id: 'l', time: '07:00', days: ['mon'], skipNext: '2026-11-20' }, // a past skip is dropped
    { id: 'm', time: '07:00', date: '2026-11-27', enabled: false }, // past, but off
    { id: 'n', time: '07:00', days: ['mon'], label: 'Réveil 7h: ça va?' },
    { id: 'o', time: '10:01', date: '2026-11-27' }, // later today in New York
  ]
  for (const input of accepted) assert.ok(same(input).ok, `accepted: ${JSON.stringify(input)}`)
})

test('an edit keeps what it does not name, and switching days and date clears the other', () => {
  const previous = server.normalizeAlarm(FULL, OPTS)
  for (const edit of [{ label: 'New' }, { date: '2026-12-24' }, { days: ['sat'] }, { sunrise: null }, { sound: { kind: 'tone' } }, { enabled: false }]) {
    const opts = { ...OPTS, previous }
    const theirs = outcome(() => server.normalizeAlarm(structuredClone(edit), opts))
    const ours = outcome(() => model.normalizeAlarm(structuredClone(edit), opts))
    assert.deepEqual(ours, theirs, JSON.stringify(edit))
    assert.ok(ours.ok)
  }
})

test('the model refuses what the bridge refuses, with the bridge\'s words', () => {
  const base = { id: 'x', time: '07:00', days: ['mon'] }
  const refused = [
    null, [], 'alarm',
    { ...base, time: '7:00' }, { ...base, time: '24:00' }, { ...base, time: '07:60' },
    { ...base, id: 'Wake' }, { ...base, id: '_x' }, { ...base, id: 'a'.repeat(41) }, { ...base, id: 'work_sunrise' }, { ...base, id: 3 },
    { ...base, label: 'x'.repeat(61) }, { ...base, label: '{{ x }}' }, { ...base, label: '50%' }, { ...base, label: '#1' }, { ...base, label: 'a\\b' },
    { id: 'x', time: '07:00' }, { ...base, date: '2026-12-01' }, { ...base, days: [] }, { ...base, days: ['monday'] }, { ...base, days: 'mon' },
    { id: 'x', time: '07:00', date: '2026-02-30' }, { id: 'x', time: '07:00', date: '2026-11-27' }, { id: 'x', time: '09:00', date: '2026-11-26' },
    { ...base, sound: { kind: 'radio' } }, { ...base, sound: { kind: 'spotify' } }, { ...base, sound: { kind: 'spotify', playlist: '{{x}}' } },
    { ...base, sound: { kind: 'spotify', playlist: 'Brown Noise' } }, { ...base, dismiss: { playlist: 'deep brown_noise' } }, { ...base, sound: { kind: 'spotify', playlist: 'brown      noise' } },
    { ...base, sound: { kind: 'tone', playlist: 'x' } }, { ...base, sound: { kind: 'tone', media: 'x' } }, { ...base, sound: 'tone' },
    { ...base, volume: { start: 0 } }, { ...base, volume: { max: 0.01 } }, { ...base, volume: { rampMinutes: 31 } }, { ...base, volume: { start: 0.9, max: 0.5 } },
    { ...base, volume: { start: 'loud' } }, { ...base, volume: { gain: 1 } },
    { ...base, escalate: { afterMinutes: 46 } }, { ...base, escalate: { lights: ['switch.fan'] } }, { ...base, escalate: { lights: 'light.a' } },
    { ...base, escalate: { lights: Array.from({ length: 11 }, (_, i) => `light.l${i}`) } }, { ...base, escalate: { lights: ['light.Lamp'] } },
    { ...base, sunrise: { minutes: 20, lights: [] } }, { ...base, sunrise: { minutes: 0, lights: ['light.a'] } }, { ...base, sunrise: { minutes: 61, lights: ['light.a'] } },
    { ...base, sunrise: { lights: ['light.a'], color: 'red' } }, { ...base, sunrise: [] },
    { ...base, snooze: { minutes: 0 } }, { ...base, snooze: { minutes: 31 } }, { ...base, snooze: { max: 11 } }, { ...base, snooze: { max: -1 } },
    { ...base, dismiss: { weather: 'sensor.x' } }, { ...base, dismiss: { calendars: Array.from({ length: 6 }, (_, i) => `calendar.c${i}`) } },
    { ...base, dismiss: { lights: ['scene.morning'] } }, { ...base, dismiss: { playlist: '%x' } }, { ...base, dismiss: { speak: true } },
    { ...base, skipAway: 'yes' }, { ...base, phoneAlert: 1 }, { ...base, enabled: 'true' }, { ...base, skipNext: 'monday' },
    { ...base, triggers: [] }, { ...base, config: {} },
  ]
  for (const input of refused) {
    const result = same(input)
    assert.ok(result.refused, `refused: ${JSON.stringify(input)}`)
  }
})

test('the model finds the same next ring as the bridge, hour by hour across both DST nights and midnight', () => {
  const alarms = [
    server.normalizeAlarm({ id: 'early', time: '02:30', days: ALL }),
    server.normalizeAlarm({ id: 'late', time: '01:30', days: ['sun', 'sat'] }),
    server.normalizeAlarm({ id: 'mid', time: '00:00', days: ['mon', 'wed'] }),
    server.normalizeAlarm({ id: 'skip', time: '06:30', days: ALL, skipNext: '2026-03-09', skipAway: true }),
  ]
  const away = ['2026-11-02']
  for (const [startIso, hours] of [['2026-03-06T00:00:00Z', 96], ['2026-10-30T00:00:00Z', 96]]) {
    for (let h = 0; h < hours; h += 0.5) {
      const from = Date.parse(startIso) + h * 3_600_000
      assert.deepEqual(model.nextRing(alarms, from, NY, { awayDays: away }), server.nextRing(alarms, from, NY, { awayDays: away }), new Date(from).toISOString())
    }
  }
})

test('a DST night rings once, at the instant HA rings, and the words count its real hours', () => {
  const at = (iso) => Date.parse(iso)
  const daily = (time) => model.normalizeAlarm({ id: 'w', time, days: ALL })
  // Spring forward, 8 March 2026: 02:30 does not happen, so it rings at 03:30 EDT.
  const gap = model.nextRing([daily('02:30')], at('2026-03-08T04:00:00Z'), NY)
  assert.equal(gap.at, at('2026-03-08T07:30:00Z'))
  assert.equal(model.ringWords(gap.at, at('2026-03-08T04:00:00Z'), NY), 'Tomorrow at 3:30 AM', 'said at 23:00 on the 7th')
  assert.equal(model.inWords(gap.at, at('2026-03-08T04:00:00Z')), 'in 3 h 30 min')
  // 06:30 seen from 22:00 the night before: 7 h 30 min, not 8 h 30.
  const spring = model.nextRing([daily('06:30')], at('2026-03-08T03:00:00Z'), NY)
  assert.equal(model.nextWords({ ...daily('06:30'), nextAt: null }, at('2026-03-08T03:00:00Z'), NY).until, 'in 7 h 30 min')
  assert.equal(spring.at, at('2026-03-08T10:30:00Z'))
  // Fall back, 1 November 2026: 22:00 to 06:30 is 9 h 30, and 01:30 rings once, the first time.
  assert.equal(model.nextWords({ ...daily('06:30'), nextAt: null }, at('2026-11-01T02:00:00Z'), NY).until, 'in 9 h 30 min')
  const twice = model.ringsBetween(daily('01:30'), at('2026-11-01T04:00:00Z'), at('2026-11-01T08:00:00Z'), NY)
  assert.deepEqual(twice.map((r) => r.at), [at('2026-11-01T05:30:00Z')])
  assert.equal(model.ringWords(twice[0].at, at('2026-11-01T04:00:00Z'), NY), 'Today at 1:30 AM')
})

test('words around midnight read the day in HA\'s zone, not the instant plus 24 hours', () => {
  const at = (iso) => Date.parse(iso)
  const now = at('2026-11-28T04:50:00Z') // 23:50 on the 27th in New York
  const just = model.normalizeAlarm({ id: 'm', time: '00:10', days: ALL })
  assert.deepEqual(model.nextWords({ ...just, nextAt: null }, now, NY), { when: 'Tomorrow at 12:10 AM', until: 'in 20 min', skipped: null })
  const late = model.normalizeAlarm({ id: 'l', time: '23:55', days: ALL })
  assert.equal(model.nextWords({ ...late, nextAt: null }, now, NY).when, 'Today at 11:55 PM')
  // The bridge's nextAt wins; the clock is HA's, even for a reader in another zone.
  assert.equal(model.nextWords({ ...late, nextAt: '2026-11-28T04:55:00Z' }, now, 'Europe/London').when, 'Today at 4:55 AM')
  assert.equal(model.nextWords({ ...late, nextAt: '2026-11-28T04:55:00Z' }, now, NY, { clock24: true }).when, 'Today at 23:55')
  assert.equal(model.dayWords('2026-12-02', '2026-11-27'), 'Wednesday')
  assert.equal(model.dayWords('2026-12-04', '2026-11-27'), 'Fri 4 Dec')
  // A skip shows, and an alarm that is off says so.
  const skipping = model.normalizeAlarm({ id: 's', time: '06:30', days: ALL, skipNext: '2026-11-28' }, { now: new Date(now), tz: NY })
  assert.equal(model.nextWords({ ...skipping, nextAt: null }, now, NY).skipped, 'Skipping tomorrow')
  assert.equal(model.nextWords({ ...skipping, nextAt: null }, now, NY).when, 'Sunday at 6:30 AM')
  assert.deepEqual(model.nextWords({ ...late, enabled: false }, now, NY), { when: 'Off', until: null, skipped: null })
  assert.equal(model.repeatWords({ days: ['sun', 'mon', 'wed'], date: null }), 'Mon, Wed, Sun')
  assert.equal(model.inSentence('Tomorrow at 6:30 AM'), 'tomorrow at 6:30 AM')
  // The playlist field searches words, never a URI, and takes only what the bridge takes.
  assert.equal(model.playlistQuery('  morning mix '), 'morning mix')
  assert.equal(model.playlistQuery('spotify:playlist:abc'), null)
  assert.equal(model.playlistQuery('library://playlist/12'), null)
  assert.equal(model.playlistQuery('spotify--a1b2://playlist/x'), null)
  assert.equal(model.playlistQuery('https://open.spotify.com/playlist/x'), null)
  assert.equal(model.playlistQuery('Chill: lofi'), 'Chill: lofi', 'a colon in a name is not a URI')
  assert.equal(model.playlistQuery('m'), null)
  assert.equal(model.playlistOk('spotify://playlist/abc'), true)
  assert.equal(model.playlistOk('{{ x }}'), false)
  assert.equal(model.inSentence('Monday at 6:30 AM'), 'Monday at 6:30 AM')
  assert.equal(model.repeatWords({ days: null, date: '2026-11-28' }, '2026-11-27'), 'Once, tomorrow')
})

test('ringing: heard events, the backup, and a push opened within the hour', () => {
  const now = Date.parse('2026-11-27T12:00:00Z')
  const alarm = { id: 'w', snooze: { minutes: 9, max: 3 }, backupRinging: false }
  const ev = (state, minsAgo, snoozes = 0) => ({ id: 'w', state, at: new Date(now - minsAgo * 60_000).toISOString(), snoozes })
  assert.equal(model.ringNow(alarm, { ring: ev('ringing', 2), now }).state, 'ringing')
  assert.equal(model.ringNow(alarm, { ring: ev('ringing', 61), now }), null, 'the ring script stops after an hour')
  const snoozed = model.ringNow(alarm, { ring: ev('snoozed', 4, 1), now })
  assert.equal(snoozed.state, 'snoozed')
  assert.equal(snoozed.until, now + 5 * 60_000)
  assert.equal(model.ringNow(alarm, { ring: ev('snoozed', 10, 1), now }), null, 'a snooze that ended is not a ring until HA says it rings again')
  assert.equal(model.ringNow(alarm, { ring: ev('snoozed', 10, 1), now, opened: true, lastTriggered: new Date(now - 12 * 60_000).toISOString() }), null, 'no phantom ring from the alert after a snooze')
  assert.equal(model.ringNow(alarm, { ring: ev('dismissed', 1), now }), null)
  // The backup rings with no snooze, until the owner stops it.
  const backup = { ...alarm, backupRinging: true }
  assert.deepEqual([model.ringNow(backup, { now }).state, model.ringNow(backup, { now }).backup], ['ringing', true])
  assert.equal(model.ringNow(backup, { ring: ev('backup', 1), now }).backup, true)
  assert.equal(model.ringNow(alarm, { ring: ev('backup', 5), now }).backup, true, 'the stream says the backup rings')
  assert.equal(model.ringNow(alarm, { ring: ev('backup', 16), now }), null, 'the backup stops after 15 minutes')
  assert.equal(model.ringNow(backup, { ring: model.latestRing(ev('backup', 2), ev('dismissed', 0)), now }), null, 'Stop clears the backup card at once, before the list is read again')
  assert.equal(model.ringNow({ ...backup, ring: ev('backup', 3) }, { ring: ev('dismissed', 0), now }), null, 'the newest event wins over the list\'s')
  assert.equal(model.ringNow(alarm, { ring: ev('ringing', 2), now }).backup, false)
  assert.equal(model.ringNow(alarm, { now, opened: true, lastTriggered: new Date(now - 30 * 60_000).toISOString() }).assumed, true)
  assert.equal(model.ringNow(alarm, { now, opened: false, lastTriggered: new Date(now - 60_000).toISOString() }), null, 'not opened from the push')
  assert.equal(model.ringNow(alarm, { now, opened: true, lastTriggered: new Date(now - 90 * 60_000).toISOString() }), null)
  assert.equal(model.alarmIdOf('totem_alarm_wake_0630_k3f9'), 'wake_0630_k3f9')
  assert.equal(model.alarmIdOf('automation.totem_alarm_work_sunrise'), 'work')
  assert.equal(model.alarmIdOf('totem_123'), null)
})

test('a nextAt already passed is worked out again, so a list read before a ring never says "in 0 min"', () => {
  const now = Date.parse('2026-11-27T12:05:00Z') // 07:05 in New York
  const a = model.normalizeAlarm({ id: 'w', time: '07:00', days: ALL })
  assert.equal(model.nextWords({ ...a, nextAt: '2026-11-27T12:00:00Z' }, now, NY).when, 'Tomorrow at 7:00 AM')
})

test('an edit sends only the fields that changed; days and date travel together', () => {
  const before = model.normalizeAlarm(FULL, OPTS)
  assert.deepEqual(model.changedFields(before, before), {})
  assert.deepEqual(model.changedFields(before, { ...before, label: 'New' }), { label: 'New' })
  assert.deepEqual(model.changedFields(before, { ...before, days: null, date: '2026-12-24' }), { days: null, date: '2026-12-24' })
  assert.deepEqual(model.changedFields(before, { ...before, volume: { ...before.volume, max: 1 } }), { volume: { ...before.volume, max: 1 } })
  // What it sends keeps a skip the bridge holds that the editor never saw.
  const stored = { ...before, skipNext: '2026-12-02' }
  const opts = { ...OPTS, previous: stored }
  assert.equal(server.normalizeAlarm(model.changedFields(before, { ...before, label: 'New' }), opts).skipNext, '2026-12-02')
})

test('every refusal reads in the owner\'s words, next to the part of the form it is about', () => {
  const cases = [
    [{ id: 'x', time: '07:00', days: [] }, 'repeat'],
    [{ id: 'x', time: '07:00', date: '2026-11-26' }, 'repeat'],
    [{ id: 'x', time: '07:00', days: ['mon'], label: '50%' }, 'label'],
    [{ id: 'x', time: '07:00', days: ['mon'], sound: { kind: 'spotify', playlist: '' } }, 'sound'],
    [{ id: 'x', time: '07:00', days: ['mon'], sound: { kind: 'spotify', playlist: '{x}' } }, 'sound'],
    [{ id: 'x', time: '07:00', days: ['mon'], volume: { start: 0.9, max: 0.5 } }, 'volume'],
    [{ id: 'x', time: '07:00', days: ['mon'], sunrise: { minutes: 20, lights: [] } }, 'sunrise'],
    [{ id: 'x', time: '07:00', days: ['mon'], escalate: { afterMinutes: 50 } }, 'escalate'],
    [{ id: 'x', time: '07:00', days: ['mon'], snooze: { minutes: 40 } }, 'snooze'],
    [{ id: 'x', time: '07:00', days: ['mon'], dismiss: { playlist: '%' } }, 'dismiss'],
  ]
  for (const [input, place] of cases) {
    const message = model.alarmProblem(input, OPTS)
    const words = model.problemWords(message, { label: input.label, sound: { kind: 'spotify', playlist: input.sound?.playlist ?? null }, dismiss: input.dismiss ?? {} })
    assert.equal(words.place, place, message)
    assert.doesNotMatch(words.text, /\b(sound|volume|escalate|sunrise|snooze|dismiss)\.|non-empty list|entity id|\["mon"/, message)
  }
  assert.equal(model.problemWords('sound.playlist must be a Music Assistant URI or name (letters, digits and : / . _ - only)', { sound: { kind: 'spotify', playlist: '' }, dismiss: {} }).text, 'Pick a playlist, or paste its Spotify URI.')
  assert.deepEqual(model.problemWords('Home Assistant did not take it'), { place: 'save', text: 'Home Assistant did not take it' })
})

test('a refused label or playlist names the characters typed that it cannot hold, from the bridge\'s own list', () => {
  const words = (label) => {
    const message = model.alarmProblem({ id: 'x', time: '07:00', days: ['mon'], label }, OPTS)
    assert.equal(message, outcome(() => server.normalizeAlarm({ id: 'x', time: '07:00', days: ['mon'], label }, OPTS)).refused, 'the bridge refuses it too')
    return model.problemWords(message, { label, sound: { kind: 'tone', playlist: null }, dismiss: { lights: [], weather: null, calendars: [], playlist: null } }).text
  }
  assert.equal(words('Run 5k 🏃'), "Remove 🏃: a label takes letters, numbers, spaces and . , : ; ! ? ' ’ ( ) & + - /.")
  assert.equal(words('Gym @ 6'), "Remove @: a label takes letters, numbers, spaces and . , : ; ! ? ' ’ ( ) & + - /.")
  assert.equal(words('Lo-fi 🎧 {x} 🎧'), "Remove 🎧 { }: a label takes letters, numbers, spaces and . , : ; ! ? ' ’ ( ) & + - /.")
  assert.match(words('x'.repeat(61)), /^A label is at most 60 characters/)
  const playlist = (typed) => model.problemWords(model.alarmProblem({ id: 'x', time: '07:00', days: ['mon'], sound: { kind: 'spotify', playlist: typed } }, OPTS),
    { sound: { kind: 'spotify', playlist: typed }, dismiss: { lights: [], weather: null, calendars: [], playlist: null } }).text
  assert.equal(playlist('Lo-fi 🎧'), 'Remove 🎧, or pick it from the search, or paste its Spotify URI.')
  assert.equal(playlist(''), 'Pick a playlist, or paste its Spotify URI.')
  assert.deepEqual(model.refusedChars('a_b=c@d', /^[a-z]$/), ['_', '=', '@'])
})
