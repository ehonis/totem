import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrowserManager, findChromium, normalizeUrl } from './manager.ts'
import { callBrowserTool, browserToolDescriptors } from './tools.ts'

test('URLs are completed the way T3 does it', () => {
  assert.equal(normalizeUrl('t3.chat'), 'https://t3.chat')
  assert.equal(normalizeUrl('localhost:5173/x'), 'http://localhost:5173/x')
  assert.equal(normalizeUrl('127.0.0.1:8787'), 'http://127.0.0.1:8787')
  assert.equal(normalizeUrl('http://example.com'), 'http://example.com')
  assert.throws(() => normalizeUrl('file:///etc/passwd'), /Only http/)
  assert.throws(() => normalizeUrl(''), /required/)
})

test('every tool has a schema the Realtime/MCP clients accept', () => {
  for (const t of browserToolDescriptors()) {
    assert.equal(t.inputSchema.type, 'object', t.name)
    assert.ok(t.name.startsWith('preview_'))
    for (const k of ['oneOf', 'anyOf', 'allOf']) assert.ok(!(k in t.inputSchema), `${t.name} has top-level ${k}`)
  }
})

const PAGE = `<!doctype html><title>Order form</title>
<h1>Coffee order</h1>
<label>Name <input id="name"></label>
<button onclick="document.getElementById('out').textContent = 'Thanks, ' + document.getElementById('name').value">Place order</button>
<p id="out"></p>
<script>console.error('a broken widget')</script>`

test('a chat can open a page, read it, fill a form, and see the result', { skip: !findChromium() && 'no Chromium on this machine' }, async () => {
  const server = createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE) })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port
  const frames = []
  const manager = createBrowserManager({ onFrame: (key, f) => frames.push({ key, ...f }) })
  const dir = await mkdtemp(join(tmpdir(), 'vbrowser-'))
  const ctx = { key: 'thread-a', saveDir: dir }
  try {
    const opened = await callBrowserTool(manager, 'preview_open', { url: `localhost:${port}` }, ctx)
    assert.ok(!opened.isError, opened.content[0].text)
    assert.equal(opened.structuredContent.title, 'Order form')

    const snap = await callBrowserTool(manager, 'preview_snapshot', { save: true }, ctx)
    const text = snap.content[0].text
    assert.match(text, /role=button\[name="Place order"\]/)
    assert.match(text, /a broken widget/) // console errors are reported
    assert.equal(snap.content[1].type, 'image')
    assert.ok((await stat(snap.structuredContent.screenshotPath)).size > 1000)

    assert.ok(!(await callBrowserTool(manager, 'preview_type', { locator: 'role=textbox[name="Name"]', text: 'Ada' }, ctx)).isError)
    assert.ok(!(await callBrowserTool(manager, 'preview_click', { locator: 'role=button[name="Place order"]' }, ctx)).isError)
    assert.ok(!(await callBrowserTool(manager, 'preview_wait_for', { text: 'Thanks, Ada' }, ctx)).isError)
    const ev = await callBrowserTool(manager, 'preview_evaluate', { expression: "document.getElementById('out').textContent" }, ctx)
    assert.equal(JSON.parse(ev.content[0].text), 'Thanks, Ada')

    const sized = await callBrowserTool(manager, 'preview_resize', { mode: 'preset', preset: 'iphone-12-pro' }, ctx)
    assert.deepEqual(sized.structuredContent.viewport, { width: 390, height: 844 })

    // A bad locator is an actionable error, not a crash.
    const miss = await callBrowserTool(manager, 'preview_click', { locator: 'role=button[name="Nope"]', timeoutMs: 500 }, ctx)
    assert.ok(miss.isError)
    assert.match(miss.content[0].text, /Timeout|waiting/i)

    // Chats do not share a browser.
    const other = await callBrowserTool(manager, 'preview_status', {}, { key: 'thread-b' })
    assert.equal(other.structuredContent.tabId, null)

    assert.ok(frames.length >= 5 && frames.every((f) => f.key === 'thread-a' && f.jpeg.length > 500))
  } finally {
    await manager.closeAll()
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('a shared screenshot becomes an upload; any other path stays put', async () => {
  const { embedLocalImages } = await import('./shots.ts')
  const { writeFile, mkdir } = await import('node:fs/promises')
  const dir = await mkdtemp(join(tmpdir(), 'vshots-'))
  try {
    await mkdir(join(dir, 'screenshots'))
    const shot = join(dir, 'screenshots', 'page.png')
    await writeFile(shot, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]))
    const saved = []
    const save = async (f) => { saved.push(f); return { id: 'u1', url: '/api/chat/uploads/u1?sig=x' } }
    const text = `Here it is:\n\n![Home page](${shot})\n\nand ![secret](/etc/passwd.png) and ![x](file://${shot})`
    const out = await embedLocalImages(text, { allowedDirs: [dir], save })
    assert.equal(saved.length, 1)
    assert.equal(saved[0].mime, 'image/png')
    assert.match(out.text, /!\[Home page\]\(\/api\/chat\/uploads\/u1\?sig=x\)/)
    assert.match(out.text, /!\[x\]\(\/api\/chat\/uploads\/u1\?sig=x\)/) // same file, one upload
    assert.match(out.text, /!\[secret\]\(\/etc\/passwd\.png\)/) // outside the allowed dirs
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('a picture the agent opened is shown from the upload its tool made; one it did not stays text', async () => {
  const { embedLocalImages } = await import('./shots.ts')
  const { writeFile, mkdir } = await import('node:fs/promises')
  const dir = await mkdtemp(join(tmpdir(), 'vshots-'))
  try {
    await mkdir(join(dir, 'listing photos'))
    const seen = join(dir, 'listing photos', 'back yard.jpg')
    const other = join(dir, 'other.jpg')
    await writeFile(seen, Buffer.from([0xff, 0xd8, 0xff, 1]))
    await writeFile(other, Buffer.from([0xff, 0xd8, 0xff, 2]))
    const saved = []
    const save = async (f) => { saved.push(f); return { id: 'x', url: '/x' } }
    const known = new Map([[seen, { id: 'read1', url: '/api/chat/uploads/read1?sig=s' }]])
    // A path with spaces is written in angle brackets.
    const out = await embedLocalImages(`![cover](<${seen}>)\n\n![nope](${other})`, { allowedDirs: [], seen: known, save })
    assert.equal(saved.length, 0, 'the disk is not read again: the reply reuses what the agent saw')
    assert.match(out.text, /!\[cover\]\(\/api\/chat\/uploads\/read1\?sig=s\)/)
    assert.ok(out.text.includes(`![nope](${other})`))
    // A literal % in a name is tried as written before any URL decoding.
    const pct = join(dir, '100% cotton.png')
    const shown = await embedLocalImages(`![shirt](<${pct}>)`, { allowedDirs: [], seen: new Map([[pct, { url: '/api/chat/uploads/pct1' }]]), save })
    assert.match(shown.text, /!\[shirt\]\(\/api\/chat\/uploads\/pct1\)/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('text uploads: the ids a reply\'s text shows are found for the sweep', async () => {
  const { textUploadIds } = await import('../chat/uploads.ts')
  const id = 'a'.repeat(32)
  assert.deepEqual(textUploadIds(`![x](/api/chat/uploads/${id}?sig=abc) and [f](/api/chat/uploads/bad!) ![y](/api/chat/uploads/${id}?sig=d)`), [id, id])
  assert.deepEqual(textUploadIds(undefined), [])
})

test('browser calls read like what the agent did', async () => {
  const { describeMcpCall } = await import('../chat/tools.ts')
  assert.equal(describeMcpCall({ name: 'mcp__totem-browser__preview_open', input: { url: 'https://www.example.com/x' } } as any).title, 'Opened example.com')
  assert.equal(describeMcpCall({ name: 'preview_click', server: 'totem_browser', input: { locator: "role=link[name='Learn more']" } }).title, 'Clicked “Learn more”')
  assert.equal(describeMcpCall({ name: 'totem-gateway-browser__preview_snapshot', input: {} } as any).title, 'Looked at the page')
  assert.equal(describeMcpCall({ name: 'preview_navigate', server: 'totem_browser', input: { target: { kind: 'environment-port', port: 5173 } } }).title, 'Went to localhost:5173')
})

const SIGN_IN = `<!doctype html><title>Sign in</title>
<input id="pw" type="password" style="position:absolute;left:100px;top:100px;width:200px;height:30px">
<p id="out"></p>
<script>document.getElementById('pw').addEventListener('keydown', (e) => { if (e.key === 'Enter') document.getElementById('out').textContent = 'signed in as ' + e.target.value.length })</script>`

test('the owner can click and type into the page from the panel, and the password is not logged', { skip: !findChromium() && 'no Chromium on this machine' }, async () => {
  const server = createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(SIGN_IN) })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const frames = []
  const manager = createBrowserManager({ onFrame: (key, f) => frames.push(f) })
  try {
    await manager.open('t', { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/` })
    assert.match((await manager.snapshot('t')).accessibilityTree, /textbox/)
    await manager.click('t', { x: 150, y: 115 })
    await manager.type('t', { text: 'original' })
    const origin = new URL((await manager.status('t')).url).origin
    const args = { selector: '#pw', secretRef: 'one-use' }
    const consume = () => ({ origin, value: 'hunter22' })
    assert.equal(await manager.fillPassword('t', args, { ...consume(), origin: 'https://example.org' }), false)
    assert.equal(await manager.fillPassword('t', { selector: '#out' }, consume()), false)
    const result = await callBrowserTool(manager, 'preview_type', args, { key: 't', consume })
    assert.equal(result.isError, undefined)
    assert.doesNotMatch(JSON.stringify(result), /hunter22/)
    await manager.press('t', { key: 'Enter' })
    const before = frames.length
    await manager.look('t')
    assert.equal(frames.length, before + 1)
    const snap = await manager.snapshot('t', {})
    assert.match(snap.visibleText, /signed in as 8/)
    assert.doesNotMatch(JSON.stringify({ ...snap, screenshot: undefined }), /hunter22/)
  } finally {
    await manager.closeAll()
    server.close()
  }
})

test('the handoff tool reaches every CLI and is only promised when it is there', async () => {
  const { HANDOFF_TOOL, HANDOFF_TOOL_DESCRIPTOR, normalizeReason } = await import('./handoff.ts')
  const { browserRules } = await import('../chat/reach.ts')
  assert.match(HANDOFF_TOOL, /^preview_/) // the gateway's `browser` builtin passes preview_* through
  assert.equal(HANDOFF_TOOL_DESCRIPTOR.inputSchema.type, 'object')
  assert.equal(normalizeReason({ reason: '  Sign in\n to Gmail ' }), 'Sign in to Gmail')
  assert.equal(normalizeReason({}), 'Take over the browser')
  assert.match(browserRules('x', { handoff: true }), /preview_handoff/)
  assert.doesNotMatch(browserRules('x'), /preview_handoff/)
})

test('the chat list carries a handoff still waiting, and nothing else of it', async () => {
  const { withHandoff } = await import('./handoff.ts')
  const handoffs = new Map([['a', { id: 'h1', reason: 'Sign in to Gmail', at: 5, extra: 'x' }]])
  const open = new Set(['a', 'b'])
  assert.deepEqual(withHandoff({ id: 'a', title: 'Mail' }, handoffs, open), { id: 'a', title: 'Mail', handoff: { id: 'h1', reason: 'Sign in to Gmail', at: 5 } })
  const other = { id: 'b' }
  assert.equal(withHandoff(other, handoffs, open), other)
  assert.equal(withHandoff(null, handoffs, open), null)
  const closed = { id: 'a', title: 'Mail' }
  assert.equal(withHandoff(closed, handoffs, new Set()), closed, 'no badge for a browser that has closed')
})

test('the bridge sets and clears a handoff only through holdHandoff and dropHandoff', async () => {
  // Those keep the chat's browser open while it waits; a bare set or delete would
  // let it close after 30 idle minutes, or hold it open with nothing waiting.
  const { readFileSync } = await import('node:fs')
  const bridge = readFileSync(new URL('../bridge.ts', import.meta.url), 'utf8')
  assert.equal(bridge.match(/browserHandoffs\.set\(/g)?.length, 1)
  assert.equal(bridge.match(/browserHandoffs\.delete\(/g)?.length, 1)
  assert.match(bridge, /function holdHandoff\(threadId, handoff\) \{\n  dropHandoff\(threadId\)\n  browserHandoffs\.set\(/)
  assert.match(bridge, /function dropHandoff\(threadId\) \{\n  browserHandoffs\.delete\(/)
})
