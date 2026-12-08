// The app's Home store (homeStore.ts): status first, the live stream only while a
// Home screen is open and the app is in front, optimistic changes put back to what
// HA last confirmed, and the Overview's remembered "is Home set up".
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHomeStore } from './homeStore.ts'
import { optimisticEntity } from '../../lib/home/state.ts'

const ok = { ok: true, detail: 'Connected' }
const down = { ok: false, detail: 'Unreachable' }
const lamp = (state = 'off') => ({ id: 'light.lamp', domain: 'light', name: 'Lamp', areaId: 'bed', state, available: true, attrs: {} })
const snapshot = (entities = [lamp()]) => ({
  areas: [{ id: 'bed', name: 'Bedroom' }], entities, scenes: [], media: [], automations: [], nextAlarm: null,
  health: { ha: ok, satellite: ok, speaker: ok }, generatedAt: '2026-11-26T00:00:00Z',
})
const tick = () => new Promise((r) => setImmediate(r))
class AuthError extends Error {}

function harness({ configured = true, remembered = false } = {}) {
  const calls = { status: 0, follows: 0, stops: 0, reports: [], auth: 0, remembered: [] }
  const streams = []
  let statusAnswer = { configured, connected: true, haVersion: '2026.11', error: null }
  let statusFails = false
  const intervals = new Set()
  const timeouts = new Set()
  const store = createHomeStore({
    getStatus: async () => { calls.status++; if (statusFails) throw new Error('Network request failed'); return statusAnswer },
    follow: (onEvent, { onError }) => {
      calls.follows++
      const s = { onEvent, onError, stopped: false, stop: () => { s.stopped = true; calls.stops++ } }
      streams.push(s)
      return s
    },
    isAuthError: (e) => e instanceof AuthError,
    onAuthError: () => { calls.auth++ },
    report: (m) => calls.reports.push(m),
    remember: (v) => calls.remembered.push(v),
    recall: () => remembered,
    setInterval: (fn) => { const h = { fn }; intervals.add(h); return h },
    clearInterval: (h) => intervals.delete(h),
    setTimeout: (fn) => { const h = { fn }; timeouts.add(h); return h },
    clearTimeout: (h) => timeouts.delete(h),
  })
  // Run every pending timeout (the release grace).
  const elapse = () => { for (const h of [...timeouts]) { timeouts.delete(h); h.fn() } }
  return { store, calls, streams, intervals, timeouts, elapse, setStatus: (s) => { statusAnswer = s }, failStatus: (on) => { statusFails = on } }
}

test('the stream opens only while a Home screen holds the store, and closes in the background', async () => {
  const { store, calls, streams, elapse } = harness()
  assert.equal(calls.follows, 0)
  const release = store.retain()
  await tick()
  assert.equal(calls.status, 1)
  assert.equal(calls.follows, 1)
  store.setActive(false)
  assert.equal(streams[0].stopped, true)
  store.setActive(true)
  await tick()
  // A fresh status and a fresh stream on coming back: a frozen socket is not trusted.
  assert.equal(calls.status, 2)
  assert.equal(calls.follows, 2)
  release()
  // Not at once: a sheet over the page may take it over a moment later.
  assert.equal(streams[1].stopped, false)
  elapse()
  assert.equal(streams[1].stopped, true)
})

test('the page handing the stream to a sheet keeps one stream open', async () => {
  const { store, calls, streams, elapse } = harness()
  const page = store.retain()
  await tick()
  assert.equal(calls.follows, 1)
  // The sheet opens: the page blurs (release) and the sheet holds it (retain).
  page()
  const sheet = store.retain()
  elapse()
  await tick()
  assert.equal(calls.follows, 1)
  assert.equal(streams[0].stopped, false)
  assert.equal(calls.status, 1)
  // A release called twice counts once.
  sheet(); sheet()
  const again = store.retain()
  elapse()
  assert.equal(streams[0].stopped, false)
  again()
  elapse()
  assert.equal(streams[0].stopped, true)
})

test('a resume whose status read fails says Reconnecting over the old state and keeps trying', async () => {
  const { store, calls, streams, failStatus } = harness()
  store.retain()
  await tick()
  streams[0].onEvent({ type: 'snapshot', data: snapshot() })
  assert.equal(store.get().streamDown, false)
  store.setActive(false)
  failStatus(true)
  store.setActive(true)
  // At once, before the status answer: the stream was stopped, so the screen is old.
  assert.equal(store.get().streamDown, true)
  await tick()
  assert.equal(store.get().streamDown, true)
  assert.equal(store.get().statusError, 'Network request failed')
  // The stream is open again and retrying; its answer clears it and asks status again.
  assert.equal(calls.follows, 2)
  failStatus(false)
  streams[1].onEvent({ type: 'snapshot', data: snapshot() })
  await tick()
  assert.equal(store.get().streamDown, false)
})

test('retry with a failing status read does not show Live either', async () => {
  const { store, streams, failStatus } = harness()
  store.retain()
  await tick()
  streams[0].onEvent({ type: 'snapshot', data: snapshot() })
  failStatus(true)
  await store.retry()
  assert.equal(store.get().streamDown, true)
})

test('a light changing does not wake a listener that only wants configured', async () => {
  const { store, streams } = harness()
  let heard = 0
  store.subscribeTo((v) => v.configured, () => { heard++ })
  store.retain()
  await tick()
  streams[0].onEvent({ type: 'snapshot', data: snapshot() })
  const before = heard
  for (let i = 0; i < 20; i++) streams[0].onEvent({ type: 'entity', data: { entity: lamp(i % 2 ? 'on' : 'off') } })
  assert.equal(heard, before)
})

test('no stream when Home Assistant is not set up, and the answer is remembered for the Overview', async () => {
  const { store, calls } = harness({ configured: false, remembered: true })
  assert.equal(store.get().configured, true)
  store.retain()
  await tick()
  assert.equal(calls.follows, 0)
  assert.equal(store.get().configured, false)
  assert.deepEqual(calls.remembered, [false])
})

test('a failed change goes back to what HA last confirmed, not to an earlier unconfirmed change', async () => {
  const { store, streams, calls } = harness()
  store.retain()
  await tick()
  streams[0].onEvent({ type: 'snapshot', data: snapshot([lamp('off')]) })
  const entity = () => store.get().home.snapshot.entities[0]

  // First change: on, and HA says so.
  await store.change((s) => optimisticEntity(s, 'light.lamp', { state: 'on' }), async () => ({ changed: [lamp('on')] }), 'Could not turn on')
  assert.equal(entity().state, 'on')

  // Two quick changes; both fail. The lamp goes back to HA's last word (on), not to the first's "off".
  let failFirst
  const first = store.change((s) => optimisticEntity(s, 'light.lamp', { state: 'off' }), () => new Promise((_, no) => { failFirst = no }), 'Could not turn off')
  assert.equal(entity().state, 'off')
  const second = store.change((s) => optimisticEntity(s, 'light.lamp', { state: 'on', attrs: { brightness: 10 } }), async () => { throw new Error('refused') }, 'Could not dim')
  await second
  failFirst(new Error('timed out'))
  await first
  assert.equal(entity().state, 'on')
  assert.equal(entity().attrs.brightness, undefined)
  assert.deepEqual(calls.reports, ['Could not dim: refused', 'Could not turn off: timed out'])
})

test('a live event that replaced the change stays when the change fails', async () => {
  const { store, streams } = harness()
  store.retain()
  await tick()
  streams[0].onEvent({ type: 'snapshot', data: snapshot([lamp('off')]) })
  let fail
  const p = store.change((s) => optimisticEntity(s, 'light.lamp', { state: 'on' }), () => new Promise((_, no) => { fail = no }), 'x')
  streams[0].onEvent({ type: 'entity', data: { entity: { ...lamp('on'), attrs: { brightness: 200 } } } })
  fail(new Error('slow'))
  await p
  assert.equal(store.get().home.snapshot.entities[0].attrs.brightness, 200)
})

test('a dropped stream reads as reconnecting, and its return asks for status again', async () => {
  const { store, streams, calls } = harness()
  store.retain()
  await tick()
  streams[0].onEvent({ type: 'snapshot', data: snapshot() })
  streams[0].onError(new Error('Live updates ended'))
  assert.equal(store.get().streamDown, true)
  assert.equal(store.get().connected, true)
  const before = calls.status
  streams[0].onEvent({ type: 'snapshot', data: snapshot() })
  await tick()
  assert.equal(store.get().streamDown, false)
  assert.equal(calls.status, before + 1)
})

test('Home Assistant going away polls status for the banner, and stops once it is back', async () => {
  const { store, streams, intervals } = harness()
  store.retain()
  await tick()
  streams[0].onEvent({ type: 'snapshot', data: snapshot() })
  assert.equal(intervals.size, 0)
  streams[0].onEvent({ type: 'health', data: { ha: down, satellite: ok, speaker: ok } })
  assert.equal(store.get().connected, false)
  assert.equal(intervals.size, 1)
  streams[0].onEvent({ type: 'health', data: { ha: ok, satellite: ok, speaker: ok } })
  assert.equal(intervals.size, 0)
})

test('a refused sign-in signs out instead of retrying', async () => {
  const { store, streams, calls } = harness()
  store.retain()
  await tick()
  streams[0].onError(new AuthError())
  assert.equal(calls.auth, 1)
  assert.equal(store.get().streamDown, false)
  await store.change((s) => ({ next: s, putBack: (x) => x }), async () => { throw new AuthError() }, 'x')
  assert.equal(calls.auth, 2)
  assert.deepEqual(calls.reports, [])
})

test("a call's answer confirms what HA holds, so a later failure puts back that, not the old value", async () => {
  const { confirmAutomation, optimisticAutomation } = await import('../../lib/home/state.ts')
  const { store, streams } = harness()
  store.retain()
  await tick()
  const auto = { id: 'a1', name: 'Dusk', enabled: false, lastTriggered: null, ownedByTotem: false, entityId: 'automation.dusk', editable: true }
  streams[0].onEvent({ type: 'snapshot', data: { ...snapshot(), automations: [auto] } })
  const enabled = () => store.get().home.snapshot.automations[0].enabled
  // Enabled, and the answer says so; no stream event follows.
  await store.change((s) => optimisticAutomation(s, 'a1', { enabled: true }), async () => ({ ok: true, enabled: true }), 'x', (s, r) => confirmAutomation(s, 'a1', r))
  assert.equal(enabled(), true)
  // Disabling fails: back to enabled (what HA confirmed), not the snapshot's disabled.
  await store.change((s) => optimisticAutomation(s, 'a1', { enabled: false }), async () => { throw new Error('refused') }, 'y')
  assert.equal(enabled(), true)
})

test('a status poll failing while the stream is open does not say Reconnecting', async () => {
  const { store, streams, intervals, failStatus } = harness()
  store.retain()
  await tick()
  streams[0].onEvent({ type: 'snapshot', data: snapshot() })
  // HA goes away: the open stream says so, and status is polled for the banner.
  streams[0].onEvent({ type: 'health', data: { ha: down, satellite: ok, speaker: ok } })
  assert.equal(intervals.size, 1)
  failStatus(true)
  await store.loadStatus()
  assert.equal(store.get().statusError, 'Network request failed')
  assert.equal(store.get().streamDown, false)
  assert.equal(streams[0].stopped, false)
})
