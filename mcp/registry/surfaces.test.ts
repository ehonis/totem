// Run with: node --test mcp/registry/surfaces.test.ts
//
// What each MCP surface offers, held exactly: every tool's name, title, description, schemas
// and hints, the instructions, and what voice may use, in snapshots/. They are read from a real
// bridge and a real gateway with every optional app set up (nothing answers behind them), so
// they hold whatever is generated from the registry.
//
// A change meant to alter a surface rewrites them, and its diff shows what clients will see:
//   UPDATE_MCP_SNAPSHOTS=1 node --test mcp/registry/surfaces.test.ts
//
// The bridges run from shadow checkouts with their own data/, no scheduler, on their own ports.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { realtimeTools } from '../../chat/voice.ts'
import { createVoiceReads } from '../../home/voice/connectors.ts'
import { voiceRefusal } from '../../home/voice/outward.ts'
import { OWNER_ACTOR } from '../../logs/store.ts'
import { removeTree, shadowCheckout, startBridge } from '../../scripts/test-bridge.ts'

const SECRET = 'mcp-surfaces-test-secret'
const SNAPSHOTS = join(import.meta.dirname, 'snapshots')
const REPO = join(import.meta.dirname, '..', '..')

// Told to hold, it writes the /agent-mcp server it was given and stays running until its
// release file appears, so the test can look at a live chat run's own endpoint.
const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs')
const argv = process.argv.slice(2)
if (argv[0] === 'auth') { process.stdout.write(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' })); process.exit(0) }
const out = (e) => process.stdout.write(JSON.stringify({ session_id: 'sess-1', ...e }) + '\\n')
process.stdin.once('data', (d) => {
  const held = String(d).match(/hold-([a-z]+)/)
  const finish = () => {
    out({ type: 'result', subtype: 'success', result: 'ok', usage: { input_tokens: 1, output_tokens: 1 } })
    process.exit(0)
  }
  out({ type: 'system', subtype: 'init', model: 'claude-opus-5-5' })
  out({ type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } } })
  if (!held) return finish()
  const file = process.env.FAKE_RELEASE_DIR + '/' + held[1]
  fs.writeFileSync(file + '.tmp', JSON.stringify(JSON.parse(argv[argv.indexOf('--mcp-config') + 1]).mcpServers['totem-browser']))
  fs.renameSync(file + '.tmp', file + '.json')
  setInterval(() => { if (fs.existsSync(file + '.release')) finish() }, 20)
})
`

type Bridge = Awaited<ReturnType<typeof startBridge>> & { root: string; releases: string }
const running: Bridge[] = []

/** A bridge with every optional app set up, or with none. */
async function boot(full: boolean): Promise<Bridge> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'totem-mcp-surfaces-')))
  shadowCheckout(root)
  const home = join(root, 'user-home')
  const releases = join(home, 'releases')
  mkdirSync(releases, { recursive: true })
  mkdirSync(join(root, 'data', 'brain', 'notes'), { recursive: true })
  const env: Record<string, string> = { HOME: home, BRAIN_DIR: join(root, 'data', 'brain'), BRIDGE_SECRET: SECRET, AGENT_CWD: root, FAKE_RELEASE_DIR: releases, BROWSER_ENABLED: 'false' }
  if (full) {
    const executable = (name: string, body: string) => { const file = join(home, name); writeFileSync(file, body); chmodSync(file, 0o755); return file }
    writeFileSync(join(root, 'data', 'chat-settings.json'), JSON.stringify({ titles: { off: true } }))
    writeFileSync(join(root, 'data', 'provider-config.json'), JSON.stringify({
      defaultProvider: 'claude', enabledProviders: ['claude'],
      instances: { claude: { driver: 'claude', config: { binaryPath: executable('fake-claude.cjs', FAKE_CLAUDE) } } },
    }))
    writeFileSync(join(root, 'data', 'finance-tokens.json'), JSON.stringify({ settings: { environment: 'sandbox', clientId: 'x', secret: 'x' }, connections: [], pending: [], finished: [] }))
    writeFileSync(join(home, 'google.json'), JSON.stringify({ installed: { client_id: 'x', client_secret: 'x' } }))
    // The change flow is offered only from a git checkout, and Apple's tools only on a Mac.
    mkdirSync(join(root, '.git'))
    writeFileSync(join(home, 'mac.mjs'), "Object.defineProperty(process, 'platform', { value: 'darwin' })\n")
    Object.assign(env, {
      GOOGLE_OAUTH_CREDENTIALS: join(home, 'google.json'), HA_URL: 'http://127.0.0.1:9', HA_TOKEN: 'x',
      BROWSER_ENABLED: 'true', BROWSER_EXECUTABLE: executable('chromium', '#!/bin/sh\nexit 1\n'),
      SCREEN_ENABLED: 'true', APPLE_ENABLED: 'true', CHANGE_FLOW_ENABLED: 'true', CHANGE_WORKTREES_DIR: join(home, 'changes'),
      NODE_OPTIONS: `--import=${join(home, 'mac.mjs')}`,
    })
  }
  const bridge = { ...await startBridge(root, env), root, releases }
  running.push(bridge)
  return bridge
}

/** One JSON-RPC client over HTTP: the bridge's /mcp, or a run's /agent-mcp. */
const http = (url: string, headers: Record<string, string>) => async (method: string, params = {}) => {
  const r = await fetch(url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
  assert.equal(r.status, 200, `${method} ${url}`)
  return ((await r.json()) as any).result
}

/** The gateway as a CLI starts it, with no connected apps of the owner's own. */
async function gateway(bridge: Bridge, extra: Record<string, string> = {}) {
  const dir = join(bridge.root, 'user-home')
  const child = spawn(process.execPath, [join(REPO, 'mcp-gateway.ts')], {
    env: {
      PATH: process.env.PATH, HOME: dir, MCP_MANIFEST_FILE: join(dir, 'no-manifest.json'), GATEWAY_OAUTH_DIR: join(dir, 'oauth'),
      TODO_DATABASE_FILE: join(dir, 'gateway-todos.db'), ACTION_LOG_FILE: join(dir, 'gateway-log.jsonl'), TOOL_USAGE_LOG: join(dir, 'gateway-usage.jsonl'),
      CHAT_PROJECTS_DIR: join(dir, 'projects'), BRIDGE_PORT: String(bridge.port), BRIDGE_SECRET: SECRET, ...extra,
    },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const waiting = new Map<number, (message: any) => void>()
  createInterface({ input: child.stdout }).on('line', (line) => { const m = JSON.parse(line); waiting.get(m.id)?.(m) })
  let id = 0
  const call = (method: string, params = {}) => new Promise<any>((resolve) => {
    waiting.set(++id, (m) => resolve(m.result))
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })
  try {
    const { instructions, tools } = await surface(call)
    // Apps are listed as they finish connecting, so only the order within one is held.
    const app = (tool) => tool.name.split('__')[0]
    return { instructions, tools: tools.sort((a, b) => app(a).localeCompare(app(b))) }
  } finally {
    const exited = new Promise((resolve) => child.once('exit', resolve))
    child.stdin.end()
    child.kill()
    await exited
  }
}

async function surface(call: (method: string, params?: any) => Promise<any>) {
  const { instructions } = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
  const { tools } = await call('tools/list')
  // The date table that ends /mcp's instructions changes daily (away/grounding.ts has its tests).
  return { instructions: instructions.replace(/^LOCAL DATE CONTEXT: .*/m, 'LOCAL DATE CONTEXT: …'), tools }
}
const names = (s: { tools: { name: string }[] }) => s.tools.map((t) => t.name)

async function until<T>(what: string, fn: () => T | Promise<T>): Promise<T> {
  for (const deadline = Date.now() + 20_000; ;) {
    const value = await fn()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 30))
  }
}

/** What a live chat run is offered on /agent-mcp, and through the gateway beside it. */
async function run<T>(bridge: Bridge, name: string, body: Record<string, any>, look: (server: { url: string; headers: Record<string, string> }) => Promise<T>): Promise<T> {
  const reply = fetch(`${bridge.base}/api/chat`, {
    method: 'POST', headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'claude', threadId: `run-${name}`, text: `hold-${name}`, ...body }),
  }).then((r) => r.text())
  const file = join(bridge.releases, name)
  try {
    await until(`the ${name} run\n${bridge.output()}`, () => existsSync(`${file}.json`))
    return await look(JSON.parse(readFileSync(`${file}.json`, 'utf8')))
  } finally {
    writeFileSync(`${file}.release`, '')
    await reply
  }
}

// The owner's id in the action log is a person's name, so the line listing it is kept with <owner>.
const LISTED = `Who asked: ${OWNER_ACTOR},`
const KEPT = 'Who asked: <owner>,'

/** Compares with snapshots/<name>.json, which keeps one line per entry so a diff names the tool. */
function matches(name: string, value: Record<string, any>) {
  const file = join(SNAPSHOTS, `${name}.json`)
  if (process.env.UPDATE_MCP_SNAPSHOTS) {
    const lines = (v: any) => Array.isArray(v) ? `[\n${v.map((x) => `    ${JSON.stringify(x)}`).join(',\n')}\n  ]`
      : v && typeof v === 'object' ? `{\n${Object.entries(v).map(([k, x]) => `    ${JSON.stringify(k)}: ${JSON.stringify(x)}`).join(',\n')}\n  }` : JSON.stringify(v)
    writeFileSync(file, `{\n${Object.entries(value).map(([k, v]) => `  ${JSON.stringify(k)}: ${lines(v)}`).join(',\n')}\n}\n`.replaceAll(LISTED, KEPT))
  }
  const held = JSON.parse(readFileSync(file, 'utf8').replaceAll(KEPT, LISTED))
  // Tool by tool first: one changed schema should not print every other one.
  if (Array.isArray(held.tools) && typeof held.tools[0] === 'object') {
    assert.deepEqual(names(value as any), names(held), `${name}: the tools listed`)
    for (const [i, tool] of held.tools.entries()) assert.deepEqual(value.tools[i], tool, `${name}: ${tool.name}`)
  }
  assert.deepEqual(JSON.parse(JSON.stringify(value)), held, name)
}

const seen: Record<string, any> = {}
before(async () => {
  const full = await boot(true)
  seen.mcp = await surface(http(`${full.base}/mcp`, { authorization: `Bearer ${SECRET}` }))
  const agent = (server) => surface(http(server.url, server.headers))
  await run(full, 'full', { modelSettings: { access: 'full' } }, async (server) => {
    seen.run = await agent(server)
    seen.gateway = await gateway(full, { TOTEM_BROWSER_URL: server.url, TOTEM_BROWSER_TOKEN: server.headers.Authorization.replace('Bearer ', '') })
  })
  seen.auto = await run(full, 'auto', { modelSettings: { access: 'auto' } }, agent)
  seen.supervised = await run(full, 'supervised', { modelSettings: { access: 'supervised' } }, agent)
  // A chat the speaker started, as it is stored.
  mkdirSync(join(full.root, 'data', 'threads'), { recursive: true })
  writeFileSync(join(full.root, 'data', 'threads', 'run-voice.json'), JSON.stringify({ id: 'run-voice', kind: 'regular', origin: 'voice', title: 'Spoken', messages: [], createdAt: 1, updatedAt: 1 }))
  seen.voice = await run(full, 'voice', {}, agent)

  const bare = await boot(false)
  Object.assign(seen, { full, bare })
  seen.bareMcp = await surface(http(`${bare.base}/mcp`, { authorization: `Bearer ${SECRET}` }))
  seen.bareGateway = await gateway(bare)
}, { timeout: 120_000 })

after(async () => {
  for (const bridge of running) { await bridge.stop(); await removeTree(bridge.root) }
})

test('/mcp offers exactly these tools, schemas, hints and instructions', () => matches('mcp', seen.mcp))

test('the gateway offers exactly these tools, schemas, hints and instructions', () => matches('gateway', seen.gateway))

test('a chat run is offered exactly these tools on /agent-mcp, by its access', () => {
  matches('run', { ...seen.run, access: { full: names(seen.run), auto: names(seen.auto), supervised: names(seen.supervised), voice: names(seen.voice) } })
})

test('an install with nothing set up is offered only these', () => {
  matches('bare', { mcp: names(seen.bareMcp), gateway: names(seen.bareGateway) })
})

test('voice may use exactly these', async () => {
  // A chat the speaker started, through the gateway.
  const chat: Record<string, any> = {}
  for (const tool of seen.gateway.tools) {
    const may = (args = {}) => voiceRefusal({ name: tool.name, builtin: true, tool, args }) === null
    chat[tool.name] = may()
    if (tool.name === 'chats__create') chat[`${tool.name} with start`] = may({ start: 'Look into this' })
  }
  // The speaker itself, reading.
  const speaker: string[] = []
  const reads = createVoiceReads({ local: () => seen.mcp.tools, invoke: async (name) => { speaker.push(name) }, gateway: async () => null, callRemote: async () => null, disabled: () => false })
  for (const name of names(seen.mcp)) await reads.read(name, {}, undefined)
  // The dashboard's live voice.
  matches('voice', { chat, speaker, realtime: realtimeTools(seen.mcp.tools).map((t) => t.name) })
})

test("the dashboard's live voice runs only what it was given", async () => {
  const say = async (bridge: Bridge, name: string) => {
    const r = await fetch(`${bridge.base}/api/voice/tool`, { method: 'POST', headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' }, body: JSON.stringify({ name, arguments: '{}' }) })
    return await r.json() as any
  }
  assert.equal((await say(seen.full, 'totem_lists_list')).ok, true)
  const refused = await say(seen.full, 'totem_read_logs')
  assert.equal(refused.ok, false)
  assert.match(refused.output, /no tool named totem_read_logs/)
})

test('a tool whose family is off is unknown when called, not only unlisted', async () => {
  const call = http(`${seen.bare.base}/mcp`, { authorization: `Bearer ${SECRET}` })
  for (const name of ['totem_home_get_state', 'totem_finance_get_status', 'totem_apple_get_status']) {
    const result = await call('tools/call', { name, arguments: {} })
    assert.equal(result.isError, true)
    assert.match(result.content[0].text, /^Unknown tool/)
  }
})

test('a name that is not a string is an unknown tool, and nothing is written or logged as done', async () => {
  const { base, root } = seen.bare
  const headers = { authorization: `Bearer ${SECRET}` }
  const call = http(`${base}/mcp`, headers)
  const note = (file: string) => ({ path: `notes/${file}.md`, markdown: '# x\n', mode: 'create' })
  const written = (file: string) => existsSync(join(root, 'data', 'brain', 'notes', `${file}.md`))
  const log = () => { const file = join(root, 'data', 'action-log.jsonl'); return existsSync(file) ? readFileSync(file, 'utf8') : '' }

  // The arguments are good ones: the plain name writes and is logged.
  assert.equal((await call('tools/call', { name: 'totem_write_note', arguments: note('plain') }))?.isError, undefined)
  assert.ok(written('plain'))
  const before = await until('the write in the action log', () => log().includes('plain.md') && log())

  for (const name of [['totem_write_note'], [['totem_write_note']]]) {
    const result = await call('tools/call', { name, arguments: note('array') })
    assert.equal(written('array'), false)
    assert.equal(result?.isError, true)
    assert.match(result.content[0].text, /^Unknown tool/)
  }
  // The dashboard's live voice, with a tool it may use.
  const r = await fetch(`${base}/api/voice/tool`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ name: ['totem_lists_list'], arguments: '{}' }) })
  assert.equal((await r.json() as any).ok, false)

  // The log is written in order, so a line for either call would come before this one's.
  await call('tools/call', { name: 'totem_write_note', arguments: note('after') })
  const added = (await until('the last write in the action log', () => log().includes('after.md') && log())).slice(before.length)
  assert.equal(added.trim().split('\n').length, 1, added)
})

test('totem://state names only the tools that are offered', async () => {
  for (const [bridge, offered] of [[seen.full, seen.mcp], [seen.bare, seen.bareMcp]]) {
    const { contents } = await http(`${bridge.base}/mcp`, { authorization: `Bearer ${SECRET}` })('resources/read', { uri: 'totem://state' })
    const { tools, writeTools } = JSON.parse(contents[0].text).mcpConnection
    assert.deepEqual(tools, names(offered))
    assert.deepEqual(writeTools, offered.tools.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name))
  }
})
