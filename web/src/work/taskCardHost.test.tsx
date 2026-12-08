import React from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

// App mounts the task card's host once, for good. Subscribing to the task list keeps it
// polled every minute (work/state.ts), so the host reads it only while a card is open.

const board = vi.hoisted(() => ({ calls: 0, fail: false }))
vi.mock('../api', async (orig) => ({
  ...(await orig<typeof import('../api')>()),
  getTodoBoard: async () => { board.calls++; if (board.fail) throw new Error('offline'); return { todos: [], counts: {} } },
  getSheetFeed: async () => ({ configured: false, items: [] }),
}))
vi.mock('../toast', async (orig) => ({ ...(await orig<typeof import('../toast')>()), pushToast: vi.fn(), pushError: vi.fn() }))
window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia

const { default: TaskCardHost } = await import('./TaskCard')
const { openTaskCard, useTaskCard } = await import('./card')

afterEach(() => { cleanup() })

it('reads no tasks while no card is open, and reads them when one opens', async () => {
  let open: string | null = 'x'
  function Probe() { open = useTaskCard(); return null }
  render(<><TaskCardHost /><Probe /></>)
  await act(() => new Promise((r) => setTimeout(r, 20)))
  expect(board.calls).toBe(0)
  expect(open).toBe(null)
  act(() => openTaskCard('gone'))
  await act(() => new Promise((r) => setTimeout(r, 20)))
  expect(board.calls).toBeGreaterThan(0)
  // A task not on the list closes its card once the list has been read.
  expect(open).toBe(null)
})

it('keeps a card open when the read fails, since that says nothing about the task', async () => {
  board.fail = true
  let open: string | null = null
  function Probe() { open = useTaskCard(); return null }
  render(<><TaskCardHost /><Probe /></>)
  act(() => openTaskCard('maybe'))
  await act(() => new Promise((r) => setTimeout(r, 30)))
  expect(board.calls).toBeGreaterThan(1)
  expect(open).toBe('maybe')
  board.fail = false
})
