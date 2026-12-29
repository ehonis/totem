// Run with: node --test home/alarms/engine.test.ts
// The alarm engine against home/testing/fake-ha.ts: sync, the one-off disarm, away
// days, the backup ringer (faked; home/esphome.test.ts covers the ESPHome side), the
// hourly check and the bedtime check. Every test uses its own fake HA and its own clock.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHomeClient } from '../client.ts'
import { createHomeService } from '../service.ts'
import { createHomeMcpTools } from '../mcp.ts'
import { defaultHome, startFakeHa, waitFor } from '../testing/fake-ha.ts'
import { createAlarmStore } from './store.ts'
import { createAlarmEngine } from './engine.ts'
import { MAX_ALARMS } from './spec.ts'
import { RING_SCRIPT_ID } from './compile.ts'

const at = (iso) => Date.parse(iso)
const EVERY_DAY = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

async function setup(t, { clock: start = '2026-12-01T05:00:00Z', dir = null, fake = null, tz = 'UTC', ringer: ringerOpts = {}, engine: engineOpts = {} }: { clock?: string; dir?: string | null; fake?: any; tz?: string; ringer?: Record<string, any>; engine?: Record<string, any> } = {}) {
  const ownFake = !fake
  fake ??= await startFakeHa()
  const folder = dir || mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'totem-alarms-'))
  // Grows: the test's knobs, then the pieces built below.
  const env: Record<string, any> = {
    clock: at(start), pushes: [], audits: [], rings: [], stops: 0, spans: [], quiet: false, bedtime: '', fake, folder,
    ringerOk: true, ringerSet: true, satelliteOk: true, probeOk: true,
    ...ringerOpts,
  }
  const ringer = {
    configured: () => env.ringerSet,
    ringing: () => env.ringing === true,
    ring: async ({ url, wanted = () => true }) => {
      await env.beforeRing?.()
      if (!wanted()) return { ok: false, unwanted: true }
      if (!env.ringerOk) throw new Error('could not reach the satellite')
      env.rings.push(url); env.ringing = true; return { ok: true, player: 'Totem Voice' }
    },
    stop: () => { env.stops += 1; const was = env.ringing; env.ringing = false; return Boolean(was) },
    check: async () => (env.satelliteOk ? { ok: true, detail: 'reachable' } : { ok: false, detail: 'could not reach the satellite: ECONNREFUSED' }),
  }
  const client = createHomeClient({ url: () => fake.url, token: () => fake.token, backoff: { min: 20, max: 80 }, pingEveryMs: 0 })
  let engine = null
  const service = createHomeService({ client, registryDebounceMs: 10, nextAlarm: () => engine?.nextAlarm() ?? null })
  const store = createAlarmStore({ file: join(folder, 'home-alarms.json') })
  engine = createAlarmEngine({
    client, service, store, tz, ringer,
    toneUrl: async () => 'http://totem.test:8787/api/home/alarms/ringer-tone.wav?exp=1&sig=x',
    probe: async () => env.probeOk,
    settings: { bedtime: () => env.bedtime },
    awaySpans: () => env.spans,
    quiet: () => env.quiet,
    notify: async (n) => { env.pushes.push(n) },
    audit: (entry) => env.audits.push(entry),
    now: () => env.clock,
    dismissConfirmMs: 2_000,
    dismissResendMs: 40,
    ...engineOpts,
  })
  Object.assign(env, { client, service, store, engine })
  t.after(async () => {
    await engine.stop()
    await service.stop()
    if (ownFake) await fake.close()
    if (!dir) rmSync(folder, { recursive: true, force: true })
  })
  await service.start()
  return env
}

const entityOf = (fake, configId) => [...fake.states.values()].find((s) => s.entity_id.startsWith('automation.') && s.attributes.id === configId)?.entity_id
/** HA fired an automation at `iso` (its last_triggered), as HA records it. */
async function haFired(env, configId, iso) {
  await waitFor(() => entityOf(env.fake, configId), { what: `${configId} in HA` })
  env.fake.setState(entityOf(env.fake, configId), undefined, { last_triggered: iso })
  await waitFor(async () => (await env.service.listAutomations()).find((a) => a.id === configId)?.lastTriggered === iso, { what: 'last_triggered' })
}
/** HA stops answering (its socket drops and the token is refused until restored). */
async function haDown(env) {
  env.fake.rejectAuth = true
  env.fake.dropConnections()
  await waitFor(() => !env.client.status().connected, { what: 'the drop' })
}
async function haUp(env) {
  env.fake.rejectAuth = false
  env.client.reset()
  await env.client.connect()
  await waitFor(() => env.client.status().connected, { what: 'the reconnect' })
  await env.service.ready()
}
/** HA's ring script ran at `iso` (its last_triggered). */
const scriptRan = (env, iso) => env.fake.setState('script.totem_alarm_ring', undefined, { last_triggered: iso })
const missed = (env) => env.pushes.filter((p) => p.category === 'home.alarm-missed')

test('a voice batch validates before writing, deduplicates concurrent retries and keeps its speaker across syncs', async (t) => {
  const fake = await startFakeHa()
  t.after(() => fake.close())
  fake.addEntity({ entity_id: 'assist_satellite.second', state: 'idle', device_id: 'second' })
  fake.addEntity({ entity_id: 'media_player.second', state: 'idle', device_id: 'second' })
  const env = await setup(t, { fake })
  const turn = { satellite: 'assist_satellite.second', signal: new AbortController().signal, began: () => {} }
  const ctx = { actor: 'agent', channel: 'voice' }
  const once = { time: '06:00', date: '2026-12-01' }
  const repeating = { time: '06:15', days: ['mon', 'fri'] }
  await assert.rejects(env.engine.setVoice([once, { time: '25:00' }], turn, ctx), /What time/)
  assert.deepEqual(env.audits.map((e) => e.status), ['denied'])
  await assert.rejects(env.engine.setVoice([once], { ...turn, signal: AbortSignal.abort() }, ctx), /abort/i)
  assert.equal(env.store.list().length, 0)
  await Promise.all([1, 2].map(() => env.engine.setVoice([once, repeating, once], turn, ctx)))
  assert.equal(env.store.list().length, 2)
  assert.equal(env.audits.filter((e) => e.action === 'home.alarm.set' && !e.status).length, 2)
  const [alarm] = env.store.list()
  await env.engine.set({ id: alarm.id, label: 'Wake up' })
  assert.equal(env.fake.automationConfigs.get(`totem_alarm_${alarm.id}`).actions[0].data.variables.speaker, 'media_player.second')
  fake.setState('media_player.second', 'unavailable')
  fake.setState('assist_satellite.second', 'unavailable')
  await waitFor(async () => (await env.service.getState('assist_satellite.second'))?.state === 'unavailable')
  await assert.rejects(env.engine.setVoice([{ minutes: 1 }], turn, ctx), /unavailable/)
  assert.equal(env.store.list().length, 2)
})

test('a minute wake keeps its seconds past midnight and only unedited spent wakes make room at capacity', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T04:59:41Z' })
  env.fake.timeZone = 'America/New_York'
  await env.engine.start()
  const turn = { satellite: 'assist_satellite.voice_pe', began: () => {} }
  const create = (requests) => env.engine.setVoice(requests, turn, { channel: 'voice' })
  const { alarms: [once, edited] } = await create([{ minutes: 1 }, { minutes: 2 }])
  assert.equal(once.nextAt, '2026-12-01T05:00:41.000Z')
  assert.equal(once.date, '2026-12-01')
  assert.equal(env.fake.automationConfigs.get(`totem_alarm_${once.id}`).triggers[0].at, '00:00:41')
  env.clock += 8000
  const retry = await create([{ minutes: 1 }])
  assert.equal(retry.alarms[0].id, once.id)
  assert.equal(retry.alarms[0].nextAt, once.nextAt)
  await env.engine.set({ id: edited.id, label: 'Keep' })
  for (const alarm of [once, edited]) {
    env.clock = at(alarm.nextAt)
    env.fake.fireEvent('totem_alarm_ringing', { alarm_id: alarm.id })
    await waitFor(() => !env.store.get(alarm.id).enabled)
  }
  await env.engine.sync()
  for (let i = 2; i < MAX_ALARMS; i++) env.store.put({ ...env.store.get(edited.id), id: `other_${i}` })
  await assert.rejects(create([{ minutes: 1 }]), /full/)
  env.clock += 25 * 3600_000
  await assert.rejects(create([{ minutes: 1 }, { minutes: 2 }]), /full/)
  assert.ok(env.store.get(once.id))
  await create([{ minutes: 1 }])
  assert.equal(env.store.get(once.id), null)
  assert.ok(env.store.get(edited.id))
  assert.equal(env.store.list().length, MAX_ALARMS)
})

test('a voice alarm that passed while checking HA is refused before arming', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T05:59:59.900Z' })
  const read = env.client.automationConfig.get
  env.client.automationConfig.get = (id) => {
    env.clock += 120
    return read(id)
  }
  await assert.rejects(env.engine.setVoice([{ time: '06:00' }], { began: assert.fail }, {}), /just passed/)
  assert.equal(env.store.list().length, 0)
})

test('an alarm is written to HA as totem_alarm_<id> with the ring script, and the mirror is a 0600 file', async (t) => {
  const env = await setup(t)
  await env.engine.start()
  const { alarm, created, synced } = await env.engine.set({ id: 'work', time: '07:00', days: ['mon', 'tue'], sunrise: { minutes: 20, lights: ['light.bedroom_lamp'] } }, { actor: 'owner', channel: 'web' })
  assert.equal(created, true)
  assert.equal(synced, true)
  assert.equal(alarm.nextAt, '2026-12-01T07:00:00.000Z')
  assert.ok(env.fake.automationConfigs.has('totem_alarm_work'))
  assert.ok(env.fake.automationConfigs.has('totem_alarm_work_sunrise'), 'the sunrise ramp is its own automation')
  assert.ok(env.fake.scriptConfigs.has(RING_SCRIPT_ID), 'the shared script is installed')
  assert.deepEqual(env.store.installed(), ['totem_alarm_work', 'totem_alarm_work_sunrise'])
  const file = join(env.folder, 'home-alarms.json')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).alarms[0].id, 'work')
  assert.deepEqual(env.audits.map((a) => a.action), ['home.alarm.set'])
  assert.deepEqual((await env.service.snapshot()).nextAlarm, { id: 'work', label: 'Mon Tue 07:00', at: '2026-12-01T07:00:00.000Z', timeZone: 'UTC' })
  // A re-sync with nothing changed writes nothing.
  const writes = env.fake.requests.filter((r) => r.method === 'POST').length
  await env.engine.sync()
  assert.equal(env.fake.requests.filter((r) => r.method === 'POST').length, writes)
  // A hand edit in HA is put back on the next sync.
  env.fake.automationConfigs.set('totem_alarm_work', { ...env.fake.automationConfigs.get('totem_alarm_work'), conditions: [] })
  await env.engine.sync()
  assert.notDeepEqual(env.fake.automationConfigs.get('totem_alarm_work').conditions, [])
  // Dropping the ramp deletes its automation.
  await env.engine.set({ id: 'work', sunrise: null })
  assert.ok(!env.fake.automationConfigs.has('totem_alarm_work_sunrise'))
})

test('every alarm automation is on when HA loads it, so a restored "off" never disarms one', async (t) => {
  const env = await setup(t)
  await env.engine.start()
  await env.engine.set({ id: 'a', time: '07:00', days: ['mon'], sunrise: { minutes: 10, lights: ['light.bedroom_lamp'] } })
  assert.equal(env.fake.automationConfigs.get('totem_alarm_a').initial_state, true)
  assert.equal(env.fake.automationConfigs.get('totem_alarm_a_sunrise').initial_state, true)
})

test('Totem never deletes or overwrites an automation it did not create', async (t) => {
  const env = await setup(t)
  await env.engine.start()
  await env.engine.set({ id: 'a', time: '07:00', days: ['mon'] })
  await env.engine.remove('a')
  assert.ok(!env.fake.automationConfigs.has('totem_alarm_a'), 'its own is deleted')
  assert.ok(env.fake.automationConfigs.has('totem_alarm_demo'), 'one it never made stays, prefix or not')
  assert.ok(env.fake.automationConfigs.has('1700000000001'))
  // A new alarm whose id would land on it is refused…
  await assert.rejects(env.engine.set({ id: 'demo', time: '08:00', days: ['mon'] }), /Totem did not make/)
  // …and a mirror that names it anyway (written while HA was away) does not overwrite it.
  const before = JSON.stringify(env.fake.automationConfigs.get('totem_alarm_demo'))
  env.store.put({ id: 'demo', label: '', enabled: true, time: '08:00', days: ['mon'], date: null, sound: { kind: 'tone', playlist: null }, volume: { start: 0.1, max: 0.7, rampMinutes: 3 }, escalate: { afterMinutes: 10, lights: [] }, sunrise: null, snooze: { minutes: 9, max: 3 }, dismiss: { lights: [], weather: null, calendars: [], playlist: null }, skipAway: true, phoneAlert: false, skipNext: null })
  const report = await env.engine.sync()
  assert.deepEqual(report.conflicts, ['totem_alarm_demo'])
  assert.equal(JSON.stringify(env.fake.automationConfigs.get('totem_alarm_demo')), before)
})

test('a one-off alarm disarms after ringing: HA turns it off, the mirror disables it, the automation goes', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:00:00Z' })
  await env.engine.start()
  await assert.rejects(env.engine.set({ id: 'past', time: '05:00', date: '2026-12-01' }), /already passed/)
  await env.engine.set({ id: 'once', time: '07:00', date: '2026-12-01', phoneAlert: true })
  const cfg = env.fake.automationConfigs.get('totem_alarm_once')
  assert.ok(cfg.actions.some((s) => s.action === 'automation.turn_off'), 'HA disarms it alone')
  env.clock = at('2026-12-01T07:00:02Z')
  env.fake.fireEvent('totem_alarm_ringing', { alarm_id: 'once', snoozes: 0 })
  await waitFor(() => env.store.get('once').enabled === false, { what: 'the mirror to disarm it' })
  await waitFor(() => !env.fake.automationConfigs.has('totem_alarm_once'), { what: 'the automation to go' })
  assert.equal(env.engine.nextAlarm(), null)
  assert.deepEqual(env.pushes.map((p) => [p.category, p.url]), [['home.alarm', '/home/alarms#once']])
  // A snooze round's ringing event is not a second alert.
  env.fake.fireEvent('totem_alarm_ringing', { alarm_id: 'once', snoozes: 1 })
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(env.pushes.length, 1)
  env.clock = at('2026-12-01T07:02:00Z')
  await env.engine.tick()
  assert.equal(env.rings.length, 0)
})

test('a one-off HA rang while Totem was away is disarmed on the next sync, on or off', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:00:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'once', time: '07:00', date: '2026-12-01' })
  // Totem lost HA at 06:59; HA fired it at 07:00 and turned it off on its own.
  env.clock = at('2026-12-01T06:59:00Z')
  await haDown(env)
  env.fake.setState(entityOf(env.fake, 'totem_alarm_once'), 'off', { last_triggered: '2026-12-01T07:00:01.000Z' })
  scriptRan(env, '2026-12-01T07:00:01.100Z')
  env.clock = at('2026-12-01T09:00:00Z')
  await haUp(env)
  await env.engine.sync()
  assert.equal(env.store.get('once').enabled, false)
  assert.ok(!env.fake.automationConfigs.has('totem_alarm_once'))
})

test('the backup rings once and only once when HA is silent, across ticks and a restart', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T05:00:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:30Z')
  await env.engine.tick()
  assert.equal(env.rings.length, 0, 'not before 60 s')
  env.clock = at('2026-12-01T07:01:01Z')
  await env.engine.tick()
  assert.equal(env.rings.length, 1)
  assert.match(env.rings[0], /ringer-tone\.wav/)
  assert.deepEqual(env.pushes.map((p) => p.category), ['home.alarm-missed'])
  assert.match(env.pushes[0].title, /missed your 07:00 alarm/)
  assert.ok(env.audits.some((a) => a.action === 'home.alarm.backup' && a.detail.ok === true))
  env.clock = at('2026-12-01T07:02:00Z')
  await env.engine.tick()
  await env.engine.tick()
  assert.equal(env.rings.length, 1, 'a second tick does not ring again')
  // A restart (a new engine on the same mirror) does not ring it again either.
  const again = await setup(t, { clock: '2026-12-01T07:03:00Z', dir: env.folder })
  await again.engine.start()
  await again.engine.tick()
  assert.equal(again.rings.length, 0)
  // Dismissing from Totem stops the backup and tells HA.
  const out = await env.engine.dismiss('daily', { actor: 'owner' })
  assert.equal(out.stoppedBackup, true)
  assert.deepEqual(env.fake.firedEvents.at(-1), { eventType: 'totem_alarm_command', data: { action: 'dismiss', alarm_id: 'daily' } })
  // The next morning is a new ring.
  env.clock = at('2026-12-02T07:01:30Z')
  await env.engine.tick()
  assert.equal(env.rings.length, 2)
})

test('HA’s own record decides: its ringing event, or the ring automation’s last_triggered, never the sunrise ramp’s', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T05:00:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY, sunrise: { minutes: 30, lights: ['light.bedroom_lamp'] } })
  // Day 1: the ringing event.
  env.clock = at('2026-12-01T07:00:03Z')
  env.fake.fireEvent('totem_alarm_ringing', { alarm_id: 'daily', snoozes: 0 })
  await waitFor(() => env.store.rings('daily').haRangAt, { what: 'the ringing event' })
  env.clock = at('2026-12-01T07:05:00Z')
  await env.engine.tick()
  assert.equal(env.rings.length, 0)
  // Day 2: HA rang during a socket drop, so no event reached Totem; last_triggered says it did.
  env.clock = at('2026-12-02T06:59:00Z')
  await haDown(env)
  env.fake.setState(entityOf(env.fake, 'totem_alarm_daily'), undefined, { last_triggered: '2026-12-02T07:00:01.000Z' })
  scriptRan(env, '2026-12-02T07:00:01.100Z')
  env.clock = at('2026-12-02T07:00:40Z')
  await haUp(env)
  env.clock = at('2026-12-02T07:01:30Z')
  await env.engine.tick()
  assert.equal(env.rings.length, 0, 'HA rang while Totem could not hear it')
  // Day 3: the sunrise ramp ran at 06:30, then HA restarted across 07:00 and never rang.
  await haFired(env, 'totem_alarm_daily_sunrise', '2026-12-03T06:30:00.000Z')
  env.clock = at('2026-12-03T06:59:00Z')
  await haDown(env)
  env.clock = at('2026-12-03T07:00:45Z')
  await haUp(env)
  env.clock = at('2026-12-03T07:01:30Z')
  await env.engine.tick()
  assert.equal(env.rings.length, 1, 'the ramp is not a ring')
  // Day 4: across another gap, a last_triggered from yesterday is not today's ring.
  env.ringing = false
  env.clock = at('2026-12-04T06:59:00Z')
  await haDown(env)
  env.clock = at('2026-12-04T07:00:45Z')
  await haUp(env)
  env.clock = at('2026-12-04T07:01:30Z')
  await env.engine.tick()
  assert.equal(env.rings.length, 2)
})

test('while the event stream was up, a one-off whose automation fired with no ringing event is not disarmed: the backup rings it', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:00:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'once', time: '07:00', date: '2026-12-01' })
  await haFired(env, 'totem_alarm_once', '2026-12-01T07:00:01.000Z')
  env.clock = at('2026-12-01T07:00:30Z')
  await env.engine.sync()
  assert.equal(env.store.get('once').enabled, true, 'not taken for a ring')
  env.clock = at('2026-12-01T07:01:30Z')
  await env.engine.tick()
  assert.equal(env.rings.length, 1)
  assert.equal(env.store.get('once').enabled, false, 'disarmed once the backup rang it')
})

test('across a gap, HA’s logbook counts when last_triggered was lost (HA killed before saving it): no second ring', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T05:00:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  await env.engine.set({ id: 'once', time: '07:00', date: '2026-12-01' })
  const logbook = []
  env.fake.onCommand('logbook/get_events', (msg) => logbook.filter((e) => msg.entity_ids.includes(e.entity_id)))
  env.clock = at('2026-12-01T06:59:00Z')
  await haDown(env)
  // HA fired both at 07:00 and was then killed: last_triggered came back empty, the logbook kept it.
  for (const id of ['totem_alarm_daily', 'totem_alarm_once']) {
    logbook.push({ entity_id: entityOf(env.fake, id), domain: 'automation', message: 'triggered by time change', when: at('2026-12-01T07:00:00.4Z') / 1000 })
  }
  logbook.push({ entity_id: 'script.totem_alarm_ring', domain: 'script', message: 'started', when: at('2026-12-01T07:00:00.5Z') / 1000 })
  env.clock = at('2026-12-01T07:00:50Z')
  await haUp(env)
  await env.engine.sync()
  assert.equal(env.store.get('once').enabled, false, 'the one-off is disarmed')
  env.clock = at('2026-12-01T07:01:30Z')
  await env.engine.tick()
  assert.equal(env.rings.length, 0, 'neither is rung a second time')
  // A logbook entry from another time is not this ring.
  logbook.length = 0
  logbook.push({ entity_id: entityOf(env.fake, 'totem_alarm_daily'), domain: 'automation', when: at('2026-12-01T07:00:00Z') / 1000 })
  env.clock = at('2026-12-02T06:59:00Z')
  await haDown(env)
  env.clock = at('2026-12-02T07:00:50Z')
  await haUp(env)
  env.clock = at('2026-12-02T07:01:30Z')
  await env.engine.tick()
  assert.equal(env.rings.length, 1)
})

test('across a gap, an automation that fired but whose ring script never ran is a missed ring', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T05:00:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  scriptRan(env, '2026-11-30T07:00:01.000Z') // yesterday's ring, not today's
  env.clock = at('2026-12-01T06:59:00Z')
  await haDown(env)
  env.fake.setState(entityOf(env.fake, 'totem_alarm_daily'), undefined, { last_triggered: '2026-12-01T07:00:01.000Z' })
  env.clock = at('2026-12-01T07:00:45Z')
  await haUp(env)
  env.clock = at('2026-12-01T07:01:30Z')
  await env.engine.tick()
  assert.equal(env.rings.length, 1)
})

test('a socket gone quiet past a ping counts as a gap: HA’s last_triggered is read', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T05:00:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  await haFired(env, 'totem_alarm_daily', '2026-12-01T07:00:01.000Z')
  scriptRan(env, '2026-12-01T07:00:01.100Z')
  const status = env.client.status
  env.client.status = () => ({ ...status(), stale: true })
  env.clock = at('2026-12-01T07:01:30Z')
  await env.engine.tick()
  env.client.status = status
  assert.equal(env.rings.length, 0, 'the event may have been lost on a dead socket; HA’s record says it rang')
})

test('while the event stream was up, only a ringing event counts: an automation that fired into a broken script is a missed ring', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T05:00:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  // The automation fired (its last_triggered is set) but no totem_alarm_ringing came:
  // the ring script was missing or broken, so nothing sounded.
  await haFired(env, 'totem_alarm_daily', '2026-12-01T07:00:01.000Z')
  env.clock = at('2026-12-01T07:01:30Z')
  await env.engine.tick()
  assert.equal(env.rings.length, 1)
  assert.equal(missed(env).length, 1)
})

test('HA unreachable at the 60 s check: the backup waits up to 3 minutes for HA’s record', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T05:00:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  await haDown(env)
  env.clock = at('2026-12-01T07:01:01Z')
  await env.engine.tick()
  assert.equal(env.rings.length, 0, 'not yet: HA may have rung')
  // Back at 07:02, and it had rung: nothing to do.
  await haUp(env)
  await haFired(env, 'totem_alarm_daily', '2026-12-01T07:00:01.000Z')
  scriptRan(env, '2026-12-01T07:00:01.100Z')
  env.clock = at('2026-12-01T07:02:00Z')
  await env.engine.tick()
  assert.equal(env.rings.length, 0)
  // The next day HA stays down past 07:03: the backup rings.
  await haDown(env)
  env.clock = at('2026-12-02T07:02:30Z')
  await env.engine.tick()
  assert.equal(env.rings.length, 0)
  env.clock = at('2026-12-02T07:03:01Z')
  await env.engine.tick()
  assert.equal(env.rings.length, 1)
})

test('only an edit that changes when an alarm rings re-arms it', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T05:00:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  const armed = env.store.rings('daily').armedAt
  env.clock = at('2026-12-01T07:00:30Z')
  await env.engine.set({ id: 'daily', label: 'Renamed' })
  assert.equal(env.store.rings('daily').armedAt, armed, 'a label edit is not a new arming')
  env.clock = at('2026-12-01T07:01:30Z')
  await env.engine.tick()
  assert.equal(env.rings.length, 1, 'so a ring HA missed before the edit is still backed up')
  await env.engine.set({ id: 'daily', time: '08:00' })
  assert.equal(env.store.rings('daily').armedAt, env.clock)
})

test('an alarm armed after its time today is not a missed ring', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:42:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'early', time: '06:30', days: EVERY_DAY })
  env.clock = at('2026-12-01T06:43:00Z')
  await env.engine.tick()
  assert.equal(env.rings.length, 0)
  assert.equal(env.engine.get('early').nextAt, '2026-12-02T06:30:00.000Z')
})

test('a backup that cannot ring tries three times, then says so once', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T05:00:00Z', ringer: { ringerOk: false } })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  for (const iso of ['07:01:01', '07:01:31', '07:02:01', '07:02:31', '07:03:01']) {
    env.clock = at(`2026-12-01T${iso}Z`)
    await env.engine.tick()
  }
  assert.equal(env.audits.filter((a) => a.action === 'home.alarm.backup').length, 3)
  assert.equal(missed(env).length, 1)
  assert.match(missed(env)[0].body, /could not ring either/)
  assert.equal(env.store.rings('daily').backupRang, undefined, 'never marked rung')
})

test('a snooze or dismiss from HA (voice, its UI) stops a backup ring', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T05:00:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:01:01Z')
  await env.engine.tick()
  assert.equal(env.ringing, true)
  env.fake.fireEvent('totem_alarm_command', { action: 'snooze', alarm_id: 'other' })
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(env.ringing, true, 'another alarm’s command is not this one’s')
  env.fake.fireEvent('totem_alarm_command', { action: 'dismiss' })
  await waitFor(() => env.ringing === false, { what: 'the backup to stop' })
  // A dismissed event naming it does too.
  env.clock = at('2026-12-02T07:01:01Z')
  await env.engine.tick()
  assert.equal(env.ringing, true)
  env.fake.fireEvent('totem_alarm_dismissed', { alarm_id: 'daily', by: 'owner' })
  await waitFor(() => env.ringing === false, { what: 'the backup to stop' })
})

test('the list says an alarm rings: its last ring event within the hour, so a page opened mid-ring knows', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  await env.engine.set({ id: 'other', time: '08:00', days: EVERY_DAY })
  const ringOf = (id) => env.engine.list().alarms.find((a) => a.id === id).ring
  assert.equal(ringOf('daily'), null, 'nothing heard yet')
  env.clock = at('2026-12-01T07:00:02Z')
  env.fake.fireEvent('totem_alarm_ringing', { alarm_id: 'daily', snoozes: 0 })
  await waitFor(() => ringOf('daily') !== null, { what: 'the ringing event' })
  assert.deepEqual(ringOf('daily'), { state: 'ringing', at: '2026-12-01T07:00:02.000Z', snoozes: 0 })
  assert.deepEqual(env.engine.get('daily').ring, ringOf('daily'))
  assert.equal(ringOf('other'), null, 'only the alarm that rang')
  env.clock = at('2026-12-01T07:03:00Z')
  env.fake.fireEvent('totem_alarm_snoozed', { alarm_id: 'daily', snoozes: 1, seconds: 540 })
  await waitFor(() => ringOf('daily')?.state === 'snoozed', { what: 'the snoozed event' })
  assert.deepEqual(ringOf('daily'), { state: 'snoozed', at: '2026-12-01T07:03:00.000Z', snoozes: 1 })
  env.clock = at('2026-12-01T08:03:01Z')
  assert.equal(ringOf('daily'), null, 'past the hour the ring script rings at most')
  env.clock = at('2026-12-01T07:05:00Z')
  await env.engine.dismiss('daily')
  assert.equal(ringOf('daily').state, 'dismissed')
  await env.engine.remove('daily')
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  assert.equal(ringOf('daily'), null, 'a deleted alarm forgets its rings')
})

test('“skip tomorrow’s alarm” from HA skips the next alarm to ring, or the one it names', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T08:00:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'early', time: '06:30', days: EVERY_DAY })
  await env.engine.set({ id: 'late', time: '09:00', days: EVERY_DAY })
  // No alarm named: the next to ring (09:00 today).
  env.fake.fireEvent('totem_alarm_command', { action: 'skip_next' })
  await waitFor(() => env.store.get('late').skipNext === '2026-12-01', { what: 'the skip' })
  assert.equal(env.store.get('early').skipNext, null)
  await waitFor(() => JSON.stringify(env.fake.automationConfigs.get('totem_alarm_late').conditions).includes("!= '2026-12-01'"), { what: 'HA’s automation' })
  // Named: that one.
  env.fake.fireEvent('totem_alarm_command', { action: 'skip_next', alarm_id: 'early' })
  await waitFor(() => env.store.get('early').skipNext === '2026-12-02', { what: 'the named skip' })
  assert.ok(env.audits.some((a) => a.action === 'home.alarm.skip_next' && a.target === 'early'))
})

/** HA's logbook over `entries`, answering both reads the engine makes: by entity, or everything. */
function fakeLogbook(env, entries, { fail = () => false }: { fail?: (msg?: any) => boolean } = {}) {
  const reads = { n: 0 }
  env.fake.onCommand('logbook/get_events', (msg) => {
    reads.n += 1
    if (fail(msg)) throw new Error('recorder busy')
    const from = Date.parse(msg.start_time)
    const to = Date.parse(msg.end_time)
    return entries.filter((e) => e.when * 1000 >= from && e.when * 1000 <= to && (!msg.entity_ids || msg.entity_ids.includes(e.entity_id)))
  })
  return reads
}
// The entries HA 2026.11 writes with the recorder setup Totem Home ships (script kept).
const lb = {
  scriptStarted: (iso) => ({ name: 'Totem alarm ring', message: 'started', domain: 'script', entity_id: 'script.totem_alarm_ring', when: at(iso) / 1000 }),
  scriptOn: (iso) => ({ name: 'Totem alarm ring', state: 'on', entity_id: 'script.totem_alarm_ring', when: at(iso) / 1000 }),
  scriptOff: (iso) => ({ name: 'Totem alarm ring', state: 'off', entity_id: 'script.totem_alarm_ring', when: at(iso) / 1000 }),
  ha: (message, iso) => ({ name: 'Home Assistant', message, domain: 'homeassistant', when: at(iso) / 1000 }),
}

/** A daily 07:00 alarm HA started ringing at 07:00:02 (its script started a second before). */
async function ringingAt7(t, entries) {
  const env = await setup(t, { clock: '2026-12-01T05:00:00Z' })
  entries.push(lb.scriptStarted('2026-12-01T07:00:01Z'), lb.scriptOn('2026-12-01T07:00:01Z'))
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  env.fake.fireEvent('totem_alarm_ringing', { alarm_id: 'daily', snoozes: 0 })
  await waitFor(() => env.store.rings('daily').haRangAt, { what: 'the ring' })
  return env
}

test('HA restarting mid-ring: back with the script off and no dismiss heard, the backup rings it once', async (t) => {
  const logbook = []
  const env = await ringingAt7(t, logbook)
  fakeLogbook(env, logbook)
  // HA restarts cleanly at 07:03: it stops, then the ring script is killed.
  env.clock = at('2026-12-01T07:03:00Z')
  await haDown(env)
  env.fake.setState('script.totem_alarm_ring', 'off')
  logbook.push(lb.ha('stopped', '2026-12-01T07:03:00Z'), lb.scriptOff('2026-12-01T07:03:00.400Z'), lb.ha('started', '2026-12-01T07:03:40Z'))
  env.clock = at('2026-12-01T07:04:00Z')
  await haUp(env)
  await env.engine.tick()
  assert.equal(env.rings.length, 1)
  assert.match(missed(env)[0].title, /stopped: Home Assistant restarted/)
  await env.engine.tick()
  assert.equal(env.rings.length, 1, 'once')
})

test('the order of the script going off and HA stopping or starting decides, for each way HA can go down', async (t) => {
  const cases = [
    // [what happened, the entries after the ring, backup rings]
    ['a clean restart mid-ring', [lb.ha('stopped', '2026-12-01T07:03:00Z'), lb.scriptOff('2026-12-01T07:03:00.300Z'), lb.ha('started', '2026-12-01T07:03:40Z')], 1],
    ['dismissed in HA, then a restart', [lb.scriptOff('2026-12-01T07:02:00Z'), lb.ha('stopped', '2026-12-01T07:03:00Z'), lb.ha('started', '2026-12-01T07:03:40Z')], 0],
    ['HA killed mid-ring', [lb.ha('started', '2026-12-01T07:03:40Z')], 1],
    ['dismissed in HA, then HA killed', [lb.scriptOff('2026-12-01T07:02:00Z'), lb.ha('started', '2026-12-01T07:03:40Z')], 0],
  ] as [string, any[], number][]
  for (const [what, after, owed] of cases) {
    const logbook = []
    const env = await ringingAt7(t, logbook)
    fakeLogbook(env, logbook)
    env.clock = at('2026-12-01T07:01:30Z')
    await haDown(env)
    env.fake.setState('script.totem_alarm_ring', 'off')
    logbook.push(...after)
    env.clock = at('2026-12-01T07:04:00Z')
    await haUp(env)
    await env.engine.tick()
    await env.engine.tick()
    assert.equal(env.rings.length, owed, what)
    const rings = env.store.rings('daily')
    if (owed) assert.equal(rings.restartRung, at('2026-12-01T07:00:02Z'), what)
    else assert.equal(rings.ringEnded, at('2026-12-01T07:00:02Z'), what)
    await env.engine.stop()
  }
})

test('HA still starting when Totem is back: nothing in the logbook yet is asked again, and the ring comes when HA’s start is written', async (t) => {
  const logbook = []
  const env = await ringingAt7(t, logbook)
  fakeLogbook(env, logbook)
  // Killed mid-ring at 07:03; a slow integration holds HA's start back until 07:04:20.
  env.clock = at('2026-12-01T07:03:00Z')
  await haDown(env)
  env.fake.setState('script.totem_alarm_ring', 'off')
  env.fake.coreState = 'STARTING'
  env.clock = at('2026-12-01T07:03:50Z')
  await haUp(env)
  await env.engine.tick()
  await env.engine.tick()
  assert.equal(env.rings.length, 0)
  assert.equal(env.store.rings('daily').ringEnded, undefined, 'not settled on an early read')
  env.fake.coreState = 'RUNNING'
  logbook.push(lb.ha('started', '2026-12-01T07:04:20Z'))
  env.clock = at('2026-12-01T07:04:30Z')
  await env.engine.tick()
  assert.equal(env.rings.length, 1)
})

test('where the recorder keeps nothing of the script, a restart since the ring rings it, and no restart is believed only after RUNNING twice', async (t) => {
  // Only HA's own entries, as with a recorder that excludes the script.
  const env = await setup(t, { clock: '2026-12-01T05:00:00Z' })
  const logbook = []
  fakeLogbook(env, logbook)
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  env.fake.fireEvent('totem_alarm_ringing', { alarm_id: 'daily', snoozes: 0 })
  await waitFor(() => env.store.rings('daily').haRangAt, { what: 'the ring' })
  env.clock = at('2026-12-01T07:03:00Z')
  await haDown(env)
  env.fake.setState('script.totem_alarm_ring', 'off')
  env.fake.coreState = 'STARTING'
  env.clock = at('2026-12-01T07:03:30Z')
  await haUp(env)
  await env.engine.tick()
  env.fake.coreState = 'RUNNING'
  env.clock = at('2026-12-01T07:04:00Z')
  await env.engine.tick()
  assert.equal(env.store.rings('daily').ringEnded, undefined, 'RUNNING once is not enough')
  assert.equal(env.rings.length, 0)
  logbook.push(lb.ha('started', '2026-12-01T07:04:10Z'))
  env.clock = at('2026-12-01T07:04:30Z')
  await env.engine.tick()
  assert.equal(env.rings.length, 1, 'the start, written late, rings it')

  // Next day: only Totem's connection dropped. The owner may have dismissed it in HA, so with
  // HA up and RUNNING on two ticks and no restart, the ring is over.
  env.clock = at('2026-12-02T07:00:02Z')
  env.fake.fireEvent('totem_alarm_ringing', { alarm_id: 'daily', snoozes: 0 })
  await waitFor(() => env.store.rings('daily').haRangAt === at('2026-12-02T07:00:02Z'), { what: 'the ring' })
  env.clock = at('2026-12-02T07:03:00Z')
  await haDown(env)
  env.clock = at('2026-12-02T07:04:00Z')
  await haUp(env)
  await env.engine.tick()
  assert.equal(env.store.rings('daily').ringEnded, undefined)
  env.clock = at('2026-12-02T07:04:30Z')
  await env.engine.tick()
  assert.equal(env.store.rings('daily').ringEnded, at('2026-12-02T07:00:02Z'))
  assert.equal(env.rings.length, 1)
})

test('a mid-ring gap rings nothing when the dismiss was heard', async (t) => {
  const logbook = []
  const env = await ringingAt7(t, logbook)
  fakeLogbook(env, logbook)
  env.clock = at('2026-12-01T07:02:00Z')
  env.fake.fireEvent('totem_alarm_dismissed', { alarm_id: 'daily', by: 'owner' })
  await waitFor(() => env.store.rings('daily').dismissedAt, { what: 'the dismiss' })
  env.clock = at('2026-12-01T07:03:00Z')
  await haDown(env)
  // Even had the recorder missed the script going off.
  env.fake.setState('script.totem_alarm_ring', 'off')
  logbook.push(lb.ha('started', '2026-12-01T07:03:40Z'))
  env.clock = at('2026-12-01T07:04:00Z')
  await haUp(env)
  await env.engine.tick()
  assert.equal(env.rings.length, 0)
})

test('a ring seen to have ended is never revisited, and a failed logbook read is only a retry', async (t) => {
  const logbook = []
  const env = await ringingAt7(t, logbook)
  let failReads = 0
  const reads = fakeLogbook(env, logbook, { fail: () => failReads-- > 0 })
  // Totem loses HA at 07:01; the owner dismisses in HA meanwhile (no event reaches Totem).
  env.clock = at('2026-12-01T07:01:00Z')
  await haDown(env)
  env.fake.setState('script.totem_alarm_ring', 'off')
  logbook.push(lb.scriptOff('2026-12-01T07:02:00Z'))
  env.clock = at('2026-12-01T07:03:00Z')
  await haUp(env)
  failReads = 1
  await env.engine.tick()
  assert.equal(env.rings.length, 0, 'a failed read is not a restart')
  assert.equal(env.store.rings('daily').ringEnded, undefined)
  await env.engine.tick()
  assert.equal(env.store.rings('daily').ringEnded, at('2026-12-01T07:00:02Z'), 'off before any restart: it ended')
  const after = reads.n
  await env.engine.tick()
  await env.engine.tick()
  assert.equal(reads.n, after, 'the logbook is not asked again for the same ring and reconnect')
  // HA restarts at 07:30: the ring that ended at 07:02 is not brought back.
  env.clock = at('2026-12-01T07:29:00Z')
  await haDown(env)
  logbook.push(lb.ha('stopped', '2026-12-01T07:29:30Z'), lb.ha('started', '2026-12-01T07:30:00Z'))
  env.clock = at('2026-12-01T07:31:00Z')
  await haUp(env)
  await env.engine.tick()
  assert.equal(env.rings.length, 0)
})

test('HA restarting during a snooze owes the ring when the snooze ends, timed to the second', async (t) => {
  const logbook = []
  const env = await ringingAt7(t, logbook)
  fakeLogbook(env, logbook)
  // An 8.5-minute snooze: the minutes HA reports round to 9, the seconds do not.
  env.clock = at('2026-12-01T07:01:00Z')
  env.fake.fireEvent('totem_alarm_snoozed', { alarm_id: 'daily', snoozes: 1, minutes: 9, seconds: 510 })
  await waitFor(() => env.store.rings('daily').snoozedUntil, { what: 'the snooze' })
  assert.equal(env.store.rings('daily').snoozedUntil, at('2026-12-01T07:09:30Z'))
  env.clock = at('2026-12-01T07:02:00Z')
  await haDown(env)
  env.fake.setState('script.totem_alarm_ring', 'off')
  logbook.push(lb.ha('stopped', '2026-12-01T07:02:00Z'), lb.scriptOff('2026-12-01T07:02:00.200Z'), lb.ha('started', '2026-12-01T07:02:40Z'))
  env.clock = at('2026-12-01T07:03:00Z')
  await haUp(env)
  await env.engine.tick()
  assert.equal(env.rings.length, 0, 'still inside the snooze')
  env.clock = at('2026-12-01T07:09:35Z')
  await env.engine.tick()
  assert.equal(env.rings.length, 1, 'rung when the snooze ended')
  assert.match(missed(env)[0].title, /during its snooze/)
})

test('a voice skip that replaces another day’s skip, or repeats one, says so', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T20:00:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  await env.engine.set({ id: 'daily', skipNext: '2026-12-04' })
  env.fake.fireEvent('totem_alarm_command', { action: 'skip_next' })
  await waitFor(() => env.store.get('daily').skipNext === '2026-12-02', { what: 'the skip' })
  await waitFor(() => /replaces the skip of 2026-12-04/.test(env.pushes.at(-1)?.body || ''), { what: 'the push naming it' })
  env.fake.fireEvent('totem_alarm_command', { action: 'skip_next' })
  await waitFor(() => /already skipped/.test(env.pushes.at(-1)?.title || ''), { what: 'the repeat' })
  assert.equal(env.store.get('daily').skipNext, '2026-12-02')
})

test('“skip tomorrow’s alarm” by voice skips only a ring due by the end of tomorrow, and says what it did', async (t) => {
  // Friday 2026-12-04 22:00: the weekday alarm's next ring is Monday.
  const env = await setup(t, { clock: '2026-12-04T22:00:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'work', time: '07:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'] })
  env.fake.fireEvent('totem_alarm_command', { action: 'skip_next' })
  await waitFor(() => env.pushes.some((p) => p.category === 'home.alarm-skip'), { what: 'the answer' })
  assert.equal(env.pushes.at(-1).title, 'No alarm tomorrow to skip')
  assert.equal(env.store.get('work').skipNext, null, 'Monday is not skipped from Friday night')
  // An unknown id is refused, not taken as "the next one".
  env.fake.fireEvent('totem_alarm_command', { action: 'skip_next', alarm_id: 'nope' })
  await waitFor(() => env.pushes.filter((p) => p.category === 'home.alarm-skip').length === 2, { what: 'the refusal' })
  assert.equal(env.pushes.at(-1).title, 'No alarm skipped')
  assert.ok(env.audits.some((a) => a.action === 'home.alarm.skip_next' && a.status === 'denied'))
  // Sunday evening: Monday's ring is tomorrow, and is skipped.
  env.clock = at('2026-12-06T21:00:00Z')
  env.fake.fireEvent('totem_alarm_command', { action: 'skip_next' })
  await waitFor(() => env.store.get('work').skipNext === '2026-12-07', { what: 'the skip' })
  await waitFor(() => env.pushes.at(-1).title === 'Skipped your 07:00 alarm', { what: 'the push' })
  assert.match(env.pushes.at(-1).body, /2026-12-07/)
  // A one-off is disarmed rather than skipped.
  await env.engine.set({ id: 'once', time: '06:00', date: '2026-12-07' })
  env.fake.fireEvent('totem_alarm_command', { action: 'skip_next', alarm_id: 'once' })
  await waitFor(() => env.store.get('once').enabled === false, { what: 'the one-off disarmed' })
})

test('a day becoming an away day re-arms the alarms that skip away days', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T05:00:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  const armed = env.store.rings('daily').armedAt
  env.clock = at('2026-12-01T07:30:00Z')
  env.spans = [{ start: '2026-12-01', end: '2026-12-01' }]
  await env.engine.tick()
  assert.equal(env.store.rings('daily').armedAt, env.clock)
  assert.notEqual(armed, env.clock)
  env.clock = at('2026-12-01T08:00:00Z')
  await env.engine.set({ id: 'daily', skipAway: false })
  assert.equal(env.store.rings('daily').armedAt, env.clock, 'skipAway is part of when it rings')
})

test('a sync HA refused is tried again on the next tick while HA is there', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T05:00:00Z' })
  await env.engine.start()
  await env.engine.integrityCheck(env.clock) // the hourly check (which syncs too) is not due again
  const real = env.client.automationConfig.put
  env.client.automationConfig.put = async () => { throw Object.assign(new Error('Home Assistant answered 500'), { status: 502 }) }
  const out = await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  assert.equal(out.synced, false)
  assert.equal(env.engine.list().sync.ok, false)
  env.client.automationConfig.put = real
  await env.engine.tick()
  await waitFor(() => env.engine.list().sync.ok === true, { what: 'the retried sync' })
  assert.ok(env.fake.automationConfigs.has('totem_alarm_daily'))
})

test('ring times are HA’s: Totem in New York, HA in Chicago, rings at 07:00 Chicago', async (t) => {
  const fake = await startFakeHa()
  fake.timeZone = 'America/Chicago'
  t.after(() => fake.close())
  const env = await setup(t, { clock: '2026-12-01T05:00:00Z', fake, tz: 'America/New_York' })
  await env.engine.start()
  const { alarm } = await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  assert.equal(alarm.nextAt, '2026-12-01T13:00:00.000Z', '07:00 CST')
  assert.match(env.engine.list().timeZone.note, /America\/Chicago.*America\/New_York/)
  env.clock = at('2026-12-01T12:01:30Z') // 07:01 in New York: not the ring
  await env.engine.tick()
  assert.equal(env.rings.length, 0)
  env.clock = at('2026-12-01T13:01:30Z')
  await env.engine.tick()
  assert.equal(env.rings.length, 1)
  env.bedtime = '22:00'
  const check = await env.engine.bedtimeCheck(at('2026-12-01T22:00:00Z'), { force: true })
  assert.ok(check.problems.some((p) => /time zone is America\/Chicago/.test(p)))
})

test('the away-days helper is created when missing, written only when it changes, and the backup keeps it', async (t) => {
  const home = defaultHome()
  home.entities = home.entities.filter((e) => e.entity_id !== 'input_text.totem_away_days')
  const fake = await startFakeHa({ home })
  t.after(() => fake.close())
  const creates = []
  const items = []
  fake.onCommand('input_text/list', () => items)
  fake.onCommand('input_text/create', (msg) => {
    items.push({ id: 'totem_away_days', name: msg.name, max: msg.max })
    creates.push(msg)
    fake.addEntity({ entity_id: 'input_text.totem_away_days', state: '', attributes: { friendly_name: msg.name, min: msg.min, max: msg.max, mode: msg.mode } })
    return { id: 'totem_away_days', name: msg.name, max: msg.max }
  })
  const env = await setup(t, { clock: '2026-12-01T08:00:00Z', fake })
  env.spans = [{ start: '2026-12-02', end: '2026-12-03' }, { start: '2027-03-01', end: '2027-03-02' }]
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  assert.equal(creates.length, 1)
  assert.equal(creates[0].max, 255)
  assert.ok(env.audits.some((a) => a.action === 'home.alarm.away_helper' && a.detail.created), 'an admin write, audited')
  const writes = () => fake.calls.filter((c) => c.domain === 'input_text' && c.service === 'set_value')
  assert.equal(writes().length, 1, 'written in the same pass that created it, before any ring could read it')
  assert.deepEqual(writes()[0].data, { entity_id: 'input_text.totem_away_days', value: '2026-12-02,2026-12-03' })
  await env.engine.tick()
  await env.engine.tick()
  assert.equal(writes().length, 1, 'unchanged: not written again')
  assert.equal(env.engine.list().away.value, '2026-12-02,2026-12-03')
  assert.equal(env.engine.nextAlarm().at, '2026-12-04T07:00:00.000Z')
  env.clock = at('2026-12-02T07:01:30Z')
  await env.engine.tick()
  assert.equal(env.rings.length, 0, 'HA rightly stayed quiet on an away day')
  env.spans = []
  await env.engine.tick()
  assert.equal(writes().length, 2)
  assert.equal(writes()[1].data.value, '')
})

test('an away-days helper too small and defined in YAML is reported, not guessed at', async (t) => {
  const env = await setup(t)
  env.fake.setState('input_text.totem_away_days', '', { max: 100 })
  env.fake.onCommand('input_text/list', () => [])
  await env.engine.start()
  await waitFor(() => env.engine.list().away, { what: 'the away report' })
  assert.match(env.engine.list().away.reason, /YAML/)
})

test('skip-next skips only the coming ring, in HA’s automation, and clears itself after', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T08:00:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  const { alarm } = await env.engine.skipNext('daily', { skip: true })
  assert.equal(alarm.skipNext, '2026-12-02')
  assert.equal(alarm.nextAt, '2026-12-03T07:00:00.000Z')
  assert.match(JSON.stringify(env.fake.automationConfigs.get('totem_alarm_daily').conditions), /!= '2026-12-02'/)
  env.clock = at('2026-12-02T07:01:30Z')
  await env.engine.tick()
  assert.equal(env.rings.length, 0, 'a skipped ring is not a missed one')
  env.clock = at('2026-12-03T00:00:30Z')
  await env.engine.tick()
  assert.equal(env.store.get('daily').skipNext, null)
})

test('hourly, the next alarm’s automation is checked: switched off in HA, it is put back and the owner told', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T10:00:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  assert.deepEqual(await env.engine.integrityCheck(env.clock), { ok: true })
  env.fake.setState(entityOf(env.fake, 'totem_alarm_daily'), 'off')
  await waitFor(async () => (await env.service.listAutomations()).find((a) => a.id === 'totem_alarm_daily')?.enabled === false, { what: 'off' })
  assert.equal(await env.engine.integrityCheck(env.clock + 10 * 60_000), null, 'once an hour')
  const out = await env.engine.integrityCheck(env.clock + 61 * 60_000)
  assert.equal(out.repaired, 'daily')
  await waitFor(async () => (await env.service.listAutomations()).find((a) => a.id === 'totem_alarm_daily')?.enabled === true, { what: 'back on' })
  assert.match(env.pushes.at(-1).title, /was switched off/)
  assert.ok(env.audits.some((a) => a.action === 'home.alarm.repair'))
})

test('the ring script missing in HA is put back hourly and the owner told; a failed repair says so', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T10:00:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.fake.scriptConfigs.delete(RING_SCRIPT_ID)
  env.fake.removeEntity(`script.${RING_SCRIPT_ID}`)
  const out = await env.engine.integrityCheck(env.clock)
  assert.equal(out.restored, true)
  assert.ok(env.fake.scriptConfigs.has(RING_SCRIPT_ID), 'reinstalled')
  assert.match(env.pushes.at(-1).title, /ring script was missing/)
  assert.match(env.pushes.at(-1).body, /put it back/)
  // HA refuses the write: the owner is told it could not be restored.
  env.fake.scriptConfigs.delete(RING_SCRIPT_ID)
  env.fake.removeEntity(`script.${RING_SCRIPT_ID}`)
  const realPut = env.client.rest
  // HA answers the write but the script does not come back (it failed to load): the sync
  // "succeeds", and only looking again shows it is still missing.
  env.client.rest = async (method, path, opts) => (method === 'POST' && path.includes('/config/script/') ? { result: 'ok' } : realPut(method, path, opts))
  const failed = await env.engine.integrityCheck(env.clock + 61 * 60_000)
  env.client.rest = realPut
  assert.equal(failed.restored, false)
  assert.match(env.pushes.at(-1).body, /could not put it back/)
  // The bedtime check names it too.
  env.fake.scriptConfigs.delete(RING_SCRIPT_ID)
  const check = await env.engine.bedtimeCheck(at('2026-12-01T22:00:00Z'), { force: true })
  assert.ok(check.problems.some((p) => /ring script is missing/.test(p)))
})

test('a real backup ring takes over from a test ring still playing, at full volume', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T05:00:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  await env.engine.testBackup({ actor: 'owner' })
  assert.equal(env.ringing, true)
  env.clock = at('2026-12-01T07:01:30Z')
  await env.engine.tick()
  assert.equal(env.stops, 1, 'the test ring was stopped first')
  assert.equal(env.rings.length, 2)
})

test('the bedtime check warns only when something is wrong, includes the backup, and never in quiet hours', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T21:00:00Z' })
  env.bedtime = '22:00'
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  const announces = () => env.fake.calls.filter((c) => c.domain === 'assist_satellite' && c.service === 'announce')
  env.clock = at('2026-12-01T22:00:30Z')
  await env.engine.tick()
  assert.deepEqual(env.pushes, [], 'all well: nothing said')
  assert.equal(announces().length, 0)
  // Muted speaker the next night: said out loud and pushed, once.
  env.fake.setState('media_player.voice_pe', undefined, { is_volume_muted: true })
  await waitFor(async () => (await env.service.snapshot()).health.speaker.ok === false, { what: 'the muted speaker' })
  env.clock = at('2026-12-02T22:00:30Z')
  await env.engine.tick()
  assert.deepEqual(env.pushes.map((p) => p.category), ['home.bedtime'])
  assert.match(env.pushes[0].body, /muted/)
  assert.equal(env.pushes[0].dedupeKey, 'home-bedtime:2026-12-02')
  assert.equal(announces().length, 1)
  assert.match(announces()[0].data.message, /07:00 alarm may not ring/)
  await env.engine.tick()
  assert.equal(env.pushes.length, 1, 'once a night')
  assert.equal(env.store.meta().lastBedtime, '2026-12-02', 'kept across a restart')
  env.fake.setState('media_player.voice_pe', undefined, { is_volume_muted: false })
  await waitFor(async () => (await env.service.snapshot()).health.speaker.ok, { what: 'unmuted' })
  // The backup: unreachable, or its tone not fetchable, or not set up at all.
  env.satelliteOk = false
  assert.ok((await env.engine.bedtimeCheck(env.clock, { force: true })).problems.some((p) => /cannot reach the satellite/.test(p)))
  env.satelliteOk = true
  env.probeOk = false
  assert.ok((await env.engine.bedtimeCheck(env.clock, { force: true })).problems.some((p) => /tone cannot be fetched/.test(p)))
  env.ringerSet = false
  assert.ok((await env.engine.bedtimeCheck(env.clock, { force: true })).problems.some((p) => /backup ringer is not set up/.test(p)))
  // In quiet hours: logged, not said or pushed.
  env.quiet = true
  const pushed = env.pushes.length
  const quiet = await env.engine.bedtimeCheck(env.clock, { force: true })
  assert.equal(quiet.quiet, true)
  assert.equal(env.pushes.length, pushed)
  // No alarm armed for the morning: no check at all.
  env.quiet = false
  await env.engine.set({ id: 'daily', enabled: false })
  assert.equal((await env.engine.bedtimeCheck(env.clock, { force: true })).checked, false)
})

test('a test backup ring rings briefly and is refused while the backup is not set up', async (t) => {
  const env = await setup(t)
  const out = await env.engine.testBackup({ actor: 'owner' })
  assert.equal(out.ok, true)
  assert.equal(env.rings.length, 1)
  env.ringing = false
  env.ringerSet = false
  await assert.rejects(env.engine.testBackup(), /not set up/)
})

test('agents reach alarms only through list/set/delete with a spec; the generic paths still refuse the machinery', async (t) => {
  const env = await setup(t)
  await env.engine.start()
  const tools = createHomeMcpTools({ service: env.service, alarms: env.engine })
  const made = await tools.totem_home_set_alarm({ alarm: { time: '06:45', days: ['mon'], label: 'Gym' } }, { actor: 'agent', channel: 'mcp' })
  assert.equal(made.created, true)
  const { alarms } = await tools.totem_home_list_alarms()
  assert.deepEqual(alarms.map((a) => a.label), ['Gym'])
  await assert.rejects(tools.totem_home_set_alarm({ alarm: { time: '06:45', days: ['mon'], actions: [{ action: 'homeassistant.restart' }] } }), /no field "actions"/)
  // The generic tools keep refusing the alarm's automation, the ring script and the away-days helper.
  await assert.rejects(tools.totem_home_save_automation({ id: `totem_alarm_${made.alarm.id}`, config: { alias: 'x', triggers: [{ trigger: 'time', at: '01:00:00' }], actions: [] } }), /alarm/)
  await assert.rejects(tools.totem_home_call_service({ domain: 'script', service: 'turn_on', target: { entity_id: 'script.totem_alarm_ring' } }), /ring script/)
  await assert.rejects(tools.totem_home_call_service({ domain: 'input_text', service: 'set_value', target: { entity_id: 'input_text.totem_away_days' }, data: { value: '' } }), /Totem's own helper/)
  const removed = await tools.totem_home_delete_alarm({ id: made.alarm.id }, { actor: 'agent', channel: 'mcp' })
  assert.equal(removed.ok, true)
  assert.deepEqual(env.audits.filter((a) => a.action.startsWith('home.alarm')).map((a) => a.action), ['home.alarm.set', 'home.alarm.set', 'home.alarm.delete'])
})

// ---- ending a ring when its alarm goes away ----------------------------------------
// HA's ring script keeps its own state: once a run has started, deleting the alarm's
// automation does not reach it, and it wakes from a snooze to ring again. `ringRun` stands
// in for one run as compile.ts writes it: it ends only on a dismiss naming its alarm (or
// naming none while it is the only run), then fires `totem_alarm_dismissed`, and it hears
// nothing for its first `deaf` dismisses (its sound still starting).

function ringRun(env, id, { deaf = 0, snoozed = false } = {}) {
  const run = { id, over: false, deaf, unhook: null }
  const runs = () => Number(env.fake.states.get('script.totem_alarm_ring').attributes.current) || 0
  env.fake.setState('script.totem_alarm_ring', 'on', { current: runs() + 1, last_triggered: new Date(env.clock).toISOString() })
  run.unhook = env.fake.onFired((type, data) => {
    if (run.over || type !== 'totem_alarm_command' || data.action !== 'dismiss') return
    if (!(data.alarm_id === id || ((data.alarm_id ?? '') === '' && (!snoozed || runs() <= 1 || data.all === true)))) return
    if (run.deaf > 0) { run.deaf -= 1; return }
    run.over = true
    run.unhook()
    env.fake.setState('script.totem_alarm_ring', runs() > 1 ? 'on' : 'off', { current: runs() - 1 })
    env.fake.fireEvent('totem_alarm_dismissed', { alarm_id: id, by: 'owner', snoozes: 0 })
  })
  env.fake.fireEvent('totem_alarm_ringing', { alarm_id: id, snoozes: 0 })
  return run
}
const requestIndex = (env, method, path) => env.fake.requests.findIndex((r) => r.method === method && r.path === path)
const liveState = (env, id) => env.engine.list().alarms.find((a) => a.id === id)?.ring?.state
const dismissesFor = (env, id) => env.fake.firedEvents.filter((e) => e.eventType === 'totem_alarm_command' && e.data.alarm_id === id).length

test('deleting a snoozed alarm dismisses its ring in HA first, so nothing rings when the snooze ends', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:58:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'wake_0700_ab12', time: '07:00', date: '2026-12-01' })
  env.clock = at('2026-12-01T07:00:01Z')
  const run = ringRun(env, 'wake_0700_ab12', { snoozed: true })
  await waitFor(() => liveState(env, 'wake_0700_ab12') === 'ringing', { what: 'the ringing event' })
  env.clock = at('2026-12-01T07:01:00Z')
  env.fake.fireEvent('totem_alarm_snoozed', { alarm_id: 'wake_0700_ab12', snoozes: 1, seconds: 540 })
  await waitFor(() => liveState(env, 'wake_0700_ab12') === 'snoozed', { what: 'the snooze' })
  // A one-off that rang is disarmed and its automation leaves HA at once: removing
  // automations was never what could stop the run.
  await waitFor(() => !env.fake.automationConfigs.has('totem_alarm_wake_0700_ab12'), { what: 'the disarm' })

  const out = await env.engine.remove('wake_0700_ab12', { actor: 'agent', channel: 'mcp' })
  assert.equal(out.ringDismissed, true)
  assert.equal(out.synced, true)
  assert.equal(env.store.get('wake_0700_ab12'), null)
  assert.equal(run.over, true)
  assert.deepEqual(env.fake.firedEvents.at(-1).data, { action: 'dismiss', alarm_id: 'wake_0700_ab12', quiet: true }, 'quiet: no morning routine for a deleted alarm')
  assert.deepEqual(env.audits.find((a) => a.action === 'home.alarm.delete').detail.endedRing, { dismissed: true, confirmed: true, stoppedBackup: false })

  env.clock = at('2026-12-01T07:10:30Z')
  await env.engine.tick()
  assert.equal(env.rings.length, 0, 'the backup has nothing to make up after the snooze')
})

test('deleting a ringing alarm dismisses it at once, repeating until HA hears it; one HA refuses is kept', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  // Its sound is still starting: the first two dismisses reach no listener.
  const run = ringRun(env, 'daily', { deaf: 2 })
  await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the ringing event' })

  const rest = env.client.rest
  env.client.rest = (method, path, opts) => (path.startsWith('/api/events/') ? Promise.reject(new Error('HA said no')) : rest(method, path, opts))
  await assert.rejects(env.engine.remove('daily'), (e: any) => e.status === 502 && /did not take the dismiss/.test(e.message))
  assert.ok(env.store.get('daily'), 'not deleted')
  assert.ok(env.fake.automationConfigs.has('totem_alarm_daily'))
  env.client.rest = rest

  const out = await env.engine.remove('daily')
  assert.equal(out.ringDismissed, true)
  assert.equal(run.over, true)
  assert.equal(dismissesFor(env, 'daily'), 3, 'sent again until the run heard it')
  const dismissed = requestIndex(env, 'POST', '/api/events/totem_alarm_command')
  const deleted = requestIndex(env, 'DELETE', '/api/config/automation/config/totem_alarm_daily')
  assert.ok(dismissed >= 0 && deleted > dismissed, 'the dismiss reached HA before the automation was deleted')
})

test('a delete HA never confirms while the ring script runs is refused; one that ended on its own goes ahead', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z', engine: { dismissConfirmMs: 200 } })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  const run = ringRun(env, 'daily', { deaf: Infinity })
  await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the ringing event' })
  await assert.rejects(env.engine.remove('daily'), (e: any) => e.status === 502 && /not confirmed/.test(e.message))
  assert.ok(env.store.get('daily'))
  assert.ok(dismissesFor(env, 'daily') > 1)
  // A ring script whose state cannot be read is not taken for idle.
  const rest = env.client.rest
  env.client.rest = (method, path, opts) => (method === 'GET' && path === '/api/states/script.totem_alarm_ring' ? Promise.reject(new Error('HA busy')) : rest(method, path, opts))
  await assert.rejects(env.engine.remove('daily'), (e: any) => e.status === 502 && /not confirmed/.test(e.message))
  assert.ok(env.store.get('daily'))
  env.client.rest = rest
  // The run ended some other way (its hour ran out) without Totem hearing it.
  run.unhook()
  env.fake.setState('script.totem_alarm_ring', 'off', { current: 0 })
  await waitFor(async () => Number((await env.client.rest('GET', '/api/states/script.totem_alarm_ring')).attributes.current) === 0)
  const out = await env.engine.remove('daily')
  assert.equal(out.ok, true)
  assert.equal(env.store.get('daily'), null)
})

test('turning off a ringing or snoozed alarm ends its ring; other edits and quiet alarms send nothing', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  await env.engine.set({ id: 'other', time: '08:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  const run = ringRun(env, 'daily', { snoozed: true })
  await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the ringing event' })
  env.fake.fireEvent('totem_alarm_snoozed', { alarm_id: 'daily', snoozes: 1, seconds: 540 })
  await waitFor(() => liveState(env, 'daily') === 'snoozed', { what: 'the snooze' })
  const commands = () => env.fake.firedEvents.filter((e) => e.eventType === 'totem_alarm_command').length

  await env.engine.set({ id: 'daily', label: 'Up' })
  await env.engine.set({ id: 'other', enabled: false })
  assert.equal(commands(), 0, 'a new label, or another alarm turned off, leaves the snooze alone')
  await env.engine.set({ id: 'daily', enabled: false })
  assert.equal(run.over, true)
  assert.equal(commands(), 1)
  assert.equal(env.store.get('daily').enabled, false)
})

test('a turn-off racing a delete does not bring the deleted alarm back', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  ringRun(env, 'daily', { deaf: 3 })
  await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the ringing event' })
  const off = env.engine.set({ id: 'daily', enabled: false })
  const gone = env.engine.remove('daily')
  const [offOut, goneOut] = await Promise.allSettled([off, gone])
  assert.equal(goneOut.status, 'fulfilled')
  // Whichever resumes first, the delete wins: a turn-off resuming after it is refused.
  if (offOut.status === 'rejected') assert.equal((offOut as any).reason.code, 'changed')
  assert.equal(env.store.get('daily'), null)
  // And the other order, forced: the delete lands while the turn-off waits.
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-02T07:00:02Z')
  const run = ringRun(env, 'daily', { deaf: Infinity })
  await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the second ring' })
  const late = env.engine.set({ id: 'daily', enabled: false })
  await waitFor(() => dismissesFor(env, 'daily') > 0)
  env.store.remove('daily')
  run.unhook()
  env.fake.setState('script.totem_alarm_ring', 'off', { current: 0 })
  env.fake.fireEvent('totem_alarm_dismissed', { alarm_id: 'daily', by: 'owner', snoozes: 0 })
  await assert.rejects(late, (e: any) => e.code === 'changed')
  assert.equal(env.store.get('daily'), null)
})

test('Totem restarted mid-snooze: a delete still dismisses while the ring script runs, and refuses when HA will not take it', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  await env.engine.set({ id: 'other', time: '08:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  const run = ringRun(env, 'daily', { snoozed: true })
  env.fake.fireEvent('totem_alarm_snoozed', { alarm_id: 'daily', snoozes: 1, seconds: 540 })
  await waitFor(() => liveState(env, 'daily') === 'snoozed', { what: 'the snooze' })

  const again = await setup(t, { clock: '2026-12-01T07:02:00Z', dir: env.folder, fake: env.fake })
  await again.engine.start()
  const rest = again.client.rest
  again.client.rest = (method, path, opts) => (path.startsWith('/api/events/') ? Promise.reject(new Error('HA said no')) : rest(method, path, opts))
  await assert.rejects(again.engine.remove('other'), (e: any) => e.status === 502, 'a run it cannot dismiss could be this alarm’s')
  assert.ok(again.store.get('other'))
  again.client.rest = rest

  const out = await again.engine.remove('daily')
  assert.equal(out.ringDismissed, true)
  assert.equal(run.over, true)
})

test('a ring whose alarm is gone is stopped by its id; nothing ringing is still a 404', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  await assert.rejects(env.engine.dismiss('wake_0930_2wk3'), /No alarm/)
  await assert.rejects(env.engine.snooze('wake_0930_2wk3'), /No alarm/)
  // An alarm deleted by an older Totem keeps ringing: HA's events name an id Totem lacks.
  const stray = ringRun(env, 'wake_0930_2wk3')
  await waitFor(() => env.engine.list().orphans.some((o) => o.id === 'wake_0930_2wk3'), { what: 'the stray ring' })
  await assert.rejects(env.engine.snooze('wake_0930_2wk3'), /No alarm/, 'a snooze is only for an alarm Totem has')
  await assert.rejects(env.engine.dismiss('../../x'), /No alarm/, 'only an alarm id is sent')
  const byId = await env.engine.dismiss('wake_0930_2wk3', { actor: 'agent', channel: 'mcp' })
  assert.deepEqual(byId, { ok: true, id: 'wake_0930_2wk3', action: 'dismiss', sentToHa: true, stoppedBackup: false, deleted: true, heard: true })
  assert.equal(stray.over, true)
  await waitFor(() => env.engine.list().orphans.length === 0, { what: 'the stray dismissed' })
  await assert.rejects(env.engine.dismiss('wake_0930_2wk3'), /No alarm/, 'once over, gone')
})

test('dismissing every ring names each one heard, then sends one unnamed dismiss, and says which HA did not confirm', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z', engine: { dismissConfirmMs: 200 } })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  const own = ringRun(env, 'daily', { snoozed: true })
  const lost = ringRun(env, 'wake_0600_zz99', { snoozed: true, deaf: Infinity })
  env.fake.fireEvent('totem_alarm_snoozed', { alarm_id: 'daily', snoozes: 1, seconds: 540 })
  env.fake.fireEvent('totem_alarm_snoozed', { alarm_id: 'wake_0600_zz99', snoozes: 1, seconds: 540 })
  await waitFor(() => liveState(env, 'daily') === 'snoozed' && env.engine.list().orphans.some((o) => o.state === 'snoozed'), { what: 'both snoozes' })
  const tools = createHomeMcpTools({ service: env.service, alarms: env.engine })
  await assert.rejects(tools.totem_home_dismiss_alarm({ id: '' }), /alarm id/, 'an empty id is not "all"')
  const all = await tools.totem_home_dismiss_alarm({}, { actor: 'agent', channel: 'mcp' })
  assert.equal(own.over, true)
  assert.equal(lost.over, false)
  assert.deepEqual([all.ok, all.dismissed, all.unconfirmed], [false, ['daily'], ['wake_0600_zz99']])
  assert.deepEqual(env.fake.firedEvents.filter((e) => e.eventType === 'totem_alarm_command').at(-1).data, { action: 'dismiss', all: true, quiet: true })
  assert.equal(env.audits.at(-1).action, 'home.alarm.dismiss_all')
  assert.deepEqual(env.engine.list().orphans.map((o) => o.id), ['wake_0600_zz99'], 'still listed until it ends')
})

test('a turn-off HA will not dismiss is refused; with HA out of reach a delete goes ahead and dismisses on reconnect', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  const run = ringRun(env, 'daily', { deaf: 1 })
  await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the ringing event' })
  const rest = env.client.rest
  env.client.rest = (method, path, opts) => (path.startsWith('/api/events/') ? Promise.reject(new Error('HA said no')) : rest(method, path, opts))
  await assert.rejects(env.engine.set({ id: 'daily', enabled: false }), (e: any) => e.status === 502)
  assert.equal(env.store.get('daily').enabled, true)
  env.client.rest = rest

  await haDown(env)
  const out = await env.engine.remove('daily')
  assert.equal(out.ok, true)
  assert.equal(env.store.get('daily'), null)
  assert.equal(dismissesFor(env, 'daily'), 0)
  await haUp(env)
  // Back while its sound restarts: the first dismiss reaches no listener, so it is repeated.
  await waitFor(() => run.over, { what: 'the dismiss on reconnect' })
  assert.equal(dismissesFor(env, 'daily'), 2)
  await env.engine.tick()
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(dismissesFor(env, 'daily'), 2, 'confirmed: nothing more is owed')
})

test('a ring record left stale (its run ended unheard) delays nothing: the wait stops once the ring script is idle', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z', engine: { dismissConfirmMs: 5_000 } })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  env.fake.fireEvent('totem_alarm_ringing', { alarm_id: 'daily', snoozes: 0 })
  await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the ringing event' })
  const started = Date.now()
  const out = await env.engine.remove('daily')
  assert.equal(out.ok, true)
  assert.ok(Date.now() - started < 4_000, 'not held for the whole confirm window')
  assert.equal(env.store.get('daily'), null)
})

test('an alarm turned back on is owed no dismiss from when HA was away', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  ringRun(env, 'daily', { snoozed: true })
  await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the ringing event' })
  await haDown(env)
  await env.engine.set({ id: 'daily', enabled: false })
  await env.engine.set({ id: 'daily', enabled: true })
  await haUp(env)
  await env.engine.tick()
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(dismissesFor(env, 'daily'), 0)
})

test('a ring script HA reports unavailable is not idle: the dismiss is repeated until heard', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  const run = ringRun(env, 'daily', { deaf: 1 })
  await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the ringing event' })
  env.fake.setState('script.totem_alarm_ring', 'unavailable', { current: undefined })
  const out = await env.engine.remove('daily')
  assert.equal(out.ringDismissed, true)
  assert.equal(run.over, true)
  assert.equal(dismissesFor(env, 'daily'), 2)
})

test('a dismiss owed while HA was away stops as soon as the alarm is turned back on, even mid-send', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  ringRun(env, 'daily', { snoozed: true, deaf: Infinity })
  await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the ringing event' })
  await haDown(env)
  await env.engine.set({ id: 'daily', enabled: false })
  await haUp(env)
  await waitFor(() => dismissesFor(env, 'daily') > 1, { what: 'the owed dismiss repeating' })
  await env.engine.set({ id: 'daily', enabled: true })
  await new Promise((r) => setTimeout(r, 100))
  const sent = dismissesFor(env, 'daily')
  await new Promise((r) => setTimeout(r, 200))
  await env.engine.tick()
  assert.equal(dismissesFor(env, 'daily'), sent, 'its next ring is real: nothing more is sent')
})

test('a turn-off refused for a change made while it waited leaves no dismiss owed', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z', engine: { dismissConfirmMs: 400 } })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  ringRun(env, 'daily', { deaf: Infinity })
  await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the ringing event' })
  const refused = assert.rejects(env.engine.set({ id: 'daily', enabled: false }), (e: any) => e.code === 'changed')
  await waitFor(() => dismissesFor(env, 'daily') > 0)
  env.store.put({ ...env.store.get('daily'), label: 'Changed' })
  await haDown(env)
  await refused
  const sent = dismissesFor(env, 'daily')
  await haUp(env)
  await env.engine.tick()
  await new Promise((r) => setTimeout(r, 200))
  assert.equal(dismissesFor(env, 'daily'), sent)
  assert.equal(env.store.get('daily').enabled, true)
})

test('dismissing every ring with HA out of reach does not try each alarm in turn', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z' })
  await env.engine.start()
  for (const id of ['a1', 'a2', 'a3']) await env.engine.set({ id, time: '07:00', days: EVERY_DAY })
  await haDown(env)
  let posts = 0
  const rest = env.client.rest
  env.client.rest = (method, path, opts) => { if (method === 'POST' && path.startsWith('/api/events/')) posts += 1; return rest(method, path, opts) }
  await assert.rejects(env.engine.dismissAll(), (e: any) => e.status === 502)
  assert.equal(posts, 1, 'only the unnamed dismiss is tried')
})

test('two deletes racing: the one that finds the alarm gone still owes its dismiss', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z', engine: { dismissConfirmMs: 400 } })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  // The first delete starts before the ring; its read of the ring script ("idle") comes back late.
  let release = () => {}
  const gate = new Promise<void>((r) => { release = r })
  let held = false
  const rest = env.client.rest
  env.client.rest = async (method, path, opts) => {
    const answer = await rest(method, path, opts)
    if (!held && method === 'GET' && path === '/api/states/script.totem_alarm_ring') { held = true; await gate }
    return answer
  }
  const first = env.engine.remove('daily')
  await waitFor(() => held, { what: 'the first delete reading the ring script' })
  env.clock = at('2026-12-01T07:00:02Z')
  const run = ringRun(env, 'daily', { deaf: Infinity })
  await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the ringing event' })
  const second = env.engine.remove('daily')
  await waitFor(() => dismissesFor(env, 'daily') > 0)
  await haDown(env)
  release()
  assert.equal((await first).ok, true)
  assert.equal((await second).ok, true)
  assert.equal(env.store.get('daily'), null)
  run.deaf = 0
  await haUp(env)
  await waitFor(() => run.over, { what: 'the dismiss the second delete owed' })
})

test('a dismiss owed again while an older one is still being sent is sent at once on reconnect', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z', engine: { dismissConfirmMs: 10_000, dismissResendMs: 3_000 } })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  const run = ringRun(env, 'daily', { deaf: Infinity })
  await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the ringing event' })
  await haDown(env)
  await env.engine.set({ id: 'daily', enabled: false })
  await haUp(env)
  await waitFor(() => dismissesFor(env, 'daily') === 1, { what: 'the owed dismiss, unheard' })
  // It rings again; HA drops; the alarm is deleted, owing a new dismiss while the old drain sleeps.
  env.fake.fireEvent('totem_alarm_ringing', { alarm_id: 'daily', snoozes: 0 })
  await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the second ringing event' })
  await haDown(env)
  await env.engine.remove('daily')
  run.deaf = 0
  await haUp(env)
  await waitFor(() => run.over, { what: 'the new dismiss', timeoutMs: 1_500 })
})

test('HA dropping while a delete waits for its dismiss: the delete goes ahead and the dismiss is owed until HA confirms it', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z', engine: { dismissConfirmMs: 400 } })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  const run = ringRun(env, 'daily', { deaf: Infinity })
  await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the ringing event' })
  const gone = env.engine.remove('daily')
  await waitFor(() => dismissesFor(env, 'daily') > 0)
  await haDown(env)
  const out = await gone
  assert.equal(out.ok, true)
  assert.equal(env.store.get('daily'), null)
  assert.deepEqual(env.audits.find((a) => a.action === 'home.alarm.delete').detail.endedRing, { dismissed: false, pending: true, stoppedBackup: false })
  run.deaf = 0
  await haUp(env)
  await waitFor(() => run.over, { what: 'the owed dismiss' })
})

test('dismissing every ring after a restart still confirms a ring Totem heard before it', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z', engine: { dismissConfirmMs: 200 } })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  const run = ringRun(env, 'daily', { snoozed: true, deaf: Infinity })
  await waitFor(() => env.store.rings('daily').haRangAt, { what: 'the ring on disk' })
  const again = await setup(t, { clock: '2026-12-01T07:02:00Z', dir: env.folder, fake: env.fake, engine: { dismissConfirmMs: 200 } })
  await again.engine.start()
  const all = await again.engine.dismissAll()
  assert.deepEqual([all.ok, all.unconfirmed], [false, ['daily']], 'not heard over: said so, not ok')
  run.deaf = 0
  const retry = await again.engine.dismissAll()
  assert.deepEqual([retry.ok, retry.dismissed], [true, ['daily']])
  assert.equal(run.over, true)
})

// ---- the owner's voice: stop what rings, cancel alarms -----------------------------------

const firedCommands = (env) => env.fake.firedEvents.filter((e) => e.eventType === 'totem_alarm_command').map((e) => e.data)
const VOICE_TURN = { satellite: 'assist_satellite.voice_pe', signal: new AbortController().signal, began: () => {} }

test('a spoken stop repeats until HA confirms, runs the morning routine, and reads a stale ring as silence', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z', engine: { dismissConfirmMs: 300 } })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  assert.deepEqual(await env.engine.ringing(), { sounding: [], snoozed: [], ended: [], backup: false, unknown: false, unsure: false, active: false })
  assert.equal((await env.engine.stopRinging()).none, true)
  assert.equal(firedCommands(env).length, 0)
  env.clock = at('2026-12-01T07:00:02Z')
  const run = ringRun(env, 'daily', { deaf: 2 })
  await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the ring' })
  assert.deepEqual((await env.engine.ringing()).sounding, ['daily'])
  const out = await env.engine.stopRinging({}, { actor: 'agent', channel: 'voice' })
  assert.deepEqual([out.ok, out.stopped, run.over], [true, ['daily'], true])
  assert.deepEqual(firedCommands(env), Array(3).fill({ action: 'dismiss', alarm_id: 'daily', repeat: true }), 'not quiet: he is getting up')
  assert.equal(env.audits.at(-1).action, 'home.alarm.dismiss')
  assert.equal((await env.engine.ringing()).active, false)
  // A run that never hears it is not called stopped.
  env.clock = at('2026-12-02T07:00:02Z')
  ringRun(env, 'daily', { deaf: Infinity })
  await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the second ring' })
  assert.deepEqual((await env.engine.stopRinging()).unconfirmed, ['daily'])
  const sent = firedCommands(env).length
  await new Promise((r) => setTimeout(r, 200))
  assert.equal(firedCommands(env).length, sent, 'its last echo starts no new round')
  // The run ended unheard (HA restarted): its record no longer counts as an alarm going off.
  env.fake.setState('script.totem_alarm_ring', 'off', { current: 0 })
  assert.equal((await env.engine.ringing()).active, false)
})

test('a stop that names an alarm ends that ring and no other, the backup included', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:54:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'early', time: '06:55', days: EVERY_DAY })
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  const asleep = ringRun(env, 'early', { snoozed: true })
  env.fake.fireEvent('totem_alarm_snoozed', { alarm_id: 'early', snoozes: 1, seconds: 540 })
  const loud = ringRun(env, 'daily')
  env.fake.fireEvent('totem_alarm_ringing', { alarm_id: 'daily' })
  await waitFor(() => liveState(env, 'early') === 'snoozed' && liveState(env, 'daily') === 'ringing', { what: 'both rings' })
  env.ringing = true
  const out = await env.engine.stopRinging({ snoozed: true, ids: ['early'] })
  assert.deepEqual([out.ok, out.stopped, out.stoppedBackup, asleep.over, loud.over, env.ringing], [true, ['early'], false, true, false, true])
  assert.equal((await env.engine.stopRinging({ snoozed: true, ids: ['early'] })).none, true)
  assert.equal(loud.over, false)
})

test('a stop leaves a snoozed alarm asleep unless asked, ends a backup ring, and a ring Totem never heard', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  const asleep = ringRun(env, 'daily', { snoozed: true })
  env.fake.fireEvent('totem_alarm_snoozed', { alarm_id: 'daily', snoozes: 1, seconds: 540 })
  await waitFor(() => liveState(env, 'daily') === 'snoozed', { what: 'the snooze' })
  const going = await env.engine.ringing()
  assert.deepEqual([going.active, going.snoozed], [false, ['daily']])
  assert.equal((await env.engine.stopRinging()).none, true)
  assert.equal(asleep.over, false)
  assert.equal((await env.engine.stopRinging({ snoozed: true })).ok, true)
  assert.equal(asleep.over, true)
  env.ringing = true
  assert.equal((await env.engine.ringing()).active, true)
  assert.equal((await env.engine.stopRinging()).stoppedBackup, true)
  assert.equal(env.ringing, false)
  // A run stays on a while after its dismissal, saying good morning: then nothing to stop.
  env.fake.setState('script.totem_alarm_ring', 'on', { current: 1 })
  assert.equal((await env.engine.ringing()).active, true, 'a new run, as far as anyone knows')
  env.fake.fireEvent('totem_alarm_dismissed', { alarm_id: 'daily', by: 'owner', snoozes: 0 })
  await waitFor(async () => !(await env.engine.ringing()).active, { what: 'the dismissal' })
  // Later, the script runs and Totem has no idea for whom.
  env.clock += 3 * 60_000
  env.fake.setState('script.totem_alarm_ring', 'on', { current: 1 })
  assert.equal((await env.engine.ringing()).unknown, true)
  const off = env.fake.onFired((type) => { if (type === 'totem_alarm_command') env.fake.setState('script.totem_alarm_ring', 'off', { current: 0 }) })
  assert.equal((await env.engine.stopRinging()).ok, true)
  off()
  assert.deepEqual(firedCommands(env).at(-1), { action: 'dismiss', all: true, repeat: true })
})

test('one "stop" from Home Assistant that the ring missed is repeated for it, and a snooze ends that', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  const run = ringRun(env, 'daily', { deaf: 2 })
  await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the ring' })
  // HA's own sentence fires one event; the run's sound is still starting (deaf to the first two sends).
  run.deaf = 1
  env.fake.fireEvent('totem_alarm_command', { action: 'dismiss' })
  await waitFor(() => run.over, { what: 'the repeated dismiss to be heard' })
  assert.ok(dismissesFor(env, 'daily') >= 2)
  const sent = firedCommands(env).length
  await new Promise((r) => setTimeout(r, 150))
  assert.equal(firedCommands(env).length, sent, 'its own echo starts nothing')
  env.clock = at('2026-12-02T07:00:02Z')
  ringRun(env, 'daily', { deaf: Infinity })
  await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the second ring' })
  env.fake.fireEvent('totem_alarm_command', { action: 'dismiss' })
  await waitFor(() => firedCommands(env).length > sent + 1, { what: 'the repeats' })
  env.fake.fireEvent('totem_alarm_snoozed', { alarm_id: 'daily', snoozes: 1, seconds: 540 })
  await waitFor(() => liveState(env, 'daily') === 'snoozed', { what: 'the snooze' })
  await new Promise((r) => setTimeout(r, 100))
  const after = firedCommands(env).length
  await new Promise((r) => setTimeout(r, 200))
  assert.equal(firedCommands(env).length, after)
})

test('canceling all deletes spoken one-offs, keeps the rest turned off, ends the ring and clears HA in one pass', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z' })
  await env.engine.start()
  await env.engine.setVoice([{ minutes: 30 }, { time: '08:00', days: ['mon', 'tue'] }], VOICE_TURN, { actor: 'agent', channel: 'voice' })
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  await env.engine.set({ id: 'once', time: '09:00', date: '2026-12-05' })
  await env.engine.set({ id: 'spare', time: '10:00', days: EVERY_DAY, enabled: false })
  const spoken = env.store.list().find((a) => a.voice && a.date).id
  env.clock = at('2026-12-01T07:00:02Z')
  const run = ringRun(env, 'daily')
  await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the ring' })
  await assert.rejects(env.engine.cancel(null, { signal: AbortSignal.abort() }), /abort/i)
  assert.equal(env.store.list().filter((a) => a.enabled).length, 4, 'a cancel past its deadline changes nothing')
  const audits = env.audits.length
  const out = await env.engine.cancel(null, {}, { actor: 'agent', channel: 'voice' })
  assert.deepEqual([out.synced, out.deleted.map((a) => a.id), out.off.length, out.stopped, out.unconfirmed], [true, [spoken], 3, ['daily'], []])
  assert.equal(run.over, true)
  assert.equal(firedCommands(env).at(-1).quiet, true)
  assert.equal(env.store.get(spoken), null)
  assert.deepEqual(env.store.list().filter((a) => a.enabled), [])
  assert.deepEqual([...env.fake.automationConfigs.keys()].filter((id) => id.startsWith('totem_alarm_')), ['totem_alarm_demo'], 'one Totem did not make is left alone')
  assert.deepEqual(env.audits.slice(audits).map((a) => a.action).sort(), ['home.alarm.delete', 'home.alarm.dismiss', 'home.alarm.set', 'home.alarm.set', 'home.alarm.set'])
  assert.equal((await env.engine.cancel(null)).none, true)
  // Turned back on it rings as before.
  await env.engine.set({ id: 'daily', enabled: true })
  assert.ok(env.fake.automationConfigs.has('totem_alarm_daily'))
})

test('canceling by id leaves the others, says when HA is out of reach, and goes on dismissing a ring that did not end', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z', engine: { dismissConfirmMs: 150 } })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  await env.engine.set({ id: 'other', time: '08:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  const run = ringRun(env, 'daily', { deaf: Infinity })
  await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the ring' })
  const out = await env.engine.cancel(['daily'])
  assert.deepEqual([out.unconfirmed, env.store.get('daily').enabled, env.store.get('other').enabled], [['daily'], false, true])
  assert.deepEqual((await env.engine.ringing()).sounding, ['daily'], 'still going off, so a "stop" still finds it')
  run.deaf = 0
  await env.engine.tick()
  await waitFor(() => run.over, { what: 'the owed dismiss' })
  await haDown(env)
  const down = await env.engine.cancel(null)
  assert.deepEqual([down.synced, env.store.get('other').enabled], [false, false])
  await haUp(env)
  await waitFor(() => !env.fake.automationConfigs.has('totem_alarm_other'), { what: 'HA to be brought in line' })
})

/** Totem has heard this alarm ring and then be snoozed for nine minutes. */
async function snoozedAt7(t, opts = {}) {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z', ...opts })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  const run = ringRun(env, 'daily', { snoozed: true })
  await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the ring' })
  env.fake.fireEvent('totem_alarm_snoozed', { alarm_id: 'daily', snoozes: 1, seconds: 540 })
  await waitFor(() => liveState(env, 'daily') === 'snoozed', { what: 'the snooze' })
  return { env, run }
}

test('canceling after HA restarted in a snooze leaves nothing for the backup to ring', async (t) => {
  for (const cancel of [true, false]) {
    const { env, run } = await snoozedAt7(t)
    fakeLogbook(env, [lb.scriptStarted('2026-12-01T07:00:01Z'), lb.scriptOn('2026-12-01T07:00:01Z'), lb.ha('stopped', '2026-12-01T07:03:00Z'),
      lb.scriptOff('2026-12-01T07:03:00.300Z'), lb.ha('started', '2026-12-01T07:03:40Z')])
    run.unhook()
    env.clock = at('2026-12-01T07:03:00Z')
    await haDown(env)
    env.fake.setState('script.totem_alarm_ring', 'off', { current: 0 })
    env.clock = at('2026-12-01T07:04:00Z')
    await haUp(env)
    if (cancel) assert.deepEqual((await env.engine.cancel(null)).unconfirmed, [])
    env.clock = at('2026-12-01T07:09:30Z')
    await env.engine.tick()
    await env.engine.tick()
    assert.equal(env.rings.length, cancel ? 0 : 1)
    await env.engine.stop()
  }
})

test('a snooze past its end is ringing though the event saying so was missed, and a bare stop ends it', async (t) => {
  const { env, run } = await snoozedAt7(t)
  env.clock = at('2026-12-01T07:09:10Z')
  assert.deepEqual((await env.engine.ringing()).sounding, ['daily'])
  assert.equal((await env.engine.stopRinging()).ok, true)
  assert.equal(run.over, true)
})

test('stopping a run Totem cannot name never reaches the alarm that starts next', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.fake.setState('script.totem_alarm_ring', 'on', { current: 1 })
  let next = null
  // It starts just after the dismiss went out, which is not for it.
  const off = env.fake.onFired((type) => { if (type === 'totem_alarm_command') setImmediate(() => { next ??= ringRun(env, 'daily') }) })
  assert.deepEqual((await env.engine.stopRinging()).unconfirmed, ['unknown'])
  off()
  assert.equal(next.over, false)
  assert.equal(firedCommands(env).length, 1)
})

test('an alarm turned on again while its cancel is unconfirmed is not dismissed any more', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z', engine: { dismissConfirmMs: 400 } })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  const run = ringRun(env, 'daily', { deaf: Infinity })
  await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the ring' })
  const canceling = env.engine.cancel(null)
  await waitFor(() => dismissesFor(env, 'daily') > 0)
  await env.engine.set({ id: 'daily', enabled: true })
  await canceling
  run.deaf = 0
  const sent = dismissesFor(env, 'daily')
  await env.engine.tick()
  await new Promise((r) => setTimeout(r, 150))
  assert.equal(dismissesFor(env, 'daily'), sent)
  assert.deepEqual([run.over, env.store.get('daily').enabled], [false, true])
})

test('asking again after a cancel HA never got is not told there is nothing to cancel', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T05:00:00Z' })
  await env.engine.start()
  await env.engine.setVoice([{ minutes: 30 }], VOICE_TURN, { channel: 'voice' })
  await haDown(env)
  assert.equal((await env.engine.cancel(null)).synced, false)
  const again = await env.engine.cancel(null)
  assert.deepEqual([again.none, again.synced], [true, false])
  await haUp(env)
  const third = await env.engine.cancel(null)
  assert.deepEqual([third.none, third.synced], [true, true])
})

test('a ring that starts while HA is asked, and a first dismiss HA refuses, still end with one "stop"', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  const rest = env.client.rest
  let run = null
  let refused = 0
  env.client.rest = async (method, path, opts) => {
    if (method === 'POST' && path.startsWith('/api/events/') && !refused++) throw new Error('HTTP 503')
    const answer = await rest(method, path, opts)
    if (!run && method === 'GET' && path === '/api/states/script.totem_alarm_ring') {
      run = ringRun(env, 'daily')
      await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the ring' })
    }
    return answer
  }
  assert.deepEqual((await env.engine.stopRinging()).stopped, ['daily'])
  assert.deepEqual([run.over, refused > 1], [true, true])
})

test('a hung Home Assistant does not hide a ring Totem already knows of', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  ringRun(env, 'daily')
  await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the ring' })
  const rest = env.client.rest
  env.client.rest = (method, path, opts) => (method === 'GET' ? new Promise(() => {}) : rest(method, path, opts))
  assert.deepEqual((await env.engine.ringing()).sounding, ['daily'])
})

test('a ring Totem never heard of, while Home Assistant is slow to say so, is stopped and not taken for silence', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.fake.setState('script.totem_alarm_ring', 'on', { current: 1 })
  env.fake.onFired((type) => { if (type === 'totem_alarm_command') {
    env.fake.fireEvent('totem_alarm_dismissed', { alarm_id: 'daily' })
    env.fake.setState('script.totem_alarm_ring', 'off', { current: 0 })
  } })
  const rest = env.client.rest
  let slow = true
  env.client.rest = (method, path, opts) => (slow && method === 'GET' ? new Promise(() => {}) : rest(method, path, opts))
  const going = await env.engine.ringing()
  assert.deepEqual([going.active, going.unsure], [false, true])
  const stopping = env.engine.stopRinging()
  await waitFor(() => firedCommands(env).length, { what: 'the dismiss' })
  slow = false
  const out = await stopping
  assert.deepEqual([out.none, out.stopped], [undefined, ['unknown']])
  assert.equal(env.fake.states.get('script.totem_alarm_ring').state, 'off')
})

test('a new ring missed while Totem was cut off, a minute after a dismissal, is still going off', async (t) => {
  const env = await ringingAt7(t, [])
  env.fake.fireEvent('totem_alarm_dismissed', { alarm_id: 'daily' })
  await waitFor(() => env.store.rings('daily').dismissedAt, { what: 'the dismissal' })
  env.fake.setState('script.totem_alarm_ring', 'off', { current: 0 })
  await haDown(env)
  env.clock += 60_000
  const next = ringRun(env, 'next')
  await haUp(env)
  assert.equal((await env.engine.ringing()).unknown, true)
  assert.equal((await env.engine.stopRinging()).ok, true)
  assert.equal(next.over, true)
})

test('an alarm canceled while the backup is making up its mind is not rung', async (t) => {
  // Mid-restart: canceled while HA's logbook is read.
  const { env, run } = await snoozedAt7(t)
  run.unhook()
  env.clock += 60_000
  await haDown(env)
  env.fake.setState('script.totem_alarm_ring', 'off', { current: 0 })
  await haUp(env)
  env.clock += 10 * 60_000
  const command = env.client.command
  let canceled = false
  env.client.command = async (name, ...args) => {
    if (name !== 'logbook/get_events') return command(name, ...args)
    if (args[0].entity_ids) return []
    canceled = (await env.engine.cancel(null)).synced
    return [lb.ha('stopped', '2026-12-01T07:01:02Z')]
  }
  await env.engine.tick()
  assert.deepEqual([canceled, env.store.get('daily').enabled, env.rings.length], [true, false, 0])
})

test('a canceled ring that ends without a word from Home Assistant is over, whoever was dismissing it', async (t) => {
  // A tick comes while the cancel waits, and must not write off the dismiss the cancel owes.
  const env = await setup(t, { clock: '2026-12-01T06:59:00Z', engine: { dismissConfirmMs: 3000, dismissResendMs: 400 } })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  env.clock = at('2026-12-01T07:00:02Z')
  const run = ringRun(env, 'daily', { deaf: Infinity })
  await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the ring' })
  const canceling = env.engine.cancel(null)
  await waitFor(() => dismissesFor(env, 'daily') > 0)
  const sent = dismissesFor(env, 'daily')
  await env.engine.tick()
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(dismissesFor(env, 'daily'), sent, 'the tick leaves it to the cancel')
  run.unhook()
  env.fake.setState('script.totem_alarm_ring', 'off', { current: 0 })
  assert.deepEqual((await canceling).unconfirmed, [])
  const rings = env.store.rings('daily')
  assert.ok(rings.dismissedAt >= rings.haRangAt, 'nothing for the backup to make up')
})

test('an alarm that goes off while it is being canceled is not made up by the backup', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T07:00:02Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  const remove = env.client.automationConfig.delete
  env.client.automationConfig.delete = async (id) => {
    ringRun(env, 'daily', { deaf: Infinity })
    await waitFor(() => liveState(env, 'daily') === 'ringing', { what: 'the ring' })
    return remove(id)
  }
  assert.deepEqual((await env.engine.cancel(null)).unconfirmed, ['daily'])
  const rings = env.store.rings('daily')
  assert.ok(rings.dismissedAt >= rings.haRangAt)
})

test('an alarm canceled while the satellite is being reached is not rung by the backup', async (t) => {
  for (const cancel of [true, false]) {
    const env = await setup(t, { clock: '2026-12-01T06:59:00Z' })
    await env.engine.start()
    await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
    env.clock = at('2026-12-01T07:01:30Z')
    if (cancel) env.beforeRing = async () => { env.beforeRing = null; assert.equal((await env.engine.cancel(null)).synced, true) }
    await env.engine.tick()
    assert.equal(env.rings.length, cancel ? 0 : 1)
    await env.engine.stop()
  }
})

test('asking again to cancel clears an alarm left in Home Assistant though it will not say what is ringing', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T05:00:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  const { rest } = env.client
  const remove = env.client.automationConfig.delete
  env.client.automationConfig.delete = async () => { throw new Error('HA busy') }
  assert.equal((await env.engine.cancel(null)).synced, false)
  env.client.automationConfig.delete = remove
  env.client.rest = (method, path, opts) => (path === '/api/states/script.totem_alarm_ring' ? Promise.reject(new Error('no answer')) : rest(method, path, opts))
  assert.equal((await env.engine.cancel(null)).synced, false)
  assert.equal(env.fake.automationConfigs.has('totem_alarm_daily'), false)
})

test('a stop tried only because Home Assistant was slow to answer, with nothing ringing, stopped nothing', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T05:00:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  const { rest } = env.client
  env.client.rest = async (method, path, opts) => {
    if (path === '/api/states/script.totem_alarm_ring') await new Promise((r) => setTimeout(r, 900))
    return rest(method, path, opts)
  }
  const [stop, cancel] = await Promise.all([env.engine.stopRinging(), env.engine.cancel(null)])
  assert.deepEqual([stop.none, stop.stopped, cancel.none, cancel.off.length, env.store.get('daily').enabled], [true, [], false, 1, false])
  assert.equal((await env.engine.cancel(null)).none, true)
})

test('a snooze canceled after Home Assistant restarted is not rung by a check that comes while the cancel waits', async (t) => {
  const { env, run } = await snoozedAt7(t)
  fakeLogbook(env, [lb.scriptStarted('2026-12-01T07:00:01Z'), lb.scriptOn('2026-12-01T07:00:01Z'), lb.ha('stopped', '2026-12-01T07:03:00Z'),
    lb.scriptOff('2026-12-01T07:03:00.300Z'), lb.ha('started', '2026-12-01T07:03:40Z')])
  run.unhook()
  env.clock = at('2026-12-01T07:03:00Z')
  await haDown(env)
  env.fake.setState('script.totem_alarm_ring', 'off', { current: 0 })
  env.clock = at('2026-12-01T07:04:00Z')
  await haUp(env)
  const sent = dismissesFor(env, 'daily')
  const canceling = env.engine.cancel(null)
  await waitFor(() => dismissesFor(env, 'daily') > sent, { what: 'the cancel to be waiting' })
  env.clock = at('2026-12-01T07:09:30Z')
  await env.engine.tick()
  assert.deepEqual([(await canceling).synced, env.rings.length], [true, 0])
})

test('with no alarms left and Home Assistant slow, "cancel all" still ends a ring Totem never heard; offline it only cancels', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T07:00:00Z' })
  await env.engine.start()
  const run = ringRun(env, 'gone')
  await waitFor(() => env.engine.list().orphans.length, { what: 'the ring' })
  env.clock += 2 * 3_600_000 // past the hour Totem remembers it
  const { rest } = env.client
  let slow = true
  env.client.rest = (method, path, opts) => (slow && path === '/api/states/script.totem_alarm_ring' ? new Promise(() => {}) : rest(method, path, opts))
  const out = await env.engine.cancel(null)
  assert.deepEqual([out.none, out.stopped, run.over], [false, ['unknown'], true])
  slow = false
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  await haDown(env)
  const down = await env.engine.cancel(null)
  assert.deepEqual([down.synced, down.off.length, down.unconfirmed], [false, 1, []], 'no stop is tried on a Home Assistant that is not there')
})

test('canceling a named alarm with none set leaves an unrelated ring alone', async (t) => {
  const { createVoiceTools } = await import('../voice/tools.ts')
  const env = await setup(t, { clock: '2026-12-01T07:00:00Z' })
  await env.engine.start()
  const run = ringRun(env, 'wake_0700_ab12')
  await waitFor(() => env.engine.list().orphans.length, { what: 'the ring' })
  const tools = createVoiceTools({ alarms: env.engine, now: () => env.clock } as any)
  const r: any = await tools.call({ name: 'cancel_alarms', arguments: '{"which":"scheduled"}' }, { heard: 'Cancel my 8 am alarm' })
  assert.deepEqual([r.say, run.over], ['You have no alarms set.', false])
})

test('an alarm set while all are being canceled stays, and is not taken for one Home Assistant still holds', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T05:00:00Z' })
  await env.engine.start()
  await env.engine.set({ id: 'daily', time: '07:00', days: EVERY_DAY })
  let added
  const out = await env.engine.cancel(null, { began: () => { added = Promise.resolve().then(() => env.engine.set({ id: 'fresh', time: '08:00', days: EVERY_DAY })) } })
  await added
  assert.deepEqual([out.synced, env.store.get('daily').enabled, env.store.get('fresh').enabled], [true, false, true])
  assert.equal((await env.engine.cancel([])).synced, true)
})

test('a dismissal heard while Home Assistant is asked whether anything is ringing counts as the alarm stopped', async (t) => {
  const env = await setup(t, { clock: '2026-12-01T07:00:00Z' })
  await env.engine.start()
  const { rest } = env.client
  let asked = 0
  env.client.rest = async (method, path, opts) => {
    if (path !== '/api/states/script.totem_alarm_ring') return rest(method, path, opts)
    if (!asked++) return new Promise(() => {}) // too slow to say
    env.fake.fireEvent('totem_alarm_dismissed', { alarm_id: 'gone', by: 'owner', snoozes: 0 })
    await new Promise((r) => setTimeout(r, 100))
    return { state: 'off' }
  }
  const out = await env.engine.stopRinging()
  assert.deepEqual([out.ok, out.none, out.stopped], [true, undefined, ['unknown']])
})
