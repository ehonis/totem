// Run with: node --test feed/curator-bridge.test.ts
//
// The Feed's Curator against a real bridge.ts (F4): a prompt from the box runs
// Claude Code with WebSearch and WebFetch alone (no MCP server, no shell, no
// writes, no hooks, no saved session, no account launch args, and the prompt as
// written with none of Totem's persona or tool rules); an install with no Claude
// account is refused with a 409 and runs nothing, Codex included, and the refresh
// comes back; and the 4am job runs on Claude even when the default AI is a Codex
// that is not installed, and records Claude (R2-F1). The CLIs are fakes that log
// their argv; nothing reaches the network.
//
// The bridge runs from a shadow checkout (a temp dir of symlinks to this repo with
// its own empty data/), on its own port, with no scheduler, and is stopped at the end.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeTree, shadowCheckout, startBridge } from '../scripts/test-bridge.ts'
import { openFeedDatabase } from './db.ts'
import { createFeedService } from './service.ts'
import { fakeFetch } from './testing.ts'
import { stockDeck } from './deck/testing.ts'

const SECRET = 'feed-curator-bridge-test-secret'

const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs')
const argv = process.argv.slice(2)
if (argv[0] === 'auth') { process.stdout.write(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' })); process.exit(0) }
const finish = (prompt) => {
  fs.appendFileSync(process.env.FAKE_CLI_LOG, JSON.stringify({ cli: 'claude', argv, prompt }) + '\\n')
  const text = JSON.stringify({ cards: [{ type: 'read', title: 'Found it', url: 'https://example.org/found', source: 'example.org', summary: 'Two lines.' }] })
  const out = (e) => process.stdout.write(JSON.stringify({ session_id: 's', ...e }) + '\\n')
  out({ type: 'system', subtype: 'init', model: 'claude-sonnet-5-5' })
  out({ type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-sonnet-5-5', content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 } } })
  out({ type: 'result', subtype: 'success', result: text, usage: { input_tokens: 1, output_tokens: 1 } })
  process.exit(0)
}
if (argv.includes('--input-format')) process.stdin.once('data', (d) => finish(String(d)))
else finish(argv[argv.length - 1] || '')
process.stdin.resume()
`
const FAKE_CODEX = `#!/usr/bin/env node
const fs = require('node:fs')
const argv = process.argv.slice(2)
if (argv[0] === 'login') { process.stdout.write('Logged in using ChatGPT'); process.exit(0) }
fs.appendFileSync(process.env.FAKE_CLI_LOG, JSON.stringify({ cli: 'codex', argv }) + '\\n')
process.stdout.write(JSON.stringify({ type: 'item.completed', item: { id: 'i', type: 'agent_message', text: '{"cards":[]}' } }) + '\\n')
process.exit(0)
`

const B: Record<string, any> = {}
const api = async (path, { method = 'GET', body }: { method?: string; body?: any } = {}) => {
  const r = await fetch(`${B.base}${path}`, { method, headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  const text = await r.text()
  return { status: r.status, json: (() => { try { return JSON.parse(text) } catch { return null } })(), text }
}
const runs = () => (existsSync(B.cliLog) ? readFileSync(B.cliLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
const setProviders = (cfg) => writeFileSync(join(B.root, 'data', 'provider-config.json'), JSON.stringify(cfg))
const BOTH = (B2) => ({
  claude: { driver: 'claude', config: { binaryPath: B2.fakeClaude, launchArgs: '--dangerously-skip-permissions' } },
  codex: { driver: 'codex', config: { binaryPath: B2.fakeCodex } },
})

before(async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'totem-feed-curator-')))
  shadowCheckout(root)
  B.root = root
  mkdirSync(join(root, 'data'))
  mkdirSync(join(root, 'user-home'))
  writeFileSync(join(root, 'data', 'auth.json'), '{}')
  B.fakeClaude = join(root, 'user-home', 'fake-claude.cjs')
  B.fakeCodex = join(root, 'user-home', 'fake-codex.cjs')
  writeFileSync(B.fakeClaude, FAKE_CLAUDE)
  writeFileSync(B.fakeCodex, FAKE_CODEX)
  chmodSync(B.fakeClaude, 0o755)
  chmodSync(B.fakeCodex, 0o755)
  B.cliLog = join(root, 'user-home', 'cli.log')
  setProviders({ defaultProvider: 'codex', enabledProviders: ['codex', 'claude'], instances: BOTH(B) })
  // Items for the Curator job to pick from, read from fixtures before the bridge
  // starts; that also marks every source as just read, so the bridge's own run
  // fetches nothing for half an hour (no test reaches the network).
  {
    const db = openFeedDatabase({ file: join(root, 'data', 'feed.db') })
    await createFeedService({ db, tz: 'America/New_York', fetchImpl: fakeFetch(() => Date.now()) as any }).ingest()
    stockDeck(db)
    db.close()
  }
  Object.assign(B, await startBridge(root, { HOME: join(root, 'user-home'), BRIDGE_SECRET: SECRET, AGENT_CWD: root, FAKE_CLI_LOG: B.cliLog }))
  assert.equal((await api('/api/feed/settings', { method: 'PUT', body: { enabled: true } })).status, 200)
})

after(async () => {
  await B.stop?.()
  if (B.root) await removeTree(B.root)
})

test('the Curator job runs on Claude when the default AI is a Codex that is not installed, and says so (R2-F1)', { timeout: 60_000 }, async () => {
  setProviders({
    defaultProvider: 'codex',
    enabledProviders: ['codex', 'claude'],
    instances: { ...BOTH(B), codex: { driver: 'codex', config: { binaryPath: join(B.root, 'user-home', 'no-such-codex') } } },
  })
  const before = runs().filter((c) => c.cli === 'claude' && c.argv[0] !== 'auth').length
  const r = await api('/api/jobs/run', { method: 'POST', body: { id: 'feed-curator' } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.run.status, 'ok', JSON.stringify(r.json.run))
  assert.equal(r.json.run.provider, 'claude', 'the record names the account that ran')
  const calls = runs().filter((c) => c.cli === 'claude' && c.argv[0] !== 'auth')
  assert.ok(calls.length > before, 'Claude ran')
  assert.equal(calls[calls.length - 1].argv[calls[calls.length - 1].argv.indexOf('--tools') + 1], '', 'picking runs with no tools')
  assert.equal(runs().filter((c) => c.cli === 'codex').length, 0, 'Codex never ran')
  assert.equal((await api('/api/feed')).json.editions.length, 1, 'today\'s edition was built')
  setProviders({ defaultProvider: 'codex', enabledProviders: ['codex', 'claude'], instances: BOTH(B) })
})

test('a prompt runs Claude Code with web search and fetch alone, even when the default account is Codex', { timeout: 60_000 }, async () => {
  const earlier = runs().length
  const r = await api('/api/feed/prompt', { method: 'POST', body: { text: 'what is new in compilers' } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.refreshes.used, 1)
  assert.equal(r.json.building, false)
  const calls = runs().slice(earlier).filter((c) => c.cli === 'claude' && c.argv[0] !== 'auth')
  assert.equal(calls.length, 1, 'one Claude run')
  assert.equal(runs().slice(earlier).filter((c) => c.cli === 'codex').length, 0, 'Codex never ran')
  const argv = calls[0].argv
  const after = (flag) => argv[argv.indexOf(flag) + 1]
  assert.equal(after('--tools'), 'WebSearch,WebFetch')
  assert.ok(argv.includes('--strict-mcp-config'), 'no MCP server')
  assert.ok(argv.includes('--no-session-persistence'))
  assert.equal(after('--settings'), '{"disableAllHooks":true}')
  assert.equal(after('--permission-mode'), 'default', 'never the account\'s own mode')
  assert.ok(!argv.includes('--mcp-config'), 'no browser or gateway config')
  assert.ok(!argv.includes('--dangerously-skip-permissions'), 'the account\'s launch args are not used')
  const allowed = argv.slice(argv.indexOf('--allowedTools') + 1, argv.indexOf('--allowedTools') + 3)
  assert.deepEqual(allowed, ['WebSearch', 'WebFetch'])
  for (const tool of ['Bash', 'Edit', 'Write']) assert.ok(argv.slice(argv.indexOf('--disallowedTools')).includes(tool), `${tool} denied`)
  // 'revise': the Curator's prompt as written, with no Totem persona, memory or tool rules.
  assert.match(calls[0].prompt, /^You are the Curator/)
  assert.doesNotMatch(calls[0].prompt, /MEMORY|INBOX|gateway/i)
})

test('with no Claude account the Curator is refused with a 409, nothing runs, and the refresh comes back', { timeout: 60_000 }, async () => {
  setProviders({ defaultProvider: 'codex', enabledProviders: ['codex'], instances: { codex: BOTH(B).codex } })
  const before = runs().length
  const usedBefore = (await api('/api/feed')).json.refreshes.used
  const r = await api('/api/feed/prompt', { method: 'POST', body: { text: 'gardening' } })
  assert.equal(r.status, 409, r.text)
  assert.equal(r.json.error.code, 'NO_CURATOR')
  assert.match(r.json.error.message, /Claude/)
  assert.equal(runs().length, before, 'no CLI ran, Codex included')
  assert.equal((await api('/api/feed')).json.refreshes.used, usedBefore, 'the refresh came back')
})
