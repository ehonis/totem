import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { openSourceRuns } from '../../sources/store.ts'
import { createHistory } from './index.ts'
import { openHistoryStore } from './store.ts'

const root = mkdtempSync(join(tmpdir(), 'analytics-history-'))
after(() => rmSync(root, { recursive: true, force: true }))
let made = 0
const path = (name: string) => join(root, `${made += 1}-${name}`)

const TZ = 'America/New_York'
const HOUR = 3600_000
const T0 = Date.UTC(2026, 10, 10, 12)
const CLAUDE = 'claude:proxy:claude-one.json'
const CODEX = 'codex:proxy:codex-one.json'

const sample = (t: number, used: number, extra: Record<string, any> = {}) => ({
  t, accountId: CLAUDE, provider: 'claude', source: 'passive',
  windows: { five_hour: { used, resetAtMs: T0 + 5 * HOUR, windowMinutes: 300 } },
  ...extra,
})

// What the proxy itself answers, for the timer: auth_index and snake case.
const FILES = [{ name: 'claude-one.json', provider: 'claude', auth_index: 'a1' }]
const proxyBody = (readings: [number, number][]) => new TextEncoder().encode(JSON.stringify({
  samples: readings.map(([t, used]) => ({ t, auth_index: 'a1', provider: 'claude', source: 'passive', windows: { five_hour: { used, reset_at: T0 + 5 * HOUR, window_minutes: 300 } } })),
})).buffer as ArrayBuffer

const readStore = <T>(file: string, look: (store: ReturnType<typeof openHistoryStore>) => T) => {
  const store = openHistoryStore({ file, tz: TZ })
  try { return look(store) } finally { store.close() }
}

test('readings merge to the same history in any order, however often they arrive', () => {
  const samples = [
    sample(T0, 10), sample(T0 + 1000, 12, { source: 'active' }), sample(T0 + 1000, 14),
    sample(T0 + 2000, 0, { accountId: CODEX, provider: 'codex', windows: { primary: { used: 0, resetAtMs: null, windowMinutes: null }, weekly: { used: 100, resetAtMs: T0, windowMinutes: 10080 } } }),
  ]
  const kept = [samples, [...samples].reverse(), [samples[2], samples[0], samples[3], samples[1]]].map((order) => {
    const store = openHistoryStore({ file: path('order.db'), tz: TZ })
    assert.equal(store.addSamples(order).readings, 5)
    assert.deepEqual(store.addSamples(order), { samples: 4, readings: 5, added: 0, raised: 0, skipped: 0 })
    const rows = store.quotaSamples()
    store.close()
    return rows
  })
  assert.deepEqual(kept[1], kept[0])
  assert.deepEqual(kept[2], kept[0])
  assert.deepEqual(kept[0], [samples[0], samples[2], samples[3]])
})

test('a reading that makes no sense is left out, and a file that is not a database is set aside', () => {
  const file = path('bad.db')
  writeFileSync(file, 'this is not a database, and it is long enough to be read as a broken header')
  // Beside it, the log of a store that never closed: the only copy of its last writes.
  const live = path('live.db')
  const unclosed = openHistoryStore({ file: live, tz: TZ })
  unclosed.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  unclosed.addSamples([sample(T0, 5)])
  copyFileSync(`${live}-wal`, `${file}-wal`)
  unclosed.close()
  const damaged = [readFileSync(file), readFileSync(`${file}-wal`)]
  const said: string[] = []
  const store = openHistoryStore({ file, tz: TZ, log: (line) => said.push(line) })
  assert.match(said[0], /started a new one/)
  const aside = join(root, readdirSync(root).find((name) => name.startsWith(`${basename(file)}.corrupt-`) && !/-(wal|shm)$/.test(name))!)
  assert.deepEqual([readFileSync(aside), readFileSync(`${aside}-wal`)], damaged, 'both are kept as they were')
  for (const part of ['', '-wal', '-shm']) assert.equal(statSync(`${aside}${part}`).mode & 0o777, 0o600)
  const counts = store.addSamples([
    null, sample(T0, 5, { accountId: 'claude-one' }), sample(T0, 5, { accountId: 'other:proxy:x' }), sample(5, 5), sample(Date.now() + HOUR, 5),
    sample(T0, 101), sample(T0, 5, { windows: { made_up: { used: 5 } } }),
  ])
  assert.deepEqual(counts, { samples: 7, readings: 0, added: 0, raised: 0, skipped: 5 })
  assert.equal(statSync(file).mode & 0o777, 0o600)
  store.close()
})

test('a process killed half way through a write keeps none of it, and the next one keeps it all', async () => {
  const file = path('killed.db')
  readStore(file, (store) => store.addSamples([sample(T0, 1)], { checkedAt: T0 }))
  const samples = Array.from({ length: 500 }, (_, i) => sample(T0 + (i + 1) * 1000, i % 100))
  const script = `
    import { openHistoryStore } from ${JSON.stringify(new URL('./store.ts', import.meta.url).href)}
    const store = openHistoryStore({ file: process.argv[1] })
    store.db.function('die', () => { process.kill(process.pid, 'SIGKILL'); return 0 })
    store.db.exec('CREATE TEMP TRIGGER killed AFTER INSERT ON quota_readings WHEN NEW.ts = ${T0 + 300_000} BEGIN SELECT die(); END')
    store.addSamples(JSON.parse(process.argv[2]), { checkedAt: ${T0 + HOUR} })`
  const child = spawn(process.execPath, ['--input-type=module', '-e', script, file, JSON.stringify(samples)], { stdio: 'ignore' })
  const signal = await new Promise((resolve) => child.on('exit', (_code, by) => resolve(by)))
  assert.equal(signal, 'SIGKILL')
  readStore(file, (store) => {
    assert.equal(store.quotaSamples().length, 1)
    assert.equal(store.quotaCheckedAt(), T0, 'the time asked is saved with the readings, so they are asked for again')
    assert.equal(store.addSamples(samples).added, 500)
  })
})

test('job runs become daily totals once each, across restarts, a half-written line and a trim', () => {
  const file = path('history.db')
  const log = path('job-runs.jsonl')
  const run = (ts: number, status = 'ok', jobId = 'brief') => JSON.stringify({ ts, jobId, status, startedAt: ts - 2000, ms: 2000 })
  const roll = () => readStore(file, (store) => store.rollJobRuns(log))
  const totals = () => readStore(file, (store) => store.jobDays())
  assert.equal(roll(), 0, 'no log yet')
  writeFileSync(log, `${run(T0)}\n${run(T0 + 1000, 'error')}\nnot json\n${run(T0 + 2000)}\n${run(T0 + 3000).slice(0, 20)}`)
  assert.equal(roll(), 3)
  assert.equal(roll(), 0)
  appendFileSync(log, `${run(T0 + 3000).slice(20)}\n`)
  assert.equal(roll(), 1, 'the line is counted once it is whole')
  // The log is trimmed from the front, then grows.
  writeFileSync(log, `${run(T0 + 3000)}\n${run(T0 + 24 * HOUR, 'ok', 'sweep')}\n`)
  assert.equal(roll(), 1)
  // Trimmed past the last line counted: only later runs are new.
  writeFileSync(log, `${run(T0 + 2000)}\n${run(T0 + 25 * HOUR, 'ok', 'sweep')}\n`)
  assert.equal(roll(), 1)
  assert.deepEqual(totals().map((row) => ({ ...row })), [
    { day: '2026-11-10', job: 'brief', status: 'error', runs: 1, ms: 2000 },
    { day: '2026-11-10', job: 'brief', status: 'ok', runs: 3, ms: 6000 },
    { day: '2026-11-11', job: 'sweep', status: 'ok', runs: 2, ms: 4000 },
  ])
})

test('source runs become daily totals once each, and survive their log being pruned or replaced', () => {
  const file = path('history.db')
  const log = path('source-runs.db')
  let clock = T0
  const runs = openSourceRuns({ file: log, now: () => clock } as any)
  const run = (at: number, ok: boolean, rows: number | null) => ({
    source: 'strava', ok, rows, error: ok ? null : new Error('down'), startedAt: new Date(at).toISOString(), finishedAt: new Date(at + 500).toISOString(),
  })
  const add = (at: number, ok: boolean) => runs.record(run(at, ok, ok ? 3 : null))
  const roll = (from = log) => readStore(file, (store) => store.rollSourceRuns(from))
  assert.equal(roll(), 0)
  add(T0, true); add(T0 + 1000, false)
  assert.equal(roll(), 2)
  assert.equal(roll(), 0)
  add(T0 + 24 * HOUR, true)
  assert.equal(roll(), 1)
  clock = T0 + 90 * 24 * HOUR
  runs.prune()
  runs.close()
  assert.equal(roll(), 0)
  // A run log set aside as unreadable starts its ids again.
  const second = path('source-runs.db')
  const fresh = openSourceRuns({ file: second, now: () => clock } as any)
  fresh.record(run(T0 + 48 * HOUR, true, 1))
  fresh.close()
  assert.equal(roll(second), 1)
  assert.deepEqual(readStore(file, (store) => store.sourceDays()).map((row) => ({ ...row })), [
    { day: '2026-11-10', source: 'strava', ok: 1, failed: 1, ms: 1000, rows: 3 },
    { day: '2026-11-11', source: 'strava', ok: 1, failed: 0, ms: 500, rows: 3 },
    { day: '2026-11-12', source: 'strava', ok: 1, failed: 0, ms: 500, rows: 1 },
  ])
})

test('a run counts on the owner’s local day on the nights the clocks change', () => {
  const log = path('job-runs.jsonl')
  const at = (iso: string) => ({ ts: Date.parse(iso), jobId: 'brief', status: 'ok', startedAt: Date.parse(iso), ms: 1 })
  // 1 Nov 2026 has 25 hours in New York (04:00Z to 05:00Z the next day), 14 Mar 2027 has 23.
  writeFileSync(log, [
    '2026-11-01T03:59:00Z', '2026-11-01T04:00:00Z', '2026-11-01T05:30:00Z', '2026-11-01T06:30:00Z', '2026-11-02T04:59:00Z', '2026-11-02T05:00:00Z',
    '2027-03-14T04:59:00Z', '2027-03-14T05:00:00Z', '2027-03-15T03:59:00Z', '2027-03-15T04:00:00Z',
  ].map((iso) => JSON.stringify(at(iso))).join('\n') + '\n')
  const days = readStore(path('dst.db'), (store) => { store.rollJobRuns(log); return store.jobDays() })
  assert.deepEqual(days.map((row) => [row.day, row.runs]), [
    ['2026-10-31', 1], ['2026-11-01', 4], ['2026-11-02', 1], ['2027-03-13', 1], ['2027-03-14', 2], ['2027-03-15', 1],
  ])
})

test('every ring of an alarm is kept, and one snooze or dismiss announced twice is one', () => {
  const store = openHistoryStore({ file: path('alarms.db'), tz: TZ })
  const event = (minutes: number, state: string, snoozes = 0) => store.addAlarmEvent({ id: 'weekday', state, at: new Date(T0 + minutes * 60_000).toISOString(), snoozes })
  event(0, 'ringing'); event(1, 'snoozed'); event(1.05, 'snoozed', 1); event(10, 'ringing', 1); event(11, 'snoozed')
  event(20, 'ringing', 2); event(21, 'dismissed'); event(21.1, 'dismissed', 2); event(24 * 60, 'ringing'); event(24 * 60 + 1, 'dismissed')
  const mirror = path('home-alarms.json')
  writeFileSync(mirror, JSON.stringify({ alarms: [], rings: { weekday: { haRangAt: T0 + 24 * HOUR }, weekend: { haRangAt: T0 - 72 * HOUR }, never: { armedAt: T0 } } }))
  assert.equal(store.addLastRings(mirror), 1, 'only the ring not already kept')
  assert.equal(store.addLastRings(mirror), 0)
  assert.deepEqual(store.alarmEvents().map((row) => `${row.alarm} ${row.state} ${row.snoozes}`), [
    'weekend ringing 0', 'weekday ringing 0', 'weekday snoozed 0', 'weekday ringing 1', 'weekday snoozed 0',
    'weekday ringing 2', 'weekday dismissed 0', 'weekday ringing 0', 'weekday dismissed 0',
  ])
  store.close()
})

test('a dismiss of every alarm is one, though Home Assistant’s word of it is kept first and is later', () => {
  const store = openHistoryStore({ file: path('dismiss-all.db'), tz: TZ })
  const event = (seconds: number, state: string) => store.addAlarmEvent({ id: 'weekday', state, at: T0 + seconds * 1000 })
  event(0, 'ringing'); event(30, 'snoozed'); event(40, 'dismissed')
  assert.equal(event(39, 'dismissed'), false)
  // The next ring may already have started when the first dismiss is announced.
  event(60, 'ringing'); event(62, 'dismissed'); event(63, 'ringing')
  assert.equal(event(61, 'dismissed'), false)
  event(70, 'dismissed')
  assert.deepEqual(store.alarmEvents().map((row) => `${(row.ts - T0) / 1000} ${row.state}`), [
    '0 ringing', '30 snoozed', '40 dismissed', '60 ringing', '62 dismissed', '63 ringing', '70 dismissed',
  ])
  store.close()
})

test('page opens keep the newest and drop the oldest past the limit', () => {
  const store = openHistoryStore({ file: path('pages.db'), tz: TZ })
  for (let i = 0; i < 8; i += 1) store.addPageOpen({ ts: T0 + i, page: 'chat', client: 'web' }, 5)
  assert.deepEqual(store.pageOpens().map((row) => row.ts - T0), [3, 4, 5, 6, 7])
  store.close()
})

test('the timer asks only for what it lacks, and a proxy that was down leaves no gap once it answers', async () => {
  const file = path('timer.db')
  const said: string[] = []
  const asked: number[] = []
  let clock = T0
  let answer: () => ReturnType<typeof proxyBody> | null = () => null
  const options = { file, tz: TZ, now: () => clock, log: (line: string) => said.push(line), fetchQuota: async (hours: number) => { asked.push(hours); const body = answer(); return body && { body, files: FILES } } }
  let history = createHistory(options)
  const kept = () => readStore(file, (store) => store.quotaSamples().map((s) => s.windows.five_hour.used))

  await history.tick()
  assert.deepEqual([asked, said], [[504], []], 'a proxy that is not set up is not a failure')
  answer = () => proxyBody([[T0 - 10 * HOUR, 20], [T0, 30]])
  clock += 5 * 60_000
  await history.tick()
  assert.equal(asked.length, 1, 'not again within ten minutes')
  clock += 5 * 60_000
  await history.tick()
  assert.deepEqual([asked, kept()], [[504, 504], [20, 30]])

  // Down for six hours: said once, retried every ten minutes, nothing lost.
  answer = () => { throw new Error('CLIProxy is unreachable') }
  const since = clock
  for (clock += HOUR; clock < since + 6 * HOUR; clock += 10 * 60_000) await history.tick()
  assert.equal(asked.length, 2 + 30)
  assert.deepEqual(said, ['analytics history: quota readings not saved: CLIProxy is unreachable'])
  answer = () => new TextEncoder().encode('<html>').buffer as ArrayBuffer
  await history.tick()
  assert.equal(said.length, 2, 'an answer that is not JSON is a failure too')
  assert.deepEqual(kept(), [20, 30])

  // The bridge restarts meanwhile: the gap is asked for from the last answer kept.
  await history.close()
  history = createHistory(options)
  answer = () => proxyBody([[T0, 30], [T0 + 2 * HOUR, 40], [T0 + 5 * HOUR, 50]])
  asked.length = 0
  await history.tick()
  assert.deepEqual([asked, kept()], [[7], [20, 30, 40, 50]])
  await history.close()
})

test('an answer without readings, or without the logins they belong to, is not the last one', async () => {
  const file = path('empty.db')
  const said: string[] = []
  const asked: number[] = []
  let clock = T0
  let answer = { body: proxyBody([[T0, 30]]), files: FILES }
  const history = createHistory({ file, tz: TZ, now: () => clock, log: (line) => said.push(line), fetchQuota: async (hours) => { asked.push(hours); return answer } })
  const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).buffer as ArrayBuffer
  const checkedAt = async () => (await history.read('coverage')).quota.checkedAt - T0
  await history.tick()
  clock = T0 + 3 * HOUR
  answer = { body: json({ error: 'starting up' }), files: FILES }
  await history.tick()
  assert.deepEqual([await checkedAt(), said], [0, ['analytics history: quota readings not saved: the proxy sent no list of readings']])
  clock += HOUR
  answer = { body: proxyBody([[T0 + HOUR, 40]]), files: [] }
  await history.tick()
  assert.equal(await checkedAt(), 0)
  clock += HOUR
  answer = { body: proxyBody([[T0 + HOUR, 40]]), files: FILES }
  await history.tick()
  assert.deepEqual([asked, await checkedAt()], [[504, 4, 5, 6], 5 * HOUR], 'the hours since the last real answer are asked for again')
  clock += HOUR
  answer = { body: json({ samples: [] }), files: FILES }
  await history.tick()
  assert.equal(await checkedAt(), 6 * HOUR, 'nothing new for logins it knows is an answer')
  assert.deepEqual(readStore(file, (store) => store.quotaSamples().map((s) => s.windows.five_hour.used)), [30, 40])
  await history.close()
})

test('a log that cannot be read does not stop the others, and a closed history only says so', async () => {
  const jobRunsFile = path('job-runs.jsonl')
  const sourceRunsFile = path('broken.db')
  writeFileSync(jobRunsFile, `${JSON.stringify({ ts: T0, jobId: 'brief', status: 'ok', startedAt: T0, ms: 5 })}\n`)
  writeFileSync(sourceRunsFile, 'this is not a database, and it is long enough to be read as a broken header')
  const said: string[] = []
  const history = createHistory({ file: path('partial.db'), tz: TZ, jobRunsFile, sourceRunsFile, log: (line) => said.push(line) })
  await history.tick()
  assert.equal((await history.read('jobs')).length, 1)
  assert.match(said.join('\n'), /daily totals not saved: source runs: /)
  await history.close()
  history.pageOpen('chat', 'web')
  await new Promise((resolve) => setImmediate(resolve))
  assert.match(said.at(-1)!, /page opens not saved: the history is closed/)
})

test('weeks of readings are saved without holding up the bridge’s own thread', async () => {
  const readings = Array.from({ length: 60_000 }, (_, i): [number, number] => [T0 - i * 20_000, i % 100])
  const body = proxyBody(readings)
  const history = createHistory({ file: path('busy.db'), tz: TZ, now: () => T0, fetchQuota: async () => ({ body, files: FILES }) })
  await history.read('coverage')
  const before = performance.eventLoopUtilization()
  await history.tick()
  const spent = performance.eventLoopUtilization(before)
  assert.equal((await history.read('coverage')).quota.until, T0)
  assert.ok(spent.active < (spent.active + spent.idle) / 2, `the main thread worked ${spent.active} of ${spent.active + spent.idle} ms`)
  history.pageOpen('chat', 'app')
  assert.deepEqual((await history.read('pages')).map((row: any) => [row.page, row.client]), [['chat', 'app']])
  await history.close()
})

test('the import is a dry run unless told otherwise, adds nothing twice and names no login', async () => {
  const dump = path('dump.json')
  const db = path('import.db')
  writeFileSync(dump, JSON.stringify({ supported: true, samples: [sample(T0, 10), sample(T0 + 1000, 11)] }))
  const cli = async (...args: string[]) => (await promisify(execFile)(process.execPath, [fileURLToPath(new URL('./cli.ts', import.meta.url)), ...args, '--db', db])).stdout
  const dry = await cli('import', dump)
  assert.match(dry, /Dry run, nothing saved/)
  assert.match(dry, /would add\s+2\n/)
  assert.ok(!existsSync(db), 'a dry run makes no file')
  const first = await cli('import', dump, '--apply')
  assert.match(first, /added\s+2\n/)
  assert.match(await cli('import', dump), /would add\s+0\n/)
  const second = await cli('import', dump, '--apply')
  assert.match(second, /added\s+0\n[\s\S]*already kept\s+2\n/)
  assert.equal(readStore(db, (store) => store.quotaSamples().length), 2)
  assert.doesNotMatch(dry + first + second + await cli('status'), /claude-one/)
  writeFileSync(dump, '{"error":"unauthorized"}')
  await assert.rejects(cli('import', dump, '--apply'), /has no samples/)
})
