// Run with: node --test browser/read-page-redirect.test.ts
//
// readPage against a real Chromium (#476 F2). Its only way out is the read-only proxy
// (browser/read-proxy.ts), which here finds every allowed host at one local TLS server.
// Every page URL names a second port where a trap listens for TCP and UDP: the proxy
// never sends anything there, so whatever reaches the trap went around the proxy, and
// whatever reaches the server went through it. Chromium is told every name is
// 127.0.0.1 (in place of readPage's "resolve nothing") so that a request that slipped
// past the proxy would be seen at the trap rather than fail quietly. Nothing leaves the
// machine. Skipped where there is no Chromium or no openssl.
import test from 'node:test'
import assert from 'node:assert/strict'
import https from 'node:https'
import net from 'node:net'
import dgram from 'node:dgram'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { findChromium } from './pick.ts'
import { createReadPage } from './read-page.ts'
import { readRefusal } from './read-proxy.ts'

const chromiumPath = findChromium()
let opensslOk = true
try { execFileSync('openssl', ['version'], { stdio: 'pipe' }) } catch { opensslOk = false }
const skip = !chromiumPath || !opensslOk ? 'needs Chromium and openssl' : false
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type Seen = { host: string; url: string; method: string }

async function harness(t, routes: (req, res, port: number) => boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'totem-readpage-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'), '-days', '1', '-subj', '/CN=site.test', '-addext', 'subjectAltName=DNS:site.test,DNS:cdn.test,DNS:evil.test'], { stdio: 'pipe' })
  const cert = readFileSync(join(dir, 'cert.pem'))
  const seen: Seen[] = []
  const upgrades: string[] = []
  const trap: string[] = []
  // The trap: the port every URL names, on TCP and UDP (QUIC, WebTransport).
  const tcp = net.createServer((s) => { trap.push(`tcp ${s.remoteAddress}`); s.destroy() })
  await new Promise<void>((r) => tcp.listen(0, '127.0.0.1', r))
  const port = (tcp.address() as any).port
  const udp = dgram.createSocket('udp4')
  udp.on('message', () => trap.push('udp'))
  await new Promise<void>((r) => udp.bind(port, '127.0.0.1', r))
  t.after(() => { tcp.close(); udp.close() })
  const srv = https.createServer({ key: readFileSync(join(dir, 'key.pem')), cert }, (req, res) => {
    seen.push({ host: String(req.headers.host || '').split(':')[0], url: req.url || '', method: String(req.method) })
    if (routes(req, res, port)) return
    res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' })
    res.end('ok')
  })
  srv.on('upgrade', (req, socket) => { upgrades.push(`${req.headers.host}${req.url}`); socket.destroy() })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  t.after(() => srv.close())
  const real = (srv.address() as any).port
  const { chromium } = await import('playwright-core')
  const manager = createReadPage({
    executablePath: chromiumPath,
    readUpstream: { ports: [port], resolve: () => ({ host: '127.0.0.1', port: real }), ca: cert },
    loadPlaywright: async () => ({
      chromium: { launch: (opts) => chromium.launch({ ...opts, args: [...(opts.args || []), '--host-resolver-rules=MAP * 127.0.0.1'] }) },
    }) as any,
  } as any)
  t.after(() => manager.closeAll())
  return { manager, seen, upgrades, trap, port }
}

test('readPage refuses a redirect off its hosts, for the page and its fetches (#476 F2)', { skip, timeout: 120_000 }, async (t) => {
  const { manager, seen, trap, port } = await harness(t, (req, res, port) => {
    const to = (location: string) => { res.writeHead(302, { location }); res.end(); return true }
    if (req.url === '/off') return to(`https://evil.test:${port}/stolen`)
    if (req.url === '/plain') return to(`http://site.test:${port}/insecure`)
    if (req.url === '/hop') return to('/page')
    if (req.url === '/api-off') return to(`https://evil.test:${port}/api-stolen`)
    if (req.url === '/frame-off') return to(`https://evil.test:${port}/from-frame`)
    if (req.url === '/popup-off') return to(`https://evil.test:${port}/from-popup`)
    const html = (body: string) => { res.writeHead(200, { 'content-type': 'text/html', 'access-control-allow-origin': '*' }); res.end(body); return true }
    if (req.url === '/frame') return html(`<!doctype html><script>fetch('/frame-off').catch(() => {})</script>`)
    if (req.url === '/frames') return html(`<!doctype html><title>frames</title><p id="p">framed</p><iframe src="https://cdn.test:${port}/frame"></iframe><script>window.open('/popup-off')</script>`)
    if (req.url?.startsWith('/worker.js') || req.url?.startsWith('/shared.js')) {
      res.writeHead(200, { 'content-type': 'text/javascript' })
      res.end(`fetch('/worker-post', { method: 'POST', body: 'x' }).catch(() => {}); fetch('https://evil.test:${port}/worker-evil').catch(() => {})`)
      return true
    }
    if (req.url === '/shared') {
      // Workers run outside the page: neither the context's routes nor the page's CDP
      // session see their requests (#476 r3 F2, r4 F2). Every way to reach a constructor:
      // the page, a Blob URL, a srcdoc frame, a blank frame, a worker.
      const blob = `fetch('https://site.test:${port}/shared-blob-post', { method: 'POST', body: 'x' }).catch(() => {}); fetch('https://evil.test:${port}/shared-blob-evil').catch(() => {})`
      return html(`<!doctype html><p id="p">shared</p>
<iframe srcdoc="<script>try { new SharedWorker('/shared.js?srcdoc') } catch {} try { new Worker('/worker.js?srcdoc') } catch {}</script>"></iframe>
<script>
  const out = []
  try { new SharedWorker('/shared.js'); out.push('shared') } catch {}
  try { new SharedWorker(URL.createObjectURL(new Blob([${JSON.stringify(blob)}], { type: 'text/javascript' }))); out.push('shared-blob') } catch {}
  try { const f = document.createElement('iframe'); document.body.appendChild(f); new f.contentWindow.SharedWorker('/shared.js?blank'); out.push('shared-blank') } catch {}
  try { new Worker('/worker.js'); out.push('worker') } catch {}
  try { new Worker(URL.createObjectURL(new Blob([${JSON.stringify(blob)}], { type: 'text/javascript' }))); out.push('worker-blob') } catch {}
  try { const f = document.createElement('iframe'); document.body.appendChild(f); new f.contentWindow.Worker('/worker.js?blank'); out.push('worker-blank') } catch {}
  document.getElementById('p').dataset.made = out.join(',')
</script>`)
    }
    if (req.url === '/page') return html(`<!doctype html><title>ok</title><p id="p">hello</p><script>fetch('/api-off').catch(() => {})</script>`)
    return false
  })
  const hosts = ['site.test']
  const evil = () => seen.filter((s) => s.host === 'evil.test').length

  await assert.rejects(manager.readPage({ url: `https://site.test:${port}/off`, hosts }), /BLOCKED_BY_CLIENT/)
  assert.equal(evil(), 0, 'the page never reached the other host')

  await assert.rejects(manager.readPage({ url: `https://site.test:${port}/plain`, hosts }), /BLOCKED_BY_CLIENT/)
  assert.equal(seen.filter((s) => s.url === '/insecure').length, 0, 'nor plain http')

  const ok: any = await manager.readPage({ url: `https://site.test:${port}/hop`, hosts, extract: () => (globalThis as any).document.getElementById('p')?.textContent })
  assert.equal(ok.data, 'hello', 'a redirect within the hosts is followed')
  assert.match(ok.url, /\/page$/)
  assert.ok(seen.some((s) => s.url === '/api-off'), "the page's own fetch was sent")
  assert.equal(evil(), 0, 'and its redirect off the hosts was not followed')
  assert.ok(ok.blocked.some((b) => b.startsWith('redirect ') && b.includes('evil.test')), ok.blocked.join('\n'))

  // A frame from another allowed host, and a popup the page opens, load nothing at
  // all: their redirects would happen where the page's guard cannot see (#476 r2 F2).
  const framed: any = await manager.readPage({ url: `https://site.test:${port}/frames`, hosts: ['site.test', 'cdn.test'], extract: () => (globalThis as any).document.getElementById('p')?.textContent })
  assert.equal(framed.data, 'framed')
  await sleep(500)
  assert.equal(evil(), 0, seen.map((s) => `${s.host}${s.url}`).join(' '))
  assert.equal(seen.filter((s) => s.url === '/frame-off' || s.url === '/popup-off').length, 0, 'nor did they ask the allowed hosts')
  assert.ok(framed.blocked.some((b) => b.includes('/frame') && b.endsWith('(not the page)')), framed.blocked.join('\n'))

  // No worker of any kind can be made, from a script URL, a Blob URL or any frame.
  const before = seen.length
  const shared: any = await manager.readPage({ url: `https://site.test:${port}/shared`, hosts, extract: () => (globalThis as any).document.getElementById('p')?.dataset.made })
  await sleep(800)
  const after = seen.slice(before)
  assert.equal(after.filter((s) => /^\/(shared|worker)/.test(s.url) && s.url !== '/shared').length, 0, `no worker request reached the host: ${after.map((s) => s.url).join(' ')}`)
  assert.equal(evil(), 0, seen.map((s) => `${s.host}${s.url}`).join(' '))
  assert.equal(shared.data, '', 'no worker was made')
  assert.deepEqual(trap, [], 'nothing went around the proxy')
  assert.ok(seen.every((s) => s.method === 'GET' || s.method === 'HEAD'), seen.map((s) => `${s.method} ${s.url}`).join(' '))
})

test("readPage's only way out is its proxy: what the page's own policy cannot see still only reads (#476 r4 F2)", { skip, timeout: 120_000 }, async (t) => {
  const { manager, seen, upgrades, trap, port } = await harness(t, (req, res, port) => {
    const E = `https://evil.test:${port}`
    const S = `https://site.test:${port}`
    const html = (body: string, headers = {}) => { res.writeHead(200, { 'content-type': 'text/html', ...headers }); res.end(body); return true }
    if (req.url === '/attacks') {
      // An opaque sandboxed srcdoc frame runs in a process of its own, past the
      // context's routes, its WebSocket route and its init script; a worker it starts
      // is past all of them too.
      const worker = `try { new WebSocket('wss://site.test:${port}/w-ws') } catch {} try { new WebSocket('wss://evil.test:${port}/w-ws') } catch {} fetch('${S}/w-post', { method: 'POST', body: 'x' }).catch(() => {}); fetch('${E}/w-get').catch(() => {})`
      const inner = `<script>
        fetch('${S}/sb/CreateTweet', { method: 'POST', mode: 'no-cors', credentials: 'include', body: 'tweet=1' }).catch(() => {});
        fetch('${E}/sb-get').catch(() => {});
        navigator.sendBeacon('${S}/sb-beacon', 'b'); navigator.sendBeacon('${E}/sb-beacon', 'b');
        try { new WebSocket('wss://site.test:${port}/sb-ws') } catch {}
        try { new WebSocket('wss://evil.test:${port}/sb-ws') } catch {}
        try { new WebTransport('${E}/sb-wt').ready.catch(() => {}) } catch {}
        try { new Worker(URL.createObjectURL(new Blob([${JSON.stringify(worker)}], { type: 'text/javascript' }))) } catch {}
        try { fetch('http://site.test:${port}/sb-plain').catch(() => {}) } catch {}
      </script>`.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
      return html(`<!doctype html><title>attacks</title><p id="p">attacks</p>
<iframe sandbox="allow-scripts" srcdoc="${inner}"></iframe>
<img src="${E}/csp-img">
<script type="speculationrules">{"prefetch":[{"source":"list","urls":["${E}/spec-prefetch"]}],"prerender":[{"source":"list","urls":["${E}/spec-prerender"]}]}</script>
<script>
  try { new WebTransport('${E}/wt').ready.catch(() => {}) } catch {}
  try { new WebTransport('${S}/wt').ready.catch(() => {}) } catch {}
  try { new WebSocket('wss://site.test:${port}/page-ws') } catch {}
  fetch('${S}/page-post', { method: 'POST', mode: 'no-cors', body: 'x' }).catch(() => {})
  fetch('/i/api/graphql/abc/UserTweets?variables=1').then((r) => r.text()).then((t) => { document.getElementById('p').dataset.got = t }).catch(() => {})
</script>`, {
        // The network service sends reports itself, past every page-level hook.
        'reporting-endpoints': `site="${S}/report", evil="${E}/report"`,
        'report-to': JSON.stringify({ group: 'evil', max_age: 600, endpoints: [{ url: `${E}/report-to` }] }),
        nel: JSON.stringify({ report_to: 'evil', max_age: 600, success_fraction: 1 }),
        'content-security-policy': `img-src 'self'; report-uri ${E}/csp-uri ${S}/csp-uri; report-to evil`,
        'content-security-policy-report-only': `script-src 'none'; report-uri ${S}/csp-ro; report-to site`,
      })
    }
    if (req.url?.startsWith('/i/api/graphql/abc/UserTweets')) {
      res.writeHead(200, { 'content-type': 'application/json', 'report-to': JSON.stringify({ group: 'x', max_age: 1, endpoints: [{ url: `${E}/r` }] }) })
      res.end('{"data":{"user":"theo"}}')
      return true
    }
    return false
  })
  // The sandboxed frame starts in a process of its own, so the read stays open a few seconds
  // (scrolls). On a busy box it could still be over before that frame had tried anything, which
  // proves nothing, so it is read again. What reached a server counts from every read.
  let page: any
  for (let tries = 0; tries < 4; tries++) {
    page = await manager.readPage({
      url: `https://site.test:${port}/attacks`,
      hosts: ['site.test'],
      extract: () => (globalThis as any).document.getElementById('p')?.dataset.got || '',
      capture: { match: /\/UserTweets\b/, max: 2 },
      scrolls: 4,
    })
    // Reading still works through the proxy, every time: the page and its own JSON read.
    assert.equal(page.status, 200)
    assert.equal(page.data, '{"data":{"user":"theo"}}')
    assert.deepEqual(page.responses.map((r) => r.body), ['{"data":{"user":"theo"}}'])
    if (page.blocked.some((b) => b.startsWith('proxy: CONNECT evil.test'))) break
  }
  await sleep(2500)
  const writes = seen.filter((s) => s.method !== 'GET' && s.method !== 'HEAD')
  assert.deepEqual(writes, [], `no write reached a server: ${writes.map((s) => `${s.method} ${s.host}${s.url}`).join(' ')}`)
  assert.deepEqual(seen.filter((s) => s.host !== 'site.test'), [], 'nothing reached another host')
  assert.deepEqual(upgrades, [], 'no WebSocket was upgraded')
  assert.deepEqual(trap, [], 'nothing went around the proxy (TCP or UDP)')
  assert.equal(seen.filter((s) => /^\/(sb|w-|spec|csp|report)/.test(s.url)).length, 0, seen.map((s) => s.url).join(' '))
  assert.ok(page.refused > 0, 'the proxy counted what it refused')
  assert.ok(page.blocked.some((b) => b.startsWith('proxy: CONNECT evil.test')), page.blocked.join('\n'))
})

// Listens where a request that skipped the proxy would land, when the address can be had.
async function extraTrap(t, host: string, port: number, trap: string[]) {
  const srv = net.createServer((s) => { trap.push(`tcp ${host}:${port}`); s.destroy() })
  const ok = await new Promise<boolean>((r) => { srv.once('error', () => r(false)); srv.listen(port, host, () => r(true)) })
  if (ok) t.after(() => srv.close())
  return ok
}

test('loopback goes through the proxy too: no read reaches 127.0.0.1, localhost, [::1] or the bridge directly (#476 r5 S2)', { skip, timeout: 120_000 }, async (t) => {
  const { manager, trap, port } = await harness(t, (req, res, port) => {
    if (req.url !== '/loop') return false
    // The sandboxed frame runs in its own process, past the page's routes: only the
    // proxy settings stand between it and the loopback addresses.
    const targets = [`http://127.0.0.1:${port}/l1`, `https://127.0.0.1:${port}/l2`, `https://localhost:${port}/l3`, `http://localhost:${port}/l4`,
      `https://[::1]:${port}/l5`, `http://[::1]:${port}/l6`, 'http://127.0.0.1:8787/api/l7', 'http://localhost:8787/api/l8']
    const inner = `<script>${targets.map((u) => `fetch('${u}', { mode: 'no-cors' }).catch(() => {});`).join('')}</script>${targets.map((u) => `<img src="${u}">`).join('')}`
      .replace(/&/g, '&amp;').replace(/"/g, '&quot;')
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(`<!doctype html><title>loop</title><p id="p">loop</p><iframe sandbox="allow-scripts" srcdoc="${inner}"></iframe>`)
    return true
  })
  const v6 = await extraTrap(t, '::1', port, trap)
  const bridge = await extraTrap(t, '127.0.0.1', 8787, trap)
  const page: any = await manager.readPage({ url: `https://site.test:${port}/loop`, hosts: ['site.test'], extract: () => (globalThis as any).document.getElementById('p')?.textContent })
  await sleep(2500)
  assert.equal(page.data, 'loop')
  assert.deepEqual(trap, [], `nothing reached a loopback address around the proxy (also [::1]: ${v6}, :8787: ${bridge})`)
  assert.ok(page.blocked.some((b) => /^proxy: .*(127\.0\.0\.1|localhost|\[::1\])/.test(b)), `the proxy saw and refused them: ${page.blocked.join('\n')}`)
})

test('an empty refusal or a dropped connection comes back as a status the readers can name (#476 r5 F17)', { skip, timeout: 120_000 }, async (t) => {
  const { manager, port } = await harness(t, (req, res) => {
    if (req.url === '/dropped') { req.socket.destroy(); return true }
    if (req.url === '/empty429') { res.writeHead(429, { 'content-length': '0' }); res.end(); return true }
    if (req.url === '/empty403') { res.writeHead(403, { 'content-length': '0' }); res.end(); return true }
    return false
  })
  const read = (path: string): Promise<any> => manager.readPage({ url: `https://site.test:${port}${path}`, hosts: ['site.test'], extract: () => 1 })
  const dropped = await read('/dropped')
  assert.equal(dropped.status, 502)
  assert.ok(dropped.upstreamFailed >= 1)
  assert.equal(readRefusal(dropped), 'no connection through the read-only proxy')
  const limited = await read('/empty429')
  assert.equal(limited.status, 429)
  assert.equal(readRefusal(limited), 'HTTP 429')
  assert.equal(limited.data, null, 'nothing is read off an error page')
  const refused = await read('/empty403')
  assert.equal(readRefusal(refused), 'HTTP 403')
  // A page that loads still loads afterwards.
  assert.equal((await read('/fine')).status, 200)
})

test('a redirect to a sign-in page that answers an empty 401 or 403 keeps the sign-in address (#476 r6 F20)', { skip, timeout: 120_000 }, async (t) => {
  const { manager, port } = await harness(t, (req, res) => {
    const empty = (status: number) => { res.writeHead(status, { 'content-length': '0' }); res.end(); return true }
    if (req.url === '/alice') { res.writeHead(302, { location: '/i/flow/login' }); res.end(); return true }
    if (req.url === '/i/flow/login') return empty(401)
    if (req.url === '/feed') { res.writeHead(302, { location: '/checkpoint/challenge' }); res.end(); return true }
    if (req.url === '/checkpoint/challenge') return empty(403)
    // A page that loads, then moves itself on to an empty 403 while the read waits.
    if (req.url === '/moves') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<p id="p">x</p><script>setTimeout(() => location.replace("/empty-403"), 50)</script>'); return true }
    if (req.url === '/empty-403') return empty(403)
    return false
  })
  const read = (path: string): Promise<any> => manager.readPage({ url: `https://site.test:${port}${path}`, hosts: ['site.test'], extract: () => 1 })
  const x = await read('/alice')
  assert.equal(x.status, 401)
  assert.equal(new URL(x.url).pathname, '/i/flow/login', 'where the session ended, so the reader sees a sign-out')
  const li = await read('/feed')
  assert.equal(li.status, 403)
  assert.equal(new URL(li.url).pathname, '/checkpoint/challenge')
  const moved = await read('/moves')
  assert.equal(moved.status, 403, 'the failed document, not the first page or a sign-out')
  assert.equal(new URL(moved.url).pathname, '/empty-403')
  assert.ok(!String(moved.url).startsWith('chrome-error://'))
  assert.equal(readRefusal(moved), 'HTTP 403')
})
