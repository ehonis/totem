// What the Inbox says with nothing in it: that nothing waits, only when that is known. The
// approval cards themselves have their own tests, which this layout leaves as they were.
import React from 'react'
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useToasts } from './toast'
import InboxView from './components/InboxView'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
let inbox: () => Response | Promise<Response>
const show = () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url) === '/api/inbox' ? inbox() : json({}, 404))))
  return render(<InboxView onAuthError={() => {}} />)
}
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('an empty inbox says so in the middle of the page, with no count of nothing', async () => {
  inbox = () => json({ items: [] })
  const view = show()
  const heading = await screen.findByRole('heading', { name: 'Nothing is waiting on you' })
  expect(heading.parentElement!.className).toBe('inbox-empty')
  expect(view.container.textContent).not.toContain('0 waiting')
})

it('a failed read is no empty inbox, and can be tried again', async () => {
  inbox = () => json({ error: 'The inbox can’t be read.' }, 500)
  show()
  expect((await screen.findByRole('alert')).textContent).toContain('The inbox can’t be read.')
  expect(screen.queryByText('Nothing is waiting on you')).toBeNull()
  inbox = () => json({ items: [{ id: 'P1', kind: 'todo', title: 'Order seeds', meta: {}, digest: 'd' }] })
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(await screen.findByText('Order seeds')).toBeTruthy()
  expect(screen.getByText('1 waiting')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('says every refresh that fails over a list, though the words are the same', async () => {
  const item = { id: 'P1', kind: 'todo', title: 'Order seeds', meta: {}, digest: 'd' }
  inbox = () => json({ items: [item] })
  show()
  await screen.findByText('Order seeds')
  inbox = () => json({ error: 'The notes folder is gone.' }, 500)
  const toasts = renderHook(() => useToasts()).result
  const told = () => toasts.current.find((t) => t.text === 'The notes folder is gone.')?.count ?? 0
  const refresh = screen.getByRole('button', { name: 'Refresh inbox' })
  for (const times of [1, 2]) {
    fireEvent.click(refresh)
    await waitFor(() => expect(told()).toBe(times))
    expect(await screen.findByText('Order seeds')).toBeTruthy()
  }
  // Two at once are two.
  fireEvent.click(refresh)
  fireEvent.click(refresh)
  await waitFor(() => expect(told()).toBe(4))
})

it('says it is loading until it knows', () => {
  inbox = () => new Promise(() => {})
  show()
  expect(screen.getByRole('status').textContent).toBe('Loading your inbox…')
})
