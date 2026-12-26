// Run with: node --test http/retired-bridge.test.ts
//
// Goals, Journal and Recs are gone from the server (#555), and what they stored is not.
// A real bridge starts on an install that used all three: a task database with goals
// and recommendations, journal entries, their jobs and their skills. Nothing agents
// see names a removed tool, calling one says it is gone, an older iPhone app's calls
// are answered, and every row and file is as it was, exports and restores included.
//
// The bridge runs from a shadow checkout (symlinks to this repo with its own data/),
// on its own port, with no scheduler, and is stopped at the end.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bridgePort, untilListening } from '../scripts/test-bridge.ts'
import { closeTodoDatabase, exportTodoDatabase, openTodoDatabase, restoreTodoDatabase } from '../todos/db.ts'
import { openFeedDatabase } from '../feed/db.ts'

const REPO = dirname(dirname(fileURLToPath(import.meta.url)))
const SECRET = 'retired-bridge-test-secret'
const AT = '2026-11-20T12:00:00.000Z'
const OLD_TABLES = ['goals', 'goal_metrics', 'goal_links', 'recs']
/** A removed tool, under any name an agent could have known it by. */
const REMOVED = /\b(?:goals__|recs__|totem_recs_|totem_[a-z]+(?:_[a-z]+)?_goals?\b|totem_goal_review|totem_(?:add|log|delete)_goal_)/

const B: Record<string, any> = {}
const rows = (db) => Object.fromEntries([...OLD_TABLES, 'todos'].map((t) => [t, db.prepare(`SELECT * FROM ${t} ORDER BY id`).all().map((r) => ({ ...r }))]))
const readRows = (file) => { const db = openTodoDatabase({ file }); try { return rows(db) } finally { closeTodoDatabase(db) } }
const oldFiles = () => Object.fromEntries(B.files.map((f) => [f, readFileSync(join(B.data, f), 'utf8')]))

function seed(file) {
  const db = openTodoDatabase({ file, now: () => AT })
  db.exec(`
    INSERT INTO todos (id, title, area, status, created_at, updated_at) VALUES ('t-1', 'Book the ride', 'Personal', 'todo', '${AT}', '${AT}');
    INSERT INTO goals (id, title, period_type, period_start, period_end, created_at, updated_at) VALUES ('g-1', 'Ride 100 km', 'week', '2026-11-16', '2026-11-22', '${AT}', '${AT}');
    INSERT INTO goals (id, parent_id, title, created_at, updated_at) VALUES ('g-2', 'g-1', 'Fix the bike', '${AT}', '${AT}');
    INSERT INTO goal_metrics (id, goal_id, label, target_value, current_value, created_at, updated_at) VALUES ('gm-1', 'g-1', 'km', 100, 40, '${AT}', '${AT}');
    INSERT INTO goal_links (id, goal_id, kind, todo_id, label, created_at) VALUES ('gl-1', 'g-1', 'todo', 't-1', 'Ride', '${AT}');
    INSERT INTO recs (id, title, source, created_at, updated_at, decision) VALUES ('r-1', 'Try the other router', 'chat:abc', '${AT}', '${AT}', 'pending');
    INSERT INTO recs (id, title, source, created_at, updated_at, decision, decided_at) VALUES ('r-2', 'Pick one task', 'feed:wrapped', '${AT}', '${AT}', 'declined', '${AT}');
  `)
  closeTodoDatabase(db)
}

before(async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'totem-retired-')))
  for (const entry of readdirSync(REPO)) {
    if (entry === 'data' || entry === '.env' || entry === '.git' || entry === 'AGENTS.local.md') continue
    symlinkSync(join(REPO, entry), join(root, entry))
  }
  B.root = root
  B.data = join(root, 'data')
  for (const dir of ['brain', 'journal', 'skills/goals-review', 'skills/voice-journal-ingest']) mkdirSync(join(B.data, dir), { recursive: true })
  mkdirSync(join(root, 'user-home'))
  B.db = join(B.data, 'todos.db')
  seed(B.db)
  B.before = readRows(B.db)
  const old = {
    'journal/entry-1.json': JSON.stringify({ id: 'entry-1', title: 'Recap', transcript: { text: 'a quiet day' } }),
    'journal/settings.json': JSON.stringify({ vocabulary: 'Totem' }),
    'journal-ingest-state.json': JSON.stringify({ seen: ['a'] }),
    'skills/goals-review/SKILL.md': '---\nname: goals-review\ndescription: mine\n---\nMy own words.\n',
    'skills/voice-journal-ingest/SKILL.md': '---\nname: voice-journal-ingest\ndescription: mine\n---\nMy own words.\n',
  }
  for (const [f, text] of Object.entries(old)) writeFileSync(join(B.data, f), text)
  B.files = Object.keys(old)
  B.filesBefore = oldFiles()
  writeFileSync(join(B.data, 'jobs.json'), JSON.stringify({ jobs: Object.fromEntries(['goals-review', 'journal-ingest'].map((id) => [id, { name: id, runner: id, enabled: true, schedule: { type: 'daily', time: '07:00' } }])) }))
  {
    // A wrap from before the change, one of its suggestions already declined as a recommendation.
    const feed = openFeedDatabase({ file: join(B.data, 'feed.db') })
    feed.prepare("INSERT INTO wraps (id, kind, week_key, data, created_at) VALUES ('w1', 'week', '2026-11-16', '{}', ?)").run(Date.parse(AT))
    const add = feed.prepare("INSERT INTO wrap_suggestions (id, wrap_id, rec_id, effect, payload) VALUES (?, 'w1', ?, 'task', ?)")
    add.run('s1', 'r-1', JSON.stringify({ title: 'Try the other router', description: 'From Weekly Wrapped' }))
    add.run('s2', 'r-2', JSON.stringify({ title: 'Pick one task', description: 'From Weekly Wrapped' }))
    feed.close()
  }
  for (;;) {
    const port = await bridgePort()
    let output = ''
    const child = spawn(process.execPath, ['--preserve-symlinks', '--preserve-symlinks-main', join(root, 'bridge.ts')], {
      cwd: root,
      env: { PATH: process.env.PATH, HOME: join(root, 'user-home'), BRIDGE_PORT: String(port), BRIDGE_SECRET: SECRET, BRIDGE_NO_SCHEDULER: '1', AGENT_CWD: root, MEMORY_ROOT: join(B.data, 'brain') },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout.on('data', (d) => { output += d })
    child.stderr.on('data', (d) => { output += d })
    B.output = () => output
    B.stop = () => new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve()
      child.once('exit', () => resolve())
      child.kill('SIGTERM')
      setTimeout(() => child.kill('SIGKILL'), 5000).unref()
    })
    if (await untilListening(child, port, () => output) === 'up') { B.base = `http://127.0.0.1:${port}`; B.port = port; break }
  }
  for (const end = Date.now() + 30_000; !/setup\?token=/.test(B.output()) && Date.now() < end;) await new Promise((r) => setTimeout(r, 50))
  const token = B.output().match(/setup\?token=([A-Za-z0-9_-]+)/)?.[1]
  const setup = await fetch(`${B.base}/api/auth/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, password: 'retired-bridge-owner-password' }) })
  assert.equal(setup.status, 200, `owner setup: ${await setup.text()}\n${B.output()}`)
  B.cookie = setup.headers.get('set-cookie').split(';')[0]
})

after(async () => {
  await B.stop?.()
  if (B.root) rmSync(B.root, { recursive: true, force: true })
})

async function api(path, { method = 'GET', body, session = true }: { method?: string; body?: any; session?: boolean } = {}) {
  const auth = session ? { cookie: B.cookie } : { authorization: `Bearer ${SECRET}` }
  const r = await fetch(`${B.base}${path}`, { method, headers: { ...auth, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await r.text()
  return { status: r.status, text, json: (() => { try { return JSON.parse(text) } catch { return null } })() }
}

let rpc = 1
async function mcp(method, params = {}) {
  const r = await fetch(`${B.base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${SECRET}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: rpc++, method, params }),
  })
  const raw = await r.text()
  return JSON.parse(raw.trim().startsWith('{') ? raw : raw.match(/data: (.*)/)[1])
}

test('/mcp lists and mentions no removed tool, and calling one says it is gone', async () => {
  const init = await mcp('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
  assert.ok(init.result.instructions.length > 200)
  assert.doesNotMatch(init.result.instructions, REMOVED)
  const { tools } = (await mcp('tools/list')).result
  assert.ok(tools.some((t) => t.name === 'totem_tasks_create'))
  assert.doesNotMatch(JSON.stringify(tools), REMOVED)
  assert.deepEqual(tools.filter((t) => /goal|recs|journal/.test(t.name)).map((t) => t.name), [])
  for (const name of ['totem_get_goals', 'totem_complete_goal', 'totem_recs_record']) {
    const { result } = await mcp('tools/call', { name, arguments: {} })
    assert.equal(result.isError, true, name)
    assert.match(result.content[0].text, new RegExp(`${name} is gone`), name)
  }
})

test('the gateway lists and mentions no removed tool, and calling one says it is gone', async () => {
  const { Gateway } = await import('../mcp-gateway.ts')
  const saved = { port: process.env.BRIDGE_PORT, secret: process.env.BRIDGE_SECRET, db: process.env.TODO_DATABASE_FILE }
  Object.assign(process.env, { BRIDGE_PORT: String(B.port), BRIDGE_SECRET: SECRET, TODO_DATABASE_FILE: join(B.root, 'gateway-todos.db') })
  const gateway = new Gateway({})
  try {
    await gateway.connectAll()
    assert.ok(gateway.tools.some((t) => t.name.startsWith('search__')), 'the bridge slices are connected')
    assert.deepEqual(gateway.tools.filter((t) => /^(goals|recs|journal)__/.test(t.name)).map((t) => t.name), [])
    assert.doesNotMatch(JSON.stringify(gateway.tools), REMOVED)
    await assert.rejects(gateway.callTool('goals__complete_goal', { id: 'g-1' }), /goals__complete_goal is gone/)
    await assert.rejects(gateway.callTool('recs__record', { title: 'x' }), /recs__record is gone/)
  } finally {
    gateway.closeAll()
    for (const [key, value] of [['BRIDGE_PORT', saved.port], ['BRIDGE_SECRET', saved.secret], ['TODO_DATABASE_FILE', saved.db]]) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('no prompt, tool text or shipped skill names a removed tool', () => {
  const files = ['bridge.ts', 'mcp-gateway.ts', 'home/voice/lane.ts', 'home/voice/tools.ts', 'home/voice/connectors.ts',
    ...execFileSync('find', ['skills/seeds', 'examples', '-name', '*.md'], { cwd: REPO, encoding: 'utf8' }).split('\n').filter(Boolean)]
  for (const file of files) {
    // The version notes above each server's version say what past ones had.
    const text = readFileSync(join(REPO, file), 'utf8').split('\n').filter((line) => !/^\s*(?:\/\/|\*)/.test(line)).join('\n')
    assert.doesNotMatch(text, REMOVED, file)
  }
})

test('their jobs and skills are gone from the lists; the owner\'s edited skill files stay', async () => {
  const jobs = await api('/api/jobs')
  assert.deepEqual((jobs.json.jobs || jobs.json).map((j) => j.id).filter((id) => /goal|journal/.test(id)), [])
  const skills = await api('/api/skills')
  assert.equal(skills.status, 200)
  assert.ok(skills.text.includes('daily-brief'))
  assert.doesNotMatch(skills.text, /goals-review|journal-ingest/)
  assert.deepEqual(oldFiles(), B.filesBefore)
})

test('search finds no goal or journal entry, and an older app asking for only those gets none', async () => {
  const all = await api('/api/search?q=ride')
  assert.equal(all.status, 200, all.text)
  assert.ok(all.json.results.some((r) => r.kind === 'task'))
  assert.deepEqual(all.json.results.filter((r) => ['goal', 'journal'].includes(r.kind)), [])
  const old = await api('/api/search?q=ride&kinds=goal,journal')
  assert.equal(old.status, 200, old.text)
  assert.deepEqual(old.json.results.filter((r) => ['goal', 'journal'].includes(r.kind)), [])
})

test('an older app\'s calls: empty reads, clear refusals, and nothing written', async () => {
  assert.deepEqual((await api('/api/goals?period=this_week')).json.goals, [])
  assert.deepEqual((await api('/api/recs/ledger')).json.open, [])
  assert.deepEqual((await api('/api/journal')).json.entries, [])
  for (const [method, path] of [['POST', '/api/goals'], ['PATCH', '/api/goals/g-1'], ['DELETE', '/api/goals/g-1'], ['POST', '/api/recs'], ['POST', '/api/recs/r-1/outcome'], ['POST', '/api/journal/entries']]) {
    const r = await api(path, { method, body: { title: 'x' } })
    assert.deepEqual([r.status, r.json?.error?.code], [410, 'GONE'], `${method} ${path}: ${r.text}`)
  }
  // Behind the sign-in, like the routes they stand in for.
  assert.equal((await fetch(`${B.base}/api/goals`)).status, 401)
})

test('an older app\'s decision on a Wrapped suggestion needs the owner, then makes its task once', async () => {
  assert.equal((await api('/api/feed/settings', { method: 'PUT', body: { enabled: true } })).status, 200)
  const tasks = async () => (await api('/api/todos/board')).text.split('Try the other router').length - 1
  const bearer = await api('/api/recs/r-1/decision', { method: 'POST', body: { decision: 'accepted' }, session: false })
  assert.deepEqual([bearer.status, bearer.json.error.code], [403, 'APPROVAL_NEEDS_OWNER'])
  assert.equal(await tasks(), 0)
  const yes = await api('/api/recs/r-1/decision', { method: 'POST', body: { decision: 'accepted' } })
  assert.equal(yes.status, 200, yes.text)
  // The older app then calls Wrapped's own route, as it always did.
  assert.equal((await api('/api/feed/wrapped/suggestions/s1/apply', { method: 'POST', body: {} })).status, 200)
  assert.equal(await tasks(), 1)
  // Declined as a recommendation before the update: still declined.
  const no = await api('/api/feed/wrapped/suggestions/s2/apply', { method: 'POST', body: {} })
  assert.deepEqual([no.status, no.json.error.code], [409, 'SUGGESTION_DECLINED'])
  assert.equal((await api('/api/recs/r-2/decision', { method: 'POST', body: { decision: 'accepted' } })).status, 409)
})

test('after all that every old row and file is as it was, and export and restore carry them', async () => {
  await B.stop()
  const now = readRows(B.db)
  for (const table of OLD_TABLES) assert.deepEqual(now[table], B.before[table], table)
  assert.deepEqual(OLD_TABLES.map((t) => now[t].length), [2, 1, 1, 2])
  assert.deepEqual(oldFiles(), B.filesBefore)

  const source = join(B.root, 'export.json')
  const db = openTodoDatabase({ file: B.db })
  try { exportTodoDatabase({ db, destination: source }) } finally { closeTodoDatabase(db) }
  const destination = join(B.root, 'restored.db')
  restoreTodoDatabase({ source, destination })
  assert.deepEqual(readRows(destination), now)
})
