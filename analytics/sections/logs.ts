// analytics/sections/logs.ts — the sections read from Totem's append-only logs: tool
// calls and activity.
import { readEvents, timedCall, visitToolCalls } from '../../logs/tool-usage.ts'
import { createReport } from '../report.ts'
import type { Section } from '../sources.ts'
import { dayOf, earliest, span } from '../sources.ts'

const COUNT = { digits: 0 }

export const tools: Section = async (range, { files, clock, input }) => {
  const scope = ['interactive', 'automation'].includes(input.scope) ? input.scope : 'all'
  const { from, to } = span(range)
  const calls: { name: string; source: string; at: number; ms: number | null; failed: boolean }[] = []
  let first: number | null = null
  const { expandedSince, named } = await visitToolCalls(files.usageLog, files.toolLog, range.now, (e, source) => {
    first = Math.min(first ?? e.ts, e.ts)
    if (e.ts < from || e.ts > to) return
    calls.push({ name: e.tool, source, at: e.ts, ms: timedCall(e) ? e.ms : null, failed: e.ok === false })
  })
  const expanded = dayOf(clock, expandedSince)
  const since = dayOf(clock, first)
  const report = createReport(range, {
    since,
    note: expanded && since && since < expanded ? `Before ${expanded} only the calls Totem’s own server answered were logged, so no period is compared with one from before then.` : null,
  })
  const line = { ...COUNT, compareFrom: expanded }
  const all = report.series('calls', 'Calls', 'calls', line)
  const errors = report.series('errors', 'Failed calls', 'calls', line)
  const time = report.series('averageMs', 'Average time', 'ms', { ...line, kind: 'mean' })
  const automatic = report.series('automatic', 'Automatic reads', 'calls', line)
  const extras = new Map<string, { errors: number; averageMs: number | null; hours: number[]; sources: Record<string, number>; elapsed: number; timed: number }>()
  const inRange = new Set(range.dates)
  for (const call of calls) {
    const { day, hour, minute } = clock(call.at)
    const automated = call.source === 'Automation'
    if (automated) automatic.add(day, 1, { minute })
    if ((scope === 'interactive' && automated) || (scope === 'automation' && !automated)) continue
    all.add(day, 1, { minute })
    if (call.failed) errors.add(day, 1, { minute })
    if (call.ms !== null) time.add(day, call.ms, { minute })
    let extra = extras.get(call.name)
    if (!extra) extras.set(call.name, extra = { errors: 0, averageMs: null, hours: Array(24).fill(0), sources: {}, elapsed: 0, timed: 0 })
    report.row('tools', call.name, named(call.name), 'calls', { ...line, values: true, extra: extra as any }).add(day, 1, { minute })
    if (!inRange.has(day)) continue
    if (call.failed) extra.errors += 1
    extra.hours[hour] += 1
    extra.sources[call.source] = (extra.sources[call.source] || 0) + 1
    if (call.ms !== null) { extra.elapsed += call.ms; extra.timed += 1 }
  }
  for (const extra of extras.values()) {
    extra.averageMs = extra.timed ? Math.round(extra.elapsed / extra.timed) : null
    delete (extra as any).elapsed
    delete (extra as any).timed
  }
  return report.done()
}

// Who asked Totem for something, by the channel the request was logged under. A channel
// not named here is a scheduled job: each logs under a name of its own.
const ASKED: Record<string, [string, string]> = {
  web: ['chats', 'Chats'],
  http: ['phone', 'Phone requests'],
  'messages-draft': ['drafts', 'Drafts and edits'],
  'skill-revise': ['drafts', 'Drafts and edits'],
}
const CLIENTS: Record<string, [string, string]> = {
  'totem-gateway': ['agents', 'Tool calls by Totem’s agents'],
  'Totem speaker': ['speaker', 'Speaker requests'],
}
const JOB_NAMES: Record<string, string> = {
  morning: 'Morning briefing', 'plaud-meetings': 'Meeting notes', digest: 'Digest', journal: 'Journal (removed)', 'goals-review': 'Goals review (removed)', job: 'Unnamed job',
}
const DONE: Record<string, [string, string]> = {
  'event.create': ['events', 'Events created'],
  'terminal.command': ['terminal', 'Terminal commands'],
}

export const activity: Section = async (range, sources) => {
  const { files, clock, input } = sources
  const { from, to } = span(range)
  const rows: { line: string; at: number; job?: string; client?: string }[] = []
  let first: number | null = null
  await readEvents(files.usageLog, (e) => {
    if (e.ts > range.now) return
    first = Math.min(first ?? e.ts, e.ts)
    if (e.ts < from || e.ts > to) return
    if (e.channel === 'mcp') return rows.push({ line: CLIENTS[e.client]?.[0] || 'apps', at: e.ts, client: CLIENTS[e.client] ? undefined : e.client || 'Not recorded' })
    if (ASKED[e.channel]) return rows.push({ line: ASKED[e.channel][0], at: e.ts })
    // "Name (scheduled)", cut at 80 characters; a job of its own channel is known by that.
    const named = e.channel === 'job' ? String(e.preview || '').replace(/\s*\([^()]*\)?$/, '').trim() : ''
    rows.push({ line: 'jobs', at: e.ts, job: named || JOB_NAMES[e.channel] || String(e.channel || 'job') })
  })
  let logged: number | null = null
  await readEvents(files.activityLog, (e) => {
    if (e.ts > range.now) return
    logged = Math.min(logged ?? e.ts, e.ts)
    if (DONE[e.kind] && e.ts >= from && e.ts <= to) rows.push({ line: DONE[e.kind][0], at: e.ts })
  })
  // Finished and added tasks come from the task database: the activity log stopped getting them.
  const db = sources.todos()
  const tasks = (db?.prepare('SELECT created_at AS made, completed_at AS done, outcome, rolled_from AS rolled FROM todos WHERE deleted_at IS NULL').all() || []) as any[]
  const tasksSince = earliest(...tasks.map((t) => clock(Date.parse(t.made)).day))
  // A habit counts on the day it was done, not the day it was ticked: a backfill is not a busy evening.
  const entries: Record<string, Record<string, any>> = input.habits?.entries || {}
  const habitDays = Object.keys(entries).filter((d) => Object.values(entries[d]).some((e) => e.count > 0)).sort()
  const usage = dayOf(clock, first)
  const acts = dayOf(clock, logged)
  const report = createReport(range, { since: earliest(usage, acts, tasksSince, habitDays[0]) })
  const lines = new Map<string, ReturnType<typeof report.series>>()
  const line = (id: string, label: string, since: string | null, unit = 'requests', more = {}) => { if (!lines.has(id)) lines.set(id, report.series(id, label, unit, { ...COUNT, since, ...more })) }
  line('chats', 'Chats', usage)
  line('phone', 'Phone requests', usage)
  line('speaker', 'Speaker requests', usage)
  line('apps', 'Connected apps', usage)
  line('agents', 'Tool calls by Totem’s agents', usage)
  line('drafts', 'Drafts and edits', usage)
  line('jobs', 'Background jobs', usage, 'runs')
  line('tasksDone', 'Tasks finished', tasksSince, 'tasks')
  line('tasksAdded', 'Tasks added', tasksSince, 'tasks')
  // Kept by the day, with no time: today's so far are not set against a whole day's.
  line('habits', 'Habits done', habitDays[0] ?? null, 'habits', { basis: 'complete-days' })
  line('events', 'Events created', acts, 'events')
  line('terminal', 'Terminal commands', acts, 'commands')
  const hours = Array(24).fill(0) as number[]
  const inRange = new Set(range.dates)
  for (const row of rows) {
    const { day, hour, minute } = clock(row.at)
    lines.get(row.line)!.add(day, 1, { minute })
    if (row.job) report.row('jobs', row.job, row.job, 'runs', { ...COUNT, values: true, since: usage }).add(day, 1, { minute })
    if (row.client) report.row('clients', row.client, row.client, 'requests', { ...COUNT, since: usage }).add(day, 1, { minute })
    if (inRange.has(day) && ['chats', 'phone', 'speaker'].includes(row.line)) hours[hour] += 1
  }
  for (const t of tasks) {
    const made = clock(Date.parse(t.made))
    if (!t.rolled) lines.get('tasksAdded')!.add(made.day, 1, made)
    if (!t.done || t.outcome === 'not_doing') continue
    const done = clock(Date.parse(t.done))
    lines.get('tasksDone')!.add(done.day, 1, done)
  }
  for (const day of habitDays) lines.get('habits')!.add(day, Object.values(entries[day]).filter((e) => e.count > 0).length)
  report.breakdowns.hours = hours
  return report.done()
}
