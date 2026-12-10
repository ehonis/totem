// Run with: node --test chat/writing-skill-bridge.test.ts
//
// Settings → Chat › Writing skill against a real bridge.ts (skills/writing.ts,
// docs/skills.md → The writing skill). The Claude account runs a fake CLI that
// records its prompt and arguments. Checks what only the bridge decides: the
// picked skill's rule reaches every chat turn, resumed ones too, and the run may
// read the skill's file by both its listed (symlinked) path and its real one,
// which a Claude run below Full access needs, since the file is outside its
// working folder. With no skill picked there is no rule.
//
// The bridge runs from a shadow checkout (a temp dir of symlinks to this repo with
// its own empty data/), on its own port, with no scheduler, and is stopped at the end.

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
const SECRET = 'writing-skill-bridge-test-secret'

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

// A chat run sends its prompt as the first stream-json line on stdin (steering
// keeps stdin open); other runs pass it as the argument after --.
const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
const reply = (prompt) => {
  fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ args, prompt }) + '\\n')
  const out = (e) => process.stdout.write(JSON.stringify({ session_id: 'sess-1', ...e }) + '\\n')
  out({ type: 'system', subtype: 'init', model: 'claude-opus-5-5' })
  out({ type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'ok' }] } })
  out({ type: 'result', subtype: 'success', result: 'ok' })
  process.exit(0)
}
if (!args.includes('--input-format')) reply(args[args.indexOf('--') + 1] || '')
let buf = ''
process.stdin.on('data', (d) => {
  buf += d
  const nl = buf.indexOf('\\n')
  if (nl < 0) return
  const content = JSON.parse(buf.slice(0, nl)).message.content
  reply(typeof content === 'string' ? content : content.filter((c) => c.type === 'text').map((c) => c.text).join('\\n'))
})
`

const B: Record<string, any> = {}
const bearer = { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' }
const call = async (method, path, body?) => {
  const r = await fetch(`${B.base}${path}`, { method, headers: bearer, body: body ? JSON.stringify(body) : undefined })
  const text = await r.text()
  assert.ok(r.ok, `${method} ${path} ${r.status} ${text}`)
  return text
}
const chat = async (body) => {
  const text = await call('POST', '/api/chat', { provider: 'claude', ...body })
  return text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)))
}
const thread = async (id) => {
  const r = JSON.parse(await call('GET', `/api/threads/${id}?turns=50`))
  return r.thread || r
}
const until = async (fn, ms = 15_000) => {
  const deadline = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > deadline) throw new Error('timed out waiting')
    await wait(100)
  }
}
const invocations = () => readFileSync(B.log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))

before(async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'totem-writing-skill-bridge-')))
  for (const entry of readdirSync(REPO)) {
    if (entry === 'data' || entry === '.env' || entry === '.git' || entry === 'AGENTS.local.md') continue
    symlinkSync(join(REPO, entry), join(root, entry))
  }
  B.root = root
  mkdirSync(join(root, 'data'), { recursive: true })
  mkdirSync(join(root, 'user-home'))
  writeFileSync(join(root, 'data', 'auth.json'), '{}')
  // The skill lives in a repo and is linked into Claude's skills folder, as the owner's are.
  B.realSkill = join(root, 'user-home', 'skills-repo', 'voice', 'SKILL.md')
  mkdirSync(dirname(B.realSkill), { recursive: true })
  writeFileSync(B.realSkill, '---\nname: voice\ndescription: How the owner writes.\n---\nShort sentences. No em dashes.')
  mkdirSync(join(root, 'user-home', '.claude', 'skills'), { recursive: true })
  symlinkSync(dirname(B.realSkill), join(root, 'user-home', '.claude', 'skills', 'voice'))
  B.linkedSkill = join(root, 'user-home', '.claude', 'skills', 'voice', 'SKILL.md')
  const fake = join(root, 'user-home', 'fake-claude.cjs')
  writeFileSync(fake, FAKE_CLAUDE)
  chmodSync(fake, 0o755)
  B.log = join(root, 'user-home', 'fake-claude.log')
  writeFileSync(B.log, '')
  writeFileSync(join(root, 'data', 'provider-config.json'), JSON.stringify({
    defaultProvider: 'claude', enabledProviders: ['claude'],
    instances: { claude: { driver: 'claude', config: { binaryPath: fake } } },
  }))

  const port = await freePort()
  B.base = `http://127.0.0.1:${port}`
  let output = ''
  const child = spawn(process.execPath, ['--preserve-symlinks', '--preserve-symlinks-main', join(root, 'bridge.ts')], {
    cwd: root,
    env: { PATH: process.env.PATH, HOME: join(root, 'user-home'), BRIDGE_PORT: String(port), BRIDGE_SECRET: SECRET, BRIDGE_NO_SCHEDULER: '1', AGENT_CWD: root, FAKE_CLAUDE_LOG: B.log },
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

test('no writing skill picked: no rule', async () => {
  const start = invocations().length
  await chat({ threadId: 'w-none', text: 'draft an email to the landlord' })
  const run = invocations().slice(start).pop()
  assert.ok(!run.prompt.includes('WRITING AS THE OWNER'))
})

test('a picked writing skill reaches every turn, and the run may read it by both paths', async () => {
  const saved = JSON.parse(await call('PUT', '/api/chat/settings', { writingSkill: '/Voice' }))
  assert.equal(saved.settings.writingSkill, 'voice')

  const start = invocations().length
  await chat({ threadId: 'w-on', text: 'draft an email to the landlord' })
  await call('PUT', '/api/threads/w-on', { needsReply: false })
  await chat({ threadId: 'w-on', text: 'shorter please' })
  const [first, second] = invocations().slice(start)
  for (const run of [first, second]) {
    assert.ok(run.prompt.includes('WRITING AS THE OWNER. The owner\'s writing skill is /voice.'), 'the rule is in the prompt')
    assert.ok(run.prompt.includes(`read ${B.linkedSkill}`), 'the rule names the file')
    assert.ok(!run.prompt.includes('Short sentences. No em dashes.'), 'a Claude run reads the file rather than being sent it')
    const allowed = run.args.slice(run.args.indexOf('--allowedTools'))
    assert.ok(allowed.includes(`Read(/${B.linkedSkill})`), 'allowed to read the listed path')
    assert.ok(allowed.includes(`Read(/${realpathSync(B.realSkill)})`), 'and the real one behind the link')
  }
  assert.ok(second.args.includes('--resume'), 'the second turn resumes the session')
})

test('a writing skill that is gone from disk is skipped', async () => {
  await call('PUT', '/api/chat/settings', { writingSkill: 'not-a-skill' })
  const start = invocations().length
  await chat({ threadId: 'w-gone', text: 'draft a reply' })
  assert.ok(!invocations().slice(start).pop().prompt.includes('WRITING AS THE OWNER'))
})
