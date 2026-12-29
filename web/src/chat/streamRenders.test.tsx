import React, { Profiler } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatThread, StreamEvent } from './types'

// A reply streams into chat "a" while the owner looks at the rest. Each streamed word goes
// through the real store (resumeRuns → watchRun → handleEvent); the bridge is a stand-in.
// No other chat's row may redraw (ThreadItem is memoised over stable props), and neither
// the running-chats panel nor a chat view showing another chat may render at all.

const stream = vi.hoisted(() => ({ onEvent: null as null | ((e: any) => void) }))
vi.mock('./api', async (orig) => ({
  ...(await orig<typeof import('./api')>()),
  getRuns: async () => ({ runs: [{ threadId: 'a', status: 'running', mode: 'chat', startedAt: Date.now() - 1000 }] }),
  attachRun: (_id: string, _since: number, onEvent: (e: any) => void) => { stream.onEvent = onEvent; return { detach() {}, done: new Promise(() => {}) } },
}))
const toasts = vi.hoisted(() => ({ pushToast: vi.fn(), pushError: vi.fn() }))
vi.mock('../toast', async (orig) => ({ ...(await orig<typeof import('../toast')>()), ...toasts }))
// Every render of a chat's row, by chat: each row draws its icon once per render.
const rowRenders = vi.hoisted(() => new Map<string, number>())
vi.mock('./ThreadIcon', () => ({
  default: ({ t }: { t: ChatThread }) => { rowRenders.set(t.id, (rowRenders.get(t.id) || 0) + 1); return <span /> },
}))

// Every due label a task row draws: none may be drawn again for a word in a chat.
const dueCalls = vi.hoisted(() => ({ n: 0 }))
vi.mock('../work/groups', async (orig) => {
  const real = await orig<typeof import('../work/groups')>()
  return { ...real, dueLabel: (...a: Parameters<typeof real.dueLabel>) => { dueCalls.n++; return real.dueLabel(...a) } }
})

window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
globalThis.fetch = vi.fn(async () => new Response('{}', { status: 503 })) as any

const store = await import('./store')
const { ChatsNav } = await import('./ChatsNav')
const { default: RunningChats } = await import('./RunningChats')
const { setSidebarScope } = await import('./chatsScope')
const { getWork } = await import('../work/state')

const HOUR = 3_600_000
const now = Date.now()
const chat = (id: string, ago: number, extra: Partial<ChatThread> = {}): ChatThread => ({
  id, kind: 'regular', title: `Chat ${id}`, createdAt: now - 10 * HOUR, updatedAt: now - ago * HOUR, messageCount: 2,
  messages: [{ id: `${id}-u`, role: 'user', content: 'hi', createdAt: now - ago * HOUR }, { id: `${id}-a`, role: 'assistant', content: '', createdAt: now - ago * HOUR, status: id === 'a' ? 'streaming' : 'done' }],
  ...extra,
})

/** Five words into chat a, as the bridge streams them. */
function streamWords() {
  act(() => { for (const w of ['one ', 'two ', 'three ', 'four ', 'five ']) stream.onEvent!({ type: 'delta', text: w } satisfies Partial<StreamEvent>) })
}

beforeEach(async () => {
  const s = store.getState() as any
  s.threads = [chat('a', 1), chat('b', 2), chat('c', 3, { pinned: true }), chat('d', 4, { projectId: 'acme', taskId: 't1' }), chat('e', 5)]
  s.projects = [{ id: 'acme', name: 'Acme', instructions: '', createdAt: 0, updatedAt: 0 }]
  s.runs = {}
  s.handoffs = {}
  s.activeId = 'b'
  s.loaded = true
  setSidebarScope('all')
  const day = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
  const task = (ref: string, title: string, dueDate: string | null) => ({ ref, kind: 'local', title, dueDate, priority: 1, done: false, status: '', updatedAt: 0, folderId: null })
  ;(getWork() as any).tasks = [task('t1', 'Ship the fix', day(0)), task('t2', 'Write it up', day(3)), task('t3', 'Later thing', day(20)), task('t4', 'Someday', null)]
  ;(getWork() as any).loaded = true
  stream.onEvent = null
  await store.resumeRuns()
  expect(stream.onEvent).toBeTruthy()
  rowRenders.clear()
})
afterEach(() => { cleanup() })

describe('a word streamed into one chat', () => {
  it('redraws no other chat’s row, and no task’s, in the chats panel', () => {
    localStorage.setItem('totem.tasks.openDue', JSON.stringify(['soon', 'later', 'undated']))
    render(<ChatsNav onOpenChat={() => {}} />)
    for (const id of ['b', 'c', 'd', 'e']) expect(rowRenders.get(id), `chat ${id} drawn`).toBeGreaterThan(0)
    expect(dueCalls.n, 'task rows drawn').toBeGreaterThan(0)
    rowRenders.clear()
    dueCalls.n = 0
    streamWords()
    expect(dueCalls.n, 'task rows redrawn').toBe(0)
    expect(store.getState().threads[0].messages[1].content).toBe('one two three four five ')
    for (const id of ['b', 'c', 'd', 'e']) expect(rowRenders.get(id) || 0, `chat ${id} redrawn`).toBe(0)
  })

  it('redraws no task when the chat is one of its own', () => {
    store.getState().threads[0].taskId = 't2'
    localStorage.setItem('totem.tasks.openDue', JSON.stringify(['later', 'undated']))
    render(<ChatsNav onOpenChat={() => {}} />)
    rowRenders.clear()
    dueCalls.n = 0
    streamWords()
    expect(dueCalls.n, 'task rows redrawn').toBe(0)
    for (const id of ['b', 'c', 'd', 'e']) expect(rowRenders.get(id) || 0, `chat ${id} redrawn`).toBe(0)
  })

  it('leaves the running-chats panel alone', async () => {
    let commits = 0
    const { container } = render(<Profiler id="runs" onRender={() => { commits++ }}><RunningChats onOpenChat={() => {}} onShowPanel={() => {}} narrow={false} /></Profiler>)
    // A chat joins the panel after half a second.
    await act(() => new Promise((r) => setTimeout(r, 600)))
    expect(container.textContent).toContain('1 running')
    commits = 0
    streamWords()
    expect(commits).toBe(0)
  })
})
