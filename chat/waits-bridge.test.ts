// Run with: node --test chat/waits-bridge.test.ts
//
// A chat's agent waits for something and is woken (chat/waits.ts), checked against a
// real bridge.ts: the run is offered wait_for on its /agent-mcp and told how to use it,
// the wait rides on the chat, the owner's Wake now posts the wake message and starts a
// turn, and settling the chat ends its waits. The Claude account is a fake CLI that, for
// a message with "please-wait" in it, calls wait_for through the MCP config it was given.
//
// The bridge runs from a shadow checkout with its own data/, on its own port, with no
// scheduler, and is stopped at the end.

import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { connect, createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { chmodSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, symlinkSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = dirname(dirname(fileURLToPath(import.meta.url)))
const SECRET = 'waits-bridge-test-secret'

const freePort = () => new Promise<number>((resolve) => {
  const server = createServer()
  server.listen(0, '127.0.0.1', () => { const { port } = server.address() as AddressInfo; server.close(() => resolve(port)) })
})
const wait = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const canConnect = (port) => new Promise<boolean>((resolve) => {
  const socket = connect(port, '127.0.0.1')
  socket.once('connect', () => { socket.destroy(); resolve(true) })
  socket.once('error', () => resolve(false))
})

// Claude Code's stream-json, trimmed to what the bridge reads; a reply whose
// message says hold-<name> waits for a file of that name, so a test can steer
// and queue while it runs. A chat run sends its prompt on stdin (it can be
// steered), not after "--", so the fake reads it from there as the CLI does;
// read from argv it saw "-p", held nothing, and every test raced its exit.
// Claude Code's stream-json, trimmed. Every prompt is appended to prompts.log; a
// "please-wait" message lists the run's /agent-mcp tools and calls wait_for there.
const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const args = process.argv.slice(2)
const out = (e) => process.stdout.write(JSON.stringify({ session_id: 'sess-1', ...e }) + '\\n')
out({ type: 'system', subtype: 'init', model: 'claude-opus-5-5' })
const finish = (text) => {
  out({ type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-opus-5-5', content: [{ type: 'text', text }], usage: { input_tokens: 10, output_tokens: 1 } } })
  out({ type: 'result', subtype: 'success', result: text, usage: { input_tokens: 10, output_tokens: 1 } })
  process.exit(0)
}
async function mcp(method, params) {
  const cfg = JSON.parse(args[args.indexOf('--mcp-config') + 1])
  const server = Object.values(cfg.mcpServers)[0]
  const r = await fetch(server.url, { method: 'POST', headers: { ...server.headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
  return (await r.json()).result
}
const begin = async (prompt) => {
  fs.appendFileSync(path.join(process.env.FAKE_RELEASE_DIR, 'prompts.log'), prompt + '\\n=====\\n')
  if (!/please-wait/.test(prompt)) return finish('ok')
  const listed = (await mcp('tools/list', {})).tools.map((t) => t.name)
  const r = await mcp('tools/call', { name: 'wait_for', arguments: { kind: 'time', label: 'Customer reply on T1', minutes: 120, note: 'Draft the answer' } })
  finish('tools: ' + listed.join(',') + ' | ' + r.content[0].text)
}
let buf = ''
let started = false
process.stdin.on('data', (d) => {
  if (started) return
  buf += d
  const nl = buf.indexOf('\\n')
  if (nl < 0) return
  started = true
  const content = JSON.parse(buf.slice(0, nl)).message?.content
  begin(typeof content === 'string' ? content : (content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\\n'))
})
process.stdin.resume()
`

const B: Record<string, any> = {}
const bearer = { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' }
const call = async (method, path, body?) => {
  const r = await fetch(`${B.base}${path}`, { method, headers: bearer, body: body ? JSON.stringify(body) : undefined })
  const text = await r.text()
  assert.ok(r.ok, `${method} ${path} ${r.status} ${text}`)
  return text ? JSON.parse(text) : null
}
const thread = async (id) => call('GET', `/api/threads/${id}?turns=50`)
const until = async (fn, ms = 15_000) => {
  const deadline = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > deadline) throw new Error(`timed out waiting\n${B.output()}`)
    await wait(50)
  }
}
/** Send a message and read its stream to the end. */
async function turn(id, text) {
  const r = await fetch(`${B.base}/api/chat`, { method: 'POST', headers: bearer, body: JSON.stringify({ provider: 'claude', threadId: id, text }) })
  assert.ok(r.ok, `POST /api/chat ${r.status}`)
  await r.text()
}
const idle = (id) => until(async () => !(await call('GET', '/api/chat/runs')).runs.some((r) => r.threadId === id && r.status === 'running'))
const prompts = () => readFileSync(join(B.releases, 'prompts.log'), 'utf8').split('\n=====\n').filter(Boolean)

before(async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'totem-waits-bridge-')))
  for (const entry of readdirSync(REPO)) {
    if (entry === 'data' || entry === '.env' || entry === '.git' || entry === 'AGENTS.local.md') continue
    symlinkSync(join(REPO, entry), join(root, entry))
  }
  B.root = root
  mkdirSync(join(root, 'data'), { recursive: true })
  mkdirSync(join(root, 'user-home'))
  B.releases = join(root, 'user-home', 'releases')
  mkdirSync(B.releases)
  writeFileSync(join(root, 'data', 'auth.json'), '{}')
  writeFileSync(join(root, 'data', 'chat-settings.json'), JSON.stringify({ titles: { off: true } }))
  const fake = join(root, 'user-home', 'fake-claude.cjs')
  writeFileSync(fake, FAKE_CLAUDE)
  chmodSync(fake, 0o755)
  writeFileSync(join(root, 'data', 'provider-config.json'), JSON.stringify({
    defaultProvider: 'claude', enabledProviders: ['claude'],
    instances: { claude: { driver: 'claude', config: { binaryPath: fake } } },
  }))

  const port = await freePort()
  B.base = `http://127.0.0.1:${port}`
  let output = ''
  const child = spawn(process.execPath, ['--preserve-symlinks', '--preserve-symlinks-main', join(root, 'bridge.ts')], {
    cwd: root,
    env: { PATH: process.env.PATH, HOME: join(root, 'user-home'), BRIDGE_PORT: String(port), BRIDGE_SECRET: SECRET, BRIDGE_NO_SCHEDULER: '1', AGENT_CWD: root, FAKE_RELEASE_DIR: B.releases },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (d) => { output += d })
  child.stderr.on('data', (d) => { output += d })
  B.output = () => output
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
  if (B.root) rmSync(B.root, { recursive: true, force: true })
})

test('a run waits for something, the chat shows it, and Wake now wakes the chat with a turn', async () => {
  const id = 'waits-wake'
  await turn(id, 'please-wait for the customer')
  await idle(id)
  const t = await thread(id)
  const reply = t.messages.at(-1).content
  assert.match(reply, /tools: [^|]*\bwait_for\b/, 'offered on the run\'s /agent-mcp')
  assert.match(reply, /list_waits/)
  assert.match(reply, /cancel_wait/)
  assert.match(reply, /Waiting \(w_[^)]+\): Customer reply on T1/)
  assert.match(prompts()[0], /WAITING: When the owner asked you to follow something up/, 'the prompt says how to wait')

  assert.equal(t.waits?.length, 1, 'the chat carries its wait')
  const [w] = t.waits
  assert.equal(w.label, 'Customer reply on T1')
  assert.equal(w.kind, 'time')
  assert.ok(w.nextCheckAt > Date.now() + 100 * 60_000)
  assert.equal(w.note, undefined, 'the note is the agent\'s, not on the dashboard')
  const listed = (await call('GET', '/api/threads?view=summary')).threads.find((x) => x.id === id)
  assert.equal(listed.waits?.[0]?.id, w.id, 'and so does its row in the list')

  await turn(id, 'anything new?')
  await idle(id)
  assert.match(prompts().at(-1), /WAITS: this chat is still waiting on:\n- Customer reply on T1/, 'his next turn is told what it still waits on')

  const r = await call('POST', `/api/chat/waits/${w.id}`, { action: 'wake' })
  assert.deepEqual(r.waits, [], 'over at once')
  await until(async () => (await thread(id)).messages.some((m) => m.wake))
  await idle(id)
  const woke = await thread(id)
  const msg = woke.messages.find((m) => m.wake)
  assert.deepEqual(msg.wake, { id: w.id, label: 'Customer reply on T1', outcome: 'owner' })
  assert.equal(msg.role, 'user')
  assert.match(msg.content, /^\[Wait was ended early by the owner · Customer reply on T1\]/)
  assert.match(msg.content, /Your note when you started waiting: Draft the answer/)
  assert.match(prompts().at(-1), /Totem \(a wait you set; not the owner\):\s*\[Wait was ended early by the owner/, 'the agent is told, by Totem, not in the owner\'s name')
  assert.equal(woke.messages.at(-1).role, 'assistant', 'and answers')
  assert.equal(woke.needsReply, true, 'which waits on him to read it')
  assert.equal(woke.waits, undefined)
  assert.ok(woke.lastOwnerAt >= msg.createdAt, 'the wake puts the chat back at the top of the list')
})

test('settling a chat ends its waits, and the owner can stop one', async () => {
  const id = 'waits-settle'
  await turn(id, 'please-wait again')
  await idle(id)
  assert.equal((await thread(id)).waits?.length, 1)
  await call('PUT', `/api/threads/${id}`, { settledOverride: 'settled', settledAt: Date.now() })
  assert.equal((await thread(id)).waits, undefined)
  assert.ok(!(await call('GET', '/api/chat/waits')).waits.some((w) => w.threadId === id))

  const other = 'waits-stop'
  await turn(other, 'please-wait once more')
  await idle(other)
  const [w] = (await thread(other)).waits
  assert.deepEqual((await call('POST', `/api/chat/waits/${w.id}`, { action: 'cancel' })).waits, [])
  const after = await thread(other)
  assert.equal(after.waits, undefined)
  assert.ok(!after.messages.some((m) => m.wake), 'stopping wakes nothing')
  const gone = await fetch(`${B.base}/api/chat/waits/${w.id}`, { method: 'POST', headers: bearer, body: JSON.stringify({ action: 'wake' }) })
  assert.equal(gone.status, 404)

  // Deleting goes through the thread store's onDelete, as a temporary chat expiring does.
  const doomed = 'waits-delete'
  await turn(doomed, 'please-wait then go')
  await idle(doomed)
  assert.equal((await thread(doomed)).waits?.length, 1)
  await call('DELETE', `/api/threads/${doomed}`)
  assert.ok(!(await call('GET', '/api/chat/waits')).waits.some((x) => x.threadId === doomed), 'a deleted chat leaves no waits')
})

// The bridge's own branches: a run of wakes with nothing from the owner stops starting
// turns, and a wake's turn leaves a queue the owner held, held.
test('after ten wakes in a row with no word from the owner the next starts no turn, and a wake never releases a held queue', async () => {
  const file = (id) => join(B.root, 'data', 'threads', `${id}.json`)
  // The run's last save can land just after it stops showing as running: seed once the reply
  // is saved as done, and again if a late save wrote over the seed.
  const edit = async (id, fn, seeded) => {
    await until(async () => (await thread(id)).messages.at(-1)?.status === 'done')
    for (let i = 0; i < 10; i++) {
      const t = JSON.parse(readFileSync(file(id), 'utf8')); fn(t); writeFileSync(file(id), JSON.stringify(t))
      await wait(150)
      if (seeded(JSON.parse(readFileSync(file(id), 'utf8')))) return
    }
    throw new Error('the seed never held')
  }
  const queued = { id: 'q_held', text: 'held message', provider: 'claude', createdAt: Date.now() }

  const id = 'waits-unattended'
  await turn(id, 'please-wait on the ticket')
  await idle(id)
  await edit(id, (t) => {
    for (let i = 0; i < 10; i++) {
      t.messages.push({ id: `${id}-w${i}`, role: 'user', content: `[Wait happened · old ${i}]`, createdAt: Date.now(), wake: { id: `w_old${String(i).padStart(6, '0')}`, label: `old ${i}`, outcome: 'met' } })
      t.messages.push({ id: `${id}-a${i}`, role: 'assistant', content: 'waiting again', status: 'done', createdAt: Date.now() })
    }
    t.queue = [queued]
    t.queueHeld = true
  }, (t) => t.messages.filter((m) => m.wake).length === 10 && t.queueHeld === true)
  const asked = prompts().length
  const [w] = (await thread(id)).waits
  await call('POST', `/api/chat/waits/${w.id}`, { action: 'wake' })
  const woke = await until(async () => { const t = await thread(id); return t.messages.at(-1)?.wake?.id === w.id && t })
  await wait(300)
  assert.equal(prompts().length, asked, 'no turn was started')
  assert.ok(!(await call('GET', '/api/chat/runs')).runs.some((r) => r.threadId === id && r.status === 'running'))
  assert.equal(woke.needsReply, true, 'it waits on the owner instead')
  const after1 = JSON.parse(readFileSync(file(id), 'utf8'))
  assert.equal(after1.queueHeld, true)
  assert.deepEqual(after1.queue.map((q) => q.id), ['q_held'])

  const held = 'waits-held-queue'
  await turn(held, 'please-wait on the other ticket')
  await idle(held)
  await edit(held, (t) => { t.queue = [queued]; t.queueHeld = true }, (t) => t.queueHeld === true && t.queue?.length === 1)
  const [w2] = (await thread(held)).waits
  await call('POST', `/api/chat/waits/${w2.id}`, { action: 'wake' })
  await until(async () => (await thread(held)).messages.at(-1)?.role === 'assistant' && (await thread(held)).messages.some((m) => m.wake))
  await idle(held)
  await wait(300)
  const after2 = JSON.parse(readFileSync(file(held), 'utf8'))
  assert.ok(prompts().at(-1).includes('Totem (a wait you set; not the owner)'), 'the wake had its turn')
  assert.equal(after2.queueHeld, true, 'and the queue he held stays held')
  assert.deepEqual(after2.queue.map((q) => q.id), ['q_held'])
  assert.ok(!prompts().some((p) => p.includes('held message')), 'the held message never ran')
})
