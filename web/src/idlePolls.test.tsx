import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'

// #383: a window left open (the desktop app, minimised) polls nothing it cannot show.
// The usage stream is held only while the page shows, so the bridge's poller drops to
// its idle cadence; the bell's badge reads its count alone, and not while hidden.

let visibility: DocumentVisibilityState = 'visible'
const setVisibility = (v: DocumentVisibilityState) => { visibility = v; document.dispatchEvent(new Event('visibilitychange')) }
type Call = { url: string; signal?: AbortSignal | null }
let calls: Call[] = []

beforeEach(() => {
  visibility = 'visible'
  calls = []
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    calls.push({ url, signal: init?.signal })
    if (url === '/api/ai-usage/stream') {
      // A stream that stays open until aborted, as the bridge's does.
      const body = new ReadableStream({ start(c) { init?.signal?.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError'))) } })
      return Promise.resolve(new Response(body, { status: 200 }))
    }
    if (url === '/api/push/unread') return Promise.resolve(new Response(JSON.stringify({ unread: 3 }), { status: 200 }))
    return Promise.resolve(new Response(JSON.stringify({ ok: true, accounts: [] }), { status: 200 }))
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers() })

const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })
const streams = () => calls.filter((c) => c.url === '/api/ai-usage/stream')

describe('the usage stream', () => {
  it('closes while the page is hidden and opens again when it shows', async () => {
    const { useAiUsageLive } = await import('./useAiUsageLive')
    renderHook(() => useAiUsageLive())
    await flush()
    expect(streams()).toHaveLength(1)
    expect(streams()[0].signal!.aborted).toBe(false)
    setVisibility('hidden')
    await flush()
    expect(streams()[0].signal!.aborted).toBe(true)
    expect(streams()).toHaveLength(1)
    setVisibility('visible')
    await flush()
    expect(streams()).toHaveLength(2)
    expect(streams()[1].signal!.aborted).toBe(false)
  })
})

describe('the bell’s badge', () => {
  it('reads the count alone, skips the minute while hidden, and reads once on showing', async () => {
    vi.useFakeTimers()
    const { useUnreadNotifications, UNREAD_POLL_MS } = await import('./useUnreadNotifications')
    const { result } = renderHook(() => useUnreadNotifications(false))
    await flush()
    expect(calls.map((c) => c.url)).toEqual(['/api/push/unread'])
    expect(result.current).toBe(3)
    setVisibility('hidden')
    await act(async () => { vi.advanceTimersByTime(UNREAD_POLL_MS * 3) })
    expect(calls).toHaveLength(1)
    setVisibility('visible')
    await flush()
    expect(calls).toHaveLength(2)
    // Shown again a moment after a read: no extra read.
    setVisibility('hidden'); setVisibility('visible')
    await flush()
    expect(calls).toHaveLength(2)
    await act(async () => { vi.advanceTimersByTime(UNREAD_POLL_MS) })
    expect(calls).toHaveLength(3)
    // Hidden for a long while with timers that never fired (a throttled window): showing reads.
    setVisibility('hidden')
    vi.setSystemTime(Date.now() + UNREAD_POLL_MS * 5)
    setVisibility('visible')
    await flush()
    expect(calls).toHaveLength(4)
  })
})
