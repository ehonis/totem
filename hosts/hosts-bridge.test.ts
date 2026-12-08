// Run with: node --test hosts/hosts-bridge.test.ts
//
// A chat run on another computer, against a real bridge.ts (docs/agent-hosts.md).
// The bridge runs from a shadow checkout (symlinks to this repo, its own empty
// data/), on its own port, with no scheduler. The "other computer" is a runner
// started in this process with its own folders and a fake `claude` on its PATH that
// speaks Claude Code's stream-json, says where it ran, and saves a file where the
// prompt tells it to. Everything is stopped at the end.
//
// What only the bridge decides: pairing and every turn there take the approval
// gate (a session and the code), never the bearer alone; the turn runs there and
// not here; its session is kept per computer; the file it made comes back into the
// chat with its path rewritten; a computer that is offline is refused with a reason.

import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { connect, createServer } from 'node:net'
import { chmodSync, mkdtempSync, mkdirSync, readdirSync, writeFileSync, readFileSync, symlinkSync, rmSync, realpathSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRunner, writeConfig } from '../runner/totem-runner.ts'

const REPO = dirname(dirname(fileURLToPath(import.meta.url)))
const SECRET = 'hosts-bridge-test-secret'
const PASSWORD = 'correct horse battery staple'

const freePort = () => new Promise((resolve) => {
  const server = createServer()
  server.listen(0, '127.0.0.1', () => { const { port } = server.address() as import('node:net').AddressInfo; server.close(() => resolve(port)) })
})
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const canConnect = (port) => new Promise((resolve) => {
  const socket = connect(port, '127.0.0.1')
  socket.once('connect', () => { socket.destroy(); resolve(true) })
  socket.once('error', () => resolve(false))
})
const until = async (fn, ms = 10_000) => {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error('timed out waiting')
    await wait(50)
  }
}

// Claude Code's stream-json, trimmed to what the bridge reads. It says where it
// ran (its working folder) and saves report.md in the folder the prompt names.
const FAKE_CLAUDE = `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.9.0 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true })); process.exit(0) }
const out = (e) => process.stdout.write(JSON.stringify({ session_id: process.env.FAKE_SESSION || 'sess-' + (process.cwd().includes('laptop') ? 'laptop' : 'server'), ...e }) + '\\n')
let input = ''
process.stdin.on('data', (d) => { input += d })
process.stdin.on('end', () => finish())
let done = false
function finish() {
  if (done) return
  done = true
  const msg = input.trim() ? JSON.parse(input.trim().split('\\n')[0]) : { message: { content: [{ text: args[args.length - 1] }] } }
  const prompt = msg.message.content.map((c) => c.text || '').join('')
  const where = process.cwd()
  const m = /save it in (\\S+) \\(create the folder/.exec(prompt)
  let link = ''
  if (m) { fs.mkdirSync(m[1], { recursive: true }); fs.writeFileSync(path.join(m[1], 'report.md'), '# Report from ' + where); link = ' [report](' + path.join(m[1], 'report.md') + ')' }
  out({ type: 'system', subtype: 'init', model: 'claude-opus-5-5' })
  const text = 'ran in ' + where + (prompt.includes('WHERE YOU RUN') ? ' (told where)' : '') + ' with ' + args.filter((a) => a.startsWith('--')).join(' ') + ' mode=' + args[args.indexOf('--permission-mode') + 1] + link
  out({ type: 'assistant', message: { model: 'claude-opus-5-5', content: [{ type: 'text', text }] } })
  out({ type: 'result', subtype: 'success', result: text })
  process.exit(0)
}
// Steering keeps stdin open; a one-line prompt is all this fake needs.
process.stdin.on('data', () => { if (input.includes('\\n')) setTimeout(finish, 50) })
`

const B: any = {}
let cookie = ''
let code = ''

async function call(path, { method = 'POST', bearer = false, session = false, withCode = false, body }: { method?: string; bearer?: boolean; session?: boolean; withCode?: boolean; body?: any } = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (bearer) headers.authorization = `Bearer ${SECRET}`
  if (session) headers.cookie = cookie
  if (withCode) headers['x-totem-approval-code'] = code
  const r = await fetch(`${B.base}${path}`, { method, headers, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) })
  const text = await r.text()
  let json
  try { json = JSON.parse(text) } catch { json = text }
  return { status: r.status, json, text, code: json?.error?.code || json?.code || null }
}
const events = (text) => text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)))
const done = (text) => events(text).find((e) => e.type === 'done')?.message

before(async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'totem-hosts-bridge-')))
  for (const entry of readdirSync(REPO)) {
    if (entry === 'data' || entry === '.env' || entry === '.git' || entry === 'AGENTS.local.md') continue
    symlinkSync(join(REPO, entry), join(root, entry))
  }
  B.root = root
  B.data = join(root, 'data')
  mkdirSync(B.data, { recursive: true })
  mkdirSync(join(root, 'server-home', 'bin'), { recursive: true })
  // This server's own Claude, for a chat moved back here.
  const serverClaude = join(root, 'server-home', 'bin', 'claude')
  writeFileSync(serverClaude, FAKE_CLAUDE)
  chmodSync(serverClaude, 0o755)
  // The shadow checkout's package.json says "module"; these fakes are CommonJS.
  writeFileSync(join(root, 'server-home', 'bin', 'package.json'), '{"type":"commonjs"}')
  writeFileSync(join(B.data, 'provider-config.json'), JSON.stringify({
    defaultProvider: 'claude', enabledProviders: ['claude'],
    instances: { claude: { driver: 'claude', config: { binaryPath: serverClaude } } },
  }))
  // The other computer: its own home, working folder and claude.
  B.laptop = join(root, 'laptop')
  mkdirSync(join(B.laptop, 'bin'), { recursive: true })
  mkdirSync(join(B.laptop, 'work'), { recursive: true })
  writeFileSync(join(B.laptop, 'bin', 'claude'), FAKE_CLAUDE)
  chmodSync(join(B.laptop, 'bin', 'claude'), 0o755)
  writeFileSync(join(B.laptop, 'bin', 'package.json'), '{"type":"commonjs"}')

  const port = await freePort()
  B.base = `http://127.0.0.1:${port}`
  let output = ''
  const child = spawn(process.execPath, ['--preserve-symlinks', '--preserve-symlinks-main', join(root, 'bridge.ts')], {
    cwd: root,
    env: { PATH: process.env.PATH, HOME: join(root, 'server-home'), BRIDGE_PORT: String(port), BRIDGE_SECRET: SECRET, BRIDGE_NO_SCHEDULER: '1', AGENT_CWD: root, CHAT_TIMEOUT_MS: '15000', CHAT_TASK_TIMEOUT_MS: '15000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (d) => { output += d })
  child.stderr.on('data', (d) => { output += d })
  B.log = () => output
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
  while (!/setup\?token=/.test(output) && Date.now() < deadline) await wait(50)
  const token = output.match(/setup\?token=([A-Za-z0-9_-]+)/)?.[1]
  const r = await fetch(`${B.base}/api/auth/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, password: PASSWORD }) })
  assert.equal(r.status, 200, output)
  cookie = r.headers.get('set-cookie').split(';')[0]
  const c = await call('/api/auth/approval-code', { session: true, body: { password: PASSWORD } })
  assert.equal(c.status, 200, c.text)
  code = c.json.code
})

after(async () => {
  B.runner?.stop()
  await B.stop?.()
  if (B.root) rmSync(B.root, { recursive: true, force: true })
})

test('pairing a computer takes the approval code; the claim takes only the code it got', async () => {
  assert.equal((await call('/api/hosts/pairings', { bearer: true })).code, 'APPROVAL_NEEDS_OWNER')
  assert.equal((await call('/api/hosts/pairings', { session: true })).code, 'APPROVAL_CODE_REQUIRED')
  const p = await call('/api/hosts/pairings', { session: true, withCode: true })
  assert.equal(p.status, 200, p.text)
  assert.equal((await call('/api/hosts/claim', { body: { code: 'WRONG-CODE', name: 'Laptop' } })).status, 403)
  const claimed = await call('/api/hosts/claim', { body: { code: p.json.code, name: 'Test Laptop', platform: process.platform } })
  assert.equal(claimed.status, 200, claimed.text)
  assert.equal((await call('/api/hosts/claim', { body: { code: p.json.code, name: 'Again' } })).status, 403, 'a code works once')
  B.hostId = claimed.json.hostId
  const configPath = join(B.laptop, 'runner', 'config.json')
  writeConfig(configPath, { server: B.base, hostId: claimed.json.hostId, token: claimed.json.token, workdir: join(B.laptop, 'work') })
  B.runner = createRunner({ configPath, env: { ...process.env, PATH: `${join(B.laptop, 'bin')}:${process.env.PATH}` }, log: () => {} })
  await B.runner.start()
  let last = null
  const host = await until(async () => { last = (await call('/api/hosts', { method: 'GET', bearer: true })).json; return last.hosts.find((h) => h.online && h.clis.claude.state === 'ready') })
    .catch((e) => { throw new Error(`${e.message}: ${JSON.stringify(last)}\n${B.log().slice(-2000)}`) })
  assert.equal(host.name, 'Test Laptop')
  assert.equal(host.clis.claude.version, '2.9.0 (Claude Code)')
  assert.equal(host.maxAccess, 'full')
})

test('a turn there needs the session and the code; the bearer alone never runs it', async () => {
  const body = { threadId: 'host-chat-1', text: 'where are you?', provider: 'claude', host: B.hostId, modelSettings: { access: 'full' } }
  assert.equal((await call('/api/chat', { bearer: true, body })).code, 'APPROVAL_NEEDS_OWNER')
  assert.equal((await call('/api/chat', { session: true, body })).code, 'APPROVAL_CODE_REQUIRED')
  assert.equal(existsSync(join(B.data, 'threads', 'host-chat-1.json')), false, 'nothing was written for a refused turn')
  const r = await call('/api/chat', { session: true, withCode: true, body })
  assert.equal(r.status, 200, r.text)
  const msg = done(r.text)
  assert.ok(msg, r.text)
  assert.equal(msg.status, 'done', JSON.stringify(msg))
  assert.equal(msg.host, B.hostId)
  assert.equal(msg.hostName, 'Test Laptop')
  assert.match(msg.content, /ran in .*laptop\/work \(told where\)/)
  assert.match(msg.content, /mode=bypassPermissions/)
  assert.match(msg.content, /--input-format/, 'the prompt goes on stdin there')
  // The file it saved there came back into the chat, its link now a path here.
  const local = join(B.data, 'chat-outputs', 'host-chat-1', 'report.md')
  assert.equal(readFileSync(local, 'utf8').startsWith('# Report from'), true)
  assert.ok(msg.content.includes(`(${local})`), msg.content)
  assert.ok(msg.parts.some((p) => p.type === 'file' && p.name === 'report.md'), 'shown as a file card')
  const thread = (await call('/api/threads/host-chat-1', { method: 'GET', bearer: true })).json
  assert.equal(thread.host, B.hostId)
})

test('the chat stays there: the bearer cannot send, queue or steer into it', async () => {
  const more = { threadId: 'host-chat-1', text: 'again', provider: 'claude' }
  assert.equal((await call('/api/chat', { bearer: true, body: more })).code, 'APPROVAL_NEEDS_OWNER')
  assert.equal((await call('/api/chat/queue', { bearer: true, body: { ...more, action: 'add' } })).code, 'APPROVAL_NEEDS_OWNER')
  assert.equal((await call('/api/chat/steer', { bearer: true, body: more })).code, 'APPROVAL_NEEDS_OWNER')
  // Naming this server does not get round it: the chat's reply may be running there.
  assert.equal((await call('/api/chat/queue', { bearer: true, body: { ...more, action: 'add', host: 'server' } })).code, 'APPROVAL_NEEDS_OWNER')
  // Nor answering its agent's questions, or deciding its tool approvals.
  assert.equal((await call('/api/chat/questions', { bearer: true, body: { threadId: 'host-chat-1', messageId: 'm', partId: 'p', answers: {} } })).code, 'APPROVAL_NEEDS_OWNER')
  // The owner with the code gets past the gate (to the route's own answer: no such questions).
  assert.equal((await call('/api/chat/questions', { session: true, withCode: true, body: { threadId: 'host-chat-1', messageId: 'm', partId: 'p', answers: {} } })).status, 404)
  assert.equal((await call('/api/chat/approvals', { session: true, body: { threadId: 'host-chat-1', messageId: 'm', partId: 'p', decision: 'accept' } })).code, 'APPROVAL_CODE_REQUIRED')
  // A client cannot set where a chat runs by writing the thread itself.
  await call('/api/threads/planted', { method: 'PUT', bearer: true, body: { id: 'planted', host: B.hostId, messages: [] } })
  const planted = (await call('/api/threads/planted', { method: 'GET', bearer: true })).json
  assert.equal(planted.host, undefined)
  // The owner sends again: the session there is resumed, kept apart from this server's.
  const r = await call('/api/chat', { session: true, withCode: true, body: more })
  assert.equal(done(r.text)?.status, 'done', r.text)
  const thread = JSON.parse(readFileSync(join(B.data, 'threads', 'host-chat-1.json'), 'utf8'))
  assert.equal(thread.sessions[`claude@${B.hostId}`].id, 'sess-laptop')
  assert.equal(thread.sessions.claude, undefined)
})

test('moving the chat back here is the owner\'s too, and runs here', async () => {
  assert.equal((await call('/api/chat', { bearer: true, body: { threadId: 'host-chat-1', text: 'come back', provider: 'claude', host: 'server' } })).code, 'APPROVAL_NEEDS_OWNER')
  const r = await call('/api/chat', { session: true, withCode: true, body: { threadId: 'host-chat-1', text: 'come back', provider: 'claude', host: 'server' } })
  const msg = done(r.text)
  assert.equal(msg?.status, 'done', r.text)
  assert.equal(msg.host, undefined)
  assert.doesNotMatch(msg.content, /laptop/)
  const thread = JSON.parse(readFileSync(join(B.data, 'threads', 'host-chat-1.json'), 'utf8'))
  assert.equal(thread.host, undefined)
  assert.ok(thread.sessions.claude && thread.sessions[`claude@${B.hostId}`], 'each computer keeps its own session')
})

test('an offline computer is refused with a reason, and removing one forgets it', async () => {
  B.runner.stop()
  await until(async () => !(await call('/api/hosts', { method: 'GET', bearer: true })).json.hosts[0]?.online)
  const r = await call('/api/chat', { session: true, withCode: true, body: { threadId: 'host-chat-2', text: 'hi', provider: 'claude', host: B.hostId } })
  assert.equal(r.status, 409)
  assert.equal(r.json.code, 'HOST_OFFLINE')
  assert.match(r.json.error, /Test Laptop is offline/)
  assert.equal((await call(`/api/hosts/${B.hostId}`, { method: 'DELETE', bearer: true })).code, 'APPROVAL_NEEDS_OWNER', 'an agent cannot unpair it')
  assert.equal((await call(`/api/hosts/${B.hostId}`, { method: 'DELETE', session: true })).status, 200)
  assert.deepEqual((await call('/api/hosts', { method: 'GET', bearer: true })).json.hosts, [])
  const gone = await call('/api/chat', { session: true, withCode: true, body: { threadId: 'host-chat-2', text: 'hi', provider: 'claude', host: B.hostId } })
  assert.equal(gone.json.code, 'HOST_NOT_FOUND')
})
