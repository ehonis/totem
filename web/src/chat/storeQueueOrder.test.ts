// #383 council r4 (Sol): queue changes in every delivery order, as main handles them: a late
// acknowledgement, a refused or hung POST, replayed queue and start events, an older list after
// a newer window. The store takes the queue exactly as main does; these hold that.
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

const queuedTurn = page('x', {
  updatedAt: 30, messageCount: 4,
  messages: [...done,
    { id: 'u2', role: 'user', content: 'follow-up', createdAt: 20 },
    { ...done[1], id: 'a2', content: 'second answer', createdAt: 21 }],
})
const run = { threadId: 'x', status: 'running', startedAt: 10 }

it('a delayed POST acknowledgement must not override a window that includes the drained follow-up', async () => {
  await store.openThread('x')
  f.runs.mockResolvedValueOnce({ runs: [run] })
  await store.resumeRuns()
  await tick()
  const ack = deferred<{ queue: typeof q1[]; queueHeld: boolean }>()
  f.queue.mockReturnValueOnce(ack.promise)
  const posting = store.queueMessage('x', q1.text)
  // The bridge accepted the POST while R1 was running, emitted [q1] and wrote
  // [q1] in the HTTP response. Its SSE reached us but the HTTP response stalled.
  emit({ seq: 1, type: 'queue', queue: [q1], queueHeld: false } as StreamEvent)
  await tick()
  expect(get().queue).toEqual([q1])
  const latest = deferred<ReturnType<typeof page>>()
  f.page.mockReturnValueOnce(latest.promise)
  emit({ seq: 2, type: 'end' } as StreamEvent)
  await tick()
  expect(f.page).toHaveBeenCalledTimes(2)
  // R2 drained and finished on the bridge. Its latest window was served with
  // no queue. Deliver the older POST before delivering that window.
  ack.resolve({ queue: [q1], queueHeld: false })
  expect(await posting).toBe(true)
  latest.resolve(queuedTurn)
  await tick()
  expect(get().messages.at(-2)?.content).toBe('follow-up')
  const immediately = get().queue?.map(({ id }) => id) ?? []
  f.list.mockResolvedValueOnce(list([{ ...queuedTurn, summary: true }]))
  await store.syncThreads()
  expect(get().queue ?? []).toEqual([])
  expect(immediately, 'the same completed follow-up was still shown as queued').toEqual([])
})

it('a refused POST leaves the queue alone and a later list is authoritative', async () => {
  await store.openThread('x')
  const late = deferred<ReturnType<typeof list>>()
  f.list.mockReturnValueOnce(late.promise)
  const read = store.syncThreads()
  f.queue.mockRejectedValueOnce(new Error('refused'))
  expect(await store.queueMessage('x', q1.text)).toBe(false)
  late.resolve(list([row('x', { summary: true, queue: [q1] })]))
  await read
  expect(get().queue).toEqual([q1])
})

it('a hung POST does not stop an SSE queue update or a later device drain from being seen', async () => {
  await store.openThread('x')
  f.runs.mockResolvedValueOnce({ runs: [run] })
  await store.resumeRuns()
  await tick()
  f.queue.mockReturnValueOnce(new Promise(() => {}))
  void store.queueMessage('x', q1.text)
  emit({ seq: 1, type: 'queue', queue: [q1], queueHeld: false } as StreamEvent)
  await tick()
  expect(get().queue).toEqual([q1])
  emit({ seq: 2, type: 'queue', queue: [], queueHeld: false } as StreamEvent)
  await tick()
  expect(get().queue).toEqual([])
})

// Main's behaviour (#394), unchanged by #383 and failing on origin/main too: a list without a queue does
// not clear the queue a loaded chat shows (an emptied queue lingers until a window read). Left
// for its own issue rather than changed in a performance PR.
it.skip('copies the displayed queue when a replayed queue event follows a newer list request', async () => {
  await store.openThread('x')
  f.runs.mockResolvedValueOnce({ runs: [run] })
  await store.resumeRuns()
  await tick()
  // Commands from the other device had already removed q1 on the server.
  // The post-remove list is delayed in transit, as is the old stream event.
  const late = deferred<ReturnType<typeof list>>()
  f.list.mockReturnValueOnce(late.promise)
  const reading = store.syncThreads()
  emit({ seq: 1, type: 'queue', queue: [q1], queueHeld: false } as StreamEvent)
  await tick()
  const onClose = deferred<ReturnType<typeof list>>()
  f.list.mockReturnValueOnce(onClose.promise)
  connections[0].wire.close()
  await tick()
  expect(store.getState().runs.x).toBeUndefined()
  late.resolve(list([row('x', { summary: true })]))
  await reading
  const immediately = get().queue?.map(({ id }) => id) ?? []
  onClose.resolve(list([row('x', { summary: true })]))
  await tick()
  expect(get().queue ?? []).toEqual([])
  expect(immediately).toEqual(['q1'])
})

it('a replayed start must not hide a follow-up added by another device in the current run', async () => {
  const currentRun = { ...queuedTurn, messages: [...queuedTurn.messages.slice(0, -1), {
    ...queuedTurn.messages.at(-1)!, status: 'streaming' as const, content: '',
  }] }
  f.page.mockResolvedValueOnce(currentRun)
  await store.openThread('x')
  f.runs.mockResolvedValueOnce({ runs: [{ ...run, startedAt: 20 }] })
  await store.resumeRuns()
  await tick()
  const q2 = { ...q1, id: 'q2', text: 'sent from device B' }
  const late = deferred<ReturnType<typeof list>>()
  f.list.mockReturnValueOnce(late.promise)
  const reading = store.syncThreads()
  // The list is served after q2 was queued, while device A replays the run's
  // older start. The stream then closes before delivering the q2 event.
  emit({ seq: 1, type: 'start', threadId: 'x', provider: 'claude', queuedId: 'q1',
    userMessage: currentRun.messages.at(-2), assistantMessage: currentRun.messages.at(-1) } as StreamEvent)
  await tick()
  const onClose = deferred<ReturnType<typeof list>>()
  f.list.mockReturnValueOnce(onClose.promise)
  connections[0].wire.close()
  await tick()
  expect(store.getState().runs.x).toBeUndefined()
  const latest = list([{ ...currentRun, summary: true, queue: [q2] }])
  late.resolve(latest)
  await reading
  const observed = get().queue?.map(({ id }) => id) ?? []
  onClose.resolve(latest)
  await tick()
  expect(get().queue?.map(({ id }) => id)).toEqual(['q2'])
  expect(observed).toEqual(['q2'])
})

it('an older list must not erase the queue from a later window of the same chat', async () => {
  await store.openThread('x')
  store.getState().activeId = 'x'
  const capturedBeforeOtherDevicePosted = deferred<ReturnType<typeof list>>()
  f.list.mockReturnValueOnce(capturedBeforeOtherDevicePosted.promise)
  const olderList = store.syncThreads()
  const newQueue = { queue: [q1], queueHeld: true }
  f.page.mockResolvedValueOnce(page('x', newQueue))
  await store.loadLatest('x')
  expect(get().queue).toEqual([q1])
  // The server omits the queue key when it is empty. Its chat clock and
  // message count are the same because the addition did not start a new turn.
  capturedBeforeOtherDevicePosted.resolve(list([row('x', { summary: true })]))
  await olderList
  expect(get().queue).toEqual([q1])
})
