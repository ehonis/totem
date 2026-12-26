import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHolds } from './questions.ts'
import { createSecretRequests, sweepSecretFiles } from './secrets.ts'
import { applyEvent } from './turn.ts'
import { normalizePart } from './store.ts'
import { callBrowserTool } from '../browser/tools.ts'

const input = { label: 'Test key', reason: 'Connect the test app', delivery: 'file' }
const password = { ...input, delivery: 'secretRef', url: 'https://example.org/login' }
function setup(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'totem-private-test-'))
  const controller = new AbortController()
  const events = []
  const holds = createHolds()
  const secrets = createSecretRequests({
    dir, browser: true, local: true, signal: controller.signal, hold: holds.hold,
    emit: secret => events.push({ type: 'secret', secret }), ...options,
  })
  t.after(() => { secrets.close(); rmSync(dir, { force: true, recursive: true }) })
  const request = (args, gone = new AbortController()) => secrets.request(args, gone.signal)
  const answer = (values, partId = events.at(-1).secret.id) => secrets.answer({ partId, action: 'provide', values })
  return { request, answer, secrets, events, controller, dir, holds }
}

test('only metadata survives replay, a multi-field answer is atomic and files are private until the run ends', async t => {
  const { request, answer, events, controller, dir, holds, secrets } = setup(t)
  const wait = request({ ...input, fields: [
    { name: 'user', label: 'Username', secret: false }, { name: 'key', label: 'Key' }, { name: 'pin', label: 'PIN', optional: true },
  ] })
  assert.ok(holds.held)
  assert.equal(answer({}, 'other'), false)
  for (const values of [{ user: 'u' }, { user: 'u', key: 'a\nb' }, { user: 'u', key: 'k', more: 'm' }]) {
    assert.throws(() => answer(values), { status: 400 })
  }
  assert.deepEqual(readdirSync(dir), [])
  const values = { user: 'sample-account', key: '  private-test-key  ' }
  assert.ok(answer(values))
  assert.equal(answer(values), false)
  assert.equal(holds.held, false)
  const result = await wait
  const { files } = JSON.parse(result.content[0].text)
  assert.deepEqual(Object.keys(files), ['user', 'key'])
  for (const [name, value] of Object.entries(values)) {
    assert.equal(statSync(files[name]).mode & 0o777, 0o600)
    assert.equal(readFileSync(files[name], 'utf8'), value)
  }
  const msg = { role: 'assistant', parts: [], content: '' }
  for (const event of events) applyEvent(msg, event)
  assert.equal(msg.parts.length, 1)
  const saved = normalizePart({ ...msg.parts[0], values, files })
  assert.equal(saved.status, 'provided')
  assert.equal(secrets.redact('echo: ' + values.key), 'echo: •••')
  assert.equal(secrets.redactFields({ path: files.key }).path, '•••')
  assert.equal(secrets.redact('/home/sample-account/file'), '/home/sample-account/file')
  assert.doesNotMatch(JSON.stringify({ saved, events, result }), /private-test-key|sample-account/)
  assert.ok(!JSON.stringify(saved).includes(dir))
  utimesSync(files.user, new Date(0), new Date(0))
  sweepSecretFiles(dir)
  assert.equal(readdirSync(dir).length, 1)
  controller.abort()
  assert.deepEqual(readdirSync(dir), [])
})

test('decline, disconnect and stop settle once with no message fallback', async t => {
  const { request, secrets, holds, events, answer, controller } = setup(t)
  const one = request(input)
  assert.throws(() => request(input), /waiting/)
  assert.equal(secrets.answer({ partId: events[0].secret.id, action: 'decline' }), true)
  assert.match((await one).content[0].text, /declined/)
  const gone = new AbortController()
  const two = request(input, gone)
  gone.abort()
  assert.ok((await two).isError)
  const three = request(input)
  controller.abort()
  assert.ok((await three).isError)
  assert.equal(answer({ value: 'late' }), false)
  assert.equal(holds.held, false)
  assert.deepEqual(events.map(e => e.secret.status), ['pending', 'declined', 'pending', 'expired', 'pending', 'expired'])
  assert.throws(() => request(input), /ended/)
})

test('password refs are run-bound and single-use, including on a browser error', async t => {
  const { request, answer, secrets, events } = setup(t)
  const other = setup(t, { local: false, browser: false })
  assert.throws(() => other.request(input), /another computer/)
  assert.throws(() => other.request(password), /unavailable/)
  assert.throws(() => request({ ...password, url: 'javascript:void(0)' }), /HTTPS/)
  assert.throws(() => request({ ...input, fields: [{ name: 'constructor', label: 'bad' }] }), /unique/)
  const wait = request(password)
  answer({ value: 'test-password' })
  const result = await wait
  const { secretRef } = JSON.parse(result.content[0].text)
  assert.equal(other.secrets.consume(secretRef), undefined)
  let received
  const manager = { fillPassword: async (_key, _args, secret) => { received = secret; throw new Error(secret.value) } }
  const use = () => callBrowserTool(manager, 'preview_type', { selector: '#password', secretRef }, secrets)
  const failed = await use()
  assert.deepEqual(received, { origin: 'https://example.org', value: 'test-password' })
  assert.ok(failed.isError)
  assert.doesNotMatch(JSON.stringify({ events, result, failed }), /test-password/)
  assert.equal(secrets.consume(secretRef), undefined)
})

test('masked values redact longest first across streamed chunks without replacing digits inside numbers', async t => {
  const { request, answer, secrets } = setup(t)
  const wait = request({ ...input, fields: ['key', 'other', 'pin'].map(name => ({ name, label: name })) })
  answer({ key: 'prefix', other: 'prefix-longer', pin: '1' })
  await wait
  assert.equal(secrets.delta('Key: prefix'), '')
  assert.equal(secrets.delta('-longer\nPIN: 1 on port 8181'), 'Key: •••\n')
  assert.equal(secrets.delta(), 'PIN: ••• on port 8181')
})
