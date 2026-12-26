// Settings → Notifications › Devices: names from what a device sent, and "Remove all",
// which must never take a device that still gets notifications.
import test from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { createNotifyStore } from './store.ts'
import { createPushHttpHandler } from './http.ts'
import { describeDevice, isDropped } from './device-name.ts'
import { createNotifier } from './notifier.ts'

const DAY = 86_400_000
const web = (n: number) => ({ endpoint: `https://push.example/${n}`, keys: { p256dh: 'p', auth: 'a' } })
const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0',
}

async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'totem-devices-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  let at = Date.UTC(2026, 0, 1)
  const store = createNotifyStore({
    queueFile: join(dir, 'queue.json'), subscriptionsFile: join(dir, 'subs.json'),
    ledgerFile: join(dir, 'ledger.json'), feedbackFile: join(dir, 'feedback.jsonl'), now: () => at,
  })
  const handler = createPushHttpHandler({ store, notifier: { configured: () => true } })
  const call = async (method: string, url: string, body?: unknown) => {
    const req: any = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
    Object.assign(req, { method, url, headers: {} })
    const res = { status: 0, body: '', writeHead(s: number) { this.status = s }, end(b: string) { this.body = b } }
    await handler(req, res)
    return { status: res.status, json: JSON.parse(res.body) }
  }
  return { store, call, later: (ms: number) => { at += ms } }
}

test('a device is named from what it sent', () => {
  assert.deepEqual(describeDevice({ userAgent: UA.windows, label: 'This device' }), { name: 'Windows PC', via: 'Edge' })
  assert.deepEqual(describeDevice({ userAgent: UA.mac, label: 'Mac' }), { name: 'Mac', via: 'Chrome' })
  assert.deepEqual(describeDevice({ userAgent: UA.iphone, label: 'iPhone' }), { name: 'iPhone', via: 'Home Screen' })
  assert.equal(describeDevice({ userAgent: UA.mac.replace('Chrome/142.0.0.0 ', 'Version/19.0 '), label: 'iPad' }).name, 'iPad')
  // Opened from the Home Screen, an iPad still says Macintosh; the desktop app says it too, without Safari.
  const bare = UA.mac.replace(' Chrome/142.0.0.0 Safari/537.36', '')
  assert.deepEqual(describeDevice({ userAgent: bare, label: 'iPad' }), { name: 'iPad', via: 'Home Screen' })
  assert.deepEqual(describeDevice({ userAgent: bare, label: 'Mac' }), { name: 'Mac', via: '' })
  assert.deepEqual(
    describeDevice({ transport: 'apns', label: 'iPhone (app)', model: 'iPhone 17 Pro', appVersion: '1.2.0' }),
    { name: 'iPhone 17 Pro', via: 'Totem app 1.2.0' },
  )
  assert.equal(describeDevice({ transport: 'apns', label: 'Kitchen (app)', model: 'iPhone 17' }).name, 'Kitchen, iPhone 17')
  // One that registered before the app sent its model keeps the name it had.
  assert.deepEqual(describeDevice({ transport: 'apns', label: 'iPhone (app)' }), { name: 'iPhone', via: 'Totem app' })
})

test('the app’s model and version are kept, and a new version replaces the old', async (t) => {
  const { call } = await setup(t)
  const token = 'a'.repeat(64)
  await call('POST', '/api/push/native', { token, label: 'iPhone (app)', model: 'iPhone 17', appVersion: '1.0.0' })
  await call('POST', '/api/push/native', { token, label: 'iPhone (app)', model: 'iPhone 17', appVersion: '1.1.0' })
  // An older build says neither, and must not blank them.
  await call('POST', '/api/push/native', { token, label: 'iPhone (app)' })
  const { devices } = (await call('GET', '/api/push/subscriptions')).json
  assert.equal(devices.length, 1)
  assert.deepEqual([devices[0].name, devices[0].via], ['iPhone 17', 'Totem app 1.1.0'])
  assert.ok(!JSON.stringify(devices).includes(token), 'the token stays on the bridge')
})

test('Remove all takes the dropped devices and nothing else', async (t) => {
  const { store, call, later } = await setup(t)
  const live = await store.saveSubscription({ subscription: web(1), userAgent: UA.mac })
  const quiet = await store.saveSubscription({ subscription: web(2), userAgent: UA.windows })
  const refused = await store.saveSubscription({ subscription: { endpoint: `apns:${'b'.repeat(64)}` }, transport: 'apns' })
  const gone = await store.saveSubscription({ subscription: web(3), userAgent: UA.iphone })
  const back = await store.saveSubscription({ subscription: web(4), userAgent: UA.iphone })
  await store.markDelivered(web(2).endpoint)
  later(400 * DAY)
  await store.expireSubscription(refused.endpoint, 'http 400')
  await store.expireSubscription(gone.endpoint, 'http 410')
  await store.expireSubscription(back.endpoint, 'http 404')
  const shown = (await call('GET', '/api/push/subscriptions')).json.devices
  assert.deepEqual(shown.filter((d: any) => d.dropped).map((d: any) => d.id), [gone.id, back.id])
  // It registers again between the list being drawn and the button being pressed.
  await store.saveSubscription({ subscription: web(4) })
  // Even handed every id there is, only what the push service dropped may go.
  const answer = await call('POST', '/api/push/devices/remove-dropped', { ids: shown.map((d: any) => d.id) })
  assert.equal(answer.json.removed, 1)
  assert.deepEqual((await store.listSubscriptions()).map((s: any) => s.id), [live.id, quiet.id, refused.id, back.id])
})

test('Remove all leaves a dropped device the owner was not shown', async (t) => {
  const { store, call } = await setup(t)
  const [a, b] = [await store.saveSubscription({ subscription: web(1) }), await store.saveSubscription({ subscription: web(2) })]
  await store.expireSubscription(a.endpoint, 'http 410')
  await store.expireSubscription(b.endpoint, 'http 410')
  assert.equal((await call('POST', '/api/push/devices/remove-dropped', { ids: [a.id] })).json.removed, 1)
  assert.deepEqual((await store.listSubscriptions()).map((s: any) => s.id), [b.id])
  assert.equal((await call('POST', '/api/push/devices/remove-dropped', {})).status, 400)
  assert.equal((await store.listSubscriptions()).length, 1)
})

test('a push the service answers with a server error never drops the device', async (t) => {
  const { store } = await setup(t)
  await store.saveSubscription({ subscription: web(1) })
  const notifier = createNotifier({
    store, vapid: { publicKey: 'x', privateKey: 'y', subject: 'mailto:a@example.com' },
    sendImpl: async () => ({ ok: false, gone: false, retryable: true, status: 503, error: 'busy' }),
  } as any)
  await notifier.deliver({ title: 'hello', category: 'reminder.adhoc' })
  assert.equal((await store.listSubscriptions()).filter(isDropped).length, 0)
})

test('a rotated subscription keeps its name and the day it was added', async (t) => {
  const { store, call, later } = await setup(t)
  const first = await store.saveSubscription({ subscription: web(1), userAgent: UA.mac, label: 'Mac' })
  later(30 * DAY)
  await call('POST', '/api/push/rotate', { oldEndpoint: web(1).endpoint, subscription: web(2) })
  const [device] = (await call('GET', '/api/push/subscriptions')).json.devices
  assert.deepEqual([device.name, device.via, device.createdAt], ['Mac', 'Chrome', first.createdAt])
})
