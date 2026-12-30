// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { liveConnected, onMessagesChanged } from './live'

vi.mock('../api', () => ({ authHeaders: (h: object) => h }))

// Each fetch is a stream the test writes to; one put away by a phone just goes quiet.
let streams: { say: (evt: object) => Promise<void>; signal: AbortSignal }[] = []
let visibility = 'visible'
const settle = () => vi.advanceTimersByTimeAsync(0)
const show = (v: string) => { visibility = v; document.dispatchEvent(new Event('visibilitychange')) }

let off: (() => void) | null = null
beforeEach(() => {
  vi.useFakeTimers()
  streams = []
  visibility = 'visible'
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    let push: (b: Uint8Array) => void = () => {}
    const signal = init.signal!
    const body = new ReadableStream({ start(c) {
      push = (b) => c.enqueue(b)
      signal.addEventListener('abort', () => c.error(new DOMException('gone', 'AbortError')))
    } })
    streams.push({ signal, say: async (evt) => { push(new TextEncoder().encode(`data: ${JSON.stringify(evt)}\n\n`)); await settle() } })
    return new Response(body)
  })
})
afterEach(() => { off?.(); off = null; vi.useRealTimers(); vi.unstubAllGlobals() })

it('reads again at once on coming back to the page, and opens a stream the phone stopped', async () => {
  const heard: (number[] | null)[] = []
  off = onMessagesChanged((c) => heard.push(c))
  await settle()
  await streams[0].say({ type: 'hello' })
  await streams[0].say({ type: 'changed', chats: [4] })
  expect(heard).toEqual([[4]])

  show('hidden')
  await vi.advanceTimersByTimeAsync(20_000)
  show('visible')
  expect(heard).toEqual([[4], null])
  expect(streams[0].signal.aborted).toBe(true)
  await settle()
  expect(streams).toHaveLength(2)
  // Anything that landed before the new stream was up is read too.
  await streams[1].say({ type: 'hello' })
  expect(heard).toEqual([[4], null, null])
  expect(liveConnected()).toBe(true)
})

it('opens a stream that has missed its pings again, once', async () => {
  off = onMessagesChanged(() => {})
  await settle()
  await streams[0].say({ type: 'hello' })
  await vi.advanceTimersByTimeAsync(30_000)
  expect(streams).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(11_000)
  expect(streams).toHaveLength(2)
  off(); off = null
  await vi.advanceTimersByTimeAsync(60_000)
  expect(streams).toHaveLength(2)
})
