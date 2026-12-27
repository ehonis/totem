// #383 council r3 (Sol): races around re-attaching and eviction: a queued run and a resume
// attach once and re-attach from the last seq, a frame left by a stream that closed without
// end is evicted, a pinned window survives the sync's read budget, and a light refresh on
// focus that fails is tried again like a full one.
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
const messages: ChatThread['messages'] = [
  { id: 'user', role: 'user', content: 'first', createdAt: stamp },
  { id: 'assistant', role: 'assistant', content: '', status: 'streaming', createdAt: stamp, parts: [] },
]
const row = (id = 'x', more: Partial<ChatThread> = {}): ChatThread => ({
  id, kind: 'regular', createdAt: stamp, updatedAt: stamp, messages, messageCount: 2, ...more,
})
const page = (id = 'x') => ({ ...row(id), history: { hasMore: true, before: 'user' } })
const get = (id = 'x') => store.getState().threads.find(t => t.id === id)!
const run = (id = 'x') => ({ threadId: id, status: 'running', startedAt: stamp })
const list = (threads: ChatThread[]) => ({ threads: structuredClone(threads) })
const queued = { id: 'queued-id', text: 'follow-up', attachments: [], createdAt: 1 }
const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(ok => { resolve = ok })
  return { resolve, promise }
}

let connections: { since: string | null; wire: ReadableStreamDefaultController<Uint8Array> }[]
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
const frame = (n: number, type: string, more = {}) => ({ seq: n, type, ...more }) as StreamEvent
const emit = (e: StreamEvent, i = connections.length - 1) => connections[i].wire.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(e) + '\n\n'))

beforeEach(() => {
  // Keep the test independent of the browser pagehide path, which its own test covers.
  store.writeCache?.()
  localStorage.clear()
  Object.assign(store.getState(), { activeId: null, threads: [], loads: {}, runs: {}, handoffs: {}, browser: {} })
  vi.useFakeTimers()
  f.list.mockReset().mockResolvedValue({ threads: [] })
  f.page.mockReset().mockImplementation(async id => structuredClone(page(id)))
  f.runs.mockReset().mockResolvedValue({ runs: [] })
  f.queue.mockReset()
  connections = []
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const path = new URL(url, 'http://totem.test')
    if (path.pathname.endsWith('/stream')) {
      const body = new ReadableStream<Uint8Array>({
        start(wire) { connections.push({ since: path.searchParams.get('since'), wire }) },
      })
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
    }
    return new Response('{}')
  }))
})
afterEach(() => {
  store.writeCache?.()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('one pending queue watcher retry and another resume attach only once; wire reconnect uses the latest seq', async () => {
  await store.syncThreads()
  // The chat was evicted. A queue POST crosses the end of the run we were following.
  store.getState().threads = [row('x', { summary: true })]
  f.queue.mockResolvedValue({ queue: [queued], queueHeld: false })
  f.runs.mockResolvedValue({ runs: [run()] })
  f.page.mockRejectedValueOnce(new Error('transient window failure'))
  expect(await store.queueMessage('x', 'follow-up')).toBe(true)
  await tick(150)
  expect(f.page).toHaveBeenCalledTimes(1)
  expect(connections).toHaveLength(0)
  const read = deferred<ReturnType<typeof page>>()
  f.page.mockReturnValue(read.promise)
  await tick(400)
  expect(f.page).toHaveBeenCalledTimes(2)
  const second = store.resumeRuns()
  await tick()
  expect(f.page).toHaveBeenCalledTimes(2)
  read.resolve(page())
  await second
  await tick()
  expect(connections.map(x => x.since)).toEqual(['0'])
  const observed: string[] = []
  const unsub = store.subscribe(() => observed.push(get().messages.at(-1)?.content || ''))
  emit(frame(1, 'start', { threadId: 'x', provider: 'claude', userMessage: messages[0], assistantMessage: messages[1] }))
  await tick()
  const n = observed.length
  const runs = store.getState().runs
  emit(frame(2, 'delta', { text: 'one ' }))
  emit(frame(3, 'delta', { text: 'two ' }))
  await tick()
  expect(observed).toHaveLength(n)
  expect(store.getState().runs).toBe(runs)
  expect(get().messages.at(-1)?.content).toBe('one two ')
  connections[0].wire.error(new Error('network reset'))
  await tick(1000)
  expect(connections.map(x => x.since)).toEqual(['0', '3'])
  emit(frame(4, 'delta', { text: 'three' }))
  await tick()
  expect(get().messages.at(-1)?.content).toBe('one two three')
  for (const [i, e] of [
    ['approval', { part: { id: 'ap', type: 'approval', status: 'pending' } }],
    ['questions', { part: { id: 'q', type: 'questions', status: 'pending', questions: [{ id: 'question', question: 'Which?' }] } }],
    ['handoff', { handoff: { id: 'h', reason: 'Sign in' } }],
    ['error', { text: 'stopped' }],
    ['done', { message: { ...messages[1], status: 'stopped', content: 'one two three' } }],
    ['end', {}],
  ].entries()) {
    const count = observed.length
    emit(frame(i + 5, e[0] as string, e[1]))
    await tick()
    expect(observed.length, e[0] as string).toBeGreaterThan(count)
  }
  expect(store.getState().runs.x).toBeUndefined()
  unsub()
})

it('keeps the chosen side panel, remembers preview dismissal and prioritizes a browser handoff', async () => {
  f.runs.mockResolvedValue({ runs: [run()] })
  await store.openThread('x')
  await store.resumeRuns()
  await tick()
  store.setActive('x')
  store.showAgents(true)
  const shot = (n: number) => frame(n, 'browser', { tabId: 'tab', url: 'about:blank', title: 'page', image: String(n), at: n })
  emit(shot(1))
  await tick()
  expect(store.getState()).toMatchObject({ browserOpen: false, agentsOpen: true })
  store.hideBrowserPreview()
  store.showAgents(false)
  emit(shot(2))
  await tick()
  expect(store.getState().browser.x).toMatchObject({ image: '2', previewHidden: true })
  expect(store.getState().browserOpen).toBe(false)
  store.showFiles(true)
  emit(frame(3, 'handoff', { handoff: { id: 'h', reason: 'Sign in', at: 3 } }))
  await tick()
  expect(store.getState()).toMatchObject({ browserOpen: true, filesOpen: false })
  store.showBrowser(false)
})

it('does not carry a dropped run’s browser preview or dismissal into a new run', async () => {
  f.runs.mockResolvedValue({ runs: [run()] })
  f.list.mockResolvedValue(list([row('x', { summary: true })]))
  await store.openThread('x')
  await store.resumeRuns()
  store.setActive('x')
  store.showAgents(true)
  const shot = frame(1, 'browser', { tabId: 'tab', url: 'about:blank', title: 'page', image: 'jpeg', at: 10 })
  emit(shot)
  await tick()
  store.hideBrowserPreview()
  connections[0].wire.close()
  await tick()
  f.runs.mockResolvedValue({ runs: [{ ...run(), startedAt: 20 }] })
  await store.resumeRuns()
  expect(store.getState().browser.x.live).toBe(false)
  emit(shot)
  await tick()
  expect(store.getState().browser.x.previewHidden).toBeFalsy()
  store.showAgents(false)
})

it('evicts an old browser frame after its stream closes without end', async () => {
  f.runs.mockResolvedValue({ runs: [run()] })
  f.list.mockResolvedValue(list([row('x', { summary: true })]))
  await store.openThread('x')
  await store.resumeRuns()
  await tick()
  emit(frame(1, 'browser', { tabId: 'tab', url: 'about:blank', title: 'page', image: 'jpeg', at: 10 }))
  await tick()
  expect(store.getState().browser.x?.live).toBe(true)
  f.runs.mockResolvedValue({ runs: [] })
  connections[0].wire.close()
  await tick()
  expect(store.getState().runs.x).toBeUndefined()
  for (let i = 0; i < 20; ++i) await store.openThread('other-' + i)
  expect(store.getState().browser.x).toBeUndefined()
})

it('keeps the window and an earlier read on the seventh changed pinned chat', async () => {
  const ids = Array.from({ length: 7 }, (_, i) => 'stale-' + i)
  for (const id of ids) await store.openThread(id)
  const id = ids[6]
  const read = deferred<ReturnType<typeof page>>()
  f.page.mockImplementation((id: string, query: { before?: string }) =>
    query.before ? read.promise : Promise.resolve({ ...page(id), updatedAt: 20 }))
  const earlier = store.loadEarlier(id)
  f.list.mockResolvedValue(list(ids.map(x => row(x, { summary: true, updatedAt: 20, ...(x === id ? { queue: [queued] } : {}) }))))
  await store.syncThreads()
  const evicted = get(id).summary
  read.resolve({ ...page(id), messages: [{ id: 'old', role: 'user', content: 'earlier', createdAt: 1 }] })
  await earlier
  expect(evicted).not.toBe(true)
  expect(get(id).messages.some(m => m.id === 'old')).toBe(true)
})

it('light focus refresh retries after the first list read briefly fails', async () => {
  f.list.mockResolvedValue(list([row('x', { summary: true })]))
  store.initChat(() => {})
  await tick()
  f.list.mockRejectedValueOnce(new Error('VPN reconnecting'))
  f.list.mockResolvedValue(list([row('x', { summary: true, needsReply: true })]))
  await tick(2000)
  window.dispatchEvent(new Event('focus'))
  await tick(400)
  expect(get().needsReply).toBeUndefined()
  await tick(3500)
  expect(get().needsReply).toBe(true)
})
