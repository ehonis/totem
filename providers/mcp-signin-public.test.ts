// Run with: node --test providers/mcp-signin-public.test.ts
//
// Signing in when Totem has a public https address: the service sends the browser there,
// on a path of the server's own, and a service that won't is asked again with localhost.
// The sign-in services are stand-ins on loopback, one per path of a single server. The
// public address is never called: the tests play the browser and load its path here.
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, get } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeTree, shadowCheckout, startBridge } from '../scripts/test-bridge.ts'

const SECRET = 'mcp-signin-public-secret'
const PUBLIC = 'https://totem.example.com'
const root = mkdtempSync(join(tmpdir(), 'totem-mcp-public-'))
const tokenFile = (id: string) => join(root, 'secrets', 'gateway-oauth', `${id}.json`)
const saved = (id: string) => JSON.parse(readFileSync(tokenFile(id), 'utf8'))

interface Service {
  /**
   * What registering an https address gets: taken, a 400, a 201 without the address, or a 503.
   * `forgets` and `rewrites` answer without the address whatever it is, localhost too.
   */
  register: 'any' | 'refused' | 'dropped' | 'busy' | 'none' | 'forgets' | 'rewrites'
  issuer?: string
  sendsIssuer?: boolean
}
const services: Record<string, Service> = {}
let registered: { service: string; redirect: string }[] = []
let exchanged: { service: string; redirect: string; client: string; auth: string }[] = []

const idp = createServer(async (req, res) => {
  const here = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`
  const [, name, ...rest] = new URL(req.url!, here).pathname.split('/')
  const path = rest.join('/')
  let body = ''
  for await (const chunk of req) body += chunk
  const json = (value: unknown, status = 200, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(value)) }
  const s = services[name]
  if (path === 'mcp') return json({}, 401, { 'www-authenticate': `Bearer resource_metadata="${here}/${name}/resource"` })
  if (path === 'resource') return json({ resource: `${here}/${name}/mcp`, authorization_servers: [`${here}/${name}`] })
  if (path === '.well-known/oauth-authorization-server') {
    return json({
      issuer: s.issuer ?? `${here}/${name}`, authorization_endpoint: `${here}/${name}/authorize`, token_endpoint: `${here}/${name}/token`,
      ...(s.register === 'none' ? {} : { registration_endpoint: `${here}/${name}/register` }),
      ...(s.sendsIssuer ? { authorization_response_iss_parameter_supported: true } : {}),
    })
  }
  if (path === 'register') {
    const redirect = JSON.parse(body).redirect_uris[0]
    registered.push({ service: name, redirect })
    const open = redirect.startsWith('https:')
    if (open && s.register === 'refused') return json({ error: 'invalid_redirect_uri' }, 400)
    if (s.register === 'busy') return json({}, 503)
    return json({ client_id: `${name}-${registered.length}`, client_secret: 'issued-secret', redirect_uris: s.register === 'rewrites' ? ['http://localhost/mcp-oauth/callback'] : s.register === 'forgets' || (open && s.register === 'dropped') ? [] : [redirect] }, 201)
  }
  if (path === 'token') {
    const p = new URLSearchParams(body)
    exchanged.push({ service: name, redirect: p.get('redirect_uri')!, client: p.get('client_id')!, auth: req.headers.authorization || '' })
    return json({ access_token: `token-from-${name}`, refresh_token: 'issued-refresh', expires_in: 3600, scope: 'https://www.googleapis.com/auth/calendar' })
  }
  return json({ error: 'not found' }, 404)
})

let bridge: Awaited<ReturnType<typeof startBridge>>
let idpUrl = ''
const manifest = join(root, 'data', 'mcp-manifest.json')
const NAMES = ['wiki', 'notes', 'legacy', 'picky', 'drops', 'own', 'busy', 'issuer', 'evil', 'pointed', 'away', 'forgets', 'rewrites']

const post = async (path: string, body: object, method = 'POST') => {
  const r = await fetch(`${bridge.base}${path}`, { method, headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return r.json() as any
}
const setPublic = (url: string | null) => post('/api/integrations', { values: { PUBLIC_URL: url } }, 'PUT')

before(async () => {
  await new Promise<void>((r) => idp.listen(0, '127.0.0.1', r))
  idpUrl = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`
  shadowCheckout(root)
  for (const d of ['data', 'secrets', 'user-home']) mkdirSync(join(root, d))
  writeFileSync(join(root, 'data', 'provider-config.json'), JSON.stringify({ defaultProvider: 'codex', enabledProviders: [], mcpMode: 'gateway' }))
  writeFileSync(manifest, JSON.stringify({ version: 1, servers: Object.fromEntries(NAMES.map((id) => [id, { transport: 'http', url: `${idpUrl}/${id}/mcp`, enabled: true }])) }))
  writeFileSync(join(root, 'secrets', 'google.json'), JSON.stringify({ installed: { client_id: 'cid', client_secret: 'sec', token_uri: `${idpUrl}/google/token`, auth_uri: `${idpUrl}/google/authorize` } }))
  bridge = await startBridge(root, { HOME: join(root, 'user-home'), BRIDGE_SECRET: SECRET, TZ: 'UTC', GOOGLE_OAUTH_CREDENTIALS: join(root, 'secrets', 'google.json') })
}, { timeout: 90_000 })
after(async () => {
  await bridge?.stop()
  idp.closeAllConnections()
  await new Promise((r) => idp.close(r))
  await removeTree(root)
})
beforeEach(async () => {
  for (const id of [...NAMES, 'google']) services[id] = { register: 'any' }
  registered = []; exchanged = []
  await setPublic(PUBLIC)
})

/** Starts a sign-in and gives back what its page was asked for. */
const start = async (id: string, more = {}) => {
  const r = await post('/api/mcp/gateway/oauth/start', { id, ...more })
  assert.equal(r.ok, true, JSON.stringify(r))
  const q = new URL(r.authUrl).searchParams
  return { ...r, state: q.get('state')!, redirect: q.get('redirect_uri')!, client: q.get('client_id')! }
}
/** The browser coming back to `redirect`: any browser, with no sign-in of ours. */
const comeBack = async (redirect: string, query: Record<string, string>) => {
  const res = await fetch(`${bridge.base}${new URL(redirect).pathname}?${new URLSearchParams(query)}`)
  return { status: res.status, headers: res.headers, html: await res.text() }
}
const signIn = async (id: string, more = {}) => {
  const s = await start(id, more)
  assert.equal((await comeBack(s.redirect, { state: s.state, code: 'the-code' })).status, 200)
  return s
}
const local = () => `http://localhost:${bridge.port}/mcp-oauth/callback`
const own = (id: string) => `${PUBLIC}/mcp-oauth/callback/${id}`

test('registers and sends the public address, and finishes in whichever browser comes back', async () => {
  const s = await start('wiki')
  assert.equal(s.redirect, own('wiki'))
  assert.equal(s.returns, true)
  assert.deepEqual(registered, [{ service: 'wiki', redirect: own('wiki') }])
  const back = await comeBack(s.redirect, { state: s.state, code: 'the-code' })
  assert.equal(back.status, 200)
  assert.equal(exchanged[0].redirect, own('wiki'), 'the exchange names the same address')
  assert.equal(saved('wiki').accessToken, 'token-from-wiki')
  assert.equal(statSync(tokenFile('wiki')).mode & 0o777, 0o600)

  // Nothing of it stays in a cache, a referrer, a title, the page or the log.
  assert.equal(back.headers.get('cache-control'), 'no-store')
  assert.equal(back.headers.get('referrer-policy'), 'no-referrer')
  assert.match(back.html, /<title>Connected<\/title>/)
  for (const secret of [s.state, 'the-code', 'token-from-wiki', 'issued-secret', 'issued-refresh']) {
    assert.ok(!back.html.includes(secret) && !bridge.output().includes(secret), secret)
  }
  // The next one reuses the client.
  assert.equal((await signIn('wiki')).client, s.client)
  assert.equal(registered.length, 1)
})

test('a replayed, forged or swapped state is refused and exchanges nothing', async () => {
  const wiki = await start('wiki')
  const notes = await start('notes')
  // Each other's state on the other's address.
  assert.equal((await comeBack(notes.redirect, { state: wiki.state, code: 'the-code' })).status, 400)
  assert.equal((await comeBack(local(), { state: notes.state, code: 'the-code' })).status, 400)
  assert.equal((await comeBack(wiki.redirect, { state: 'forged', code: 'the-code' })).status, 400)
  assert.equal(exchanged.length, 0)
  // Being tried in the wrong place used them up.
  assert.equal((await comeBack(wiki.redirect, { state: wiki.state, code: 'the-code' })).status, 400)
  const again = await signIn('wiki')
  assert.equal((await comeBack(again.redirect, { state: again.state, code: 'the-code' })).status, 400)
  assert.equal(exchanged.length, 1)
  assert.equal(await fetch(`${bridge.base}/api/mcp/gateway/oauth/status?id=notes`, { headers: { authorization: `Bearer ${SECRET}` } }).then((r) => r.json()).then((r: any) => r.state), 'failed')
})

test('an address that only looks like the callback, or like none at all, is not one', async () => {
  const s = await start('wiki')
  // As written: fetch would tidy the dots away first.
  const raw = (path: string) => new Promise<number>((done, fail) => {
    get({ host: '127.0.0.1', port: bridge.port, path, timeout: 5_000 }, (res) => { res.resume(); done(res.statusCode!) })
      .on('timeout', function () { this.destroy(new Error(`no answer: ${path}`)) }).on('error', fail)
  })
  for (const path of ['/mcp-oauth/callback/..', '/mcp-oauth/callback/%2e%2e', '//[/mcp-oauth/callback']) {
    assert.ok(await raw(`${path}?state=${s.state}&code=the-code`) < 500, path)
  }
  assert.doesNotMatch(bridge.output(), /sign-in callback failed|unhandled/)
  assert.equal((await comeBack(s.redirect, { state: s.state, code: 'the-code' })).status, 200, 'the sign-in is still good')
})

test('an answer that names another service is refused, and so is a missing name once promised', async () => {
  const at = `${idpUrl}/issuer`
  let s = await start('issuer')
  assert.equal((await comeBack(s.redirect, { state: s.state, code: 'the-code', iss: `${idpUrl}/evil` })).status, 400)
  services.issuer.sendsIssuer = true
  s = await start('issuer')
  assert.equal((await comeBack(s.redirect, { state: s.state, code: 'the-code' })).status, 400)
  assert.equal(exchanged.length, 0)
  s = await start('issuer')
  assert.equal((await comeBack(s.redirect, { state: s.state, code: 'the-code', iss: `${at}/` })).status, 200)
})

for (const [id, how] of [['picky', 'refused'], ['drops', 'dropped']] as const) {
  test(`a service that ${how === 'refused' ? 'refuses' : 'leaves out'} the public address gets localhost, and is not asked again`, async () => {
    services[id].register = how
    const s = await signIn(id)
    assert.equal(s.redirect, local())
    assert.equal(s.returns, false)
    assert.deepEqual(registered.map((r) => r.redirect), [own(id), local()])
    assert.equal((await start(id)).client, s.client)
    assert.equal(registered.length, 2)
    // Another public address is worth asking about.
    services[id].register = 'any'
    await setPublic('https://other.example.com')
    assert.equal((await start(id)).redirect, `https://other.example.com/mcp-oauth/callback/${id}`)
  })
}

for (const how of ['forgets', 'rewrites'] as const) {
  test(`a service that ${how} any address it is given still signs in on localhost`, async () => {
    services[how].register = how
    await setPublic(null)
    assert.equal((await start(how)).redirect, local())
    // Turned down in public, it falls back, and the fallback is not turned down too.
    await setPublic(PUBLIC)
    registered = []
    const s = await signIn(how)
    assert.deepEqual([s.redirect, saved(how).accessToken], [local(), `token-from-${how}`])
    assert.deepEqual(registered.map((r) => r.redirect), [own(how), local()])
    assert.equal((await signIn(how, { redirect: 'localhost' })).redirect, local())
  })
}

test('the owner can go without the public address when the service refused it on its own page', async () => {
  await start('notes')
  const s = await signIn('notes', { redirect: 'localhost' })
  assert.equal(s.redirect, local())
  assert.equal((await start('notes')).redirect, local(), 'and it stays that way')
})

test('a client from before keeps working until its owner signs in again', async () => {
  // A token file as Totem wrote it: no redirect in it.
  const before = { serverId: 'legacy', resource: `${idpUrl}/legacy/mcp`, tokenEndpoint: `${idpUrl}/legacy/token`, clientId: 'old-client', clientSecret: 'old-secret', scope: '', accessToken: 'old', refreshToken: 'old-refresh', expiresAt: 0 }
  mkdirSync(join(root, 'secrets', 'gateway-oauth'), { recursive: true })
  writeFileSync(tokenFile('legacy'), JSON.stringify(before))
  // The service can't register anything right now: the old client, where it was registered.
  services.legacy.register = 'busy'
  const s = await start('legacy')
  assert.deepEqual([s.client, s.redirect], ['old-client', local()])
  assert.deepEqual(saved('legacy'), before, 'starting changes nothing')
  services.legacy.register = 'any'
  const next = await start('legacy')
  assert.notEqual(next.client, 'old-client')
  assert.equal(next.redirect, own('legacy'))
  assert.deepEqual(saved('legacy'), before, 'nor does one that was never finished')
  // Without a public address it is used as it is.
  await setPublic(null)
  registered = []
  assert.deepEqual([(await start('legacy')).client, registered.length], ['old-client', 0])
})

test('an app of the owner’s own keeps the address it was made with', async () => {
  services.own.register = 'none'
  const ask = await post('/api/mcp/gateway/oauth/start', { id: 'own' })
  assert.deepEqual([ask.code, ask.redirectUri], ['needs-client-credentials', own('own')])
  await setPublic(null)
  assert.equal((await post('/api/mcp/gateway/oauth/start', { id: 'own' })).redirectUri, local())
  const s = await signIn('own', { clientId: 'my-app', clientSecret: 'my-secret' })
  assert.equal(s.ownClient, true)
  await setPublic(PUBLIC)
  const again = await start('own')
  assert.deepEqual([again.client, again.redirect, again.ownClient], ['my-app', local(), true])
})

test('a server pointed at another service does not send it the old one’s client', async () => {
  await signIn('pointed')
  const m = JSON.parse(readFileSync(manifest, 'utf8'))
  m.servers.pointed.url = `${idpUrl}/evil/mcp`
  writeFileSync(manifest, JSON.stringify(m))
  const s = await signIn('pointed')
  assert.match(s.client, /^evil-/)
  const sent = exchanged.find((x) => x.service === 'evil')!
  assert.equal(sent.client, s.client)
})

test('an address saved without its https:// is an https one', async () => {
  const returns = async () => (await post('/api/integrations', { values: {} }, 'PUT')).publicUrlReturns
  await setPublic(new URL(PUBLIC).host)
  const s = await start('away')
  assert.deepEqual([s.redirect, s.returns, await returns()], [own('away'), true, true])
  await setPublic(`localhost:${bridge.port}`)
  assert.deepEqual([(await start('away')).redirect, await returns()], [local(), false])
})

test('an http or a broken public address is as good as none', async () => {
  for (const url of ['http://totem.example.com', 'not an address', null]) {
    await setPublic(url)
    const s = await start('away')
    assert.deepEqual([s.redirect, s.returns, s.redirectHost, s.redirectPort], [local(), false, 'localhost', String(bridge.port)], String(url))
    assert.equal((await post('/api/integrations', { values: {} }, 'PUT')).publicUrlReturns, false)
  }
})

test('Google goes to the public address only when switched on, and never with a Desktop client', async () => {
  const google = async (path: string, body: object) => new URL((await post(path, body)).authUrl).searchParams
  const starts = { '/api/calendar/accounts/auth': '/gcal-oauth/callback', '/api/gmail/accounts/auth': '/gmail-oauth/callback', '/api/drive/accounts/auth': '/drive-oauth/callback' }
  const settings = async () => (await post('/api/integrations', { values: {} }, 'PUT')).googleRedirect
  const all = async (prefix: string, why: string) => {
    for (const [path, at] of Object.entries(starts)) assert.equal((await google(path, { label: 'work' })).get('redirect_uri'), prefix + at, why)
  }
  const localhost = `http://localhost:${bridge.port}`
  await all(localhost, 'off')
  const g = await settings()
  assert.deepEqual([g.on, g.client], [false, 'desktop'])
  assert.deepEqual(g.addresses, ['/gcal-oauth/callback', '/gmail-oauth/callback', '/drive-oauth/callback', '/youtube-oauth/callback'].map((p) => PUBLIC + p))
  await post('/api/integrations', { values: { GOOGLE_PUBLIC_REDIRECT: 'true' } }, 'PUT')
  await all(localhost, 'a Desktop client')
  writeFileSync(join(root, 'secrets', 'google.json'), readFileSync(join(root, 'secrets', 'google.json'), 'utf8').replace('"installed"', '"web"'))
  assert.deepEqual([(await settings()).on, (await settings()).client], [true, 'web'])
  await all(PUBLIC, 'on')
  await post('/api/integrations', { values: { GOOGLE_PUBLIC_REDIRECT: null } }, 'PUT')
  await all(localhost, 'off, with a client that could')
  await post('/api/integrations', { values: { GOOGLE_PUBLIC_REDIRECT: 'true' } }, 'PUT')
  await setPublic(null)
  await all(localhost, 'no public address')
  assert.deepEqual((await settings()).addresses, [])
})

test('a Google calendar sign-in is used up once, bound to its label, and pasted back', async () => {
  const r = await post('/api/calendar/accounts/auth', { label: 'side' })
  const state = new URL(r.authUrl).searchParams.get('state')!
  const address = `http://localhost:${bridge.port}/gcal-oauth/callback?state=${state}&code=the-code`
  assert.equal((await post('/api/sign-in/finish', { kind: 'calendar', id: 'other', address })).ok, false)
  assert.equal(exchanged.length, 0)
  const [a, b] = await Promise.all([0, 1].map(() => post('/api/sign-in/finish', { kind: 'calendar', id: 'side', address })))
  assert.deepEqual([a.ok, b.ok].sort(), [false, true])
  assert.equal(exchanged.length, 1)
})
