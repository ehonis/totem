import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createDayEdit, dayChanges } from '../web/src/habits/dayEdit.ts'
import { bridgePort, FAST_SQLITE, removeTree, untilListening } from '../scripts/test-bridge.ts'
import fixture from './testing/totem.json' with { type: 'json' }

const repo = dirname(import.meta.dirname)
const root = realpathSync(mkdtempSync(join(tmpdir(), 'totem-practice-')))
const file = join(root, 'data', 'habits.json')
const path = '/api/habits/spanish/practice'
const token = 'test-practice-only'
const owner = 'test-owner-only'
const date = '2024-02-29'
const practice = { date, minutes: 5, sessionId: 'test-lesson' }
const spanish = { id: 'spanish', name: 'Spanish', metric: { label: 'Practice', unit: 'min' } }
const note = 'x'.repeat(500)
const entry = { count: 2, value: 22, note, parts: { listening: 12 }, stats: { books: 1 }, extra: 'keep' }
const seed = () => ({
  habits: [spanish, { id: 'read', name: 'Read' }],
  entries: { [date]: { spanish: entry, read: { count: 1, note: 'a book' } } },
  checkin: { lastShown: date }, extra: { keep: true },
})
const save = (state) => writeFileSync(file, JSON.stringify(state))
const disk = () => JSON.parse(readFileSync(file, 'utf8'))
let child: ChildProcess
let base: string

async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const exit = once(child, 'exit')
  child.kill('SIGKILL')
  await exit
}

async function start(credential = token) {
  await stop()
  for (let attempt = 0; attempt < 3; attempt++) {
    const port = Number(process.env.TEST_PRACTICE_PORT) || await bridgePort()
    base = `http://127.0.0.1:${port}`
    let output = ''
    child = spawn(process.execPath, [
      ...FAST_SQLITE, '--preserve-symlinks', '--preserve-symlinks-main', '--import', './habits/testing/practice-bridge.ts', 'bridge.ts',
    ], {
      cwd: root,
      env: {
        HOME: join(root, 'user-home'), PATH: join(root, 'user-home'), AGENT_CWD: root,
        BRIDGE_NO_SCHEDULER: '1', BRIDGE_PORT: String(port), BRIDGE_SECRET: owner,
        HABITS_FILE: file, SPANISH_PRACTICE_TOKEN: credential, TZ: 'UTC', MORNING_BRIEFING_TZ: 'Pacific/Honolulu',
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    })
    child.stdout.on('data', (data) => { output += data })
    child.stderr.on('data', (data) => { output += data })
    if (await untilListening(child, port, () => output) === 'up') return
  }
  throw new Error('Practice bridge could not bind a test port')
}

before(async () => {
  for (const name of readdirSync(repo)) {
    if (/^(\.|data\b|secrets\b|AGENTS\.local)/.test(name)) continue
    if (name === 'bridge.ts') {
      // Inspect the running bridge's actual prompt and secret consumers over
      // a test-only IPC channel. Only booleans leave the credential checks.
      const bridge = readFileSync(join(repo, name), 'utf8')
      writeFileSync(join(root, name), bridge + `
        import { appendFileSync } from 'node:fs'
        for (const cli of ['codex', 'opencode']) cliPresenceCache.set(cli, { at: Date.now(), present: true })
        BACKENDS.opencode = async prompt => {
          if (prompt.includes('HABIT_EDITS_')) throw new Error('Marker leaked into fallback')
          return 'Synthetic fallback'
        }
        const effect = data => appendFileSync('effects', JSON.stringify(data) + '\\n')
        recordActivity = (kind, { label }) => effect({ kind, label })
        habitShareRoutes.ownerLogged = async changes => {
          for (const { habit, day, before, after } of changes) effect({ id: habit.id, day, before, after })
        }
        const record = actionLog.record
        actionLog.record = entry => {
          if (entry.action === 'habit.practice') appendFileSync('practice-audit', JSON.stringify(entry) + '\\n')
          return record(entry)
        }
        process.on('message', async message => {
          if (message.probe) {
            try {
              const reply = await runAgent('Probe', message.channel, message.options)
              process.send({ reply })
            } catch (error) { process.send({ error: error.message }) }
            return
          }
          process.send({
            rules: HABIT_RULES, mcp: MCP_MODE,
            redacted: redact(practiceToken) === '[redacted SPANISH_PRACTICE_TOKEN]',
            scanned: (await changeFlowOptions.secrets()).some(s => s.value === practiceToken),
            inherited: 'SPANISH_PRACTICE_TOKEN' in process.env ||
              'SPANISH_PRACTICE_TOKEN' in instanceEnvironment(instanceFor('codex')),
          })
        })
      `)
      continue
    }
    symlinkSync(join(repo, name), join(root, name))
  }
  mkdirSync(join(root, 'data'))
  mkdirSync(join(root, 'user-home'))
  const offline = readFileSync(join(repo, 'habits/testing/offline-codex.ts'), 'utf8')
  writeFileSync(join(root, 'user-home', 'codex'), `#!${process.execPath}\n${offline}`, { mode: 0o700 })
  writeFileSync(join(root, 'data', 'auth.json'), '{}')
  save(seed())
  await start()
})
after(async () => {
  await stop()
  await removeTree(root)
})

async function call(body: unknown, credential = token, route = path, method = 'POST') {
  const response = await fetch(base + route, {
    method, redirect: 'error',
    headers: { authorization: credential ? `Bearer ${credential}` : '', 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() as any }
}
const log = (fields) => call({ id: 'spanish', date, ...fields }, owner, '/api/habits/log')
function effects() {
  const file = join(root, 'effects')
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
}
function audits() {
  const audit = join(root, 'practice-audit')
  if (!existsSync(audit)) return []
  return readFileSync(audit, 'utf8').trim().split('\n').map(line => JSON.parse(line))
}

async function agentEdit(action: string, body: object, env = { BRIDGE_SECRET: owner, BRIDGE_PORT: new URL(base).port }) {
  const cli = spawn(process.execPath, ['--preserve-symlinks-main', 'habits/cli.ts', action], {
    cwd: root, env: { HOME: join(root, 'user-home'), ...env },
    stdio: ['pipe', 'ignore', 'pipe'],
  })
  let errors = ''
  cli.stderr.on('data', (data) => { errors += data })
  cli.stdin.end(JSON.stringify(body))
  const [code] = await once(cli, 'close')
  assert.equal(code, 0, errors)
}

test('the CLI resolves each inherited setting independently of the fixture file', async () => {
  save(seed())
  const settings = join(root, '.env')
  const fields = { id: 'read', date, delta: 1 }
  try {
    writeFileSync(settings, `BRIDGE_SECRET=${owner}\nBRIDGE_PORT=23115\n`)
    await agentEdit('log', fields, { BRIDGE_SECRET: '', BRIDGE_PORT: new URL(base).port })
    writeFileSync(settings, `BRIDGE_SECRET=wrong\nBRIDGE_PORT=${new URL(base).port}\n`)
    await agentEdit('log', fields, { BRIDGE_SECRET: owner, BRIDGE_PORT: '' })
  } finally { rmSync(settings) }
  assert.equal(disk().entries[date].read.count, 3)
})

const agentInput = (edits, incomplete = false) => writeFileSync(join(root, 'agent-input.json'), JSON.stringify({ edits, incomplete }))
const phone = () => call({ text: 'Add Walk and log my day' }, owner, '/ask')
test('a socket-denied shortcut submits day and definition edits across a practice delivery', async () => {
  save(seed())
  const input = { ...practice, sessionId: 'offline' }
  agentInput([
    { action: 'create', name: 'Walk' }, { action: 'update', id: 'walk', target: 2 },
    { action: 'log', id: 'spanish', date, delta: 1, note: 'outside' },
  ])
  const hold = join(root, 'hold-agent')
  const ready = join(root, 'agent-ready')
  rmSync(ready, { force: true })
  writeFileSync(hold, '')
  const ask = phone()
  try {
    for (let i = 0; i < 300 && !existsSync(ready); i++) await delay(10)
    assert.ok(existsSync(ready), 'the offline child read the prompt')
    assert.equal((await call(input)).body.status, 'recorded')
  } finally { rmSync(hold) }
  const answer = await ask
  assert.equal(answer.status, 200, JSON.stringify(answer.body))
  assert.match(answer.body.reply, /Saved habit changes for .*spanish/)
  assert.doesNotMatch(answer.body.reply, /HABIT_EDITS/)
  await start()
  assert.equal((await call(input)).body.status, 'already_recorded')
  assert.equal(disk().habits.find(h => h.id === 'walk').target, 2)
  const day = disk().entries[date].spanish
  assert.equal(day.note, 'outside')
  assert.equal(day.count, 3)
  assert.equal(day.value, 27)
})

test('rejected or failed batches never claim success', async () => {
  save(seed())
  const edit = { action: 'log', id: 'spanish', date, note: 'spoken' }
  agentInput([edit])
  assert.match((await phone()).body.reply, /Saved habit changes for spanish/)
  assert.equal(disk().entries[date].spanish.note, 'spoken')
  const before = disk()
  const create = { action: 'create', name: 'Walk' }
  for (const bad of [{ ...edit, source: 'app' }, { ...edit, date: '2024-02-30' }, { ...edit, id: 'missing' }, { action: 'delete', id: 'read' }]) {
    agentInput([create, bad])
    assert.equal((await phone()).status, 500)
  }
  agentInput([create], true)
  assert.equal((await phone()).status, 500)
  const fail = join(root, 'fail-rename')
  writeFileSync(fail, '')
  agentInput([create])
  try { assert.equal((await phone()).status, 500) } finally { rmSync(fail) }
  assert.deepEqual(disk(), before)
})

test('restricted phone runs can save with either MCP setting, only with a grant', async () => {
  const config = join(root, 'data', 'provider-config.json')
  try {
    for (const mcpMode of ['gateway', 'off']) {
      writeFileSync(config, JSON.stringify({ defaultProvider: 'codex', mcpMode }))
      save(seed())
      const edit = { action: 'log', id: 'spanish', date }
      agentInput([{ ...edit, delta: 1 }])
      const answer = await phone()
      assert.match(answer.body.reply, /Saved habit changes for spanish/)
      child.send('inspect')
      assert.equal((await once(child, 'message'))[0].mcp, mcpMode)
      assert.equal((await call({ ...practice, sessionId: mcpMode })).body.status, 'recorded')
      agentInput([{ ...edit, note: 'spoken' }])
      assert.match((await phone()).body.reply, /Saved habit changes for spanish/)
      agentInput([{ ...edit, parts: { listening: 15 } }])
      assert.match((await phone()).body.reply, /Saved habit changes for spanish/)
      const day = disk().entries[date].spanish
      assert.deepEqual([day.count, day.value, day.note], [3, 27, 'spoken'])
      assert.equal(day.parts.listening, 15)
      writeFileSync(join(root, 'agent-input.json'), JSON.stringify({ probe: true }))
      for (const [channel, options] of [
        ['http', {}], ['http', { allowHabitReply: true, readOnly: true }],
        ['http', { allowHabitReply: true, access: 'supervised' }],
        ['web', { allowHabitReply: true }], ['http', { allowHabitReply: true, network: true }],
      ]) {
        const response = once(child, 'message')
        child.send({ probe: true, channel, options })
        assert.deepEqual((await response)[0], { reply: 'No edit grant' })
      }
    }
  } finally { rmSync(config, { force: true }) }
})

test('a structured reply is validated before prose fallback, even when it mentions a limit', async () => {
  save(seed())
  const edit = { action: 'log', id: 'spanish', date, note: 'met my quota' }
  agentInput([edit])
  assert.match((await phone()).body.reply, /Saved habit changes/)
  assert.equal(disk().entries[date].spanish.note, edit.note)
  agentInput([{ action: 'log', id: 'spanish', date, value: 429 }])
  assert.match((await phone()).body.reply, /Saved habit changes/)
  assert.equal(disk().entries[date].spanish.value, 429)
  const before = disk()
  agentInput([{ ...edit, delta: 1 }, { ...edit, source: 'app' }])
  assert.equal((await phone()).status, 500)
  writeFileSync(join(root, 'agent-input.json'), JSON.stringify({ limit: true }))
  assert.match((await phone()).body.reply, /Synthetic fallback/)
  assert.deepEqual(disk(), before)
})

test('only final increases in a committed group batch produce activity and sharing effects', async () => {
  const day = '2026-03-08'
  save({ ...seed(), habits: [
    { id: 'routine', name: 'Routine' }, { id: 'read', name: 'Read', parentId: 'routine' },
    { ...spanish, parentId: 'routine' },
  ] })
  const prior = effects().length
  const group = { action: 'log', id: 'routine', date: day, complete: true }
  const skip = { action: 'log', id: 'read', date: day, skipped: true }
  agentInput([group, skip, { ...skip, id: 'spanish' }])
  assert.equal((await phone()).status, 200)
  assert.deepEqual(disk().entries[day].read, { count: 0, skipped: true })
  assert.equal(effects().length, prior)
  const edits = [
    { action: 'log', id: 'spanish', date: day, note: 'morning' },
    group, skip, { action: 'log', id: 'spanish', date: day, delta: 1 },
  ]
  agentInput(edits)
  const fail = join(root, 'fail-rename')
  writeFileSync(fail, '')
  try { assert.equal((await phone()).status, 500) } finally { rmSync(fail) }
  assert.equal(effects().length, prior)
  assert.equal((await phone()).status, 200)
  assert.deepEqual(disk().entries[day].read, { count: 0, skipped: true })
  assert.deepEqual(disk().entries[day].spanish, { count: 2, note: 'morning' })
  assert.deepEqual(effects().slice(prior), [
    { kind: 'habit.log', label: 'Routine' }, { id: 'spanish', day, before: 0, after: 2 },
  ])
})

test('the held practice token is redacted and scanned but excluded from child environments', async () => {
  child.send('inspect')
  const [result] = await once(child, 'message')
  assert.equal(result.redacted, true)
  assert.equal(result.scanned, true)
  assert.equal(result.inherited, false)
})

test('with MCP off an agent planning from 22 can add Walk after practice without reverting 27', async () => {
  child.send('inspect')
  const [{ rules, mcp }] = await once(child, 'message')
  assert.equal(mcp, 'off')
  assert.match(rules, /habits\/cli\.ts/)
  assert.match(rules, /Never write or replace/)
  assert.doesNotMatch(rules, /rewrite the whole file/)
  save(seed())
  const snapshot = disk()
  assert.equal(snapshot.entries[date].spanish.value, 22)
  const walk = { name: 'Walk', cadence: 'weekly', target: 3 }
  const input = { ...practice, sessionId: 'agent' }
  const first = await call(input)
  assert.equal(first.body.status, 'recorded')
  // A shell filtering credentials can still use the bridge checkout's settings.
  const settings = join(root, '.env')
  writeFileSync(settings, `BRIDGE_SECRET=${owner}\nBRIDGE_PORT=${new URL(base).port}\n`)
  try { await agentEdit('create', walk, { BRIDGE_SECRET: '', BRIDGE_PORT: '' }) } finally { rmSync(settings) }
  await agentEdit('update', { id: snapshot.habits[1].id, name: 'Reading' })
  await agentEdit('log', { id: 'walk', date, delta: 1 })
  assert.equal((await log({ note: 'edited' })).status, 200)
  await start()
  assert.deepEqual(await call(input), { status: 200, body: { status: 'already_recorded', receipt: first.body.receipt } })
  const saved = disk()
  assert.equal(saved.habits.find(h => h.id === 'read').name, 'Reading')
  assert.equal(saved.habits.find(h => h.id === 'walk').target, 3)
  assert.equal(saved.entries[date].walk.count, 1)
  assert.equal(saved.entries[date].spanish.value, 27)
  assert.equal(saved.entries[date].spanish.note, 'edited')
  await agentEdit('log', { id: 'spanish', date, value: 18 })
  assert.equal((await call(input)).body.status, 'already_recorded')
  assert.equal(disk().entries[date].spanish.value, 18)
})

test('only the dedicated credential can add a bounded whole session to a real local day', async () => {
  const before = disk()
  for (const key of ['', owner, 'incorrect']) assert.equal((await call(practice, key)).status, 401)
  assert.equal((await call(undefined, token, path, 'GET')).status, 405)
  assert.equal((await call(undefined, token, '/api/habits', 'GET')).status, 401)
  assert.equal((await call({ id: 'spanish', value: 0 }, token, '/api/habits/log')).status, 401)
  assert.equal((await call('x'.repeat(4097))).status, 413)
  for (const bad of [
    '{', null, [], {}, { ...practice, id: 'read' }, { ...practice, source: 'other' },
    ...['', '.bad', ':bad', '_bad', '-bad', 'x/y', 'a b', 'x'.repeat(129), 1].map((sessionId) => ({ ...practice, sessionId })),
    ...[0, -1, 0.2, 16, '5', null].map((minutes) => ({ ...practice, minutes })),
    ...['2023-02-29', '2024-13-01', '2024-2-1', '2026-03-09', '2026-03-08T00:00:00Z', null]
      .map((date) => ({ ...practice, date })),
  ]) assert.equal((await call(bad)).status, 400, JSON.stringify(bad))
  assert.deepEqual(disk(), before)
})

test('the shared practice exchange matches on first delivery, restart replay and conflict', async () => {
  const { body, method, path, before, after, changed } = fixture
  save({ ...seed(), entries: { [body.date]: { spanish: before } } })
  const prior = audits().length
  assert.deepEqual(await call(body, token, path, method), fixture.first)
  const committed = disk()
  assert.deepEqual(committed.entries[body.date].spanish, after)
  assert.deepEqual(committed.practiceReceipts[`${fixture.source}:${body.sessionId}`], fixture.first.body.receipt)
  await start()
  assert.deepEqual(await call(body, token, path, method), fixture.replay)
  assert.deepEqual(await call(changed, token, path, method), fixture.conflict)
  assert.deepEqual(await call({ ...body, date: '2026-03-07' }, token, path, method), fixture.conflict)
  assert.deepEqual(disk(), committed)
  const actions = audits().slice(prior)
  assert.equal(actions.length, 1)
  assert.equal(actions[0].target, 'spanish')
  assert.equal(actions[0].status, 'ok')
  assert.deepEqual(actions[0].detail, { source: 'habla', date: body.date, minutes: body.minutes })
})

test('day edits and practice in either order preserve untouched and explicitly changed metrics across restart', async () => {
  const state = seed()
  const cases = []
  const metric = { label: 'Practice', parts: [{ key: 'listening' }] }
  for (const value of [22, undefined]) {
    for (const edit of ['note', 'count', 'correction', 'clear']) {
      for (const practiceFirst of [true, false]) {
        const day = '2024-01-' + String(cases.length + 1).padStart(2, '0')
        const opening = { ...entry, value }
        state.entries[day] = { spanish: opening }
        const draft = { count: entry.count, note, value: String(value ?? ''), parts: { listening: '12' } }
        if (edit === 'note') draft.note = 'changed'
        if (edit === 'count') draft.count++
        if (edit === 'correction') draft.value = '40'
        if (edit === 'clear') draft.value = ''
        const fields = dayChanges(opening, draft, metric)
        const input = { ...practice, date: day, sessionId: 'editor-' + day }
        const absolute = edit === 'correction' || (edit === 'clear' && value != null)
        const manual = edit === 'correction' ? 40 : undefined
        const expected = absolute && practiceFirst ? manual : ((absolute ? manual : value) ?? 0) + 5
        cases.push({ input, fields, practiceFirst, expected, draft })
      }
    }
  }
  save(state)
  for (const { input, fields, practiceFirst } of cases) {
    const saveDay = () => log({ date: input.date, ...fields })
    if (!practiceFirst) assert.equal((await saveDay()).status, 200)
    assert.equal((await call(input)).body.status, 'recorded')
    if (practiceFirst) assert.equal((await saveDay()).status, 200)
  }
  assert.equal((await log({ id: 'read', note: 'later' })).status, 200)
  await start()
  for (const { input, expected, draft } of cases) {
    assert.equal((await call(input)).body.status, 'already_recorded')
    const saved = disk().entries[input.date].spanish
    assert.equal(saved.value, expected, input.sessionId)
    assert.equal(saved.count, draft.count)
    assert.equal(saved.note, draft.note)
    assert.deepEqual(saved.parts, entry.parts)
  }
})

test('both minute bounds and the full session ID alphabet round-trip', async () => {
  save(seed())
  for (const [sessionId, minutes] of [['a', 1], ['v1.practice:1_A-b', 15], ['a'.repeat(128), 15]] as const) {
    const input = { sessionId, date, minutes }
    const receipt = { source: 'habla', ...input }
    assert.deepEqual(await call(input), { status: 200, body: { status: 'recorded', receipt } })
    assert.deepEqual(await call(input), { status: 200, body: { status: 'already_recorded', receipt } })
  }
  assert.equal(disk().entries[date].spanish.value, 53)
})

test('missing or incompatible targets and invalid stored metrics refuse the write', async () => {
  for (const habits of [
    [], [{ ...spanish, archived: true }], [{ ...spanish, linkedApp: 'bushido' }],
    [{ ...spanish, metric: null }], [{ ...spanish, metric: { label: 'Length', unit: 'km' } }],
    [{ ...spanish, metric: { ...spanish.metric, source: 'whoop-sleep' } }],
    [spanish, { name: 'Listening', parentId: 'spanish' }],
  ]) {
    const state = { ...seed(), habits }
    save(state)
    assert.equal((await call(practice)).status, 422)
    assert.deepEqual(disk(), state)
  }
  save({ ...seed(), entries: { [date]: { spanish: { value: 'unreadable' } } } })
  assert.equal((await call(practice)).status, 422)
  save(seed())
})

test('a failed rename leaves neither minutes nor receipt, then 22 + 5 twice across restart is 27', async () => {
  const before = seed()
  save(before)
  const marker = join(root, 'fail-rename')
  writeFileSync(marker, '')
  try { assert.equal((await call(practice)).status, 500) } finally { rmSync(marker) }
  assert.deepEqual(disk(), before)
  const first = await call(practice)
  const receipt = { source: 'habla', ...practice }
  assert.deepEqual(first, { status: 200, body: { status: 'recorded', receipt } })
  const committed = disk()
  assert.deepEqual(committed, {
    ...before, updatedAt: committed.updatedAt, practiceReceipts: committed.practiceReceipts,
    entries: { [date]: { ...before.entries[date], spanish: { ...entry, value: 27 } } },
  })
  await start()
  assert.deepEqual(await call(practice), { status: 200, body: { status: 'already_recorded', receipt } })
  assert.deepEqual(disk(), committed)
})

test('simultaneous deliveries and ordinary edits share a queue, including a later absolute correction', async () => {
  save(seed())
  const input = { ...practice, sessionId: 'race' }
  const requests = Array.from({ length: 8 }, () => call(input))
  const [results, edited, other, second] = await Promise.all([
    Promise.all(requests), log({ delta: 3, note: 'edited' }), log({ id: 'read', delta: 1 }),
    call({ ...input, sessionId: 'second' }),
  ])
  assert.equal(edited.status, 200)
  assert.equal(other.status, 200)
  assert.equal(second.body.status, 'recorded')
  assert.equal(results.filter((r) => r.body.status === 'recorded').length, 1)
  assert.equal(results.filter((r) => r.body.status === 'already_recorded').length, 7)
  for (const result of results) assert.deepEqual(result.body.receipt, { source: 'habla', ...input })
  const day = disk().entries[date]
  assert.equal(day.spanish.value, 32)
  assert.equal(day.spanish.count, 5)
  assert.equal(day.spanish.note, 'edited')
  assert.equal(day.read.count, 2)
  const corrected = await log({ value: 18 })
  assert.equal('practiceReceipts' in corrected.body, false)
  await start()
  assert.deepEqual((await call(input)).body.receipt, results[0].body.receipt)
  assert.equal(disk().entries[date].spanish.value, 18)
})

test('competing payloads bind the ID once and an absolute edit takes its place in the same queue', async () => {
  save(seed())
  const inputs = [5, 8].map((minutes) => ({ ...practice, sessionId: 'competing', minutes }))
  const [results, edited] = await Promise.all([
    Promise.all(inputs.map((input) => call(input))), log({ value: 40, note: 'manual' }),
  ])
  assert.equal(edited.status, 200)
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409])
  const winner = results.findIndex((r) => r.status === 200)
  const current = disk().entries[date].spanish
  assert.equal(current.note, 'manual')
  assert.ok(current.value === 40 || current.value === 40 + inputs[winner].minutes)
  await start()
  assert.deepEqual((await call(inputs[winner])).body.receipt, results[winner].body.receipt)
  assert.deepEqual(await call(inputs[1 - winner]), fixture.conflict)
  assert.deepEqual(disk().entries[date].spanish, current)
})

test('a hand-edited file missing receipts regains them at the next ordinary save', async () => {
  save(seed())
  const input = { ...practice, sessionId: 'hand-edit' }
  const first = await call(input)
  assert.equal(first.body.status, 'recorded')
  const edited = disk()
  delete edited.practiceReceipts
  save(edited)
  assert.equal((await log({ note: 'manual' })).status, 200)
  await start()
  const replay = await call(input)
  assert.equal(replay.body.status, 'already_recorded')
  assert.deepEqual(replay.body.receipt, first.body.receipt)
  assert.equal(disk().entries[date].spanish.value, 27)
})

test('a matching replay restores a missing receipt before restart', async () => {
  save(seed())
  const input = { ...practice, sessionId: 'restore' }
  const first = await call(input)
  assert.equal(first.body.status, 'recorded')
  const edited = disk()
  delete edited.practiceReceipts
  save(edited)
  const replay = { status: 200, body: { status: 'already_recorded', receipt: first.body.receipt } }
  assert.deepEqual(await call(input), replay)
  await start()
  assert.deepEqual(await call(input), replay)
  assert.equal(disk().entries[date].spanish.value, 27)
})

const directoryTests = { skip: process.platform === 'win32' }

test('practice waits for directory sync on first delivery and every replay', directoryTests, async () => {
  save(seed())
  const prior = audits().length
  const input = { ...practice, sessionId: 'durable' }
  const open = join(root, 'fail-directory-open')
  writeFileSync(open, '')
  try { assert.equal((await call(input)).status, 500) } finally { rmSync(open) }
  assert.deepEqual(disk(), seed())
  assert.equal(audits().length, prior)

  const sync = join(root, 'fail-directory-sync')
  const receipt = { source: 'habla', ...input }
  writeFileSync(sync, '')
  try {
    assert.equal((await call(input)).status, 500)
    assert.equal(disk().entries[date].spanish.value, 27)
    assert.deepEqual(disk().practiceReceipts['habla:durable'], receipt)
    assert.equal((await call(input)).status, 500)
    await start()
    assert.equal((await call(input)).status, 500)
  } finally { rmSync(sync) }
  assert.deepEqual(await call(input), { status: 200, body: { status: 'already_recorded', receipt } })
  assert.equal(disk().entries[date].spanish.value, 27)
  assert.equal(disk().entries[date].spanish.count, 2)
  assert.deepEqual(audits().slice(prior).map(a => a.status), ['uncertain'])
})

test('with practice off a delta fails before rename and succeeds once committed despite a sync error', directoryTests, async () => {
  await start('')
  save(seed())
  const open = join(root, 'fail-directory-open')
  writeFileSync(open, '')
  try { assert.equal((await log({ delta: 1 })).status, 500) } finally { rmSync(open) }
  assert.deepEqual(disk(), seed())
  const sync = join(root, 'fail-directory-sync')
  writeFileSync(sync, '')
  try { assert.equal((await log({ delta: 1 })).status, 200) } finally { rmSync(sync) }
  await start()
  assert.equal(disk().entries[date].spanish.count, 3)
})

test('a lost response can be reconciled even after a restart and retiring the habit', async () => {
  save(seed())
  const prior = audits().length
  const input = { ...practice, sessionId: 'lost', date: '2024-02-01' }
  const marker = join(root, 'lose-response')
  writeFileSync(marker, '')
  try { await assert.rejects(call(input), /fetch failed/) } finally { rmSync(marker) }
  assert.deepEqual(disk().entries[input.date].spanish, { count: 0, value: 5 })
  const receipt = { source: 'habla', ...input }
  await start()
  assert.deepEqual(await call(input), { status: 200, body: { status: 'already_recorded', receipt } })
  assert.equal(disk().entries[input.date].spanish.value, 5)
  for (const [route, method, body] of [
    ['', 'POST', { name: 'New' }], ['/reorder', 'POST', { ids: ['new', 'read', 'spanish'] }],
    ['/checkin', 'POST', { date }], ['', 'PATCH', { id: 'spanish', archived: true }],
    ['', 'DELETE', { id: 'spanish' }],
  ] as const) {
    const response = await call(body, owner, '/api/habits' + route, method)
    assert.equal(response.status, 200)
    assert.equal('practiceReceipts' in response.body, false)
    assert.deepEqual(disk().practiceReceipts['habla:lost'], receipt)
  }
  await start()
  assert.deepEqual(await call(input), { status: 200, body: { status: 'already_recorded', receipt } })
  assert.equal(disk().entries[input.date], undefined)
  assert.deepEqual(audits().slice(prior).map(a => a.status), ['ok'])
})

test('day editor retries after a lost response preserve later writes across restart, with practice off and on', async () => {
  for (const credential of ['', token]) {
    save(seed())
    await start(credential)
    const prior = effects().length
    const up = createDayEdit(entry)({ count: 3, note, value: '22', parts: {} })
    const down = { id: 'read', ...createDayEdit({ count: 2 })({ count: 1, note: '', value: '', parts: {} }) }
    assert.equal((await log({ id: 'read', count: 2, note: '' })).status, 200)
    const loss = join(root, 'lose-day-response')
    writeFileSync(loss, '')
    try {
      await assert.rejects(log(up), /fetch failed/)
      await assert.rejects(log(down), /fetch failed/)
    } finally { rmSync(loss) }
    assert.deepEqual(disk().entries[date].read, { count: 1 })
    assert.equal(disk().entries[date].spanish.count, 3)
    const input = { ...practice, sessionId: 'between-edits' }
    if (credential) assert.equal((await call(input)).body.status, 'recorded')
    assert.equal((await log({ delta: 1, note: 'later', parts: { listening: 20 } })).status, 200)
    const committed = disk()
    const announced = effects().slice(prior)
    assert.equal(announced.filter(row => row.id === 'spanish' && row.before === 2 && row.after === 3).length, 1)
    await start(credential)
    for (const fields of [up, down]) {
      const response = await log(fields)
      assert.equal(response.status, 200)
      assert.equal('dayEditReceipts' in response.body, false)
      assert.equal((await log({ ...fields, note: 'changed' })).status, 409)
    }
    if (credential) assert.equal((await call(input)).body.status, 'already_recorded')
    assert.deepEqual(disk(), committed)
    assert.deepEqual(effects().slice(prior), announced)
    const day = disk().entries[date]
    assert.deepEqual(day.read, { count: 1 })
    assert.equal(day.spanish.count, 4)
    assert.equal(day.spanish.note, 'later')
    assert.equal(day.spanish.parts.listening, 20)
    assert.equal(day.spanish.value, credential ? 27 : 22)
  }
})

test('a failed edit binds no ID, simultaneous retries commit once and independent edits still count', async () => {
  save(seed())
  const edit = { editId: 'test-edit', delta: 1, parts: { listening: 20, speaking: 2 } }
  const fail = join(root, 'fail-rename')
  writeFileSync(fail, '')
  try { assert.equal((await log(edit)).status, 500) } finally { rmSync(fail) }
  assert.deepEqual(disk(), seed())
  assert.equal((await log({ ...edit, editId: '' })).status, 400)
  const prior = effects().length
  const reordered = { parts: { speaking: 2, listening: 20 }, delta: 1, editId: edit.editId }
  const results = await Promise.all([log(edit), log(reordered), log({ ...edit, editId: 'another' })])
  assert.deepEqual(results.map(result => result.status), [200, 200, 200])
  assert.equal(disk().entries[date].spanish.count, 4)
  assert.equal(effects().slice(prior).filter(event => event.kind === 'habit.log').length, 2)
  assert.equal((await log({ ...edit, id: 'read' })).status, 409)
  assert.equal((await log({ ...edit, parts: { speaking: 0 } })).status, 409)
})

test('the habits payload says it keeps receipts, a refused day log is a 4xx and a legacy habit keeps one creation time', async () => {
  save(seed())
  const read = async () => (await fetch(base + '/api/habits?days=371', { headers: { authorization: `Bearer ${owner}` } })).json() as any
  const first = await read()
  const second = await read()
  assert.equal(first.dayEdits, 1)
  assert.equal(first.habits.find(h => h.id === 'spanish').createdAt, new Date(0).toISOString())
  assert.deepEqual(second.habits.map(h => h.createdAt), first.habits.map(h => h.createdAt), 'a habit without createdAt reads the same every time')
  assert.equal((await log({ editId: 'gone-habit', delta: 1 })).status, 200)
  const unknown = await call({ id: 'nope', date, editId: 'unknown-habit', delta: 1 }, owner, '/api/habits/log')
  assert.equal(unknown.status, 404)
  assert.equal((await log({ date: '2999-01-01', editId: 'future-day', delta: 1 })).status, 400)
  assert.equal(disk().entries[date].spanish.count, 3)
  assert.equal(disk().dayEditReceipts['unknown-habit'], undefined, 'a refusal binds no ID')
})

test('a day edit naming the habit it opened on is refused once that habit is made again, and its replay still answers', async () => {
  save(seed())
  const epoch = new Date(0).toISOString()
  assert.equal((await log({ editId: 'opened-on', delta: 1, habitCreatedAt: epoch })).status, 200, 'a legacy habit reads as the epoch')
  const remade = disk()
  remade.habits[0] = { ...spanish, createdAt: '2026-12-01T00:00:00.000Z' }
  remade.entries[date].spanish = { count: 1, note: 'new' }
  save(remade)
  assert.equal((await log({ editId: 'opened-on', delta: 1, habitCreatedAt: epoch })).status, 200, 'a matching replay answers')
  const refused = await log({ editId: 'after-remake', delta: -1, note: 'old', habitCreatedAt: epoch })
  assert.equal(refused.status, 409)
  assert.equal((await log({ id: 'nope', editId: 'gone', delta: 1, habitCreatedAt: epoch })).status, 404)
  assert.deepEqual(disk().entries[date].spanish, { count: 1, note: 'new' }, 'neither touched the new habit')
  assert.equal(disk().dayEditReceipts['after-remake'], undefined, 'a refusal binds no ID')
  assert.equal((await log({ editId: 'on-new', delta: 1, habitCreatedAt: '2026-12-01T00:00:00.000Z' })).status, 200)
  assert.equal((await log({ delta: 1 })).status, 200, 'a caller that names no habit still writes')
  assert.equal(disk().entries[date].spanish.count, 3)
})

test('a blank creation time reads as the epoch, on reads and on a day edit naming it, and a habit made again over it is refused', async () => {
  const epoch = new Date(0).toISOString()
  const blank = seed()
  blank.habits[0] = Object.assign({ ...spanish }, { createdAt: '  ' })
  save(blank)
  const read = async () => (await fetch(base + '/api/habits?days=371', { headers: { authorization: `Bearer ${owner}` } })).json() as any
  assert.equal((await read()).habits.find(h => h.id === 'spanish').createdAt, epoch, 'served as the epoch')
  assert.equal((await log({ editId: 'named-epoch', delta: 1, habitCreatedAt: epoch })).status, 200)
  assert.equal((await log({ editId: 'named-blank', delta: 1, habitCreatedAt: '' })).status, 200, 'a blank name is the epoch too')
  const remade = disk()
  remade.habits[0] = { ...spanish, createdAt: '2026-12-01T00:00:00.000Z' }
  remade.entries[date].spanish = { count: 1, note: 'new' }
  save(remade)
  assert.equal((await log({ editId: 'over-blank', delta: 1, note: 'old', habitCreatedAt: epoch })).status, 409)
  assert.equal((await log({ editId: 'over-blank-2', delta: 1, habitCreatedAt: ' ' })).status, 409)
  assert.deepEqual(disk().entries[date].spanish, { count: 1, note: 'new' }, 'the new habit is untouched')
})

test('unset and reused bridge credentials both disable practice', async () => {
  for (const credential of ['', owner]) {
    await start(credential)
    assert.equal((await call(practice, owner)).status, 404)
  }
})
