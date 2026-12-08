// Run with: node --test notify/http-unread.test.ts
//
// The bell polls its unread count every minute. GET /api/push/history answered it by
// reading the whole queue (over a megabyte on a long-lived install) and listing fifty
// rows; GET /api/push/unread reads the ledger alone and says the same number.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createNotifyStore } from './store.ts'
import { createPushHttpHandler } from './http.ts'

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'totem-unread-'))
  const store = createNotifyStore({
    queueFile: join(dir, 'notification-queue.json'),
    subscriptionsFile: join(dir, 'push-subscriptions.json'),
    ledgerFile: join(dir, 'notifications.json'),
    feedbackFile: join(dir, 'notification-feedback.jsonl'),
  })
  const notifier = { configured: () => false }
  const handler = createPushHttpHandler({ store, notifier })
  const get = async (path) => {
    const res = { status: 0, body: '', writeHead(s) { this.status = s }, end(b) { this.body = b } }
    const handled = await handler({ method: 'GET', url: path }, res)
    return { handled, status: res.status, json: res.body ? JSON.parse(res.body) : null }
  }
  return { dir, store, get }
}

test('GET /api/push/unread says what the history says, from the ledger alone', async (t) => {
  const { dir, store, get } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  assert.deepEqual((await get('/api/push/unread')).json, { unread: 0 })
  const a = await store.record({ category: 'job.failed', title: 'one' })
  await store.record({ category: 'job.failed', title: 'two' })
  await store.record({ category: 'job.failed', title: 'three' })
  await store.markRead([a.id])
  const unread = await get('/api/push/unread')
  assert.equal(unread.handled, true)
  assert.equal(unread.status, 200)
  assert.deepEqual(unread.json, { unread: 2 })
  assert.equal((await get('/api/push/history')).json.unread, 2)
})

test('GET /api/push/unread never reads the queue', async (t) => {
  const { dir, store, get } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await store.record({ category: 'job.failed', title: 'one' })
  let queueReads = 0
  const listQueue = store.listQueue
  store.listQueue = (...args) => { queueReads++; return listQueue(...args) }
  assert.deepEqual((await get('/api/push/unread')).json, { unread: 1 })
  assert.equal(queueReads, 0)
  await get('/api/push/history')
  assert.equal(queueReads, 1)
})
