// The app's Analytics below its screens: the copies it shares with the dashboard, which pages a
// bridge can fill, the dates in the route, the answers in hand, and what a figure says. Run with
// `node --test mobile/src/features/analytics/*.test.ts`. The figures are the dashboard's own
// made-up ones (web/src/analytics/testing.ts).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'react') return { url: 'data:text/javascript,export const useSyncExternalStore = (subscribe, get) => get()', shortCircuit: true }
    return next(specifier.startsWith('.') && !/\.tsx?$/.test(specifier) ? `${specifier}.ts` : specifier, context)
  },
})

const { PAGES, FIRST_SECTIONS, findSections, groupsOf, isReport, keptList, listToKeep, offered, pageFor } = await import('./catalog.ts')
const { PULL, paramsView, swiped, viewParams } = await import('./dates.ts')
const { createReports } = await import('./reports.ts')
const { moveOf, readAloud, readingOf, toldOf } = await import('./words.ts')
const { columnPaths, frameOf, hatch, linePath, roomOf, sparkPaths } = await import('./shapes.ts')
const { step } = await import('../../lib/analytics/range.ts')
const { rankTools } = await import('../../lib/analytics/insights.ts')
const { answer, TODAY } = await import('../../../../web/src/analytics/testing.ts')
const { SECTIONS } = await import('../../../../analytics/sections/index.ts')

const ask = (section: string, from: string, to: string, compare = true) => answer(`/api/analytics/${section}?from=${from}&to=${to}${compare ? '&compare=previous' : ''}`)
/** What lib/api.ts makes of a 200 that is not JSON: a lapsed Cloudflare Access sign-in answers every address with its own page. */
const SIGN_IN_PAGE = {}
/** What /api/analytics/tools answered before the dates. */
const OLD_TOOLS = { dates: [], all: {}, automationCalls: 0, expandedSince: null, tools: [] }
const failing = (status?: number) => Object.assign(new Error('no'), { status })

test('the phone and the dashboard work the figures out with the same code', () => {
  const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
  for (const file of ['insights.ts', 'pages.ts', 'plot.ts', 'range.ts', 'report.ts', 'summary.ts', 'reports/grids.ts', 't3.ts']) {
    assert.equal(source(`../../lib/analytics/${file}`), source(`../../../../web/src/analytics/${file}`), file)
  }
})

test('the pages and their order are the dashboard’s, and every section one needs is a real one', () => {
  const router = readFileSync(new URL('../../../../web/src/router.ts', import.meta.url), 'utf8')
  const listed = [.../\n  analytics: \[([^\]]*)\]/.exec(router)![1].matchAll(/'([^']+)'/g)].map((m) => m[1])
  assert.deepEqual(PAGES.map((p) => p.id), listed)
  for (const p of PAGES) for (const s of p.needs) assert.ok(s in SECTIONS, `${p.id} needs ${s}`)
  assert.deepEqual([...new Set(PAGES.flatMap((p) => p.needs))].sort(), [...FIRST_SECTIONS, 't3-code'].sort())
})

test('a page the bridge has nothing for is left out, with its group when that is empty', () => {
  const all = new Set(FIRST_SECTIONS)
  assert.ok(!offered(all, true).some(p => p.id === 't3-code'))
  assert.equal(offered(new Set([...all, 't3-code']), true).length, PAGES.length)
  const without = new Set(FIRST_SECTIONS.filter((s) => s !== 'sleep' && s !== 'habits' && s !== 'spending'))
  assert.deepEqual(groupsOf(offered(without, false)).map((p) => p.group), ['Overview', 'Work', 'AI', 'Machines'])
  // One part of a page is enough for the page.
  assert.ok(offered(new Set(['connectors']), false).some((p) => p.id === 'machines'))
  assert.deepEqual(offered(new Set(), true), [])
})

test('CLIProxy’s past is offered where the proxy is set up, and wherever a link asks for it', () => {
  const all = new Set(FIRST_SECTIONS)
  assert.ok(!offered(all, false).some((p) => p.id === 'cliproxy'))
  assert.ok(offered(all, true).some((p) => p.id === 'cliproxy'))
  assert.equal(pageFor('cliproxy', offered(all, false, 'cliproxy')).page!.id, 'cliproxy')
})

test('a link opens its page, or says which one this bridge is without', () => {
  const pages = offered(new Set(FIRST_SECTIONS.filter((s) => s !== 'sleep' && !['work-pattern', 'shipped', 'tasks'].includes(s))), false)
  assert.deepEqual([pageFor('habits', pages).page!.id, pageFor('habits', pages).without], ['habits', null])
  assert.deepEqual([pageFor('sleep', pages).page!.id, pageFor('sleep', pages).without], ['overview', 'Sleep'])
  assert.equal(pageFor('work', pages).without, 'Work')
  // Nothing was asked for, or nothing anyone has heard of: the first page, and nothing to say.
  for (const asked of [undefined, 'nonsense']) assert.deepEqual([pageFor(asked, pages).page!.id, pageFor(asked, pages).without], ['overview', null])
  assert.deepEqual(pageFor('sleep', []), { page: null, without: null })
})

test('what a bridge has: its own list, else one question tells, and only a 404 means it has none', async () => {
  const asked: string[] = []
  const bridge = (list: any, tasks?: any) => async (url: string) => {
    asked.push(url)
    const reply = url === '/api/analytics/sections' ? list : tasks
    if (reply instanceof Error) throw reply
    return reply
  }
  assert.deepEqual(await findSections(bridge({ sections: ['tools', 'sleep'] }), TODAY), ['tools', 'sleep'])
  assert.equal(asked.length, 1)
  assert.deepEqual(await findSections(bridge(failing(404), ask('tasks', TODAY, TODAY)), TODAY), FIRST_SECTIONS)
  assert.equal(asked.at(-1), `/api/analytics/tasks?from=${TODAY}&to=${TODAY}`)
  // From before the dated API: no such address, or something else at it.
  assert.deepEqual(await findSections(bridge(failing(404), failing(404)), TODAY), [])
  assert.deepEqual(await findSections(bridge(failing(404), OLD_TOOLS), TODAY), [])
  assert.deepEqual(await findSections(bridge(failing(404), failing(400)), TODAY), FIRST_SECTIONS)
  // Out of reach, or unwell, is no answer: nothing is hidden for it.
  await assert.rejects(findSections(bridge(failing()), TODAY))
  await assert.rejects(findSections(bridge(failing(502)), TODAY))
  await assert.rejects(findSections(bridge(failing(404), failing(500)), TODAY))
  // Nor is a sign-in page in front of it, whichever question it answers, nor anything else unknown.
  for (const odd of [SIGN_IN_PAGE, null, [], 'x', { sections: 'x' }]) {
    asked.length = 0
    await assert.rejects(findSections(bridge(odd), TODAY))
    assert.equal(asked.length, 1)
    await assert.rejects(findSections(bridge(failing(404), odd), TODAY))
  }
})

test('the list is kept for its bridge, and one with nothing on it is neither kept nor believed', () => {
  const base = 'https://a.example'
  assert.deepEqual(keptList(listToKeep(base, ['tools', 'sleep']), base), ['tools', 'sleep'])
  assert.equal(keptList(listToKeep(base, ['tools']), 'https://b.example'), null)
  assert.equal(listToKeep(base, []), '')
  // As the build before this one stored it, out of a sign-in page.
  assert.equal(keptList(JSON.stringify({ base, sections: [] }), base), null)
  for (const text of [null, '', 'not json', '{}']) assert.equal(keptList(text, base), null)
})

test('the dates go into the route and come back, and those of the dates before are taken away', () => {
  for (const query of ['', 'range=day&on=2026-06-01', 'range=week', 'range=month&on=2026-05-31&compare=off', 'range=custom&from=2026-04-01&to=2026-04-20']) {
    const view = paramsView(Object.fromEntries(new URLSearchParams(query)))
    const params = viewParams(view)
    assert.deepEqual(Object.keys(params).sort(), ['compare', 'from', 'on', 'range', 'to'], 'every one is named, so that setting them clears the rest')
    assert.deepEqual(paramsView(params), view, query)
  }
  assert.deepEqual(viewParams(paramsView({ section: 'sleep' })), { range: undefined, on: undefined, from: undefined, to: undefined, compare: undefined })
  assert.deepEqual(paramsView({ range: 'nonsense', on: '2026-13-40' }), paramsView({}))
  assert.deepEqual(paramsView({ range: ['week', 'day'] }), paramsView({}))
})

test('a swipe steps the dates as the buttons do, and never past today', () => {
  const week = paramsView({ range: 'week' })
  const before = swiped(week, -PULL, TODAY)!
  assert.deepEqual(before, step(week, -1, TODAY))
  assert.deepEqual(swiped(before, PULL, TODAY), step(before, 1, TODAY))
  assert.equal(swiped(week, PULL * 3, TODAY), null)
  // A page moved a little, or pushed up and down, stays on its dates.
  for (const offset of [0, PULL - 1, 1 - PULL]) assert.equal(swiped(before, offset, TODAY), null)
})

test('an answer is asked for once, shown again while fresh, and kept when it goes out of date', async () => {
  let now = 0
  let calls = 0
  const zones: string[] = []
  const reports = createReports({ now: () => now, learn: (tz: string) => zones.push(tz), doubt: () => {}, get: async (url: string) => { calls++; return answer(url) } })
  const running = `/api/analytics/tasks?from=2026-06-04&to=${TODAY}`
  const over = '/api/analytics/tasks?from=2026-05-01&to=2026-05-31'
  assert.equal(reports.peek(running), null)
  await Promise.all([reports.ask(running), reports.ask(running)])
  await reports.ask(over)
  assert.equal(calls, 2)
  assert.equal(zones.length, 2)
  now = 61_000
  assert.deepEqual([reports.peek(running)!.fresh, reports.peek(over)!.fresh], [false, true])
  assert.ok(reports.peek(running)!.report)
  reports.clear()
  assert.equal(reports.peek(over), null)
})

test('days a source refused are asked for again each time, and an answer from before a refresh is not kept', async () => {
  const waiting: ((as: 'refused' | 'full') => void)[] = []
  const reports = createReports({ learn: () => {}, doubt: () => {}, get: (url: string) => new Promise((done) => { waiting.push((as) => done(answer(url, as))) }) })
  const url = '/api/analytics/development?from=2026-05-01&to=2026-05-31'
  const early = reports.ask(url)
  reports.clear()
  const late = reports.ask(url)
  waiting[1]('full')
  await late
  waiting[0]('refused')
  await early
  assert.equal(reports.peek(url)!.fresh, true, 'the later answer is the one kept')
  reports.clear()
  const again = reports.ask(url)
  waiting[2]('refused')
  await again
  assert.equal(reports.peek(url)!.fresh, false)
})

test('a report that is not there only raises the question of what the bridge has; nothing else does', async () => {
  let doubts = 0
  const from = (reply: any) => createReports({ learn: () => {}, doubt: () => doubts++, get: async () => { if (reply instanceof Error) throw reply; return reply } }).ask('/api/analytics/tools?from=2026-06-01&to=2026-06-02')
  await assert.rejects(from(failing(404)))
  assert.equal(doubts, 1)
  // The tools route is older than the dates and answers in its own shape.
  await assert.rejects(from(OLD_TOOLS))
  assert.equal(doubts, 2)
  for (const reply of [failing(500), failing(400), failing(), SIGN_IN_PAGE, null, 'x']) await assert.rejects(from(reply))
  assert.equal(doubts, 2)
  assert.ok(isReport(ask('tools', TODAY, TODAY)))
})

test('a change that leaves today out says so beside a total that has it', () => {
  const kept = ask('agent-time', '2026-06-04', TODAY).series[0]
  assert.notEqual(kept.compared, kept.total)
  assert.match(moveOf(kept), /% up to yesterday$/)
  assert.match(moveOf(kept, { from: true }), /% up to yesterday$/)
  const whole = ask('agent-time', '2026-05-04', '2026-05-10').series[0]
  assert.doesNotMatch(moveOf(whole), /yesterday/)
  assert.match(moveOf(whole, { from: true }), /% from [\d,]+/)
  assert.equal(moveOf(ask('agent-time', '2026-05-04', '2026-05-10', false).series[0]), '')
})

test('a chart’s columns read as words: every part by name, 0 as none and an unrecorded day as neither', () => {
  const marks = [{ id: 'a', label: 'Finished', color: '#1', values: [3, 0, null] }, { id: 'b', label: 'Added', color: '#2', values: [1, 2, null] }]
  const chart = { names: ['Mon, Jun 8', 'Tue, Jun 9', 'Wed, Jun 10'], marks, unit: 'tasks', stacked: true, empty: () => 'None', unrecorded: [false, false, true] }
  assert.equal(readAloud(chart, 0), 'Mon, Jun 8: 4 tasks in all, Finished 3, Added 1')
  assert.equal(readAloud(chart, 1), 'Tue, Jun 9: 2 tasks in all, Finished 0, Added 2')
  assert.equal(readAloud(chart, 2), 'Wed, Jun 10: Not recorded')
  assert.deepEqual(readingOf(chart, 2).marks.map((m) => m.text), ['Not recorded', 'Not recorded'])
  // A recorded day with no figure of its own, such as a night with no sleep score, says its own word.
  assert.equal(readAloud({ ...chart, marks: [marks[0]], unrecorded: [], empty: () => 'No reading' }, 2), 'Wed, Jun 10: No reading')
})

test('a list writes out every line’s 0, and leaves the 0 parts of a column out', () => {
  const marks = [{ id: 'a', label: 'Finished', color: '#1', values: [0, 3, null] }, { id: 'b', label: 'Added', color: '#2', values: [0, 0, 2] }]
  const chart = { names: ['Mon', 'Tue', 'Wed'], marks, unit: 'tasks', stacked: false, empty: () => 'No reading' }
  const told = (stacked: boolean, i: number) => toldOf({ ...chart, stacked }, i).map((m) => `${m.label} ${m.text}`)
  assert.deepEqual([0, 1, 2].map((i) => told(false, i)), [['Finished 0', 'Added 0'], ['Finished 3', 'Added 0'], ['Finished No reading', 'Added 2']])
  assert.deepEqual([0, 1, 2].map((i) => told(true, i)), [[], ['Finished 3'], ['Finished No reading', 'Added 2']])
})

test('a day’s report has a finished day’s room from the start, and never less for a short today', () => {
  const day = { guess: 760, day: 630, fontScale: 1 }
  assert.equal(roomOf({ ...day, drawn: false }), 630)
  assert.equal(roomOf({ ...day, drawn: true }), 630)
  assert.equal(roomOf({ ...day, drawn: true, had: 421 }), 630, 'today took 421')
  assert.equal(roomOf({ ...day, drawn: true, had: 700 }), 700, 'a busier day keeps its own')
  // Of several days: the guess until it is drawn, then the most it has needed.
  const days = { guess: 760, fontScale: 1 }
  assert.deepEqual([roomOf({ ...days, drawn: false }), roomOf({ ...days, drawn: true }), roomOf({ ...days, drawn: true, had: 500 })], [760, 0, 500])
  assert.equal(roomOf({ ...day, drawn: false, fontScale: 3 }), 630 * 1.6)
})

test('nothing is drawn as 0 where nothing was recorded', () => {
  const values = [2, null, 0, 4]
  const marks = [{ id: 'a', label: 'A', color: '#1', values }]
  const frame = frameOf({ marks, unit: 'tasks', stacked: true, count: 4, width: 320, height: 160, letter: 11 })
  const [column] = columnPaths(marks, frame, 3)
  assert.equal(column.d.split('M').length - 1, 1, 'a column for the 2, none for a null or a 0')
  assert.equal(column.running.split('M').length - 1, 1, 'the day still filling up is drawn apart')
  const line = linePath([1, null, 3, 4], frame)
  assert.equal(line.d.split('M').length - 1, 2, 'the line breaks')
  assert.deepEqual(line.alone, [0])
  const spark = sparkPaths(values, (i) => i !== 1)
  assert.deepEqual(spark.base.match(/M\d+/g), ['M0', 'M2', 'M3'], 'a recorded 0 has its foot on the ground and a gap has nothing')
})

test('the hatch over unrecorded days stays inside them', () => {
  const at = [...hatch(100, 130, 10, 50).matchAll(/[ML]([\d.]+) ([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])])
  assert.ok(at.length > 6)
  for (const [x, y] of at) assert.ok(x >= 100 && x <= 130 && y >= 10 && y <= 50, `${x} ${y}`)
})

test('a filter leaves the tools in their order and measures the bars by the longest one left', () => {
  const tools = [
    { name: 'list', calls: 500, errors: 10, elapsed: 1000, timed: 500 },
    { name: 'get_task', calls: 10, errors: 3, elapsed: 800, timed: 4 },
    { name: 'get_date', calls: 2, errors: 1, elapsed: 2000, timed: 0 },
  ] as any[]
  const { filtered, largest } = rankTools(tools, ' GET ', 'rate')
  assert.equal(filtered[0].name, 'get_date')
  assert.equal(largest, 0.5)
  assert.equal(rankTools(tools, '', 'time').largest, 200)
  assert.equal(tools[0].name, 'list')
})

test('Hide balances is one setting for Money and Analytics', async () => {
  const kept = new Map<string, string>()
  ;(globalThis as any).localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
  const { balancesHidden, hideBalances, onHideBalances } = await import('../finance/privacy.ts')
  let told = 0
  const stop = onHideBalances(() => told++)
  // The value Money already stores.
  kept.set('totem_money_hidden', '1')
  assert.equal(balancesHidden(), true)
  hideBalances(false)
  assert.deepEqual([balancesHidden(), told, kept.get('totem_money_hidden')], [false, 1, '0'])
  stop()
  hideBalances(true)
  assert.equal(told, 1)
})
