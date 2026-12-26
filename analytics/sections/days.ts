// analytics/sections/days.ts — the sections about his own days: habits, sleep, tasks,
// shipped, development and spending.
import { addDays, isDayKey, weekdayOf } from '../../dates/day-keys.ts'
import { daysAfter } from '../range.ts'
import type { DateRange } from '../range.ts'
import { createReport } from '../report.ts'
import type { Section, Sources } from '../sources.ts'
import { earliest, latest, places } from '../sources.ts'

const COUNT = { digits: 0 }
const weekend = (day: string) => [0, 6].includes(weekdayOf(day))

export const habits: Section = (range, { input }) => {
  const all: any[] = input.habits?.habits || []
  const entries: Record<string, Record<string, any>> = input.habits?.entries || {}
  const days = Object.keys(entries).sort()
  // A group has no entries of its own: its sub-habits are counted, each once.
  const groups = new Set(all.filter((h) => h.parentId && !h.archived).map((h) => h.parentId))
  const single = all.filter((h) => !groups.has(h.id))
  const first = new Map<string, string>()
  for (const day of days) for (const [id, e] of Object.entries(entries[day])) if ((e.count > 0 || e.skipped || Number.isFinite(e.value)) && !first.has(id)) first.set(id, day)
  const report = createReport(range, {
    since: earliest(...single.map((h) => first.get(h.id))),
    basis: 'complete-days',
    note: 'A habit counts from the first day it was logged. A day nothing was logged for it is 0. Daily habits kept leaves today out until it is over.',
  })
  const done = report.series('done', 'Habits done', 'habits', COUNT)
  const rate = report.series('rate', 'Daily habits kept', 'percent', { kind: 'mean', digits: 1 })
  for (const h of single) {
    const since = first.get(h.id)
    if (!since) continue
    const split = { weekday: { done: 0, days: 0 }, weekend: { done: 0, days: 0 } }
    const row = report.row('habits', h.id, h.name, 'times', {
      ...COUNT, values: true, since,
      extra: { cadence: h.cadence, target: h.target, color: h.color, archived: !!h.archived, parentId: h.parentId ?? null, ...(h.cadence === 'daily' ? split : {}) },
    })
    for (const day of days) {
      const count = entries[day][h.id]?.count || 0
      if (!count) continue
      row.add(day, count)
      done.add(day, 1)
    }
    if (h.cadence !== 'daily') continue
    const until = h.archived ? days.findLast((d) => entries[d][h.id]) : range.today
    for (let day = since > (range.previous?.from ?? range.from) ? since : range.previous?.from ?? range.from; day <= range.to && day <= until!; day = addDays(day, 1)) {
      // Today is not over: a habit still to do is not one that slipped.
      if (day === range.today) continue
      const kept = (entries[day]?.[h.id]?.count || 0) >= h.target
      rate.add(day, kept ? 100 : 0)
      if (day < range.from) continue
      const part = split[weekend(day) ? 'weekend' : 'weekday']
      part.days += 1
      if (kept) part.done += 1
    }
  }
  for (const h of single) {
    if (!h.metric) continue
    const line = { kind: 'mean' as const, digits: 2, values: true, extra: { unit: h.metric.unit || '', color: h.color } }
    for (const day of days) if (Number.isFinite(entries[day][h.id]?.value)) report.row('metrics', h.id, h.metric.label || h.name, h.metric.unit || '', line).add(day, entries[day][h.id].value)
  }
  return report.done()
}

/** Minutes from the midnight a night ends after: 23:30 the evening before is −30. */
function clockMinutes(stamp: string, wakeDay: string) {
  const [day, time] = stamp.split('T')
  const [h, m] = time.split(':').map(Number)
  return daysAfter(wakeDay, day) * 24 * 60 + h * 60 + m
}

export const sleep: Section = (range, { input }) => {
  const entries: Record<string, Record<string, any>> = input.habits?.entries || {}
  const id = input.sleepHabit
  const nights = Object.keys(entries).sort().filter((day) => {
    const e = id && entries[day][id]
    return e && (Number.isFinite(e.value) || Object.keys(e.parts || {}).length || e.window)
  })
  const kept = new Set(nights)
  const report = createReport(range, {
    since: nights[0] ?? null, recorded: (day) => kept.has(day),
    note: 'Averages over the nights that were recorded, each on the day it is filed under.',
  })
  const mean = { kind: 'mean' as const, digits: 2 }
  const asleep = report.series('asleep', 'Time asleep', 'hours', mean)
  const bed = report.series('bedtime', 'Bedtime', 'minutes from midnight', { ...mean, digits: 0 })
  const wake = report.series('wake', 'Wake time', 'minutes from midnight', { ...mean, digits: 0 })
  const score = report.series('score', 'Sleep score', 'percent', { ...mean, digits: 1 })
  const recovery = report.series('recovery', 'Recovery', 'percent', { ...mean, digits: 1 })
  const byWeekday = Array.from({ length: 7 }, (_, i) => ({ weekday: (i + 1) % 7, nights: 0, total: 0 }))
  const inRange = new Set(range.dates)
  for (const day of nights) {
    const { value, parts = {}, stats = {}, window } = entries[day][id]
    const { awake: _awake, ...stages } = parts
    if (Object.keys(stages).length) {
      const hours = Object.values<number>(stages).reduce((a, b) => a + b, 0) / 60
      asleep.add(day, hours)
      if (inRange.has(day)) { const w = byWeekday[(weekdayOf(day) + 6) % 7]; w.nights += 1; w.total += hours }
    }
    if (window) {
      const woke = window.end.slice(0, 10)
      bed.add(day, clockMinutes(window.start, woke))
      wake.add(day, clockMinutes(window.end, woke))
    }
    if (Number.isFinite(value)) score.add(day, value)
    if (Number.isFinite(stats.recovery)) recovery.add(day, stats.recovery)
  }
  report.breakdowns.weekdays = byWeekday.map(({ weekday, nights: n, total }) => ({ weekday, nights: n, hours: n ? Math.round((total / n) * 100) / 100 : null }))
  return report.done()
}

export const tasks: Section = (range, sources) => {
  const { clock, input } = sources
  const db = sources.todos()
  const rows = (db?.prepare(`SELECT created_at AS made, completed_at AS done, outcome, due_date AS due, folder_id AS folder, rolled_from AS rolled, archived_at AS archived
    FROM todos WHERE deleted_at IS NULL`).all() || []) as any[]
  const place = places(input.projects)
  const report = createReport(range, {
    since: earliest(...rows.map((t) => clock(Date.parse(t.made)).day)),
    note: 'Deleted tasks are not counted. The next round of a repeating task counts when it is finished, not as one added.',
  })
  const added = report.series('added', 'Added', 'tasks', COUNT)
  const finished = report.series('finished', 'Finished', 'tasks', COUNT)
  const dropped = report.series('notDoing', 'Decided against', 'tasks', COUNT)
  const onTime = report.series('onTime', 'Finished by the due day', 'tasks', COUNT)
  const late = report.series('late', 'Finished late', 'tasks', COUNT)
  const lateBy = report.series('lateBy', 'Days late, typical', 'days', { kind: 'median', digits: 1 })
  const took = report.series('daysToFinish', 'Days to finish, typical', 'days', { kind: 'median', digits: 2 })
  let open = 0
  let overdue = 0
  for (const t of rows) {
    const made = clock(Date.parse(t.made))
    if (!t.rolled) added.add(made.day, 1, made)
    if (!t.done) {
      if (!t.archived) { open += 1; if (t.due && t.due < range.today) overdue += 1 }
      continue
    }
    const done = clock(Date.parse(t.done))
    if (t.outcome === 'not_doing') { dropped.add(done.day, 1, done); continue }
    finished.add(done.day, 1, done)
    took.add(done.day, Math.max(0, Date.parse(t.done) - Date.parse(t.made)) / 86_400_000, done)
    report.row('folders', t.folder || 'personal', place.name(t.folder, 'Personal'), 'tasks', { ...COUNT, values: true }).add(done.day, 1, done)
    if (!t.due) continue
    const days = daysAfter(t.due, done.day)
    ;(days > 0 ? late : onTime).add(done.day, 1, done)
    if (days > 0) lateBy.add(done.day, days, done)
  }
  report.breakdowns.now = { open, overdue }
  return report.done()
}

const MAX_ITEMS = 500
const HOUR = 3_600_000

/**
 * What GitHub answered. Days it did not answer for are null on the lines made with `github`;
 * the section's own days reach back to `also`, the first of another source beside it.
 */
function pullReport(range: DateRange, { clock, input }: Sources, extra: string, also: string | null = null) {
  const { pulls = [], since = null, failed = [], hidden = [], groups = [] } = input.shipped || {}
  const unread = (day: string) => failed.some((f: any) => day >= f.from && day <= f.to)
  const github = { since, recorded: (day: string) => !unread(day) }
  const report = createReport(range, {
    since: earliest(since, also), recorded: (day) => (!!since && day >= since && !unread(day)) || (!!also && day >= also),
    note: [failed.length ? 'GitHub did not answer for every day; on those, pull requests are not recorded.' : '', extra].filter(Boolean).join(' ') || null,
  })
  const away = new Set(hidden)
  // A day either side of a refused stretch counts as unread too, whatever is known of it.
  const known = pulls.map((p: any) => ({ ...p, ...clock(Date.parse(p.mergedAt)), hidden: away.has(p.repo) })).filter((p: any) => !unread(p.day))
  return { report, github, pulls: known, groups }
}

export const development: Section = (range, sources) => {
  const { report, pulls, groups } = pullReport(range, sources, 'Repositories hidden on the Dev page are listed but left out of the total.')
  const merged = report.series('merged', 'Pull requests merged', 'pull requests', COUNT)
  for (const p of pulls) {
    if (!p.hidden) merged.add(p.day, 1, p)
    report.row('repos', p.repo, p.repo, 'pull requests', { ...COUNT, values: true, extra: p.hidden ? { hidden: true } : {} }).add(p.day, 1, p)
  }
  report.breakdowns.groups = groups
  return report.done()
}

export const shipped: Section = (range, sources) => {
  const { clock } = sources
  const inRange = new Set(range.dates)
  const db = sources.todos()
  const rows = (db?.prepare('SELECT id, title, created_at AS made, completed_at AS done, outcome FROM todos WHERE deleted_at IS NULL').all() || []) as any[]
  const tasksSince = earliest(...rows.map((t) => clock(Date.parse(t.made)).day))
  const { report, github, pulls } = pullReport(range, sources, 'Pull requests you merged, whoever wrote them. Repositories hidden on the Dev page are left out.', tasksSince)
  const merged = report.series('merged', 'Pull requests merged', 'pull requests', { ...COUNT, ...github })
  const lead = report.series('hoursOpen', 'Hours from opened to merged, typical', 'hours', { kind: 'median', digits: 2, ...github })
  const finished = report.series('tasks', 'Tasks finished', 'tasks', { ...COUNT, since: tasksSince })
  const items: any[] = []
  for (const p of pulls) {
    if (p.hidden) continue
    merged.add(p.day, 1, p)
    if (p.createdAt) lead.add(p.day, Math.max(0, Date.parse(p.mergedAt) - Date.parse(p.createdAt)) / HOUR, p)
    report.row('repos', p.repo, p.repo, 'pull requests', { ...COUNT, values: true, ...github }).add(p.day, 1, p)
    if (inRange.has(p.day)) items.push({ kind: 'pull', at: p.mergedAt, day: p.day, title: p.title, repo: p.repo, number: p.number, url: p.url })
  }
  for (const t of rows) {
    if (!t.done || t.outcome === 'not_doing') continue
    const done = clock(Date.parse(t.done))
    finished.add(done.day, 1, done)
    if (inRange.has(done.day)) items.push({ kind: 'task', at: t.done, day: done.day, title: t.title, id: t.id })
  }
  items.sort((a, b) => b.at.localeCompare(a.at))
  report.breakdowns.items = items.slice(0, MAX_ITEMS)
  report.breakdowns.itemsLeftOut = Math.max(0, items.length - MAX_ITEMS)
  return report.done()
}

export const spending: Section = (range, { input, clock }) => {
  // Money reads a connection every six hours, so one that works always reaches yesterday: what
  // has not come in yet today leaves nothing short, and one that ends sooner has stopped.
  const yesterday = addDays(range.today, -1)
  const { transactions = [], accounts = [], institutions = [] } = input.finance || {}
  // Posted dollars out, as Money's cash flow counts them: moving money between accounts and
  // investing is not spending, and a refund is money in.
  const counted = transactions.filter((t: any) => !t.pending && !t.transfer && !t.investment && t.currency === 'USD' && isDayKey(t.date))
  const ownerOf = new Map(accounts.map((a: any) => [a.id, a.institutionId]))
  // A login with nothing counted has no spending to be missing. One that has is there from its first
  // row of any kind but a trade: transfers come in the same feed, trades in one of their own that goes back further.
  const counts = new Set(counted.map((t: any) => ownerOf.get(t.accountId)))
  const logins = institutions.filter((i: any) => counts.has(i.id)).map((i: any) => ({
    id: i.id, name: i.name, stale: !!i.stale,
    since: earliest(...transactions.filter((t: any) => ownerOf.get(t.accountId) === i.id && !t.investment && isDayKey(t.date)).map((t: any) => t.date)),
    until: i.lastSync ? clock(Date.parse(i.lastSync)).day : null,
  }))
  const report = createReport(range, {
    since: earliest(...logins.map((i: any) => i.since)),
    until: latest(...logins.map((i: any) => i.until)),
    basis: 'complete-days',
    note: ['Posted transactions in dollars. The last few days fill in as they post, and periods are compared only when every connection has data for both.',
      logins.some((i: any) => i.stale && !(i.until < yesterday)) ? 'A connection has not been read lately, so recent days may be short.' : ''].filter(Boolean).join(' '),
  })
  const both = { compareFrom: latest(...logins.map((i: any) => i.since)), compareUntil: earliest(...logins.map((i: any) => i.until)) }
  const out = report.series('spending', 'Spending', 'usd', both)
  const back = report.series('income', 'Money in', 'usd', both)
  const months = new Map<string, number>()
  for (const t of counted) {
    const amount = Math.round(t.amount * 100) / 100
    if (amount < 0) { back.add(t.date, -amount); continue }
    out.add(t.date, amount)
    report.row('categories', t.category || 'Other', t.category || 'Other', 'usd', { values: true, ...both }).add(t.date, amount)
    if (t.date >= range.from && t.date <= range.to) months.set(t.date.slice(0, 7), (months.get(t.date.slice(0, 7)) || 0) + amount)
  }
  report.breakdowns.months = [...new Set(range.dates.map((d) => d.slice(0, 7)))].map((month) => {
    // Two months are alike only when each covers all its days, on every connection.
    const starts = `${month}-01` < range.from ? range.from : `${month}-01`
    const next = addDays(`${month}-28`, 4).slice(0, 7)
    const last = addDays(`${next}-01`, -1)
    const ends = earliest(last, range.to, yesterday)
    const missing = logins.filter((i: any) => i.since > starts || (i.until && i.until < ends)).map((i: any) => i.id)
    const whole = range.from <= `${month}-01` && range.to >= last && range.today > last
    const any = range.dates.some((d) => d.startsWith(month) && report.recorded(d))
    return { month, spending: any ? Math.round((months.get(month) || 0) * 100) / 100 : null, complete: whole && !missing.length, missing }
  })
  report.breakdowns.connections = logins
  // A day whose total leaned on an old balance is marked, never passed off as confirmed.
  report.breakdowns.netWorth = (input.finance?.netWorth || []).filter((d: any) => d.date >= range.from && d.date <= range.to)
  return report.done()
}

