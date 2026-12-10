// A T3 Code thread in the chats panel (T3ThreadItem.tsx): drawn as a chat, opened in T3 Code.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { T3Row } from '../tasksnav/lists'
import type { TodoT3Thread } from '../todos/types'
import type { WorkTask } from './groups'

const state = vi.hoisted(() => ({ unlinkT3: vi.fn(async () => true), linkT3: vi.fn(async () => ({ ok: true })), snoozeT3: vi.fn(async () => ({ ok: true })) }))
vi.mock('./state', () => state)
vi.mock('./TaskBadge', () => ({ default: ({ taskRef }: { taskRef: string }) => <span data-testid="badge">{taskRef}</span> }))

import T3ThreadItem from './T3ThreadItem'

const ENV = '0f3c9a52-7d1e-4b6a-9c2d-5e8f1a2b3c4d'
const THREAD = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d'
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131 Safari/537.36'
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'

const thread: TodoT3Thread = {
  id: 'l1', environmentId: ENV, threadId: THREAD, title: 'Fix the login page',
  appUrl: `t3code://threads/${ENV}/${THREAD}`, webUrl: `https://app.t3.codes/threads/${ENV}/${THREAD}`, linkedAt: '2026-11-30T12:00:00.000Z',
}
const task = { ref: 'task-1', kind: 'local', title: 'Ship login', dueDate: null, priority: 1, done: false, status: '', updatedAt: 0, folderId: 'p' } as WorkTask
const row: T3Row = { key: 't3:task-1:l1', task, thread, at: Date.parse(thread.linkedAt) }

afterEach(() => { cleanup(); vi.restoreAllMocks(); state.unlinkT3.mockClear(); state.linkT3.mockClear(); state.snoozeT3.mockClear() })

describe('T3ThreadItem', () => {
  it('is a card like a chat’s, whose click goes to T3 Code’s app on a computer', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(MAC)
    render(<T3ThreadItem row={row} card place={{ project: { id: 'p', name: 'Acme' } as any, label: 'Acme' }} />)
    const link = screen.getByRole('link', { name: /Fix the login page, T3 Code thread, Acme/ })
    expect(link.getAttribute('href')).toBe(thread.appUrl)
    expect(link.textContent).toContain('Acme')
    expect(link.textContent).toContain('T3 Code')
    expect(screen.getByTestId('badge').textContent).toBe('task-1')
  })

  it('opens the universal link in a new tab on a phone', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE)
    render(<T3ThreadItem row={row} />)
    const link = screen.getByRole('link', { name: /Fix the login page/ })
    expect(link.getAttribute('href')).toBe(thread.webUrl)
    expect(link.getAttribute('target')).toBe('_blank')
    expect(screen.queryByRole('button', { name: /on the web/ })).toBeNull()
  })

  it('unlinks from its task from its "…" menu, there on a phone as on a chat\u2019s card', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE)
    render(<T3ThreadItem row={row} card />)
    expect(screen.getByRole('link').textContent).toContain('Home')
    fireEvent.click(screen.getByRole('button', { name: 'Options for Fix the login page' }))
    expect(screen.getByRole('menuitem', { name: /Copy link/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: /Unlink from “Ship login”/ }))
    await waitFor(() => expect(state.unlinkT3).toHaveBeenCalledWith('task-1', 'l1'))
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('snoozes from its "…" menu, here and in T3 Code', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(MAC)
    render(<T3ThreadItem row={row} card />)
    fireEvent.click(screen.getByRole('button', { name: 'Options for Fix the login page' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Snooze…/ }))
    const menu = screen.getByRole('menu', { name: 'Snooze Fix the login page' })
    fireEvent.click(menu.querySelector('[role="menuitem"]')!)
    await waitFor(() => expect(state.snoozeT3).toHaveBeenCalledWith('task-1', 'l1', expect.any(Date)))
  })
})
