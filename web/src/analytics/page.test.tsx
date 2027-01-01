import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { buildPath, parseLocation, resolveTarget, toRoute } from '../router'
import { SECTIONS } from './sections'
import { whatChanged } from './summary'
import { TODAY, answer, type Mode } from './testing'
import { address, asked, atNoon, bridge, broken, dates, open, section, settled, travel } from './testingPage'
import type { Report } from './report'

vi.mock('../cliproxy/CliproxyView', () => ({ default: () => <p>Logins now</p> }))

atNoon()

describe('dates', () => {
  it('hold in every section, in the address, and through Back', async () => {
    bridge()
    open('/analytics/tools')
    await settled()
    expect(asked[0]).toBe('/api/analytics/tools?from=2026-05-12&to=2026-06-10&compare=previous&scope=interactive')
    fireEvent.click(within(dates()).getByRole('button', { name: 'Week' }))
    fireEvent.click(within(dates()).getByRole('button', { name: 'Previous week' }))
    fireEvent.click(within(dates()).getByRole('button', { name: 'Compare' }))
    for (const { id } of SECTIONS) {
      fireEvent.click(section(id))
      expect(window.location.pathname + window.location.search).toBe(`/analytics/${id}?range=week&on=2026-06-03&compare=off`)
      expect(within(dates()).getByText('May 28 – Jun 3')).toBeTruthy()
      await settled()
      expect(asked[asked.length - 1], id).toMatch(/from=2026-05-28&to=2026-06-03(?!.*compare)/)
    }
    fireEvent.click(within(dates()).getByRole('button', { name: 'Day' }))
    fireEvent.click(section('Habits'))
    // Back to Development's address, which was left on a day, then to one still on the week.
    window.history.replaceState(null, '', '/analytics/activity?range=month&on=2026-04-30')
    act(() => { window.dispatchEvent(new PopStateEvent('popstate')) })
    expect(within(dates()).getByText('April')).toBeTruthy()
    expect(section('Activity').getAttribute('aria-current')).toBe('page')
    expect(window.location.search).toBe('?range=month&on=2026-04-30')
    await settled()
    expect(asked[asked.length - 1]).toContain('from=2026-04-01&to=2026-04-30')
  })

  it('belong to each entry of the history, which Back and Forward read and never rewrite', async () => {
    bridge()
    open('/analytics/habits?range=week&on=2026-06-03')
    fireEvent.click(section('sleep'))
    fireEvent.click(within(dates()).getByRole('button', { name: 'Previous week' }))
    fireEvent.click(section('machines'))
    fireEvent.click(within(dates()).getByRole('button', { name: 'Day' }))
    const [habits, sleep, machines] = ['/analytics/habits?range=week&on=2026-06-03', '/analytics/sleep?range=week&on=2026-05-27', '/analytics/machines?range=day&on=2026-05-27']
    const labels: Record<string, string> = { [habits]: 'May 28 – Jun 3', [sleep]: 'May 21 – 27', [machines]: 'Wed, May 27' }
    const shows = (path: string) => { expect(address()).toBe(path); expect(within(dates()).getByText(labels[path], { selector: 'strong' })).toBeTruthy() }
    shows(machines)
    const wrote = vi.spyOn(window.history, 'replaceState')
    for (const [by, path] of [[-1, sleep], [-1, habits], [2, machines], [-2, habits], [1, sleep]] as const) { await travel(by); shows(path) }
    expect(wrote).not.toHaveBeenCalled()
    wrote.mockRestore()
    expect(section('sleep').getAttribute('aria-current')).toBe('page')
  })

  it('stay as they are behind the Settings dialog, whose address is its own', async () => {
    bridge()
    const onAddress = vi.fn()
    open('/analytics/habits', { onAddress })
    fireEvent.click(within(dates()).getByRole('button', { name: 'Week' }))
    expect(onAddress).toHaveBeenCalledTimes(1)
    window.history.pushState(null, '', '/settings/usage')
    // Something behind the dialog draws again.
    act(() => { vi.setSystemTime(new Date('2026-06-11T16:00:00Z')); window.dispatchEvent(new Event('focus')) })
    expect(within(dates()).getByText('Jun 5 – 11')).toBeTruthy()
    expect(address()).toBe('/settings/usage')
  })

  it('stop at today, and go back to it in one press', async () => {
    bridge()
    open('/analytics/activity?range=day')
    const next = () => within(dates()).getByRole('button', { name: 'Next day' }) as HTMLButtonElement
    expect(next().disabled).toBe(true)
    expect(within(dates()).queryByRole('button', { name: 'Back to today' })).toBeNull()
    for (let i = 0; i < 3; i++) {
      fireEvent.click(within(dates()).getByRole('button', { name: 'Previous day' }))
      await act(() => new Promise((r) => setTimeout(r, 20)))
    }
    expect(within(dates()).getByText('Sun, Jun 7')).toBeTruthy()
    expect(next().disabled).toBe(false)
    fireEvent.click(within(dates()).getByRole('button', { name: 'Back to today' }))
    expect(within(dates()).getByText('Today', { selector: 'strong' })).toBeTruthy()
    await settled()
    // Only the day it stopped on is asked for, not each one passed.
    expect(asked.filter((u) => /2026-06-0[89]/.test(u))).toEqual([])
  })

  it('chosen by hand are checked before anything is asked for', async () => {
    bridge()
    open('/analytics/activity')
    await settled()
    fireEvent.click(within(dates()).getByRole('button', { name: 'Custom' }))
    const show = screen.getByRole('button', { name: 'Show these days' }) as HTMLButtonElement
    const before = asked.length
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-06-12' } })
    expect(show.disabled).toBe(true)
    fireEvent.submit(show.closest('form')!)
    expect(screen.getByRole('alert').textContent).toMatch(/after/)
    expect(asked.length).toBe(before)
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-04-05' } })
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-04-20' } })
    fireEvent.click(show)
    expect(window.location.search).toBe('?range=custom&from=2026-04-05&to=2026-04-20')
    await settled()
    expect(asked[asked.length - 1]).toContain('from=2026-04-05&to=2026-04-20')
  })

  it('follow the owner’s time zone when this device is ahead of it', async () => {
    localStorage.setItem('totem.analytics.tz', 'Asia/Tokyo')
    bridge('full', (url) => url.includes('to=2026-06-11') ? new Response('{"error":"future"}', { status: 400 }) : undefined)
    open('/analytics/activity?range=day')
    await waitFor(() => expect(asked[asked.length - 1]).toContain(`from=${TODAY}&to=${TODAY}`))
    await settled()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

it('shows an answer when nothing can be saved on this device', async () => {
  localStorage.clear()
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
  bridge()
  open('/analytics/activity')
  await settled()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(document.querySelector('.an-figures')).not.toBeNull()
  vi.restoreAllMocks()
})

describe('every section', () => {
  /** One answer or two, and a chart; the pages of several reports are in reports/reports.test.tsx. */
  const ONE = ['tools', 'activity', 'habits', 'ai', 'cliproxy', 'dev']

  it.each(ONE)('%s: loads, says so when it fails, and tries again', async (id) => {
    let fail = true
    let release = () => {}
    const held = new Promise<void>((r) => { release = r })
    bridge('full', async () => { await held; return fail ? broken() : undefined as any })
    open(`/analytics/${id}`)
    expect(screen.getAllByRole('status')[0].textContent).toMatch(/^Loading/)
    release()
    const again = (await screen.findAllByRole('button', { name: 'Try again' }))[0]
    expect(screen.getAllByRole('alert')[0].textContent).toMatch(/didn’t load/)
    expect(document.querySelector('.an-plot')).toBeNull()
    await settled()
    fail = false
    for (const button of screen.getAllByRole('button', { name: 'Try again' })) fireEvent.click(button)
    await settled()
    expect(again.isConnected).toBe(false)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(document.querySelector('.an-plot')).not.toBeNull()
  })

  it.each(ONE)('%s: tells never recorded, not then, and nothing apart', async (id) => {
    const text = async (mode: Mode) => { bridge(mode); const { unmount } = open(`/analytics/${id}`); await settled(); const t = document.querySelector('.an-panel')!.textContent!; const button = screen.queryAllByRole('button', { name: /^Show Jun/ }).length; unmount(); return { t, button } }
    const never = await text('never')
    expect(never.t).toMatch(/recorded yet/)
    const outside = await text('outside')
    expect(outside.t).toMatch(/Not recorded in these days/)
    expect(outside.t).toMatch(/begin Jun 30/)
    const nothing = await text('nothing')
    // Readings of 0% are readings; everywhere else there is nothing to draw.
    if (id === 'cliproxy') expect(nothing.t).toContain('0%')
    else expect(nothing.t).toMatch(/^No .* in these days/)
    expect(new Set([never.t, outside.t, nothing.t]).size).toBe(3)
    expect(document.querySelector('.an-plot')).toBeNull()
  })

  it('says which days are missing when nothing happened on the rest', async () => {
    bridge('nothing', (url) => { const r = answer(url, 'nothing'); return { ...r, coverage: { ...r.coverage, gaps: [{ from: '2026-05-20', to: '2026-05-21' }] } } })
    open('/analytics/activity')
    await settled()
    const said = document.querySelector('.an-panel')!.textContent!
    expect(said).toContain('No activity on the days recorded')
    expect(said).toContain('Not recorded: May 20 – 21.')
    expect(said).not.toContain('nothing happened')
  })

  it.each(ONE)('%s: marks the days that were not recorded instead of drawing 0', async (id) => {
    bridge('partly')
    open(`/analytics/${id}`)
    await settled()
    const panel = document.querySelector('.an-panel')!
    expect(panel.querySelector('.an-partly')!.textContent).toMatch(/^Records begin May 17\. Not recorded: May 22 – 23\./)
    expect([...panel.querySelector('.an-plot')!.querySelectorAll('[data-gap]')].map((g) => g.getAttribute('data-gap'))).toEqual(['0-4', '10-11'])
    const slider = within(panel as HTMLElement).getAllByRole('slider')[0]
    fireEvent.change(slider, { target: { value: '10' } })
    expect(slider.getAttribute('aria-valuetext')).toMatch(/May 22: Not recorded$/)
    fireEvent.click(within(panel as HTMLElement).getAllByRole('button', { name: /: show a table$/ })[0])
    const row = within(panel as HTMLElement).getByRole('rowheader', { name: /May 22/ }).closest('tr')!
    expect(row.querySelectorAll('td')[0].textContent).toBe('Not recorded')
    expect(row.textContent).not.toMatch(/: ?0|0$/)
  })
})

describe('a new range', () => {
  it('that fails does not leave the last one’s figures under it', async () => {
    bridge('full', (url) => url.includes('from=2026-06-04') ? broken() : undefined)
    open('/analytics/activity')
    await settled()
    fireEvent.click(within(dates()).getByRole('button', { name: 'Week' }))
    expect(document.querySelector('.an-panel')!.getAttribute('aria-busy')).toBe('true')
    await screen.findByText('Activity didn’t load')
    expect(document.querySelector('.an-figures')).toBeNull()
  })

  it('answered late does not replace the one asked for since', async () => {
    let release = () => {}
    const held = new Promise<void>((r) => { release = r })
    bridge('full', async (url) => { if (url.includes('from=2026-06-04')) await held; return undefined as any })
    open('/analytics/activity')
    await settled()
    fireEvent.click(within(dates()).getByRole('button', { name: 'Week' }))
    await waitFor(() => expect(asked[asked.length - 1]).toContain('from=2026-06-04'))
    fireEvent.click(within(dates()).getByRole('button', { name: 'Month' }))
    await settled()
    const month = document.querySelector('.an-figures')!.textContent
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 20)) })
    expect(document.querySelector('.an-figures')!.textContent).toBe(month)
  })

  it('keeps figures that cannot be refreshed, and says so', async () => {
    let fail = false
    bridge('full', () => fail ? broken() : undefined)
    open('/analytics/activity')
    await settled()
    vi.setSystemTime(new Date('2026-06-10T16:05:00Z'))
    fail = true
    fireEvent.click(section('MCP tools'))
    await screen.findByText('Tool calls didn’t load')
    fireEvent.click(section('Activity'))
    await screen.findByText(/could not be refreshed/)
    expect(document.querySelector('.an-figures')).not.toBeNull()
  })

  it('signs out when the bridge says so', async () => {
    bridge('full', () => new Response('{}', { status: 401 }))
    const onAuthError = vi.fn()
    open('/analytics/activity', { onAuthError })
    await waitFor(() => expect(onAuthError).toHaveBeenCalled())
  })
})

describe('overview', () => {
  const at = (total: number, previousTotal: number | null, id = 'x') => ({ label: id, line: { id, label: id, unit: 'calls', total, previousTotal } })

  it('tells the largest moves first, two from a section at most, and none that were not compared', () => {
    const moves = whatChanged([
      { id: 'tools', label: 'MCP tools', movers: [at(200, 100, 'a'), at(900, 100, 'b'), at(400, 100, 'c')] },
      { id: 'activity', label: 'Activity', movers: [at(10, 300, 'd'), at(500, null, 'e'), at(101, 100, 'f')] },
    ])
    expect(moves.map((m) => m.label)).toHaveLength(3)
    expect(moves.map((m) => m.label)).not.toContain('a')
    expect(moves.map((m) => m.label)).toEqual(expect.arrayContaining(['b', 'c', 'd']))
    for (let i = 1; i < moves.length; i++) expect(moves[i - 1].weight).toBeGreaterThanOrEqual(moves[i].weight)
  })

  it('gives a total and its own parts one place between them, so other news is told', () => {
    const moves = whatChanged([{ id: 'tools', label: 'MCP tools', movers: [at(3002, 2218, 'calls'), at(110, 55, 'errors'), { ...at(353, 207, 'mail'), of: 'calls' }, { ...at(900, 100, 'files'), of: 'calls' }] }])
    expect(moves.map((m) => m.label)).toEqual(['files', 'errors'])
    // The same total by itself, and two parts that share a name.
    expect(whatChanged([{ id: 'habits', label: 'Habits', movers: [at(90, 40, 'done'), { ...at(20, 2, 'read'), of: 'done' }] }]).map((m) => m.label)).toEqual(['done'])
  })

  it('tells failed calls that doubled beside the calls', async () => {
    bridge('full', (url) => {
      const r = answer(url)
      if (!url.includes('/tools')) return { ...r, previous: null, series: r.series.map((l) => ({ ...l, previousTotal: null })), breakdowns: {} }
      const set = (id: string, total: number, previousTotal: number) => Object.assign([...r.series, ...r.breakdowns.tools].find((l: any) => l.id === id), { total, previousTotal })
      set('calls', 3002, 2218); set('errors', 110, 55); set('calendar__list_events', 353, 207)
      return r
    })
    open('/analytics')
    await settled()
    const told = within(screen.getByRole('region', { name: 'What changed' })).getAllByRole('button').map((b) => b.textContent)
    expect(told).toHaveLength(2)
    expect(told[1]).toMatch(/^Failed tool calls\+100%110, from 55/)
  })

  it('opens the section a change came from, on the same dates', async () => {
    bridge()
    open('/analytics?range=week')
    await settled()
    const changed = screen.getByRole('region', { name: 'What changed' })
    const first = within(changed).getAllByRole('button')[0]
    const label = first.querySelector('.an-to')!.textContent!
    fireEvent.click(first)
    expect(section(label).getAttribute('aria-current')).toBe('page')
    expect(window.location.search).toBe('?range=week')
  })

  it('draws the rest while one section fails or is slow', async () => {
    const release: Record<string, () => void> = {}
    const held = (name: string) => new Promise<void>((r) => { release[name] = r })
    const waits: Record<string, Promise<void>> = { limits: held('limits'), development: held('development'), 'ai-usage': held('ai') }
    bridge('full', async (url) => { await waits[url.match(/analytics\/([\w-]+)/)![1]]; return (url.includes('/habits') ? broken() : undefined) as any })
    open('/analytics')
    await waitFor(() => expect(document.querySelectorAll('.an-summary dl')).toHaveLength(2))
    // The bridge works out one answer at a time, so the slow one is asked for once its others are in.
    expect(asked.some((u) => u.includes('/limits'))).toBe(false)
    release.ai()
    await waitFor(() => expect(asked[asked.length - 1]).toContain('/api/analytics/limits'))
    expect(document.querySelectorAll('.an-summary dl')).toHaveLength(3)
    // Neither GitHub nor the limits hold up what changed.
    expect(screen.getByText(/ Without Habits, which didn’t load\.$/)).toBeTruthy()
    expect(within(screen.getByRole('region', { name: 'What changed' })).getAllByRole('button').length).toBeGreaterThan(1)
    release.limits()
    release.development()
    await waitFor(() => expect(document.querySelectorAll('.an-summary dl')).toHaveLength(5))
  })

  const development = () => asked.filter((u) => u.includes('/development'))
  const lastRow = () => document.querySelector('.an-summary:last-child') as HTMLElement

  it('asks GitHub for a month at most, never for the days before it, and tells nothing of it as changed', async () => {
    bridge()
    open('/analytics')
    await settled()
    expect(development()).toEqual(['/api/analytics/development?from=2026-05-12&to=2026-06-10'])
    expect(screen.getByRole('region', { name: 'What changed' }).textContent).not.toMatch(/Development|merged/i)
    fireEvent.click(within(dates()).getByRole('button', { name: '90 days' }))
    await settled()
    expect(development()).toHaveLength(1)
    expect(lastRow().querySelector('dl')).toBeNull()
    fireEvent.click(within(lastRow()).getByRole('button', { name: 'Open Development' }))
    await settled()
    expect(development()).toHaveLength(2)
    expect(development()[1]).toContain('compare=previous')
    // Once it has been read there, it is shown here without asking.
    fireEvent.click(section('Overview'))
    await settled()
    expect(lastRow().querySelector('dl')!.textContent).toMatch(/^Merged\d/)
    vi.setSystemTime(new Date('2026-06-10T18:00:00Z'))
    fireEvent.click(section('Habits'))
    await settled()
    fireEvent.click(section('Overview'))
    await settled()
    expect(development()).toHaveLength(2)
    expect(lastRow().querySelector('dl')).not.toBeNull()
  })

  it.each([['refused', false], ['half', true]] as const)('says when GitHub did not answer (%s), and asks it again', async (mode, some) => {
    let as: Mode = mode
    bridge('full', (url) => answer(url, as))
    open('/analytics')
    await settled()
    expect(within(lastRow()).getByRole('alert').textContent).toMatch(/^GitHub did not answer for every day/)
    expect(!!lastRow().querySelector('dl')).toBe(some)
    expect(lastRow().textContent).not.toMatch(/Nothing recorded/)
    // Never taken for a good answer: coming back to it asks again.
    fireEvent.click(section('Habits'))
    await settled()
    fireEvent.click(section('Overview'))
    await waitFor(() => expect(development()).toHaveLength(2))
    await settled()
    as = 'full'
    fireEvent.click(within(lastRow()).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(within(lastRow()).queryByRole('alert')).toBeNull())
    expect(development()).toHaveLength(3)
    expect(lastRow().querySelector('dl')).not.toBeNull()
  })

  /** The room the list of changes keeps: all of it, or only a line's. */
  const bare = () => document.querySelector('.an-moves-room')!.classList.contains('bare')
  const press = (name: string) => fireEvent.click(within(dates()).getByRole('button', { name }))
  /** Answers held back until they are let go. */
  const gate = () => { let free = () => {}; let held: Promise<void> | null = null; return { shut: () => { held = new Promise((r) => { free = r }) }, open: () => { held = null; free() }, wait: () => held } }

  it('gives up the room for changes once nothing can be compared, and not again while stepping', async () => {
    const answers = gate()
    let mode: Mode = 'nothing'
    answers.shut()
    bridge('full', async (url) => { await answers.wait(); return Response.json(answer(url, mode)) })
    open('/analytics?range=90d')
    expect(screen.getByText('Loading what changed…')).toBeTruthy()
    expect(bare()).toBe(false)
    answers.open()
    await screen.findByText(/^There are not enough recorded days/)
    await settled()
    expect(bare()).toBe(true)
    answers.shut()
    press('Previous 90 days')
    expect(await screen.findByText('Loading what changed…')).toBeTruthy()
    expect(bare()).toBe(true)
    answers.open()
    await settled()
    expect(bare()).toBe(true)
    // Dates that can be compared have the list, and all of its room.
    mode = 'full'
    answers.shut()
    press('Week')
    expect(bare()).toBe(true)
    answers.open()
    await settled()
    expect(within(screen.getByRole('region', { name: 'What changed' })).getAllByRole('button').length).toBeGreaterThan(1)
    expect(bare()).toBe(false)
    answers.shut()
    press('Previous week')
    expect(bare()).toBe(false)
    answers.open()
    await settled()
  })

  it('keeps the room when nothing moved much, on whichever dates that is', async () => {
    let mode: Mode = 'full'
    bridge('full', (url) => {
      const r = answer(url, mode)
      const same = (l: any) => l && typeof l === 'object' && l.previousTotal != null ? { ...l, previousTotal: l.compared ?? l.total } : l
      return { ...r, series: r.series.map(same), breakdowns: Object.fromEntries(Object.entries(r.breakdowns).map(([k, v]) => [k, Array.isArray(v) ? v.map(same) : v])) }
    })
    open('/analytics')
    await settled()
    expect(screen.getByText('Nothing moved much.')).toBeTruthy()
    expect(bare()).toBe(false)
    mode = 'nothing'
    press('90 days')
    await settled()
    expect(bare()).toBe(true)
    press('30 days')
    await settled()
    expect(screen.getByText('Nothing moved much.')).toBeTruthy()
    expect(bare()).toBe(false)
  })

  it('waits for the limits before it gives the room up, since they can have changes of their own', async () => {
    const limits = gate()
    limits.shut()
    bridge('full', async (url) => { if (!url.includes('/limits')) return Response.json(answer(url, 'nothing')); await limits.wait(); return undefined as any })
    open('/analytics')
    expect(await screen.findByText(/^There are not enough recorded days/)).toBeTruthy()
    expect(bare()).toBe(false)
    limits.open()
    await settled()
    expect(screen.queryByText(/not enough recorded days/)).toBeNull()
    expect(bare()).toBe(false)
  })

  it('leaves the room as it was when no section loads, and trying again gets them', async () => {
    let fail = true
    bridge('nothing', () => fail ? broken() : undefined)
    open('/analytics')
    await settled()
    expect(screen.getByText('None of the figures loaded.')).toBeTruthy()
    expect(bare()).toBe(false)
    fail = false
    for (const button of screen.getAllByRole('button', { name: 'Try again' })) fireEvent.click(button)
    await settled()
    expect(bare()).toBe(true)
    fail = true
    press('Previous 30 days')
    await settled()
    expect(screen.getByText('None of the figures loaded.')).toBeTruthy()
    expect(bare()).toBe(true)
  })

  it('names what didn’t load beside there being nothing to compare', async () => {
    bridge('nothing', (url) => url.includes('/habits') ? broken() : undefined)
    open('/analytics')
    await settled()
    expect(screen.getByText('There are not enough recorded days before these to compare with yet. Without Habits, which didn’t load.')).toBeTruthy()
    expect(bare()).toBe(true)
  })

  it('shows no change in a compared answer in hand once Compare is off', async () => {
    bridge()
    // Past a month Overview asks nothing of GitHub, so this answer is all it has.
    open('/analytics/dev?range=90d')
    await settled()
    fireEvent.click(section('Overview'))
    await settled()
    expect(lastRow().querySelector('.an-change')).not.toBeNull()
    press('Compare')
    await settled()
    expect(lastRow().querySelector('dl')!.textContent).toMatch(/^Merged\d+$/)
    expect(document.querySelector('.an-change')).toBeNull()
    press('Compare')
    await settled()
    expect(lastRow().querySelector('.an-change')).not.toBeNull()
  })

  it('says that only the days before were refused, by figures that are all there, and nothing with Compare off', async () => {
    bridge('full', (url) => {
      const r = answer(url)
      if (!url.includes('/development') || !r.previous) return r
      for (const l of [...r.series, ...r.breakdowns.repos]) l.previousTotal = null
      r.coverage.note = answer(url, 'half').coverage.note
      return r
    })
    open('/analytics/dev?range=90d')
    await settled()
    const early = 'GitHub did not answer for every day before these, so there is no comparison. Try again'
    expect(within(document.querySelector('.an-panel') as HTMLElement).getByRole('alert').textContent).toBe(early)
    expect(document.querySelector('.an-panel')!.textContent).not.toMatch(/pull requests are not recorded/)
    fireEvent.click(section('Overview'))
    await settled()
    expect(within(lastRow()).getByRole('alert').textContent).toBe(early)
    press('Compare')
    await settled()
    expect(lastRow().querySelector('dl')).not.toBeNull()
    expect(within(lastRow()).queryByRole('alert')).toBeNull()
  })

  it('says nothing was recorded, and compares nothing, on a new install', async () => {
    bridge('never')
    open('/analytics')
    await settled()
    expect(screen.getAllByText('Nothing recorded yet.')).toHaveLength(6)
    expect(screen.getByText(/not enough recorded days/)).toBeTruthy()
  })

  it('leaves the comparison out when it is off', async () => {
    bridge()
    open('/analytics?compare=off')
    await settled()
    expect(screen.queryByRole('region', { name: 'What changed' })).toBeNull()
    expect(document.querySelector('.an-change')).toBeNull()
    expect(asked.some((u) => u.includes('compare='))).toBe(false)
  })
})

it('a section shows no change while its figures are asked for again without them', async () => {
  let held: Promise<void> | undefined
  bridge('full', async () => { await held; return undefined as any })
  open('/analytics/habits')
  await settled()
  expect(document.querySelector('.an-change[title]')).not.toBeNull()
  let free = () => {}
  held = new Promise((r) => { free = r })
  fireEvent.click(within(dates()).getByRole('button', { name: 'Compare' }))
  expect(document.querySelector('.an-panel dl')).not.toBeNull()
  expect(document.querySelector('.an-change[title]')).toBeNull()
  expect(screen.queryByRole('columnheader', { name: 'Change' })).toBeNull()
  free()
  await settled()
  expect(document.querySelector('.an-change[title]')).toBeNull()
})

describe('sections', () => {
  it('MCP tools: counts the tools used in these days, compared or not', async () => {
    bridge()
    open('/analytics/tools')
    await settled()
    const used = () => within(document.querySelector('.an-figures') as HTMLElement).getByText('Tools used').nextElementSibling!.querySelector('strong')!.textContent
    expect(screen.getByText('files__retired_search')).toBeTruthy()
    expect(used()).toBe('6')
    fireEvent.click(within(dates()).getByRole('button', { name: 'Compare' }))
    await settled()
    expect(screen.queryByText('files__retired_search')).toBeNull()
    expect(used()).toBe('6')
  })

  it('MCP tools: ranks, filters and shows one tool’s days, and keeps that while others are open', async () => {
    bridge()
    open('/analytics/tools')
    await settled()
    const names = () => [...document.querySelectorAll('.an-rows[aria-label="Tools"] code')].map((c) => c.textContent)
    expect(names()[0]).toBe('calendar__list_events')
    fireEvent.change(screen.getByLabelText('Rank tools by'), { target: { value: 'errors' } })
    expect(names()[0]).toBe('helpdesk__get_ticket_conversation_history_with_attachments_and_notes')
    fireEvent.click(screen.getByRole('button', { name: /helpdesk__get/ }))
    expect(screen.getByRole('slider', { name: 'helpdesk__get_ticket_conversation_history_with_attachments_and_notes by day' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Filter tools'), { target: { value: 'mail' } })
    expect(names()).toContain('mail__search')
    expect(names()).not.toContain('files__read')
    fireEvent.click(section('Habits'))
    await settled()
    fireEvent.click(section('MCP tools'))
    await settled()
    expect((screen.getByLabelText('Filter tools') as HTMLInputElement).value).toBe('mail')
    fireEvent.click(screen.getByRole('button', { name: 'Background checks' }))
    await waitFor(() => expect(asked[asked.length - 1]).toContain('&scope=automation'))
  })

  it('Habits: only reads', async () => {
    bridge()
    open('/analytics/habits')
    await settled()
    expect(screen.queryByRole('button', { name: /^(log|sync|check in|done)\b/i })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Read before bed/ }))
    expect(screen.getByRole('slider', { name: 'Read before bed by day' })).toBeTruthy()
  })

  it('AI usage: links to the live limits instead of repeating them', async () => {
    bridge()
    const onLeave = vi.fn()
    open('/analytics/ai', { onLeave })
    await settled()
    fireEvent.click(screen.getByRole('button', { name: /what is left of each limit/ }))
    expect(onLeave).toHaveBeenCalledWith('/settings/usage')
    expect(asked.every((u) => u.startsWith('/api/analytics/ai-usage?'))).toBe(true)
  })

  it('CLIProxy: history has the page’s dates; the logins now keep a range of their own', async () => {
    bridge()
    open('/analytics/cliproxy?range=week')
    await settled()
    expect(screen.getByText('Limits reached', { selector: 'h2' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Live and forecast' }))
    expect(screen.getByText('Logins now')).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Dates' })).toBeNull()
    expect(window.location.pathname + window.location.search + window.location.hash).toBe('/analytics/cliproxy?range=week#live')
    fireEvent.click(screen.getByRole('button', { name: 'History' }))
    expect(within(dates()).getByText('Jun 4 – 10')).toBeTruthy()
  })

  it('CLIProxy: slow limits hold up only their own part', async () => {
    bridge('full', (url) => url.includes('/limits') ? new Promise<Response>(() => {}) : undefined)
    open('/analytics/cliproxy')
    await waitFor(() => expect(document.querySelector('.an-plot')).not.toBeNull())
    expect(screen.getByText('Loading limits…')).toBeTruthy()
  })

  it('Development: a day lists what was merged on it', async () => {
    bridge()
    open('/analytics/dev')
    await settled()
    const chart = screen.getByRole('slider', { name: 'Merged by day' })
    fireEvent.change(chart, { target: { value: '20' } })
    fireEvent.keyDown(chart, { key: 'Enter' })
    expect((await screen.findByRole('link', { name: 'Sign in with a passkey' })).getAttribute('href')).toMatch(/^https:\/\/github\.com\//)
    expect(asked[asked.length - 1]).toBe('/api/analytics/shipped?from=2026-06-01&to=2026-06-01')
  })

  it('Habits: draws readings below nothing inside the chart', async () => {
    bridge('full', (url) => { const r = answer(url); r.breakdowns.metrics[0].values = r.dates.map((_, i) => i % 7 - 4); return r })
    open('/analytics/habits')
    await settled()
    const chart = screen.getByRole('region', { name: 'Weight' })
    const height = Number(chart.querySelector('.an-plot svg')!.getAttribute('height'))
    const ys = [...chart.querySelector('.an-plot path[stroke-width]')!.getAttribute('d')!.matchAll(/[ML][\d.-]+ ([\d.-]+)/g)].map((m) => Number(m[1]))
    expect(ys.length).toBe(30)
    expect(Math.max(...ys)).toBeLessThan(height)
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(0)
  })

  it.each([['refused', /^Merged pull requests didn’t load/], ['half', /^GitHub did not answer/]] as const)('Development: a refusal (%s) is not a quiet or an unrecorded stretch, and can be tried again', async (mode, says) => {
    let as: Mode = mode
    bridge('full', (url) => answer(url, as))
    open('/analytics/dev')
    await settled()
    const panel = () => document.querySelector('.an-panel')!
    expect(panel().textContent).toMatch(says)
    expect(panel().textContent).toContain('GitHub did not answer for every day; on those, pull requests are not recorded.')
    expect(panel().textContent).not.toMatch(/recorded yet/)
    as = 'full'
    fireEvent.click(within(panel() as HTMLElement).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(within(panel() as HTMLElement).queryByRole('alert')).toBeNull())
    expect(panel().textContent).not.toContain('did not answer')
    expect(document.querySelector('.an-plot')).not.toBeNull()
  })

  it('Development: a stretch that was partly refused and otherwise quiet is told as both', async () => {
    bridge('full', (url) => { const r = answer(url, 'half'); for (const l of [...r.series, ...r.breakdowns.repos]) { l.values = l.values!.map((v: any) => v && 0); l.total = 0 } return r })
    open('/analytics/dev')
    await settled()
    const said = document.querySelector('.an-panel')!.textContent!
    expect(said).toMatch(/^Not all merged pull requests loaded/)
    expect(said).toContain('Not recorded: May 12 – 21. There were none on the other days.')
  })

  it('Development: a partly refused stretch with merges only in a hidden repository does not say there were none', async () => {
    bridge('full', (url) => { const r = answer(url, 'half'); for (const l of [...r.series, ...r.breakdowns.repos.filter((l: any) => !l.hidden)]) { l.values = l.values!.map((v: any) => v && 0); l.total = 0 } return r })
    open('/analytics/dev')
    await settled()
    const said = document.querySelector('.an-panel')!.textContent!
    expect(said).toContain('Not recorded: May 12 – 21. On the other days, only repositories hidden on the Dev page had one.')
    expect(said).not.toContain('none')
  })

  it('Development: a day GitHub refused is not one with nothing merged', async () => {
    bridge('half')
    open('/analytics/dev')
    await settled()
    const chart = screen.getByRole('slider', { name: 'Merged by day' })
    const tip = () => document.querySelector('.an-tip')!.textContent
    fireEvent.change(chart, { target: { value: '15' } })
    expect(tip()).toContain('Click to list them')
    fireEvent.change(chart, { target: { value: '3' } })
    expect(tip()).toBe('Fri, May 15Not recorded')
    fireEvent.keyDown(chart, { key: 'Enter' })
    await settled()
    const day = screen.getByRole('region', { name: 'Merged on Fri, May 15' })
    expect(day.textContent).toContain('GitHub did not answer')
    expect(day.textContent).not.toContain('Nothing was merged')
    bridge('full')
    fireEvent.click(within(day).getByRole('button', { name: 'Try again' }))
    expect(await within(day).findByRole('link', { name: 'Sign in with a passkey' })).toBeTruthy()
  })

  it.each([
    ['before the first record', (r: Report) => { for (const l of r.series) { l.total = null; l.values = [null] } }, 'This day was not recorded.'],
    ['with one only in a hidden repository', () => {}, 'Only repositories hidden on the Dev page had one.'],
    ['with none', () => {}, 'Nothing was merged.'],
  ] as const)('Development: a day %s says so', async (kind, change, says) => {
    bridge('full', (url) => {
      const r = answer(url, url.includes('/shipped') ? 'nothing' : 'full')
      if (url.includes('/shipped')) change(r)
      else if (kind === 'with none') r.breakdowns.repos = r.breakdowns.repos.filter((l: any) => !l.hidden)
      else for (const l of r.breakdowns.repos) l.values = l.values.map(() => 1)
      return r
    })
    open('/analytics/dev')
    await settled()
    const chart = screen.getByRole('slider', { name: 'Merged by day' })
    fireEvent.change(chart, { target: { value: '20' } })
    fireEvent.keyDown(chart, { key: 'Enter' })
    expect(await screen.findByText(says)).toBeTruthy()
  })

  it('Development: repositories with the same name are told apart by their owner everywhere', async () => {
    bridge('full', (url) => {
      const r = answer(url)
      if (url.includes('/development')) r.breakdowns.repos[1] = { ...r.breakdowns.repos[1], id: 'other/atlas', label: 'other/atlas' }
      return r
    })
    open('/analytics/dev')
    await settled()
    const names = [...document.querySelectorAll('.an-rows[aria-label="Repositories"] .an-name > span')].map((n) => n.textContent)
    expect(names).toEqual(expect.arrayContaining(['acme/atlas', 'other/atlas', 'lingo']))
    const chart = screen.getByRole('slider', { name: 'Merged by day' })
    fireEvent.change(chart, { target: { value: '20' } })
    fireEvent.keyDown(chart, { key: 'Enter' })
    expect(await screen.findByText('acme/atlas #71')).toBeTruthy()
  })
})

describe('getting around', () => {
  it('opens on the overview, and old addresses still work', () => {
    const path = (url: string) => buildPath(parseLocation(new URL(url, 'https://example.org') as any))
    expect(buildPath(resolveTarget(toRoute('chat'), 'analytics'))).toBe('/analytics/overview')
    expect(path('/analytics')).toBe('/analytics/overview')
    expect(path('/cliproxy')).toBe('/analytics/cliproxy#live')
    expect(path('/analytics/cliproxy')).toBe('/analytics/cliproxy')
    expect(buildPath(resolveTarget(toRoute('analytics'), { sub: 'habits' }), '?range=week&junk=1')).toBe('/analytics/habits?range=week')
    expect(buildPath(resolveTarget(toRoute('analytics'), 'chat'), '?range=week')).toBe('/chat')
  })

  it('leaves focus on the section pressed, and Escape clears a reading without leaving', async () => {
    bridge()
    open('/analytics/tools')
    await settled()
    const chart = screen.getByRole('slider', { name: 'Calls by day' })
    fireEvent.change(chart, { target: { value: '3' } })
    expect(chart.getAttribute('aria-valuetext')).toMatch(/^Fri, May 15: Worked \d+ calls, Failed \d+ calls?$/)
    expect(document.querySelector('.an-tip')).not.toBeNull()
    fireEvent.keyDown(chart, { key: 'Escape' })
    expect(document.querySelector('.an-tip')).toBeNull()
    section('Habits').focus()
    fireEvent.click(section('Habits'))
    await settled()
    expect(document.activeElement).toBe(section('Habits'))
  })
})

it('switches T3 measures and opens a day from the daily breakdown', async () => {
  bridge()
  open('/analytics/t3-code?range=week')
  await settled()
  expect(screen.getByText('Daily cost')).toBeTruthy()
  fireEvent.click(within(screen.getByRole('group', { name: 'Daily measure' })).getByText('Tokens'))
  expect(screen.getByText('Daily tokens')).toBeTruthy()
  fireEvent.click(within(screen.getByRole('group', { name: 'Breakdown by' })).getByText('Day'))
  fireEvent.click(within(screen.getByRole('table', { name: 'Breakdown' })).getByText('Jun 8'))
  await settled()
  expect(asked[asked.length - 1]).toBe('/api/analytics/t3-code?from=2026-06-08&to=2026-06-08&compare=previous')
  expect(screen.queryByText('Daily tokens')).toBeNull()
  expect(screen.getByText('Cost by type')).toBeTruthy()
})

it('offers a retry when only the offline computer might still have the selected day', async () => {
  bridge('nothing', url => {
    const r = answer(url, 'nothing')
    r.coverage.since = TODAY
    r.coverage.note = 'T3 Code did not answer in full.'
    r.breakdowns.partial = true
    return r
  })
  open('/analytics/t3-code?range=day&on=2026-06-08')
  await settled()
  expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
})

it('retries a failed comparison while keeping the selected T3 figures', async () => {
  let first = true
  bridge('full', url => {
    const r = answer(url)
    if (first) {
      first = false
      r.previous = null
      r.coverage.note = 'T3 Code did not answer for the comparison period.'
      r.breakdowns.comparisonFailed = true
    }
    return r
  })
  open('/analytics/t3-code?range=week')
  await settled()
  expect(screen.getByText('Cache savings')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await settled()
  expect(asked).toHaveLength(2)
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
})
