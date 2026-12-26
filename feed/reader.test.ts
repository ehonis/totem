// Run with: node --test feed/reader.test.ts
import test from 'node:test'
import assert from 'node:assert/strict'

import { extractReadable, fetchReadable, pinnedLookup, privateAddress } from './reader.ts'

const PAGE = `<html><head><title>Ignored</title><meta property="og:title" content="Prompt caching, explained"></head>
<body><nav><p>Home · About · A long navigation paragraph that should never appear in the reader view.</p></nav>
<article><h1>Prompt caching</h1><p>Cache hits now survive tool-list changes, and the one-hour TTL makes idle chats cheap.</p>
<script>document.write('<p>injected paragraph that must not be read at all, ever</p>')</script>
<ul><li>Put stable context first</li></ul><p>Short.</p><p>The last paragraph has enough words to count as a paragraph &amp; it decodes entities.</p></article>
<footer><p>Footer text that is long enough to be a paragraph but sits outside the article.</p></footer></body></html>`

test('the reader keeps the article\'s headings, paragraphs and list items, and nothing else', () => {
  const doc = extractReadable(PAGE, 'https://www.simonwillison.net/x')
  assert.equal(doc.title, 'Prompt caching, explained')
  assert.equal(doc.site, 'simonwillison.net')
  assert.deepEqual(doc.blocks.map((b) => b.kind), ['h', 'p', 'li', 'p'])
  assert.ok(doc.blocks[3].text.includes('& it decodes'))
  assert.ok(!JSON.stringify(doc).includes('injected'))
  assert.ok(!JSON.stringify(doc).includes('Footer'))
  assert.equal(doc.minutes, 1)
})

test('the reader fetches public pages only, checking every redirect', async () => {
  assert.ok(privateAddress('127.0.0.1') && privateAddress('10.1.2.3') && privateAddress('192.168.1.1') && privateAddress('100.64.1.2') && privateAddress('::1') && privateAddress('::ffff:127.0.0.1'))
  assert.ok(!privateAddress('93.184.216.34'))
  const resolve = async (host) => [{ address: host === 'evil.example' ? '127.0.0.1' : '93.184.216.34' }]
  await assert.rejects(fetchReadable('http://localhost:8787/api/feed', { resolve, fetchImpl: (async () => { throw new Error('fetched') }) as any }), /not public/)
  await assert.rejects(fetchReadable('https://evil.example/', { resolve, fetchImpl: (async () => { throw new Error('fetched') }) as any }), /not public/)
  const hops: string[] = []
  const fetchImpl = (async (url) => {
    hops.push(url)
    return url.includes('start') ? new Response('', { status: 302, headers: { location: 'https://evil.example/next' } }) : new Response(PAGE, { headers: { 'content-type': 'text/html' } })
  }) as any
  await assert.rejects(fetchReadable('https://good.example/start', { resolve, fetchImpl }), /not public/)
  assert.deepEqual(hops, ['https://good.example/start'])
  await assert.rejects(fetchReadable('file:///etc/passwd', { resolve, fetchImpl }), /only web pages/)
  const ok = await fetchReadable('https://good.example/article', { resolve, fetchImpl })
  assert.equal(ok.title, 'Prompt caching, explained')
})

test('an address is public only when it parses and is in none of the special ranges, in any spelling', () => {
  // Mapped IPv4 in the spelling WHATWG URL gives it (new URL('http://[::ffff:127.0.0.1]/') → [::ffff:7f00:1]).
  for (const ip of ['::ffff:7f00:1', '::ffff:a9fe:a9fe', '::ffff:a00:1', '::ffff:c0a8:101', '::ffff:6440:1', '[::ffff:127.0.0.1]', '::ffff:0:7f00:1',
    '::1', '0:0:0:0:0:0:0:1', '::', '::7f00:1', 'fe80::1', 'fe90::1', 'febf::1', 'fec0::1', 'fc00::1', 'fd12::1', 'ff02::1',
    '64:ff9b::7f00:1', '64:ff9b:1::1', '2001::1', '2001:db8::1', '2002:7f00:1::1', '100::1',
    '0.0.0.0', '169.254.169.254', '100.64.1.2', '192.0.2.1', '198.18.0.1', '224.0.0.1', '255.255.255.255',
    'fe80::1%eth0', 'not-an-ip', '1:2:3', '']) {
    assert.equal(privateAddress(ip), true, `${ip} is not public`)
  }
  for (const ip of ['93.184.216.34', '1.1.1.1', '2606:4700:4700::1111', '2a00:1450:4001::200e', '::ffff:5db8:d822']) {
    assert.equal(privateAddress(ip), false, `${ip} is public`)
  }
  assert.equal(new URL('http://[::ffff:127.0.0.1]/').hostname, '[::ffff:7f00:1]', 'the spelling the guard has to read')
})

test('a redirect to loopback in any spelling is refused before it is fetched', async () => {
  const resolve = async () => [{ address: '93.184.216.34' }]
  for (const location of ['http://[::ffff:7f00:1]:8787/api/feed', 'http://[::ffff:a9fe:a9fe]/latest/meta-data', 'http://[fe90::1]/', 'http://user:pw@good.example/']) {
    const hops: string[] = []
    const fetchImpl = (async (url) => {
      hops.push(url)
      return new Response('', { status: 302, headers: { location } })
    }) as any
    await assert.rejects(fetchReadable('https://good.example/start', { resolve, fetchImpl }), /not public|sign-in/)
    assert.deepEqual(hops, ['https://good.example/start'], `${location} never fetched`)
  }
})

test('the connection itself goes to the address that was checked: a name that rebinds to loopback is refused', async () => {
  const { createServer } = await import('node:http')
  let hits = 0
  const server = createServer((_req, res) => { hits += 1; res.writeHead(200, { 'content-type': 'text/html' }); res.end('<article><p>An internal page that must never be read by the reader view at all.</p></article>') })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as any).port
  try {
    // Public for the check, loopback for the connection: a rebinding DNS server.
    let calls = 0
    const resolve = async () => [{ address: calls++ === 0 ? '93.184.216.34' : '127.0.0.1', family: 4 }]
    await assert.rejects(fetchReadable(`http://rebind.example:${port}/`, { resolve }), /not public/)
    assert.equal(calls, 2, 'resolved again for the connection')
    assert.equal(hits, 0, 'nothing reached the loopback server')
  } finally {
    server.close()
  }
  // The lookup hands the socket the checked answer, in both callback shapes.
  const lookup = pinnedLookup(async () => [{ address: '93.184.216.34', family: 4 }])
  const one = await new Promise((r) => lookup('x.example', {}, (...a) => r(a)))
  assert.deepEqual(one, [null, '93.184.216.34', 4])
  const all = await new Promise((r) => lookup('x.example', { all: true }, (...a) => r(a)))
  assert.deepEqual(all, [null, [{ address: '93.184.216.34', family: 4 }]])
  const mixed = await new Promise((r) => pinnedLookup(async () => [{ address: '93.184.216.34' }, { address: '::ffff:7f00:1' }])('x.example', {}, (e) => r(e)))
  assert.match(String(mixed), /not public/, 'one private answer refuses the name')
})

test('the body is read only up to its cap, and the rest is never pulled', async () => {
  let pulled = 0
  const chunk = new TextEncoder().encode(`<p>${'a'.repeat(65_000)}</p>`)
  const body = new ReadableStream({ pull(controller) { pulled += chunk.length; controller.enqueue(chunk); if (pulled > 50_000_000) controller.close() } })
  const fetchImpl = (async () => new Response(body, { headers: { 'content-type': 'text/html' } })) as any
  await fetchReadable('https://good.example/big', { resolve: async () => [{ address: '93.184.216.34' }], fetchImpl })
  assert.ok(pulled < 2_000_000 + 5 * chunk.length, `pulled ${pulled} bytes`)
})

test('extraction scans once: unclosed tags never make it backtrack', () => {
  for (const html of ['<p>x'.repeat(50_000), '<script>'.repeat(50_000), '<!--'.repeat(50_000), '<a href=x '.repeat(100_000), `<article>${'<li>word'.repeat(50_000)}`]) {
    // CPU time, not the clock: a busy runner stretches the second and not the first.
    const t = process.cpuUsage()
    extractReadable(html, 'https://good.example/')
    const ms = process.cpuUsage(t).user / 1000
    assert.ok(ms < 1000, `${html.slice(0, 12)}… took ${Math.round(ms)} ms of CPU`)
  }
  // Paragraphs left open close at the next one, as a browser closes them.
  const doc = extractReadable('<main><p>First paragraph long enough to be counted as one here.<p>Second paragraph long enough to be counted as one too.</main>', 'https://good.example/')
  assert.deepEqual(doc.blocks.map((b) => b.text), ['First paragraph long enough to be counted as one here.', 'Second paragraph long enough to be counted as one too.'])
})

test('a special name with a trailing dot is refused before any lookup (R2-N3a)', async () => {
  const looked: string[] = []
  const resolve = async (host) => { looked.push(host); return [{ address: '93.184.216.34' }] }
  const fetchImpl = (async () => { throw new Error('fetched') }) as any
  for (const url of ['http://localhost./', 'http://localhost../x', 'http://metadata.google.internal./computeMetadata/v1/', 'http://printer.local./']) {
    await assert.rejects(fetchReadable(url, { resolve, fetchImpl }), /not public/, url)
  }
  assert.deepEqual(looked, [], 'no DNS lookup for a special name')
})

test('the title is read from the head only (R2-N3c)', () => {
  const late = `<html><body><article><p>${'Words in a long article body. '.repeat(3000)}</p></article><meta property="og:title" content="Too late"></body></html>`
  assert.notEqual(extractReadable(late, 'https://example.org/a').title, 'Too late')
})
