// Run with: node --test providers/usage-limit-fallback-bridge.test.ts
//
// When a request is run again on OpenCode, against a real bridge.ts with a fake CLI per
// provider. A good answer that talks about quotas or rate limits is kept and nothing runs
// twice. A run its own CLI reports as stopped by a usage limit is answered by OpenCode,
// unless it had already used a tool: then the request fails, so no action is done twice.

import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeTree, shadowCheckout, startBridge } from '../scripts/test-bridge.ts'

const SECRET = 'usage-limit-fallback-test-secret'
const ANSWER = 'Added "Raise the API quota". The rate limit is 429 requests a day, and your monthly limit resets Friday.'

// Speaks each CLI's own JSON. The limits are what the real ones print: Claude's from a run
// against an endpoint answering 429, Codex's from its session logs, Grok Build's as its
// code ends a failed run (the error on stderr, exit 1, no `result` event).
const FAKE_CLI = `#!/usr/bin/env node
const fs = require('node:fs')
const cli = require('node:path').basename(process.argv[1])
const args = process.argv.slice(2).join(' ')
const out = (...events) => { for (const e of events) fs.writeSync(1, JSON.stringify(e) + '\\n') }
const run = (input) => {
  const mode = /MODE=([a-z-]+)/.exec(args + input)?.[1]
  if (!mode) process.exit(0)
  fs.appendFileSync(process.env.FAKE_CLI_LOG, cli + '\\n')
  if (cli === 'opencode') return out({ type: 'text', part: { id: 'p1', text: 'Answered by the fallback.' } })
  const answer = ${JSON.stringify(ANSWER)}
  const limited = mode !== 'answer'
  const acted = mode === 'limit-after-tool'
  const broke = mode === 'other-failure' && 'The service is overloaded.'
  if (cli === 'claude') {
    if (acted) out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'mcp__totem-gateway__tasks__create', input: {} }] } })
    if (mode === 'session-limit') out({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your session limit · resets 3pm" })
    else if (mode === 'status-only') out({ type: 'result', subtype: 'success', is_error: true, api_error_status: 429, result: 'API Error: Request rejected' })
    else if (broke) out({ type: 'result', subtype: 'success', is_error: true, api_error_status: 529, result: broke })
    else if (limited) out({ type: 'result', subtype: 'success', is_error: true, api_error_status: 429, result: "API Error: Request rejected (429) · This request would exceed your account's rate limit. Please try again later." })
    else out({ type: 'result', subtype: 'success', is_error: false, result: answer })
    process.exit(limited ? 1 : 0)
  }
  if (cli === 'codex') {
    if (acted) out({ type: 'item.completed', item: { id: 'i1', type: 'mcp_tool_call', server: 'totem-gateway', tool: 'tasks__create', status: 'completed' } })
    if (limited) out({ type: 'item.completed', item: { id: 'i0', type: 'agent_message', text: "I'll look into it." } }, { type: 'turn.failed', error: { message: broke || 'You\\u2019ve hit your usage limit. Try again at 5:35 PM.' } })
    else out({ type: 'item.completed', item: { id: 'i2', type: 'agent_message', text: answer } }, { type: 'turn.completed' })
    return
  }
  if (cli === 'cursor-agent') {
    if (acted) out({ type: 'tool_call', subtype: 'started', call_id: 'c1', tool_call: { shellToolCall: { args: { command: 'true' } } } })
    if (!limited) return out({ type: 'result', subtype: 'success', is_error: false, result: answer })
    fs.writeSync(2, broke || "ActionRequiredError: You've hit your usage limit\\n")
    process.exit(1)
  }
  if (acted) out({ event: 'step_update', step_update: { step_type: 'tool', step_index: 1, state: 'DONE', tool_name: 'run_command' } })
  if (limited) out({ event: 'result', result: { status: 'ERROR', error: broke || 'RESOURCE_EXHAUSTED: You have exhausted your capacity on this model.' } })
  else out({ event: 'result', result: { status: 'SUCCESS', response: answer } })
}
// Codex and Antigravity take the prompt on stdin; their other commands (agy models) take none.
if (!/^exec |stream-json/.test(args) || cli === 'claude' || cli === 'cursor-agent') run('')
else {
  let input = ''
  process.stdin.on('data', (d) => { input += d }).on('end', () => run(input))
}
`

const CLIS = { claude: 'claude', codex: 'codex', cursor: 'cursor-agent', antigravity: 'agy' }
const B: Record<string, any> = {}

/** Asks one provider to add a task, and says which CLIs the request ran on. */
async function ask(provider: string, mode: string, path = '/api/todos/prompt') {
  const headers = { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' }
  const saved = await fetch(`${B.base}/api/providers/default`, { method: 'PUT', headers, body: JSON.stringify({ provider }) })
  assert.ok(saved.ok, await saved.text())
  writeFileSync(B.log, '')
  const r = await fetch(`${B.base}${path}`, { method: 'POST', headers, body: JSON.stringify({ [path === '/api/totems/build' ? 'description' : 'text']: `Raise the API quota. MODE=${mode}` }) })
  const body: any = await r.json()
  return { status: r.status, text: String(body.reply ?? body.error), ran: readFileSync(B.log, 'utf8').trim().split('\n') }
}

before(async () => {
  const root = B.root = realpathSync(mkdtempSync(join(tmpdir(), 'totem-usage-limit-')))
  shadowCheckout(root)
  const bin = join(root, 'user-home', 'bin')
  mkdirSync(join(root, 'data'))
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'package.json'), '{"type":"commonjs"}')
  for (const cli of [...Object.values(CLIS), 'opencode']) {
    writeFileSync(join(bin, cli), FAKE_CLI)
    chmodSync(join(bin, cli), 0o755)
  }
  B.log = join(root, 'user-home', 'runs.log')
  writeFileSync(join(root, 'data', 'auth.json'), '{}')
  writeFileSync(join(root, 'data', 'provider-config.json'), JSON.stringify({ defaultProvider: 'claude', enabledProviders: Object.keys(CLIS) }))
  B.starting = startBridge(root, {
    HOME: join(root, 'user-home'), PATH: `${bin}:${process.env.PATH}`, BRIDGE_SECRET: SECRET, AGENT_CWD: root, FAKE_CLI_LOG: B.log,
  })
  Object.assign(B, await B.starting)
})

after(async () => {
  await B.starting?.then((b: any) => b.stop(), () => {})
  if (B.root) await removeTree(B.root)
})

for (const [provider, cli] of Object.entries(CLIS)) {
  test(`${provider}: an answer that mentions quotas is kept, and the request runs once`, async () => {
    const r = await ask(provider, 'answer')
    assert.equal(r.text, ANSWER)
    assert.deepEqual(r.ran, [cli])
  })

  test(`${provider}: a run stopped by a usage limit is answered by OpenCode`, async () => {
    const r = await ask(provider, 'limit')
    assert.match(r.text, /hit its usage limit[\s\S]*Answered by the fallback\./)
    assert.deepEqual(r.ran, [cli, 'opencode'])
  })

  test(`${provider}: a run stopped by a limit after it used a tool is not run again`, async () => {
    const r = await ask(provider, 'limit-after-tool')
    assert.equal(r.status, 500)
    assert.match(r.text, /usage limit part-way/)
    assert.deepEqual(r.ran, [cli])
  })

  test(`${provider}: a run that failed for another reason is not run again`, async () => {
    const r = await ask(provider, 'other-failure')
    assert.match(r.text, /overloaded/)
    assert.deepEqual(r.ran, [cli])
  })
}

test('with OpenCode not installed, the limit itself is the error', async () => {
  const file = join(B.root, 'data', 'provider-config.json')
  const saved = readFileSync(file, 'utf8')
  writeFileSync(file, JSON.stringify({ ...JSON.parse(saved), instances: { opencode: { driver: 'opencode', config: { binaryPath: '/nonexistent/opencode' } } } }))
  try {
    const r = await ask('claude', 'limit')
    assert.equal(r.status, 500)
    assert.match(r.text, /rate limit/)
  } finally { writeFileSync(file, saved) }
})

test('claude: a limit is known by its status alone, or by its words alone', async () => {
  for (const mode of ['status-only', 'session-limit']) {
    assert.deepEqual((await ask('claude', mode)).ran, ['claude', 'opencode'], mode)
  }
})

test('a caller that forbids the fallback gets the limit as an error', async () => {
  const r = await ask('claude', 'limit', '/api/totems/build')
  assert.ok(r.status >= 400, r.text)
  assert.match(r.text, /rate limit/)
  assert.deepEqual(r.ran, ['claude'])
})
