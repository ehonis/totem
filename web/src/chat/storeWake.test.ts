import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// #383: waking the page (focus, the tab showing, the network back) refreshes the chat
// list, but Alt-Tab back and forth used to read it, and everything riding on the wake
// (projects, settings, snooze options), on every focus. A focus within WAKE_FRESH of the
// last full refresh now reads only the chat list and the runs, so a reply that ended on
// the phone still shows as soon as he looks; the network coming back always reads
// everything; the 30-second refresh waits while the page is hidden and showing it again
// reads at once, so the list is never older than before.

const api = vi.hoisted(() => ({ summaries: vi.fn(), projects: vi.fn(), runs: vi.fn() }))
vi.mock('../api', async (orig) => ({
  ...(await orig<typeof import('../api')>()),
  getThreadSummaries: api.summaries,
  getChatModels: () => Promise.resolve({ providers: [] }),
  api: () => Promise.reject(new Error('offline')),
}))
vi.mock('./api', async (orig) => ({
  ...(await orig<typeof import('./api')>()),
  getRuns: api.runs,
  listProjects: api.projects,
  getCapabilities: () => Promise.resolve(null),
}))

let visibility: DocumentVisibilityState = 'visible'
let finished = false
const summary = () => ({ id: 'x', kind: 'regular', title: 'X', createdAt: 1, updatedAt: finished ? 20 : 10, summary: true, messageCount: 2, messages: [], ...(finished ? { needsReply: true } : {}) })
const reads = () => api.summaries.mock.calls.length
const full = () => api.projects.mock.calls.length

beforeEach(() => {
  vi.useFakeTimers()
  visibility = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  api.summaries.mockReset()
  api.summaries.mockImplementation(() => Promise.resolve({ threads: [summary()] }))
  api.projects.mockReset()
  api.projects.mockImplementation(() => Promise.resolve({ projects: [] }))
  api.runs.mockReset()
  api.runs.mockImplementation(() => Promise.resolve({ runs: [] }))
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

// One store for the file: initChat listens on window for good, so a second module's
// store would answer the same events.
const store = await import('./store')
const focus = () => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')) }

describe('waking the page', () => {
  it('reads the list on every wake, everything else only when not fresh, and never leaves it older than 30 s', async () => {
    store.initChat(() => {})
    await vi.advanceTimersByTimeAsync(0)
    expect([reads(), full()]).toEqual([1, 1])
    // Alt-Tab back and forth: the list and the runs each time, nothing else.
    for (let i = 0; i < 3; i++) { focus(); await vi.advanceTimersByTimeAsync(1_000) }
    expect([reads(), full()]).toEqual([4, 1])
    expect(api.runs.mock.calls.length).toBeGreaterThanOrEqual(3)
    // Once the last full refresh is older than WAKE_FRESH, a focus reads everything.
    await vi.advanceTimersByTimeAsync(store.WAKE_FRESH)
    focus()
    await vi.advanceTimersByTimeAsync(400)
    expect([reads(), full()]).toEqual([5, 2])
    // The network coming back always reads everything.
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(400)
    expect([reads(), full()]).toEqual([6, 3])
    // Hidden, the 30-second refresh waits; showing the page reads at once.
    visibility = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(65_000)
    expect(reads()).toBe(6)
    visibility = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(400)
    expect([reads(), full()]).toEqual([7, 4])
    // Visible, it keeps its 30 seconds.
    await vi.advanceTimersByTimeAsync(30_000)
    expect(reads()).toBe(8)
  })

  it('a reply that ended elsewhere shows within a second of a focus inside WAKE_FRESH', async () => {
    // A full refresh, then the reply ends on the phone, then he comes back 5 s in.
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(400)
    const row = () => store.getState().threads.find((t) => t.id === 'x')
    expect(row()?.needsReply).toBeFalsy()
    await vi.advanceTimersByTimeAsync(2_000)
    finished = true
    await vi.advanceTimersByTimeAsync(3_000)
    const before = full()
    focus()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(row()?.needsReply).toBe(true)
    expect(full()).toBe(before)
  })
})
