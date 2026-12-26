// Run with: node --test home/alarms/http.test.ts
// What the alarm routes add to the engine's answers: `missed`, read from the mirror. The
// engine, its store and a fake Home Assistant are the real ones; the routes are called over HTTP.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHomeClient } from '../client.ts'
import { createHomeService } from '../service.ts'
import { startFakeHa, waitFor } from '../testing/fake-ha.ts'
import { createAlarmEngine } from './engine.ts'
import { createAlarmHttpHandler, missedOnce } from './http.ts'
import { createAlarmStore } from './store.ts'

const DAY = '2026-12-01'

test('a one-off is missed only while a try at its own day ended with no ring', () => {
  const off = { date: DAY, enabled: false }
  const tried = { backupTries: { day: DAY, n: 3 } }
  assert.equal(missedOnce(off, tried), true)
  assert.equal(missedOnce(off, { ...tried, backupRang: DAY }), false, 'the backup rang it')
  assert.equal(missedOnce(off, { ...tried, handled: DAY }), false, 'Home Assistant turned out to have rung it')
  assert.equal(missedOnce(off, { backupTries: { day: '2026-11-30', n: 3 } }), false, 'an earlier day, before it was set again')
  assert.equal(missedOnce(off, { backupTries: { day: DAY, n: 2 } }), false, 'a try is left, or Home Assistant rang before the last')
  assert.equal(missedOnce({ ...off, enabled: true }, tried), false, 'still on')
  assert.equal(missedOnce({ date: null, enabled: false }, tried), false, 'a repeating alarm')
  assert.equal(missedOnce(off, {}), false)
  assert.equal(missedOnce(off, undefined), false)
})

test('a ring Home Assistant made since the alarm was armed is no miss, unless a restart cut it off', () => {
  const off = { date: DAY, enabled: false }
  const tried = { armedAt: 100, backupTries: { day: DAY, n: 3 } }
  assert.equal(missedOnce(off, { ...tried, haRangAt: 200 }), false, 'set again for later that day, and rung')
  assert.equal(missedOnce(off, { ...tried, haRangAt: 100 }), false)
  assert.equal(missedOnce(off, { ...tried, haRangAt: 50 }), true, 'the ring before it was set again')
  assert.equal(missedOnce(off, { ...tried, haRangAt: 200, restartRung: 200 }), true, 'cut off, and the backup owed it')
  assert.equal(missedOnce(off, { ...tried, haRangAt: 200, restartRung: 50 }), false, 'an earlier ring was the one cut off')
})

/** The real engine, store and routes over a fake Home Assistant, at 05:00 on DAY, with a satellite that `can.ring` or not. */
async function house(t: any) {
  const fake = await startFakeHa()
  const folder = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'totem-alarm-http-'))
  const file = join(folder, 'home-alarms.json')
  let clock = Date.parse(`${DAY}T05:00:00Z`)
  const can = { ring: false }
  let ringing = false
  const client = createHomeClient({ url: () => fake.url, token: () => fake.token, backoff: { min: 20, max: 80 }, pingEveryMs: 0 })
  const service = createHomeService({ client, registryDebounceMs: 10, nextAlarm: () => null })
  const ringer = {
    configured: () => true, ringing: () => ringing, check: async () => ({ ok: true, detail: '' }), stop: () => { ringing = false; return true },
    ring: async () => { if (!can.ring) throw new Error('could not reach the satellite'); ringing = true; return { ok: true, player: 'x' } },
  }
  const boot = () => {
    const store = createAlarmStore({ file })
    const engine = createAlarmEngine({
      client, service, store, tz: 'UTC', ringer, toneUrl: async () => 'http://totem.test/tone.wav', probe: async () => true,
      settings: { bedtime: () => '' }, awaySpans: () => [], quiet: () => false, notify: async () => {}, audit: () => {}, now: () => clock, dismissConfirmMs: 300, dismissResendMs: 40,
    } as any)
    return { engine, handler: createAlarmHttpHandler({ engine, configured: () => true, rings: (id) => store.rings(id) }) }
  }
  let app = boot()
  const server = createServer((req, res) => { void app.handler(req, res, null, new URL(req.url!, 'http://x').pathname) })
  await new Promise<void>((ok) => { server.listen(0, '127.0.0.1', ok) })
  t.after(async () => {
    server.closeAllConnections()
    server.close()
    await app.engine.stop()
    await service.stop()
    await fake.close()
    rmSync(folder, { recursive: true, force: true })
  })
  const call = async (method: string, path: string, body?: object) => {
    const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/home/alarms${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) })
    assert.equal(r.status, 200, `${method} ${path}`)
    return r.json() as Promise<any>
  }
  const missedIn = async () => Object.fromEntries((await call('GET', '')).alarms.map((a) => [a.id, a.missed]))

  await service.start()
  await app.engine.start()
  const at = (when: string) => { clock = Date.parse(when.includes('T') ? when : `${DAY}T${when}Z`) }
  return {
    fake, client, service, file, can, call, missedIn, at,
    engine: () => app.engine,
    tick: async (when: string) => { at(when); await app.engine.tick() },
    /** Totem restarts at `when`, over the same mirror. */
    restart: async (when: string) => { await app.engine.stop(); at(when); app = boot(); await app.engine.start() },
  }
}

test('the routes say an alarm was missed for as long as it is listed, and reading never writes the mirror', async (t) => {
  const { can, call, missedIn, tick, restart, file } = await house(t)
  const made = await call('POST', '', { id: 'silent', time: '06:30', date: DAY })
  assert.equal(made.alarm.missed, false)
  await call('POST', '', { id: 'saved', time: '06:40', date: DAY })
  await call('POST', '', { id: 'daily', time: '12:00', days: ['mon', 'tue'] })

  // Home Assistant never fires, and the satellite cannot be reached until the second alarm.
  for (const minute of ['06:31:10', '06:31:40', '06:32:10']) await tick(minute)
  can.ring = true
  await tick('06:41:10')
  assert.deepEqual(await missedIn(), { silent: true, saved: false, daily: false })
  assert.equal((await call('GET', '')).alarms.find((a) => a.id === 'silent').ring.state, 'missed')

  // Three days and a restart later the engine's own word is gone; the route's is not.
  await restart('2026-12-04T09:00:00Z')
  const before = readFileSync(file, 'utf8')
  assert.deepEqual(await missedIn(), { silent: true, saved: false, daily: false })
  assert.equal((await call('GET', '')).alarms.find((a) => a.id === 'silent').ring, null)
  assert.equal((await call('GET', '/silent')).alarm.missed, true)
  assert.equal((await call('GET', '/saved')).alarm.missed, false)
  assert.equal(readFileSync(file, 'utf8'), before)

  // A new label leaves it missed; setting it for another day does not.
  assert.equal((await call('PUT', '/silent', { label: 'Bins' })).alarm.missed, true)
  const again = await call('PUT', '/silent', { date: '2026-12-05', enabled: true })
  assert.equal(again.alarm.missed, false)
  assert.equal(again.alarm.nextAt, '2026-12-05T06:30:00.000Z')
  assert.equal((await call('POST', '/silent/skip-next', { skip: true })).alarm.missed, false)
})

test('an alarm Home Assistant did ring is not called missed, whatever the backup tried first', async (t) => {
  const { fake, client, service, call, missedIn, at, engine, tick, restart } = await house(t)
  const ring = async (id: string, when: string) => {
    at(when)
    fake.fireEvent('totem_alarm_ringing', { alarm_id: id, snoozes: 0 })
    await waitFor(() => engine().get(id).ring?.state === 'ringing' && !engine().get(id).enabled)
  }
  const down = async () => { fake.rejectAuth = true; fake.dropConnections(); await waitFor(() => !client.status().connected) }
  const up = async (when: string) => {
    at(when)
    fake.rejectAuth = false
    client.reset()
    await client.connect()
    await waitFor(() => client.status().connected)
    await service.ready()
    await engine().sync()
  }
  for (const [id, time] of [['again', '06:30'], ['late', '06:50'], ['cut', '08:00'], ['away', '09:30']]) await call('POST', '', { id, time, date: DAY })

  // Missed at 06:30 with every try spent, then set again for 07:00, which Home Assistant rings.
  for (const minute of ['06:31:10', '06:31:40', '06:32:10']) await tick(minute)
  assert.equal((await missedIn()).again, true)
  at('06:40:00')
  await call('PUT', '/again', { time: '07:00', enabled: true })
  // One try fails for 06:50, then Home Assistant rings it late.
  await tick('06:51:10')
  await ring('late', '06:51:20')
  await ring('again', '07:00:01')

  // Rung at 08:00, and cut off by a Home Assistant restart the backup could not make up for.
  await ring('cut', '08:00:01')
  const when = (s: string) => Date.parse(`${DAY}T${s}Z`) / 1000
  fake.onCommand('logbook/get_events', (msg) => (msg.entity_ids ? [{ when: when('08:00:01'), entity_id: 'script.totem_alarm_ring', domain: 'script', state: 'on' }]
    : [{ when: when('08:02:00'), domain: 'homeassistant', message: 'started' }]))
  await down()
  await up('08:03:00')
  await tick('08:03:30')
  await tick('08:04:00')

  // The link is down at 09:30 and one try fails; back, Home Assistant's own record says it rang.
  await down()
  await tick('09:33:10')
  const auto = [...fake.states.values()].find((s: any) => s.attributes?.id === 'totem_alarm_away') as any
  for (const id of [auto.entity_id, 'script.totem_alarm_ring']) fake.setState(id, undefined, { last_triggered: `${DAY}T09:30:00.000Z` })
  await up('09:33:30')
  await tick('09:33:40')

  await restart('2026-12-04T09:00:00Z')
  const { alarms } = await call('GET', '')
  assert.deepEqual(alarms.filter((a) => a.enabled), [])
  assert.deepEqual(await missedIn(), { again: false, late: false, cut: true, away: false })
})
