// Run with: node --test home/token.test.ts
// The HA token never leaves the server (docs/home-design.md invariant 2): not in a
// route's answer, an SSE event, a tool result, an error, a log line or a
// source-health record. HA is made to echo the token back in every error it can
// send, and everything Totem produces is captured and searched for it. The fake's
// token has no shape chat/redact.ts knows, so only the client's own scrub can
// take it out.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createHomeClient } from './client.ts'
import { createHomeService } from './service.ts'
import { createHomeHttpHandler } from './http.ts'
import { createHomeMcpTools } from './mcp.ts'
import { fakeError, startFakeHa } from './testing/fake-ha.ts'
import { createSourceRuns } from '../sources/store.ts'

let fake
const S: Record<string, any> = { captured: [] }
const keep = (label, value) => S.captured.push(`${label}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)

before(async () => {
  fake = await startFakeHa()
  assert.doesNotMatch(fake.token, /[A-Z]/, 'the token must not be one redactTokens would catch on its own')
  // HA echoes the token in every kind of error it can send.
  fake.onService('script.leaky', () => { throw new Error(`template failed for ${fake.token}`) })
  fake.onCommand('leaky/command', () => { throw fakeError('home_assistant_error', `cannot use token ${fake.token}`) })
  // sources/store.ts is untyped yet (its inferred options leave out `file`).
  S.runs = createSourceRuns({ file: ':memory:', log: (...a) => keep('runs log', a.join(' ')) } as any)
  const log = (...a) => keep('log', a.map(String).join(' '))
  S.client = createHomeClient({ url: () => fake.url, token: () => fake.token, runs: S.runs, log, pingEveryMs: 0, backoff: { min: 20, max: 40 } })
  S.service = createHomeService({ client: S.client, log })
  S.tools = createHomeMcpTools({ service: S.service })
  const handler = createHomeHttpHandler({ service: S.service, configured: () => S.client.configured(), log, heartbeatMs: 20 })
  S.server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x')
    await handler(req, res, url, url.pathname)
  })
  await new Promise<void>((resolve) => S.server.listen(0, '127.0.0.1', resolve))
  S.base = `http://127.0.0.1:${(S.server.address() as import('node:net').AddressInfo).port}`
})

after(async () => {
  await S.service.stop()
  S.server.closeAllConnections()
  await new Promise((resolve) => S.server.close(resolve))
  await fake.close()
})

async function route(path, { method = 'GET', body }: { method?: string; body?: any } = {}) {
  const r = await fetch(`${S.base}${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
  const text = await r.text()
  keep(`${method} ${path} ${r.status}`, `${JSON.stringify([...r.headers])} ${text}`)
  return { status: r.status, text }
}

async function caught(label, fn) {
  try { keep(label, await fn()) } catch (e) { keep(`${label} threw`, `${e?.message} ${e?.code} ${e?.stack}`) }
}

test('the token appears nowhere Totem writes', async () => {
  // Routes, the happy paths and the failing ones.
  await route('/api/home/status')
  await route('/api/home/snapshot')
  await route('/api/home/automations')
  await route('/api/home/automations/1700000000001')
  const leaky = await route('/api/home/call', { method: 'POST', body: { domain: 'script', service: 'leaky' } })
  assert.equal(leaky.status, 400)
  assert.match(leaky.text, /template failed for \[redacted\]/, 'HA’s message comes through, scrubbed')
  await route('/api/home/call', { method: 'POST', body: { domain: 'homeassistant', service: 'restart' } })

  // SSE: the snapshot and a delta.
  const controller = new AbortController()
  const r = await fetch(`${S.base}/api/home/events`, { signal: controller.signal })
  const reader = r.body.getReader()
  let sse = ''
  fake.setState('light.desk_lamp', 'off')
  while (!/event: entity/.test(sse) || !/: ping/.test(sse)) sse += new TextDecoder().decode((await reader.read()).value)
  controller.abort()
  keep('sse', sse)

  // Tools, and their errors.
  await caught('tool get_state', () => S.tools.totem_home_get_state({ entityId: 'media_player.voice_pe' }))
  await caught('tool list', () => S.tools.totem_home_list_entities({}))
  await caught('tool call leaky', () => S.tools.totem_home_call_service({ domain: 'script', service: 'leaky' }))
  await caught('tool automations', () => S.tools.totem_home_list_automations({ withConfig: true }))

  // A WS command whose error echoes the token, and a REST 401.
  await caught('ws leaky', () => S.client.command('leaky/command'))
  fake.rejectAuth = true
  await caught('rest refused', () => S.client.states())
  // HA drops us and refuses the token on the way back: a failed connect run.
  fake.dropConnections()
  await new Promise((resolve) => setTimeout(resolve, 150))
  await caught('reconnect refused', () => S.client.connect())
  fake.rejectAuth = false
  await route('/api/home/status')

  // Source health: every run and the folded health.
  keep('runs', S.runs.runs('home-assistant', { limit: 500 }))
  keep('health', S.runs.health())

  const all = S.captured.join('\n')
  assert.ok(all.includes('[redacted]'), 'the echoes were captured')
  assert.ok(S.runs.runs('home-assistant', { limit: 500 }).some((run) => !run.ok), 'failed runs were recorded')
  assert.equal(all.includes(fake.token), false, `the token leaked:\n${S.captured.filter((l) => l.includes(fake.token)).join('\n').slice(0, 2000)}`)
})
