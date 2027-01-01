// Not part of the app: made-up answers of `/api/analytics/<section>` for this folder's tests
// and the layout harness, in each state a section can be in (docs/analytics.md → The dated API).
import { addDays, daysAfter } from './range'
import type { Line, Report, Value } from './report'

export const TODAY = '2026-06-10'
/** `refused`: GitHub answered for no day; `half`: not for the first ten. Only what comes from GitHub differs. */
export type Mode = 'full' | 'nothing' | 'never' | 'outside' | 'partly' | 'refused' | 'half'

const FROM_GITHUB = ['development', 'shipped']
/** Figures that belong to a day and not a moment, so today is left out of a comparison. */
const BY_THE_DAY = ['t3-code', 'habits', 'limits', 'agent-time', 'connectors', 'spending']
const NOTES: Record<string, string> = {
  development: 'Repositories hidden on the Dev page are listed but left out of the total.',
  shipped: 'Pull requests you merged, whoever wrote them. Repositories hidden on the Dev page are left out.',
  habits: 'A habit counts from the first day it was logged. A day nothing was logged for it is 0. Daily habits kept leaves today out until it is over.',
  proxy: 'The highest reading of each limit that day. A day with no reading is not recorded, not 0%.',
  limits: 'Blocked from the first reading at 99% until that window resets; one that ends early counts to its last reading.',
  'work-pattern': 'Messages you wrote in chats. Voice, and what totems and finished waits post, are not counted.',
  cost: 'What the replies would cost at API prices, not money paid. Claude and OpenCode report a price; replies on other accounts are counted as unpriced, never estimated.',
  'agent-time': 'Time from your message to the end of the reply, on the day it began, waiting for you included. Work running side by side is added up, so a day can pass 24 hours. Replies saved without a duration are left out.',
  models: 'Older replies often have no model.',
  sleep: 'Averages over the nights that were recorded, each on the day it is filed under.',
  tasks: 'Deleted tasks are not counted. The next round of a repeating task counts when it is finished, not as one added.',
  connectors: 'Calls are the ones agents made in chats and totem runs. Checks are Totem’s own reads of each source.',
  'fleet-power': 'Some machines measure their power and others estimate it. Cost uses today’s rate, 17.5¢ per kWh, for every day.',
  spending: 'Posted transactions in dollars. The last few days fill in as they post, and periods are compared only when every connection has data for both.',
}
/** Lines that average over what happened instead of adding it up, beside every share, time and weight. */
const AVERAGED = ['asleep', 'bedtime', 'wake', 'hoursOpen', 'daysToFinish', 'lateBy']

const PROJECTS = ['Atlas', 'Home', 'Lingo: a phrasebook for travellers', 'Garden', 'Recipes', 'Field notes', 'Archive', 'Drafts']
const MODELS = ['claude-opus-5-6', 'gpt-6.3-astra', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'gemini-4-pro', 'grok-build-fast']
const APPS = ['Calendar', 'Mail', 'Helpdesk', 'Drive', 'Notes', 'Search', 'Tasks']
const pull = (title: string, repo: string, number: number) => ({ kind: 'pull', title, repo, number, url: `https://github.com/${repo}/pull/${number}` })
const task = (id: string, title: string) => ({ kind: 'task', id, title })
const ITEMS = [
  pull('Sign in with a passkey', 'acme/atlas', 71), pull('Keep the trip planner’s maps, notes and tickets together when a phone has been offline for days', 'acme/lingo', 208), task('t1', 'Book the climbing course'),
  pull('Show the week’s totals', 'acme/app', 1204), task('t2', 'Send the signed lease back'), pull('Faster search', 'acme/atlas', 70), pull('Fix the date picker', 'acme/docs', 12), task('t3', 'Order seeds'),
]
const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay()

const wave = (day: string, seed: number, most: number) => Math.round(most * (.55 + .45 * Math.sin(daysAfter('2026-01-01', day) * 1.7 + seed)))

export function answer(url: string, as: Mode = 'full'): Report {
  const { pathname, searchParams: query } = new URL(url, 'http://x')
  const section = pathname.split('/').pop()!
  const [from, to] = [query.get('from')!, query.get('to')!]
  const days = daysAfter(from, to) + 1
  const dates = Array.from({ length: days }, (_, i) => addDays(from, i))
  const refusing = ['refused', 'half'].includes(as) && FROM_GITHUB.includes(section)
  // Shipped has tasks as well, so days GitHub refused are empty on its pull request lines and nowhere else.
  const tasksToo = section === 'shipped'
  const mode = as === 'refused' || as === 'half' ? 'full' : as
  const partial = to === TODAY
  const basis = !partial ? 'full' : BY_THE_DAY.includes(section) ? 'complete-days' : 'same-time'
  const asked = query.get('compare') === 'previous'
  const compare = asked && mode !== 'never' && mode !== 'outside' && !(basis === 'complete-days' && days === 1) && !(refusing && as === 'refused' && !tasksToo)
  const unread = refusing ? { from, to: as === 'refused' || days < 11 ? to : addDays(from, 9) } : null
  const since = as === 'refused' && refusing && !tasksToo || mode === 'never' ? null : mode === 'outside' ? addDays(to, 20) : mode === 'partly' ? addDays(from, 5) : '2025-01-01'
  const gap = unread ?? (mode === 'partly' ? { from: addDays(from, 10), to: addDays(from, 11) } : null)
  const recorded = (day: string, github = true) => !!since && day >= since && !(gap && github && day >= gap.from && day <= gap.to)
  let seed = 0
  const line = (id: string, label: string, unit: string, most: number, { base = 0, ...extra }: Record<string, unknown> & { base?: number } = {}): Line => {
    const n = ++seed
    const own = extra.since as string | undefined
    const values: Value[] = dates.map((day) => !recorded(day, !tasksToo || id !== 'tasks') || (own && day < own) ? null : mode === 'nothing' ? 0 : base + wave(day, n, most))
    const known = values.filter((v): v is number => v !== null)
    const sum = known.reduce((a, b) => a + b, 0)
    const mean = ['percent', 'ms', 'kg'].includes(unit) || AVERAGED.includes(id)
    const total = !known.length ? null : mean ? Math.round(sum / known.length) : sum
    const whole = (extra.basis ?? basis) === 'complete-days'
    const compared = compare && mode === 'full' && (!refusing || tasksToo && id === 'tasks') && !(whole && days === 1)
    const part = compared && partial && whole && !mean ? total! - (values[days - 1] ?? 0) : total
    return { id, label, unit, values, total, previousTotal: compared ? Math.round(part! * (n % 3 ? .7 : 1.4)) : null, ...(part !== total ? { compared: part } : {}), ...extra }
  }
  /** A line's parts, which add up to it every day and before: the largest first, each day leaning its own way. */
  const split = (whole: Line, parts: [id: string, label: string, extra?: Record<string, unknown>][]): Line[] => {
    const shares = (n: number, lean: number) => {
      const weights = parts.map((_, i) => (parts.length - i) ** 1.6 * (1.1 + Math.sin(lean * 2.3 + i * 1.9)))
      const all = weights.reduce((a, b) => a + b, 0)
      let run = 0
      return weights.map((w) => { const from = Math.round(run / all * n); run += w; return Math.round(run / all * n) - from })
    }
    const byDay = whole.values!.map((v, d) => v === null ? null : shares(v, daysAfter('2026-01-01', dates[d])))
    const before = whole.previousTotal === null ? null : shares(whole.previousTotal, 1)
    return parts.map(([id, label, extra], i): Line => {
      const values = byDay.map((day) => day && day[i])
      const total = values.some((v) => v !== null) ? values.reduce<number>((n, v) => n + (v ?? 0), 0) : null
      return { id, label, unit: whole.unit, values, total, previousTotal: before && before[i], ...(whole.compared === undefined ? {} : { compared: total! - (values[days - 1] ?? 0) }), ...(whole.since ? { since: whole.since } : {}), ...extra }
    }).filter((l) => l.total !== null).sort((a, b) => b.total! - a.total!)
  }
  const named = (names: string[]) => names.map((name, i): [string, string] => [`p${i}`, name])
  const same = (names: string[]) => names.map((name): [string, string] => [name, name])
  const login = { provider: 'claude', providerName: 'Claude' }
  const other = { provider: 'codex', providerName: 'Codex' }
  const late = mode === 'partly' ? { since: addDays(from, 15) } : {}
  const hours = Array.from({ length: 24 }, (_, i) => mode === 'nothing' ? 0 : i > 6 ? 40 - Math.abs(14 - i) * 3 : 0)
  const tools = ['calendar__list_events', 'mail__search', 'totem_search_find', 'helpdesk__get_ticket_conversation_history_with_attachments_and_notes', 'totem_tasks_list', 'files__read']
  const parts: Record<string, () => { series: Line[]; breakdowns?: Record<string, unknown> }> = {
    tools: () => ({
      series: [line('calls', 'Calls', 'calls', 120), line('errors', 'Failed calls', 'calls', 6), line('averageMs', 'Average time', 'ms', 900, late), line('automatic', 'Automatic reads', 'calls', 40)],
      breakdowns: { tools: [
        ...tools.map((name, i) => line(name, name, 'calls', 60 - i * 9, { errors: i === 3 ? 90 : i, averageMs: 200 + i * 300, hours, sources: { Gateway: 60 - i * 9, Chat: 4 } })),
        // Used only in the days before, which are read only for a comparison.
        ...(compare && mode === 'full' ? [line('files__retired_search', 'files__retired_search', 'calls', 0, { previousTotal: 12, errors: 0, averageMs: null, hours: Array(24).fill(0), sources: {} })] : []),
      ] },
    }),
    activity: () => ({
      series: [line('chats', 'Chats', 'requests', 16), line('phone', 'Phone requests', 'requests', 6), line('speaker', 'Speaker requests', 'requests', 5, late), line('apps', 'Connected apps', 'requests', 9), line('drafts', 'Drafts and edits', 'requests', 3),
        line('agents', 'Tool calls by Totem’s agents', 'calls', 60), line('jobs', 'Background jobs', 'runs', 4), line('tasksDone', 'Tasks finished', 'tasks', 5), line('tasksAdded', 'Tasks added', 'tasks', 6), line('habits', 'Habits done', 'habits', 7, partial ? { basis: 'complete-days' } : {}), line('events', 'Events created', 'events', 2), line('terminal', 'Terminal commands', 'commands', 12)],
      breakdowns: { hours, jobs: [line('Morning briefing', 'Morning briefing', 'runs', 1)], clients: [line('A connected app', 'A connected app', 'requests', 9)] },
    }),
    habits: () => ({
      series: [line('done', 'Habits done', 'habits', 7), line('rate', 'Daily habits kept', 'percent', 90)],
      breakdowns: {
        habits: [['read', 'Read before bed', 'daily'], ['stretch', 'Stretch for ten minutes', 'daily'], ['climb', 'Climb', 'weekly']].map(([id, label, cadence]) => line(id, label, 'times', 1, { color: '#a371f7', cadence, target: 1, parentId: null, weekday: { done: 12, days: 20 }, weekend: { done: 3, days: 8 } })),
        metrics: [line('weight', 'Weight', 'kg', 75, { color: '#d29922' })],
      },
    }),
    't3-code': () => {
      const cost = line('cost', 'API estimate', 'usd', 1500)
      const tokens = line('tokens', 'Processed tokens', 'tokens', 2e9)
      const priced = line('priced', 'Priced records', 'records', 500)
      const providers = same(['Claude Code', 'Codex', 'Antigravity', 'Grok Build'])
      return {
        series: [cost, tokens, priced, line('unpriced', 'Unpriced records', 'records', 5), line('savings', 'Cache savings', 'usd', 3700),
          line('cached', 'Cached input', 'tokens', 1e9), line('input', 'Uncached input', 'tokens', 5e6), line('writes', 'Cache writes', 'tokens', 3e7), line('output', 'Output', 'tokens', 2e6)],
        breakdowns: {
          cost: split(cost, providers), tokens: split(tokens, providers), priced: split(priced, providers),
          models: MODELS.map((label, i) => ({ id: label, label, provider: providers[i % 4][0], cost: 1000 / (i + 1), tokens: 5e8, priced: 40 })),
          sessions: { 'Claude Code': 1500, Codex: 300, Antigravity: 50, 'Grok Build': 11 }, machines: 3, configured: 3,
          types: { input: 50, cacheRead: 200, cacheWrite: 150, output: 35, other: 2 }, speed: { standard: 435, fast: 2 }, premium: 1, pricedCache: 500,
        },
      }
    },
    'ai-usage': () => ({
      series: [line('replies', 'Replies', 'replies', 30), line('output', 'Tokens written', 'tokens', 90_000, late), line('input', 'Tokens read', 'tokens', 2_000_000, late), line('cached', 'Read from cache', 'tokens', 900_000, late), line('reasoning', 'Spent thinking', 'tokens', 20_000, late)],
      breakdowns: { accounts: [line('claude', 'Claude Code', 'replies', 20), line('codex', 'Codex', 'replies', 10)], outputByAccount: [line('claude', 'Claude Code', 'tokens', 60_000)], outputByModel: [line('claude-opus-5-6', 'claude-opus-5-6', 'tokens', 50_000)] },
    }),
    proxy: () => ({ series: [line('a:5h', 'studio 5-hour', 'percent', 100, { ...login, name: 'studio', windowLabel: '5-hour' }), line('a:7d', 'studio weekly', 'percent', 60, { ...login, name: 'studio', windowLabel: 'Weekly' }), line('b:5h', 'shared 5-hour', 'percent', 80, { ...other, name: 'shared', windowLabel: '5-hour' })] }),
    limits: () => ({
      series: [line('hits', 'Limits reached', 'times', 2), line('blocked:claude', 'Claude fully blocked', 'hours', 1, { ...login, logins: 2 })],
      breakdowns: { hits: [line('a', 'studio', 'times', 2, login)], logins: [line('a', 'studio', 'hours', 3, login)] },
    }),
    development: () => ({
      series: [line('merged', 'Pull requests merged', 'pull requests', 6)],
      breakdowns: { repos: ['acme/atlas', 'acme/app', 'acme/lingo', 'acme/docs'].map((r) => line(r, r, 'pull requests', 3, r === 'acme/docs' ? { hidden: true } : {})), groups: [{ name: 'Products', repos: ['acme/atlas', 'acme/app'] }] },
    }),
    shipped: () => ({
      series: [line('merged', 'Pull requests merged', 'pull requests', 6), line('hoursOpen', 'Hours from opened to merged, typical', 'hours', 3), line('tasks', 'Tasks finished', 'tasks', 4)],
      breakdowns: { items: mode === 'nothing' ? [] : ITEMS.slice(0, days > 1 ? undefined : 1).map((item, i) => ({ ...item, day: addDays(to, -i) })).filter((i) => i.day >= from && (i.kind === 'task' || !unread || i.day > unread.to)), itemsLeftOut: 0 },
    }),
    'work-pattern': () => {
      const finished = dates.filter((day) => recorded(day) && day !== TODAY).map(weekday)
      return {
        series: [line('messages', 'Your messages', 'messages', 40), line('chats', 'Chats you wrote in', 'chats', 9)],
        breakdowns: {
          projects: [line('atlas', 'Atlas', 'messages', 25)],
          heatmap: [1, 2, 3, 4, 5, 6, 0].map((day) => {
            const n = finished.filter((d) => d === day).length
            return { weekday: day, days: n, hours: Array.from({ length: 24 }, (_, h) => mode === 'nothing' || h < 7 ? 0 : Math.round(n * Math.max(0, (day % 6 ? 7 : 3) - Math.abs(h - 10 - day % 3) * .8 + (h > 19 ? 3 : 0)))) }
          }),
        },
      }
    },
    cost: () => {
      const cost = line('cost', 'Cost at API prices', 'usd', 48)
      return {
        series: [cost, line('priced', 'Replies with a price', 'replies', 22), line('unpriced', 'Replies with no price', 'replies', 8)],
        breakdowns: { projects: split(cost, named(PROJECTS)), models: split(cost, same(MODELS.filter((m) => m.startsWith('claude')))), accounts: split(cost, [['claude', 'Claude Code']]) },
      }
    },
    'agent-time': () => {
      const [chats, voice, jobs] = [line('chats', 'Chats', 'minutes', 260), line('voice', 'Voice', 'minutes', 12), line('jobs', 'Background jobs', 'minutes', 45, late)]
      return { series: [chats, voice, jobs], breakdowns: { projects: split(chats, named(PROJECTS)), jobs: split(jobs, [['briefing', 'Morning briefing'], ['scan', 'Feed scan']]) } }
    },
    models: () => {
      const replies = line('replies', 'Replies', 'replies', 60)
      const models = split(replies, [...same(MODELS), ['unknown', 'Not recorded']])
      const matrix = models.flatMap((m, i) => split({ ...m, values: [m.total], previousTotal: null, compared: undefined }, named([...PROJECTS.slice(i), ...PROJECTS.slice(0, i)].slice(0, 6 - i % 3)))
        .map((c) => ({ project: c.label.toLowerCase(), label: c.label, model: m.label, replies: c.total! }))).filter((c) => c.replies)
      return {
        series: [replies, { ...models.find((m) => m.id === 'unknown') ?? line('unnamed', '', 'replies', 0), id: 'unnamed', label: 'Replies with no model recorded' }],
        breakdowns: { models, speed: [line(MODELS[0], MODELS[0], 'tokens per second', 60)], matrix },
      }
    },
    sleep: () => ({
      series: [line('asleep', 'Time asleep', 'hours', 3, { base: 5 }), line('bedtime', 'Bedtime', 'minutes from midnight', 90, { base: -70 }), line('wake', 'Wake time', 'minutes from midnight', 60, { base: 390 }), line('score', 'Sleep score', 'percent', 40, { base: 55 }), line('recovery', 'Recovery', 'percent', 60, { base: 30, ...late })],
      breakdowns: { weekdays: [1, 2, 3, 4, 5, 6, 0].map((day) => { const nights = dates.filter((d) => recorded(d) && weekday(d) === day).length; return { weekday: day, nights, hours: nights ? 6 + day * .31 : null } }) },
    }),
    tasks: () => ({
      series: [line('added', 'Added', 'tasks', 7), line('finished', 'Finished', 'tasks', 6), line('notDoing', 'Decided against', 'tasks', 1), line('onTime', 'Finished by the due day', 'tasks', 4), line('late', 'Finished late', 'tasks', 2), line('lateBy', 'Days late, typical', 'days', 3), line('daysToFinish', 'Days to finish, typical', 'days', 5)],
      breakdowns: { folders: [line('personal', 'Personal', 'tasks', 4)], now: { open: 31, overdue: 4 } },
    }),
    connectors: () => {
      const [calls, failedCalls, checks, failedChecks] = [line('calls', 'Calls', 'calls', 140), line('failedCalls', 'Failed calls', 'calls', 9), line('checks', 'Checks', 'checks', 300, late), line('failedChecks', 'Failed checks', 'checks', 12, late)]
      return {
        series: [calls, failedCalls, checks, failedChecks],
        breakdowns: { calls: split(calls, same(APPS)), failedCalls: split(failedCalls, same(APPS.slice(0, 6))), checks: split(checks, same(APPS.slice(0, 3))), failedChecks: split(failedChecks, same(APPS.slice(0, 2))) },
      }
    },
    'fleet-power': () => {
      const energy = line('energy', 'Energy used', 'kWh', 9)
      const priced = (n: number | null) => n === null ? null : Number((n * .175).toFixed(2))
      return {
        series: [energy, { ...energy, id: 'cost', label: 'Cost', unit: 'usd', values: energy.values!.map(priced), total: priced(energy.total), previousTotal: priced(energy.previousTotal) }],
        breakdowns: { machines: split(energy, named(['Workstation', 'Media server in the hall cupboard', 'Laptop'])), rate: { centsPerKwh: 17.5, source: 'custom', state: null, asOf: '2026-01' } },
      }
    },
    spending: () => {
      const [card, store] = mode === 'partly' ? [addDays(from, 20), addDays(from, 12)] : [since, TODAY]
      const connections = [{ id: 'bank', name: 'Everyday account', since, until: TODAY }, { id: 'card', name: 'Travel card', since: card, until: TODAY }, { id: 'store', name: 'Store card', since, until: store }]
      const spent = line('spending', 'Spending', 'usd', 130)
      return {
        series: [spent, line('income', 'Money in', 'usd', 210)],
        breakdowns: {
          categories: split(spent, same(['Groceries', 'Rent and utilities', 'Travel', 'Restaurants', 'Climbing gym and other sport', 'Clothes', 'Books'])),
          months: [...new Set(dates.map((d) => d.slice(0, 7)))].map((month) => {
            const [starts, ends] = [[`${month}-01`, from].sort()[1], [`${month}-31`, to, addDays(TODAY, -1)].sort()[0]]
            const missing = connections.filter((c) => c.since && (c.since > starts || dates.some((d) => d > c.until && d <= ends && d.startsWith(month)))).map((c) => c.id)
            return { month, spending: dates.some((d) => d.startsWith(month) && recorded(d)) ? dates.reduce((n, d, i) => n + (d.startsWith(month) ? spent.values![i] ?? 0 : 0), 0) : null, complete: from <= `${month}-01` && !TODAY.startsWith(month) && !missing.length, missing }
          }),
          connections: connections.map((c) => ({ ...c, stale: c.until < TODAY })),
        },
      }
    },
  }
  const { series, breakdowns = {} } = parts[section]()
  // As the bridge's sections word it (analytics/sections/days.ts).
  const note = [refusing ? 'GitHub did not answer for every day; on those, pull requests are not recorded.' : '', NOTES[section] ?? ''].filter(Boolean).join(' ') || null
  if (mode === 'never' || mode === 'outside' || as === 'refused' && refusing && !tasksToo) for (const name of Object.keys(breakdowns)) breakdowns[name] = []
  return {
    range: { from, to, days, tz: 'America/New_York', partial },
    previous: compare ? { from: addDays(from, -days), to: addDays(from, -1), basis } : null,
    coverage: { since, until: null, gaps: gap && since && !(tasksToo && refusing) ? [gap] : [], note },
    dates, series, breakdowns,
    insights: section === 'work-pattern' && mode === 'full' && days > 60 ? [{ id: 'busy-chat-days', n: 64, text: 'Over 64 weekdays, the ones with more chat messages tend to be the ones with more tasks finished. Both may just mean a busy day.' }] : [],
  }
}
