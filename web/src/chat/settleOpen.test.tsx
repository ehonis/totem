import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import type { ChatThread, Project, StreamEvent } from './types'
import ToastHost from '../components/ToastHost'
import { dismissToast, useToasts } from '../toast'

// Settling the chat open in the main view moves the view to the next chat in the panel's
// order; settling another chat, or a chat settling on its own, moves nothing. The store runs
// for real over a fake bridge.

const api = vi.hoisted(() => ({
  runs: vi.fn(async () => ({ runs: [] as { threadId: string, startedAt: number, status: string }[] })),
  attach: vi.fn((_id: string, _since: number, _onEvent: (e: StreamEvent) => void) => ({ done: new Promise<void>(() => {}), detach() {} })),
  queue: vi.fn(async () => ({ queue: [], queueHeld: false })),
  send: vi.fn((_args: unknown, _onEvent: (e: StreamEvent) => void, _onError: (e: Error) => void) => ({ done: new Promise<void>(() => {}), detach() {} })),
  putThread: vi.fn(async () => ({})),
  page: vi.fn().mockRejectedValue(new Error('offline')),
  summaries: vi.fn(),
}))
vi.mock('./api', async (orig) => ({ ...(await orig<typeof import('./api')>()), sendChat: api.send, changeQueue: api.queue, getRuns: api.runs, attachRun: api.attach }))
vi.mock('../api', async (orig) => ({ ...(await orig<typeof import('../api')>()), putThread: api.putThread, getThreadPage: api.page, getThreadSummaries: api.summaries }))
// The chat page is showing (`chatPage`): the open chat is the one in the main view.
const screenNow = vi.hoisted(() => ({ chatPage: false, active: (): string | null => null }))
vi.mock('./onScreen', async (orig) => ({
  ...(await orig<typeof import('./onScreen')>()),
  getOnScreen: () => { const id = screenNow.active(); return { rows: new Set(), open: new Set(screenNow.chatPage && id ? [id] : []), page: null, main: screenNow.chatPage } },
}))

window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia

const store = await import('./store')
const { settleByOwner, panelOrder } = await import('./settleOpen')
const { setSidebarScope } = await import('./chatsScope')
const { getWork } = await import('../work/state')
const { ThreadItem } = await import('./ThreadList')
screenNow.active = () => store.getState().activeId

const HOUR = 3_600_000
const now = Date.now()
const chat = (id: string, ago: number, extra: Partial<ChatThread> = {}): ChatThread => ({
  id, kind: 'regular', title: id, createdAt: now - 10 * HOUR, updatedAt: now - ago * HOUR, messageCount: 2,
  messages: [{ id: `${id}-u`, role: 'user', content: 'hi', createdAt: now - ago * HOUR }, { id: `${id}-a`, role: 'assistant', content: 'ok', createdAt: now - ago * HOUR, status: 'done' }],
  ...extra,
})
const PROJECTS = [{ id: 'acme', name: 'Acme', instructions: '', createdAt: 0, updatedAt: 0 }] as Project[]

/** Open `id` in the main view (ChatView's useViewing('main', …)). */
function openOnScreen(id: string) {
  store.setActive(id)
  screenNow.chatPage = true
}
const active = () => store.getState().activeId
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
const undo = () => {
  const host = render(<ToastHost />)
  fireEvent.click(screen.getAllByRole('button', { name: 'Undo' })[0])
  host.unmount()
}

beforeEach(() => {
  const s = store.getState() as any
  // a, b, c latest first; d in Acme.
  s.threads = [chat('a', 1), chat('b', 2), chat('c', 3), chat('d', 4, { projectId: 'acme' })]
  s.projects = PROJECTS
  s.runs = {}
  s.handoffs = {}
  s.activeId = null
  s.openedSettled = null
  s.projectId = null
  screenNow.chatPage = false
  setSidebarScope('all')
  ;(getWork() as any).tasks = []
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  api.putThread.mockClear()
  api.send.mockClear()
})
afterEach(() => {
  cleanup()
  const { result, unmount } = renderHook(useToasts)
  unmount()
  for (const t of result.current) dismissToast(t.id)
  vi.unstubAllGlobals()
})

describe('settling the open chat', () => {
  it('opens the row below it', () => {
    openOnScreen('b')
    expect(settleByOwner('b')).toBe(true)
    expect(active()).toBe('c')
    expect(store.getState().threads.find((t) => t.id === 'b')?.settledOverride).toBe('settled')
  })

  it('opens the row above the last one', () => {
    openOnScreen('d')
    settleByOwner('d')
    expect(active()).toBe('c')
  })

  it('goes to the scope’s new chat when none is left in it', () => {
    setSidebarScope('acme')
    openOnScreen('d')
    settleByOwner('d')
    expect(active()).toBeNull()
    expect(store.getState().projectId).toBe('acme')
    setSidebarScope('home')
    openOnScreen('a');
    (store.getState() as any).threads = [chat('a', 1)]
    settleByOwner('a')
    expect(active()).toBeNull()
    expect(store.getState().projectId).toBeNull()
  })

  it('follows the task groups', () => {
    const s = store.getState() as any
    s.threads = [chat('a', 1, { taskId: 'T' }), chat('b', 2), chat('c', 3, { taskId: 'T' })]
    ;(getWork() as any).tasks = [{ ref: 'T', kind: 'local', title: 'T', dueDate: null, priority: 1, done: false, status: '', updatedAt: 0, folderId: null }]
    openOnScreen('a')
    settleByOwner('a')
    expect(active()).toBe('c')
  })

  it('Undo brings him back to the chat', () => {
    openOnScreen('b')
    settleByOwner('b')
    expect(active()).toBe('c')
    undo()
    expect(active()).toBe('b')
    expect(store.getState().threads.find((t) => t.id === 'b')?.settledOverride).toBeUndefined()
  })

  it('keeps Undo when reopening reads the old settled page and a stale list arrives later', async () => {
    openOnScreen('b')
    await store.loadLatest('b')
    settleByOwner('b')
    const old = store.getState().threads.find(t => t.id === 'b')!
    const list = deferred<{ threads: ChatThread[] }>()
    api.summaries.mockReturnValueOnce(list.promise)
    const refresh = store.syncThreads()
    api.page.mockResolvedValueOnce({ ...old, title: 'New title', history: { hasMore: false, before: null } })
    undo()
    await store.loadLatest('b')
    const restored = () => store.getState().threads.find(t => t.id === 'b')!
    expect(restored().title).toBe('New title')
    expect(restored().settledOverride).toBeUndefined()
    list.resolve({ threads: [{ ...old, summary: true }] })
    await act(async () => { await refresh })
    expect(restored().settledOverride).toBeUndefined()
    api.summaries.mockResolvedValueOnce({ threads: [{ ...old, summary: true }] })
    await store.syncThreads()
    expect(restored().settledOverride).toBe('settled')
  })

  it('Undo brings a read, done chat back into the list even after moving on', () => {
    openOnScreen('b')
    store.getState().threads.find(t => t.id === 'b')!.doneAt = now
    settleByOwner('b')
    store.setActive('a')
    undo()
    expect(active()).toBe('a')
    expect(panelOrder()).toContain('b')
  })

  it('keeps a finished chat in view if opened from Settled before Undo', () => {
    Object.assign(store.getState().threads.find(t => t.id === 'b')!, { doneAt: now, needsReply: true })
    settleByOwner('b')
    openOnScreen('b')
    expect(store.getState().openedSettled).toBe('b')
    undo()
    store.markRead('b')
    expect(panelOrder()).toContain('b')
  })

  it('saves quick keyboard Undo after Settle and before a later Mark read and Unpin', async () => {
    const save = deferred<{}>()
    api.putThread.mockReturnValueOnce(save.promise)
    Object.assign(store.getState().threads.find(t => t.id === 'b')!, { pinned: true, needsReply: true, keepUnread: true })
    openOnScreen('b')
    settleByOwner('b')
    render(<ToastHost />)
    expect(fireEvent.keyDown(window, { key: 'z', metaKey: true })).toBe(false)
    expect(active()).toBe('b')
    store.markRead('b')
    store.setPinned('b', false)
    expect(api.putThread).toHaveBeenCalledTimes(1)
    await act(async () => { save.resolve({}) })
    expect(api.putThread).toHaveBeenNthCalledWith(2, expect.objectContaining({ id: 'b', settledOverride: null, pinned: true, needsReply: true }))
    expect(api.putThread).toHaveBeenNthCalledWith(3, { id: 'b', needsReply: false, keepUnread: false })
    expect(api.putThread).toHaveBeenLastCalledWith({ id: 'b', pinned: false })
  })

  it.each([false, true])('orders a message after Undo and honours Stop while waiting (stop=%s)', async stop => {
    const save = deferred<{}>()
    api.putThread.mockReturnValueOnce(save.promise)
    const original = store.getState().threads.find(t => t.id === 'b')!
    original.doneAt = now
    settleByOwner('b')
    undo()
    store.send({ threadId: 'b', text: 'Follow up' })
    expect(store.getState().runs.b).toBeTruthy()
    expect(api.send).not.toHaveBeenCalled()
    if (stop) store.stop('b')
    await act(async () => { save.resolve({}) })
    if (stop) {
      expect(api.send).not.toHaveBeenCalled()
      expect(store.hasUnsent('b')).toBe(true)
      // Even a recent, identical message cannot be the one cancelled before sending.
      const previous = { id: 'previous', role: 'user', content: 'Follow up', createdAt: Date.now() - 1000 }
      api.summaries.mockResolvedValueOnce({ threads: [{ ...original, summary: true, messages: [previous] }] })
      await store.retryUnsent('b')
      expect(api.send).toHaveBeenCalledWith(expect.objectContaining({ text: 'Follow up' }), expect.anything(), expect.anything())
    } else {
      expect(api.putThread).toHaveBeenNthCalledWith(2, expect.objectContaining({ settledOverride: 'active' }))
      expect(api.send).toHaveBeenCalledOnce()
      expect(api.send.mock.invocationCallOrder[0]).toBeGreaterThan(api.putThread.mock.invocationCallOrder[1])
    }
    store.discardUnsent('b')
  })

  it.each(['repeat', 'same filename', 'same upload'])('uses message and upload ids to confirm a retry (%s)', async scenario => {
    const original = store.getState().threads.find(t => t.id === 'b')!
    const previous = { id: 'previous', role: 'user' as const, content: 'yes', createdAt: Date.now() - 1000 }
    original.messages = [previous]
    original.summary = true
    const file = { id: 'upload-2', name: 'image.png', kind: 'image' as const, mime: 'image/png', size: 10 }
    const text = scenario === 'repeat' ? 'yes' : '![image.png](totem-ref://upload/upload-2)'
    store.send({ threadId: 'b', text, attachments: scenario === 'repeat' ? [] : [file] })
    api.send.mock.calls[0][2](new Error('Lost connection'))
    const receipt = scenario === 'repeat' ? previous : {
      ...previous, id: 'another', content: file.name, attachments: [{ ...file, id: scenario === 'same upload' ? file.id : 'upload-1' }],
    }
    api.summaries.mockResolvedValueOnce({ threads: [{ ...original, messages: [receipt] }] })
    await store.retryUnsent('b')
    expect(api.send).toHaveBeenCalledTimes(scenario === 'same upload' ? 1 : 2)
    store.discardUnsent('b')
  })

  it('does not retry a message already in the server summary when the start event was lost', async () => {
    openOnScreen('b')
    const original = store.getState().threads.find(t => t.id === 'b')!
    store.send({ threadId: 'b', text: 'Follow up' })
    api.send.mock.calls[0][2](new Error('Lost connection'))
    expect(store.hasUnsent('b')).toBe(true)
    const received = { id: 'server-id', role: 'user' as const, content: 'Follow up', createdAt: Date.now() }
    api.summaries.mockResolvedValueOnce({ threads: [{ ...original, summary: true, messages: [received] }] })
    api.runs.mockResolvedValueOnce({ runs: [{ threadId: 'b', status: 'running', startedAt: now }] })
    await store.retryUnsent('b')
    expect(api.send).toHaveBeenCalledOnce()
    expect(store.hasUnsent('b')).toBe(false)
    const messages = () => store.getState().threads.find(t => t.id === 'b')!.messages
    expect(messages().slice(-1)[0]?.id).toBe('server-id')
    expect(messages().some(m => m.unsent)).toBe(false)
    api.attach.mock.calls[0][2]({ type: 'start', seq: 1, threadId: 'b', provider: 'test', userMessage: received,
      assistantMessage: { id: 'answer', role: 'assistant', content: '', createdAt: now } })
    expect(messages().filter(m => m.id === received.id)).toHaveLength(1)
  })

  it('keeps a second message in the composer until the first starts', async () => {
    const save = deferred<{}>()
    api.putThread.mockReturnValueOnce(save.promise)
    settleByOwner('b')
    undo()
    store.send({ threadId: 'b', text: 'First' })
    const accepted = await store.queueMessage('b', 'Second')
    await act(async () => { save.resolve({}) })
    expect(accepted).toBe(false)
    expect(await store.queueMessage('b', 'Second')).toBe(false)
    expect(api.queue).not.toHaveBeenCalled()
    const [, start] = api.send.mock.calls[0]
    const [userMessage, assistantMessage] = store.getState().threads.find(t => t.id === 'b')!.messages.slice(-2)
    start({ type: 'start', seq: 1, threadId: 'b', provider: 'test', userMessage, assistantMessage })
    expect(await store.queueMessage('b', 'Second')).toBe(true)
    expect(api.queue).toHaveBeenCalledOnce()
  })

  it('leaves typing and redo alone and only undoes the front notification once', () => {
    store.snoozeThread('a', now + HOUR)
    settleByOwner('b')
    render(<><ToastHost /><textarea /></>)
    const cmdZ = { key: 'z', metaKey: true }
    expect(fireEvent.keyDown(screen.getByRole('textbox'), cmdZ)).toBe(true)
    expect(fireEvent.keyDown(window, { ...cmdZ, shiftKey: true })).toBe(true)
    expect(fireEvent.keyDown(window, { ...cmdZ, repeat: true })).toBe(true)
    expect(panelOrder()).not.toContain('b')
    fireEvent.keyDown(window, cmdZ)
    expect(panelOrder()).toContain('b')
    expect(panelOrder()).not.toContain('a')
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    expect(panelOrder()).toContain('a')
    expect(fireEvent.keyDown(window, cmdZ)).toBe(true)
  })

  it('Undo from the scope’s new chat brings him back too, but not once he has left the chat page', () => {
    setSidebarScope('acme')
    openOnScreen('d')
    settleByOwner('d')
    expect(active()).toBeNull()
    undo()
    expect(active()).toBe('d')
    settleByOwner('d')
    expect(active()).toBeNull()
    screenNow.chatPage = false
    undo()
    expect(active()).toBeNull()
    expect(store.getState().threads.find((t) => t.id === 'd')?.settledOverride).toBeUndefined()
  })

  it('Undo after he has moved on un-settles the chat but leaves him where he is', () => {
    openOnScreen('b')
    settleByOwner('b')
    expect(active()).toBe('c')
    store.setActive('a')
    undo()
    expect(active()).toBe('a')
    expect(store.getState().threads.find((t) => t.id === 'b')?.settledOverride).toBeUndefined()
    // Or onto another page, still on the chat it moved him to.
    openOnScreen('b')
    settleByOwner('b')
    screenNow.chatPage = false
    undo()
    expect(active()).toBe('c')
  })

  it('follows a sub-task’s chats to their place under its parent', () => {
    const s = store.getState() as any
    // b works on P's sub-task, so the panel draws it under P, over the loose chat a.
    s.threads = [chat('p', 1, { taskId: 'P' }), chat('a', 2), chat('b', 3, { taskId: 'S' })]
    const task = (ref: string, parentId: string | null) => ({ ref, kind: 'local', title: ref, dueDate: null, priority: 1, done: false, status: '', updatedAt: 0, folderId: null, todo: { id: ref, parentId, createdAt: '', deletedAt: null } })
    ;(getWork() as any).tasks = [task('P', null), task('S', 'P')]
    openOnScreen('p')
    settleByOwner('p')
    expect(active()).toBe('b')
  })

  it('moves onto a running chat where the list has it', () => {
    const s = store.getState() as any
    s.threads = [chat('a', 1), chat('b', 2), chat('run', 3)]
    s.runs = { run: { threadId: 'run' } }
    openOnScreen('b')
    settleByOwner('b')
    expect(active()).toBe('run')
  })

  it('from its row’s Settle in the panel', () => {
    openOnScreen('a')
    const t = store.getState().threads.find((x) => x.id === 'a')!
    render(<ThreadItem t={t} card now={Date.now()} active live={false} onOpen={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Settle a' }))
    expect(active()).toBe('b')
  })
})

describe('settling anything else moves nothing', () => {
  it('another chat', () => {
    openOnScreen('b')
    settleByOwner('c')
    expect(active()).toBe('b')
    expect(store.getState().threads.find((t) => t.id === 'c')?.settledOverride).toBe('settled')
  })

  it('the open chat while another page is showing', () => {
    store.setActive('b')
    screenNow.chatPage = false
    settleByOwner('b')
    expect(active()).toBe('b')
  })

  it('chats that settle on their own: marked done, or their task finished', async () => {
    openOnScreen('b')
    api.putThread.mockClear()
    // mark_chat_done on b and c's task finished arrive with the list; he settles nothing.
    const summary = (t: ChatThread, extra: Partial<ChatThread>) => ({ ...t, summary: true, ...extra })
    const [a, b, c, d] = store.getState().threads
    api.summaries.mockResolvedValue({ threads: [a, summary(b, { doneAt: now }), summary(c, { taskId: 'T', taskDoneAt: now }), d] })
    await act(async () => { await store.syncThreads() })
    expect(store.getState().threads.find((t) => t.id === 'b')?.doneAt).toBe(now)
    expect(active()).toBe('b')
    expect(api.putThread).not.toHaveBeenCalled()
  })
})
