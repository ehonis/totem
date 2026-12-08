// A task's T3 Code threads (T3Threads.tsx) and how a click opens one (t3code.ts).
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import ToastHost from '../components/ToastHost'
import { onT3LinkClick, t3Href } from '../t3code'
import type { TodoT3Thread } from '../todos/types'
import { T3Threads } from './T3Threads'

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
    const field = screen.getByRole('textbox', { name: 'T3 Code thread ID or link' })
    expect(screen.getByText(/Copy → Thread ID/)).toBeTruthy()

    fireEvent.paste(field, { clipboardData: { getData: () => 'https://example.com/a/b' } })
    expect(onLink).toHaveBeenLastCalledWith('https://example.com/a/b')
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'That is not a T3 Code thread link.')

    await userEvent.clear(field)
    await userEvent.type(field, `[Fix it](${LINK}){Enter}`.replace(/\[/g, '[['))
    expect(onLink).toHaveBeenLastCalledWith(`[Fix it](${LINK})`)
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('links a pasted thread ID, saying it is looking while the bridge finds it', async () => {
    userAgent(MAC)
    let finish: (value: { ok: boolean }) => void = () => {}
    const onLink = vi.fn(() => new Promise<{ ok: boolean }>((resolve) => { finish = resolve }))
    render(<T3Threads threads={[]} onLink={onLink} onUnlink={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: /Link thread/ }))
    fireEvent.paste(screen.getByRole('textbox', { name: 'T3 Code thread ID or link' }), { clipboardData: { getData: () => ` ${THREAD}\n` } })
    expect(onLink).toHaveBeenLastCalledWith(THREAD)
    expect(screen.getByRole('status').textContent).toMatch(/Finding the thread/)
    await act(async () => finish({ ok: true }))
    expect(screen.queryByRole('textbox')).toBeNull()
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
