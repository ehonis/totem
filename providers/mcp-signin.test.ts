// Run with: node --test providers/mcp-signin.test.ts
//
// Signing in to a remote MCP server, as the dialog sees it: the approval happens in
// another tab, so the bridge says how it went (GET /api/mcp/gateway/oauth/status).
// Drives the real routes on a bridge running from a copy of the source tree, with its own
// HOME, data/ and port, against a sign-in server on loopback.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bridgePort, untilListening } from '../scripts/test-bridge.ts'

const REPO = dirname(dirname(fileURLToPath(import.meta.url)))
const SECRET = 'mcp-signin-test-secret'
const TOKEN = 'issued-access-token'
const SKIP = new Set(['node_modules', '.git', 'data', 'secrets', 'mobile', 'desktop', '.env', 'AGENTS.local.md'])

let dir = ''
let app = ''
let base = ''
let child: ChildProcess | undefined
let output = ''
let refuse = false        // the token endpoint turns the code down
// How it answers the next code: whole, cut off mid-body, never, or whole but held back until `release`.
let answer: 'whole' | 'cut' | 'never' | 'hold' = 'whole'
let release = () => {}
let exchanges = 0
let starting: Promise<void> | undefined

const service = createServer((req, res) => {
  const here = `http://127.0.0.1:${(service.address() as AddressInfo).port}`
  const json = (body: unknown, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
  if (req.url === '/.well-known/oauth-authorization-server') return json({ authorization_endpoint: `${here}/authorize`, token_endpoint: `${here}/token`, registration_endpoint: `${here}/register` })
  if (req.url === '/register') return json({ client_id: 'registered' }, 201)
  if (req.url === '/token' && answer !== 'whole') {
    exchanges++
    if (answer === 'hold') release = () => json({ access_token: TOKEN, expires_in: 3600 })
    if (answer === 'cut') { res.writeHead(200, { 'content-type': 'application/json', 'content-length': 500 }); res.write('{"access_'); setTimeout(() => req.socket.destroy(), 50) }
    answer = 'whole'
    return
  }
  if (req.url === '/token') { exchanges++; return refuse ? json({ error: '<img src=x onerror=alert(1)>' }, 400) : json({ access_token: TOKEN, refresh_token: 'issued-refresh', expires_in: 3600 }) }
  return json({ error: 'not found' }, 404)
})

// Takes every call and never answers one.
const silent = createServer(() => {})

async function boot() {
  for (const s of [service, silent]) await new Promise<void>((r) => s.listen(0, '127.0.0.1', r))
  dir = mkdtempSync(join(tmpdir(), 'totem-mcp-signin-'))
  app = join(dir, 'app')
  cpSync(REPO, app, {
    recursive: true, verbatimSymlinks: true,
    filter: (src) => { const rel = relative(REPO, src); return !SKIP.has(rel.split('/')[0]) && !rel.startsWith('web/node_modules') && !rel.startsWith('web/dist') },
  })
  symlinkSync(realpathSync(join(REPO, 'node_modules')), join(app, 'node_modules'))
  // The copy gives a service that never answers a second, not twenty.
  const source = readFileSync(join(app, 'bridge.ts'), 'utf8')
  const quick = source.replace('GATEWAY_OAUTH_TIMEOUT_MS = 20_000', 'GATEWAY_OAUTH_TIMEOUT_MS = 1_000')
  assert.notEqual(quick, source)
  writeFileSync(join(app, 'bridge.ts'), quick)
  mkdirSync(join(app, 'web', 'dist'), { recursive: true })
  writeFileSync(join(app, 'web', 'dist', 'index.html'), '<!doctype html><title>test</title>')
  mkdirSync(join(app, 'data'))
  writeFileSync(join(app, 'data', 'provider-config.json'), JSON.stringify({ defaultProvider: 'codex', enabledProviders: [], mcpMode: 'gateway' }))
  const url = `http://127.0.0.1:${(service.address() as AddressInfo).port}/mcp`
  writeFileSync(join(app, 'data', 'mcp-manifest.json'), JSON.stringify({
    version: 1,
    servers: {
      ...Object.fromEntries(['team-wiki', 'denied', 'refused', 'twice', 'never', 'breaks', 'unsaved', 'raced', 'removed', 'signedout', 'moved'].map((id) => [id, { transport: 'http', url, enabled: true }])),
      silent: { transport: 'http', url: `http://127.0.0.1:${(silent.address() as AddressInfo).port}/mcp`, enabled: true },
    },
  }))
  const home = join(dir, 'user-home')
  mkdirSync(home)
  for (let tries = 0; ; tries++) {
    const port = await bridgePort()
    output = ''
    child = spawn(process.execPath, ['bridge.ts'], {
      cwd: app,
      env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, BRIDGE_PORT: String(port), BRIDGE_SECRET: SECRET, BRIDGE_NO_SCHEDULER: '1', TZ: 'UTC' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout!.on('data', (d) => { output += d })
    child.stderr!.on('data', (d) => { output += d })
    base = `http://127.0.0.1:${port}`
    if (await untilListening(child, port, () => output) === 'up') return
    if (tries >= 4) throw new Error(`no free port after 5 tries:\n${output}`)
  }
}

before(() => (starting = boot()), { timeout: 90_000 })
after(async () => {
  // A setup that timed out may still be starting its bridge.
  await starting?.catch(() => {})
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((r) => child!.once('exit', r))
    child.kill('SIGTERM')
    setTimeout(() => child!.kill('SIGKILL'), 3000).unref()
    await exited
  }
  for (const s of [service, silent]) { s.closeAllConnections(); await new Promise((r) => s.close(r)) }
  if (dir) rmSync(dir, { recursive: true, force: true })
})

const auth = { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' }
const status = async (id: string) => (await fetch(`${base}/api/mcp/gateway/oauth/status?id=${id}`, { headers: auth })).json()
/** Starts a sign-in and gives back the state in the page it opens. */
const start = async (id: string) => {
  const r: any = await (await fetch(`${base}/api/mcp/gateway/oauth/start`, { method: 'POST', headers: auth, body: JSON.stringify({ id }) })).json()
  assert.equal(r.ok, true, JSON.stringify(r))
  return new URL(r.authUrl).searchParams.get('state')!
}
/** The browser tab coming back; it carries no bearer. */
const callback = async (query: Record<string, string>) => {
  const res = await fetch(`${base}/mcp-oauth/callback?${new URLSearchParams(query)}`)
  return { status: res.status, html: await res.text() }
}

test('waits, then says it is connected, and never gives out the state or a token', async () => {
  assert.deepEqual(await status('team-wiki'), { state: 'none' })
  const state = await start('team-wiki')
  assert.deepEqual(await status('team-wiki'), { state: 'waiting' })
  const back = await callback({ state, code: 'the-code' })
  assert.equal(back.status, 200)
  assert.match(back.html, />Team wiki is connected\. You can close this tab\./)
  assert.doesNotMatch(back.html, /gateway/i)
  // The whole answer, so nothing else can ride along.
  assert.deepEqual(await status('team-wiki'), { state: 'done' })
  assert.equal(JSON.parse(readFileSync(join(app, 'secrets', 'gateway-oauth', 'team-wiki.json'), 'utf8')).accessToken, TOKEN)
})

test('the status needs a sign-in', async () => {
  assert.equal((await fetch(`${base}/api/mcp/gateway/oauth/status?id=team-wiki`)).status, 401)
})

test('says the approval was turned down, or that the service refused the code', async () => {
  await callback({ state: await start('denied'), error: 'access_denied' })
  assert.deepEqual(await status('denied'), { state: 'failed', reason: 'denied' })

  refuse = true
  try {
    const back = await callback({ state: await start('refused'), code: 'the-code' })
    assert.equal(back.status, 400)
    assert.doesNotMatch(back.html, /<img/, 'the service’s error is shown as text')
  } finally { refuse = false }
  assert.deepEqual(await status('refused'), { state: 'failed', reason: 'refused' })
  assert.equal(existsSync(join(app, 'secrets', 'gateway-oauth', 'refused.json')), false)
  // Trying again waits again.
  await start('refused')
  assert.deepEqual(await status('refused'), { state: 'waiting' })
})

test('only access_denied reads as turned down', async () => {
  const back = await callback({ state: await start('denied'), error: 'server_error' })
  assert.doesNotMatch(back.html, /denied/)
  assert.deepEqual(await status('denied'), { state: 'failed', reason: 'refused' })
})

test('however the last step breaks off, the dialog hears of it', async () => {
  const failed = { state: 'failed', reason: 'refused' }
  assert.equal((await callback({ state: await start('breaks') })).status, 400)
  assert.deepEqual(await status('breaks'), failed, 'no code')
  for (const how of ['cut', 'never'] as const) {
    const state = await start('breaks')
    answer = how
    assert.equal((await callback({ state, code: 'the-code' })).status, 500)
    assert.deepEqual(await status('breaks'), failed, how)
  }
  // The token arrives and can't be written: a folder sits where its file goes.
  mkdirSync(join(app, 'secrets', 'gateway-oauth', 'unsaved.json', 'in-the-way'), { recursive: true })
  const back = await callback({ state: await start('unsaved'), code: 'the-code' })
  assert.equal(back.status, 500)
  assert.ok(!back.html.includes(TOKEN))
  assert.ok(!back.html.includes('unsaved.json') && !back.html.includes(app), 'nor where it would have gone')
  assert.deepEqual(await status('unsaved'), failed, 'not saved')
  assert.deepEqual(readdirSync(join(app, 'secrets', 'gateway-oauth')).filter((f) => f.endsWith('.tmp')), [], 'and no copy of the token stays behind')
})

test('two callbacks at once get one exchange, and the second does not undo the first', async () => {
  const state = await start('raced')
  const before = exchanges
  answer = 'hold'
  const first = callback({ state, code: 'the-code' })
  while (exchanges === before) await new Promise((r) => setTimeout(r, 10))
  assert.equal((await callback({ state, code: 'the-code' })).status, 400)
  assert.equal((await callback({ state, error: 'access_denied' })).status, 400)
  assert.equal(exchanges, before + 1)
  assert.deepEqual(await status('raced'), { state: 'waiting' }, 'the exchange is still out')
  release()
  assert.equal((await first).status, 200)
  assert.deepEqual(await status('raced'), { state: 'done' })
})

test('a server removed, signed out or moved while its code is exchanged gets no token', async () => {
  const post = (path: string, body: object) => fetch(`${base}${path}`, { method: 'POST', headers: auth, body: JSON.stringify(body) })
  const manifest = join(app, 'data', 'mcp-manifest.json')
  const ways: Record<string, () => unknown> = {
    removed: () => post('/api/mcp/remove', { id: 'removed' }),
    signedout: () => post('/api/mcp/gateway/oauth/reset', { id: 'signedout' }),
    moved: () => { const m = JSON.parse(readFileSync(manifest, 'utf8')); m.servers.moved.url += '-elsewhere'; writeFileSync(manifest, JSON.stringify(m)) },
  }
  for (const [id, end] of Object.entries(ways)) {
    const state = await start(id)
    const pending = await start(id)  // a second tab, still open
    const before = exchanges
    answer = 'hold'
    const back = callback({ state, code: 'the-code' })
    while (exchanges === before) await new Promise((r) => setTimeout(r, 10))
    await end()
    release()
    assert.equal((await back).status, 400, id)
    assert.equal(existsSync(join(app, 'secrets', 'gateway-oauth', `${id}.json`)), false, id)
    assert.equal((await callback({ state: pending, code: 'the-code' })).status, 400, `${id}: the other tab`)
    assert.equal(existsSync(join(app, 'secrets', 'gateway-oauth', `${id}.json`)), false, `${id}: the other tab`)
  }
})

test('a service that never answers ends the start instead of holding the dialog', async () => {
  const r = await (await fetch(`${base}/api/mcp/gateway/oauth/start`, { method: 'POST', headers: auth, body: JSON.stringify({ id: 'silent' }) })).text()
  assert.match(r, /timed out/)
})

test('a state Totem never gave out changes nothing, and a used one works once', async () => {
  const state = await start('twice')
  const before = exchanges
  assert.equal((await callback({ state: 'forged', code: 'x' })).status, 400)
  assert.equal((await callback({ state: 'forged', error: 'access_denied' })).status, 400)
  assert.equal(exchanges, before)
  assert.deepEqual(await status('twice'), { state: 'waiting' })
  assert.deepEqual(await status('never'), { state: 'none' })

  assert.equal((await callback({ state, code: 'the-code' })).status, 200)
  assert.equal((await callback({ state, code: 'the-code' })).status, 400)
  assert.equal(exchanges, before + 1)
  assert.deepEqual(await status('twice'), { state: 'done' })
})

test('an older tab does not decide the newest sign-in', async () => {
  const older = await start('never')
  await start('never')
  await callback({ state: older, error: 'access_denied' })
  assert.deepEqual(await status('never'), { state: 'waiting' })
})

test('the page a sign-in lands on repeats nothing it was sent', async () => {
  const state = await start('denied')
  const back = await callback({ state, error: '<script>alert(1)</script>', code: 'the-code' })
  assert.doesNotMatch(back.html, /script|the-code/)
  assert.ok(!back.html.includes(state))
})

test('with no public address everything goes to localhost, and the last page can be pasted back', async () => {
  const started: any = await (await fetch(`${base}/api/mcp/gateway/oauth/start`, { method: 'POST', headers: auth, body: JSON.stringify({ id: 'team-wiki' }) })).json()
  const port = new URL(base).port
  const redirect = `http://localhost:${port}/mcp-oauth/callback`
  assert.equal(new URL(started.authUrl).searchParams.get('redirect_uri'), redirect)
  assert.deepEqual([started.returns, started.redirectHost, started.redirectPort], [false, 'localhost', port])
  const state = new URL(started.authUrl).searchParams.get('state')!
  const finish = async (body: object): Promise<any> => (await fetch(`${base}/api/sign-in/finish`, { method: 'POST', headers: auth, body: JSON.stringify(body) })).json()
  const address = `${redirect}?code=the-code&state=${state}`
  assert.equal((await fetch(`${base}/api/sign-in/finish`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'mcp', id: 'team-wiki', address }) })).status, 401)
  const before = exchanges
  // Another dialog's box, another kind of sign-in, no box at all, not an address: refused, and not used up.
  for (const body of [{ kind: 'mcp', id: 'twice', address }, { kind: 'gmail', id: 'team-wiki', address }, { kind: 'mcp', address }, { kind: 'mcp', id: 'team-wiki', address: 'https://example.com/' }]) {
    const no = await finish(body)
    assert.equal(no.ok, false, JSON.stringify(body))
    assert.ok(!no.message.includes(state))
  }
  assert.equal(exchanges, before)
  assert.equal((await finish({ kind: 'mcp', id: 'team-wiki', address })).ok, true)
  assert.equal((await finish({ kind: 'mcp', id: 'team-wiki', address })).ok, false, 'once')
  assert.equal(exchanges, before + 1)
  assert.ok(!output.includes(state) && !output.includes('the-code') && !output.includes(TOKEN), 'the log has none of it')
})
