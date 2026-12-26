// Run with: node --test feed/extras/bridge.test.ts
//
// The card extras and Weekly Wrapped against a real bridge.ts: their routes are
// reached, an explanation runs Claude Code with no tools and spends no refresh,
// saving to memory and as a task happen only on those calls, and a wrap with too little
// answers one line. The CLIs are fakes that log
// their argv; nothing reaches the network.
//
// The bridge runs from a shadow checkout (a temp dir of symlinks to this repo with
// its own empty data/), on its own port, with no scheduler, and is stopped at the end.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeTree, setupToken, shadowCheckout, startBridge } from '../../scripts/test-bridge.ts'
import { openFeedDatabase } from '../db.ts'
import { createFeedService } from '../service.ts'
import { fakeFetch } from '../testing.ts'
import { GAMES_READY } from '../deck/mix.ts'
import { stockDeck } from '../deck/testing.ts'

const SECRET = 'feed-extras-bridge-test-secret'

const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs')
const argv = process.argv.slice(2)
if (argv[0] === 'auth') { process.stdout.write(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' })); process.exit(0) }
const finish = (prompt) => {
  fs.appendFileSync(process.env.FAKE_CLI_LOG, JSON.stringify({ cli: 'claude', argv, prompt }) + '\\n')
  const text = /\\{"explain"/.test(prompt) ? JSON.stringify({ explain: 'A short paragraph for a busy reader.' }) : '{"cards":[]}'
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

const B: Record<string, any> = {}
const api = async (path, { method = 'GET', body, session = false }: { method?: string; body?: any; session?: boolean } = {}) => {
  const auth = session ? { cookie: B.cookie } : { authorization: `Bearer ${SECRET}` }
  const r = await fetch(`${B.base}${path}`, { method, headers: { ...auth, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  const text = await r.text()
  return { status: r.status, json: (() => { try { return JSON.parse(text) } catch { return null } })(), text }
}
const runs = () => (existsSync(B.cliLog) ? readFileSync(B.cliLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])

before(async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'totem-feed-extras-')))
  shadowCheckout(root)
  B.root = root
  mkdirSync(join(root, 'data'))
  mkdirSync(join(root, 'data', 'brain'))
  mkdirSync(join(root, 'user-home'))
  B.fakeClaude = join(root, 'user-home', 'fake-claude.cjs')
  writeFileSync(B.fakeClaude, FAKE_CLAUDE)
  chmodSync(B.fakeClaude, 0o755)
  B.cliLog = join(root, 'user-home', 'cli.log')
  writeFileSync(join(root, 'data', 'provider-config.json'), JSON.stringify({
    defaultProvider: 'claude', enabledProviders: ['claude'],
    instances: { claude: { driver: 'claude', config: { binaryPath: B.fakeClaude } } },
  }))
  // Items read from fixtures before the bridge starts, which also marks every source
  // as just read, so the bridge fetches nothing for half an hour.
  {
    const db = openFeedDatabase({ file: join(root, 'data', 'feed.db') })
    await createFeedService({ db, tz: 'America/New_York', fetchImpl: fakeFetch(() => Date.now()) as any }).ingest()
    stockDeck(db)
    db.close()
  }
  Object.assign(B, await startBridge(root, { HOME: join(root, 'user-home'), BRIDGE_SECRET: SECRET, AGENT_CWD: root, FAKE_CLI_LOG: B.cliLog, MEMORY_ROOT: join(root, 'data', 'brain') }))
  // The owner signs in, so the saves can be asked for as he asks for them.
  const token = await setupToken(B.output)
  const setup = await fetch(`${B.base}/api/auth/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, password: 'feed-extras-owner-password' }) })
  assert.equal(setup.status, 200, `owner setup: ${await setup.text()}\n${B.output()}`)
  B.cookie = setup.headers.get('set-cookie').split(';')[0]
})

after(async () => {
  await B.stop?.()
  if (B.root) await removeTree(B.root)
})

test('with the Feed off, neither extras nor wraps run', async () => {
  assert.equal((await api('/api/feed/wrapped')).json.week, null)
  const ask = await api('/api/feed/wrapped', { method: 'POST', body: { part: 'dev' } })
  assert.equal(ask.status, 409, ask.text)
  assert.equal(ask.json.error.code, 'FEED_OFF')
  assert.equal((await api('/api/feed/cards/nope/explain', { method: 'POST' })).status, 409)
})

test('explain runs Claude with no tools and spends nothing; saves happen only when asked', { timeout: 60_000 }, async () => {
  assert.equal((await api('/api/feed/settings', { method: 'PUT', body: { enabled: true } })).status, 200)
  assert.equal((await api('/api/feed/edition/open', { method: 'POST' })).status, 200)
  const feed = (await api('/api/feed')).json
  const before = JSON.stringify(feed.refreshes)
  const editions = feed.editions.length
  const card = feed.editions[0].cards.find((c) => c.extras?.offers?.explain)
  assert.ok(card, 'a card offers an explanation')
  assert.equal(card.extras.saved.memory, false)
  assert.equal(existsSync(join(B.root, 'data', 'brain', 'feed', 'saved.md')), false, 'nothing saved before he asks')

  const r = await api(`/api/feed/cards/${card.id}/explain`, { method: 'POST' })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.explain, 'A short paragraph for a busy reader.')
  const call = runs().filter((c) => c.cli === 'claude' && c.argv[0] !== 'auth').at(-1)
  assert.equal(call.argv[call.argv.indexOf('--tools') + 1], '', 'an explanation runs with no tools')
  const after = (await api('/api/feed')).json
  assert.equal(JSON.stringify(after.refreshes), before, 'no refresh spent')
  assert.equal(after.editions.length, editions, 'no edition made')

  // The bearer alone cannot save as the owner (an approval route, low risk).
  for (const kind of ['memory', 'task']) {
    const refused = await api(`/api/feed/cards/${card.id}/${kind}`, { method: 'POST' })
    assert.equal(refused.status, 403, refused.text)
    assert.equal(refused.json.error?.code || refused.json.code, 'APPROVAL_NEEDS_OWNER', refused.text)
  }
  assert.equal(existsSync(join(B.root, 'data', 'brain', 'feed', 'saved.md')), false, 'the refused save wrote nothing')
  assert.equal((await api('/api/feed/wrapped/suggestions/nope/apply', { method: 'POST' })).status, 403)

  const saved = await api(`/api/feed/cards/${card.id}/memory`, { method: 'POST', session: true })
  assert.equal(saved.status, 200, saved.text)
  assert.match(readFileSync(join(B.root, 'data', 'brain', 'feed', 'saved.md'), 'utf8'), new RegExp(card.title.slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  const task = await api(`/api/feed/cards/${card.id}/task`, { method: 'POST', session: true })
  assert.equal(task.status, 200, task.text)
  const todos = (await api('/api/todos/board')).json
  assert.ok(JSON.stringify(todos).includes(task.json.taskId), 'the task exists')
})

test('the day\'s deck is dealt by the real bridge: full, opening on a fact, with games as the constant says', async () => {
  const feed = (await api('/api/feed')).json
  const cards = feed.editions[0].cards
  assert.equal(cards.length, 12)
  assert.equal(cards[0].type, 'fact')
  assert.equal(feed.deck.mix, 'balanced')
  const game = cards.find((c) => ['quiz', 'duel', 'spot'].includes(c.type))
  assert.equal(Boolean(game), GAMES_READY)
  if (game) {
    assert.equal(game.data.result, null)
    assert.equal(game.data.source.url, null)
    assert.equal((await api(`/api/feed/cards/${game.id}/memory`, { method: 'POST', session: true })).status, 409, 'nothing is saved before it is answered')
    const r = await api(`/api/feed/cards/${game.id}/answer`, { method: 'POST', body: { choice: 0 } })
    assert.equal(r.status, 200, r.text)
    assert.ok(r.json.card.data.result.why)
    assert.match(r.json.card.data.source.url, /^https:\/\/en\.wikipedia\.org\//)
    assert.equal(r.json.deck.games.played, 1)
  }
  const notAGame = await api(`/api/feed/cards/${cards[0].id}/answer`, { method: 'POST', body: { choice: 0 } })
  assert.equal(notAGame.json.error.code, 'NOT_A_GAME', 'the answer route is there')
  assert.equal((await api('/api/feed/place', { method: 'PUT', body: { cardId: cards[4].id } })).json.place, cards[4].id)
  assert.equal((await api('/api/feed')).json.deck.place, cards[4].id)
  assert.equal((await api('/api/feed/settings', { method: 'PUT', body: { mix: 'fun' } })).json.mix, 'fun')
  // A word typed on the kept shelf reaches the search through the bridge.
  const fact = cards.find((c) => c.type === 'fact')
  assert.equal((await api(`/api/feed/cards/${fact.id}/signal`, { method: 'POST', body: { kind: 'like' } })).status, 200)
  assert.equal((await api('/api/feed/kept')).json.total, 1)
  assert.equal((await api('/api/feed/kept?q=zzzz')).json.total, 0)
})

test('saving several cards at once keeps every one in the note', async () => {
  const cards = (await api('/api/feed')).json.editions[0].cards.filter((c) => c.extras && !c.extras.saved.memory && c.title && !('result' in c.data)).slice(0, 4)
  assert.ok(cards.length >= 3, 'enough cards to save at once')
  const answers = await Promise.all(cards.map((c) => api(`/api/feed/cards/${c.id}/memory`, { method: 'POST', session: true })))
  for (const a of answers) assert.equal(a.status, 200, a.text)
  const note = readFileSync(join(B.root, 'data', 'brain', 'feed', 'saved.md'), 'utf8')
  for (const c of cards) assert.ok(note.includes(c.title.slice(0, 30)), `${c.title} is in the note`)
})

test('a wrap with too little answers one line', async () => {
  const r = await api('/api/feed/wrapped', { method: 'POST', body: { part: 'fitness' } })
  assert.equal(r.status, 200, r.text)
  assert.match(r.json.refused, /^Not enough fitness this week/)
  assert.equal(r.json.refused.includes('\n'), false)
  const bad = await api('/api/feed/wrapped', { method: 'POST', body: { part: 'krakatoa' } })
  assert.equal(bad.status, 400)
})

test('a life wrap reads the week\'s tasks done, and names no goal', async () => {
  assert.equal((await api('/api/feed/settings', { method: 'PUT', body: { enabled: true } })).status, 200)
  for (let i = 0; i < 5; i += 1) {
    const made = await api('/api/todos/board', { method: 'POST', body: { title: `Wrap test task ${i}` } })
    assert.equal(made.status, 200, made.text)
    assert.equal((await api(`/api/todos/${made.json.todo.id}/move`, { method: 'POST', body: { status: 'done' } })).status, 200)
  }
  const r = await api('/api/feed/wrapped', { method: 'POST', body: { part: 'life' } })
  assert.equal(r.status, 200, r.text)
  assert.ok(r.json.wrap, r.text)
  assert.match(JSON.stringify(r.json.wrap.slides), /tasks/)
  assert.doesNotMatch(JSON.stringify(r.json.wrap), /goal/i)
})
