import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'

// #383 council r4 (Sol): the usage stream has one owner. Showing the page while the first
// snapshot read is out opens one stream, and that late read never replaces the fresher
// snapshot the stream already gave.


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

it('showing during the initial snapshot opens one stream and keeps the stream snapshot', async () => {
  visibility = 'hidden'
  let respond!: (r: Response) => void
  let stream!: ReadableStreamDefaultController<Uint8Array>
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    calls.push({ url, signal: init?.signal })
    if (url === '/api/ai-usage/stream') {
      const body = new ReadableStream<Uint8Array>({ start(c) {
        stream = c
        init?.signal?.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError')))
      } })
      return Promise.resolve(new Response(body, { status: 200 }))
    }
    return new Promise<Response>(resolve => { respond = resolve })
  }))
  const { useAiUsageLive } = await import('./useAiUsageLive')
  const { result } = renderHook(() => useAiUsageLive())
  await flush()
  setVisibility('visible')
  await flush()
  expect(streams()).toHaveLength(1)
  stream.enqueue(new TextEncoder().encode('data: {"type":"snapshot","updatedAt":20,"accounts":[]}\n\n'))
  await flush()
  expect(result.current.data?.updatedAt).toBe(20)
  respond(new Response(JSON.stringify({ ok: true, updatedAt: 10, accounts: [] })))
  await flush()
  expect({ streams: streams().length, updatedAt: result.current.data?.updatedAt }).toEqual({ streams: 1, updatedAt: 20 })
})
