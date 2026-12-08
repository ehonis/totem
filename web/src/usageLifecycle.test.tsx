import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'


// #383 council r5 (Sol): the usage stream's lifecycle: one stream across subscribers, shows,
// hides and reconnects; the first read publishes only for the subscription that asked, and never
// after the stream has spoken (a settings reload republishes at the same poll time).
type Snapshot = { updatedAt: number; accounts: string[] }
type Stream = { signal: AbortSignal; wire: ReadableStreamDefaultController<Uint8Array> }
const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

let visibility: DocumentVisibilityState
let reads: ReturnType<typeof deferred<Response>>[]
let streams: Stream[]
let failedStreams: number
const reply = (data: Snapshot) => new Response(JSON.stringify(data))
const show = (state: DocumentVisibilityState) => {
  visibility = state
  document.dispatchEvent(new Event('visibilitychange'))
}
const flush = () => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve() })
const time = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const active = () => streams.filter((stream) => !stream.signal.aborted)
const emit = (stream: Stream, data: Snapshot) =>
  stream.wire.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ type: 'snapshot', ...data }) + '\n\n'))

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  visibility = 'hidden'
  streams = []
  reads = []
  failedStreams = 0
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url !== '/api/ai-usage/stream') {
      const read = deferred<Response>()
      reads.push(read)
      return read.promise
    }
    const signal = init!.signal as AbortSignal
    if (failedStreams > 0) {
      failedStreams--
      throw new TypeError('network unavailable')
    }
    return new Response(new ReadableStream<Uint8Array>({ start(wire) {
      streams.push({ signal, wire })
      signal.addEventListener('abort', () => {
        try { wire.error(new DOMException('aborted', 'AbortError')) } catch {}
      })
    } }))
  }))
})

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers() })

it('shares one stream across visible subscribers and cancels reconnects on hide/unmount', async () => {
  const { useAiUsageLive } = await import('./useAiUsageLive')
  const a = renderHook(() => useAiUsageLive())
  const b = renderHook(() => useAiUsageLive())
  show('visible')
  show('visible')
  await flush()
  expect(streams).toHaveLength(1)
  show('hidden')
  show('visible')
  show('hidden')
  show('visible')
  window.dispatchEvent(new Event('offline'))
  window.dispatchEvent(new Event('online'))
  await flush()
  expect(active()).toHaveLength(1)
  expect(streams).toHaveLength(3)

  // A socket error and a rejected replacement both get one retry with backoff.
  failedStreams = 1
  streams[2].wire.error(new TypeError('socket lost'))
  await time(499)
  expect(fetch).toHaveBeenCalledTimes(4) // bootstrap and 3 streams
  await time(1)
  expect(fetch).toHaveBeenCalledTimes(5)
  window.dispatchEvent(new Event('online'))
  await time(999)
  expect(streams).toHaveLength(3)
  await time(1)
  expect(streams).toHaveLength(4)
  emit(streams[3], { updatedAt: 20, accounts: ['latest'] })
  await flush()
  reads[0].resolve(reply({ updatedAt: 10, accounts: ['old'] }))
  await flush()
  expect(a.result.current.data?.accounts).toEqual(['latest'])
  expect(b.result.current.data?.accounts).toEqual(['latest'])
  expect(streams).toHaveLength(4)

  a.unmount()
  expect(streams[3].signal.aborted).toBe(false)
  streams[3].wire.error(new TypeError('lost again'))
  await flush()
  b.unmount()
  await time(60_000)
  expect(streams).toHaveLength(4)
})

it('an initial GET completing after the last subscriber left cannot reopen the stream', async () => {
  const { useAiUsageLive } = await import('./useAiUsageLive')
  const { unmount } = renderHook(() => useAiUsageLive())
  show('visible')
  await flush()
  unmount()
  reads[0].resolve(reply({ updatedAt: 10, accounts: ['old'] }))
  await time(60_000)
  expect(streams).toHaveLength(1)
  expect(active()).toHaveLength(0)
})

it('a delayed GET must not bring back a hidden account with the same poll timestamp', async () => {
  const { useAiUsageLive } = await import('./useAiUsageLive')
  const { result } = renderHook(() => useAiUsageLive())
  show('visible')
  await flush()
  emit(streams[0], { updatedAt: 20, accounts: ['visible'] })
  await flush()
  expect(result.current.data?.accounts).toEqual(['visible'])
  reads[0].resolve(reply({ updatedAt: 20, accounts: ['visible', 'hidden by settings'] }))
  await flush()
  expect(streams).toHaveLength(1)
  expect(result.current.data?.accounts).toEqual(['visible'])
})

it('an old bootstrap 401 cannot sign out a subscriber from a later mount', async () => {
  const { useAiUsageLive } = await import('./useAiUsageLive')
  const old = renderHook(() => useAiUsageLive())
  old.unmount()
  const onAuthError = vi.fn()
  const next = renderHook(() => useAiUsageLive({ onAuthError }))
  show('visible')
  await flush()
  reads[1].resolve(reply({ updatedAt: 20, accounts: ['signed in'] }))
  emit(streams[0], { updatedAt: 21, accounts: ['signed in'] })
  await flush()
  expect(next.result.current.data?.updatedAt).toBe(21)
  reads[0].resolve(new Response('{}', { status: 401 }))
  await flush()
  expect(onAuthError).not.toHaveBeenCalled()
})
