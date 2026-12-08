// The Home event stream's reader (events.ts): parsing, the silence watchdog, the
// backoff, stopping mid-read, and a 401 ending it. Streams are made in memory.
import test from 'node:test'
import assert from 'node:assert/strict'
import { followEvents, parseHomeEvent, HOME_STREAM_SILENT_MS } from './events.ts'

const enc = new TextEncoder()
const tick = () => new Promise((r) => setImmediate(r))

test('an event block parses; comments, other types and bad JSON do not', () => {
  assert.deepEqual(parseHomeEvent('event: health\ndata: {"ha":{"ok":true,"detail":""}}'), { type: 'health', data: { ha: { ok: true, detail: '' } } })
  assert.deepEqual(parseHomeEvent('event: snapshot\r\ndata: {"a":\r\ndata: 1}'), { type: 'snapshot', data: { a: 1 } })
  assert.equal(parseHomeEvent(': ping'), null)
  assert.equal(parseHomeEvent('event: other\ndata: {}'), null)
  assert.equal(parseHomeEvent('event: entity\ndata: {nope'), null)
  assert.equal(parseHomeEvent('data: {}'), null)
})

/** A body the test feeds: push(text), end(), and it ends with an AbortError when its signal aborts. */
function body(signal) {
  let push, end, fail
  const stream = new ReadableStream({
    start(c) {
      push = (t) => c.enqueue(enc.encode(t))
      end = () => c.close()
      fail = (e) => c.error(e)
    },
  })
  signal.addEventListener('abort', () => fail(Object.assign(new Error('aborted'), { name: 'AbortError' })))
  return { response: { status: 200, ok: true, body: stream }, push: (t) => push(t), end: () => end() }
}

function rig() {
  const sleeps = []
  const opens = []
  let clock = 0
  let watchdog = null
  const answers = []
  const r = {
    sleeps, opens, answers,
    advance: (ms) => { clock += ms; watchdog?.() },
    options: {
      sleep: (ms) => { sleeps.push(ms); return Promise.resolve() },
      every: (fn) => { watchdog = fn; return 1 },
      clear: () => { watchdog = null },
      now: () => clock,
      unauthorized: () => Object.assign(new Error('unauthorized'), { auth: true }),
      isFinal: (e) => Boolean(e?.auth),
    },
    open: async (signal) => {
      const next = answers.shift()
      // Nothing scripted: wait, as a fetch would, until aborted.
      if (!next) return new Promise((_, no) => signal.addEventListener('abort', () => no(Object.assign(new Error('aborted'), { name: 'AbortError' }))))
      if (next === 'body') { const b = body(signal); opens.push(b); return b.response }
      opens.push(next)
      if (next instanceof Error) throw next
      return next
    },
  }
  return r
}

test('events arrive in order, split across chunks, and a clean end is a drop that reconnects', async () => {
  const r = rig()
  r.answers.push('body')
  const events = []
  const errors = []
  const f = followEvents(r.open, (e) => events.push(e), { ...r.options, onError: (e) => errors.push(e.message) })
  await tick()
  r.opens[0].push('event: snapshot\ndata: {"n":1}\n\n: ping\n\nevent: hea')
  r.opens[0].push('lth\ndata: {"n":2}\n\n')
  await tick()
  assert.deepEqual(events.map((e) => e.type), ['snapshot', 'health'])
  r.answers.push('body')
  r.opens[0].end()
  await tick(); await tick()
  assert.deepEqual(errors, ['Live updates ended'])
  assert.equal(r.opens.length, 2)
  f.stop()
  await f.done
})

test('a silent socket is dropped by the watchdog and reported as quiet', async () => {
  const r = rig()
  r.answers.push('body')
  const errors = []
  const f = followEvents(r.open, () => {}, { ...r.options, onError: (e) => errors.push(e.message) })
  await tick()
  r.advance(HOME_STREAM_SILENT_MS - 1)
  await tick()
  assert.deepEqual(errors, [])
  r.opens[0].push(': ping\n\n')
  await tick()
  r.advance(HOME_STREAM_SILENT_MS - 1)
  await tick()
  assert.deepEqual(errors, [], 'a ping resets the watchdog')
  r.advance(2)
  await tick(); await tick()
  assert.deepEqual(errors, ['Live updates went quiet'])
  f.stop()
  await f.done
})

test('failures back off 1 s, 2 s, 4 s…, capped at 30 s, and start over after a stream opens', async () => {
  const r = rig()
  for (let i = 0; i < 7; i++) r.answers.push(new Error('offline'))
  r.answers.push('body')
  const f = followEvents(r.open, () => {}, r.options)
  for (let i = 0; i < 20; i++) await tick()
  assert.deepEqual(r.sleeps, [1000, 2000, 4000, 8000, 16000, 30000, 30000])
  r.answers.push(new Error('offline'))
  r.opens.at(-1).end()
  for (let i = 0; i < 6; i++) await tick()
  assert.deepEqual(r.sleeps.slice(7, 9), [1000, 2000])
  f.stop()
  await f.done
})

test('stop while reading ends it: no error, no reconnect, no event after', async () => {
  const r = rig()
  r.answers.push('body')
  const events = []
  const errors = []
  const f = followEvents(r.open, (e) => events.push(e), { ...r.options, onError: (e) => errors.push(e) })
  await tick()
  f.stop()
  await f.done
  assert.deepEqual(errors, [])
  assert.equal(r.opens.length, 1)
  assert.deepEqual(r.sleeps, [])
})

test('a 401 is reported once and ends it', async () => {
  const r = rig()
  r.answers.push({ status: 401, ok: false, body: null })
  const errors = []
  const f = followEvents(r.open, () => {}, { ...r.options, onError: (e) => errors.push(e) })
  await f.done
  assert.equal(errors.length, 1)
  assert.equal(errors[0].auth, true)
  assert.deepEqual(r.sleeps, [])
})
