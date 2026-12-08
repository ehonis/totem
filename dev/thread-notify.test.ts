import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'

import { createThreadNotifyIngestHandler, isThreadNotifyRequest } from './ingest.ts'
import {
  createThreadNotifier, headline, placeOf, validateNotice,
  NEEDS_YOU_CATEGORY, NEEDS_YOU_DEDUPE_MS, UPDATE_CATEGORY, UPDATE_GAP_MS,
} from './thread-notify.ts'
import { apnsPayload } from '../notify/apns.ts'
import { pushPayload } from '../notify/push.ts'
import { CATEGORIES } from '../notify/categories.ts'

const TOKEN = 'test-notify-token'
const T0 = Date.parse('2026-11-30T15:00:00Z')
const ENV = 'e36bafe1-8d6e-476d-9a6e-b7ac1f84c02b'
const cleanups = []
afterEach(async () => { for (const c of cleanups.splice(0)) await c() })

function store({ notify }: { notify?: any } = {}) {
  const d = mkdtempSync(join(tmpdir(), 'totem-thread-notify-'))
  cleanups.push(() => rmSync(d, { recursive: true, force: true }))
  const clock = { t: T0 }
  const sent = []
  const file = join(d, 'dev-thread-notify.json')
  const notices = createThreadNotifier({
    file,
    now: () => clock.t,
    notify: notify || (async (n) => { sent.push(n) }),
    t3Url: () => 'https://t3.example/',
  })
  return { notices, sent, clock, file }
}

const needs = (extra = {}) => ({
  kind: 'needs-you', title: 'merge prod hotfix', detail: 'before-merge checks are in the PR body',
  threadTitle: 'SUB Acme v2 · #36 prod hotfix', project: 'Acme', threadId: 'mcp:launch:abc', environmentId: ENV, pr: 'https://github.com/o/acme/pull/36',
  ...extra,
})
const update = (title, extra = {}) => ({ kind: 'update', title, threadTitle: 'Thread notify', project: 'Totem', threadId: 'mcp:launch:t1', environmentId: ENV, ...extra })

test('the title says which kind, where from and what for, in at most 120 characters', () => {
  assert.equal(headline('needs-you', 'Acme #36', 'merge prod hotfix'), 'Needs you · Acme #36: merge prod hotfix')
  assert.equal(headline('update', 'Totem', 'PR #372 opened'), 'Update · Totem: PR #372 opened')
  const long = headline('needs-you', 'p'.repeat(90), 'w'.repeat(200))
  assert.equal(long.length, 120)
  assert.match(long, /^Needs you · p{39}…: w+…$/, 'the place is cut to 40 first, then what')
  assert.equal(placeOf({ project: 'Acme', pr: { number: 36 } }), 'Acme #36')
  assert.equal(placeOf({ threadTitle: 'Fix #36 hotfix', pr: { number: 36 } }), 'Fix #36 hotfix', 'no second #36')
  assert.equal(placeOf({}), 'A T3 thread')
})

test('validation names the field', () => {
  const bad = (body, re) => assert.throws(() => validateNotice(body), (e: any) => e.status === 400 && re.test(e.message), String(re))
  bad([], /JSON object/)
  bad({ kind: 'urgent', title: 'x' }, /kind must be one of needs-you, update/)
  bad({ kind: 'update', title: ' ' }, /title is required/)
  bad({ kind: 'update', title: 'x', threadId: 'a b<script>' }, /threadId/)
  bad({ kind: 'update', title: 'x', pr: 'javascript:alert(1)' }, /pr must be/)
  bad({ kind: 'update', title: 'x', detail: { a: 1 } }, /detail must be a string/)
  assert.deepEqual(validateNotice({ kind: 'update', title: 'x', pr: '#12' }).pr, { number: 12, url: null })
})

test('needs-you is a warn push in its own category that opens the thread, once an hour per item', async () => {
  const { notices, sent, clock } = store()
  const first = await notices.send(needs())
  assert.deepEqual(first, {
    kind: 'needs-you', title: 'Needs you · Acme #36: merge prod hotfix', url: `https://t3.example/${ENV}/mcp%3Alaunch%3Aabc`, notified: true, reason: 'sent',
  })
  assert.deepEqual(sent[0], {
    level: 'warn', title: 'Needs you · Acme #36: merge prod hotfix', category: NEEDS_YOU_CATEGORY, url: first.url,
    body: 'before-merge checks are in the PR body — SUB Acme v2 · #36 prod hotfix',
  })

  assert.equal((await notices.send(needs())).reason, 'duplicate')
  assert.equal((await notices.send(needs({ title: 'pick a colour' }))).reason, 'sent', 'a second item in the same thread is news')
  assert.equal((await notices.send(needs({ threadId: 'mcp:launch:other' }))).reason, 'sent', 'another thread is its own item')
  assert.equal((await notices.send(needs({ title: 'merge it (reworded)', key: 'merge-36' }))).reason, 'sent')
  assert.equal((await notices.send(needs({ title: 'merge it, reworded again', key: 'merge-36' }))).reason, 'duplicate', 'a key names the item')
  clock.t += NEEDS_YOU_DEDUPE_MS
  assert.equal((await notices.send(needs())).reason, 'sent', 'an hour on it can go out again')
})

test('without both ids it opens the PR, else the Dev tab; no project names the thread', async () => {
  const { notices, sent } = store()
  const pr = await notices.send(needs({ environmentId: null }))
  assert.equal(pr.url, 'https://github.com/o/acme/pull/36')
  const plain = await notices.send({ kind: 'needs-you', title: 'paste the API key', threadTitle: 'Stripe setup' })
  assert.equal(plain.url, '/dev')
  assert.equal(plain.title, 'Needs you · Stripe setup: paste the API key')
  assert.equal(sent.at(-1).body, '', 'the thread is already in the title')
})

test('updates are passive, one per thread per 15 minutes, the extras folded into the next', async () => {
  const { notices, sent, clock } = store()
  const first = await notices.send(update('PR #372 opened'))
  assert.equal(first.reason, 'sent')
  assert.deepEqual(sent[0], {
    level: 'info', title: 'Update · Totem: PR #372 opened', category: UPDATE_CATEGORY, url: `https://t3.example/${ENV}/mcp%3Alaunch%3At1`, body: 'Thread notify',
  })
  clock.t += 60_000
  assert.equal((await notices.send(update('CI green'))).reason, 'folded')
  assert.equal((await notices.send(update('review 9/10'))).reason, 'folded')
  assert.equal((await notices.send(update('other thread', { threadId: 'mcp:launch:t2' }))).reason, 'sent', 'the cap is per thread')
  assert.equal(sent.length, 2)

  clock.t = T0 + UPDATE_GAP_MS
  assert.equal((await notices.send(update('PR #372 merged'))).reason, 'sent')
  assert.equal(sent.at(-1).body, 'Thread notify — Also: CI green; review 9/10')
  clock.t += UPDATE_GAP_MS
  await notices.send(update('finished'))
  assert.equal(sent.at(-1).body, 'Thread notify', 'folded lines go out once')
})

test('a push that reached nobody is not remembered, so the next call tries again', async () => {
  const outcomes = [{ ok: false, reason: 'send-failed' }, { ok: true }, { ok: false, reason: 'no-devices' }]
  const { notices } = store({ notify: async (n) => ({ ...n, delivery: outcomes.shift() }) })
  assert.equal((await notices.send(needs())).reason, 'undelivered')
  assert.equal((await notices.send(needs())).reason, 'sent')
  assert.equal((await notices.send(update('x'))).reason, 'sent', 'no devices still lands in the bell')
  const thrown = store({ notify: async () => { throw new Error('boom') } })
  assert.equal((await thrown.notices.send(update('x'))).reason, 'undelivered')
})

test('the update category is passive on both transports; needs-you keeps its sound', () => {
  assert.equal(CATEGORIES[UPDATE_CATEGORY].passive, true)
  assert.equal(CATEGORIES[NEEDS_YOU_CATEGORY].pinned, true)
  const quiet = apnsPayload({ title: 'Update · x: y', category: UPDATE_CATEGORY })
  assert.equal(quiet.aps['interruption-level'], 'passive')
  assert.equal((quiet.aps as any).sound, undefined)
  const loud = apnsPayload({ title: 'Needs you · x: y', category: NEEDS_YOU_CATEGORY })
  assert.equal((loud.aps as any).sound, 'default')
  assert.equal(loud.aps['interruption-level'], undefined)
  assert.equal(JSON.parse(pushPayload({ title: 't', category: UPDATE_CATEGORY })).notification.silent, true)
  assert.equal(JSON.parse(pushPayload({ title: 't', category: UPDATE_CATEGORY, declarative: false })).data.silent, true)
  assert.equal(JSON.parse(pushPayload({ title: 't', category: NEEDS_YOU_CATEGORY })).notification.silent, undefined)
})

async function server(notices, token = TOKEN) {
  const handler = createThreadNotifyIngestHandler({ notices, token: () => token })
  const srv = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    if (isThreadNotifyRequest(req.method, url.pathname) && await handler(req, res, url)) return
    res.writeHead(401); res.end('{"error":"gate"}')
  })
  srv.listen(0, '127.0.0.1')
  await once(srv, 'listening')
  cleanups.push(async () => { srv.close(); await once(srv, 'close') })
  return async (method, payload, headers = {}) => {
    const res = await fetch(`http://127.0.0.1:${(srv.address() as import('node:net').AddressInfo).port}/api/dev/notify`, {
      method, headers: { 'content-type': 'application/json', ...headers }, body: method === 'GET' ? undefined : typeof payload === 'string' ? payload : JSON.stringify(payload),
    })
    return { status: res.status, body: JSON.parse(await res.text()) }
  }
}

test('the route: POST only ahead of the gate, the runs token, and sizes and shapes refused', async () => {
  assert.equal(isThreadNotifyRequest('POST', '/api/dev/notify'), true)
  assert.equal(isThreadNotifyRequest('GET', '/api/dev/notify'), false)
  assert.equal(isThreadNotifyRequest('POST', '/api/dev/notify/x'), false)

  const { notices, sent, file } = store()
  const off = await server(notices, '')
  assert.equal((await off('POST', needs(), { authorization: `Bearer ${TOKEN}` })).status, 404)

  const req = await server(notices)
  assert.equal((await req('POST', needs())).status, 401)
  assert.equal((await req('POST', needs(), { authorization: 'Bearer nope' })).status, 401)
  assert.throws(() => readFileSync(file), 'nothing is written before the token checks out')
  assert.equal((await req('GET', null, { authorization: `Bearer ${TOKEN}` })).status, 401, 'GET is left to the gate')
  const auth = { authorization: `Bearer ${TOKEN}` }
  assert.equal((await req('POST', { ...needs(), detail: 'x'.repeat(9000) }, auth)).status, 413)
  assert.equal((await req('POST', '{nope', auth)).status, 400)
  const bad = await req('POST', { kind: 'later', title: 'x' }, auth)
  assert.equal(bad.status, 400)
  assert.match(bad.body.error, /kind must be one of/)

  const ok = await req('POST', needs(), { 'x-alert-token': TOKEN })
  assert.equal(ok.status, 200)
  assert.equal(ok.body.ok, true)
  assert.equal(ok.body.title, 'Needs you · Acme #36: merge prod hotfix')
  assert.equal(sent.length, 1)
})
