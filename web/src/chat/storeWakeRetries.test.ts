// #383 council r4 (Opus): a failed wake's retries neither outlive a newer wake nor run while hidden.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ChatThread, StreamEvent } from './types'

const f = vi.hoisted(() => ({ list: vi.fn(), page: vi.fn(), runs: vi.fn(), queue: vi.fn() }))
vi.mock('../api', async (orig) => ({
  ...(await orig<typeof import('../api')>()),
  getThreadSummaries: f.list,
  getThreadPage: f.page,
  getChatModels: async () => ({ providers: [] }),
}))
vi.mock('./api', async (orig) => ({
  ...(await orig<typeof import('./api')>()),
  getRuns: f.runs,
  changeQueue: f.queue,
  getCapabilities: async () => null,
  listProjects: async () => ({ projects: [] }),
}))

import * as store from './store'

const stamp = 10
const done: ChatThread['messages'] = [
  { id: 'user', role: 'user', content: 'first', createdAt: stamp },
  { id: 'assistant', role: 'assistant', content: 'ok', status: 'done', createdAt: stamp, parts: [] } as any,
]
const row = (id = 'x', more: Partial<ChatThread> = {}): ChatThread => ({
  id, kind: 'regular', createdAt: stamp, updatedAt: stamp, messages: done, messageCount: 2, ...more,
})
const page = (id = 'x', more: Partial<ChatThread> = {}) => ({ ...row(id, more), history: { hasMore: false, before: null } })
const get = (id = 'x') => store.getState().threads.find(t => t.id === id)!
const list = (threads: ChatThread[]) => ({ threads: structuredClone(threads) })
const q1 = { id: 'q1', text: 'follow-up', attachments: [], createdAt: 1 }
const q1edit = { ...q1, text: 'edited' }
const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(ok => { resolve = ok })
  return { resolve, promise }
}
let connections: { since: string | null; wire: ReadableStreamDefaultController<Uint8Array> }[]
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
const emit = (e: StreamEvent, i = connections.length - 1) => connections[i].wire.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(e) + '\n\n'))

beforeEach(() => {
  store.writeCache?.()
  localStorage.clear()
  Object.assign(store.getState(), { activeId: null, threads: [], loads: {}, runs: {}, handoffs: {}, browser: {} })
  vi.useFakeTimers()
  f.list.mockReset().mockResolvedValue({ threads: [] })
  f.page.mockReset().mockImplementation(async (id: string) => structuredClone(page(id)))
  f.runs.mockReset().mockResolvedValue({ runs: [] })
  f.queue.mockReset()
  connections = []
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const path = new URL(url, 'http://totem.test')
    if (path.pathname.endsWith('/stream')) {
      const body = new ReadableStream<Uint8Array>({ start(wire) { connections.push({ since: path.searchParams.get('since'), wire }) } })
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
    }
    return new Response('{}')
  }))
})
afterEach(() => { store.writeCache?.(); vi.useRealTimers(); vi.unstubAllGlobals() })
// A4: retries: repeated focuses keep at most one retry chain; do retries run while hidden?
it('a failed wake keeps one retry chain, the newest, and none runs while hidden', async () => {
  f.list.mockResolvedValue(list([row('x', { summary: true })]))
  store.initChat(() => {})
  await tick()
  const base = f.list.mock.calls.length
  f.list.mockRejectedValue(new Error('down'))
  window.dispatchEvent(new Event('focus'))
  await tick(400)
  window.dispatchEvent(new Event('focus'))
  await tick(400)
  window.dispatchEvent(new Event('focus'))
  await tick(400)
  const afterFocuses = f.list.mock.calls.length - base
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
  document.dispatchEvent(new Event('visibilitychange'))
  await tick(12_000)
  const total = f.list.mock.calls.length - base
  expect(afterFocuses).toBe(3)
  expect(total).toBe(afterFocuses)
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  f.list.mockResolvedValue(list([row('x', { summary: true })]))
})
