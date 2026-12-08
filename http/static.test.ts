// Run with: node --test http/static.test.ts
//
// The dashboard's files go out precompressed (#385): the build writes .br/.gz copies
// (web/precompress.ts) and http/static.ts sends one to a client that takes it.
// The last tests boot a real bridge.ts from a shadow checkout (its own port, data
// and web dir, no scheduler) and read the files over HTTP.
import test, { before, after, describe } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { request } from 'node:http'
import { connect, createServer } from 'node:net'
import { mkdtempSync, mkdirSync, readdirSync, writeFileSync, symlinkSync, rmSync, realpathSync, existsSync, readFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { acceptsEncoding, pickEncoding } from './static.ts'
import { precompressDir, pruneOldAssets, KEEP_OLD_MS } from '../web/precompress.ts'

const REPO = dirname(dirname(fileURLToPath(import.meta.url)))

// A dashboard build in miniature: a big script, its stylesheet, a page, a picture
// and a script too small to be worth compressing.
const JS = `export const rows = [${Array.from({ length: 4000 }, (_, i) => `{ id: ${i}, title: "Chat number ${i}" }`).join(',\n')}]\n`
const CSS = Array.from({ length: 800 }, (_, i) => `.row-${i} { padding: ${i % 9}px; color: var(--text); }`).join('\n')
const HTML = `<!doctype html><html><head><script type="module" src="/assets/index-abc123.js"></script><link rel="stylesheet" href="/assets/index-abc123.css"></head><body><div id="root"></div>${'<!-- padding -->'.repeat(100)}</body></html>`
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(4096, 7)])

function makeDist() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'totem-static-')))
  mkdirSync(join(dir, 'assets'))
  writeFileSync(join(dir, 'assets', 'index-abc123.js'), JS)
  writeFileSync(join(dir, 'assets', 'index-abc123.css'), CSS)
  writeFileSync(join(dir, 'assets', 'tiny-abc123.js'), 'export {}\n')
  writeFileSync(join(dir, 'assets', 'logo-abc123.png'), PNG)
  writeFileSync(join(dir, 'index.html'), HTML)
  return dir
}

describe('precompressing a build', () => {
  test('writes a .br and a .gz beside each text file that decode to the file, and nothing for pictures or tiny files', async () => {
    const dir = makeDist()
    try {
      await precompressDir(dir)
      for (const name of ['assets/index-abc123.js', 'assets/index-abc123.css', 'index.html']) {
        const original = readFileSync(join(dir, name))
        assert.deepEqual(brotliDecompressSync(readFileSync(join(dir, `${name}.br`))), original, name)
        assert.deepEqual(gunzipSync(readFileSync(join(dir, `${name}.gz`))), original, name)
        assert.ok(readFileSync(join(dir, `${name}.br`)).length < original.length / 3, `${name} shrinks`)
      }
      assert.equal(existsSync(join(dir, 'assets', 'logo-abc123.png.br')), false)
      assert.equal(existsSync(join(dir, 'assets', 'tiny-abc123.js.br')), false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('keeping the last builds\' files', () => {
  test('a chunk the new build did not write is still there and served until it is a week old, then goes with its copies', async () => {
    const dir = makeDist()
    try {
      // Build 1 wrote page-old; build 2 writes page-new and index (and leaves page-old).
      writeFileSync(join(dir, 'assets', 'page-old123.js'), JS)
      writeFileSync(join(dir, 'assets', 'page-new456.js'), JS)
      await precompressDir(dir)
      const written = new Set(['index.html', 'assets/index-abc123.js', 'assets/index-abc123.css', 'assets/page-new456.js', 'assets/tiny-abc123.js', 'assets/logo-abc123.png'])
      assert.deepEqual(await pruneOldAssets(dir, written), [])
      assert.ok(existsSync(join(dir, 'assets', 'page-old123.js.br')))
      assert.deepEqual(await pickEncoding(join(dir, 'assets', 'page-old123.js'), 'br'), { path: join(dir, 'assets', 'page-old123.js.br'), encoding: 'br' })
      // A week on, the next build removes it and its copies, and nothing it wrote.
      const removed = await pruneOldAssets(dir, written, { now: Date.now() + KEEP_OLD_MS + 60_000 })
      assert.deepEqual(removed, ['assets/page-old123.js'])
      for (const f of ['page-old123.js', 'page-old123.js.br', 'page-old123.js.gz']) assert.equal(existsSync(join(dir, 'assets', f)), false, f)
      for (const f of ['page-new456.js', 'page-new456.js.br', 'index-abc123.js', 'logo-abc123.png']) assert.ok(existsSync(join(dir, 'assets', f)), f)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('a file rewritten by a later build gets fresh copies; one kept from an earlier build is not compressed again', async () => {
    const dir = makeDist()
    try {
      const js = join(dir, 'assets', 'index-abc123.js')
      assert.ok(await precompressDir(dir) >= 3)
      assert.equal(await precompressDir(dir), 0)
      // A non-hashed file rewritten with new content: its old copies are older than it, so never served, then replaced.
      const html = join(dir, 'index.html')
      const later = new Date(Date.now() + 60_000)
      writeFileSync(html, HTML.replace('padding', 'changed'))
      utimesSync(html, later, later)
      assert.deepEqual(await pickEncoding(html, 'br'), { path: html, encoding: null })
      assert.equal(await precompressDir(dir), 1)
      assert.equal(brotliDecompressSync(readFileSync(`${html}.br`)).toString(), HTML.replace('padding', 'changed'))
      assert.deepEqual(await pickEncoding(html, 'br'), { path: `${html}.br`, encoding: 'br' })
      assert.ok(existsSync(`${js}.gz`))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('choosing an encoding', () => {
  test('reads Accept-Encoding the way browsers send it, q=0 included', () => {
    assert.equal(acceptsEncoding('gzip, deflate, br, zstd', 'br'), true)
    assert.equal(acceptsEncoding('gzip, deflate', 'br'), false)
    assert.equal(acceptsEncoding('br;q=0, gzip', 'br'), false)
    assert.equal(acceptsEncoding('*', 'gzip'), true)
    assert.equal(acceptsEncoding('*;q=0', 'gzip'), false)
    assert.equal(acceptsEncoding('', 'gzip'), false)
    assert.equal(acceptsEncoding(undefined, 'br'), false)
  })

  test('takes the coding the client weighs highest, brotli on a tie', async () => {
    const dir = makeDist()
    try {
      await precompressDir(dir)
      const js = join(dir, 'assets', 'index-abc123.js')
      assert.equal((await pickEncoding(js, 'br;q=0.1, gzip;q=1')).encoding, 'gzip')
      assert.equal((await pickEncoding(js, 'gzip;q=0.5, br;q=0.5')).encoding, 'br')
      assert.equal((await pickEncoding(js, 'gzip, deflate, br, zstd')).encoding, 'br')
      assert.equal((await pickEncoding(js, 'br;q=0, gzip;q=0')).encoding, null)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('prefers brotli, falls back to gzip, and never sends a copy older than its file', async () => {
    const dir = makeDist()
    try {
      await precompressDir(dir)
      const js = join(dir, 'assets', 'index-abc123.js')
      assert.deepEqual(await pickEncoding(js, 'gzip, deflate, br'), { path: `${js}.br`, encoding: 'br' })
      assert.deepEqual(await pickEncoding(js, 'gzip'), { path: `${js}.gz`, encoding: 'gzip' })
      assert.deepEqual(await pickEncoding(js, ''), { path: js, encoding: null })
      const png = join(dir, 'assets', 'logo-abc123.png')
      assert.deepEqual(await pickEncoding(png, 'br'), { path: png, encoding: null })
      // index.html rewritten by something that did not precompress: its old copies are stale.
      const html = join(dir, 'index.html')
      const later = new Date(Date.now() + 60_000)
      utimesSync(html, later, later)
      assert.deepEqual(await pickEncoding(html, 'br, gzip'), { path: html, encoding: null })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

// --- against a real bridge -------------------------------------------------------

const freePort = () => new Promise<number>((resolve) => {
  const server = createServer()
  server.listen(0, '127.0.0.1', () => { const { port } = server.address() as import('node:net').AddressInfo; server.close(() => resolve(port)) })
})
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const canConnect = (port) => new Promise((resolve) => {
  const socket = connect(port, '127.0.0.1')
  socket.once('connect', () => { socket.destroy(); resolve(true) })
  socket.once('error', () => resolve(false))
})

const B: any = {}
// Raw bytes and headers, with no client decoding in between.
const get = (path, headers = {}, method = 'GET') => new Promise<any>((resolve, reject) => {
  const req = request(`${B.base}${path}`, { method, headers }, (res) => {
    const chunks = []
    res.on('data', (c) => chunks.push(c))
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }))
  })
  req.on('error', reject)
  req.end()
})
const decode = (r) => r.headers['content-encoding'] === 'br' ? brotliDecompressSync(r.body) : r.headers['content-encoding'] === 'gzip' ? gunzipSync(r.body) : r.body

describe('a real bridge serving a precompressed build', () => {
  before(async () => {
    B.dist = makeDist()
    await precompressDir(B.dist)
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'totem-static-bridge-')))
    for (const entry of readdirSync(REPO)) {
      if (entry === 'data' || entry === '.env' || entry === '.git' || entry === 'AGENTS.local.md') continue
      symlinkSync(join(REPO, entry), join(root, entry))
    }
    B.root = root
    mkdirSync(join(root, 'data'))
    mkdirSync(join(root, 'user-home'))
    const port = await freePort()
    B.base = `http://127.0.0.1:${port}`
    let output = ''
    const child = spawn(process.execPath, ['--preserve-symlinks', '--preserve-symlinks-main', join(root, 'bridge.ts')], {
      cwd: root,
      env: { PATH: process.env.PATH, HOME: join(root, 'user-home'), BRIDGE_PORT: String(port), BRIDGE_SECRET: 'static-bridge-test-secret', BRIDGE_NO_SCHEDULER: '1', AGENT_CWD: root, WEB_DIR: B.dist },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout.on('data', (d) => { output += d })
    child.stderr.on('data', (d) => { output += d })
    B.stop = () => new Promise<void>((resolve) => {
      if (child.exitCode !== null) return resolve()
      child.once('exit', resolve)
      child.kill('SIGTERM')
      setTimeout(() => { child.kill('SIGKILL'); resolve() }, 3000)
    })
    const deadline = Date.now() + 30_000
    while (!(await canConnect(port))) {
      if (child.exitCode !== null) throw new Error(`bridge exited early:\n${output}`)
      if (Date.now() > deadline) throw new Error(`bridge never listened:\n${output}`)
      await wait(20)
    }
  })

  after(async () => {
    await B.stop?.()
    for (const dir of [B.root, B.dist]) if (dir) rmSync(dir, { recursive: true, force: true })
  })

  test('a script goes out as brotli to a browser, the same bytes once decoded, still cached for good', async () => {
    const r = await get('/assets/index-abc123.js', { 'accept-encoding': 'gzip, deflate, br, zstd' })
    assert.equal(r.status, 200)
    assert.equal(r.headers['content-encoding'], 'br')
    assert.equal(r.headers.vary, 'accept-encoding')
    assert.equal(r.headers['content-type'], 'text/javascript; charset=utf-8')
    assert.equal(r.headers['cache-control'], 'public, max-age=31536000, immutable')
    assert.ok(r.body.length < Buffer.byteLength(JS) / 3)
    assert.equal(decode(r).toString(), JS)
  })

  test('gzip to a client without brotli, the file itself to one that takes neither', async () => {
    const gz = await get('/assets/index-abc123.css', { 'accept-encoding': 'gzip' })
    assert.equal(gz.headers['content-encoding'], 'gzip')
    assert.equal(gz.headers.vary, 'accept-encoding')
    assert.equal(decode(gz).toString(), CSS)
    const plain = await get('/assets/index-abc123.css')
    assert.equal(plain.headers['content-encoding'], undefined)
    assert.equal(plain.headers.vary, 'accept-encoding')
    assert.equal(plain.body.toString(), CSS)
  })

  test('the page and its client-side routes are compressed too, and stay no-cache', async () => {
    for (const path of ['/', '/chat', '/settings/appearance']) {
      const r = await get(path, { 'accept-encoding': 'br' })
      assert.equal(r.status, 200, path)
      assert.equal(r.headers['content-encoding'], 'br', path)
      assert.equal(r.headers['cache-control'], 'no-cache', path)
      assert.equal(r.headers['content-type'], 'text/html; charset=utf-8', path)
      assert.equal(decode(r).toString(), HTML, path)
    }
  })

  test('a malformed escape is a 400, and nothing beside the web dir is reached through a shared prefix', async () => {
    assert.equal((await get('/assets/%E0%A4%A')).status, 400)
    const sibling = `${B.dist}-old`
    mkdirSync(sibling, { recursive: true })
    writeFileSync(join(sibling, 'secret.js'), 'secret')
    try {
      const r = await get(`/..%2F${basename(B.dist)}-old%2Fsecret.js`)
      assert.equal(r.status, 403)
      assert.notEqual(r.body.toString(), 'secret')
    } finally {
      rmSync(sibling, { recursive: true, force: true })
    }
    // Upper case is the same file on the deploy host's disk: still not a file of its own.
    assert.equal((await get('/assets/index-abc123.js.BR')).status, 404)
    assert.equal((await get('/assets/index-abc123.js.Gz')).status, 404)
  })

  test('pictures are never re-encoded, a HEAD has no body, and a copy is not a file of its own', async () => {
    const png = await get('/assets/logo-abc123.png', { 'accept-encoding': 'br, gzip' })
    assert.equal(png.headers['content-encoding'], undefined)
    assert.equal(png.headers.vary, undefined)
    assert.deepEqual(png.body, PNG)
    const head = await get('/assets/index-abc123.js', { 'accept-encoding': 'br' }, 'HEAD')
    assert.equal(head.status, 200)
    assert.equal(head.headers['content-encoding'], 'br')
    assert.equal(head.body.length, 0)
    assert.equal((await get('/assets/index-abc123.js.br')).status, 404)
    assert.equal((await get('/assets/missing-abc123.js', { 'accept-encoding': 'br' })).status, 404)
    assert.equal((await get('/version')).status, 200)
  })
})
