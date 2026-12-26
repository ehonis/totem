// analytics/sections/chats.ts — the sections read from the reply rollup (rollup.ts):
// AI usage, models, cost, agent time, connectors and work pattern.
import { currentApp } from '../../mcp/registry/names.ts'
import { displayName } from '../../web/src/connections/names.ts'
import { describeSourceId } from '../../sources/health.ts'
import { weekdayOf } from '../../dates/day-keys.ts'
import { createReport } from '../report.ts'
import type { Section, Sources } from '../sources.ts'
import { dayOf, earliest, places, span } from '../sources.ts'
import { risesTogether } from '../insights.ts'

const COUNT = { digits: 0 }
const COST_NOTE = 'What the replies would cost at API prices, not money paid. Claude and OpenCode report a price; replies on other accounts are counted as unpriced, never estimated.'

const accountName = (sources: Sources, id: string | null) => sources.input.accounts?.[id || ''] || displayName(id) || 'Not recorded'
const modelName = (model: string | null) => model || 'Not recorded'

export const aiUsage: Section = (range, sources) => {
  const { clock } = sources
  const rollup = sources.rollup()
  const tokens = dayOf(clock, rollup.first('tokens'))
  const report = createReport(range, {
    since: dayOf(clock, rollup.first('replies')),
    note: 'Totem’s own chats, totems and voice. Work done in other apps on the same logins is not here.',
  })
  const replies = report.series('replies', 'Replies', 'replies', COUNT)
  const line = (id: string, label: string) => report.series(id, label, 'tokens', { ...COUNT, since: tokens })
  const lines = { input: line('input', 'Input'), cached: line('cached', 'Input read from cache'), output: line('output', 'Output'), reasoning: line('reasoning', 'Output spent thinking') }
  const { from, to } = span(range)
  for (const r of rollup.replies(from, to)) {
    const { day, minute } = clock(r.at)
    replies.add(day, 1, { minute })
    for (const [k, l] of Object.entries(lines)) if (r.stats[k] !== undefined) l.add(day, r.stats[k], { minute })
    report.row('accounts', r.provider || 'unknown', accountName(sources, r.provider), 'replies', { ...COUNT, values: true }).add(day, 1, { minute })
    if (r.stats.output !== undefined) {
      report.row('outputByAccount', r.provider || 'unknown', accountName(sources, r.provider), 'tokens', { ...COUNT, since: tokens }).add(day, r.stats.output, { minute })
      report.row('outputByModel', r.model || 'unknown', modelName(r.model), 'tokens', { ...COUNT, since: tokens }).add(day, r.stats.output, { minute })
    }
  }
  return report.done()
}

export const models: Section = (range, sources) => {
  const { clock } = sources
  const rollup = sources.rollup()
  const place = places(sources.input.projects)
  const tokens = dayOf(clock, rollup.first('tokens'))
  const report = createReport(range, {
    since: dayOf(clock, rollup.first('replies')),
    note: 'Older replies often have no model.',
  })
  const replies = report.series('replies', 'Replies', 'replies', COUNT)
  const unnamed = report.series('unnamed', 'Replies with no model recorded', 'replies', COUNT)
  const matrix = new Map<string, { project: string; label: string; model: string; replies: number }>()
  const inRange = new Set(range.dates)
  const { from, to } = span(range)
  for (const r of rollup.replies(from, to)) {
    if (r.kind === 'compact') continue
    const { day, minute } = clock(r.at)
    const id = r.model || 'unknown'
    const name = modelName(r.model)
    replies.add(day, 1, { minute })
    if (!r.model) unnamed.add(day, 1, { minute })
    report.row('models', id, name, 'replies', { ...COUNT, values: true }).add(day, 1, { minute })
    if (r.model && r.stats.tps !== undefined) report.row('speed', id, name, 'tokens per second', { kind: 'median', digits: 1, since: tokens }).add(day, r.stats.tps, { minute })
    if (r.model && r.stats.ttftMs !== undefined) report.row('firstToken', id, name, 'ms', { kind: 'median', digits: 0, since: tokens }).add(day, r.stats.ttftMs, { minute })
    if (r.model && r.stats.tps !== undefined) report.row('speedReplies', id, name, 'replies', { ...COUNT, since: tokens }).add(day, 1, { minute })
    if (!inRange.has(day)) continue
    const [project, label] = place.ofChat(r)
    const key = `${project}\n${id}`
    const cell = matrix.get(key) || { project, label, model: name, replies: 0 }
    cell.replies += 1
    matrix.set(key, cell)
  }
  report.breakdowns.matrix = [...matrix.values()].sort((a, b) => b.replies - a.replies || a.label.localeCompare(b.label) || a.model.localeCompare(b.model))
  return report.done()
}

export const cost: Section = (range, sources) => {
  const { clock } = sources
  const rollup = sources.rollup()
  const place = places(sources.input.projects)
  const report = createReport(range, { since: dayOf(clock, rollup.first('cost')), note: COST_NOTE })
  const usd = report.series('cost', 'Cost at API prices', 'usd')
  const priced = report.series('priced', 'Replies with a price', 'replies', COUNT)
  const unpriced = report.series('unpriced', 'Replies with no price', 'replies', COUNT)
  const { from, to } = span(range)
  for (const r of rollup.replies(from, to)) {
    const { day, minute } = clock(r.at)
    const amount = r.stats.costUsd
    if (amount === undefined) { unpriced.add(day, 1, { minute }); continue }
    usd.add(day, amount, { minute })
    priced.add(day, 1, { minute })
    const [project, label] = place.ofChat(r)
    report.row('projects', project, label, 'usd', { values: true }).add(day, amount, { minute })
    report.row('models', r.model || 'unknown', modelName(r.model), 'usd', { values: true }).add(day, amount, { minute })
    report.row('accounts', r.provider || 'unknown', accountName(sources, r.provider), 'usd', { values: true }).add(day, amount, { minute })
  }
  return report.done()
}

const MINUTE = 60_000

export const agentTime: Section = (range, sources) => {
  const { clock } = sources
  const rollup = sources.rollup()
  const place = places(sources.input.projects)
  const db = sources.history()
  const jobs = (db?.prepare('SELECT min(day) AS since FROM job_days').get() as { since: string | null } | undefined)?.since ?? null
  const chats = dayOf(clock, rollup.first('duration'))
  const report = createReport(range, {
    since: earliest(chats, jobs),
    basis: 'complete-days',
    note: 'Time from your message to the end of the reply, on the day it began, waiting for you included. Work running side by side is added up, so a day can pass 24 hours. Replies saved without a duration are left out.',
  })
  const from0 = range.previous?.from ?? range.from
  const jobDays = new Map<string, { job: string; status: string; ms: number; runs: number }[]>()
  for (const row of (db?.prepare('SELECT day, job, status, runs, ms FROM job_days WHERE day BETWEEN ? AND ?').all(from0, range.to) || []) as any[]) {
    jobDays.set(row.day, [...(jobDays.get(row.day) || []), row])
  }
  const inChats = report.series('chats', 'Chats', 'minutes', { digits: 1, since: chats })
  const inVoice = report.series('voice', 'Voice', 'minutes', { digits: 1, since: chats })
  // A day without a single run, skipped ones included, is a day Totem was off.
  const inJobs = report.series('jobs', 'Background jobs', 'minutes', { digits: 1, since: jobs, recorded: (day) => jobDays.has(day) })
  const { from, to } = span(range)
  for (const r of rollup.replies(from, to)) {
    // A totem's run posted in its chat is counted as the job it was.
    if (r.kind === 'run' || !r.ms) continue
    const { day, minute } = clock(r.at)
    ;(r.kind === 'voice' ? inVoice : inChats).add(day, r.ms / MINUTE, { minute })
    const [project, label] = place.ofChat(r)
    report.row('projects', project, label, 'minutes', { digits: 1, values: true, since: chats }).add(day, r.ms / MINUTE, { minute })
  }
  for (const [day, rows] of jobDays) for (const row of rows) {
    if (row.status === 'skipped' || !row.ms) continue
    inJobs.add(day, row.ms / MINUTE)
    report.row('jobs', row.job, sources.input.jobs?.[row.job] || displayName(row.job), 'minutes', { digits: 1, values: true, since: jobs, recorded: (d) => jobDays.has(d) }).add(day, row.ms / MINUTE)
  }
  return report.done()
}

export const connectors: Section = (range, sources) => {
  const { clock } = sources
  const rollup = sources.rollup()
  const db = sources.history()
  const runsSince = (db?.prepare('SELECT min(day) AS since FROM source_days').get() as { since: string | null } | undefined)?.since ?? null
  const calls0 = dayOf(clock, rollup.first('tools'))
  const report = createReport(range, {
    since: earliest(calls0, runsSince),
    basis: 'complete-days',
    note: 'Calls are the ones agents made in chats and totem runs. Checks are Totem’s own reads of each source.',
  })
  const from0 = range.previous?.from ?? range.from
  const days = new Map<string, any[]>()
  for (const row of (db?.prepare('SELECT day, source, ok, failed FROM source_days WHERE day BETWEEN ? AND ?').all(from0, range.to) || []) as any[]) {
    days.set(row.day, [...(days.get(row.day) || []), row])
  }
  const kept = { ...COUNT, since: runsSince, recorded: (day: string) => days.has(day) }
  const calls = report.series('calls', 'Calls', 'calls', { ...COUNT, since: calls0 })
  const failed = report.series('failedCalls', 'Failed calls', 'calls', { ...COUNT, since: calls0 })
  const checks = report.series('checks', 'Checks', 'checks', kept)
  const failedChecks = report.series('failedChecks', 'Failed checks', 'checks', kept)
  const { from, to } = span(range)
  for (const r of rollup.tools(from, to)) {
    const { day, minute } = clock(r.at)
    calls.add(day, r.calls, { minute })
    failed.add(day, r.failed, { minute })
    const app = currentApp(r.app)
    const name = displayName(null, app) || app
    report.row('calls', app, name, 'calls', { ...COUNT, values: true, since: calls0 }).add(day, r.calls, { minute })
    report.row('failedCalls', app, name, 'calls', { ...COUNT, values: true, since: calls0 }).add(day, r.failed, { minute })
  }
  for (const [day, rows] of days) for (const row of rows) {
    const name = describeSourceId(row.source).label
    checks.add(day, row.ok + row.failed)
    failedChecks.add(day, row.failed)
    report.row('checks', row.source, name, 'checks', { ...kept, values: true }).add(day, row.ok + row.failed)
    report.row('failedChecks', row.source, name, 'checks', { ...kept, values: true }).add(day, row.failed)
  }
  return report.done()
}

export const workPattern: Section = (range, sources) => {
  const { clock } = sources
  const rollup = sources.rollup()
  const place = places(sources.input.projects)
  const since = dayOf(clock, rollup.first('prompts'))
  const report = createReport(range, { since, note: 'Messages you wrote in chats. Voice, and what totems and finished waits post, are not counted.' })
  const messages = report.series('messages', 'Your messages', 'messages', COUNT)
  const chats = report.series('chats', 'Chats you wrote in', 'chats', COUNT)
  const inRange = new Set(range.dates)
  // Monday first; a weekday's own number of recorded days makes its hours an average, so
  // today waits until it is over.
  const heatmap = Array.from({ length: 7 }, (_, i) => ({ weekday: (i + 1) % 7, days: 0, hours: Array(24).fill(0) as number[] }))
  const row = (day: string) => heatmap[(weekdayOf(day) + 6) % 7]
  for (const day of range.dates) if (report.recorded(day) && day !== range.today) row(day).days += 1
  const perDay = new Map<string, number>()
  const seen = new Set<string>()
  const { from, to } = span(range)
  for (const p of rollup.prompts(from, to)) {
    const { day, hour, minute } = clock(p.at)
    messages.add(day, 1, { minute })
    // Counted at the first message of the day, so an earlier period is cut at this time too.
    if (!seen.has(`${day}\n${p.chat}`)) { seen.add(`${day}\n${p.chat}`); chats.add(day, 1, { minute }) }
    const [project, label] = place.ofChat(p)
    report.row('projects', project, label, 'messages', { ...COUNT, values: true }).add(day, 1, { minute })
    if (!inRange.has(day)) continue
    if (day !== range.today) row(day).hours[hour] += 1
    perDay.set(day, (perDay.get(day) || 0) + 1)
  }
  report.breakdowns.heatmap = heatmap

  const db = sources.todos()
  if (db) {
    const finished = new Map<string, number>()
    let first: string | null = null
    for (const t of db.prepare("SELECT created_at AS made, completed_at AS done, outcome FROM todos WHERE deleted_at IS NULL").all() as any[]) {
      first = earliest(first, clock(Date.parse(t.made)).day)
      if (!t.done || t.outcome === 'not_doing') continue
      const { day } = clock(Date.parse(t.done))
      finished.set(day, (finished.get(day) || 0) + 1)
    }
    const days = range.dates.filter((d) => first && d >= first && report.recorded(d) && d !== range.today && ![0, 6].includes(weekdayOf(d)))
    const insight = risesTogether({
      id: 'busy-chat-days', pairs: days.map((d) => [perDay.get(d) || 0, finished.get(d) || 0]),
      text: (n) => `Over ${n} weekdays, the ones with more chat messages tend to be the ones with more tasks finished. Both may just mean a busy day.`,
    })
    if (insight) report.insights.push(insight)
  }
  return report.done()
}

