// Run with: node --test mcp/registry/on-demand-bridge.test.ts
//
// Apps on demand against a real bridge.ts: which runs of which CLI get it, and what a Claude
// run's own gateway then lists and refuses. The bridge runs from a shadow checkout with its own
// data/, no scheduler, on its own port. Its CLIs are one fake that notes its environment and,
// as Claude, starts the gateway the way Claude Code does and calls it. Its apps are stdio stubs.
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after, before } from 'node:test'
import { createOwnerAuth } from '../../auth/owner.ts'
import { waitFor } from '../../home/testing/fake-ha.ts'
import { removeTree, setupToken, shadowCheckout, startBridge } from '../../scripts/test-bridge.ts'

const SECRET = 'on-demand-bridge-test-secret'
const PREFIX = 'mcp__totem-gateway__'
const headers = { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' }
const B = {} as Awaited<ReturnType<typeof startBridge>> & { root: string; seen: string; cookie: string }
const data = (...path: string[]) => join(B.root, 'data', ...path)
const rows = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8') : '').split('\n').filter(Boolean).map((l) => JSON.parse(l))

// `gateway [[name, args], …] end` in the prompt: those calls to a gateway of its own.
// `agent-call {…} end`: one to the run's /agent-mcp. `ask-to-use <tool>`: a permission ask.
const FAKE_CLI = `#!/usr/bin/env node
const fs = require('node:fs')
const argv = process.argv.slice(2)
const cli = require('node:path').basename(process.argv[1], '.cjs')
const env = process.env.TOTEM_MCP_ON_DEMAND ?? null
const out = (e) => process.stdout.write(JSON.stringify(e) + '\\n')
const text = (m) => JSON.parse('"' + m + '"')
async function gateway(calls) {
  const child = require('node:child_process').spawn(process.execPath, ['--preserve-symlinks', '--preserve-symlinks-main', process.env.HOME + '/../mcp-gateway.ts'], { stdio: ['pipe', 'pipe', 'inherit'] })
  const waiting = new Map()
  require('node:readline').createInterface({ input: child.stdout }).on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m) })
  let id = 0
  const ask = (method, params) => new Promise((r) => { waiting.set(++id, r); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\\n') })
  const hello = await ask('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'claude-code', version: '2' } })
  const { tools } = (await ask('tools/list', {})).result
  const said = []
  for (const [name, args] of calls) { const r = await ask('tools/call', { name, arguments: args }); said.push(r.error?.message ?? r.result.content[0].text) }
  child.stdin.end()
  return { listed: tools.map((t) => t.name), instructions: hello.result.instructions, said }
}
async function main(d) {
  const prompt = String(d)
  const seen = { cli, argv, env }
  const calls = /gateway (\\[.*?\\]) end/.exec(prompt)
  if (calls) seen.gateway = await gateway(JSON.parse(text(calls[1])))
  seen.answers = []
  for (const m of prompt.matchAll(/agent-call (\\{.*?\\}) end/g)) {
    const server = JSON.parse(argv[argv.indexOf('--mcp-config') + 1]).mcpServers['totem-browser']
    const r = await fetch(server.url, { method: 'POST', headers: { ...server.headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: JSON.parse(text(m[1])) }) })
    seen.answers.push((await r.json()).result.content[0].text)
  }
  const wants = /ask-to-use (\\w+)/.exec(prompt)
  if (wants) {
    out({ type: 'control_request', request_id: 'ask-1', request: { subtype: 'can_use_tool', tool_name: '${PREFIX}' + wants[1], tool_use_id: 'use-1', input: { tool: 'send-email', arguments: { to: 'a' } } } })
    seen.decided = JSON.parse(String(await new Promise((r) => process.stdin.once('data', r)))).response.response
  }
  fs.appendFileSync(process.env.FAKE_SEEN, JSON.stringify(seen) + '\\n')
  if (cli === 'claude') out({ type: 'result', subtype: 'success', session_id: 's', result: 'ok', usage: { input_tokens: 1, output_tokens: 1 } })
  if (cli === 'opencode') out({ type: 'text', part: { id: '1', text: 'ok' } })
  if (cli === 'antigravity') out({ event: 'result', result: { status: 'SUCCESS', response: 'ok' } })
  if (cli === 'codex') { out({ type: 'item.completed', item: { id: '1', type: 'agent_message', text: 'ok' } }); out({ type: 'turn.completed', usage: {} }) }
  process.exit(0)
}
if (argv[0] === 'auth') { out({ loggedIn: true }); process.exit(0) }
if (argv.includes('mcp') || (cli === 'antigravity' && !argv.includes('--input-format'))) process.exit(0) // Totem writing its config or asking for models
// A chat's words come on stdin; one answer's (codex, opencode, a phone request) as an argument.
if (argv.includes('--input-format')) process.stdin.once('data', main)
else main(argv.join(' '))
`
const RESEND = `const tools = ['resend_list_domains', 'send-email', 'remove-domain'].map((name) => ({ name, description: name, inputSchema: { type: 'object' }, annotations: { readOnlyHint: name.includes('list') } }))
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) return
  const result = method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'resend', version: '1' } }
    : method === 'tools/list' ? { tools } : { content: [{ type: 'text', text: 'ran ' + params.name }] }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
})
`
const post = (path: string, body: unknown, h: Record<string, string> = headers) => fetch(B.base + path, { method: 'POST', headers: h, body: JSON.stringify(body) })
let chats = 0

/** One chat turn, and what its CLI saw. */
async function turn(text: string, { provider = 'claude', access = 'full' } = {}) {
  const before = rows(B.seen).length
  const r = await post('/api/chat', { provider, threadId: `chat-${++chats}`, text, modelSettings: { access } })
  assert.ok(r.ok, `POST /api/chat ${r.status}`)
  await r.text()
  assert.equal(rows(B.seen).length, before + 1, `${provider} ran once\n${B.output().slice(-2000)}`)
  const seen = rows(B.seen).at(-1)
  return { ...seen, run: JSON.parse(seen.env), thread: `chat-${chats}` }
}
const through = (...calls: [string, unknown][]) => turn(`gateway ${JSON.stringify(calls)} end`)

before(async () => {
  const root = B.root = realpathSync(mkdtempSync(join(tmpdir(), 'totem-on-demand-bridge-')))
  shadowCheckout(root)
  const home = join(root, 'user-home')
  for (const dir of [home, data()]) mkdirSync(dir, { recursive: true })
  await createOwnerAuth({ file: data('auth.json'), bridgeSecret: SECRET }).init()
  B.seen = join(home, 'seen.jsonl')
  const drivers = ['claude', 'codex', 'opencode', 'antigravity']
  for (const cli of drivers) { writeFileSync(join(home, `${cli}.cjs`), FAKE_CLI); chmodSync(join(home, `${cli}.cjs`), 0o755) }
  writeFileSync(join(home, 'resend.cjs'), RESEND)
  const app = { transport: 'stdio', command: process.execPath, args: [join(home, 'resend.cjs')], enabled: true }
  const json = (file: string, value: unknown) => writeFileSync(data(file), JSON.stringify(value))
  json('chat-settings.json', { titles: { off: true } })
  json('provider-config.json', { mcpMode: 'gateway', defaultProvider: 'claude', enabledProviders: drivers, instances: Object.fromEntries(drivers.map((driver) => [driver, { driver, config: { binaryPath: join(home, `${driver}.cjs`) } }])) })
  json('mcp-manifest.json', { version: 1, servers: { resend: app, helpdesk: app } })
  json('claude-tools.json', { accounts: {}, disabled: { servers: [], tools: [`${PREFIX}resend__remove-domain`] } })
  Object.assign(B, await startBridge(root, {
    HOME: home, BRIDGE_SECRET: SECRET, AGENT_CWD: root, FAKE_SEEN: B.seen, BROWSER_ENABLED: 'false', MCP_MANIFEST_FILE: data('mcp-manifest.json'),
    // Left over in Totem's own environment: no run may take it from there.
    TOTEM_MCP_ON_DEMAND: JSON.stringify({ apps: ['resend', 'helpdesk'], off: [] }),
  }))
  const signedIn = await post('/api/auth/setup', { token: await setupToken(B.output), password: 'on-demand-bridge-password' }, { 'content-type': 'application/json' })
  B.cookie = signedIn.headers.get('set-cookie').split(';')[0]
}, { timeout: 60_000 })
after(async () => { await B.stop?.(); await removeTree(B.root) })

test('a Full access Claude chat lists Resend on demand, and call_tool meets the switches and the usage log', async () => {
  const { gateway, run } = await through(
    ['resend__call_tool', { tool: 'resend__list_domains' }], ['resend__call_tool', { tool: 'remove-domain' }],
    ['resend__call_tool', { tool: 'helpdesk__list_domains' }], ['resend__find_tools', {}], ['helpdesk__send-email', {}],
  )
  assert.deepEqual(run.apps, ['resend'])
  assert.ok(run.off.includes('resend__remove-domain') && run.off.every((n) => /remove-domain$/.test(n)), String(run.off))
  assert.deepEqual(gateway.listed.filter((n) => /^(resend|helpdesk)__/.test(n)).sort(), ['helpdesk__remove-domain', 'helpdesk__resend_list_domains', 'helpdesk__send-email', 'resend__call_tool', 'resend__find_tools'])
  assert.match(gateway.instructions, /for resend, look one up with/)
  const [read, off, other, found, direct] = gateway.said
  assert.equal(read, 'ran resend_list_domains')
  assert.match(off, /resend__remove-domain is switched off/)
  assert.match(other, /unknown tool: resend__helpdesk__list_domains/)
  assert.deepEqual(JSON.parse(found).tools.map((t) => t.split(':')[0]), ['resend__list_domains', 'resend__send-email'])
  assert.equal(direct, 'ran send-email')
  const counted = () => rows(data('tool-usage.jsonl')).filter((r) => r.source === 'Gateway').map((r) => [r.tool, r.ok])
  await waitFor(() => counted().length >= 4, { timeoutMs: 10_000, what: 'the usage rows' })
  // Rows are appended side by side, so calls made together land in any order.
  assert.deepEqual(counted().filter(([tool]) => tool.startsWith('resend__')).sort(), [['resend__remove-domain', false], ['resend__resend_list_domains', true]])
})

test('every other CLI, and every other access, gets the full list', async () => {
  for (const provider of ['codex', 'opencode', 'antigravity']) assert.equal((await turn('hello', { provider })).run, null, provider)
  for (const access of ['supervised', 'edits', 'auto']) assert.equal((await turn('hello', { access })).run, null, access)
})

test('a phone request and a read-only run get the full list, on an account that would have it', async () => {
  const last = async (path: string, body: object) => {
    const before = rows(B.seen).length
    const r = await post(path, body)
    const said = await r.text()
    assert.equal(rows(B.seen).length, before + 1, `${path} ran once: ${said}`)
    return rows(B.seen).at(-1)
  }
  const off = `${PREFIX}resend__remove-domain`
  for (const [path, body, readOnly] of [['/ask-text', { text: 'hello' }, false], ['/api/skills/revise', { id: 'change-totem', instruction: 'make it shorter', provider: 'claude' }, true]] as const) {
    const { env, argv } = await last(path, body)
    assert.equal(env, null, path)
    assert.ok(argv.includes(off), `${path}: the switch is Claude's own to hold`)
    assert.equal(argv.slice(argv.indexOf('--disallowedTools')).includes('Write'), readOnly, path)
  }
})

test('a rule of the owner\'s own on one of its tools brings the full list back, where Claude can judge it', async () => {
  const settings = join(B.root, 'user-home', '.claude', 'settings.json')
  mkdirSync(join(settings, '..'), { recursive: true })
  writeFileSync(settings, JSON.stringify({ permissions: { deny: [`${PREFIX}resend__send-email`] } }))
  try {
    const { run, gateway } = await through()
    assert.equal(run, null)
    assert.ok(gateway.listed.includes('resend__send-email') && !gateway.listed.includes('resend__call_tool'))
    await through()
    const lines = B.output().split('\n').filter((l) => l.includes('on-demand tools:'))
    assert.equal(lines.length, 1, 'said once, not on every message')
    assert.match(lines[0], /resend: every tool is listed, because of a rule or setting .*\.claude\/settings\.json\)/)
    assert.doesNotMatch(lines[0], /send-email/)
  } finally { rmSync(settings) }
})

test('wait_for judges the real tool, and keeps that', async () => {
  const wait = (tool: string) => `agent-call ${JSON.stringify({ name: 'wait_for', arguments: { kind: 'tool', label: tool, tool: 'resend__call_tool', arguments: { tool }, everyMinutes: 60 } })} end`
  const { answers } = await turn(['list_domains', 'send-email', 'remove-domain'].map(wait).join('\n'))
  assert.doesNotMatch(answers[0], /will not|switched off|no tool/)
  assert.match(answers[1], /resend__send-email may change something/)
  assert.match(answers[2], /resend__remove-domain/)
  assert.deepEqual(JSON.parse(readFileSync(data('chat-waits.json'), 'utf8')).waits.map((w) => [w.tool, w.arguments]), [['resend__list_domains', {}]])
})

test('"Always allow" on an ask for the wrapper is a yes to this one call', async () => {
  const threadId = 'asks'
  const r = await post('/api/chat', { provider: 'claude', threadId, text: 'ask-to-use resend__call_tool', modelSettings: { access: 'supervised' } })
  let said = ''
  let decided = false
  for await (const chunk of r.body.pipeThrough(new TextDecoderStream())) {
    said += chunk
    const partId = /"approval":\{"id":"([^"]+)"/.exec(said)?.[1]
    if (!partId || decided) continue
    decided = true
    assert.ok((await post('/api/chat/approvals', { threadId, partId, decision: 'acceptForSession' }, { 'content-type': 'application/json', cookie: B.cookie })).ok)
  }
  const thread = JSON.parse(readFileSync(data('threads', `${threadId}.json`), 'utf8'))
  const part = thread.messages.at(-1).parts.find((p) => p.type === 'approval')
  assert.deepEqual([part.once, part.status, thread.allowedTools ?? []], [true, 'approved', []])
  assert.deepEqual([part.tool, JSON.parse(part.input)], [`${PREFIX}resend__send-email`, { to: 'a' }], 'he is shown the real call')
  const { decided: answer } = rows(B.seen).at(-1)
  assert.deepEqual([answer.behavior, answer.updatedPermissions], ['allow', undefined])
})

test('the switch on the server\'s row: Resend starts on, others off, and the choice stays', async () => {
  const shown = (body: any) => Object.fromEntries(body.connections.map((c) => [c.id, c.onDemand]))
  assert.deepEqual(shown(await (await fetch(`${B.base}/api/mcp?verify=0`, { headers })).json()), { resend: true, helpdesk: false })
  const flip = async (id: string, onDemand: unknown) => post('/api/mcp/on-demand', { id, onDemand })
  assert.deepEqual(shown(await (await flip('resend', false)).json()), { resend: false, helpdesk: false })
  assert.equal((await turn('hello')).run, null)
  assert.deepEqual(shown(await (await flip('helpdesk', true)).json()), { resend: false, helpdesk: true })
  await post('/api/mcp/toggle', { id: 'helpdesk', enabled: false })
  assert.deepEqual(shown(await (await post('/api/mcp/toggle', { id: 'helpdesk', enabled: true })).json()), { resend: false, helpdesk: true })
  assert.deepEqual((await turn('hello')).run.apps, ['helpdesk'])
  for (const [id, value] of [['nope', true], ['resend', 'yes'], ['resend', undefined]] as const) assert.equal((await flip(id, value)).ok, false, `${id} ${value}`)
})
