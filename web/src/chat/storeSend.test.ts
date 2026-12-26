import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { StreamEvent } from './types'

// The chat store's side of drafts: a send says when the bridge refused it (so
// its draft comes back), and never for a message that never got there or that
// the bridge had started. And the chat list cached in the browser comes back on load.

type Scenario = (onEvent: (e: StreamEvent) => void, onError: (e: Error & { status?: number }) => void) => void
let scenario: Scenario = () => {}
vi.mock('./api', async (orig) => ({
  ...(await orig<typeof import('./api')>()),
  // The bridge stays out of reach for the retry's check of the list.
  getThreadSummaries: () => Promise.reject(new Error('offline')),
  sendChat: (_args: unknown, onEvent: (e: StreamEvent) => void, onError: (e: Error) => void) => {
    // As a real stream, it answers after the call returns.
    const done = Promise.resolve().then(() => scenario(onEvent, onError))
    return { detach() {}, done }
  },
}))

const settle = () => new Promise((r) => setTimeout(r, 0))

async function freshStore() {
  vi.resetModules()
  return import('./store')
}

beforeEach(() => { localStorage.clear(); scenario = () => {} })

describe('a send the bridge refused', () => {
  const refuse: Scenario = (_e, onError) => onError(Object.assign(new Error('busy'), { status: 400 }))

  it('calls onRefused', async () => {
    const store = await freshStore()
    scenario = refuse
    const onRefused = vi.fn()
    store.send({ text: 'hello', onRefused })
    await settle()
    expect(onRefused).toHaveBeenCalledTimes(1)
  })

  it('does not for one that never reached the bridge: that stays as "Not sent"', async () => {
    const store = await freshStore()
    scenario = (_e, onError) => onError(new Error('Failed to fetch'))
    const onRefused = vi.fn()
    const id = store.send({ text: 'on a plane', onRefused })
    await settle()
    expect(onRefused).not.toHaveBeenCalled()
    expect(store.hasUnsent(id)).toBe(true)
  })

  it('does not once the bridge has started the turn', async () => {
    const store = await freshStore()
    scenario = (onEvent, onError) => {
      onEvent({ type: 'start', threadId: 't', seq: 1, provider: 'p', userMessage: { id: 'u', role: 'user', content: 'x', createdAt: 1 }, assistantMessage: { id: 'a', role: 'assistant', content: '', createdAt: 1 } } as StreamEvent)
      onError(Object.assign(new Error('gone'), { status: 404 }))
    }
    const onRefused = vi.fn()
    store.send({ text: 'hello', onRefused })
    await settle()
    expect(onRefused).not.toHaveBeenCalled()
  })
})

describe('a retried "Not sent" message', () => {
  it('calls the retry’s onRefused when the bridge then refuses it', async () => {
    const store = await freshStore()
    scenario = (_e, onError) => onError(new Error('Failed to fetch'))
    const id = store.send({ text: 'on a plane' })
    await settle()
    scenario = (_e, onError) => onError(Object.assign(new Error('busy'), { status: 400 }))
    const onRefused = vi.fn()
    await store.retryUnsent(id, onRefused)
    await settle()
    expect(onRefused).toHaveBeenCalledTimes(1)
  })
})

describe('the cached chat list', () => {
  it('comes back on load', async () => {
    const at = Date.now()
    // An earlier test's store may still be about to save its own list over this one: closing
    // the page makes it do that now.
    window.dispatchEvent(new Event('pagehide'))
    localStorage.setItem('chat_threads_v3', JSON.stringify({ v: 3, opened: ['c1'], threads: [{ id: 'c1', kind: 'regular', title: 'Cached chat', messages: [], messageCount: 0, createdAt: at, updatedAt: at }] }))
    const store = await freshStore()
    expect(store.getState().threads.map((t) => t.id)).toEqual(['c1'])
  })
})

// #380: a `$snooze` first message is out of sight once sent, so it may only be snoozed
// once the bridge has it, and only then does the chat view say "Sent … Back …".
describe('a `$snooze` first message', () => {
  const start = (onEvent: (e: StreamEvent) => void) => onEvent({ type: 'start', threadId: 't', seq: 1, provider: 'p', userMessage: { id: 'u', role: 'user', content: 'x', createdAt: 1 }, assistantMessage: { id: 'a', role: 'assistant', content: '', createdAt: 1 } } as StreamEvent)

  it('is snoozed at once, and says so only when the bridge starts it', async () => {
    const store = await freshStore()
    let begin: () => void = () => {}
    scenario = (onEvent) => { begin = () => start(onEvent) }
    const onStarted = vi.fn()
    const until = Date.now() + 86_400_000
    const id = store.send({ text: 'pay the invoice', snoozeUntil: until, onStarted })
    await settle()
    const t = store.getState().threads.find((x) => x.id === id)!
    expect([t.snoozedUntil, t.snoozeHeld]).toEqual([until, true])
    expect(onStarted).not.toHaveBeenCalled()
    begin()
    expect(onStarted).toHaveBeenCalledTimes(1)
  })

  it('that the bridge refuses (a 400, a 409, the approval gate) is not snoozed either, so its error shows', async () => {
    for (const err of [Object.assign(new Error('Bad input'), { status: 400 }), Object.assign(new Error('Busy'), { status: 409 }), Object.assign(new Error('Needs the code'), { status: 403, code: 'APPROVAL_REQUIRED' })]) {
      const store = await freshStore()
      scenario = (_e, onError) => onError(err)
      const onStarted = vi.fn()
      const id = store.send({ text: 'pay the invoice', snoozeUntil: Date.now() + 86_400_000, onStarted })
      await settle()
      const t = store.getState().threads.find((x) => x.id === id)!
      expect([t.snoozedUntil, t.snoozeHeld]).toEqual([undefined, undefined])
      expect(t.messages.find((m) => m.role === 'assistant')?.status).toBe('error')
      expect(onStarted).not.toHaveBeenCalled()
    }
  })

  it('that never reaches the bridge is Not sent, not snoozed, and a retry sends a plain message', async () => {
    const store = await freshStore()
    scenario = (_e, onError) => onError(new Error('Failed to fetch'))
    const onStarted = vi.fn()
    const id = store.send({ text: 'pay the invoice', snoozeUntil: Date.now() + 86_400_000, onStarted })
    await settle()
    const t = store.getState().threads.find((x) => x.id === id)!
    expect([t.snoozedUntil, t.snoozeHeld]).toEqual([undefined, undefined])
    expect(t.messages.find((m) => m.role === 'user')?.unsent).toBe(true)
    expect(onStarted).not.toHaveBeenCalled()
    const box = JSON.parse(localStorage.getItem('chat_outbox_v1') || localStorage.getItem(Object.keys(localStorage).find((k) => /outbox/i.test(k)) || '') || '{}')[id]
    expect(box.args.snoozeUntil).toBeUndefined()
    expect(box.thread.snoozedUntil).toBeUndefined()
  })
})
