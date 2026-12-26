// Run with: node --test x/x.test.ts
//
// The X reader reads; it never acts. These check what that rests on: the tool list
// (only the sign-in), the browser's request policy for X (only GETs to X leave a
// page), readPage keeping only the page's own GET answers, the source (no clicks,
// typing or posts, in x/ and in the Feed sources that use it), the sign-in file
// (X's cookies only, 0600, denied to Claude's file tools and scanned by the change
// flow), a sign-out ending the session and asking once, and the hourly budget.
import test from 'node:test'
import vm from 'node:vm'
import net from 'node:net'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rename, rm, stat, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { readOnlyRequestDecision } from '../browser/read-only.ts'
import { createReadPage } from '../browser/read-page.ts'
import { X_DATA_RESPONSE, X_HOSTS, normalizeHandle, signedOutPath } from './urls.ts'
import { createXReader, sessionCookie, xOnly } from './reader.ts'
import { createXMcpTools } from './mcp.ts'
import { x } from '../mcp/registry/x.ts'
import { postsFromPage, postsFromResponses } from './parse.ts'
import { claudeSecretDenyRules } from '../providers/instances.ts'
import { collectSecrets } from '../dev/change.ts'

const HERE = import.meta.dirname
const ROOT = join(HERE, '..')
const FAR = Math.floor(Date.now() / 1000) + 365 * 86400
const cookie = (name, value, domain = '.x.com', expires = FAR) => ({ name, value, domain, path: '/', expires, httpOnly: true, secure: true, sameSite: 'None' })
// Made-up session cookies, worded so a secret scan does not read them as real ones.
const SESSION = 'test-session-one'
const NEXT_SESSION = 'test-session-two'
const signedInState = () => ({
  cookies: [cookie('auth_token', SESSION), cookie('ct0', 'csrf-token-value-0123456789'), cookie('SID', 'google', '.google.com')],
  origins: [{ origin: 'https://x.com', localStorage: [] }, { origin: 'https://example.com', localStorage: [] }],
})

const tweet = (id, text, { screen = 'theo', replyTo = null, created = 'Wed Dec 10 15:00:00 +0000 2026' } = {}) => ({
  rest_id: id,
  core: { user_results: { result: { core: { screen_name: screen, name: 'Theo' } } } },
  legacy: { full_text: text, created_at: created, favorite_count: 12, retweet_count: 3, ...(replyTo ? { in_reply_to_status_id_str: '1', in_reply_to_screen_name: replyTo } : {}), entities: { urls: [{ url: 'https://t.co/abc', expanded_url: 'https://example.com/post' }] } },
})
const graphql = (...tweets) => JSON.stringify({ data: { user: { result: { timeline: { instructions: [{ entries: tweets.map((t) => ({ content: { itemContent: { tweet_results: { result: t } } } })) }] } } } } })

// Waits for the read to get where the test needs it; a fixed pause is too short on a busy box.
const reached = async (there: () => unknown) => {
  for (const deadline = Date.now() + 10_000; !there(); await new Promise((r) => setTimeout(r, 5))) {
    if (Date.now() > deadline) throw new Error('the read never got there')
  }
}

// ---- what the connector may do ------------------------------------------------

test('the X tools only save or forget the sign-in; none reads, posts, likes or follows', () => {
  const names = x.tools.map((d) => d.name.replace('totem_x_', '')).sort()
  assert.deepEqual(names, ['get_status', 'sign_in', 'sign_out'])
  for (const d of x.tools) {
    assert.doesNotMatch(d.name, /post|tweet|like|follow|reply|repost|send|message|dm/i)
    assert.ok(d.outputSchema?.required?.includes('fetchedAt'), d.name)
  }
  assert.equal(x.tools.find((d) => d.name === 'totem_x_get_status').annotations.readOnlyHint, true)
})

test("the X reader's code and the Feed's sources never click, type, submit or post", async () => {
  const files = [
    ...(await readdir(HERE)).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts')).map((f) => join(HERE, f)),
    ...(await readdir(join(ROOT, 'feed', 'sources'))).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts')).map((f) => join(ROOT, 'feed', 'sources', f)),
  ]
  assert.ok(files.length >= 10, 'found the files')
  for (const f of files) {
    const src = await readFile(f, 'utf8')
    assert.doesNotMatch(src, /\.(click|dblclick|fill|type|press|pressSequentially|check|tap|dispatchEvent|submit|requestSubmit|setInputFiles)\(|\bkeyboard\b|\bmouse\b|method:\s*['"](POST|PUT|PATCH|DELETE)/, f)
    // The browser is used through readPage alone: never a chat's open/navigate/act tools.
    for (const m of src.matchAll(/\b(?:browser|browserManager)\??\.(\w+)/g)) assert.ok(['readPage', 'available'].includes(m[1]), `${f}: browser.${m[1]}`)
    // Nothing on the Feed's side is handed Gmail's send.
    assert.doesNotMatch(src, /\.send\(|createDraft|prepareEmail/, f)
  }
  // And x/ makes no request of its own: every byte from X comes through readPage.
  for (const f of files.filter((p) => p.startsWith(HERE))) assert.doesNotMatch(await readFile(f, 'utf8'), /\bfetch\(|fetchImpl|https\.request|http\.request/, f)
})

test('a read-only page lets only GETs to X out: POST, PUT, DELETE and other hosts are refused', () => {
  const d = (method, url, resourceType = 'xhr') => readOnlyRequestDecision({ method, url, resourceType }, X_HOSTS)
  assert.equal(d('GET', 'https://x.com/theo', 'document'), 'continue')
  assert.equal(d('GET', 'https://x.com/i/api/graphql/abc123/UserTweets?variables=%7B%7D'), 'continue')
  assert.equal(d('GET', 'https://abs.twimg.com/responsive-web/client-web/main.js', 'script'), 'continue')
  // Every way a page writes: a post, a like, a view count, a "seen" ping, a delete.
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', '']) {
    assert.equal(d(method, 'https://x.com/i/api/graphql/abc123/CreateTweet'), 'abort', method)
    assert.equal(d(method, 'https://x.com/i/api/1.1/jot/client_event.json'), 'abort', method)
  }
  // Elsewhere, look-alikes, plain http, and pictures.
  assert.equal(d('GET', 'https://evil-x.com/theo'), 'abort')
  assert.equal(d('GET', 'https://x.com.evil.example/theo'), 'abort')
  assert.equal(d('GET', 'https://twitter.com/theo', 'document'), 'abort')
  assert.equal(d('GET', 'https://www.google-analytics.com/collect'), 'abort')
  assert.equal(d('GET', 'http://x.com/theo', 'document'), 'abort')
  assert.equal(d('GET', 'https://pbs.twimg.com/media/x.jpg', 'image'), 'abort')
  assert.equal(d('GET', 'https://video.twimg.com/v.mp4', 'media'), 'abort')
})

test('readPage keeps only the page’s own GET answers that match, and refuses a page off X', async () => {
  const seen: any = { routes: [], sockets: [], closed: false }
  const mainFrame = {}
  const route = (method, url, resourceType = 'xhr', frame: any = mainFrame) => {
    const r: any = { outcome: null, request: () => ({ method: () => method, url: () => url, resourceType: () => resourceType, frame: () => { if (frame === 'throws') throw new Error('no frame'); return frame } }) }
    r.continue = async () => { r.outcome = 'continue' }
    r.abort = async () => { r.outcome = 'abort' }
    return r
  }
  const GQL = 'https://x.com/i/api/graphql/abc123/UserTweets?variables=1'
  const listeners: Record<string, Function[]> = {}
  const response = (method, url, status, body) => ({ request: () => ({ method: () => method }), status: () => status, url: () => url, text: async () => body })
  const page = {
    mainFrame: () => mainFrame,
    on: (event, fn) => { (listeners[event] ||= []).push(fn) },
    goto: async () => {
      for (const r of [route('GET', 'https://x.com/theo', 'document'), route('POST', 'https://x.com/i/api/graphql/abc/CreateTweet'), route('GET', 'https://ads.example.com/px'), route('DELETE', 'https://x.com/i/api/graphql/abc/DeleteTweet'), route('GET', 'https://abs.twimg.com/embed', 'xhr', {}), route('GET', 'https://x.com/popup', 'document', 'throws')]) {
        await seen.handler(r)
        seen.routes.push([r.request().method(), r.outcome])
      }
      for (const fn of listeners.response || []) {
        fn(response('GET', GQL, 200, graphql(tweet('101', 'Hello from the data'))))
        fn(response('GET', 'https://x.com/i/api/graphql/abc123/Viewer?x=1', 200, '{"viewer":1}'))
        fn(response('POST', GQL, 200, '{"posted":1}'))
        fn(response('GET', GQL, 500, '{}'))
      }
      return { status: () => 200 }
    },
    waitForLoadState: async () => {}, waitForTimeout: async () => {}, evaluate: async () => null,
    url: () => 'https://x.com/theo', title: async () => 'Theo',
  }
  const context = {
    route: async (_glob, handler) => { seen.handler = handler },
    routeWebSocket: async (_re, handler) => { handler({ close: () => seen.sockets.push('closed') }) },
    addInitScript: async (fn) => { seen.init = fn },
    on: () => {}, newPage: async () => page, newCDPSession: async () => ({ on: () => {}, send: async (m) => { seen.cdp = [...(seen.cdp || []), m] } }), storageState: async () => signedInState(), close: async () => { seen.closed = true },
  }
  const chromium = { launch: async (opts) => { seen.launch = opts; return { on: () => {}, newContext: async () => context, close: async () => { seen.browserClosed = true } } } }
  const manager = createReadPage({ executablePath: '/bin/true', loadPlaywright: async () => ({ chromium }) })
  const out: any = await manager.readPage({ url: 'https://x.com/theo', hosts: X_HOSTS, storageState: signedInState(), capture: { match: X_DATA_RESPONSE, max: 6 } })
  // A Chromium of its own whose only way out is the read-only proxy (#476 r4 F2).
  const args: string[] = seen.launch.args
  const proxyArg = args.find((a) => a.startsWith('--proxy-server='))
  assert.match(proxyArg, /^--proxy-server=http:\/\/127\.0\.0\.1:\d+$/)
  for (const a of ['--proxy-bypass-list=<-loopback>', '--disable-quic', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1']) assert.ok(args.includes(a), a)
  assert.match(args.find((a) => a.startsWith('--ignore-certificate-errors-spki-list=')), /^--ignore-certificate-errors-spki-list=[A-Za-z0-9+/]{43}=$/)
  assert.match(args.find((a) => a.startsWith('--disable-features=')), /(^|,)Reporting,NetworkErrorLogging,WebPayments,FedCm$/)
  assert.ok(!args.includes('--ignore-certificate-errors'), 'no certificate is accepted but the proxy\'s')
  assert.equal(args.filter((a) => a.startsWith('--disable-features=')).length, 1)
  assert.ok(seen.browserClosed, 'and it is closed after the read')
  const proxyPort = Number(proxyArg.split(':').pop())
  await assert.rejects(new Promise((resolve, reject) => { const s = net.connect(proxyPort, '127.0.0.1', () => { s.destroy(); resolve(null) }); s.on('error', reject) }), 'and so is its proxy')
  // An allowed host asked from another frame, or a request with no frame Playwright can name, is refused too (#476 F2).
  assert.deepEqual(seen.routes, [['GET', 'continue'], ['POST', 'abort'], ['GET', 'abort'], ['DELETE', 'abort'], ['GET', 'abort'], ['GET', 'abort']])
  assert.deepEqual(out.responses.map((r) => r.url), [GQL])
  assert.equal(postsFromResponses(out.responses, 'theo')[0].text, 'Hello from the data')
  assert.deepEqual(seen.sockets, ['closed'])
  assert.ok(seen.closed)
  assert.ok(seen.cdp.includes('Fetch.enable'), 'redirects are held at the response stage (#476 F2)')
  // Every frame loses Worker and SharedWorker before the site's script runs, for good (#476 r3/r4 F2).
  const frame = vm.createContext({ SharedWorker: class {}, Worker: class {} })
  vm.runInContext(`(${seen.init})()`, frame)
  for (const name of ['SharedWorker', 'Worker']) {
    assert.equal(vm.runInContext(`typeof ${name}`, frame), 'undefined', name)
    assert.throws(() => vm.runInContext(`'use strict'; Object.defineProperty(globalThis, '${name}', { value: class {} })`, frame), name)
  }
  await assert.rejects(manager.readPage({ url: 'https://twitter.com/theo', hosts: X_HOSTS }), /may not open/)
  await manager.closeAll()
})

// ---- the sign-in file ---------------------------------------------------------

test('x-tokens.json is denied to Claude’s file tools and its cookies are scanned by the change flow', async (t) => {
  const rules = claudeSecretDenyRules(ROOT).join('\n')
  assert.match(rules, /data\/\*-tokens\.json/, 'the *-tokens.json glob covers data/x-tokens.json')
  const dir = await mkdtemp(join(tmpdir(), 'totem-x-scan-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'data'), { recursive: true })
  await writeFile(join(dir, 'data', 'x-tokens.json'), JSON.stringify({ version: 1, signedInAt: 'now', state: signedInState() }))
  const secrets = await collectSecrets({ dataDir: join(dir, 'data'), env: {} })
  const values = secrets.map((s) => s.value)
  assert.ok(values.includes(SESSION), 'the auth_token cookie is a secret')
  assert.ok(values.includes('csrf-token-value-0123456789'), 'so is every other cookie value')
})

async function readerFixture(t, { pages = [], limit = 12, available = true, onSignedOut = undefined } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'totem-x-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'data', 'x-tokens.json')
  const loads = []
  const browser = {
    available: () => available,
    readPage: async (opts) => {
      loads.push(opts)
      const next = pages.shift() || {}
      return { url: next.url || opts.url, status: next.status ?? 200, title: next.title || 'X', upstreamFailed: next.upstreamFailed || 0, data: next.data || { posts: [] }, responses: next.responses || [], storageState: next.storageState || opts.storageState, blocked: [] }
    },
  }
  const runs = { tracked: [], unconfigured: [], track: async (source, fn) => { runs.tracked.push(source); return fn() }, markUnconfigured: (s, r) => runs.unconfigured.push([s, r]) }
  const reader = createXReader({ ...browser, file, runs, maxPagesPerHour: limit, pause: async () => {}, onSignedOut } as any)
  return { reader, file, loads, runs }
}

test('with no sign-in nothing is read, and the status says how to sign in', async (t) => {
  const { reader, loads, runs } = await readerFixture(t)
  const status = await reader.status()
  assert.equal(status.state, 'not-signed-in')
  assert.match(status.nextStep, /preview_handoff/)
  await assert.rejects(reader.profile('theo'), { code: 'X_NOT_CONNECTED' })
  assert.equal(loads.length, 0)
  assert.equal(runs.unconfigured[0][0], 'x')
  const off = await readerFixture(t, { available: false })
  assert.equal((await off.reader.status()).state, 'unavailable')
})

test("signing in keeps only X's cookies, in a 0600 file, and checks them with one GET-only read", async (t) => {
  const { reader, file, loads } = await readerFixture(t)
  assert.equal((await reader.signIn({ cookies: [cookie('SID', 'x', '.google.com')], origins: [] })).state, 'not-signed-in')
  assert.equal(loads.length, 0)
  const out = await reader.signIn(signedInState())
  assert.equal(out.connected, true)
  assert.equal(loads.length, 1)
  assert.deepEqual(loads[0].hosts, X_HOSTS)
  assert.equal(loads[0].capture.match, X_DATA_RESPONSE)
  const saved = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(saved.state.cookies.map((c) => c.name).sort(), ['auth_token', 'ct0'])
  assert.deepEqual(saved.state.origins.map((o) => o.origin), ['https://x.com'])
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  await reader.signOut()
  assert.equal((await reader.status()).state, 'not-signed-in')
})

test('X sending the browser to its sign-in page ends the session and asks the owner once', async (t) => {
  const asked = []
  const { reader, runs } = await readerFixture(t, { pages: [{}, { url: 'https://x.com/i/flow/login?redirect_after_login=%2Ftheo' }], onSignedOut: (e) => asked.push(e) })
  await reader.signIn(signedInState())
  await assert.rejects(reader.profile('theo'), { code: 'X_SIGNED_OUT', status: 401 })
  assert.equal(asked.length, 1)
  assert.equal((await reader.status()).state, 'signed-out')
  // Signed out stays signed out: no further page is loaded, and nobody is asked twice.
  await assert.rejects(reader.profile('theo'), { code: 'X_SIGNED_OUT' })
  assert.equal(asked.length, 1)
  assert.ok(runs.tracked.every((s) => s === 'x'), 'each read is an `x` source-health run')
})

test('the hour has a page budget, and rotated cookies are kept', async (t) => {
  const rotated = { cookies: [cookie('auth_token', 'rotated-token-0123456789abcdef')], origins: [] }
  const { reader, file, loads } = await readerFixture(t, { limit: 3, pages: [{}, { storageState: rotated }] })
  await reader.signIn(signedInState())
  await reader.profile('@theo')
  assert.equal(JSON.parse(await readFile(file, 'utf8')).state.cookies[0].value, 'rotated-token-0123456789abcdef')
  await reader.profile('https://x.com/simonw/status/123')
  assert.equal(loads.at(-1).url, 'https://x.com/simonw')
  await assert.rejects(reader.profile('theo'), { code: 'X_RATE_LIMIT' })
  assert.equal(loads.length, 3)
})

test('posts come from the page’s data first: replies to others and reposts are left out, links expanded', async (t) => {
  const responses = [{ url: 'https://x.com/i/api/graphql/a/UserTweets?v=1', body: graphql(
    tweet('201', 'Mine, with a link https://t.co/abc', { created: 'Wed Dec 10 16:00:00 +0000 2026' }),
    tweet('202', 'A reply to someone else', { replyTo: 'someone' }),
    tweet('203', 'Not theirs', { screen: 'other' }),
    tweet('204', 'Older thought', { created: 'Tue Dec 09 10:00:00 +0000 2026' }),
  ) }]
  const posts = postsFromResponses(responses, 'Theo')
  assert.deepEqual(posts.map((p) => p.id), ['201', '204'])
  assert.equal(posts[0].text, 'Mine, with a link https://example.com/post')
  assert.equal(posts[0].url, 'https://x.com/theo/status/201')
  // With no data answer, the markup is the fallback.
  const { reader } = await readerFixture(t, { pages: [{}, { data: { posts: [{ handle: 'theo', id: '300', text: 'From the page', at: '2026-12-10T12:00:00Z' }, { handle: 'other', id: '301', text: 'x' }] } }] })
  await reader.signIn(signedInState())
  const page = await reader.profile('theo')
  assert.equal(page.from, 'page')
  assert.deepEqual(postsFromPage({ posts: [{ handle: 'theo', id: 'bad', text: 'x' }] }, 'theo'), [])
  assert.deepEqual(page.posts.map((p) => p.text), ['From the page'])
})

test('handles have one spelling; X’s sign-in pages and anywhere off X mean signed out', () => {
  assert.equal(normalizeHandle('@theo'), 'theo')
  assert.equal(normalizeHandle('https://twitter.com/t3dotgg/status/1'), 't3dotgg')
  for (const bad of ['', 'home', 'i', 'has space', 'a'.repeat(16), 'https://example.com/theo']) assert.throws(() => normalizeHandle(bad), bad)
  assert.ok(signedOutPath('https://x.com/i/flow/login'))
  assert.ok(signedOutPath('https://x.com/account/access'))
  assert.ok(signedOutPath('https://example.com/'))
  assert.equal(signedOutPath('https://x.com/theo'), false)
  assert.ok(sessionCookie(signedInState()))
  assert.equal(sessionCookie({ cookies: [cookie('auth_token', 'x', '.x.com', 1000)] }), null)
  assert.equal(sessionCookie({ cookies: [cookie('auth_token', 'x', '.evil.com')] }), null)
  assert.deepEqual(xOnly(signedInState()).cookies.map((c) => c.name), ['auth_token', 'ct0'])
})

test('sign_in reads only the calling chat’s browser', async () => {
  const asked = []
  const tools = createXMcpTools({
    reader: { signIn: async (state) => ({ connected: Boolean(state), state: 'connected' }), status: async () => ({ connected: false, state: 'not-signed-in' }), signOut: async () => ({ connected: false }) },
    chatBrowserState: async (session) => { asked.push(session.chat.threadId); return signedInState() },
  } as any)
  const outside = await tools.totem_x_sign_in({}, {})
  assert.equal(outside.connected, false)
  assert.match(outside.nextStep, /from a chat/)
  assert.deepEqual(asked, [], 'outside a chat no browser is read')
  const out = await tools.totem_x_sign_in({}, { chat: { threadId: 't1' } })
  assert.equal(out.connected, true)
  assert.deepEqual(asked, ['t1'])
})

test('signing out while a page loads leaves no sign-in behind, and a read keeps nothing from the old session (#476 F3)', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'totem-x-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'data', 'x-tokens.json')
  let release: () => void = () => {}
  let calls = 0
  const browser = {
    available: () => true,
    readPage: async (opts) => {
      calls++
      if (calls === 2) await new Promise<void>((r) => { release = r })
      return { url: opts.url, status: 200, data: { posts: [] }, responses: [], storageState: { cookies: [cookie('auth_token', 'rotated-token-0123456789abcdef')], origins: [] }, blocked: [] }
    },
  }
  const reader = createXReader({ ...browser, file, pause: async () => {} } as any)
  await reader.signIn(signedInState())
  const reading = reader.profile('theo')
  await reached(() => calls === 2)
  await reader.signOut()
  assert.equal((await reader.status()).connected, false, 'signing out does not wait on the page')
  release()
  const page = await reading
  assert.equal(page.handle, 'theo', 'what was read is still returned')
  await new Promise((r) => setTimeout(r, 20))
  await assert.rejects(stat(file), { code: 'ENOENT' }, 'but its rotated cookies were not saved')
  assert.equal((await reader.status()).connected, false)
})

test('signing out mid-read and straight back in keeps the new sign-in (#476 r2 F3)', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'totem-x-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'data', 'x-tokens.json')
  let release: () => void = () => {}
  let calls = 0
  const browser = {
    available: () => true,
    readPage: async (opts) => {
      calls++
      if (calls === 2) await new Promise<void>((r) => { release = r })
      return { url: opts.url, status: 200, data: { posts: [] }, responses: [], storageState: opts.storageState, blocked: [] }
    },
  }
  const reader = createXReader({ ...browser, file, pause: async () => {} } as any)
  await reader.signIn(signedInState())
  const reading = reader.profile('theo')
  await reached(() => calls === 2)
  await reader.signOut()
  const fresh = { cookies: [cookie('auth_token', NEXT_SESSION), cookie('ct0', 'csrf-0123456789')], origins: [] }
  const signingIn = reader.signIn(fresh)
  await new Promise((r) => setTimeout(r, 20))
  release()
  await reading
  const out = await signingIn
  assert.equal(out.connected, true, 'the new sign-in checked out')
  await new Promise((r) => setTimeout(r, 20))
  assert.equal((await reader.status()).connected, true)
  const saved = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(saved.state.cookies.find((c) => c.name === 'auth_token').value, NEXT_SESSION)
})

test('a sign-in or sign-out during the pause before a read loads nothing with the old cookies (#476 r2 F3)', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'totem-x-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'data', 'x-tokens.json')
  const loads = []
  let hold: (() => void) | null = null
  let holding = false
  const browser = {
    available: () => true,
    readPage: async (opts) => {
      loads.push(opts.storageState.cookies.find((c) => c.name === 'auth_token')?.value)
      return { url: opts.url, status: 200, data: { posts: [] }, responses: [], storageState: { cookies: [cookie('auth_token', 'rotated-old-0123456789abcdef')], origins: [] }, blocked: [] }
    },
  }
  const pause = () => (holding ? new Promise<void>((r) => { hold = r }) : Promise.resolve())
  const reader = createXReader({ ...browser, file, pause } as any)
  await reader.signIn(signedInState())
  const first = loads.length
  // A new sign-in lands while the read waits: the read stops, and nothing it held is written over it.
  holding = true
  const reading = reader.profile('theo')
  await reached(() => hold)
  holding = false
  const fresh = { cookies: [cookie('auth_token', NEXT_SESSION), cookie('ct0', 'csrf-0123456789')], origins: [] }
  const signingIn = reader.signIn(fresh)
  hold()
  await assert.rejects(reading, { code: 'X_SESSION_CHANGED' })
  await signingIn
  assert.deepEqual(loads.slice(first), [NEXT_SESSION], 'only the new cookies ever loaded a page')
  // A sign-out during the pause: no page at all.
  holding = true
  hold = null
  const before = loads.length
  const again = reader.profile('theo')
  await reached(() => hold)
  await reader.signOut()
  hold()
  await assert.rejects(again)
  assert.equal(loads.length, before)
  await new Promise((r) => setTimeout(r, 20))
  await assert.rejects(stat(file), { code: 'ENOENT' })
})

test('a sign-in racing a sign-out, or another sign-in, never brings the old one back (#476 r3 F3)', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'totem-x-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const as = (token) => ({ cookies: [cookie('auth_token', token), cookie('ct0', 'csrf-0123456789')], origins: [] })
  const onDisk = async (file) => { try { return JSON.parse(await readFile(file, 'utf8')).state.cookies.find((c) => c.name === 'auth_token').value } catch { return null } }
  let n = 0
  let release: () => void = () => {}
  const make = (name, { hold = false } = {}) => createXReader({
    ...{
      available: () => true,
      readPage: async (o) => {
        n++
        if (hold) await new Promise<void>((r) => { release = r })
        return { url: o.url, status: 200, data: { posts: [] }, responses: [], storageState: o.storageState, blocked: [] }
      },
    },
    file: join(dir, name, 'x-tokens.json'),
    pause: async () => {},
  } as any)
  // Sign out pressed a moment after sign in: signed out it stays.
  const a = make('a')
  const [inA, outA] = await Promise.all([a.signIn(as('signin-token-0123456789')), a.signOut()])
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(inA.connected, false)
  assert.equal(outA.state, 'not-signed-in')
  assert.equal(await onDisk(join(dir, 'a', 'x-tokens.json')), null)
  assert.equal((await a.status()).connected, false)
  // Two sign-ins at once: the later one is what is kept.
  const b = make('b')
  const [one, two] = await Promise.all([b.signIn(as('account-ONE-0123456789')), b.signIn(as('account-TWO-0123456789'))])
  assert.equal(one.connected, false)
  assert.equal(two.connected, true)
  assert.equal(await onDisk(join(dir, 'b', 'x-tokens.json')), 'account-TWO-0123456789')
  // Signed out while the sign-in's own check loads: not reported connected, nothing on disk.
  const c = make('c', { hold: true })
  const loadsBefore = n
  const checking = c.signIn(as('checking-0123456789'))
  for (let i = 0; i < 200 && n === loadsBefore; i++) await new Promise((r) => setTimeout(r, 5))
  assert.equal(n, loadsBefore + 1, 'the check read is loading')
  await c.signOut()
  release()
  assert.equal((await checking).connected, false)
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(await onDisk(join(dir, 'c', 'x-tokens.json')), null)
})

test('a scheduled read that starts while a new sign-in is saved reads the new one, and never writes the old one back (#476 r4 F3)', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'totem-x-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'data', 'x-tokens.json')
  const as = (token) => ({ cookies: [cookie('auth_token', token), cookie('ct0', 'csrf-0123456789')], origins: [] })
  const tokenOf = (state) => state.cookies.find((c) => c.name === 'auth_token')?.value
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify({ version: 1, signedInAt: '2026-01-01T00:00:00.000Z', state: as('previous-0123456789') }))
  let renameBegan: () => void = () => {}
  let allowRename: () => void = () => {}
  const began = new Promise<void>((r) => { renameBegan = r })
  const allowed = new Promise<void>((r) => { allowRename = r })
  const checked = []
  let readBegan: () => void = () => {}
  const reading = new Promise<void>((r) => { readBegan = r })
  const reader = createXReader({
    file, pause: async () => {},
    // The new sign-in's rename is held, so a read can start in the moment between the
    // sign-in taking its session and its file landing.
    renameFile: async (from, to) => {
      if (to === file && tokenOf(JSON.parse(await readFile(from, 'utf8')).state) === 'current-0123456789') { renameBegan(); await allowed }
      return rename(from, to)
    },
    ...{ available: () => true, readPage: async (o) => { checked.push(tokenOf(o.storageState)); readBegan(); return { url: o.url, status: 200, data: { posts: [] }, responses: [], storageState: o.storageState, blocked: [] } } },
  } as any)
  const signingIn = reader.signIn(as('current-0123456789'))
  await began
  const scheduled = reader.profile('theo')
  // The read waits behind the save rather than reading the file being replaced.
  await Promise.race([reading, new Promise((r) => setTimeout(r, 50))])
  assert.deepEqual(checked, [], 'no page loads with the sign-in being replaced')
  allowRename()
  const [result] = await Promise.all([signingIn, scheduled])
  assert.equal(result.connected, true)
  assert.deepEqual(checked, ['current-0123456789', 'current-0123456789'])
  assert.equal(tokenOf(JSON.parse(await readFile(file, 'utf8')).state), 'current-0123456789')
})

test("a sign-in another sign-in overtook spends none of the hour's reads on its check (#476 r4 N3)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'totem-x-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const as = (token) => ({ cookies: [cookie('auth_token', token), cookie('ct0', 'csrf-0123456789')], origins: [] })
  const loaded = []
  let release: () => void = () => {}
  const reader = createXReader({
    file: join(dir, 'x-tokens.json'), pause: async () => {},
    ...{
      available: () => true,
      readPage: async (o) => {
        loaded.push(o.storageState.cookies.find((c) => c.name === 'auth_token').value)
        if (loaded.length === 1) await new Promise<void>((r) => { release = r })
        return { url: o.url, status: 200, data: { posts: [] }, responses: [], storageState: o.storageState, blocked: [] }
      },
    },
  } as any)
  await writeFile(join(dir, 'x-tokens.json'), JSON.stringify({ version: 1, signedInAt: '2026-01-01T00:00:00.000Z', state: as('first-0123456789') }))
  const slow = reader.profile('theo').catch((e) => e)
  for (let i = 0; i < 200 && !loaded.length; i++) await new Promise((r) => setTimeout(r, 5))
  const a = reader.signIn(as('account-A-0123456789'))
  await new Promise((r) => setTimeout(r, 20))
  const b = reader.signIn(as('account-B-0123456789'))
  await new Promise((r) => setTimeout(r, 20))
  release()
  const [outA, outB] = await Promise.all([a, b])
  await slow
  assert.equal(outA.connected, false)
  assert.equal(outB.connected, true)
  assert.deepEqual(loaded, ['first-0123456789', 'account-B-0123456789'], "A's check never loaded a page")
  assert.equal((await reader.status()).pagesLastHour, 2)
})

test('two reads that both meet the sign-in page ask the owner once, and a failed sign-in check asks nobody (#476 F3)', async (t) => {
  const asked = []
  const login = { url: 'https://x.com/i/flow/login' }
  const { reader, loads } = await readerFixture(t, { pages: [{}, login, login], onSignedOut: (e) => asked.push(e) })
  await reader.signIn(signedInState())
  const both = await Promise.allSettled([reader.profile('theo'), reader.profile('simonw')])
  assert.deepEqual(both.map((r) => r.status), ['rejected', 'rejected'])
  assert.equal(asked.length, 1)
  assert.equal(loads.length, 2, 'the second read never loads a page once the first found the session ended')
  // A sign-in whose check lands on the sign-in page is that sign-in failing: no push.
  const fresh = await readerFixture(t, { pages: [login], onSignedOut: (e) => asked.push(e) })
  assert.equal((await fresh.reader.signIn(signedInState())).state, 'signed-out')
  assert.equal(asked.length, 1)
})

test('a read whose cookies come back without the session marks it signed out (#476 F3)', async (t) => {
  const asked = []
  const { reader } = await readerFixture(t, { pages: [{}, { storageState: { cookies: [cookie('ct0', 'csrf-only-0123456789')], origins: [] } }], onSignedOut: (e) => asked.push(e) })
  await reader.signIn(signedInState())
  await assert.rejects(reader.profile('theo'), { code: 'X_SIGNED_OUT' })
  assert.equal((await reader.status()).state, 'signed-out')
  assert.equal(asked.length, 1)
})

test('X refusing the read-only connection is a clear source-health failure, never a sign-out (#476 r4 F2)', async (t) => {
  const { reader } = await readerFixture(t, { pages: [{}, { status: 403 }, { title: 'Just a moment...' }, { status: 502, upstreamFailed: 2 }, { status: 404 }] })
  await reader.signIn(signedInState())
  for (const why of ['HTTP 403', 'a bot check', 'no connection through the read-only proxy']) {
    const e: any = await reader.profile('theo').catch((err) => err)
    assert.equal(e.code, 'X_BLOCKED', why)
    assert.equal(e.status, 502, 'counted as the source failing')
    assert.equal(e.message, `X blocked the read (${why}). Totem reads X only through its own read-only connection and never another way, and X refused it.`)
  }
  await assert.rejects(reader.profile('theo'), (e: any) => e.code !== 'X_BLOCKED' && /answered 404/.test(e.message))
  assert.equal((await reader.status()).state, 'connected', 'the sign-in is kept')
})

test('readPage reads no page whose redirects it cannot hold, and never waits long on a stalled capture (#476 F2, F11)', async () => {
  const page = (responses) => {
    const listeners: Record<string, Function[]> = {}
    return {
      on: (event, fn) => { (listeners[event] ||= []).push(fn) },
      goto: async () => { for (const fn of listeners.response || []) for (const r of responses) fn(r); return { status: () => 200 } },
      waitForLoadState: async () => {}, waitForTimeout: async () => {}, evaluate: async () => null,
      url: () => 'https://x.com/theo', title: async () => 'Theo',
    }
  }
  const GQL = 'https://x.com/i/api/graphql/abc123/UserTweets?variables=1'
  const resp = (body, headers = {}, text = async () => body) => ({ request: () => ({ method: () => 'GET' }), status: () => 200, url: () => GQL, headers: () => headers, text })
  const manager = (ctx) => createReadPage({ executablePath: '/bin/true', loadPlaywright: async () => ({ chromium: { launch: async () => ({ on: () => {}, newContext: async () => ctx, close: async () => {} }) } }) })
  const base = { route: async () => {}, routeWebSocket: async () => {}, addInitScript: async () => {}, on: () => {}, storageState: async () => ({ cookies: [], origins: [] }), close: async () => {} }
  // No CDP session: refused, not read with redirects unguarded.
  const noCdp = manager({ ...base, newPage: async () => page([]) })
  await assert.rejects(noCdp.readPage({ url: 'https://x.com/theo', hosts: X_HOSTS }), /could not hold the page's redirects/)
  // No init script, so the worker constructors would be left: refused too (#476 r3 F2).
  const noInit = manager({ ...base, addInitScript: async () => { throw new Error('closed') }, newCDPSession: async () => ({ on: () => {}, send: async () => {} }), newPage: async () => page([]) })
  await assert.rejects(noInit.readPage({ url: 'https://x.com/theo', hosts: X_HOSTS }), /starting a worker/)
  // A capture that never finishes, and one that says it is too big.
  const read = { n: 0 }
  const stalled = resp('', {}, () => new Promise(() => {}))
  const huge = resp('x', { 'content-length': String(10_000_000) }, async () => { read.n++; return 'x' })
  const cdp = { on: () => {}, send: async () => {} }
  const m = manager({ ...base, newCDPSession: async () => cdp, newPage: async () => page([stalled, huge, resp('{"ok":1}')]) })
  const started = Date.now()
  const out: any = await m.readPage({ url: 'https://x.com/theo', hosts: X_HOSTS, timeoutMs: 1000, capture: { match: X_DATA_RESPONSE, max: 6 } })
  assert.ok(Date.now() - started < 4000, 'the stalled capture did not hold the read')
  assert.equal(read.n, 0, 'an answer over the size cap is never read')
  assert.deepEqual(out.responses.map((r) => r.body), ['{"ok":1}'])
  assert.equal(out.captureRefused, null)
  // X refusing its own timeline read behind a 200 page is kept as a refusal, 429 over 403 (#476 r6 F21).
  const refusedResp = (status) => ({ ...resp(''), status: () => status })
  const r = manager({ ...base, newCDPSession: async () => cdp, newPage: async () => page([refusedResp(429), refusedResp(403)]) })
  const shell: any = await r.readPage({ url: 'https://x.com/theo', hosts: X_HOSTS, timeoutMs: 1000, capture: { match: X_DATA_RESPONSE, max: 6 } })
  assert.equal(shell.status, 200)
  assert.equal(shell.captureRefused, 429)
  assert.deepEqual(shell.responses, [])
  const r403 = manager({ ...base, newCDPSession: async () => cdp, newPage: async () => page([refusedResp(403)]) })
  assert.equal((await r403.readPage({ url: 'https://x.com/theo', hosts: X_HOSTS, timeoutMs: 1000, capture: { match: X_DATA_RESPONSE, max: 6 } }) as any).captureRefused, 403)
})

test('an X or YouTube token file moved by env is still a secret and still denied to Claude, exactly and through a symlink (#476 M3)', async (t) => {
  const { movedTokenFiles, claudeFileRules } = await import('../providers/instances.ts')
  const { realpath, symlink } = await import('node:fs/promises')
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'totem-x-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const data = join(dir, 'data')
  const moved = join(dir, 'elsewhere', 'x-session.json')
  await mkdir(dirname(moved), { recursive: true })
  await writeFile(moved, JSON.stringify({ version: 1, signedInAt: 'now', state: signedInState() }))
  const secrets = await collectSecrets({ files: [moved], dataDir: data, env: {} })
  assert.ok(secrets.some((s) => s.value === SESSION), 'the moved file’s session cookie is scanned for')
  assert.deepEqual(movedTokenFiles([join(data, 'x-tokens.json'), join(data, 'youtube-tokens.json'), moved, join(data, 'x.json')], data), [moved, join(data, 'x.json')])
  // A path with no extension is a file, not a folder to guess a glob for.
  const bare = join(dir, 'var', 'x_session')
  assert.deepEqual(claudeFileRules(movedTokenFiles([bare], data), ['Read', 'Edit']), [`Read(/${bare})`, `Edit(/${bare})`])
  // A token path that is a symlink: the file behind it is scanned and denied too.
  const link = join(dir, 'link', 'x-session')
  await mkdir(dirname(link), { recursive: true })
  await symlink(moved, link)
  const viaLink = await collectSecrets({ files: [link], dataDir: data, env: {} })
  assert.ok(viaLink.some((s) => s.value === SESSION), 'scanned where the link points')
  assert.deepEqual(movedTokenFiles([link], data), [link, moved])
  assert.deepEqual(claudeFileRules(movedTokenFiles([link], data), ['Read']), [`Read(/${link})`, `Read(/${moved})`])
  // Not written yet, under a symlinked folder (macOS's /var): denied where it will be (#476 r3 M3).
  const realFolder = join(dir, 'private-var')
  await mkdir(realFolder, { recursive: true })
  await symlink(realFolder, join(dir, 'var-link'))
  const notYet = join(dir, 'var-link', 'totem', 'x-tokens.json')
  assert.deepEqual(movedTokenFiles([notYet], data), [notYet, join(realFolder, 'totem', 'x-tokens.json')])
  const src = await readFile(new URL('../bridge.ts', import.meta.url), 'utf8')
  assert.match(src, /YOUTUBE_TOKENS_FILE, X_SESSION_FILE\],/, 'both are in the change flow’s secret files')
  // Worked out at each Claude spawn, so a file first written after boot is covered.
  const spawn = src.slice(src.indexOf('async function spawnClaudeStream('))
  assert.match(spawn.slice(0, spawn.indexOf('\n}\n')), /if \(!remote\) toolRules\.deny\.push\(\.\.\.claudeFileRules\(movedTokenPaths\(\), \['Read', 'Edit', 'Write'\]\)\)/)
  assert.match(src, /const movedTokenPaths = \(\) => movedTokenFiles\(/)
})

test('a read queued between two sign-ins never pairs one sign-in’s cookies with the other’s session (#476 r5 N1)', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'totem-x-race-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'x-tokens.json')
  const st = (v: string) => ({ cookies: [cookie('auth_token', v)], origins: [] })
  await writeFile(file, JSON.stringify({ version: 1, signedInAt: '2026-12-01T00:00:00Z', state: st('Z') }))
  let releaseA = () => {}
  const aHeld = new Promise<void>((r) => { releaseA = r })
  let aReached = () => {}
  const aAtRename = new Promise<void>((r) => { aReached = r })
  const reader = createXReader({
    file, available: () => true, pause: async () => {},
    renameFile: async (from: string, to: string) => {
      if (JSON.parse(await readFile(from, 'utf8')).state.cookies[0].value === 'A') { aReached(); await aHeld }
      return rename(from, to)
    },
    ...{ readPage: async ({ storageState, url }) => ({ url, status: 200, title: 'ok', storageState: st(`${storageState.cookies[0].value}'`), data: { posts: [] }, responses: [] }) },
  } as any)
  const tick = () => new Promise((r) => setImmediate(r))
  const signInA = reader.signIn(st('A'))
  await aAtRename
  const scheduled = reader.profile('someone').catch((e) => e.code)
  for (let i = 0; i < 20; i++) await tick()
  const signInB = reader.signIn(st('B'))
  for (let i = 0; i < 5; i++) await tick()
  releaseA()
  const [, , b] = await Promise.all([signInA, scheduled, signInB])
  assert.equal(b.state, 'connected')
  const stored = JSON.parse(await readFile(file, 'utf8')).state.cookies[0].value
  assert.match(stored, /^B/, `the newest sign-in is what is stored, not ${stored}`)
})

test('a sign-in whose save fails leaves reads working on the file still there (#476 r6 N11)', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'totem-x-savefail-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'x-tokens.json')
  const st = (v: string) => ({ cookies: [cookie('auth_token', v)], origins: [] })
  await writeFile(file, JSON.stringify({ version: 1, signedInAt: '2026-12-01T00:00:00Z', state: st('Z') }))
  let failRename = true
  const reader = createXReader({
    file, available: () => true, pause: async () => {},
    renameFile: async (from: string, to: string) => {
      if (failRename) { await rm(from, { force: true }); throw Object.assign(new Error('no space left'), { code: 'ENOSPC' }) }
      return rename(from, to)
    },
    readPage: async ({ storageState, url }) => ({ url, status: 200, title: 'ok', storageState, data: { posts: [] }, responses: [] }),
  } as any)
  await assert.rejects(reader.signIn(st('A')), /no space left/)
  assert.equal((await reader.status()).state, 'connected')
  failRename = false
  const read = await reader.profile('someone')
  assert.equal(read.handle, 'someone', 'not X_SESSION_CHANGED for ever')
})

test('a reader handed a whole browser reads nothing: only readPage is taken (#476 r6 F5)', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'totem-x-nobrowser-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'x-tokens.json')
  await writeFile(file, JSON.stringify({ version: 1, signedInAt: 'now', state: signedInState() }))
  let asked = 0
  const browser = { available: () => true, readPage: async () => { asked++; return {} } }
  const reader = createXReader({ browser, available: () => true, file, pause: async () => {} } as any)
  assert.equal((await reader.status()).state, 'unavailable')
  await assert.rejects(reader.profile('theo'), { code: 'X_UNAVAILABLE' })
  assert.equal(asked, 0)
})
