// A task's T3 Code threads (T3Threads.tsx) and how a click opens one (t3code.ts).
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import ToastHost from '../components/ToastHost'
import { onT3LinkClick, t3Href } from '../t3code'
import type { TodoT3Thread } from '../todos/types'
import { T3Threads } from './T3Threads'

const search = vi.hoisted(() => ({
  next: (_query: string): Promise<any> => Promise.reject(new Error('T3 Code is not connected')),
  // T3 Code's own Snooze options; until a test answers, none (the chat list stands in).
  presets: (): Promise<any> => Promise.reject(new Error('no T3 Code here')),
}))
vi.mock('../api', async (real) => ({
  ...(await real<object>()),
  searchT3Threads: vi.fn((query: string) => search.next(query)),
  getT3SnoozePresets: vi.fn(() => search.presets()),
}))

const ENV = '0f3c9a52-7d1e-4b6a-9c2d-5e8f1a2b3c4d'
const THREAD = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d'
const LINK = `https://app.t3.codes/threads/${ENV}/${THREAD}`
const thread = (over: Partial<TodoT3Thread> = {}): TodoT3Thread => ({
  id: 'l1', environmentId: ENV, threadId: THREAD, title: 'Fix the login page',
  appUrl: `t3code://threads/${ENV}/${THREAD}`, webUrl: LINK, linkedAt: '2026-11-30T12:00:00.000Z', ...over,
})

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131 Safari/537.36'
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'
function userAgent(ua: string) { vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua) }

beforeEach(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as any
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as any
})

afterEach(() => {
  search.next = () => Promise.reject(new Error('T3 Code is not connected'))
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  delete (window as any).__totemExternalLinks
  delete (window as any).__TOTEM_DESKTOP__
})

describe('T3Threads', () => {
  it('links a thread the moment its link is pasted, and shows what the bridge refused', async () => {
    userAgent(MAC)
    const onLink = vi.fn()
      .mockResolvedValueOnce({ ok: false, error: 'That is not a T3 Code thread link.' })
      .mockResolvedValueOnce({ ok: true })
    render(<T3Threads threads={[]} onLink={onLink} onUnlink={vi.fn()} />)
    expect(screen.getByText(/Working on it in T3 Code\?/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: /Link thread/ }))
    const field = screen.getByRole('combobox', { name: 'Search T3 Code threads, or paste a link' })
    expect(await screen.findByText(/Copy → Thread/)).toBeTruthy()

    fireEvent.paste(field, { clipboardData: { getData: () => 'https://example.com/a/b' } })
    expect(onLink).toHaveBeenLastCalledWith('https://example.com/a/b')
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'That is not a T3 Code thread link.')

    await userEvent.clear(field)
    await userEvent.type(field, `[Fix it](${LINK}){Enter}`.replace(/\[/g, '[['))
    expect(onLink).toHaveBeenLastCalledWith(`[Fix it](${LINK})`)
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('links an agent thread id as pasted, searches other colon words, links text that matched nothing on Enter, and closes on Cancel', async () => {
    userAgent(MAC)
    const asked: string[] = []
    search.next = async (query) => { asked.push(query); return { threads: [], unreachable: [] } }
    const onLink = vi.fn().mockResolvedValue({ ok: true })
    render(<T3Threads threads={[]} onLink={onLink} onUnlink={vi.fn()} />)

    await userEvent.click(screen.getByRole('button', { name: /Link thread/ }))
    let field = screen.getByRole('combobox', { name: 'Search T3 Code threads, or paste a link' })
    await userEvent.type(field, 'thread:delegated-task:abc{Enter}')
    expect(onLink).toHaveBeenLastCalledWith('thread:delegated-task:abc')
    expect(asked.filter((q) => q.includes(':'))).toEqual([])

    await userEvent.click(screen.getByRole('button', { name: /Link thread/ }))
    field = screen.getByRole('combobox', { name: 'Search T3 Code threads, or paste a link' })
    await userEvent.type(field, 'fix:deploy')
    await vi.waitFor(() => expect(asked).toContain('fix:deploy'))
    await userEvent.clear(field)
    await userEvent.type(field, 't3:deploy')
    await vi.waitFor(() => expect(asked).toContain('t3:deploy'))
    await userEvent.clear(field)
    await userEvent.type(field, 't3code-dev: fix notifications')
    await vi.waitFor(() => expect(asked).toContain('t3code-dev: fix notifications'))
    await userEvent.clear(field)
    await userEvent.type(field, 'no such thread')
    await vi.waitFor(() => expect(asked).toContain('no such thread'))
    expect(await screen.findByText(/No T3 Code thread called/)).toBeTruthy()
    await userEvent.keyboard('{Enter}')
    expect(onLink).toHaveBeenLastCalledWith('no such thread')

    await userEvent.click(screen.getByRole('button', { name: /Link thread/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(onLink).toHaveBeenCalledTimes(2)
  })

  it('never links words still being searched for, even after an earlier search failed', async () => {
    userAgent(MAC)
    search.next = () => Promise.reject(new Error('T3 Code is down'))
    const onLink = vi.fn().mockResolvedValue({ ok: true })
    render(<T3Threads threads={[]} onLink={onLink} onUnlink={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: /Link thread/ }))
    const field = screen.getByRole('combobox', { name: 'Search T3 Code threads, or paste a link' })
    await userEvent.type(field, 'fix')
    expect(await screen.findByText(/T3 Code could not be searched/)).toBeTruthy()
    search.next = () => new Promise(() => {})
    await userEvent.type(field, ':deploy{Enter}')
    expect(onLink).not.toHaveBeenCalled()
    // Back to words that failed before, while their new search is still out.
    await userEvent.clear(field)
    await userEvent.type(field, 'fix{Enter}')
    expect(onLink).not.toHaveBeenCalled()
    // A dev build's app link is linked as pasted.
    await userEvent.clear(field)
    await userEvent.type(field, `t3code-dev://threads/${ENV}/${THREAD}{Enter}`)
    expect(onLink).toHaveBeenLastCalledWith(`t3code-dev://threads/${ENV}/${THREAD}`)
  })

  it('lists T3 Code\'s threads to pick from, searching as the owner types', async () => {
    userAgent(MAC)
    const OTHER = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e'
    const asked: string[] = []
    const choice = (threadId: string, title: string, over = {}) => ({ environmentId: ENV, threadId, title, machine: 'This machine', status: 'idle', settled: false, snoozedUntil: null, updatedAt: new Date(Date.now() - 3_600_000).toISOString(), ...over })
    search.next = async (query) => {
      asked.push(query)
      return {
        threads: query ? [choice(OTHER, 'Deploy fix', { machine: 'laptop', settled: true })] : [choice(THREAD, 'Fix the login page'), choice(OTHER, 'Deploy fix')],
        unreachable: query ? ['desk'] : [],
      }
    }
    const onLink = vi.fn().mockResolvedValue({ ok: true })
    // THREAD is linked already, so it is not offered.
    render(<T3Threads threads={[thread()]} onLink={onLink} onUnlink={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: /Link thread/ }))
    const options = await screen.findAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual(['Deploy fixThis machine · 1h'])
    expect(asked).toEqual([''])

    await userEvent.type(screen.getByRole('combobox'), 'deploy')
    expect(await screen.findByText('laptop · settled · 1h')).toBeTruthy()
    expect(screen.getByText('Could not reach desk.')).toBeTruthy()
    expect(asked[asked.length - 1]).toBe('deploy')
    await userEvent.keyboard('{Enter}')
    expect(onLink).toHaveBeenCalledWith(`t3-thread://v2/${ENV}/${OTHER}`, 'Deploy fix')
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('never links from a list for older words, and searches a pasted title', async () => {
    userAgent(MAC)
    const OTHER = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e'
    const answers: Array<(value: any) => void> = []
    search.next = () => new Promise((resolve) => { answers.push(resolve) })
    const onLink = vi.fn().mockResolvedValue({ ok: true })
    render(<T3Threads threads={[]} onLink={onLink} onUnlink={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: /Link thread/ }))
    await act(async () => answers[0]({ threads: [{ environmentId: ENV, threadId: OTHER, title: 'Recent one', machine: 'This machine', status: null, settled: false, snoozedUntil: null, updatedAt: null }], unreachable: [] }))
    expect(await screen.findByRole('option')).toBeTruthy()

    // Typed and Enter before its own list came back: the recent list is not picked from.
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'payroll' } })
    fireEvent.submit(screen.getByRole('combobox').closest('form')!)
    expect(onLink).not.toHaveBeenCalled()
    expect(screen.queryByRole('option')).toBeNull()

    fireEvent.change(screen.getByRole('combobox'), { target: { value: '' } })
    fireEvent.paste(screen.getByRole('combobox'), { clipboardData: { getData: () => 'Payroll export' } })
    expect(onLink).not.toHaveBeenCalled()
  })

  it('links a pasted thread ID, saying it is looking while the bridge finds it', async () => {
    userAgent(MAC)
    let finish: (value: { ok: boolean }) => void = () => {}
    const onLink = vi.fn(() => new Promise<{ ok: boolean }>((resolve) => { finish = resolve }))
    render(<T3Threads threads={[]} onLink={onLink} onUnlink={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: /Link thread/ }))
    fireEvent.paste(screen.getByRole('combobox', { name: 'Search T3 Code threads, or paste a link' }), { clipboardData: { getData: () => ` ${THREAD}\n` } })
    expect(onLink).toHaveBeenLastCalledWith(THREAD)
    expect(screen.getByRole('status').textContent).toMatch(/Finding the thread/)
    await act(async () => finish({ ok: true }))
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('opens the app on a computer and the universal link on a phone, with web, copy and unlink beside each', async () => {
    userAgent(MAC)
    const onUnlink = vi.fn().mockResolvedValue(true)
    const onLink = vi.fn().mockResolvedValue({ ok: true })
    const { unmount } = render(<><ToastHost /><T3Threads threads={[thread(), thread({ id: 'l2', title: '' })]} onLink={onLink} onUnlink={onUnlink} /></>)
    const open = screen.getByRole('link', { name: 'Fix the login page' })
    expect(open.getAttribute('href')).toBe(`t3code://threads/${ENV}/${THREAD}`)
    expect(open.getAttribute('target')).toBeNull()
    expect(screen.getByRole('link', { name: 'T3 Code thread a1b2c3d4' })).toBeTruthy()
    const opened = vi.spyOn(window, 'open').mockReturnValue(null)
    await userEvent.click(screen.getByRole('button', { name: 'Open Fix the login page on the web' }))
    expect(opened).toHaveBeenCalledWith(LINK, '_blank', 'noopener,noreferrer')

    await userEvent.click(screen.getByRole('button', { name: 'Unlink Fix the login page' }))
    expect(onUnlink).toHaveBeenCalledWith(expect.objectContaining({ id: 'l1' }))
    await userEvent.click(await screen.findByRole('button', { name: /Undo/ }))
    expect(onLink).toHaveBeenCalledWith(LINK, 'Fix the login page')
    unmount()

    userAgent(IPHONE)
    render(<T3Threads threads={[thread()]} onLink={onLink} onUnlink={onUnlink} />)
    const tap = screen.getByRole('link', { name: 'Fix the login page' })
    expect(tap.getAttribute('href')).toBe(LINK)
    expect(tap.getAttribute('target')).toBe('_blank')
    expect(screen.queryByRole('button', { name: /on the web/ })).toBeNull()
  })

  it('snoozes a thread from its clock (the chat options while T3 Code’s are not read), shows when it wakes, and Undo wakes it', async () => {
    userAgent(MAC)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 10, 30, 10, 0))
    const onSnooze = vi.fn().mockResolvedValue({ ok: true })
    const { rerender } = render(<><ToastHost /><T3Threads threads={[thread()]} onLink={vi.fn()} onUnlink={vi.fn()} onSnooze={onSnooze} /></>)
    await userEvent.click(screen.getByRole('button', { name: 'Snooze Fix the login page' }))
    const menu = screen.getByRole('menu', { name: 'Snooze Fix the login page' })
    // The chat list's first default is "1 hour".
    await userEvent.click(within(menu).getAllByRole('menuitem')[0])
    const [[, until]] = onSnooze.mock.calls
    expect(until.getTime()).toBe(new Date(2026, 10, 30, 11, 0).getTime())
    expect(await screen.findByText(/Snoozed Fix the login page until/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: /Undo/ }))
    expect(onSnooze).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'l1' }), null)

    rerender(<><ToastHost /><T3Threads threads={[thread({ snoozedUntil: new Date(2026, 10, 30, 11, 0).toISOString() })]} onLink={vi.fn()} onUnlink={vi.fn()} onSnooze={onSnooze} /></>)
    expect(screen.getByText(/^Until /)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Snoozed Fix the login page' }))
    await userEvent.click(screen.getByRole('menuitem', { name: /Wake now/ }))
    expect(onSnooze).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'l1' }), null)
  })

  it('says when T3 Code did not hear a snooze, which still holds here', async () => {
    userAgent(MAC)
    const onSnooze = vi.fn().mockResolvedValue({ ok: false, error: 'ECONNREFUSED' })
    render(<><ToastHost /><T3Threads threads={[thread()]} onLink={vi.fn()} onUnlink={vi.fn()} onSnooze={onSnooze} /></>)
    await userEvent.click(screen.getByRole('button', { name: 'Snooze Fix the login page' }))
    await userEvent.click(screen.getAllByRole('menuitem')[0])
    expect(await screen.findByText(/T3 Code did not answer; it gets it on the next try/)).toBeTruthy()
  })

  // Last: once read, T3 Code's list is kept for the page's life.
  it('offers T3 Code’s own Snooze options when the bridge has them', async () => {
    userAgent(MAC)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 10, 30, 10, 0))
    search.presets = () => Promise.resolve({ presets: [{ kind: 'after', minutes: 30 }, { kind: 'at', day: 'wednesday', time: '08:30' }] })
    const onSnooze = vi.fn().mockResolvedValue({ ok: true })
    render(<T3Threads threads={[thread()]} onLink={vi.fn()} onUnlink={vi.fn()} onSnooze={onSnooze} />)
    await userEvent.click(screen.getByRole('button', { name: 'Snooze Fix the login page' }))
    const menu = screen.getByRole('menu', { name: 'Snooze Fix the login page' })
    await vi.waitFor(() => expect(within(menu).getAllByRole('menuitem')).toHaveLength(2))
    expect(within(menu).getAllByRole('menuitem')[0].textContent).toMatch(/30 minutes/)
    await userEvent.click(within(menu).getAllByRole('menuitem')[1])
    expect(onSnooze.mock.calls[0][1].getTime()).toBe(new Date(2026, 11, 2, 8, 30).getTime())
  })
})

describe('opening a thread', () => {
  it('sends the app link through the desktop app’s shim, which hands it to the system', () => {
    userAgent(MAC)
    ;(window as any).__TOTEM_DESKTOP__ = { version: '0.2.1' }
    ;(window as any).__totemExternalLinks = true
    const hrefs: string[] = []
    vi.spyOn(window, 'location', 'get').mockReturnValue({ set href(v: string) { hrefs.push(v) } } as any)
    const event = { preventDefault: vi.fn() }
    onT3LinkClick(event, thread())
    expect(event.preventDefault).toHaveBeenCalled()
    expect(hrefs).toEqual([`totem-external://open?u=${encodeURIComponent(`t3code://threads/${ENV}/${THREAD}`)}`])
  })

  it('says nothing when the app took focus', async () => {
    userAgent(MAC)
    vi.useFakeTimers()
    render(<ToastHost />)
    onT3LinkClick({ preventDefault: vi.fn() }, thread())
    window.dispatchEvent(new Event('blur'))
    await act(async () => { vi.advanceTimersByTime(1600) })
    expect(screen.queryByText(/T3 Code didn’t open/)).toBeNull()
  })

  it('leaves a browser to follow the app link, and offers the web if the window never lost focus', async () => {
    userAgent(MAC)
    vi.useFakeTimers()
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    render(<ToastHost />)
    const event = { preventDefault: vi.fn() }
    onT3LinkClick(event, thread())
    expect(event.preventDefault).not.toHaveBeenCalled()
    await act(async () => { vi.advanceTimersByTime(1600) })
    expect(screen.getByText(/T3 Code didn’t open/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Open on the web/ })).toBeTruthy()
  })

  it('picks the universal link on touch devices, iPadOS included', () => {
    userAgent(IPHONE)
    expect(t3Href(thread())).toBe(LINK)
    userAgent(MAC)
    Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, get: () => 5 })
    expect(t3Href(thread())).toBe(LINK)
    delete (navigator as any).maxTouchPoints
  })
})
