import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatThread, StreamEvent } from './types'

// #383: the instant-paint cache (up to 2.5 MB of localStorage, written on the page's one
// thread) is written when it is cheap: not when nothing changed, at most every fifteen
// seconds while a reply streams, and always as the page is hidden or closed.

const api = vi.hoisted(() => ({ summaries: vi.fn(), page: vi.fn() }))
vi.mock('../api', async (orig) => ({
  ...(await orig<typeof import('../api')>()),
  getThreadSummaries: api.summaries,
  getThreadPage: api.page,
}))
const feed = vi.hoisted(() => ({ emit: null as null | ((e: StreamEvent) => void) }))
vi.mock('./api', async (orig) => ({
  ...(await orig<typeof import('./api')>()),
  getRuns: () => Promise.resolve({ runs: [{ threadId: 'live', status: 'running', mode: 'chat', startedAt: 1 }] }),
  attachRun: (_id: string, _since: number, onEvent: (e: StreamEvent) => void) => { feed.emit = onEvent; return { detach() {}, done: new Promise(() => {}) } },
}))

const store = await import('./store')

const summary = (id: string, extra: Partial<ChatThread> = {}): ChatThread => ({ id, kind: 'regular', title: `Chat ${id}`, createdAt: 1, updatedAt: 10, summary: true, messageCount: 2, messages: [{ id: 'u1', role: 'user', content: 'hi', createdAt: 1 }], ...extra })
const fresh = <T>(x: T): T => JSON.parse(JSON.stringify(x))
let writes: string[] = []

beforeEach(() => {
  const s = store.getState() as any
  s.threads = []
  s.runs = {}
  store.writeCache()
  vi.useFakeTimers()
  writes = []
  const setItem = Storage.prototype.setItem
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) { if (k === 'chat_threads_v3') writes.push(v); return setItem.call(this, k, v) })
  api.summaries.mockReset()
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('the instant-paint cache', () => {
  it('is written two seconds after a change, and not again for a sync that changed nothing', async () => {
    api.summaries.mockImplementation(() => Promise.resolve({ threads: fresh([summary('a'), summary('b', { updatedAt: 9 })]) }))
    await store.syncThreads()
    expect(writes).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(writes).toHaveLength(1)
    expect(JSON.parse(writes[0]).threads.map((t: ChatThread) => t.id)).toEqual(['a', 'b'])
    await store.syncThreads()
    await store.syncThreads()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(writes).toHaveLength(1)
  })

  it('a change is written at once when the page is hidden or closed', async () => {
    api.summaries.mockResolvedValueOnce({ threads: fresh([summary('a')]) })
    await store.syncThreads()
    window.dispatchEvent(new Event('pagehide'))
    expect(writes).toHaveLength(1)
    // Nothing new since: closing again writes nothing.
    window.dispatchEvent(new Event('pagehide'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(writes).toHaveLength(1)
    api.summaries.mockResolvedValueOnce({ threads: fresh([summary('a', { title: 'Renamed' })]) })
    await store.syncThreads()
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    hidden.mockRestore()
    expect(writes).toHaveLength(2)
    expect(JSON.parse(writes[1]).threads[0].title).toBe('Renamed')
  })

  it('while a reply streams it is written at most every fifteen seconds, and the last of it lands', async () => {
    api.page.mockResolvedValue({ id: 'live', kind: 'regular', createdAt: 1, updatedAt: 10, messageCount: 2, history: { hasMore: false, before: null }, messages: [{ id: 'u1', role: 'user', content: 'go', createdAt: 1 }, { id: 'a1', role: 'assistant', content: '', parts: [], status: 'streaming', createdAt: 1 }] })
    await store.resumeRuns()
    store.writeCache()
    writes = []
    for (let i = 1; i <= 120; i++) {
      feed.emit!({ type: 'delta', seq: i, text: `${i} ` } as StreamEvent)
      await vi.advanceTimersByTimeAsync(250) // 4 a second for 30 s
    }
    expect(writes.length).toBeGreaterThanOrEqual(1)
    expect(writes.length).toBeLessThanOrEqual(2)
    window.dispatchEvent(new Event('pagehide'))
    const last = JSON.parse(writes[writes.length - 1]).threads.find((t: ChatThread) => t.id === 'live')
    expect(last.messages[1].content.endsWith('120 ')).toBe(true)
  })

  it('holds the same text the whole list stringified once would', () => {
    const threads = [summary('a'), { ...summary('b'), summary: undefined, history: { hasMore: false, before: null } } as ChatThread]
    expect(store.cachePayload(threads, ['b'])).toBe(JSON.stringify({ v: 3, opened: ['b'], threads }))
  })
})
