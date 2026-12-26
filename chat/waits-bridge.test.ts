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

import { createOwnerAuth } from '../auth/owner.ts'
import { createApprovalCode, APPROVAL_CODE_HEADER } from '../auth/approval-code.ts'
import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeTree, shadowCheckout, startBridge } from '../scripts/test-bridge.ts'

const SECRET = 'waits-bridge-test-secret'

const wait = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms))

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
  if (r.headers.get('content-type')?.includes('text/event-stream')) return JSON.parse((await r.text()).split('data: ').pop()).result
  return (await r.json()).result
}
const begin = async (prompt) => {
  fs.appendFileSync(path.join(process.env.FAKE_RELEASE_DIR, 'prompts.log'), prompt + '\\n=====\\n')
  if (prompt.includes('please-request-private-input')) {
    const result = await mcp('tools/call', { name: 'request_secret', arguments: { label: 'Test key', reason: 'Test access', delivery: 'file' } })
    const file = JSON.parse(result.content[0].text).file
    const sample = fs.readFileSync(file, 'utf8')
    out({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'agent', name: 'Agent', input: { description: 'Test child', prompt: 'Check the file' } }] } })
    out({ type: 'user', parent_tool_use_id: 'agent', message: { content: [{ type: 'tool_result', tool_use_id: 'step', content: 'Child echo: ' + sample }] } })
    out({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'agent', content: 'Summary echo: ' + sample }] } })
    return finish('bytes received: ' + sample.length)
  }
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
  shadowCheckout(root)
  B.root = root
  mkdirSync(join(root, 'data'), { recursive: true })
  mkdirSync(join(root, 'user-home'))
  B.releases = join(root, 'user-home', 'releases')
  mkdirSync(B.releases)
  const auth = createOwnerAuth({ file: join(root, 'data', 'auth.json'), bridgeSecret: SECRET })
  await auth.init()
  const code = createApprovalCode({ file: join(root, 'data', 'approval-code.json'), policy: { read: () => auth.approvalPolicy(), write: p => auth.updateApprovalPolicy(p) } })
  await code.init()
  B.approval = (await code.set()).code
  writeFileSync(join(root, 'data', 'chat-settings.json'), JSON.stringify({ titles: { off: true } }))
  const fake = join(root, 'user-home', 'fake-claude.cjs')
  writeFileSync(fake, FAKE_CLAUDE)
  chmodSync(fake, 0o755)
  writeFileSync(join(root, 'data', 'provider-config.json'), JSON.stringify({
    defaultProvider: 'claude', enabledProviders: ['claude'],
    instances: { claude: { driver: 'claude', config: { binaryPath: fake } } },
  }))

  Object.assign(B, await startBridge(root, { HOME: join(root, 'user-home'), BRIDGE_SECRET: SECRET, AGENT_CWD: root, FAKE_RELEASE_DIR: B.releases }))
})

after(async () => {
  await B.stop?.()
  if (B.root) await removeTree(B.root)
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

test('a live private request accepts only its owner and reply and never streams or stores the answer', async () => {
  const threadId = 'private-input'
  const stream = await fetch(B.base + '/api/chat', { method: 'POST', headers: bearer, body: JSON.stringify({ provider: 'claude', threadId, text: 'please-request-private-input' }) })
  const msg = await until(async () => {
    const m = (await thread(threadId)).messages.at(-1)
    return m?.parts?.some(p => p.type === 'secret') && m
  })
  const partId = msg.parts.find(p => p.type === 'secret').id
  const value = 'unlogged-example'
  const post = async (messageId, code = '') => fetch(B.base + '/api/chat/secrets', {
    method: 'POST', headers: { ...bearer, [APPROVAL_CODE_HEADER]: code },
    body: JSON.stringify({ threadId, messageId, partId, action: 'provide', values: { value } }),
  })
  assert.equal((await post(msg.id)).status, 403)
  assert.equal((await post('wrong', B.approval)).status, 409)
  assert.equal((await post(msg.id, B.approval)).status, 200)
  assert.equal((await post(msg.id, B.approval)).status, 409)
  const events = await stream.text()
  const stored = await thread(threadId)
  assert.equal(stored.messages.at(-1).content, 'bytes received: ' + value.length)
  assert.equal(stored.messages.at(-1).parts.find(p => p.type === 'secret').status, 'provided')
  assert.match(events, /Child echo: •••/)
  assert.ok(![events, JSON.stringify(stored), B.output(), ...prompts()].some(s => s.includes(value)))
  assert.deepEqual(readdirSync(join(B.root, 'user-home', '.cache', 'totem', 'chat-secrets')), [])
})
