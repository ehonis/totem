// Run with: node --test browser/read-proxy.test.ts
//
// The read-only proxy on its own (#476 r4 F2), with a local TLS server standing in
// for every allowed host: only a GET or HEAD with no body, to a given host on the
// allowed port, inside a tunnel, is passed on; everything else gets a fixed 403 and
// is counted. No Chromium; nothing leaves the machine.
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import { X509Certificate, createHash } from 'node:crypto'

import { derInteger, readHostAllowed, readProxyCertificate, readRefusal, startReadProxy } from './read-proxy.ts'
import { readOnlyLaunchOptions } from './pick.ts'
import { createReadPage } from './read-page.ts'

test('the per-launch certificate is a valid self-signed P-256 certificate, named by its key hash', () => {
  const { cert, key, spki } = readProxyCertificate(['x.com', 'twimg.com'])
  const x = new X509Certificate(cert)
  assert.ok(x.verify(x.publicKey), 'signed by its own key')
  assert.equal(x.publicKey.asymmetricKeyType, 'ec')
  assert.match(x.subjectAltName || '', /DNS:x\.com, DNS:\*\.x\.com, DNS:twimg\.com, DNS:\*\.twimg\.com/)
  assert.equal(spki, createHash('sha256').update(x.publicKey.export({ type: 'spki', format: 'der' })).digest('base64'))
  assert.ok(new Date(x.validTo).getTime() - Date.now() < 25 * 60 * 60_000, 'lasts a day')
  assert.match(key, /BEGIN PRIVATE KEY/)
  assert.notEqual(readProxyCertificate(['x.com']).spki, spki, 'a new key every launch')
})

test('readHostAllowed: a host or a subdomain of one, never an address or a lookalike', () => {
  const hosts = ['x.com', 'twimg.com']
  for (const h of ['x.com', 'api.x.com', 'X.COM', 'pbs.twimg.com']) assert.equal(readHostAllowed(h, hosts), true, h)
  for (const h of ['evil.test', 'x.com.evil.test', 'notx.com', 'x.com.', '127.0.0.1', '[::1]', '', 'com']) assert.equal(readHostAllowed(h, hosts), false, h)
})

test('readRefusal names a site refusing the read, and nothing else', () => {
  assert.equal(readRefusal({ status: 403 }), 'HTTP 403')
  assert.equal(readRefusal({ status: 429 }), 'HTTP 429')
  assert.equal(readRefusal({ status: 200, title: 'Just a moment...' }), 'a bot check')
  assert.equal(readRefusal({ status: 502, upstreamFailed: 1 }), 'no connection through the read-only proxy')
  assert.equal(readRefusal({ status: 200, title: 'Theo (@theo) / X' }), null)
  assert.equal(readRefusal({ status: 502, upstreamFailed: 0 }), null)
  assert.equal(readRefusal(null), null)
})

test('a certificate integer is minimal DER, so a random serial that starts with a zero byte still loads', () => {
  const hex = (b: Buffer) => b.toString('hex')
  assert.equal(hex(derInteger(Buffer.from([0x00, 0x12]))), '020112')
  assert.equal(hex(derInteger(Buffer.from([0x00, 0x00, 0x80]))), '02020080')
  assert.equal(hex(derInteger(Buffer.from([0x80]))), '02020080')
  assert.equal(hex(derInteger(Buffer.from([0x00, 0x00]))), '020100')
  assert.equal(hex(derInteger(Buffer.from([0x7f, 0x00]))), '02027f00')
})

async function setup(t) {
  const up = readProxyCertificate(['site.test'])
  const seen: { method: string; url: string; host: string; body: string }[] = []
  const upgrades: string[] = []
  const srv = https.createServer({ cert: up.cert, key: up.key }, (req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      seen.push({ method: String(req.method), url: String(req.url), host: String(req.headers.host), body })
      res.writeHead(200, { 'content-type': 'text/plain', 'set-cookie': 'a=1', 'report-to': '{"group":"g"}', 'reporting-endpoints': 'g="https://evil.test/r"', nel: '{}', 'alt-svc': 'h3=":443"' })
      res.end(req.method === 'HEAD' ? undefined : `hello ${req.url}`)
    })
  })
  srv.on('upgrade', (req, socket) => { upgrades.push(String(req.url)); socket.destroy() })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  t.after(() => srv.close())
  const real = (srv.address() as any).port
  const proxy = await startReadProxy({ hosts: ['site.test'], upstream: { resolve: () => ({ host: '127.0.0.1', port: real }), ca: up.cert } })
  t.after(() => proxy.close())
  return { proxy, seen, upgrades }
}

function connect(proxyPort: number, target: string): Promise<{ status: number; socket: any }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: proxyPort, method: 'CONNECT', path: target })
    req.on('connect', (res, socket) => resolve({ status: res.statusCode || 0, socket }))
    req.on('response', (res) => resolve({ status: res.statusCode || 0, socket: null }))
    req.on('error', reject)
    req.end()
  })
}

async function through(proxy, spki: string, host: string, { method = 'GET', path = '/', headers = {}, body = undefined as string | undefined } = {}) {
  const { status, socket } = await connect(proxy.port, `${host}:443`)
  if (status !== 200) return { status, headers: {}, body: '' }
  const tlsSocket = tls.connect({ socket, servername: host, rejectUnauthorized: false, ALPNProtocols: ['h2', 'http/1.1'] })
  await new Promise((r) => tlsSocket.once('secureConnect', r))
  const pub = (tlsSocket.getPeerX509Certificate() as any).publicKey.export({ type: 'spki', format: 'der' })
  assert.equal(createHash('sha256').update(pub).digest('base64'), spki, 'the proxy shows its own pinned key')
  assert.equal(tlsSocket.alpnProtocol, 'http/1.1', 'never HTTP/2')
  return new Promise<{ status: number; headers: any; body: string }>((resolve, reject) => {
    const req = http.request({ createConnection: () => tlsSocket, host, method, path, headers: { host, ...headers } } as any, (res) => {
      let text = ''
      res.on('data', (c) => { text += c })
      res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, body: text }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

test('the proxy passes a read of an allowed host through, without the headers that would send reports', async (t) => {
  const { proxy, seen } = await setup(t)
  const got = await through(proxy, proxy.spki, 'site.test', { path: '/i/api/graphql/x/UserTweets?v=1', headers: { cookie: 'auth_token=s' } })
  assert.equal(got.status, 200)
  assert.equal(got.body, 'hello /i/api/graphql/x/UserTweets?v=1')
  assert.equal(got.headers['set-cookie']?.[0], 'a=1', 'cookies come back')
  for (const h of ['report-to', 'reporting-endpoints', 'nel', 'alt-svc']) assert.equal(got.headers[h], undefined, h)
  const sub = await through(proxy, proxy.spki, 'api.site.test', { method: 'HEAD', path: '/h' })
  assert.equal(sub.status, 200)
  assert.deepEqual(seen.map((s) => `${s.method} ${s.host}${s.url}`), ['GET site.test/i/api/graphql/x/UserTweets?v=1', 'HEAD api.site.test/h'])
  assert.equal(proxy.refused().count, 0)
})

test('the proxy refuses every write, body, upgrade, other host and other way in, with one fixed answer', async (t) => {
  const { proxy, seen, upgrades } = await setup(t)
  const refusedBody = 'Refused by Totem: a read-only page may only GET from the hosts it was given.'
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
    const r = await through(proxy, proxy.spki, 'site.test', { method, path: '/i/api/graphql/x/CreateTweet', body: 'tweet=1' })
    assert.equal(r.status, 403, method)
    assert.equal(r.body, refusedBody)
  }
  assert.equal((await through(proxy, proxy.spki, 'site.test', { path: '/get-with-body', headers: { 'content-length': '3' }, body: 'abc' })).status, 403, 'a GET with a body')
  assert.equal((await through(proxy, proxy.spki, 'site.test', { path: '/other-host', headers: { host: 'evil.test' } })).status, 403, 'a Host other than the tunnel')
  assert.equal((await through(proxy, proxy.spki, 'site.test', { path: '/ws', headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': Buffer.from('the sample nonce').toString('base64') } })).status, 403, 'a WebSocket')
  for (const target of ['evil.test:443', 'site.test:8443', '127.0.0.1:443', 'site.test.evil.test:443', 'localhost:443', '[::1]:443']) {
    assert.equal((await connect(proxy.port, target)).status, 403, target)
  }
  const plain = await new Promise<number>((r) => http.get({ host: '127.0.0.1', port: proxy.port, path: 'http://site.test/plain', headers: { host: 'site.test' } }, (res) => { res.resume(); r(res.statusCode || 0) }))
  assert.equal(plain, 403, 'plain http through the proxy')
  assert.deepEqual(seen, [], 'nothing reached the site')
  assert.deepEqual(upgrades, [])
  assert.ok(proxy.refused().count >= 14, String(proxy.refused().count))
  assert.ok(proxy.refused().list.some((l) => l.startsWith('CONNECT evil.test:443')), proxy.refused().list.join('\n'))
})

test('a site the proxy cannot reach is a 502 the reader can name, never another way out', async (t) => {
  const proxy = await startReadProxy({ hosts: ['site.test'], upstream: { resolve: () => ({ host: '127.0.0.1', port: 1 }) } })
  t.after(() => proxy.close())
  const r = await through(proxy, proxy.spki, 'site.test', { path: '/' })
  assert.equal(r.status, 502)
  assert.equal(r.headers['x-totem-read-proxy'], 'upstream-failed')
  assert.equal(proxy.upstreamFailed(), 1)
})

test("readPage's Chromium has one way out: the proxy, loopback included, no names, no QUIC, no unproxied UDP (#476 r5 S2)", () => {
  const { args } = readOnlyLaunchOptions({ executablePath: '/bin/chromium', proxyPort: 4321, spki: 'abc=' })
  for (const flag of ['--proxy-server=http://127.0.0.1:4321', '--proxy-bypass-list=<-loopback>', '--ignore-certificate-errors-spki-list=abc=', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', '--disable-quic', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp']) {
    assert.ok(args.includes(flag), flag)
  }
  const disabled = args.filter((a) => a.startsWith('--disable-features='))
  assert.equal(disabled.length, 1, 'one --disable-features, since Chromium keeps only the last')
  for (const f of ['Reporting', 'NetworkErrorLogging']) assert.ok(disabled[0].split('=')[1].split(',').includes(f), f)
  assert.ok(!args.some((a) => /^--proxy-bypass-list=(?!<-loopback>$)/.test(a)), 'nothing else bypasses the proxy')
})

test('the proxy says why it answered 502, so Chromium shows the answer rather than throwing (#476 r5 F17)', async (t) => {
  const proxy = await startReadProxy({ hosts: ['site.test'], upstream: { ports: [443], resolve: () => ({ host: '127.0.0.1', port: 1 }) } })
  t.after(() => proxy.close())
  const r = await through(proxy, proxy.spki, 'site.test', { path: '/' })
  assert.equal(r.status, 502)
  assert.ok(Number(r.headers['content-length']) > 0 && r.body.length > 0, 'a body')
})

test('closing the browser closes the reads still in flight (#476 r5 N2)', async () => {
  let release = () => {}
  const launched = new Promise<void>((r) => { release = r })
  let closed = 0
  const fakeBrowser = { close: async () => { closed += 1 }, newBrowserCDPSession: async () => { throw new Error('none') }, newContext: async () => new Promise(() => {}) }
  const reads = createReadPage({ executablePath: '/bin/chromium', loadPlaywright: async () => ({ chromium: { launch: async () => { release(); return fakeBrowser } } }) as any })
  const pending = reads.readPage({ url: 'https://site.test/', hosts: ['site.test'] })
  pending.catch(() => {})
  await launched
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(reads.active(), 1)
  await reads.closeAll()
  assert.ok(closed >= 1, 'its Chromium was closed')
})
