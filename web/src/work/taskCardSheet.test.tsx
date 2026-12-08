import React from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

// An open card closes only after a read that covered its task (#390's second review): a
// sheet row's card needs the sheet read, not only the board; and a card whose first read
// failed settles on the next good one. Only a fresh sheet read or "not set up" proves a row
// gone (#390's third review): a failed read, or the bridge's stale answer with no last good
// list, keeps the rows already held.

const feed = vi.hoisted(() => ({ boardFail: false, sheetFail: false, stale: false, configured: true, rows: ['sheet:1:20:12345678'], calls: 0 }))
vi.mock('../api', async (orig) => ({
  ...(await orig<typeof import('../api')>()),
  getTodoBoard: async () => { feed.calls++; if (feed.boardFail) throw new Error('offline'); return { todos: [], counts: {} } },
  getSheetFeed: async () => {
    if (feed.sheetFail) throw new Error('offline')
    if (!feed.configured) return { configured: false, items: [] }
    // What the bridge answers when the sheet cannot be read and it holds no last good read.
    if (feed.stale) return { configured: true, stale: true, fetchedAt: null, error: 'unavailable', items: [] }
    return { configured: true, title: 'Action items', items: feed.rows.map((id) => ({ id, title: `Row ${id}`, status: '', dueDate: null, url: 'https://example.com' })) }
  },
}))
vi.mock('../toast', async (orig) => ({ ...(await orig<typeof import('../toast')>()), pushToast: vi.fn(), pushError: vi.fn() }))
window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia

const { default: TaskCardHost } = await import('./TaskCard')
const { openTaskCard, useTaskCard, closeTaskCard } = await import('./card')
const { loadWork } = await import('./state')

afterEach(() => { act(() => closeTaskCard()); cleanup(); feed.boardFail = false; feed.sheetFail = false; feed.stale = false; feed.configured = true; vi.useRealTimers() })

function Host() {
  const probe = { open: null as string | null }
  function Probe() { probe.open = useTaskCard(); return null }
  render(<><TaskCardHost /><Probe /></>)
  return probe
}

it("keeps a sheet row's card open when only the board could be read", async () => {
  await act(async () => { await loadWork() })
  const probe = Host()
  feed.sheetFail = true
  act(() => openTaskCard('sheet:1:20:12345678'))
  await act(() => new Promise((r) => setTimeout(r, 400)))
  expect(probe.open).toBe('sheet:1:20:12345678')
})

it("closes a sheet row's card once the sheet is read without the row", async () => {
  const probe = Host()
  feed.rows = []
  act(() => openTaskCard('sheet:1:20:gone0000'))
  await act(() => new Promise((r) => setTimeout(r, 100)))
  expect(probe.open).toBe(null)
  feed.rows = ['sheet:1:20:12345678']
})

it('settles a card whose first read failed on the next read that works', async () => {
  const probe = Host()
  feed.boardFail = true
  act(() => openTaskCard('t-missing'))
  await act(() => new Promise((r) => setTimeout(r, 50)))
  expect(probe.open).toBe('t-missing')
  feed.boardFail = false
  await act(() => new Promise((r) => setTimeout(r, 400)))
  expect(probe.open).toBe(null)
})

it("closes a sheet row's card when the feed says no sheet is set up", async () => {
  const probe = Host()
  feed.configured = false
  act(() => openTaskCard('sheet:1:20:12345678'))
  await act(() => new Promise((r) => setTimeout(r, 100)))
  expect(probe.open).toBe(null)
})

it('settles a card whose reads keep failing once the rereads run out, rather than stay open unseen', async () => {
  vi.useFakeTimers()
  const probe = Host()
  feed.sheetFail = true
  act(() => openTaskCard('sheet:1:20:nothere0'))
  await act(() => vi.advanceTimersByTimeAsync(30_000))
  expect(probe.open).toBe('sheet:1:20:nothere0')
  await act(() => vi.advanceTimersByTimeAsync(60_000))
  expect(probe.open).toBe(null)
})

it("keeps a sheet row's card open when the bridge answers the sheet stale and empty", async () => {
  await act(async () => { await loadWork() })
  const probe = Host()
  feed.stale = true
  act(() => openTaskCard('sheet:1:20:12345678'))
  await act(() => new Promise((r) => setTimeout(r, 400)))
  expect(probe.open).toBe('sheet:1:20:12345678')
  expect(screen.getByRole('dialog', { name: 'Task: Row sheet:1:20:12345678' })).toBeTruthy()
})

it("keeps a shown sheet row's card open when a later read of the sheet fails", async () => {
  const probe = Host()
  act(() => openTaskCard('sheet:1:20:12345678'))
  await act(() => new Promise((r) => setTimeout(r, 100)))
  expect(screen.getByRole('dialog', { name: 'Task: Row sheet:1:20:12345678' })).toBeTruthy()
  feed.sheetFail = true
  await act(async () => { await loadWork() })
  feed.sheetFail = false
  feed.stale = true
  await act(async () => { await loadWork() })
  expect(probe.open).toBe('sheet:1:20:12345678')
  expect(screen.getByRole('dialog', { name: 'Task: Row sheet:1:20:12345678' })).toBeTruthy()
})
