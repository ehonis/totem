// Run with: node --test mcp/registry/names-bridge.test.ts
//
// Old tool names against a real bridge.ts (names.ts has the rules, names.test.ts every tool):
// its /mcp, a connected app of the owner's, the usage log and Analytics, a chat's saved
// "Always allow", a switch, a skill and a totem written before the rename, an app whose
// list changes or that is down for a while, and names that are not text on every endpoint
// that takes one.
//
// The bridge runs from a shadow checkout with its own data/, no scheduler, on its own port.
// Its Claude is a fake CLI that notes its arguments and prompt, and its apps stdio servers.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createOwnerAuth } from '../../auth/owner.ts'
import { waitFor } from '../../home/testing/fake-ha.ts'
import { removeTree, setupToken, shadowCheckout, startBridge } from '../../scripts/test-bridge.ts'

const SECRET = 'names-bridge-test-secret'
const PREFIX = 'mcp__totem-gateway__'
const headers = { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' }
const B = {} as Awaited<ReturnType<typeof startBridge>> & { root: string; seen: string; cookie: string }

// Notes how it was started, then does what the message asks of the run's own /agent-mcp.
const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs')
const argv = process.argv.slice(2)
const out = (e) => process.stdout.write(JSON.stringify({ session_id: 'sess-1', ...e }) + '\\n')
process.stdin.once('data', async (d) => {
  const prompt = String(d)
  const calls = [...prompt.matchAll(/agent-call (\\{.*?\\}) end/g)].map((m) => JSON.parse(JSON.parse('"' + m[1] + '"')))
  const answers = []
  for (const params of calls) {
    const server = JSON.parse(argv[argv.indexOf('--mcp-config') + 1]).mcpServers['totem-browser']
    const r = await fetch(server.url, { method: 'POST', headers: { ...server.headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params }), signal: AbortSignal.timeout(8000) }).then((x) => x.json(), (e) => ({ error: e.message }))
    answers.push(r)
  }
  const [, wants] = /ask-to-use (\\w+)/.exec(prompt) ?? []
  if (wants) {
    out({ type: 'control_request', request_id: 'ask-1', request: { subtype: 'can_use_tool', tool_name: 'mcp__totem-gateway__' + wants, tool_use_id: 'use-1', input: {} } })
    await new Promise((r) => process.stdin.once('data', r))
  }
  fs.appendFileSync(process.env.FAKE_SEEN, JSON.stringify({ argv, prompt, answers }) + '\\n')
  out({ type: 'system', subtype: 'init', model: 'claude-opus-5-5' })
  out({ type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } } })
  out({ type: 'result', subtype: 'success', result: 'ok', usage: { input_tokens: 1, output_tokens: 1 } })
  process.exit(0)
})
`
const HELPDESK = `const tools = ['helpdesk_get_ticket', 'helpdesk_close_ticket'].map((name) => ({ name, description: name, inputSchema: { type: 'object' }, annotations: { readOnlyHint: name.includes('get') } }))
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) return
  const result = method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'helpdesk', version: '1' } }
    : method === 'tools/list' ? { tools } : { content: [{ type: 'text', text: 'ran ' + params.name }] }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
})
`

// An app that lists what desk.json says as it starts, and does not start while that is null.
const DESK = HELPDESK.replace(/^const tools = .*$/m, `const names = JSON.parse(require('node:fs').readFileSync(__dirname + '/desk.json', 'utf8'))
if (!names) process.exit(1)
const tools = names.map((name) => ({ name, inputSchema: { type: 'object' } }))`)
// The bridge's clock runs ahead by what clock.txt says, so a list can be ten minutes old.
const CLOCK = `import { readFileSync } from 'node:fs'
const real = Date.now
Date.now = () => real() + Number(readFileSync(new URL('./clock.txt', import.meta.url), 'utf8'))
`
let ahead = 0
const later = (minutes: number) => writeFileSync(join(B.root, 'user-home', 'clock.txt'), String(ahead += minutes * 60_000))
const deskLists = (names: string[] | null) => writeFileSync(join(B.root, 'user-home', 'desk.json'), JSON.stringify(names))

const data = (...path: string[]) => join(B.root, 'data', ...path)
const read = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8') : '')
const rows = (file: string) => read(file).split('\n').filter(Boolean).map((l) => JSON.parse(l))

async function mcp(name: unknown, args = {}) {
  const r = await fetch(`${B.base}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })
  return ((await r.json()) as any).result
}
const connection = async (tool: unknown) => (await mcp('totem_call_connection', { server: 'helpdesk', tool, arguments: {} }))

/** A chat turn, and how the fake Claude was started for it. */
async function turn(threadId: string, text: string) {
  const r = await fetch(`${B.base}/api/chat`, { method: 'POST', headers, body: JSON.stringify({ provider: 'claude', threadId, text }) })
  assert.ok(r.ok, `POST /api/chat ${r.status}`)
  await r.text()
  const { argv, prompt, answers } = rows(B.seen).at(-1)
  const after = (flag: string) => argv.flatMap((a, i) => {
    if (a !== flag) return []
    const rest = argv.slice(i + 1)
    const end = rest.findIndex((x) => x.startsWith('--'))
    return end < 0 ? rest : rest.slice(0, end)
  })
  return { allowed: after('--allowedTools'), denied: after('--disallowedTools'), prompt, answers }
}

/** A turn whose agent asks to use `tool`, always allowed by the owner: how the row ends, and what the chat keeps. */
async function alwaysAllow(threadId: string, tool: string) {
  const r = await fetch(`${B.base}/api/chat`, { method: 'POST', headers, body: JSON.stringify({ provider: 'claude', threadId, text: `ask-to-use ${tool}` }) })
  let said = ''
  let decided = false
  for await (const chunk of r.body.pipeThrough(new TextDecoderStream())) {
    said += chunk
    const partId = /"approval":\{"id":"([^"]+)"/.exec(said)?.[1]
    if (!partId || decided) continue
    decided = true
    const yes = await fetch(`${B.base}/api/chat/approvals`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: B.cookie }, body: JSON.stringify({ threadId, partId, decision: 'acceptForSession' }) })
    assert.ok(yes.ok, `POST /api/chat/approvals ${yes.status} ${await yes.text()}`)
  }
  const thread = JSON.parse(read(data('threads', `${threadId}.json`)))
  const { status, decision, unsaved } = thread.messages.at(-1).parts.find((p) => p.type === 'approval')
  return { status, decision, unsaved, kept: (thread.allowedTools ?? []).map((rule: string) => rule.replace(PREFIX, '')) }
}

before(async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'totem-names-bridge-')))
  B.root = root
  shadowCheckout(root)
  const home = join(root, 'user-home')
  for (const dir of [home, data('skills', 'triage'), data('threads')]) mkdirSync(dir, { recursive: true })
  await createOwnerAuth({ file: data('auth.json'), bridgeSecret: SECRET }).init()
  B.seen = join(home, 'seen.jsonl')
  const cli = join(home, 'fake-claude.cjs')
  writeFileSync(cli, FAKE_CLAUDE)
  chmodSync(cli, 0o755)
  writeFileSync(join(home, 'helpdesk.cjs'), HELPDESK)
  writeFileSync(join(home, 'desk.cjs'), DESK)
  writeFileSync(join(home, 'clock.mjs'), CLOCK)
  later(0)
  deskLists(['desk_close'])
  const app = (file: string) => ({ transport: 'stdio', command: process.execPath, args: [join(home, file)], enabled: true })
  const json = (file: string, value: unknown) => writeFileSync(data(file), JSON.stringify(value))
  json('chat-settings.json', { titles: { off: true } })
  json('provider-config.json', { mcpMode: 'gateway', defaultProvider: 'claude', enabledProviders: ['claude'], instances: { claude: { driver: 'claude', config: { binaryPath: cli } } } })
  json('mcp-manifest.json', { version: 1, servers: { helpdesk: app('helpdesk.cjs'), desk: app('desk.cjs'), 'northwind-dashboard': app('helpdesk.cjs') } })
  // All of this was saved before the rename.
  json('claude-tools.json', { accounts: {}, disabled: { servers: [], tools: [PREFIX + 'lists__delete_list', PREFIX + 'helpdesk__helpdesk_close_ticket', PREFIX + 'desk__desk_wipe'] } })
  json('threads/saved.json', { id: 'saved', title: 'Saved', messages: [], createdAt: 1, updatedAt: 1, allowedTools: [PREFIX + 'tasks__create_task', PREFIX + 'helpdesk__helpdesk_get_ticket', PREFIX + 'helpdesk__gone', 'WebFetch'] })
  json('threads/desk.json', { id: 'desk', title: 'Desk', messages: [], createdAt: 1, updatedAt: 1, allowedTools: [PREFIX + 'desk__desk_close', PREFIX + 'helpdesk__helpdesk_get_ticket'] })
  json('jobs.json', { jobs: { 'desk-watch': { name: 'Desk watch', prompt: 'Read threads__list and helpdesk__helpdesk_get_ticket.', enabled: false, schedule: { type: 'daily', time: '09:00' } } } })
  json('threads/totem.json', { id: 'totem', title: 'Desk watch', totemId: 'desk-watch', messages: [], createdAt: 1, updatedAt: 1 })
  writeFileSync(data('skills', 'triage', 'SKILL.md'), '---\nname: Triage\ndescription: Sort it.\ncommand: /triage\n---\n\nUse tasks__get_tasks, then helpdesk__helpdesk_get_ticket.\n')
  Object.assign(B, await startBridge(root, { HOME: home, NODE_OPTIONS: `--import ${pathToFileURL(join(home, 'clock.mjs'))}`, BRIDGE_SECRET: SECRET, AGENT_CWD: root, FAKE_SEEN: B.seen, BROWSER_ENABLED: 'false', MCP_MANIFEST_FILE: data('mcp-manifest.json') }))
  const signedIn = await fetch(`${B.base}/api/auth/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: await setupToken(B.output), password: 'names-bridge-password' }) })
  B.cookie = signedIn.headers.get('set-cookie').split(';')[0]
}, { timeout: 60_000 })

after(async () => { await B.stop?.(); await removeTree(B.root) })

test('/mcp takes an old name as the current one: the same write, action log and usage row', async () => {
  const [was, now] = [await mcp('totem_create_list', { title: 'Old way' }), await mcp('totem_lists_create', { title: 'New way' })]
  assert.deepEqual([was.structuredContent.list.title, now.structuredContent.list.title], ['Old way', 'New way'])
  const listed = await mcp('totem_get_lists')
  assert.equal(listed.structuredContent.lists.length, 2)
  // Written after the reply, on purpose, so not there yet when it arrives, and in any order (#598).
  const usage = () => rows(data('assistant-usage.jsonl')).filter((r) => r.channel === 'mcp').map((r) => r.tool)
  await waitFor(() => usage().length >= 3, { timeoutMs: 10_000, what: 'three usage rows' })
  assert.deepEqual(usage().sort(), ['totem_lists_create', 'totem_lists_create', 'totem_lists_list'])
  assert.doesNotMatch(read(data('assistant-usage.jsonl')) + read(data('action-log.jsonl')), /totem_create_list|totem_get_lists/)
  assert.match((await mcp('totem_Create_list', { title: 'x' })).content[0].text, /^Unknown tool: totem_Create_list\./)
})

test('a connected app\'s tool runs, is logged and is counted as one under both its names', async () => {
  for (const tool of ['helpdesk_get_ticket', 'get_ticket', 'helpdesk__helpdesk_get_ticket', 'helpdesk__get_ticket']) {
    const { structuredContent: said } = await connection(tool)
    assert.deepEqual([said.tool, said.result.content[0].text], ['helpdesk__get_ticket', 'ran helpdesk_get_ticket'], tool)
  }
  for (const tool of [['get_ticket'], { toString: 1, valueOf: 1 }, 'close', 'Get_ticket']) {
    const said = await connection(tool)
    assert.ok(said.isError || said.structuredContent.ok === false, JSON.stringify(said))
  }

  const calls = rows(data('action-log.jsonl')).filter((r) => r.action === 'connection.call' && r.status === 'ok')
  assert.deepEqual([...new Set(calls.map((r) => r.target))], ['helpdesk__get_ticket'])
  const tools = await waitFor(async () => {
    const r = await fetch(`${B.base}/api/analytics/tools?days=7`, { headers })
    const counted = Object.fromEntries((await r.json() as any).tools.map((t) => [t.name, t.calls]))
    return counted['helpdesk__get_ticket'] >= 4 && counted
  }, { timeoutMs: 10_000, what: 'the four calls to be counted' })
  assert.equal(tools['helpdesk__get_ticket'], 4)
  assert.equal(Object.keys(tools).filter((n) => /ticket/.test(n)).length, 1)
})

test('what the owner saved under old names decides for a chat run, and stays as he saved it', async () => {
  const before = ['claude-tools.json', 'skills/triage/SKILL.md'].map((f) => read(data(f)))
  const run = await turn('saved', 'Please /triage this')
  assert.deepEqual(run.allowed.filter((r) => /tasks|helpdesk|WebFetch/.test(r)).sort(), ['WebFetch', `${PREFIX}helpdesk__get_ticket`, `${PREFIX}tasks__create`], 'a rule for a tool that is gone allows nothing')
  for (const name of ['lists__delete_list', 'lists__delete', 'helpdesk__helpdesk_close_ticket', 'helpdesk__close_ticket']) assert.ok(run.denied.includes(PREFIX + name), name)
  assert.ok(!run.denied.includes(`${PREFIX}helpdesk__get_ticket`))
  assert.match(run.prompt, /Use tasks__list, then helpdesk__get_ticket\./)
  assert.deepEqual(['claude-tools.json', 'skills/triage/SKILL.md'].map((f) => read(data(f))), before)
  assert.match((await turn('totem', 'What did you see?')).prompt, /Read chats__list and helpdesk__get_ticket\./, 'a totem\'s own prompt')
  assert.match(read(data('jobs.json')), /Read threads__list and helpdesk__helpdesk_get_ticket\./)
  assert.ok(JSON.parse(read(data('threads', 'saved.json'))).allowedTools.includes(PREFIX + 'tasks__create_task'))
})

test('a wait on a tool is judged the same under both names', async () => {
  const wait = (tool: string) => ({ name: 'wait_for', arguments: { kind: 'tool', label: tool, tool, everyMinutes: 60 } })
  const asked = ['helpdesk__helpdesk_get_ticket', 'helpdesk__get_ticket', 'helpdesk__helpdesk_close_ticket', 'helpdesk__close_ticket', 'tasks__get_tasks', 'tasks__list']
  const { answers } = await turn('waiting', asked.map((tool) => `agent-call ${JSON.stringify(wait(tool))} end`).join('\n'))
  const said = answers.map((a, i) => [!!a.result.isError, a.result.content[0].text.replaceAll(asked[i], 'TOOL')])
  assert.deepEqual(said.map(([refused]) => refused), [false, false, true, true, true, true], JSON.stringify(said))
  assert.equal(said[2][1], said[3][1])
  assert.equal(said[4][1], said[5][1])
})

test('a tool switched off and on again is on for a wait, whatever its server\'s id does to its name', async () => {
  const tool = 'northwind-dashboard__helpdesk_get_ticket'
  const flip = async (enabled: boolean) => assert.ok((await fetch(`${B.base}/api/claude-tools/toggle`, { method: 'POST', headers, body: JSON.stringify({ server: 'totem-gateway', tool, enabled }) })).ok)
  const refused = async () => (await turn('flipped', `agent-call ${JSON.stringify({ name: 'wait_for', arguments: { kind: 'tool', label: 'reply', tool, everyMinutes: 60 } })} end`)).answers[0].result.content[0].text.includes('switched off')
  const before = read(data('claude-tools.json'))
  await flip(false)
  assert.equal(await refused(), true)
  await flip(true)
  assert.equal(await refused(), false)
  assert.deepEqual(JSON.parse(read(data('claude-tools.json'))).disabled.tools.sort(), JSON.parse(before).disabled.tools.sort())
})

const deskRules = (rules: string[]) => rules.filter((rule) => rule.startsWith(`${PREFIX}desk__`)).map((rule) => rule.slice(PREFIX.length)).sort()

test('an app that was down when the connections were made has its saved rules back on the next turn', async () => {
  deskLists(null)
  await mcp('totem_list_connections', { refresh: true })
  later(11)
  assert.deepEqual(deskRules((await turn('desk', 'hello')).allowed), [])
  deskLists(['desk_close'])
  assert.deepEqual(deskRules((await turn('desk', 'hello')).allowed), [], 'not asked again on every turn')
  later(1)
  assert.deepEqual(deskRules((await turn('desk', 'hello')).allowed), ['desk__close'])
})

test('a rule and a switch follow a list that has changed since the connections were made', async () => {
  // Off before the rename, and beside it a tool that is really called `wipe`.
  deskLists(['desk_close', 'desk_wipe', 'wipe'])
  await mcp('totem_list_connections', { refresh: true })
  const wipes = async () => deskRules((await turn('desk', 'hello')).denied).filter((n) => /__(desk_)?wipe$/.test(n))
  assert.deepEqual(await wipes(), ['desk__desk_wipe'])
  // `wipe` goes, so the one he switched off is listed as `desk__wipe`; `close` comes.
  deskLists(['desk_close', 'desk_wipe', 'close'])
  later(11)
  assert.deepEqual(await wipes(), ['desk__desk_wipe', 'desk__wipe'])
  assert.deepEqual(deskRules((await turn('desk', 'hello')).allowed), ['desk__desk_close'], 'not `close`, which he never allowed')
})

test('"Always allow" is saved for the tool he was asked about, or not at all, and he is told', async () => {
  deskLists(['desk_close'])
  later(11)
  await mcp('totem_list_connections', { refresh: true })
  assert.deepEqual(await alwaysAllow('asks', 'desk__close'), { status: 'approved', decision: 'acceptForSession', unsaved: undefined, kept: ['desk__desk_close'] })
  // The bridge's list says `desk__close` is `desk_close`; the run's own has the new, harmless `close`.
  deskLists(['desk_close', 'close'])
  const told = { status: 'approved', decision: 'accept', unsaved: true, kept: [] }
  assert.deepEqual(await alwaysAllow('asks-again', 'desk__close'), told)
  assert.deepEqual(await alwaysAllow('asks-again', 'desk__gone'), told)
  assert.deepEqual(await alwaysAllow('asks-again', 'desk__close'), { status: 'approved', decision: 'acceptForSession', unsaved: undefined, kept: ['desk__close'] })
})

test('a name that is not text is an unknown tool wherever one is taken, answered and not printed', async () => {
  const odd: unknown[] = [{ toString: 1, valueOf: 1 }, { secret: 'zebra' }, ['totem_lists_list'], 7, null]
  for (const name of odd) {
    const result = await mcp(name)
    assert.equal(result?.isError, true)
    assert.match(result.content[0].text, /^Unknown tool\. Call tools\/list/)
    const r = await fetch(`${B.base}/api/voice/tool`, { method: 'POST', headers, body: JSON.stringify({ name, arguments: '{}' }) })
    assert.deepEqual([r.status, (await r.json() as any).ok], [200, false])
  }
  const { answers } = await turn('odd', odd.map((name) => `agent-call ${JSON.stringify({ name, arguments: {} })} end`).join('\n'))
  assert.equal(answers.length, odd.length)
  for (const a of answers) assert.deepEqual([a.result?.isError, /no such tool/.test(a.result?.content[0].text)], [true, true], JSON.stringify(a))
  assert.doesNotMatch(read(data('assistant-usage.jsonl')) + read(data('tool-usage.jsonl')), /zebra/)
})
