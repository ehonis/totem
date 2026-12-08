import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatMessage, ChatThread, StreamEvent } from './types'
import { applyEvent } from './reduce'
import { summarize } from './history'
import { KEEP_WINDOWS } from './store'

// #383: what the chat store costs a window left open for days. A run's events tell the
// subscribers once a frame, a sync that changed nothing changes nothing, and only the
// chats opened last keep their windows in memory.

const api = vi.hoisted(() => ({ summaries: vi.fn(), page: vi.fn() }))
vi.mock('../api', async (orig) => ({
  ...(await orig<typeof import('../api')>()),
  getThreadSummaries: api.summaries,
  getThreadPage: api.page,
}))
const runs = vi.hoisted(() => ({ list: [] as { threadId: string; status: string; mode: string; startedAt: number }[], emit: new Map<string, (e: StreamEvent) => void>() }))
vi.mock('./api', async (orig) => ({
  ...(await orig<typeof import('./api')>()),
  getRuns: () => Promise.resolve({ runs: runs.list }),
  attachRun: (id: string, _since: number, onEvent: (e: StreamEvent) => void) => {
    runs.emit.set(id, onEvent)
    return { detach() {}, done: new Promise(() => {}) }
  },
}))

const store = await import('./store')

const m = (id: string, content = `text ${id}`, extra: Partial<ChatMessage> = {}): ChatMessage => ({ id, role: id.startsWith('u') ? 'user' : 'assistant', content, createdAt: 1, ...extra })
const summary = (id: string, extra: Partial<ChatThread> = {}): ChatThread => ({ id, kind: 'regular', title: `Chat ${id}`, createdAt: 1, updatedAt: 10, summary: true, messageCount: 4, messages: [m('u2'), m('a2', 'cut…')], ...extra })
const page = (id: string, extra: Partial<ChatThread> = {}, messages = [m('u1'), m('a1'), m('u2'), m('a2')]) =>
  ({ id, kind: 'regular', title: `Chat ${id}`, createdAt: 1, updatedAt: 10, messageCount: messages.length, messages, history: { hasMore: false, before: null }, ...extra })
// A fresh copy each time, as every answer from the bridge is.
const fresh = <T>(x: T): T => JSON.parse(JSON.stringify(x))
const settle = () => new Promise((r) => setTimeout(r, 0))

let frames: FrameRequestCallback[] = []
const runFrames = () => { const due = frames; frames = []; due.forEach((f) => f(performance.now())) }
let visibility: DocumentVisibilityState = 'visible'

beforeEach(() => {
  const s = store.getState() as any
  s.threads = []
  s.runs = {}
  s.loads = {}
  s.browser = {}
  s.handoffs = {}
  s.activeId = null
  api.summaries.mockReset()
  api.page.mockReset()
  api.page.mockImplementation((id: string) => Promise.resolve(fresh(page(id))))
  runs.list = []
  runs.emit.clear()
  localStorage.clear()
  frames = []
  visibility = 'visible'
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => { frames.push(f); return frames.length })
  vi.stubGlobal('cancelAnimationFrame', () => { frames = [] })
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers() })

/** A chat with a reply running, attached as after a reload; returns its event feed. */
async function running(id: string) {
  api.page.mockImplementation((x: string) => Promise.resolve(fresh(page(x, {}, [m('u1'), m('a1', '', { status: 'streaming', parts: [] })]))))
  runs.list = [{ threadId: id, status: 'running', mode: 'chat', startedAt: 1 }]
  await store.resumeRuns()
  runFrames()
  return runs.emit.get(id)!
}

describe('a run’s events tell the subscribers once a frame', () => {
  const deltas = Array.from({ length: 50 }, (_, i): StreamEvent => ({ type: 'delta', seq: i + 1, text: `w${i} ` }) as StreamEvent)
  // The open chat's reply: per frame. (Another chat's: below.)
  beforeEach(() => { (store.getState() as any).activeId = 't' })

  it('every event is applied at once, and the subscribers hear of them on the next frame, once', async () => {
    const emit = await running('t')
    const heard = vi.fn()
    const off = store.subscribe(heard)
    const before = store.getState().threads.find((t) => t.id === 't')!.messages[1]
    const runsBefore = store.getState().runs
    for (const e of deltas) emit(e)
    expect(heard).not.toHaveBeenCalled()
    // A token moves the run's place in its stream but not `runs`, which the open chat,
    // the chats panel and Running chats read: they don't redraw for it.
    expect(store.getState().runs).toBe(runsBefore)
    // Nothing waits on the frame but the notification: the state is already the final one,
    // the same as the events applied one by one without any batching.
    const reply = store.getState().threads.find((t) => t.id === 't')!.messages[1]
    const reference = deltas.reduce((msg, e) => applyEvent(msg, e), before)
    expect(reply.content).toBe(reference.content)
    expect(reply.parts).toEqual(reference.parts)
    expect(store.getState().runs.t.seq).toBe(50)
    runFrames()
    expect(heard).toHaveBeenCalledTimes(1)
    off()
  })

  it('while the page is hidden (no frames) the OTHER_RUN_MS timer tells them, and showing the page at once', async () => {
    const emit = await running('t')
    vi.useFakeTimers()
    const heard = vi.fn()
    const off = store.subscribe(heard)
    visibility = 'hidden'
    for (const e of deltas) emit(e)
    expect(frames).toHaveLength(0)
    vi.advanceTimersByTime(store.OTHER_RUN_MS - 1)
    expect(heard).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(heard).toHaveBeenCalledTimes(1)
    // A hidden window's timers may be held back for long: showing it tells them at once.
    emit({ type: 'delta', seq: 99, text: 'x' } as StreamEvent)
    visibility = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    expect(heard).toHaveBeenCalledTimes(2)
    off()
  })

  it('an event that ends the reply or waits on the owner tells them at once', async () => {
    const emit = await running('t')
    const heard = vi.fn()
    const off = store.subscribe(heard)
    emit(deltas[0])
    expect(heard).not.toHaveBeenCalled()
    emit({ type: 'questions', seq: 2, part: { type: 'questions', id: 'q', status: 'pending', questions: [{ id: 'q1', question: 'Which?' }] } } as any)
    expect(heard).toHaveBeenCalledTimes(1)
    emit({ type: 'done', seq: 3, message: { id: 'a1', role: 'assistant', content: 'w0 ', status: 'done', createdAt: 1 } } as StreamEvent)
    expect(heard).toHaveBeenCalledTimes(2)
    off()
  })

  it('a frame that never comes is covered by a timer', async () => {
    const emit = await running('t')
    vi.useFakeTimers()
    const heard = vi.fn()
    const off = store.subscribe(heard)
    emit(deltas[0])
    vi.advanceTimersByTime(100)
    expect(heard).toHaveBeenCalledTimes(1)
    off()
  })

  it('anything else tells them at once, and takes the pending frame’s news with it', async () => {
    const emit = await running('t')
    const heard = vi.fn()
    const off = store.subscribe(heard)
    emit(deltas[0])
    store.renameThread('t', 'Renamed')
    expect(heard).toHaveBeenCalledTimes(1)
    runFrames()
    expect(heard).toHaveBeenCalledTimes(1)
    off()
  })
})

describe('another chat’s reply tells the subscribers at most every OTHER_RUN_MS', () => {
  it('a burst of its events is one notification, and the open chat’s next frame takes it along', async () => {
    const emit = await running('t')
    ;(store.getState() as any).activeId = 'open'
    vi.useFakeTimers()
    const heard = vi.fn()
    const off = store.subscribe(heard)
    for (let i = 1; i <= 30; i++) { emit({ type: 'delta', seq: i, text: `${i} ` } as StreamEvent); vi.advanceTimersByTime(5) }
    expect(heard).not.toHaveBeenCalled()
    expect(store.getState().threads.find((t) => t.id === 't')!.messages[1].content).toContain('30 ')
    vi.advanceTimersByTime(store.OTHER_RUN_MS)
    expect(heard).toHaveBeenCalledTimes(1)
    // While one is pending, an event of the open chat brings it forward to the next frame.
    emit({ type: 'delta', seq: 31, text: 'x' } as StreamEvent)
    expect(frames).toHaveLength(0)
    ;(store.getState() as any).activeId = 't'
    emit({ type: 'delta', seq: 32, text: 'y' } as StreamEvent)
    expect(frames).toHaveLength(1)
    runFrames()
    expect(heard).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(store.OTHER_RUN_MS)
    expect(heard).toHaveBeenCalledTimes(2)
    off()
  })
})

describe('a sync that changed nothing changes nothing', () => {
  const list = [summary('a'), summary('b', { updatedAt: 9 }), summary('c', { updatedAt: 8 })]

  it('keeps the list and every chat in it, and tells no one', async () => {
    api.summaries.mockImplementation(() => Promise.resolve({ threads: fresh(list) }))
    await store.syncThreads()
    const first = store.getState().threads
    const heard = vi.fn()
    const off = store.subscribe(heard)
    await store.syncThreads()
    expect(store.getState().threads).toBe(first)
    expect(heard).not.toHaveBeenCalled()
    off()
  })

  it('a changed chat is a new object; the others are the same ones', async () => {
    api.summaries.mockResolvedValueOnce({ threads: fresh(list) })
    await store.syncThreads()
    const [a, b, c] = store.getState().threads
    api.summaries.mockResolvedValueOnce({ threads: fresh([list[0], { ...list[1], title: 'New title' }, list[2]]) })
    await store.syncThreads()
    const next = store.getState().threads
    expect(next[0]).toBe(a)
    expect(next[1]).not.toBe(b)
    expect(next[1].title).toBe('New title')
    expect(next[2]).toBe(c)
  })

  it('an opened chat that did not change keeps its object, messages and all', async () => {
    await store.openThread('a')
    api.summaries.mockImplementation(() => Promise.resolve({ threads: [fresh(summary('a'))] }))
    await store.syncThreads()
    const opened = store.getState().threads[0]
    expect(opened.summary).toBeUndefined()
    await store.syncThreads()
    expect(store.getState().threads[0]).toBe(opened)
  })
})

describe('only the chats opened last keep their windows', () => {
  const loaded = () => store.getState().threads.filter((t) => !t.summary).map((t) => t.id).sort()

  it(`keeps ${KEEP_WINDOWS}, puts the rest back to summaries, and a chat opened again reads its window`, async () => {
    const ids = Array.from({ length: KEEP_WINDOWS + 5 }, (_, i) => `e${i}`)
    for (const id of ids) await store.openThread(id)
    await store.openThread(ids[ids.length - 1])
    expect(loaded()).toEqual(ids.slice(5).sort())
    const gone = store.getState().threads.find((t) => t.id === 'e0')!
    expect(gone.summary).toBe(true)
    expect(gone.messages.length).toBeLessThan(4)
    api.page.mockClear()
    store.setActive('e0')
    await settle()
    expect(api.page).toHaveBeenCalledWith('e0', { turns: 10 })
    expect(store.getState().threads.find((t) => t.id === 'e0')!.summary).toBeUndefined()
    expect(store.getState().threads.find((t) => t.id === 'e0')!.messages).toHaveLength(4)
  })

  it('never the open chat, a running one, one waiting on the owner or one with an unsent message', async () => {
    const emit = await running('run')
    emit({ type: 'delta', seq: 1, text: 'still going' } as StreamEvent)
    api.page.mockImplementation((id: string) => Promise.resolve(fresh(page(id))))
    // A question from a reply that has ended still waits on him.
    api.page.mockImplementationOnce((id: string) => Promise.resolve(fresh(page(id, {}, [m('u1'), m('a1', 'one thing', { parts: [{ type: 'questions', id: 'q', status: 'pending', questions: [{ id: 'q1', question: 'Which?' }] } as any] })]))))
    await store.openThread('ask')
    await store.openThread('unsent')
    localStorage.setItem('chat_outbox_v1', JSON.stringify({ unsent: { args: { threadId: 'unsent', text: 'x' }, message: m('u9', 'on a plane'), thread: { id: 'unsent', kind: 'regular', createdAt: 1, updatedAt: 10 }, at: Date.now() } }))
    await store.openThread('open')
    store.setActive('open')
    ;(store.getState() as any).browser = { run: { tabId: 't', url: 'u', title: '', image: 'x', at: 1, live: true }, ask: { tabId: 't', url: 'u', title: '', image: 'x', at: 1, live: false } }
    for (let i = 0; i < KEEP_WINDOWS + 3; i++) await store.openThread(`f${i}`)
    const kept = loaded()
    for (const id of ['run', 'ask', 'unsent', 'open']) expect(kept).toContain(id)
    expect(store.getState().threads.find((t) => t.id === 'run')!.messages[1].content).toBe('still going')
    // The running chat's live browser stays; a frame of a chat not kept is dropped (read again on opening it).
    expect(Object.keys(store.getState().browser)).toEqual(['run'])
  })

  it('never one with an unsent message the outbox lost, or one being read; messages queued do not pin it', async () => {
    await store.openThread('queued')
    await store.openThread('lost')
    await store.openThread('reading')
    ;(store.getState() as any).threads = store.getState().threads.map((t) =>
      t.id === 'queued' ? { ...t, queue: [{ id: 'q1', text: 'next', attachments: [], createdAt: 1 }] }
        : t.id === 'lost' ? { ...t, messages: [...t.messages, { ...m('u9', 'on a plane'), unsent: true, sendError: 'Not sent' }] }
          : t)
    // A read of its window still out (a sync found it changed): it is about to be replaced anyway.
    api.page.mockImplementationOnce(() => new Promise(() => {}))
    void store.loadLatest('reading')
    for (let i = 0; i < KEEP_WINDOWS + 3; i++) await store.openThread(`g${i}`)
    const kept = loaded()
    for (const id of ['lost', 'reading']) expect(kept).toContain(id)
    // Its next run reads the window before attaching (below), so a queue needs no window held.
    expect(kept).not.toContain('queued')
  })
})

describe('a changed chat past the sync’s six reads', () => {
  // Council r5 (Sol), side by side with main: a question answered on another device clears
  // from the seventh changed chat in the same sync, as main's fresh summary did.
  it('takes the fresh summary, so a cleared question leaves its badge at once', async () => {
    const { attentionOf } = await import('./attention')
    const id = 'attention-7'
    const ids = Array.from({ length: 7 }, (_, i) => 'attention-' + (i + 1))
    const before = [m('u1', 'question'), m('a1', 'your call', { parts: [{ type: 'questions', id: 'pending-question', status: 'pending', questions: [{ id: 'question', question: 'Which?' }] }] } as any)]
    const after = [m('u1', 'question'), m('a1', 'resolved'), m('u2', 'answered'), m('a2', 'done')]
    api.page.mockImplementation(async (key: string) => fresh(page(key, {}, key === id ? before : after)))
    for (const key of ids) await store.openThread(key)
    const find = () => store.getState().threads.find((t) => t.id === id)!
    expect(attentionOf(find())?.kind).toBe('questions')
    // The bridge lists newest first; all seven changed since this device looked.
    api.summaries.mockImplementation(async () => ({ threads: ids.map((key, i) => fresh({ ...page(key, { summary: true, updatedAt: 30 - i, messageCount: after.length }, after.slice(-2)) })) }))
    api.page.mockImplementation(async (key: string) => fresh(page(key, { updatedAt: 30 - ids.indexOf(key) }, after)))
    await store.syncThreads()
    expect(attentionOf(find())).toBeNull()
    expect(find().summary).toBe(true)
    await settle()
    expect(attentionOf(find())).toBeNull()
  })

  it('keeps its window, stale, only for a message not sent or a read still out', async () => {
    const ids = Array.from({ length: 8 }, (_, i) => 'busy-' + (i + 1))
    for (const key of ids) await store.openThread(key)
    ;(store.getState() as any).threads = store.getState().threads.map((t) => (t.id === 'busy-7' ? { ...t, messages: [...t.messages, { ...m('u9', 'on a plane'), unsent: true, sendError: 'Not sent' }] } : t))
    api.page.mockImplementationOnce(() => new Promise(() => {}))
    void store.loadLatest('busy-8')
    api.summaries.mockImplementation(async () => ({ threads: ids.map((key, i) => fresh(page(key, { summary: true, updatedAt: 30 - i, messageCount: 6 }))) }))
    await store.syncThreads()
    const t = (key: string) => store.getState().threads.find((x) => x.id === key)!
    expect(t('busy-7').summary).toBeUndefined()
    expect(t('busy-7').messages.some((x) => x.unsent)).toBe(true)
    expect(t('busy-8').summary).toBeUndefined()
  })
})

describe('the next queued message of a chat not kept', () => {
  // The bridge starts the next queued message itself when a reply ends; watchQueue finds that
  // run. By then the chat can have gone back to a summary (the end's read landed, the queue
  // emptied, a sync or another chat opened evicted it): the run's events must not stream
  // onto a preview, so its window is read first. (Ported from council r2's attack test.)
  async function endWithQueue() {
    const emit = await running('q')
    emit({ type: 'queue', seq: 2, queue: [{ id: 'q1', text: 'second', attachments: [], createdAt: 1 }], queueHeld: false } as any)
    // The end's fresh read: the bridge has already started the queued message, so its queue is empty.
    api.page.mockImplementation((id: string) => Promise.resolve(fresh(page(id, {}, [m('u1'), m('a1', 'first'), m('u2', 'second'), m('a2', '', { status: 'streaming', parts: [] })]))))
    emit({ type: 'end', seq: 3 } as StreamEvent)
    await settle(); await settle()
    expect(store.getState().threads.find((x) => x.id === 'q')!.summary).toBeFalsy()
    // Nothing pins it any more: evicted meanwhile.
    ;(store.getState() as any).threads = store.getState().threads.map((t) => (t.id === 'q' ? summarize(t) : t))
    runs.emit.delete('q')
    runs.list = [{ threadId: 'q', status: 'running', mode: 'chat', startedAt: 2 }]
  }
  // Whether the chat was a summary at the moment the run attached.
  function watchAttach() {
    const seen: { summary?: boolean } = {}
    const realSet = runs.emit.set.bind(runs.emit)
    runs.emit.set = ((k: string, v: any) => { if (k === 'q') seen.summary = !!store.getState().threads.find((x) => x.id === 'q')!.summary; return realSet(k, v) }) as any
    return { seen, restore: () => { runs.emit.set = realSet as any } }
  }

  it('reads its window before attaching the run', async () => {
    await endWithQueue()
    const w = watchAttach()
    await vi.waitFor(() => expect(runs.emit.has('q')).toBe(true), { timeout: 3000 })
    w.restore()
    expect(w.seen.summary).toBe(false)
    runs.emit.get('q')!({ type: 'delta', seq: 1, text: 'and more' } as StreamEvent)
    expect(store.getState().threads.find((x) => x.id === 'q')!.messages.at(-1)!.content).toBe('and more')
  })

  it('a queued reply after a background chat ends streams onto real messages, opened mid-reply too (council r1 repro)', async () => {
    for (let i = 0; i < KEEP_WINDOWS; i++) await store.openThread(`o${i}`)
    await settle()
    ;(store.getState() as any).activeId = `o${KEEP_WINDOWS - 1}`
    // A chat started on the phone, running, with a message queued behind it.
    const queued = [{ id: 'q1', text: 'and then this', attachments: [], createdAt: 5 }]
    const bgPage = (messages: ChatMessage[], extra: Partial<ChatThread> = {}) => (id: string) => Promise.resolve(fresh(page(id, id === 'bg' ? extra : {}, id === 'bg' ? messages : undefined)))
    api.page.mockImplementation(bgPage([m('u1'), m('a1', '', { status: 'streaming', parts: [] })], { queue: queued }))
    runs.list = [{ threadId: 'bg', status: 'running', mode: 'chat', startedAt: 1 }]
    await store.resumeRuns()
    const first = runs.emit.get('bg')!
    first({ type: 'delta', seq: 1, text: 'first reply' } as StreamEvent)
    // It ends; its window is read again (queue still there) and the bridge starts the queued message.
    api.page.mockImplementation(bgPage([m('u1'), m('a1', 'first reply', { status: 'done' })], { queue: queued }))
    first({ type: 'end', seq: 2 } as StreamEvent)
    await settle()
    // Within the next ~150 ms he opens a chat he had open before (or the 30 s sync lands).
    api.page.mockImplementation((id: string) => Promise.resolve(fresh(page(id))))
    await store.openThread('o3')
    runs.list = [{ threadId: 'bg', status: 'running', mode: 'chat', startedAt: 2 }]
    await vi.waitFor(() => expect(runs.emit.get('bg')).not.toBe(first), { timeout: 3000 })
    const second = runs.emit.get('bg')!
    second({ type: 'start', seq: 1, threadId: 'bg', provider: 'claude', userMessage: m('u2', 'and then this'), assistantMessage: m('a2', '', { status: 'streaming', parts: [] }) } as any)
    second({ type: 'delta', seq: 2, text: 'second reply' } as StreamEvent)
    expect(store.getState().threads.find((t) => t.id === 'bg')!.summary).toBeFalsy()
    // Opening it mid-reply must not take the bridge's partial copy over the live reply.
    api.page.mockImplementation(bgPage([m('u1'), m('a1', 'first reply'), m('u2', 'and then this'), m('a2', 'sec', { status: 'streaming', parts: [] })]))
    store.setActive('bg')
    await settle()
    second({ type: 'delta', seq: 3, text: ' and more' } as StreamEvent)
    await settle()
    expect(store.getState().threads.find((t) => t.id === 'bg')!.messages.at(-1)!.content).toBe('second reply and more')
  })

  it('a window read that fails is tried again rather than left to the next refresh', async () => {
    await endWithQueue()
    api.page.mockImplementationOnce(() => Promise.reject(new TypeError('Load failed')))
    const w = watchAttach()
    await vi.waitFor(() => expect(runs.emit.has('q')).toBe(true), { timeout: 3000 })
    w.restore()
    expect(w.seen.summary).toBe(false)
  })
})
