// The in-app reader view: a read's article as plain paragraphs, fetched by the
// bridge (a GET, no cookies) so the page's scripts, trackers and sign-in walls
// never reach the owner's device. Not a full Readability: the article or main
// element's headings, paragraphs and list items, which is what a short read is.
//
// A card's link is the web's text, so the fetch is held to public addresses:
// every address a name resolves to is checked, the connection is made to the
// address that was checked (no second lookup a rebinding server could answer
// differently), every redirect is checked again, and the body is read only up to
// its cap. Extraction scans the page once, so no page can make it backtrack.
import { lookup as dnsLookup } from 'node:dns/promises'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { BlockList, isIP } from 'node:net'
import { Readable } from 'node:stream'

const MAX_BYTES = 2_000_000
const MAX_TEXT = 40_000
const WORDS_PER_MINUTE = 230
const TIMEOUT_MS = 10_000

export interface ReaderDoc { title: string; site: string; url: string; blocks: { kind: 'h' | 'p' | 'li'; text: string }[]; minutes: number }

/* ------------------------------------------------------------ addresses */

// Everything that is not the public internet: loopback, private, shared (CGNAT,
// which Tailscale uses), link-local, documentation, benchmarking, multicast,
// reserved, and the IPv6 ranges that embed or translate to IPv4.
const BLOCKED = new BlockList()
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) BLOCKED.addSubnet(net, bits, 'ipv4')
for (const [net, bits] of [
  ['::', 96], // unspecified, loopback and the old IPv4-compatible form
  ['64:ff9b::', 96], ['64:ff9b:1::', 48], // NAT64: reaches IPv4 through a translator
  ['100::', 64], // discard
  ['2001::', 23], // IETF protocol assignments, Teredo included
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4: an IPv4 address inside
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
] as const) BLOCKED.addSubnet(net, bits, 'ipv6')

/** An IPv6 address as its eight 16-bit groups, or null when it is not one. */
function v6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase()
  if (s.includes('%')) return null
  // A dotted IPv4 tail (::ffff:127.0.0.1) becomes its two groups.
  const dotted = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s)
  if (dotted) {
    const b = dotted.slice(1).map(Number)
    if (b.some((n) => n > 255)) return null
    s = `${s.slice(0, dotted.index)}${((b[0] << 8) | b[1]).toString(16)}:${((b[2] << 8) | b[3]).toString(16)}`
  }
  const halves = s.split('::')
  if (halves.length > 2) return null
  const part = (h: string) => (h ? h.split(':') : [])
  const head = part(halves[0])
  const tail = halves.length === 2 ? part(halves[1]) : []
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null
  const all = [...head, ...Array(fill).fill('0'), ...tail]
  if (all.length !== 8 || !all.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null
  return all.map((g) => parseInt(g, 16))
}

const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`

/**
 * Whether an address is safe to fetch from: a public IPv4 address, or a global
 * IPv6 unicast address that is not one of the special ranges. Mapped IPv4 in any
 * spelling (::ffff:7f00:1, ::ffff:127.0.0.1) is judged as the IPv4 address it is.
 * Anything that does not parse is not public.
 */
export function publicAddress(ip: string): boolean {
  const host = String(ip || '').replace(/^\[|\]$/g, '')
  if (isIP(host) === 4) return !BLOCKED.check(host, 'ipv4')
  if (isIP(host) !== 6) return false
  const g = v6Groups(host)
  if (!g) return false
  // ::ffff:a.b.c.d and the SIIT form ::ffff:0:a.b.c.d carry an IPv4 address.
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return publicAddress(v4(g[6], g[7]))
  if (g.slice(0, 4).every((x) => x === 0) && g[4] === 0xffff && g[5] === 0) return publicAddress(v4(g[6], g[7]))
  // Only global unicast (2000::/3) is the public internet.
  if ((g[0] & 0xe000) !== 0x2000) return false
  return !BLOCKED.check(g.map((x) => x.toString(16)).join(':'), 'ipv6')
}

/** Loopback, private, link-local and every other non-public address. */
export const privateAddress = (ip: string) => !publicAddress(ip)

const notPublic = () => Object.assign(new Error('that address is not public'), { code: 'ENOTPUBLIC' })

export type Resolve = (host: string, opts: { all: true }) => Promise<{ address: string; family?: number }[]>

/** Check a URL before anything is sent: a web page, on a name or address that is public. */
export async function assertPublic(url: URL, resolve: Resolve) {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('only web pages open in the reader')
  if (url.username || url.password) throw new Error('that link carries a sign-in')
  // `localhost.` is localhost: a name's trailing dots go before the check.
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '')
  if (!host || /^localhost$|\.localhost$|\.local$|\.internal$|\.home\.arpa$/i.test(host)) throw notPublic()
  if (isIP(host)) {
    if (!publicAddress(host)) throw notPublic()
    return
  }
  const addresses = await resolve(host, { all: true })
  if (!addresses.length || addresses.some((a) => !publicAddress(a.address))) throw notPublic()
}

/**
 * A `lookup` for the connection itself: the name is resolved once more and every
 * answer checked, and the socket connects to the answer that was checked. A server
 * that answers public for the first lookup and loopback for the second is refused.
 */
export function pinnedLookup(resolve: Resolve) {
  return (hostname: string, options: any, callback: (...args: any[]) => void) => {
    if (typeof options === 'function') { callback = options; options = {} }
    resolve(hostname, { all: true }).then((answers) => {
      if (!answers.length || answers.some((a) => !publicAddress(a.address))) return callback(notPublic())
      const list = answers.map((a) => ({ address: a.address, family: a.family || isIP(a.address) }))
      if (options?.all) callback(null, list)
      else callback(null, list[0].address, list[0].family)
    }, (e) => callback(e))
  }
}

const NULL_BODY = new Set([101, 204, 205, 304])

/** One GET over node:http(s) through the pinned lookup, as a fetch Response. No agent, no keep-alive. */
export function pinnedFetch(resolve: Resolve): typeof fetch {
  return ((input: string | URL, init: any = {}) => new Promise<Response>((done, fail) => {
    const url = new URL(String(input))
    const request = url.protocol === 'https:' ? httpsRequest : httpRequest
    const req = request(url, { method: 'GET', headers: init.headers || {}, signal: init.signal, agent: false, lookup: pinnedLookup(resolve) as any }, (res) => {
      const headers = new Headers()
      for (const [k, v] of Object.entries(res.headers)) if (v != null) headers.set(k, Array.isArray(v) ? v.join(', ') : String(v))
      const status = res.statusCode || 0
      if (status < 200 || status > 599 || NULL_BODY.has(status)) {
        res.resume()
        done(new Response(null, { status: status >= 200 && status <= 599 ? status : 502, headers }))
        return
      }
      done(new Response(Readable.toWeb(res) as any, { status, headers }))
    })
    req.on('error', fail)
    req.end()
  })) as typeof fetch
}

/** A body read up to `max` bytes; the rest is never read, and the connection is closed. */
export async function readCapped(r: Response, max = MAX_BYTES): Promise<string> {
  if (!r.body) return ''
  const reader = r.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      size += value.length
      if (size >= max) break
    }
  } finally {
    reader.cancel().catch(() => {})
  }
  return new TextDecoder().decode(Buffer.concat(chunks).subarray(0, max))
}

/* ----------------------------------------------------------- extraction */

const decode = (s: string) => s
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&#39;|&apos;|&rsquo;|&lsquo;/g, "'").replace(/&ldquo;|&rdquo;/g, '"').replace(/&mdash;/g, '—').replace(/&ndash;/g, '–')
  .replace(/&#(\d{1,6});/g, (_, n) => { const c = Number(n); return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : ' ' })
  .replace(/&amp;/g, '&')

const TAG_AT = /^<(\/?)([a-zA-Z][a-zA-Z0-9]{0,15})(?=[\s/>]|$)/
const SKIP = new Set(['script', 'style', 'noscript', 'svg', 'nav', 'header', 'footer', 'aside', 'form', 'iframe', 'template', 'button', 'select', 'textarea'])

interface Tag { name: string; close: boolean; start: number; end: number }

/** Each tag in one pass. A `<` that starts no tag is text; a tag never closed ends the scan. */
function* scanTags(doc: string): Generator<Tag> {
  for (let i = 0; ;) {
    const lt = doc.indexOf('<', i)
    if (lt < 0) return
    const m = TAG_AT.exec(doc.slice(lt, lt + 18))
    if (!m) { i = lt + 1; continue }
    const gt = doc.indexOf('>', lt)
    if (gt < 0) return
    yield { name: m[2].toLowerCase(), close: m[1] === '/', start: lt, end: gt + 1 }
    i = gt + 1
  }
}

/** The page with comments and non-content elements (scripts, styles, navigation) taken out, in one pass. */
function stripNonContent(doc: string): string {
  const lower = doc.toLowerCase()
  let out = ''
  let from = 0
  for (let i = 0; ;) {
    const lt = doc.indexOf('<', i)
    if (lt < 0) break
    if (doc.startsWith('<!--', lt)) {
      out += `${doc.slice(from, lt)} `
      const end = doc.indexOf('-->', lt + 4)
      if (end < 0) return out
      i = from = end + 3
      continue
    }
    const m = TAG_AT.exec(doc.slice(lt, lt + 18))
    if (!m || m[1] || !SKIP.has(m[2].toLowerCase())) { i = lt + 1; continue }
    out += `${doc.slice(from, lt)} `
    // To its closing tag; one never closed takes the rest of the page with it.
    const close = lower.indexOf(`</${m[2].toLowerCase()}`, lt + 1)
    const gt = close < 0 ? -1 : doc.indexOf('>', close)
    if (gt < 0) return out
    i = from = gt + 1
  }
  return out + doc.slice(from)
}

/** Text without its tags, entities decoded, whitespace folded. Linear. */
function textOf(html: string): string {
  if (!html.includes('<')) return decode(html).replace(/\s+/g, ' ').trim()
  let out = ''
  let from = 0
  for (const tag of scanTags(html)) {
    out += `${html.slice(from, tag.start)} `
    from = tag.end
  }
  // A tag left open at the end is dropped, not shown.
  const rest = html.slice(from)
  const open = rest.search(/<\/?[a-zA-Z]/)
  out += open < 0 ? rest : rest.slice(0, open)
  return decode(out).replace(/\s+/g, ' ').trim()
}

const BLOCK = new Set(['h1', 'h2', 'h3', 'p', 'li'])

/** The readable part of a page. Pure, so it is tested on fixtures. */
export function extractReadable(html: string, url: string): ReaderDoc {
  const raw = String(html).slice(0, MAX_BYTES)
  // The title is in the head: look in the first 64 KB, not the whole 2 MB.
  const head = raw.slice(0, 64 * 1024)
  const title = textOf(head.match(/<meta[^>]{0,300}property=["']og:title["'][^>]{0,300}content=["']([^"']{1,300})/i)?.[1]
    || head.match(/<title[^>]{0,200}>([^<]{0,400})<\/title>/i)?.[1] || '')
  const doc = stripNonContent(raw)
  const tags = [...scanTags(doc)]
  // The article, else main, else the whole page: from its first opening to its last closing tag.
  let scope = { start: 0, end: doc.length }
  for (const name of ['article', 'main']) {
    const first = tags.find((t) => t.name === name && !t.close)
    const last = tags.findLast((t) => t.name === name && t.close)
    if (first && last && last.start > first.end) { scope = { start: first.end, end: last.start }; break }
  }
  const blocks: ReaderDoc['blocks'] = []
  let total = 0
  let open: { name: string; from: number } | null = null
  const emit = (name: string, body: string) => {
    const t = textOf(body)
    if (t.length < (name === 'p' ? 30 : 3)) return
    blocks.push({ kind: name.startsWith('h') ? 'h' : (name as 'p' | 'li'), text: t })
    total += t.length
  }
  for (const tag of tags) {
    if (tag.start < scope.start || tag.end > scope.end || total > MAX_TEXT) continue
    if (!BLOCK.has(tag.name)) continue
    if (tag.close) {
      if (open && open.name === tag.name) { emit(open.name, doc.slice(open.from, tag.start)); open = null }
      continue
    }
    // A new paragraph, item or heading closes one left open, as a browser does.
    if (open) emit(open.name, doc.slice(open.from, tag.start))
    open = { name: tag.name, from: tag.end }
  }
  if (open && total <= MAX_TEXT) emit(open.name, doc.slice(open.from, scope.end))
  const words = blocks.reduce((n, b) => n + b.text.split(' ').length, 0)
  let site = ''
  try { site = new URL(url).hostname.replace(/^www\./, '') } catch { /* a bad link has no site */ }
  return { title, site, url, blocks, minutes: Math.max(1, Math.round(words / WORDS_PER_MINUTE)) }
}

/* ---------------------------------------------------------------- fetch */

/**
 * Fetch a page for the reader: public addresses only, checked before each hop and
 * again on the connection itself, every redirect checked, the body read up to a cap.
 * `fetchImpl` and `resolve` are for tests; the default connects through `pinnedFetch`.
 */
export async function fetchReadable(rawUrl: string, { fetchImpl, resolve = dnsLookup as unknown as Resolve }: { fetchImpl?: typeof fetch; resolve?: Resolve } = {}): Promise<ReaderDoc> {
  const get = fetchImpl || pinnedFetch(resolve)
  let url = new URL(rawUrl)
  for (let hop = 0; hop < 4; hop += 1) {
    await assertPublic(url, resolve)
    const r = await get(url.toString(), {
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { accept: 'text/html,application/xhtml+xml', 'user-agent': 'Mozilla/5.0 (compatible; totem-reader/1.0)' },
    })
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
      r.body?.cancel().catch(() => {})
      url = new URL(r.headers.get('location'), url)
      continue
    }
    if (!r.ok) { r.body?.cancel().catch(() => {}); throw new Error(`the page answered ${r.status}`) }
    const type = r.headers.get('content-type') || ''
    if (type && !/html|xml/i.test(type)) { r.body?.cancel().catch(() => {}); throw new Error('that link is not a web page') }
    return extractReadable(await readCapped(r), url.toString())
  }
  throw new Error('too many redirects')
}
