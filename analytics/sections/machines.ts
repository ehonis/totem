// analytics/sections/machines.ts — the sections read from recorded readings: the quota
// history of the proxy's logins (proxy, limits) and the fleet's power.
//
// Months of quota readings are millions of rows. They are read here, one login's window
// at a time, and only their totals leave the worker.
import { readFileSync } from 'node:fs'
import { SPENT_PCT } from '../../ai-usage/pools.ts'
import { GAP_HOURS, allBlockedIntervals, providerLabel, unionIntervals, windowHits, windowInfo, windowPeriods } from '../../ai-usage/report.ts'
import { addDays } from '../../dates/day-keys.ts'
import { resolveRate } from '../../fleet/pricing.ts'
import { dayStart } from '../range.ts'
import type { DateRange } from '../range.ts'
import { createReport } from '../report.ts'
import type { Section, Sources } from '../sources.ts'
import { dayOf, earliest, latest, span } from '../sources.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const SLOT = 15 * MINUTE

interface Series { id: number; account: string; window: string; provider: string; name: string; since: number; until: number; minutes: number | null }

/** Every login's window with its first and last reading. */
function quotaSeries({ history, input }: Sources): Series[] {
  const rows = (history()?.prepare(`SELECT s.id, s.account, s.window_id AS window,
      (SELECT min(ts) FROM quota_readings WHERE series = s.id) AS since,
      (SELECT max(ts) FROM quota_readings WHERE series = s.id) AS until,
      (SELECT minutes FROM quota_readings WHERE series = s.id ORDER BY ts DESC LIMIT 1) AS minutes
    FROM quota_series s ORDER BY s.account, s.window_id`).all() || []) as any[]
  return rows.filter((r) => r.since).map((r) => ({
    ...r, provider: r.account.split(':')[0],
    name: input.logins?.[r.account] || String(r.account).replace(/^[a-z]+:proxy:/, ''),
  }))
}

export const proxy: Section = (range, sources) => {
  const { clock } = sources
  const all = quotaSeries(sources)
  const { from, to } = span(range)
  const db = sources.history()
  const peaks = db?.prepare(`SELECT (ts / ${SLOT}) AS slot, max(used) AS used FROM quota_readings WHERE series = ? AND ts BETWEEN ? AND ? GROUP BY slot`)
  const days = new Set<string>()
  const readings = all.map((s) => ({ s, slots: (peaks!.all(s.id, from, to) as any[]).map(({ slot, used }) => ({ ...clock(slot * SLOT), used })) }))
  for (const { slots } of readings) for (const { day } of slots) days.add(day)
  const report = createReport(range, {
    since: dayOf(clock, Math.min(...all.map((s) => s.since), Infinity) === Infinity ? null : Math.min(...all.map((s) => s.since))),
    until: dayOf(clock, all.length ? Math.max(...all.map((s) => s.until)) : null),
    recorded: (day) => days.has(day),
    note: 'The highest reading of each limit that day. A day with no reading is not recorded, not 0%.',
  })
  for (const { s, slots } of readings) {
    if (!slots.length) continue
    const info = windowInfo(s.provider, s.window, s.minutes)
    const line = report.series(`${s.account}/${s.window}`, `${s.name} · ${info.label}`, 'percent', {
      kind: 'max', digits: 1, since: dayOf(clock, s.since),
      extra: { account: s.account, name: s.name, provider: s.provider, providerName: providerLabel(s.provider), window: s.window, windowLabel: info.label, scope: info.scope },
    })
    for (const { day, minute, used } of slots) line.add(day, used, { minute })
  }
  return report.done()
}

/** Split a stretch of time over the local days it touches. */
function overDays(intervals: [number, number][], range: DateRange, clock: Sources['clock'], each: (day: string, ms: number) => void) {
  for (const [a, b] of intervals) {
    let start = a
    for (let day = clock(a).day; start < b; day = addDays(day, 1)) {
      const end = Math.min(b, dayStart(addDays(day, 1), range.tz))
      each(day, end - start)
      start = end
    }
  }
}

// A limit reached before the range can still be holding in it, and no window is longer than a week.
const LEAD_DAYS = 8

export const limits: Section = (range, sources) => {
  const { clock } = sources
  const all = quotaSeries(sources)
  const asked = span(range)
  const { from, to } = span(range, LEAD_DAYS)
  const read = sources.history()?.prepare('SELECT ts AS t, used, reset_at AS reset, minutes FROM quota_readings WHERE series = ? AND ts BETWEEN ? AND ? ORDER BY ts')
  const recorded = new Set<string>()
  const report = createReport(range, {
    since: dayOf(clock, all.length ? Math.min(...all.map((s) => s.since)) : null),
    until: dayOf(clock, all.length ? Math.max(...all.map((s) => s.until)) : null),
    recorded: (day) => recorded.has(day),
    basis: 'complete-days',
    note: `Blocked from the first reading at ${SPENT_PCT}% until that window resets; one that ends early counts to its last reading. A model’s own weekly cap is counted as a hit, not as blocked time.`,
  })
  type Login = { account: string; name: string; provider: string; since: number; until: number; hits: { at: number; scope: string; window: string; label: string; until: number }[]; stretches: [number, number][] }
  const logins = new Map<string, Login>()
  for (const s of all) {
    let login = logins.get(s.account)
    if (!login) logins.set(s.account, login = { account: s.account, name: s.name, provider: s.provider, since: s.since, until: s.until, hits: [], stretches: [] })
    login.since = Math.min(login.since, s.since)
    login.until = Math.max(login.until, s.until)
    const rows = read!.all(s.id, from, to) as any[]
    // Months of readings: a reading's day is worked out only once it is past the last one's.
    let midnight = 0
    for (const r of rows) if (r.t >= midnight) { const { day } = clock(r.t); recorded.add(day); midnight = dayStart(addDays(day, 1), range.tz) }
    const info = windowInfo(s.provider, s.window, s.minutes)
    for (const hit of windowHits(windowPeriods(rows, (info.minutes || 300) * MINUTE), { end: to })) {
      login.hits.push({ at: hit.start, scope: info.scope, window: s.window, label: info.label, until: hit.interval[1] })
      if (info.scope === 'all') login.stretches.push(hit.interval as [number, number])
    }
  }
  const hits = report.series('hits', 'Limits reached', 'times', { digits: 0 })
  const providers = new Map<string, Login[]>()
  for (const login of logins.values()) providers.set(login.provider, [...(providers.get(login.provider) || []), login])
  const blocked: any[] = []
  for (const [provider, list] of providers) {
    const label = providerLabel(provider)
    // A login that has left stops counting: it can neither serve nor be blocked. The days after are not recorded.
    const gone = GAP_HOURS * HOUR
    const within = (...of: Login[]) => {
      const last = dayOf(clock, Math.max(...of.map((l) => l.until)) + gone)!
      return { since: dayOf(clock, Math.min(...of.map((l) => l.since))), recorded: (day: string) => day <= last }
    }
    const line = report.series(`blocked:${provider}`, `${label} fully blocked`, 'hours', { digits: 2, ...within(...list), extra: { provider, logins: list.length } })
    const present = unionIntervals(list.map((l) => [l.since, Math.min(to, l.until + gone)]))
    const none = allBlockedIntervals(list.map((l) => ({
      since: l.since, blocked: unionIntervals([...l.stretches, ...(l.until + gone < to ? [[l.until + gone, to]] : [])]),
    }))) as [number, number][]
    const stopped = none.flatMap(([a, b]) => present.map(([c, d]) => [Math.max(a, c), Math.min(b, d)] as [number, number])).filter(([a, b]) => b > a && b > asked.from)
    overDays(stopped, range, clock, (day, ms) => line.add(day, ms / HOUR))
    blocked.push(...stopped.filter(([, b]) => b > dayStart(range.from, range.tz)).map(([a, b]) => ({ provider, providerName: label, from: a, to: b })))
    for (const l of list) {
      const own = { ...within(l), extra: { provider, providerName: label } }
      const hours = report.row('logins', l.account, l.name, 'hours', { ...own, digits: 2, values: true })
      overDays(unionIntervals(l.stretches) as [number, number][], range, clock, (day, ms) => hours.add(day, ms / HOUR))
      const count = report.row('hits', l.account, l.name, 'times', { ...own, digits: 0, values: true })
      for (const h of l.hits) {
        const { day } = clock(h.at)
        hits.add(day, 1)
        count.add(day, 1)
      }
    }
  }
  /** For a strip of the days: each stretch with no login of a provider left to use. */
  report.breakdowns.blocked = blocked.sort((a, b) => a.from - b.from)
  return report.done()
}

const readJson = (file: string) => {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch (error) {
    if (error?.code === 'ENOENT') return {}
    throw error
  }
}

export const fleetPower: Section = (range, { files, clock }) => {
  const config = readJson(files.fleetConfig)
  const history = readJson(files.fleetHistory)
  const { centsPerKwh, source, state, asOf } = resolveRate(config)
  const machines = Object.entries<any>(history).map(([id, dev]) => {
    // An hour up with no energy had no power reading: a machine first seen is credited up to
    // 30 days of uptime from its boot time that way. Not recorded, then, and not 0 kWh.
    const hours = Object.entries<[number, number]>(dev.hours || {}).map(([h, [, wh]]) => ({ at: Number(h) * HOUR, wh }))
      .filter((h) => h.wh > 0).sort((a, b) => a.at - b.at)
      .map((h) => ({ ...h, ...clock(h.at) }))
    return { id, name: config.devices?.[id]?.name || dev.hostname || id, hidden: !!config.devices?.[id]?.hidden, temporary: !!config.devices?.[id]?.temporary, hours, days: new Set(hours.map((h) => h.day)), since: hours[0]?.day, until: hours.at(-1)?.day }
  }).filter((m) => m.since && !m.hidden)
  const read = new Set(machines.flatMap((m) => [...m.days]))
  const report = createReport(range, {
    since: earliest(...machines.map((m) => m.since)),
    until: latest(...machines.map((m) => m.until)),
    recorded: (day) => read.has(day),
    note: `Some machines measure their power and others estimate it. Cost uses today’s rate, ${centsPerKwh}¢ per kWh, for every day.`,
  })
  // A machine added part way through would read as more power used, and one that fell silent as
  // less. Silent is no reading yesterday either; one silent through both periods is in neither.
  // A temporary machine is meant to come and go: while it is away it uses nothing here.
  const silent = machines.filter((m) => !m.temporary && m.until < addDays(range.today, -1) && m.until >= (range.previous?.from ?? range.from))
  const both = { compareFrom: latest(...machines.map((m) => m.since)), compareUntil: earliest(...silent.map((m) => m.until)) }
  const energy = report.series('energy', 'Energy used', 'kWh', { digits: 3, ...both })
  const price = report.series('cost', 'Cost', 'usd', both)
  for (const m of machines) {
    const line = report.row('machines', m.id, m.name, 'kWh', { digits: 3, values: true, since: m.since, recorded: (day) => m.days.has(day) })
    for (const { day, minute, wh } of m.hours) {
      line.add(day, wh / 1000, { minute })
      energy.add(day, wh / 1000, { minute })
      price.add(day, (wh / 1000) * (centsPerKwh / 100), { minute })
    }
  }
  report.breakdowns.rate = { centsPerKwh, source, state, asOf }
  return report.done()
}
