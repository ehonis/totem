// #383 council r5 (Opus): a sync that finds more than six changed chats with loaded windows reads
// six (the open chat always) and puts the rest back to the bridge's summary, as main does, so
// every one shows what the bridge says now: its order and what waits on the owner.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ChatMessage, ChatThread } from './types'
import { attentionOf } from './attention'

const api = vi.hoisted(() => ({ summaries: vi.fn(), page: vi.fn() }))
vi.mock('../api', async (orig) => ({
  ...(await orig<typeof import('../api')>()),
  getThreadSummaries: api.summaries,
  getThreadPage: api.page,
}))
vi.mock('./api', async (orig) => ({
  ...(await orig<typeof import('./api')>()),
  getRuns: () => Promise.resolve({ runs: [] }),
}))

const store = await import('./store')

const m = (id: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({ id, role: id.startsWith('u') ? 'user' : 'assistant', content: `text ${id}`, createdAt: 1, ...extra })
const ask = m('a2', { parts: [{ type: 'questions', id: 'q', status: 'pending', questions: [{ id: 'q1', question: 'Which?' }] } as any] })
const oldMsgs = [m('u1'), m('a1')]
const newMsgs = [m('u1'), m('a1'), m('u2'), ask]
const page = (id: string, messages: ChatMessage[], updatedAt: number) =>
  ({ id, kind: 'regular', title: `Chat ${id}`, createdAt: 1, updatedAt, messageCount: messages.length, messages, history: { hasMore: false, before: null } })
const fresh = <T>(x: T): T => JSON.parse(JSON.stringify(x))
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)) }

beforeEach(() => {
  const s = store.getState() as any
  s.threads = []; s.runs = {}; s.loads = {}; s.browser = {}; s.handoffs = {}; s.activeId = null
  localStorage.clear()
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => setTimeout(() => f(0), 0) as unknown as number)
  vi.stubGlobal('cancelAnimationFrame', (h: number) => clearTimeout(h))
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('the seventh and later changed chats show what the bridge says now (order, attention)', async () => {
  const ids = Array.from({ length: 10 }, (_, i) => `c${i}`)
  api.page.mockImplementation((id: string) => Promise.resolve(fresh(page(id, oldMsgs, 10))))
  for (const id of ids) await store.openThread(id)
  ;(store.getState() as any).activeId = 'c9'
  await settle()
  // Overnight (the window hidden, so no sync ran), c0..c8 each got a turn that asks him something.
  const changed = ids.slice(0, 9)
  api.page.mockImplementation((id: string) => Promise.resolve(fresh(page(id, changed.includes(id) ? newMsgs : oldMsgs, changed.includes(id) ? 20 : 10))))
  api.summaries.mockResolvedValueOnce({ threads: ids.map((id) => changed.includes(id)
    ? { ...fresh(page(id, newMsgs.slice(-2), 20)), messageCount: 4, summary: true }
    : { ...fresh(page(id, oldMsgs, 10)), summary: true }) })
  await store.syncThreads()
  await settle()
  const rows = changed.map((id) => {
    const t = store.getState().threads.find((x) => x.id === id)! as ChatThread
    return { id, updatedAt: t.updatedAt, attention: attentionOf(t)?.kind ?? null, summary: !!t.summary }
  })
  for (const r of rows) {
    expect(r.attention, `${r.id} shows its pending question`).toBe('questions')
    expect(r.updatedAt, `${r.id} sorts as the bridge says`).toBe(20)
  }
})
