// Run with: node --test analytics/sections.test.ts
//
// Every section, worked out by the real worker from small stores in a temp folder: 3pm on
// Wednesday 10 June 2026 in New York.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFleetStore } from '../fleet/store.ts'
import { closeTodoDatabase, openTodoDatabase } from '../todos/db.ts'
import { openHistoryStore } from './history/store.ts'
import { createAnalytics } from './index.ts'
import type { Analytics } from './index.ts'
import { parseRange } from './range.ts'
import type { Report } from './report.ts'
import { SECTIONS } from './sections/index.ts'
import type { Files } from './sources.ts'

const TZ = 'America/New_York'
const NOW = Date.parse('2026-06-10T19:00:00Z')
/** A local time, in summer. */
const at = (day: string, time = '12:00') => Date.parse(`${day}T${time}:00-04:00`)
const iso = (day: string, time?: string) => new Date(at(day, time)).toISOString()

let dir = ''
let analytics: Analytics
const inputs: Record<string, any> = {}

const filesIn = (root: string): Files => ({
  threads: join(root, 'threads'), rollup: join(root, 'rollup.db'), usageLog: join(root, 'usage.jsonl'), toolLog: join(root, 'tools.jsonl'),
  activityLog: join(root, 'activity.jsonl'), todos: join(root, 'todos.db'), history: join(root, 'history.db'),
  fleetConfig: join(root, 'fleet.json'), fleetHistory: join(root, 'fleet-history.json'),
})
const start = (files: Files, given: Record<string, any>) => createAnalytics({
  files, tz: TZ, inputs: Object.fromEntries(Object.keys(SECTIONS).map((s) => [s, (_range: any, query: URLSearchParams) => ({ ...given, scope: query.get('scope') })])),
})
const ask = (from: string, to: string, section: string, { query = '', on = analytics, now = NOW }: { query?: string; on?: Analytics; now?: number } = {}): Promise<Report> =>
  on.report(section, parseRange({ from, to, compare: 'previous' }, { now, tz: TZ }), new URLSearchParams(query))

const line = (report: Report, id: string) => report.series.find((s) => s.id === id)!
const rows = (report: Report, name: string) => report.breakdowns[name] as any[]
const brief = (report: Report, name: string) => rows(report, name).map((r) => [r.id, r.label, r.total])
const jsonl = (file: string, lines: object[]) => writeFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(''))

const reply = (id: string, when: number, more: Record<string, any> = {}) => ({ id, role: 'assistant', createdAt: when, provider: 'claude', model: 'opus', status: 'done', durationMs: 60_000, parts: [], ...more })
const asked = (id: string, when: number, more: Record<string, any> = {}) => ({ id, role: 'user', createdAt: when, parts: [{ type: 'text', text: 'private words' }], ...more })
const claude = (costUsd: number, apiMs: number, output: number) => ({ input: 10, cached: 1000, output, costUsd, apiMs, ttftMs: 900, tps: 1 })

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'totem-analytics-sections-'))
  const files = filesIn(dir)
  mkdirSync(files.threads)
  const chat = (thread: any) => writeFileSync(join(files.threads, `${thread.id}.json`), JSON.stringify(thread))
  chat({
    id: 'c1', projectId: 'inside', messages: [
      asked('u1', at('2026-06-08', '09:10')), reply('a1', at('2026-06-08', '09:11'), { stats: claude(0.5, 10_000, 500) }),
      asked('u2', at('2026-06-09', '10:00')), reply('a2', at('2026-06-09', '10:01'), {
        stats: claude(0.75, 15_000, 500), durationMs: 120_000,
        parts: [{ type: 'steer', id: 's1', text: 'and this', createdAt: at('2026-06-09', '10:02') }, { type: 'tool', server: 'mcp-gmail', name: 'search' }, { type: 'tool', server: 'mcp-gmail', name: 'read', status: 'error' }, { type: 'tool', name: 'Read' }],
      }),
      // Not his words, and not a reply worth a speed.
      asked('u3', at('2026-06-09', '11:00'), { command: 'compact' }), reply('a3', at('2026-06-09', '11:00'), { stats: claude(0.8, 16_000, 20) }),
      asked('u4', at('2026-06-09', '12:00'), { wake: { id: 'w' } }), asked('u5', at('2026-06-09', '12:05'), { inbox: { id: 'i' } }),
      reply('a5', at('2026-06-10', '14:00'), { status: 'streaming' }),
    ],
  })
  chat({ id: 'c2', messages: [asked('u1', at('2026-06-09', '23:50')), reply('a1', at('2026-06-09', '23:51'), { provider: 'codex', model: undefined, stats: { output: 40 } })] })
  chat({ id: 'voice', kind: 'voice', messages: [asked('u1', at('2026-06-09', '07:00')), reply('a1', at('2026-06-09', '07:00'), { model: undefined, durationMs: 30_000 })] })
  chat({ id: 'totem-brief', messages: [reply('r1', at('2026-06-09', '06:00'), { run: true, durationMs: 300_000, stats: { output: 7, costUsd: 0.1 }, parts: ['threads', 'chats'].map((server) => ({ type: 'tool', server, name: 'list' })) })] })

  const todos = openTodoDatabase({ file: files.todos })
  const add = todos.prepare(`INSERT INTO todos (area, id, title, created_at, updated_at, completed_at, status, outcome, due_date, folder_id, rolled_from, deleted_at, archived_at)
    VALUES ('Personal', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  const task = (id: string, made: string, done: string | null, more: Record<string, any> = {}) =>
    add.run(id, `Task ${id}`, made, made, done, done ? 'done' : 'todo', done ? more.outcome ?? 'completed' : null, more.due ?? null, more.folder ?? null, more.rolled ?? null, more.deleted ?? null, more.archived ?? null)
  task('t1', iso('2026-06-05', '09:00'), iso('2026-06-08', '09:00'), { due: '2026-06-08', folder: 'inside' })
  task('t2', iso('2026-06-08', '09:00'), iso('2026-06-09', '23:30'), { due: '2026-06-07' })
  task('t3', iso('2026-06-08', '10:00'), iso('2026-06-09', '10:00'), { outcome: 'not_doing' })
  task('t4', iso('2026-06-09', '10:00'), null, { due: '2026-06-01' })
  task('t5', iso('2026-06-09', '10:00'), null, { rolled: 't1' })
  task('t6', iso('2026-06-09', '10:00'), iso('2026-06-09', '11:00'), { deleted: iso('2026-06-09', '12:00') })
  closeTodoDatabase(todos)

  const history = openHistoryStore({ file: files.history, tz: TZ })
  const reading = history.db.prepare('INSERT INTO quota_readings (series, ts, used, reset_at, minutes, active) VALUES (?, ?, ?, ?, ?, 1)')
  const series = (id: number, account: string, window: string) => history.db.prepare('INSERT INTO quota_series (id, account, window_id) VALUES (?, ?, ?)').run(id, account, window)
  series(1, 'claude:proxy:one', '5h')
  series(2, 'claude:proxy:two', '5h')
  // One is spent from 10pm on the 8th to its reset at 2am; two from 11pm to 1am. Nothing on the 7th.
  for (let t = at('2026-06-06', '12:00'); t <= at('2026-06-06', '13:00'); t += 600_000) for (const s of [1, 2]) reading.run(s, t, 0, at('2026-06-06', '15:00'), 300)
  for (let t = at('2026-06-08', '21:00'); t <= at('2026-06-10', '14:50'); t += 600_000) {
    const [r1, r2] = [at('2026-06-09', '02:00'), at('2026-06-09', '01:00')]
    reading.run(1, t, t < at('2026-06-08', '22:00') ? 60 : t < r1 ? 100 : 5, t < r1 ? r1 : null, 300)
    reading.run(2, t, t < at('2026-06-08', '23:00') ? 80 : t < r2 ? 100 : 5, t < r2 ? r2 : null, 300)
  }
  const jobs = history.db.prepare('INSERT INTO job_days (day, job, status, runs, ms) VALUES (?, ?, ?, ?, ?)')
  jobs.run('2026-06-07', 'brief', 'ok', 1, 120_000)
  jobs.run('2026-06-09', 'brief', 'ok', 2, 180_000)
  jobs.run('2026-06-09', 'other', 'skipped', 4, 0)
  const sources = history.db.prepare('INSERT INTO source_days (day, source, ok, failed, ms, rows) VALUES (?, ?, ?, ?, 0, 0)')
  sources.run('2026-06-08', 'strava', 3, 0)
  sources.run('2026-06-09', 'strava', 2, 1)
  history.close()

  jsonl(files.usageLog, [
    { ts: at('2026-06-07', '08:00'), channel: 'web', ok: true, ms: 5, preview: 'x' },
    { ts: at('2026-06-09', '09:00'), channel: 'web', ok: true, ms: 5 },
    { ts: at('2026-06-09', '09:30'), channel: 'http', ok: true, ms: 5 },
    { ts: at('2026-06-09', '04:00'), channel: 'job', ok: true, ms: 5, preview: 'Morning brief (scheduled)' },
    { ts: at('2026-06-09', '05:00'), channel: 'plaud-meetings', ok: true, ms: 5 },
    { ts: at('2026-06-09', '05:00'), channel: 'something-new', ok: true, ms: 5 },
    { ts: at('2026-06-08', '10:00'), channel: 'mcp', client: 'Claude', tool: 'totem_tasks_list', ok: true, ms: 40 },
    { ts: at('2026-06-08', '10:00'), channel: 'mcp', client: 'totem-gateway', tool: 'totem_get_tasks', ok: false, ms: 60 },
  ])
  jsonl(files.toolLog, [
    { ts: at('2026-06-09', '10:01'), tool: 'gmail__search', source: 'Chat', ok: true, ms: 100 },
    { ts: at('2026-06-09', '10:01'), tool: 'gmail__search', source: 'Chat', ok: false, ms: 300 },
    { ts: at('2026-06-09', '10:02'), tool: 'ask_questions', source: 'Chat', ok: true, ms: 900_000 },
    { ts: at('2026-06-09', '10:03'), tool: 'gmail__search', source: 'Automation', ok: true, ms: 10 },
  ])
  jsonl(files.activityLog, [
    { ts: at('2026-06-09', '10:00'), kind: 'event.create' }, { ts: at('2026-06-09', '10:00'), kind: 'terminal.command' }, { ts: at('2026-06-09', '10:00'), kind: 'todo.complete' },
  ])

  const hour = (day: string, time: string) => String(at(day, time) / 3_600_000)
  writeFileSync(files.fleetConfig, JSON.stringify({ rateCents: 20, devices: { a: { name: 'Server' }, gone: { hidden: true } } }))
  writeFileSync(files.fleetHistory, JSON.stringify({
    a: { hostname: 'a', hours: { [hour('2026-06-07', '10:00')]: [1, 500], [hour('2026-06-09', '23:00')]: [1, 1000], [hour('2026-06-10', '01:00')]: [1, 250] } },
    b: { hostname: 'laptop', hours: { [hour('2026-06-09', '12:00')]: [1, 100] } },
    gone: { hostname: 'old', hours: { [hour('2026-06-09', '12:00')]: [1, 9999] } },
  }))

  Object.assign(inputs, {
    projects: [{ id: 'top', name: 'Garden' }, { id: 'inside', name: 'Beds', parentId: 'top' }],
    accounts: { claude: 'Claude', codex: 'Codex' }, logins: { 'claude:proxy:one': 'Login one' }, jobs: { brief: 'Morning brief' },
    sleepHabit: 'sleep',
    habits: {
      habits: [
        { id: 'read', name: 'Read', cadence: 'daily', target: 1, parentId: 'evening' },
        { id: 'evening', name: 'Evening', cadence: 'daily', target: 1 },
        { id: 'run', name: 'Run', cadence: 'weekly', target: 2, metric: { label: 'Miles', unit: 'mi' } },
        { id: 'sleep', name: 'Sleep', cadence: 'daily', target: 1, metric: { source: 'whoop-sleep', unit: '%' } },
        { id: 'never', name: 'Never', cadence: 'daily', target: 1 },
      ],
      entries: {
        '2026-06-04': { read: { count: 1 } },
        '2026-06-06': { read: { count: 1 }, evening: { count: 1 } },
        '2026-06-08': { read: { count: 2 }, run: { count: 1, value: 3 }, sleep: { count: 1, value: 80, stats: { recovery: 60 }, parts: { deep: 90, light: 270, awake: 45 }, window: { start: '2026-06-08T23:30', end: '2026-06-09T06:45' } } },
        '2026-06-09': { read: { count: 0, skipped: true }, run: { count: 1, value: 5 }, sleep: { count: 1, value: 90, parts: { deep: 60, light: 360 }, window: { start: '2026-06-10T00:30', end: '2026-06-10T07:15' } } },
      },
    },
    shipped: {
      since: '2026-01-05', failed: [{ from: '2026-06-05', to: '2026-06-06' }], hidden: ['o/hidden'], groups: [{ name: 'Mine', repos: ['o/a'] }],
      pulls: [
        { repo: 'o/a', number: 1, title: 'One', url: 'u1', mergedAt: iso('2026-06-08', '12:00'), createdAt: iso('2026-06-08', '10:00') },
        { repo: 'o/a', number: 2, title: 'Two', url: 'u2', mergedAt: iso('2026-06-09', '23:30'), createdAt: iso('2026-06-09', '19:30') },
        { repo: 'o/hidden', number: 3, title: 'Three', url: 'u3', mergedAt: iso('2026-06-09', '12:00') },
      ],
    },
    finance: {
      institutions: [{ id: 'bank', name: 'Bank', lastSync: iso('2026-06-10', '08:00') }, { id: 'card', name: 'Card', lastSync: iso('2026-06-10', '08:00'), stale: true }],
      accounts: [{ id: 'a', institutionId: 'bank' }, { id: 'b', institutionId: 'card' }],
      transactions: [
        { accountId: 'a', date: '2026-04-20', amount: 10, currency: 'USD', category: 'Food' },
        { accountId: 'a', date: '2026-05-04', amount: 30.1, currency: 'USD', category: 'Food' },
        { accountId: 'b', date: '2026-05-10', amount: 20.2, currency: 'USD', category: 'Travel' },
        { accountId: 'b', date: '2026-06-08', amount: 5, currency: 'USD', category: 'Food' },
        { accountId: 'a', date: '2026-06-08', amount: -100, currency: 'USD', category: 'Income' },
        { accountId: 'a', date: '2026-06-08', amount: 900, currency: 'USD', transfer: true }, { accountId: 'a', date: '2026-06-08', amount: 900, currency: 'USD', investment: true },
        { accountId: 'a', date: '2026-06-08', amount: 900, currency: 'USD', pending: true }, { accountId: 'a', date: '2026-06-08', amount: 900, currency: 'EUR' },
      ],
      netWorth: [{ date: '2026-06-01', netWorth: 1, estimate: false }, { date: '2026-06-08', netWorth: 2, estimate: true }],
    },
  })
  analytics = start(files, inputs)
})

after(async () => {
  await analytics?.close()
  if (dir) rmSync(dir, { recursive: true, force: true })
})

test('AI usage: replies and tokens per day, by account, from the first reply on', async () => {
  const out = await ask('2026-06-07', '2026-06-09', 'ai-usage')
  assert.equal(out.coverage.since, '2026-06-08')
  assert.deepEqual(line(out, 'replies').values, [null, 1, 5])
  assert.deepEqual(line(out, 'output').values, [null, 500, 567])
  assert.deepEqual(brief(out, 'accounts'), [['claude', 'Claude', 5], ['codex', 'Codex', 1]])
  assert.equal(line(out, 'replies').previousTotal, null, 'the three days before were never recorded')
})

test('cost: what each reply cost, not what its session had come to, with unpriced replies counted apart', async () => {
  const out = await ask('2026-06-08', '2026-06-09', 'cost')
  // Saved as 0.50, 0.75 and 0.80 in one session: 0.80 altogether, not 2.05.
  assert.deepEqual(line(out, 'cost').values, [0.5, 0.4])
  assert.deepEqual([line(out, 'cost').total, line(out, 'priced').total, line(out, 'unpriced').total], [0.9, 4, 2])
  assert.deepEqual(brief(out, 'projects'), [['inside', 'Garden › Beds', 0.8], ['totems', 'Totems', 0.1]])
  assert.match(out.coverage.note!, /API prices/)
  assert.doesNotMatch(JSON.stringify(out), /spent/i)
})

test('models: speed over each reply\'s own model time, and what ran where', async () => {
  const out = await ask('2026-06-08', '2026-06-09', 'models')
  assert.deepEqual(brief(out, 'models'), [['opus', 'opus', 3], ['unknown', 'Not recorded', 2]])
  // 500 tokens over 10 s, then 500 over the 5 s the total rose by; the compaction is no reply.
  assert.deepEqual(rows(out, 'speed').map((r) => [r.id, r.unit, r.total]), [['opus', 'tokens per second', 75]])
  assert.equal(rows(out, 'speedReplies')[0].total, 2)
  assert.deepEqual((out.breakdowns.matrix as any[]).map((c) => [c.project, c.model, c.replies]), [['inside', 'opus', 2], ['home', 'Not recorded', 1], ['totems', 'opus', 1], ['voice', 'Not recorded', 1]])
})

test('agent time: chats, voice and jobs, with a totem\'s run counted once, as the job', async () => {
  const out = await ask('2026-06-07', '2026-06-09', 'agent-time')
  assert.deepEqual(line(out, 'chats').values, [null, 1, 4])
  assert.deepEqual(line(out, 'voice').values, [null, 0, 0.5])
  assert.deepEqual(line(out, 'jobs').values, [2, null, 3], 'no run at all on the 8th: Totem was off')
  assert.deepEqual(brief(out, 'jobs'), [['brief', 'Morning brief', 5]])
  assert.equal(out.coverage.since, '2026-06-07')
})

test('connectors: calls by app from the replies, and the sources\' own checks', async () => {
  const out = await ask('2026-06-08', '2026-06-10', 'connectors')
  assert.deepEqual(line(out, 'calls').values, [null, 4, 0])
  assert.equal(line(out, 'failedCalls').total, 1)
  assert.deepEqual(rows(out, 'calls').map((r) => [r.id, r.total]).sort(), [['chats', 2], ['mcp-gmail', 2]], 'an app counted under its old name is the same app')
  assert.deepEqual(line(out, 'checks').values, [3, 3, null])
  assert.equal(line(out, 'failedChecks').total, 1)
  assert.equal(rows(out, 'checks')[0].label, 'Strava')
})

test('work pattern: only the owner\'s own messages, by day and by hour', async () => {
  const out = await ask('2026-06-08', '2026-06-10', 'work-pattern')
  // Two asked and one steered in c1, one in c2; not the compaction, the wake, the inbox card or voice.
  assert.deepEqual(line(out, 'messages').values, [1, 3, 0])
  assert.deepEqual(line(out, 'chats').values, [1, 2, 0])
  const heat = out.breakdowns.heatmap as any[]
  assert.deepEqual(heat.map((r) => [r.weekday, r.days]), [[1, 1], [2, 1], [3, 0], [4, 0], [5, 0], [6, 0], [0, 0]])
  assert.deepEqual([heat[0].hours[9], heat[1].hours[10], heat[1].hours[23]], [1, 2, 1])
  assert.deepEqual(out.insights, [], 'three days say nothing')
  assert.doesNotMatch(JSON.stringify(out), /private words/)
})

test('tools: calls, failures and time, and scopes; no comparison from before the full log began', async () => {
  const out = await ask('2026-06-09', '2026-06-09', 'tools')
  assert.deepEqual([line(out, 'calls').total, line(out, 'errors').total, line(out, 'automatic').total], [4, 1, 1])
  assert.equal(line(out, 'averageMs').total, 137, 'waiting for an answer is not a slow tool')
  const [gmail] = rows(out, 'tools')
  assert.deepEqual([gmail.id, gmail.total, gmail.errors, gmail.averageMs, gmail.sources, gmail.hours[10]], ['gmail__search', 3, 1, 137, { Chat: 2, Automation: 1 }, 3])
  assert.equal(line(out, 'calls').previousTotal, null)
  assert.match(out.coverage.note!, /2026-06-09/)
  const mine = await ask('2026-06-09', '2026-06-09', 'tools', { query: 'scope=interactive' })
  assert.deepEqual([line(mine, 'calls').total, line(mine, 'automatic').total], [3, 1])
  assert.equal(line(await ask('2026-06-09', '2026-06-09', 'tools', { query: 'scope=automation' }), 'calls').total, 1)
})

test('activity: jobs are their own group, and finished tasks come from the task database', async () => {
  const out = await ask('2026-06-08', '2026-06-09', 'activity')
  const total = (id: string) => line(out, id).total
  assert.deepEqual(['chats', 'phone', 'apps', 'agents', 'jobs', 'tasksDone', 'tasksAdded', 'events', 'terminal'].map(total), [1, 1, 1, 1, 3, 2, 3, 1, 1])
  assert.deepEqual(brief(out, 'jobs').map(([id]) => id), ['Meeting notes', 'Morning brief', 'something-new'])
  assert.ok(!out.series.some((s) => /other/i.test(s.label)))
  assert.deepEqual(line(out, 'events').values, [null, 1], 'the activity log begins on the 9th')
  assert.equal((out.breakdowns.hours as number[]).reduce((a, b) => a + b), 2)
})

test('activity: habits so far today are not set against all of yesterday\'s', async () => {
  const root = join(dir, 'morning')
  mkdirSync(root)
  const files = filesIn(root)
  jsonl(files.usageLog, ['2026-06-01', '2026-06-08', '2026-06-09', '2026-06-10'].map((d) => ({ ts: at(d, '08:00'), channel: 'web', ok: true })))
  const list = ['a', 'b', 'c', 'd'].map((id) => ({ id, name: id, cadence: 'daily', target: 1 }))
  const entries: any = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`2026-06-0${i + 1}`, Object.fromEntries(list.map((h) => [h.id, { count: 1 }]))]))
  entries['2026-06-10'] = { a: { count: 1 } }
  const own = start(files, { habits: { habits: list, entries } })
  const now = at('2026-06-10', '09:00')
  try {
    const today = await ask('2026-06-10', '2026-06-10', 'activity', { on: own, now })
    assert.deepEqual([line(today, 'habits').total, line(today, 'habits').previousTotal, line(today, 'habits').basis], [1, null, 'complete-days'])
    assert.deepEqual([today.previous!.basis, line(today, 'chats').previousTotal, line(today, 'chats').basis], ['same-time', 1, undefined], 'what has a time still is compared')
    const days = line(await ask('2026-06-08', '2026-06-10', 'activity', { on: own, now }), 'habits')
    assert.deepEqual([days.total, days.compared, days.previousTotal], [9, 8, 8])
    assert.equal(line(await ask('2026-06-08', '2026-06-09', 'activity', { on: own, now }), 'habits').basis, undefined, 'a range that is over is compared whole')
    // Every habit kept every day until this morning.
    const rate = line(await ask('2026-06-08', '2026-06-10', 'habits', { on: own, now }), 'rate')
    assert.deepEqual([rate.values, rate.total, rate.previousTotal], [[100, 100, null], 100, 100])
  } finally { await own.close() }
})

test('tasks: added and finished from the database, on the local day', async () => {
  const out = await ask('2026-06-07', '2026-06-09', 'tasks')
  assert.deepEqual(line(out, 'added').values, [0, 2, 1])
  assert.deepEqual(line(out, 'finished').values, [0, 1, 1], '11:30pm is still the 9th')
  assert.deepEqual(['notDoing', 'onTime', 'late', 'lateBy'].map((id) => line(out, id).total), [1, 1, 1, 2])
  assert.deepEqual(brief(out, 'folders'), [['inside', 'Garden › Beds', 1], ['personal', 'Personal', 1]])
  assert.deepEqual(out.breakdowns.now, { open: 2, overdue: 1 })
  assert.equal(line(await ask('2026-06-09', '2026-06-09', 'tasks'), 'finished').previousTotal, 1)
})

test('habits: groups are not counted twice, and a habit counts from its first day', async () => {
  const out = await ask('2026-06-06', '2026-06-10', 'habits')
  assert.deepEqual(rows(out, 'habits').map((r) => r.id).sort(), ['read', 'run', 'sleep'])
  const read = rows(out, 'habits').find((r) => r.id === 'read')
  assert.deepEqual([read.values, read.weekday, read.weekend], [[1, 0, 2, 0, 0], { done: 1, days: 2 }, { done: 1, days: 2 }], 'today is not a miss yet')
  assert.deepEqual(rows(out, 'habits').find((r) => r.id === 'run').values, [null, null, 1, 1, 0])
  assert.deepEqual(rows(out, 'metrics').find((r) => r.id === 'run').values, [null, null, 3, 5, null])
})

test('sleep: missing nights are null and never 0, and bedtimes average across midnight', async () => {
  const out = await ask('2026-06-07', '2026-06-10', 'sleep')
  assert.deepEqual(line(out, 'asleep').values, [null, 6, 7, null], 'time awake is not sleep')
  assert.deepEqual([line(out, 'bedtime').values, line(out, 'bedtime').total], [[null, -30, 30, null], 0])
  assert.deepEqual(line(out, 'wake').values, [null, 405, 435, null])
  assert.deepEqual(line(out, 'recovery').values, [null, 60, null, null])
  assert.deepEqual((out.breakdowns.weekdays as any[]).slice(0, 3), [{ weekday: 1, nights: 1, hours: 6 }, { weekday: 2, nights: 1, hours: 7 }, { weekday: 3, nights: 0, hours: null }])
  assert.equal(line(await ask('2026-06-08', '2026-06-09', 'sleep'), 'asleep').previousTotal, null)
})

test('shipped and development: days GitHub did not answer for are null, and hidden repos left out', async () => {
  const dev = await ask('2026-06-05', '2026-06-09', 'development')
  assert.deepEqual(line(dev, 'merged').values, [null, null, 0, 1, 1])
  assert.deepEqual(dev.coverage.gaps, [{ from: '2026-06-05', to: '2026-06-06' }])
  assert.match(dev.coverage.note!, /^GitHub did not answer for every day;/, 'the page offers another try on these words (web/src/analytics/report.ts, refusal)')
  assert.deepEqual(rows(dev, 'repos').map((r) => [r.id, r.total, !!r.hidden]), [['o/a', 2, false], ['o/hidden', 1, true]])
  const out = await ask('2026-06-08', '2026-06-09', 'shipped')
  assert.deepEqual([line(out, 'merged').total, line(out, 'hoursOpen').total, line(out, 'tasks').total], [2, 3, 2])
  assert.equal(line(out, 'merged').previousTotal, null, 'the 6th was not answered')
  assert.deepEqual((out.breakdowns.items as any[]).map((i) => [i.kind, i.title, i.day]), [['pull', 'Two', '2026-06-09'], ['task', 'Task t2', '2026-06-09'], ['pull', 'One', '2026-06-08'], ['task', 'Task t1', '2026-06-08']])
})

test('shipped: tasks count on days GitHub did not answer for, and from before its first pull request', async () => {
  const out = await ask('2026-06-04', '2026-06-09', 'shipped')
  assert.deepEqual(line(out, 'merged').values, [0, null, null, 0, 1, 1])
  assert.deepEqual(line(out, 'tasks').values, [null, 0, 0, 0, 1, 1])
  assert.deepEqual(rows(out, 'repos').map((r) => r.values), [[0, null, null, 0, 1, 1]])
  // One task finished every day from 1 to 9 June, all added on 1 May.
  const root = join(dir, 'shipped')
  mkdirSync(root)
  const files = filesIn(root)
  const db = openTodoDatabase({ file: files.todos })
  const add = db.prepare("INSERT INTO todos (area, id, title, created_at, updated_at, completed_at, status, outcome) VALUES ('Personal', ?, 'x', ?, ?, ?, 'done', 'completed')")
  for (let d = 1; d <= 9; d += 1) add.run(`t${d}`, iso('2026-05-01'), iso(`2026-06-0${d}`), iso(`2026-06-0${d}`))
  closeTodoDatabase(db)
  // Signed out: GitHub knows neither its first day nor any other.
  for (const shipped of [{ pulls: [], since: null, failed: [{ from: '2026-05-20', to: '2026-06-11' }] }, { pulls: [], since: '2026-06-05', failed: [{ from: '2026-06-05', to: '2026-06-06' }] }]) {
    const own = start(files, { shipped })
    try {
      const found = await ask('2026-06-03', '2026-06-09', 'shipped', { on: own })
      assert.equal(found.coverage.since, '2026-05-01')
      assert.deepEqual(found.coverage.gaps, [])
      assert.deepEqual([line(found, 'tasks').total, (found.breakdowns.items as any[]).length], [7, 7])
      assert.equal(line(found, 'tasks').previousTotal, 2)
      assert.deepEqual(line(found, 'merged').values!.slice(0, 4), [null, null, null, null])
      assert.equal(line(found, 'merged').previousTotal, null)
    } finally { await own.close() }
  }
})

test('spending: posted dollars out only, compared once every connection has data', async () => {
  const out = await ask('2026-05-01', '2026-06-10', 'spending')
  assert.deepEqual([line(out, 'spending').total, line(out, 'income').total], [55.3, 100])
  assert.deepEqual(brief(out, 'categories'), [['Food', 'Food', 35.1], ['Travel', 'Travel', 20.2]])
  assert.deepEqual((out.breakdowns.months as any[]), [{ month: '2026-05', spending: 50.3, complete: false, missing: ['card'] }, { month: '2026-06', spending: 5, complete: false, missing: [] }])
  assert.deepEqual((out.breakdowns.netWorth as any[]).map((d) => [d.date, d.estimate]), [['2026-06-01', false], ['2026-06-08', true]])
  assert.match(out.coverage.note!, /not been read lately/)
  // The card only began on 10 May.
  assert.equal(line(await ask('2026-05-12', '2026-05-15', 'spending'), 'spending').previousTotal, null)
  const later = line(await ask('2026-06-08', '2026-06-10', 'spending'), 'spending')
  assert.deepEqual([later.total, later.previousTotal], [5, 0])
})

test('spending: a connection that stopped being read is short from then on, and nothing is compared past it', async () => {
  // 10 dollars a day on the bank from January, 90 on the card while it was read.
  const days = Array.from({ length: 161 }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10))
  const spent = async (from: string, to: string, card: { from?: string; until: string; at?: string }) => {
    const paid = (accountId: string, amount: number, on: string[], category: string) => on.map((date) => ({ accountId, date, amount, currency: 'USD', category }))
    const own = start(filesIn(dir), { finance: {
      institutions: [{ id: 'bank', name: 'Bank', lastSync: iso('2026-06-10', '08:00') }, { id: 'card', name: 'Card', lastSync: iso(card.until, '20:00'), stale: card.until < '2026-06-09' }],
      accounts: [{ id: 'a', institutionId: 'bank' }, { id: 'b', institutionId: 'card' }],
      transactions: [...paid('a', 10, days, 'Food'), ...paid('a', -1, days, 'Income'), ...paid('b', 90, days.filter((d) => d >= (card.from ?? '2026-01-01') && d <= card.until), 'Travel')],
    } })
    try {
      const out = await ask(from, to, 'spending', { on: own })
      const before = [line(out, 'spending'), line(out, 'income'), rows(out, 'categories').find((r) => r.id === 'Food')].map((l) => l.previousTotal)
      return { before, months: (out.breakdowns.months as any[]).map((m) => [m.month.slice(5), m.spending, m.complete, m.missing.join()]), note: out.coverage.note }
    } finally { await own.close() }
  }
  const none = [null, null, null]
  const stopped = { until: '2026-03-20' }
  // Before the month, inside it, and inside the days before.
  assert.deepEqual((await spent('2026-04-01', '2026-04-30', stopped)), { before: none, months: [['04', 300, false, 'card']], note: (await spent('2026-02-01', '2026-02-28', stopped)).note })
  assert.deepEqual((await spent('2026-03-01', '2026-04-30', stopped)).months, [['03', 2110, false, 'card'], ['04', 300, false, 'card']])
  assert.deepEqual((await spent('2026-03-01', '2026-03-31', stopped)).before, none)
  assert.deepEqual((await spent('2026-03-21', '2026-04-19', stopped)).before, none)
  // Up to where it stopped, everything is there.
  assert.deepEqual(await spent('2026-03-01', '2026-03-20', stopped).then((r) => [r.before, r.months[0][3]]), [[2000, 20, 200], ''])
  assert.deepEqual((await spent('2026-02-01', '2026-02-28', stopped)).months, [['02', 2800, true, '']])
  // One that works has not been read yet today, or only this morning.
  for (const until of ['2026-06-09', '2026-06-10']) assert.deepEqual(await spent('2026-05-01', '2026-06-10', { until }).then((r) => [r.before, r.months.map((m) => m[3])]), [[4000, 40, 400], ['', '']])
  // Two days behind is behind, on the first of a month as well.
  assert.deepEqual(await spent('2026-05-01', '2026-06-10', { until: '2026-06-08' }).then((r) => [r.before, r.months.map((m) => m[3])]), [none, ['', 'card']])
  // One that both starts late and stops.
  assert.deepEqual((await spent('2026-01-01', '2026-06-10', { from: '2026-02-10', until: '2026-04-30' })).months.map((m) => m[3]), ['card', 'card', '', '', 'card', 'card'])
})

test('spending: a login with no spending leaves no month short, and one that has some does', async () => {
  const days = Array.from({ length: 161 }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10))
  const until = (last: string) => days.filter((d) => d <= last)
  const [bought, trade, transfer, pending, euros] = [{}, { investment: true }, { transfer: true }, { pending: true }, { currency: 'EUR' }]
  // The bank spends 10 dollars a day from January; the other login has these rows, and was last read then.
  const spent = async (lastSync: string, ...others: [object, string[]][]) => {
    const paid = (accountId: string, on: string[], kind: object) => on.map((date) => ({ accountId, date, amount: 10, currency: 'USD', category: 'Food', ...kind }))
    const own = start(filesIn(dir), { finance: {
      institutions: [{ id: 'bank', name: 'Bank', lastSync: iso('2026-06-10', '08:00') }, { id: 'other', name: 'Other', lastSync: iso(lastSync), stale: lastSync < '2026-06-09' }],
      accounts: [{ id: 'a', institutionId: 'bank' }, { id: 'b', institutionId: 'other' }],
      transactions: [...paid('a', days, bought), ...others.flatMap(([kind, on]) => paid('b', on, kind))],
    } })
    try {
      const out = await ask('2026-04-01', '2026-06-10', 'spending', { on: own })
      const { total, compared, previousTotal } = line(out, 'spending')
      return [total, compared, previousTotal, (out.breakdowns.months as any[]).map((m) => m.missing.join()), (out.breakdowns.connections as any[]).map((c) => c.id), /not been read lately/.test(out.coverage.note!)]
    } finally { await own.close() }
  }
  // 71 days with today, which is not over: its 70 finished days are set against the first 70 before them.
  const alone = [710, 700, 700, ['', '', ''], ['bank'], false]
  for (const kind of [trade, transfer, pending, euros]) {
    // Stopped weeks ago, stopped two days ago, and begun lately.
    assert.deepEqual(await spent('2026-05-01', [kind, until('2026-05-01')]), alone, JSON.stringify(kind))
    assert.deepEqual(await spent('2026-06-08', [kind, until('2026-06-08')]), alone, JSON.stringify(kind))
    assert.deepEqual(await spent('2026-06-10', [kind, ['2026-05-06']]), alone, JSON.stringify(kind))
  }
  // One purchase is enough to count, and to be short once it stops.
  for (const kind of [trade, transfer]) assert.deepEqual((await spent('2026-05-01', [kind, until('2026-05-01')], [bought, ['2026-02-01']])).slice(2), [null, ['', 'other', 'other'], ['bank', 'other'], false], JSON.stringify(kind))
  // Transfers from January show it was read since then, though it first bought something in April. Trades do not.
  assert.deepEqual(await spent('2026-06-10', [transfer, days], [bought, ['2026-04-20']]), [720, 710, 700, ['', '', ''], ['bank', 'other'], false])
  assert.deepEqual((await spent('2026-06-10', [trade, days], [bought, ['2026-04-20']])).slice(2), [null, ['other', '', ''], ['bank', 'other'], false])
})

test('proxy: the day\'s highest reading; a day with none is a gap, not 0%', async () => {
  const out = await ask('2026-06-05', '2026-06-10', 'proxy')
  const one = line(out, 'claude:proxy:one/5h')
  assert.deepEqual(one.values, [null, 0, null, 100, 100, 5])
  assert.match(one.label, /^Login one · /)
  assert.deepEqual(out.coverage.gaps, [{ from: '2026-06-07', to: '2026-06-07' }])
})

test('limits: hits, and the time no login was left, split at midnight', async () => {
  const out = await ask('2026-06-08', '2026-06-09', 'limits')
  assert.deepEqual(line(out, 'hits').values, [2, 0])
  // Both were spent from 11pm to 1am.
  assert.deepEqual(line(out, 'blocked:claude').values, [1, 1])
  assert.deepEqual((out.breakdowns.blocked as any[]).map((b) => [b.from, b.to]), [[at('2026-06-08', '23:00'), at('2026-06-09', '01:00')]])
  assert.deepEqual(rows(out, 'logins').map((r) => [r.id, r.values]), [['claude:proxy:one', [2, 2]], ['claude:proxy:two', [1, 1]]])
  // The stretch began the day before this range.
  assert.deepEqual(line(await ask('2026-06-09', '2026-06-09', 'limits'), 'blocked:claude').values, [1])
})

test('limits: a login that has left has no record after it, not a count of none', async () => {
  const root = join(dir, 'left')
  mkdirSync(root)
  const files = filesIn(root)
  const history = openHistoryStore({ file: files.history, tz: TZ })
  for (const [id, account, until] of [[1, 'claude:proxy:one', '2026-06-10'], [2, 'codex:proxy:two', '2026-06-04']] as const) {
    history.db.prepare("INSERT INTO quota_series (id, account, window_id) VALUES (?, ?, '5h')").run(id, account)
    for (let t = at('2026-06-01'); t <= at(until); t += 3_600_000) history.db.prepare('INSERT INTO quota_readings (series, ts, used, reset_at, minutes, active) VALUES (?, ?, 5, NULL, 300, 1)').run(id, t)
  }
  history.close()
  const own = start(files, {})
  try {
    const out = await ask('2026-06-03', '2026-06-06', 'limits', { on: own })
    assert.deepEqual([line(out, 'blocked:claude').values, line(out, 'blocked:codex').values], [[0, 0, 0, 0], [0, 0, null, null]])
    assert.deepEqual(rows(out, 'logins').map((r) => [r.id, r.values]), [['claude:proxy:one', [0, 0, 0, 0]], ['codex:proxy:two', [0, 0, null, null]]].sort((a: any, b: any) => rows(out, 'logins').findIndex((r) => r.id === a[0]) - rows(out, 'logins').findIndex((r) => r.id === b[0])))
  } finally { await own.close() }
})

test('fleet power: a machine added part way is not read as more power used', async () => {
  const out = await ask('2026-06-09', '2026-06-10', 'fleet-power')
  assert.deepEqual(line(out, 'energy').values, [1.1, 0.25])
  assert.equal(line(out, 'cost').total, 0.27)
  assert.deepEqual(brief(out, 'machines'), [['a', 'Server', 1.25], ['b', 'laptop', 0.1]])
  assert.equal(line(out, 'energy').previousTotal, null)
})

test('fleet power: a machine that fell silent is not read as less power used', async () => {
  const root = join(dir, 'silent')
  mkdirSync(root)
  const files = filesIn(root)
  const read = (from: number, to: number) => ({ hostname: 'm', hours: Object.fromEntries(Array.from({ length: to - from + 1 }, (_, i) => [String((at('2026-05-01') + (from - 1 + i) * 86_400_000) / 3_600_000), [1, 1000]])) })
  const before = async (from: string, to: string, last: number, temporary = false) => {
    // Day numbers from 1 May: 41 is today.
    writeFileSync(files.fleetConfig, JSON.stringify({ devices: { b: { temporary } } }))
    writeFileSync(files.fleetHistory, JSON.stringify({ a: read(1, 41), b: read(1, last) }))
    const own = start(files, {})
    try {
      const out = await ask(from, to, 'fleet-power', { on: own })
      return [line(out, 'energy').previousTotal, line(out, 'cost').previousTotal === null, ...rows(out, 'machines').map((r) => r.previousTotal)]
    } finally { await own.close() }
  }
  assert.deepEqual(await before('2026-06-04', '2026-06-10', 36), [null, true, 7, null], 'the one still read is compared on its own')
  assert.deepEqual(await before('2026-06-04', '2026-06-10', 40), [14, false, 7, null], 'not heard from yet today')
  assert.deepEqual(await before('2026-06-04', '2026-06-10', 20), [7, false, 7], 'in neither period')
  assert.deepEqual(await before('2026-05-22', '2026-05-28', 36), [14, false, 7, 7], 'silent only later')
  assert.deepEqual(await before('2026-06-04', '2026-06-10', 36, true), [14, false, 7, null], 'a temporary machine that left used nothing here')
})

test('fleet power: days nobody measured are not recorded, whatever uptime a machine was credited', async () => {
  const root = join(dir, 'fleet')
  mkdirSync(root)
  const files = filesIn(root)
  // Up since 19 May, first watched at 10am on 6 June, and silent all of the 8th.
  let now = at('2026-06-06', '10:30')
  const fleet = createFleetStore({ file: files.fleetConfig, historyFile: files.fleetHistory, now: () => now })
  await fleet.updateSettings({ enabled: true })
  const run = async (until: number, bootedAt: number) => {
    for (; now < until; now += 30_000) await fleet.report({ id: 'm', hostname: 'm', platform: 'linux', bootedAt, cpu: { total: 5 }, memory: { total: 1, used: 0 }, power: { parts: { cpu: { w: 47.25, measured: true } } } })
  }
  await run(at('2026-06-06', '13:00'), at('2026-05-19'))
  now = at('2026-06-09', '10:00')
  await run(at('2026-06-09', '12:00'), at('2026-06-09', '09:59'))
  await fleet.flush()
  const saved = JSON.parse(readFileSync(files.fleetHistory, 'utf8'))
  assert.ok(Object.values<any>(saved.m.hours).some(([up, wh]) => up && !wh), 'the store credits uptime from before it was watched')
  for (const watchedSince of [saved.m.watchedSince, undefined]) {
    writeFileSync(files.fleetHistory, JSON.stringify({ m: { ...saved.m, watchedSince } }))
    const own = start(files, {})
    try {
      const out = await ask('2026-06-05', '2026-06-09', 'fleet-power', { on: own })
      assert.equal(out.coverage.since, '2026-06-06')
      assert.deepEqual(out.coverage.gaps, [{ from: '2026-06-07', to: '2026-06-08' }])
      for (const { values } of [line(out, 'energy'), rows(out, 'machines')[0]]) assert.deepEqual(values.map((v: any) => v === null ? null : v > 0), [null, true, null, null, true])
      const later = await ask('2026-06-08', '2026-06-09', 'fleet-power', { on: own })
      assert.equal(line(later, 'energy').previousTotal, null, 'the 7th was not measured')
    } finally { await own.close() }
  }
})

test('a finding rests on enough weekdays, or is not said', async () => {
  const root = join(dir, 'insight')
  mkdirSync(join(root, 'threads'), { recursive: true })
  const files = filesIn(root)
  const messages: any[] = []
  const db = openTodoDatabase({ file: files.todos })
  const add = db.prepare("INSERT INTO todos (area, id, title, created_at, updated_at, completed_at, status, outcome) VALUES ('Personal', ?, 'x', ?, ?, ?, 'done', 'completed')")
  for (let i = 0; i < 70; i += 1) {
    const day = new Date(Date.UTC(2026, 3, 1 + i)).toISOString().slice(0, 10)
    for (let n = 0; n <= i % 5; n += 1) {
      messages.push(asked(`u${i}-${n}`, at(day, '10:00')))
      add.run(`t${i}-${n}`, iso('2026-04-01', '00:30'), iso(day), iso(day))
    }
  }
  closeTodoDatabase(db)
  writeFileSync(join(files.threads, 'c.json'), JSON.stringify({ id: 'c', messages }))
  const own = start(files, {})
  try {
    const [insight] = (await ask('2026-04-01', '2026-06-09', 'work-pattern', { on: own })).insights
    assert.equal(insight.n, 50)
    assert.match(insight.text, /50 weekdays.*tend to/)
    assert.deepEqual((await ask('2026-05-20', '2026-06-09', 'work-pattern', { on: own })).insights, [])
  } finally { await own.close() }
})

test('an install with nothing recorded answers every section with nothing, not with zeros', async () => {
  const root = join(dir, 'empty')
  mkdirSync(root)
  const own = start(filesIn(root), {})
  try {
    for (const section of Object.keys(SECTIONS)) {
      const out = await ask('2026-06-01', '2026-06-10', section, { on: own })
      assert.equal(out.coverage.since, null, section)
      assert.deepEqual([out.dates.length, out.previous], [10, null], section)
      for (const s of out.series) assert.deepEqual([s.values!.length, s.values!.every((v) => v === null), s.total, s.previousTotal], [10, true, null, null], `${section}/${s.id}`)
    }
  } finally { await own.close() }
})

test('a store that cannot be read fails its own section and no other', async () => {
  const root = join(dir, 'broken')
  mkdirSync(root)
  const files = filesIn(root)
  writeFileSync(files.todos, 'this is not a database, and it is long enough to be read as a broken header')
  writeFileSync(files.fleetHistory, '{')
  const own = start(files, {})
  try {
    await assert.rejects(ask('2026-06-01', '2026-06-10', 'tasks', { on: own }), /not a database/)
    await assert.rejects(ask('2026-06-01', '2026-06-10', 'fleet-power', { on: own }))
    assert.equal((await ask('2026-06-01', '2026-06-10', 'cost', { on: own })).coverage.since, null)
  } finally { await own.close() }
})
