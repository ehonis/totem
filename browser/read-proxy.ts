// The only way out of a read-only page load (readPage in read-page.ts, #476 r4 F2).
//
// readPage's Chromium is launched with this proxy as its sole route to the network:
// every request, the page's, a frame's in another process, a worker's, the network
// service's own reports, goes through it, and Chromium resolves no names itself. The
// proxy ends TLS with a certificate made for this one launch, which Chromium accepts
// only because it is told that key's hash (--ignore-certificate-errors-spki-list);
// no certificate is ever added to any trust store. It then forwards a request only
// when it is a GET or HEAD with no body, to a host readPage was given (that host or
// a subdomain), on 443, and not an upgrade. Everything else gets the same fixed 403
// and is counted. Upstream it is Node's own https with ordinary certificate checks.
//
// Kept on its own so the change flow can protect it (dev/change.ts PROTECTED_FILES):
// the promise never to act on X or LinkedIn rests on it, not on Chromium's flags or
// Playwright's routes, which stay as an inner layer.

import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'

export interface ReadProxyUpstream {
  /** Tests only: ports an allowed host may be asked on (default 443). */
  ports?: number[]
  /** Tests only: where an allowed host really answers. */
  resolve?: (host: string, port: number) => { host: string; port: number }
  /** Tests only: the CA that host's certificate comes from. */
  ca?: string | Buffer
}

export interface ReadProxy {
  port: number
  /** base64 SHA-256 of the certificate's public key, for --ignore-certificate-errors-spki-list. */
  spki: string
  refused: () => { count: number; list: string[] }
  upstreamFailed: () => number
  close: () => Promise<void>
}

const REFUSED_BODY = 'Refused by Totem: a read-only page may only GET from the hosts it was given.'
const REFUSED_CONNECT = `HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(REFUSED_BODY)}\r\nConnection: close\r\n\r\n${REFUSED_BODY}`
// Hop-by-hop headers, never passed on in either direction.
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'proxy-authorization', 'proxy-authenticate', 'te', 'trailer', 'transfer-encoding', 'upgrade'])
// Answers that would have Chromium send reports or try another transport later.
const DROP_RESPONSE = new Set([...HOP, 'report-to', 'reporting-endpoints', 'nel', 'alt-svc'])
const UPSTREAM_TIMEOUT_MS = 30_000
const UPSTREAM_FAILED_BODY = Buffer.from('No connection through the read-only proxy.\n')

/** Whether `host` is one of `hosts` or under one. Names only: an address is never allowed. */
export function readHostAllowed(host: string, hosts: readonly string[]) {
  const h = String(host || '').toLowerCase()
  if (!h || net.isIP(h.replace(/^\[|\]$/g, ''))) return false
  return hosts.some((a) => { const x = String(a || '').toLowerCase(); return Boolean(x) && (h === x || h.endsWith(`.${x}`)) })
}

/** "host:port" from a CONNECT line, or null. */
function connectTarget(raw: string) {
  const m = /^([a-z0-9.-]+):(\d{1,5})$/i.exec(String(raw || ''))
  if (!m) return null
  const port = Number(m[2])
  if (!(port > 0 && port < 65536)) return null
  return { host: m[1].toLowerCase(), port }
}

// --- a self-signed certificate, made with node:crypto alone ---------------------

function der(tag: number, ...parts: Buffer[]) {
  const body = Buffer.concat(parts)
  let len: Buffer
  if (body.length < 0x80) len = Buffer.from([body.length])
  else {
    const bytes: number[] = []
    for (let n = body.length; n > 0; n = Math.floor(n / 256)) bytes.unshift(n & 0xff)
    len = Buffer.from([0x80 | bytes.length, ...bytes])
  }
  return Buffer.concat([Buffer.from([tag]), len, body])
}
const seq = (...p: Buffer[]) => der(0x30, ...p)
/** A DER INTEGER, minimal and positive: leading zero bytes dropped, one put back when the high bit is set. */
export function derInteger(b: Buffer) {
  let i = 0
  while (i < b.length - 1 && b[i] === 0) i++
  const v = b.subarray(i)
  return der(0x02, v[0] & 0x80 ? Buffer.concat([Buffer.from([0]), v]) : v)
}
const integer = derInteger
function oid(dotted: string) {
  const [a, b, ...rest] = dotted.split('.').map(Number)
  const out = [40 * a + b]
  for (const v of rest) {
    const bytes = [v & 0x7f]
    for (let m = v >> 7; m; m >>= 7) bytes.unshift((m & 0x7f) | 0x80)
    out.push(...bytes)
  }
  return der(0x06, Buffer.from(out))
}
const utcTime = (d: Date) => der(0x17, Buffer.from(`${d.toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`))
const ECDSA_SHA256 = () => seq(oid('1.2.840.10045.4.3.2'))

/**
 * A P-256 key and a one-day self-signed certificate for `names`, as PEM, with the
 * base64 SHA-256 of its public key (what Chromium's SPKI list names).
 */
export function readProxyCertificate(names: readonly string[], now = new Date()) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' }) as Buffer
  const serial = randomBytes(16)
  serial[0] &= 0x7f
  const name = seq(der(0x31, seq(oid('2.5.4.3'), der(0x0c, Buffer.from('Totem read-only proxy')))))
  const dns = [...new Set(names.flatMap((n) => [n, `*.${n}`]))].filter((n) => /^[*a-z0-9.-]+$/i.test(n))
  const san = seq(oid('2.5.29.17'), der(0x04, seq(...dns.map((n) => der(0x82, Buffer.from(n))))))
  const tbs = seq(
    der(0xa0, integer(Buffer.from([2]))),
    integer(serial),
    ECDSA_SHA256(),
    name,
    seq(utcTime(new Date(now.getTime() - 60 * 60_000)), utcTime(new Date(now.getTime() + 24 * 60 * 60_000))),
    name,
    spkiDer,
    der(0xa3, seq(san)),
  )
  const signature = sign('sha256', tbs, privateKey)
  const certDer = seq(tbs, ECDSA_SHA256(), der(0x03, Buffer.concat([Buffer.from([0]), signature])))
  const cert = `-----BEGIN CERTIFICATE-----\n${certDer.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`
  const key = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
  return { cert, key, spki: createHash('sha256').update(spkiDer).digest('base64') }
}

// --- the proxy -------------------------------------------------------------------

/** Start a proxy on an ephemeral 127.0.0.1 port that lets out only reads of `hosts`. */
export async function startReadProxy({ hosts, upstream = {} }: { hosts: readonly string[]; upstream?: ReadProxyUpstream }): Promise<ReadProxy> {
  const allowed = hosts.map((h) => String(h || '').toLowerCase()).filter(Boolean)
  if (!allowed.length) throw new Error('A read-only proxy needs the hosts it may reach.')
  const ports = upstream.ports?.length ? upstream.ports : [443]
  const { cert, key, spki } = readProxyCertificate(allowed)
  const secureContext = tls.createSecureContext({ cert, key })
  const agent = new https.Agent({ keepAlive: true, maxSockets: 6, ...(upstream.ca ? { ca: upstream.ca } : {}) })
  const targets = new WeakMap<object, { host: string; port: number }>()
  const sockets = new Set<net.Socket>()
  const refusedList: string[] = []
  let refusedCount = 0
  let failed = 0
  const refuse = (why: string) => { refusedCount++; if (refusedList.length < 40) refusedList.push(why.slice(0, 200)) }
  const deny = (res: http.ServerResponse) => {
    if (res.headersSent) return res.destroy()
    res.writeHead(403, { 'content-type': 'text/plain', 'content-length': String(Buffer.byteLength(REFUSED_BODY)), connection: 'close' })
    res.end(REFUSED_BODY)
  }
  const denySocket = (socket: net.Socket) => { try { socket.end(REFUSED_CONNECT) } catch { socket.destroy() } }
  const track = (s: net.Socket) => { sockets.add(s); s.on('close', () => sockets.delete(s)); s.on('error', () => s.destroy()) }

  // Requests inside a tunnel, after TLS ends here.
  const inner = http.createServer((req, res) => {
    const target = targets.get(req.socket)
    const method = String(req.method || '').toUpperCase()
    const line = `${method} https://${target?.host || '?'}${String(req.url || '').slice(0, 160)}`
    if (!target) { refuse(`${line} (no tunnel)`); return deny(res) }
    if (method !== 'GET' && method !== 'HEAD') { refuse(line); return deny(res) }
    const hostHeader = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '')
    if (hostHeader !== target.host) { refuse(`${line} (Host: ${hostHeader.slice(0, 80)})`); return deny(res) }
    if (req.headers['transfer-encoding'] || Number(req.headers['content-length'] || 0) > 0) { refuse(`${line} (a body)`); return deny(res) }
    if (req.headers.upgrade) { refuse(`${line} (upgrade)`); return deny(res) }
    let path = String(req.url || '/')
    if (!path.startsWith('/')) {
      let u: URL | null = null
      try { u = new URL(path) } catch {}
      if (!u || u.protocol !== 'https:' || u.hostname.toLowerCase() !== target.host) { refuse(`${line} (absolute URL)`); return deny(res) }
      path = `${u.pathname}${u.search}`
    }
    const headers: Record<string, any> = {}
    for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k) && k !== 'content-length' && v != null) headers[k] = v
    const dest = upstream.resolve ? upstream.resolve(target.host, target.port) : { host: target.host, port: target.port }
    const up = https.request({ host: dest.host, port: dest.port, servername: target.host, method, path, headers, agent, timeout: UPSTREAM_TIMEOUT_MS }, (answer) => {
      const out: Record<string, any> = {}
      for (const [k, v] of Object.entries(answer.headers)) if (!DROP_RESPONSE.has(k) && v != null) out[k] = v
      res.writeHead(answer.statusCode || 502, answer.statusMessage, out)
      answer.pipe(res)
      answer.on('error', () => res.destroy())
    })
    up.on('timeout', () => up.destroy(new Error('timed out')))
    up.on('error', () => {
      failed++
      if (res.headersSent) return res.destroy()
      // Not empty: Chromium turns an empty error answer into a thrown navigation error,
      // and the reader then never learns the connection failed (#476 r5 F17).
      res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8', 'x-totem-read-proxy': 'upstream-failed', 'content-length': String(UPSTREAM_FAILED_BODY.length), connection: 'close' })
      res.end(UPSTREAM_FAILED_BODY)
    })
    res.on('close', () => { if (!res.writableFinished) up.destroy() })
    req.resume()
    up.end()
  })
  inner.on('upgrade', (req, socket: net.Socket) => { refuse(`upgrade ${String(req.url || '').slice(0, 160)}`); denySocket(socket) })
  inner.on('connect', (req, socket: net.Socket) => { refuse(`CONNECT ${String(req.url || '').slice(0, 160)} (inside a tunnel)`); denySocket(socket) })
  inner.on('clientError', (_e, socket: net.Socket) => socket.destroy())

  // What Chromium sends the proxy itself: a CONNECT per https origin, nothing else allowed.
  const outer = http.createServer((req, res) => { refuse(`${String(req.method)} ${String(req.url || '').slice(0, 160)} (not a tunnel)`); deny(res) })
  outer.on('connection', track)
  outer.on('upgrade', (req, socket: net.Socket) => { refuse(`upgrade ${String(req.url || '').slice(0, 160)} (not a tunnel)`); denySocket(socket) })
  outer.on('clientError', (_e, socket: net.Socket) => socket.destroy())
  outer.on('connect', (req, socket: net.Socket, head: Buffer) => {
    const target = connectTarget(String(req.url || ''))
    if (!target || !ports.includes(target.port) || !readHostAllowed(target.host, allowed)) {
      refuse(`CONNECT ${String(req.url || '').slice(0, 160)}`)
      return denySocket(socket)
    }
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    if (head?.length) socket.unshift(head)
    // HTTP/1.1 only: no HTTP/2, so no extended CONNECT for a socket inside the tunnel.
    const tunnel = new tls.TLSSocket(socket, { isServer: true, secureContext, ALPNProtocols: ['http/1.1'] })
    tunnel.on('error', () => tunnel.destroy())
    targets.set(tunnel, target)
    inner.emit('connection', tunnel)
  })

  await new Promise<void>((resolve, reject) => { outer.once('error', reject); outer.listen(0, '127.0.0.1', () => { outer.off('error', reject); resolve() }) })
  const { port } = outer.address() as net.AddressInfo
  return {
    port,
    spki,
    refused: () => ({ count: refusedCount, list: refusedList.slice() }),
    upstreamFailed: () => failed,
    async close() {
      for (const s of sockets) s.destroy()
      agent.destroy()
      inner.close()
      await new Promise<void>((r) => outer.close(() => r()))
    },
  }
}

/**
 * Why a read came back as a site refusing it rather than a page: a 403 or 429, a
 * bot check's page, or the proxy unable to reach the site at all. The read goes only
 * through the proxy, so a site that dislikes its connection must be reported, never
 * worked around (#476 r4 F2).
 */
export function readRefusal(page: { status?: number | null; title?: string | null; upstreamFailed?: number } | null | undefined) {
  if (!page) return null
  const status = Number(page.status) || 0
  if (status === 403 || status === 429) return `HTTP ${status}`
  if (/^(just a moment|attention required|access denied|verify you are human|are you a robot)/i.test(String(page.title || '').trim())) return 'a bot check'
  if ((status === 502 || status === 503 || status === 504 || !status) && Number(page.upstreamFailed) > 0) return 'no connection through the read-only proxy'
  return null
}
