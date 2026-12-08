import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ChatThread, Project } from './types'

// Settling the chat open in the main view moves the view to the next chat in the panel's
// order; settling another chat, or a chat settling on its own, moves nothing. The store runs
// for real over a fake bridge; what is on screen (onScreen.ts) and the toasts are stand-ins.

const api = vi.hoisted(() => ({ putThread: vi.fn(async () => ({})), page: vi.fn(async () => { throw new Error('offline') }), summaries: vi.fn() }))
vi.mock('../api', async (orig) => ({ ...(await orig<typeof import('../api')>()), putThread: api.putThread, getThreadPage: api.page, getThreadSummaries: api.summaries }))
const toasts = vi.hoisted(() => ({ pushToast: vi.fn(), pushError: vi.fn() }))
vi.mock('../toast', async (orig) => ({ ...(await orig<typeof import('../toast')>()), ...toasts }))
// The chat page is showing (`chatPage`): the open chat is the one in the main view.
const screenNow = vi.hoisted(() => ({ chatPage: false, active: (): string | null => null }))
vi.mock('./onScreen', async (orig) => ({
  ...(await orig<typeof import('./onScreen')>()),
  getOnScreen: () => { const id = screenNow.active(); return { rows: new Set(), open: new Set(screenNow.chatPage && id ? [id] : []), page: null, main: screenNow.chatPage } },
}))

window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia

const store = await import('./store')
const { settleByOwner } = await import('./settleOpen')
const { setSidebarScope } = await import('./chatsScope')
const { setChatsOrder } = await import('../tasksnav/order')
const { getWork } = await import('../work/state')
const { ThreadItem } = await import('./ThreadList')
const { SHELVES_KEY } = await import('./shelves')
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
const undo = () => (toasts.pushToast.mock.calls[toasts.pushToast.mock.calls.length - 1][2] as { action: { onClick: () => void } }).action.onClick()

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
  localStorage.removeItem(SHELVES_KEY)
  setSidebarScope('all')
  setChatsOrder('recent')
  ;(getWork() as any).tasks = []
  toasts.pushToast.mockClear()
})
afterEach(() => { cleanup() })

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

  it('follows By task', () => {
    const s = store.getState() as any
    s.threads = [chat('a', 1, { taskId: 'T' }), chat('b', 2), chat('c', 3, { taskId: 'T' })]
    ;(getWork() as any).tasks = [{ ref: 'T', kind: 'local', title: 'T', dueDate: null, priority: 1, done: false, status: '', updatedAt: 0, folderId: null }]
    setChatsOrder('task')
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

  it('skips the Working shelf while it is folded, and moves onto it while it is open', () => {
    // a and b in the list; run is answering, under Working.
    const seed = () => {
      const s = store.getState() as any
      s.threads = [chat('a', 1), chat('b', 2), chat('run', 3)]
      s.runs = { run: { threadId: 'run' } }
      s.openedSettled = null
    }
    seed()
    openOnScreen('b')
    settleByOwner('b')
    expect(active()).toBe('run')
    seed()
    localStorage.setItem(SHELVES_KEY, JSON.stringify(['all:working:closed']))
    openOnScreen('b')
    settleByOwner('b')
    expect(active()).toBe('a')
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
