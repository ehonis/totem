import React from 'react'
import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useHideBalances } from '../../finance/privacy'
import { SECTIONS } from '../sections'
import { answer, type Mode } from '../testing'
import { asked, atNoon, bridge, broken, dates, open, section, settled } from '../testingPage'

atNoon()

/** Each report by its heading (a page of one has none), and the section of the API it reads. */
const REPORTS: [page: string, title: string | null, api: string][] = [
  ['work', 'When you work with agents', 'work-pattern'], ['work', 'What shipped', 'shipped'], ['work', 'Task pace', 'tasks'],
  ['agents', 'Chat cost at API prices', 'cost'], ['agents', 'How long agents worked', 'agent-time'], ['agents', 'Which model gets which work', 'models'], ['agents', 'Time lost to limits', 'limits'],
  ['sleep', null, 'sleep'], ['spending', null, 'spending'],
  ['machines', 'Power the fleet used', 'fleet-power'], ['machines', 'Connectors that failed', 'connectors'],
]
const PAGES = [...new Set(REPORTS.map(([page]) => page))]
const report = (title: string | null) => title ? screen.getByRole('region', { name: title }) : document.querySelector('.an-body') as HTMLElement
const press = (name: string | RegExp) => fireEvent.click(within(dates()).getByRole('button', { name }))
const asks = (api: string) => asked.filter((u) => u.includes(`/analytics/${api}?`))
const text = (title: string | null) => report(title).textContent!
const figure = (title: string | null, label: string) => within(report(title)).getByText(label, { selector: 'dt' }).nextElementSibling!.querySelector('strong')!.textContent
/** An answer held back until it is let go. */
const hold = () => { let free = () => {}; const until = new Promise<void>((r) => { free = r }); return { until, free: () => free() } }

describe('the groups', () => {
  it('open on their first page, list their pages, and say where you are', async () => {
    bridge()
    open('/analytics')
    const top = () => within(screen.getByRole('navigation', { name: 'Analytics' }))
    expect(top().getAllByRole('button').map((b) => b.textContent)).toEqual(['Overview', 'Work', 'AI', 'Health', 'Money', 'Machines'])
    expect(document.querySelector('.an-pages')).toBeNull()
    for (const [group, first, pages] of [['Work', 'work', ['Summary', 'Activity', 'Development']], ['AI', 'agents', ['Summary', 'AI usage', 'T3 Code', 'MCP tools', 'CLIProxy']], ['Health', 'sleep', ['Sleep', 'Habits']]] as const) {
      fireEvent.click(top().getByRole('button', { name: group }))
      expect(window.location.pathname).toBe(`/analytics/${first}`)
      const listed = within(screen.getByRole('navigation', { name: group })).getAllByRole('button')
      expect(listed.map((b) => b.textContent)).toEqual(pages)
      expect(listed.map((b) => b.getAttribute('aria-current'))).toEqual(pages.map((_, i) => i ? null : 'page'))
      expect(top().getByRole('button', { name: group }).getAttribute('aria-current')).toBe('true')
    }
    fireEvent.click(top().getByRole('button', { name: 'Machines' }))
    expect(top().getByRole('button', { name: 'Machines' }).getAttribute('aria-current')).toBe('page')
    expect(document.querySelector('.an-pages')).toBeNull()
    await settled()
  })

  it('hold every report the page has, each once', () => {
    expect(SECTIONS.map((s) => s.id)).toEqual(expect.arrayContaining(PAGES))
    expect(new Set(SECTIONS.map((s) => s.id)).size).toBe(SECTIONS.length)
  })
})

describe('every report', () => {
  it.each(PAGES)('%s: steps and compares through the page’s own dates', async (page) => {
    bridge()
    open(`/analytics/${page}`)
    await settled()
    const apis = REPORTS.filter(([p]) => p === page).map(([, , api]) => api)
    for (const api of apis) expect(asks(api), api).toEqual([`/api/analytics/${api}?from=2026-05-12&to=2026-06-10&compare=previous`])
    for (const [, title] of REPORTS.filter(([p]) => p === page)) expect(report(title).querySelector('.an-change[title]'), title ?? page).not.toBeNull()
    press('Previous 30 days')
    await waitFor(() => { for (const api of apis) expect(asks(api)[1], api).toBe(`/api/analytics/${api}?from=2026-04-12&to=2026-05-11&compare=previous`) })
    await settled()
    // With Compare off no change is left, not even while the answers are asked for again.
    const wait = hold()
    vi.stubGlobal('fetch', vi.fn(async (url: any) => { asked.push(String(url)); await wait.until; return Response.json(answer(String(url))) }))
    press('Compare')
    const none = () => { expect(document.querySelector('.an-change[title]')).toBeNull(); expect(screen.queryByRole('columnheader', { name: 'Change' })).toBeNull(); expect(document.querySelector('.an-models .an-change')).toBeNull(); expect(document.body.textContent).not.toMatch(/Compared with|No comparison/) }
    none()
    wait.free()
    await settled()
    none()
  })

  it.each(PAGES)('%s: loads, says so when it fails, and tries again', async (page) => {
    const wait = hold()
    let fail = true
    bridge('full', async () => { await wait.until; return fail ? broken() : undefined as any })
    open(`/analytics/${page}`)
    const titles = REPORTS.filter(([p]) => p === page).map(([, title]) => title)
    expect(screen.getAllByRole('status')).toHaveLength(titles.length)
    for (const title of titles) expect(text(title)).toMatch(/Loading [a-z ]+…/)
    wait.free()
    await waitFor(() => { for (const title of titles) expect(within(report(title)).getByRole('alert').textContent).toMatch(/didn’t load/) })
    expect(document.querySelector('.an-figures')).toBeNull()
    fail = false
    for (const title of titles) fireEvent.click(within(report(title)).getByRole('button', { name: 'Try again' }))
    await settled()
    expect(screen.queryByRole('alert')).toBeNull()
    for (const title of titles) expect(report(title).querySelector('.an-figures'), title ?? page).not.toBeNull()
  })

  it.each(PAGES)('%s: tells never recorded, not in these days, and nothing apart, with no figure for any', async (page) => {
    const titles = REPORTS.filter(([p]) => p === page).map(([, title]) => title)
    const said: string[][] = titles.map(() => [])
    for (const mode of ['never', 'outside', 'nothing'] as Mode[]) {
      bridge(mode)
      const { unmount } = open(`/analytics/${page}`)
      await settled()
      titles.forEach((title, i) => {
        expect(report(title).querySelector('.an-figures'), `${title} ${mode}`).toBeNull()
        said[i].push(report(title).querySelector('.an-state')!.textContent!)
      })
      unmount()
    }
    for (const [never, outside, nothing] of said) {
      expect(never).not.toMatch(/nothing happened|No login reached|begin/)
      expect(outside).toMatch(/begin Jun 30/)
      expect(nothing).toMatch(/nothing happened|No login reached a limit|No night was recorded/)
    }
  })

  it.each(REPORTS)('%s, %s: says what it covers when its history is short, and draws no missing day as 0', async (page, title) => {
    bridge('partly')
    open(`/analytics/${page}`)
    await settled()
    const box = report(title)
    expect(box.textContent).toContain('Records begin May 17. Not recorded: May 22 – 23.')
    expect(box.textContent).toContain('No comparison: some of these days, or of the ones before them, were not recorded.')
    expect(box.querySelector('.an-change[title]')).toBeNull()
    const plot = [...box.querySelectorAll('.an-plot')].find((p) => p.querySelector('svg'))
    if (plot) expect([...plot.querySelectorAll('[data-gap]')].map((g) => g.getAttribute('data-gap'))).toEqual(['0-4', '10-11'])
  })

  it.each(['work', 'agents', 'machines'])('%s: gives a report the same room in every state', async (page) => {
    const rooms = new Set<string>()
    for (const mode of ['full', 'partly', 'never', 'outside', 'nothing'] as Mode[]) {
      bridge(mode)
      const { unmount } = open(`/analytics/${page}`)
      const kinds = () => [...document.querySelectorAll<HTMLElement>('.an-report')].map((r) => `${r.className} ${r.dataset.room}`).join(' | ')
      rooms.add(kinds())
      await settled()
      rooms.add(kinds())
      for (const r of document.querySelectorAll('.an-report')) expect(r.children[1].matches('.an-panel, .an-state')).toBe(true)
      unmount()
    }
    expect(rooms.size).toBe(1)
    // `grid` or `table` as a class is Tailwind's too, and lays the report out as one.
    for (const report of [...rooms][0].split(' | ')) expect(report).toMatch(/^an-report (grid|list|chart|split|table|rows)$/)
  })

  it.each(['sleep', 'spending'])('%s: says what is missing under the figures, which stay first', async (page) => {
    bridge('partly')
    open(`/analytics/${page}`)
    await settled()
    const [figures] = document.querySelector('.an-panel')!.children
    expect(figures.matches('.an-figures')).toBe(true)
    for (const said of document.querySelectorAll('.an-partly')) expect(figures.compareDocumentPosition(said) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(document.querySelectorAll('.an-partly').length).toBeGreaterThan(0)
  })

  it('is not left in a month’s room, or a month in a day’s, while the other loads', async () => {
    bridge()
    open('/analytics/work')
    await settled()
    const wait = hold()
    bridge('full', async () => { await wait.until; return undefined as any })
    press('Previous 30 days')
    expect(report('Task pace').querySelector('.an-figures')).not.toBeNull()
    expect(report('Task pace').className).toBe('an-report')
    press('Day')
    expect(report('Task pace').className).toBe('an-report one')
    expect(report('Task pace').querySelector('.an-figures')).toBeNull()
    expect(text('Task pace')).toContain('Loading tasks added or finished…')
    wait.free()
    await settled()
  })
})

describe('Work', () => {
  const TITLE = 'When you work with agents'

  it('marks a count of tasks in whole ones', async () => {
    // Never more than two a day, which would be marked in halves.
    bridge('full', (url) => {
      const given = answer(url)
      return { ...given, series: given.series.map((l) => ({ ...l, values: l.values!.map((v) => typeof v === 'number' ? Math.min(v, 2) : v) })) }
    })
    open('/analytics/work')
    await settled()
    const marks = [...report('Task pace').querySelectorAll('.an-plot text')].map((t) => t.textContent!).filter((t) => /^[\d.]+$/.test(t)).map(Number)
    expect(marks.length).toBeGreaterThan(2)
    expect(marks.filter((m) => !Number.isInteger(m))).toEqual([])
  })

  it('reads the grid by keyboard, by weekday and hour, over finished days only', async () => {
    bridge()
    open('/analytics/work')
    await settled()
    expect(figure(TITLE, 'Busiest hour')).toBe('Mon 11 AM')
    expect(text(TITLE)).toContain('7 on average over 4 Mondays')
    const grid = screen.getByRole('slider', { name: 'Messages by weekday and hour' })
    fireEvent.change(grid, { target: { value: '11' } })
    expect(grid.getAttribute('aria-valuetext')).toBe('Monday, 11 AM to 12 PM: 7 messages on average over 4 Mondays')
    fireEvent.keyDown(grid, { key: 'ArrowDown' })
    expect(grid.getAttribute('aria-valuetext')).toMatch(/^Tuesday, 11 AM to 12 PM: /)
    expect(document.querySelector('.an-tip')!.textContent).toMatch(/^Tuesday, 11 AM/)
    fireEvent.keyDown(grid, { key: 'Escape' })
    expect(document.querySelector('.an-tip')).toBeNull()
    fireEvent.click(within(report(TITLE)).getByRole('button', { name: 'Messages by weekday and hour: show a table' }))
    expect(within(report(TITLE)).getAllByRole('row')).toHaveLength(25)
  })

  it('hatches a weekday with no finished day instead of calling it quiet', async () => {
    bridge('full', (url) => { const r = answer(url); if (r.breakdowns.heatmap) r.breakdowns.heatmap[2] = { weekday: 3, days: 0, hours: Array(24).fill(0) }; return r })
    open('/analytics/work')
    await settled()
    expect(document.querySelectorAll('.an-cells-none')).toHaveLength(1)
    const grid = screen.getByRole('slider', { name: 'Messages by weekday and hour' })
    fireEvent.change(grid, { target: { value: String(2 * 24 + 9) } })
    expect(grid.getAttribute('aria-valuetext')).toBe('Wednesday: No finished Wednesday recorded')
    fireEvent.click(within(report(TITLE)).getByRole('button', { name: /: show a table$/ }))
    expect(within(report(TITLE)).getAllByRole('row')[10].querySelectorAll('td')[2].textContent).toBe('–')
  })

  it('has no busiest hour for today, whose hours are not in yet, and one day’s own for a day that is over', async () => {
    bridge()
    open('/analytics/work?range=day')
    await settled()
    expect(figure(TITLE, 'Busiest hour')).toBe('–')
    expect(text(TITLE)).toContain('Its hours are added once today is over.')
    expect(screen.queryByRole('slider', { name: /^Messages/ })).toBeNull()
    press('Previous day')
    await settled()
    const grid = screen.getByRole('slider', { name: 'Messages by hour' })
    fireEvent.change(grid, { target: { value: '12' } })
    expect(grid.getAttribute('aria-valuetext')).toMatch(/^Tuesday, 12 PM to 1 PM: \d+ messages$/)
    expect(text(TITLE)).not.toContain('average')
  })

  it('prints an insight the bridge found, once, with how many days it rests on, and none otherwise', async () => {
    bridge()
    open('/analytics/work')
    await settled()
    expect(document.querySelector('.an-insight')).toBeNull()
    press('90 days')
    await settled()
    expect([...document.querySelectorAll('.an-insight')].map((p) => p.textContent)).toEqual([expect.stringMatching(/^Over 64 weekdays/)])
  })

  it('asks GitHub only on its own page, for a month at most, and once with Compare on or off', async () => {
    bridge()
    open('/analytics')
    await settled()
    for (const id of ['agents', 'sleep', 'spending', 'machines']) { fireEvent.click(section(id)); await settled() }
    expect(asks('shipped')).toEqual([])
    fireEvent.click(section('work'))
    await settled()
    expect(asks('shipped')).toHaveLength(1)
    press('Compare')
    await settled()
    expect(asks('shipped')).toHaveLength(1)
    expect(figure('What shipped', 'Pull requests merged')).toMatch(/^\d+$/)
    expect(report('What shipped').querySelector('.an-change[title]')).toBeNull()
    press('Compare')
    press('90 days')
    await settled()
    expect(asks('shipped')).toHaveLength(1)
    expect(text('What shipped')).toContain('More than 31 days take GitHub a while')
    expect(report('What shipped').querySelector('.an-figures')).toBeNull()
    fireEvent.click(within(report('What shipped')).getByRole('button', { name: 'Read them' }))
    await waitFor(() => expect(asks('shipped')).toHaveLength(2))
    await settled()
    expect(report('What shipped').querySelector('.an-figures')).not.toBeNull()
    press('Previous 90 days')
    await settled()
    expect(asks('shipped')).toHaveLength(2)
    expect(within(report('What shipped')).getByRole('button', { name: 'Read them' })).toBeTruthy()
  })

  it.each(['refused', 'half'] as Mode[])('What shipped: pull requests GitHub would not give (%s) are not none, and the tasks still show', async (mode) => {
    let as = mode
    bridge('full', (url) => answer(url, as))
    open('/analytics/work')
    await settled()
    const box = within(report('What shipped'))
    expect(box.getByRole('alert').textContent).toMatch(/^GitHub did not answer for every day; on those, pull requests are not recorded\./)
    expect(figure('What shipped', 'Pull requests merged')).toMatch(mode === 'refused' ? /^–$/ : /^\d+$/)
    expect(figure('What shipped', 'Tasks finished')).toMatch(/^\d+$/)
    expect(box.getByText('Book the climbing course')).toBeTruthy()
    expect(text('What shipped')).not.toMatch(/Nothing was finished|No finished work/)
    as = 'full'
    fireEvent.click(box.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(box.queryByRole('alert')).toBeNull())
    expect(figure('What shipped', 'Pull requests merged')).toMatch(/^\d+$/)
  })

  it('What shipped: a refused stretch with no task finished either is not called an empty one', async () => {
    bridge('full', (url) => { const r = answer(url, 'refused'); if (url.includes('/shipped')) { r.series[2] = { ...r.series[2], total: 0, values: r.dates.map(() => 0) }; r.breakdowns.items = [] } return r })
    open('/analytics/work')
    await settled()
    expect(figure('What shipped', 'Pull requests merged')).toBe('–')
    expect(text('What shipped')).toContain('No tasks were finished in these days.')
    expect(text('What shipped')).not.toMatch(/Nothing was finished|nothing happened/)
  })
})

describe('AI', () => {
  it('asks for the limits last, once the others are in, and only on this page', async () => {
    const wait = hold()
    bridge('full', async (url) => { if (url.includes('/models')) await wait.until; return undefined as any })
    open('/analytics/work')
    await settled()
    expect(asks('limits')).toEqual([])
    fireEvent.click(section('agents'))
    await waitFor(() => expect(report('How long agents worked').querySelector('.an-figures')).not.toBeNull())
    expect(asks('limits')).toEqual([])
    expect(text('Time lost to limits')).toContain('Loading limits reached…')
    wait.free()
    await waitFor(() => expect(asks('limits')).toHaveLength(1))
    expect(asked[asked.length - 1]).toContain('/limits?')
    await settled()
  })

  it('a slow or failed report holds up none of the others', async () => {
    bridge('full', (url) => url.includes('/cost') ? broken() : undefined)
    open('/analytics/agents')
    await settled()
    expect(within(report('Chat cost at API prices')).getByRole('alert').textContent).toMatch(/didn’t load/)
    expect(asks('limits')).toHaveLength(1)
    for (const title of ['How long agents worked', 'Which model gets which work', 'Time lost to limits']) expect(report(title).querySelector('.an-figures')).not.toBeNull()
  })

  it.each(['cost', 'agent-time', 'models'])('asks for the limits all the same when %s never answers, for each new stretch of days', async (dead) => {
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: new Date('2026-06-10T16:00:00Z') })
    bridge('full', (url) => url.includes(`/${dead}?`) ? new Promise<Response>(() => {}) : undefined)
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
    open('/analytics/agents')
    await pass(2500)
    expect(asks('limits')).toEqual([])
    await pass(1000)
    expect(asks('limits')).toHaveLength(1)
    expect(report('Time lost to limits').querySelector('.an-figures')).not.toBeNull()
    press('Previous 30 days')
    await pass(2500)
    expect(asks('limits')).toHaveLength(1)
    await pass(1000)
    // React draws at the end of each pass; stepping then waits a moment for the dates to settle.
    await pass(200)
    expect(asks('limits')).toHaveLength(2)
  })

  it('says of one day that it is one', async () => {
    bridge('full', (url) => { const r = answer(url); if (url.includes('/agent-time')) r.breakdowns.projects = r.breakdowns.jobs = []; return r })
    open('/analytics/agents?range=day')
    await settled()
    expect(text('How long agents worked')).toContain('No chat has a time today.')
    fireEvent.click(within(report('How long agents worked')).getByRole('button', { name: 'Job' }))
    expect(text('How long agents worked')).toContain('No job ran today.')
  })

  it('cost is at API prices by project or model, never called spending, and says how many replies had a price', async () => {
    bridge()
    open('/analytics/agents')
    await settled()
    const box = within(report('Chat cost at API prices'))
    expect(figure('Chat cost at API prices', 'Replies with a price')).toBe('359 of 489')
    expect(text('Chat cost at API prices')).toContain('not money paid')
    expect(text('Chat cost at API prices')).not.toMatch(/\bspen[dt]/i)
    expect(box.getByRole('table', { name: 'Projects' })).toBeTruthy()
    fireEvent.click(box.getByRole('button', { name: 'Model' }))
    expect(within(box.getByRole('table', { name: 'Models' })).getAllByRole('row')[1].textContent).toMatch(/^claude-opus-5-6\$/)
    fireEvent.click(section('machines'))
    await settled()
    fireEvent.click(section('agents'))
    await settled()
    expect(within(report('Chat cost at API prices')).getByRole('table', { name: 'Models' })).toBeTruthy()
  })

  it('days with only unpriced replies have no cost, not one of nothing', async () => {
    let unpriced = 14
    bridge('full', (url) => { const r = answer(url); if (url.includes('/cost')) { for (const l of r.series.slice(0, 2)) { l.total = 0; l.values = r.dates.map(() => 0) } r.series[2].total = unpriced; r.breakdowns.projects = []; r.breakdowns.models = [] } return r })
    const { unmount } = open('/analytics/agents')
    await settled()
    expect(text('Chat cost at API prices')).toContain('None of the 14 replies in these days has a price.')
    expect(text('Chat cost at API prices')).not.toContain('$')
    unmount()
    unpriced = 1
    open('/analytics/agents?range=day')
    await settled()
    expect(text('Chat cost at API prices')).toContain('The one reply today has no price.')
  })

  it('counts each project’s replies by model, with the ones that name none told apart', async () => {
    bridge()
    open('/analytics/agents')
    await settled()
    const table = screen.getByRole('table', { name: 'Replies by project and model' })
    const heads = within(table).getAllByRole('columnheader').map((h) => h.textContent)
    expect(heads[heads.length - 1]).toBe('Not recorded')
    const rows = within(table).getAllByRole('row').slice(1).map((r) => [...r.querySelectorAll('td')].map((c) => parseInt(c.textContent!)))
    const foot = rows.pop()!
    expect(rows.reduce((sums, r) => sums.map((n, i) => n + r[i]), foot.map(() => 0))).toEqual(foot)
  })

  it('no login reaching a limit is told as that', async () => {
    bridge('nothing')
    open('/analytics/agents')
    await settled()
    expect(report('Time lost to limits').querySelector('.an-state')!.textContent).toBe('No login reached a limit.')
  })
})

describe('Sleep', () => {
  it('reads bedtimes as times and says how they moved in minutes, not percent', async () => {
    bridge()
    open('/analytics/sleep')
    await settled()
    expect(figure(null, 'Bedtime')).toMatch(/^1[12]:\d\d [AP]M$/)
    const moved = [...document.querySelectorAll('.an-figures dd')].slice(1, 3).map((d) => d.querySelector('.an-change')!.textContent)
    for (const m of moved) expect(m).toMatch(/^[\d.]+ (min|h) (later|earlier)$/)
    expect(within(screen.getByRole('table', { name: 'By weekday' })).getAllByRole('row')).toHaveLength(8)
  })

  it('shows a night with no recovery reading as not recorded, never 0%', async () => {
    bridge('full', (url) => { const r = answer(url); r.series[4] = { ...r.series[4], total: null, previousTotal: null, values: r.dates.map(() => null) }; return r })
    open('/analytics/sleep?range=day')
    await settled()
    expect(figure(null, 'Recovery')).toBe('–')
  })
})

describe('Spending', () => {
  const amounts = () => [document.body.innerHTML, ...[...document.querySelectorAll('*')].flatMap((e) => [...e.attributes].map((a) => a.value))].filter((t) => /[$¢]\s?\d|\d+%/.test(t))

  it('asks for nothing and shows no amount while balances are hidden, and shares that with Money', async () => {
    localStorage.setItem('totem_money_hidden', '1')
    bridge()
    open('/analytics/spending')
    expect(screen.getByRole('heading', { name: 'Balances are hidden' })).toBeTruthy()
    press('Week')
    await act(() => new Promise((r) => setTimeout(r, 200)))
    expect(asked).toEqual([])
    expect(amounts()).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Show balances' }))
    expect(localStorage.getItem('totem_money_hidden')).toBe('0')
    await waitFor(() => expect(document.querySelector('.an-figures')).not.toBeNull())
    expect(amounts()).not.toEqual([])
  })

  it('takes every amount away at once when they are hidden from Money or another window', async () => {
    bridge()
    const Money = () => { const [hidden, hide] = useHideBalances(); return <button onClick={() => hide(!hidden)}>Hide in Money</button> }
    render(<Money />)
    open('/analytics/spending')
    await settled()
    fireEvent.change(screen.getByRole('slider', { name: 'Spending by day' }), { target: { value: '9' } })
    expect(document.querySelector('.an-tip')!.textContent).toMatch(/\$/)
    fireEvent.click(screen.getByRole('button', { name: 'Hide in Money' }))
    expect(screen.getByRole('heading', { name: 'Balances are hidden' })).toBeTruthy()
    expect(amounts()).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Show balances' }))
    await settled()
    localStorage.setItem('totem_money_hidden', '1')
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'totem_money_hidden', newValue: '1' })) })
    expect(amounts()).toEqual([])
  })

  it('names the months a connection has no data for', async () => {
    bridge('partly')
    open('/analytics/spending')
    await settled()
    expect(text(null)).toContain('Travel card has no data before Jun 1, so May is short. Store card has no data before May 17 or after May 24, so May and June are short.')
    const may = within(screen.getByRole('table', { name: 'Months' })).getAllByRole('row')[1]
    expect(may.textContent).toContain('Short: days missing from Everyday account, Travel card and Store card')
  })

  it('says once when its only connection stopped', async () => {
    bridge('full', (url) => {
      const r = answer(url)
      const until = '2026-05-20'
      r.coverage.until = until
      r.breakdowns.connections = [{ id: 'bank', name: 'Everyday account', since: '2026-01-01', until }]
      r.breakdowns.months = (r.breakdowns.months as any[]).map((m) => ({ ...m, missing: ['bank'] }))
      return r
    })
    open('/analytics/spending')
    await settled()
    expect(text(null).match(/May 20/g)).toHaveLength(1)
    expect(text(null)).toContain('Last recorded May 20.')
    expect(text(null)).toContain('Short: days missing from Everyday account')
  })

  it('shows one category’s days when it is picked, and all of them again', async () => {
    bridge()
    open('/analytics/spending')
    await settled()
    fireEvent.click(within(screen.getByRole('table', { name: 'Categories' })).getByRole('button', { name: 'Groceries' }))
    expect(screen.getByRole('slider', { name: 'Groceries by day' })).toBeTruthy()
    const axis = [...document.querySelectorAll('.an-plot text')].map((t) => t.textContent!).filter((t) => t.startsWith('$'))
    expect(axis.length).toBeGreaterThan(1)
    expect(axis.filter((t) => t.endsWith('.00'))).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'All spending' }))
    expect(screen.getByRole('slider', { name: 'Spending by day' })).toBeTruthy()
  })
})

describe('Machines', () => {
  it('lists only the connectors that failed, of how many, and tells no failure from no record', async () => {
    bridge('full', (url) => { const r = answer(url); if (url.includes('/connectors')) { r.series[1] = { ...r.series[1], total: 0 }; r.breakdowns.failedCalls = r.breakdowns.failedCalls.map((l: any) => ({ ...l, total: 0 })); for (const l of r.series.slice(2)) { l.total = null; l.values = r.dates.map(() => null) } r.breakdowns.checks = []; r.breakdowns.failedChecks = [] } return r })
    open('/analytics/machines')
    await settled()
    expect(within(report('Connectors that failed')).getByRole('region', { name: 'Calls by agents' }).textContent).toContain('None failed in these days.')
    expect(within(report('Connectors that failed')).getByRole('region', { name: 'Checks by Totem' }).textContent).toContain('Not recorded in these days.')
    expect(figure('Connectors that failed', 'Failed checks')).toBe('–')
  })

  it('dates the changes of machines compared on their own, and says why the totals have none', async () => {
    bridge('full', (url) => { const r = answer(url); if (url.includes('fleet')) { r.series = r.series.map((l) => ({ ...l, previousTotal: null })); (r.breakdowns.machines as any[])[2].previousTotal = null } return r })
    open('/analytics/machines')
    await settled()
    expect(within(report('Power the fleet used')).getByRole('columnheader', { name: 'Change' })).toBeTruthy()
    expect(text('Power the fleet used')).toContain('Compared with Apr 12 – May 11, up to this time on the last day. The totals have no comparison, since not everything in them was recorded on all of those days.')
    expect(text('Power the fleet used')).not.toContain('No comparison:')
    expect(text('Connectors that failed')).not.toContain('The totals')
  })

  it('says whose price the power is at', async () => {
    let rate: any = { centsPerKwh: 17.5, source: 'custom', state: null }
    bridge('full', (url) => { const r = answer(url); if (url.includes('fleet')) r.breakdowns.rate = rate; return r })
    const { unmount } = open('/analytics/machines')
    await settled()
    expect(figure('Power the fleet used', 'Price of a kWh')).toBe('17.5¢')
    expect(text('Power the fleet used')).toContain('Set in Fleet')
    unmount()
    rate = { centsPerKwh: 16, source: 'national', state: null }
    open('/analytics/machines')
    await settled()
    expect(text('Power the fleet used')).toContain('US average')
  })
})
