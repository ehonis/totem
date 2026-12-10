import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { WorkTask } from '../work/groups'
import type { Todo } from '../todos/types'

const state = vi.hoisted(() => ({
  updateTask: vi.fn(async () => null), completeTask: vi.fn(async () => {}), reopenTask: vi.fn(async () => {}),
  deleteTask: vi.fn(async () => {}), snoozeTask: vi.fn(async () => {}), setTaskFolder: vi.fn(async () => {}),
  loadWork: vi.fn(async () => {}), useWork: () => undefined,
}))
const card = vi.hoisted(() => ({ openTaskCard: vi.fn(), showInTasks: vi.fn() }))
vi.mock('../work/state', () => state)
vi.mock('../work/card', () => card)

import { TaskLine, type TaskData } from './parts'
import { getState } from '../chat/store'

const todo = {
  id: 't1', title: 'Book hotel for the cruise', status: 'todo', priority: 1, dueDate: null, dueWhen: null,
  recurrence: null, description: '', folderId: null,
} as unknown as Todo
const task: WorkTask = { ref: 't1', kind: 'local', title: todo.title, dueDate: null, priority: 1, done: false, status: '', updatedAt: 0, folderId: null, todo }
const sheetRow: WorkTask = { ref: 'sheet:1:2:abcd1234', kind: 'sheet', title: 'Reply to the vendor', dueDate: null, priority: 1, done: false, status: 'Open', url: 'https://example.com/sheet', updatedAt: 0, folderId: null }

const d = {
  now: Date.parse('2026-12-07T15:00:00'), tasks: [task, sheetRow], projects: [], live: () => false, loaded: true, error: null,
  draftTaskId: null, sections: [], snoozed: [], byTask: new Map(), open: 2,
} as unknown as TaskData

afterEach(() => { cleanup(); for (const fn of [...Object.values(state), ...Object.values(card)]) (fn as any).mockClear?.() })

const rightClick = (name: string) => fireEvent.contextMenu(screen.getByText(name), { clientX: 120, clientY: 200 })

describe('a task row’s right-click menu', () => {
  it('opens at the pointer with the task’s settings, and edits one in a flyout of the same menu', async () => {
    const pick = vi.fn()
    render(<TaskLine task={task} d={d} pick={pick} compact />)
    rightClick('Book hotel for the cruise')
    const menu = screen.getByRole('menu', { name: 'Task: Book hotel for the cruise' })
    expect(menu.style.left).toBe('120px')
    for (const label of ['Open task', 'Rename', 'New chat', 'Due date', 'Priority', 'Repeat', 'Move to', 'Mark done', 'Open in Tasks', 'Delete']) {
      expect(screen.getByRole('menuitem', { name: new RegExp(`^${label}`) })).toBeTruthy()
    }
    // A task is not snoozed: its due date says when (a sheet row keeps Snooze).
    expect(screen.queryByRole('menuitem', { name: /^Snooze/ })).toBeNull()
    const item = screen.getByRole('menuitem', { name: /^Priority/ })
    expect(item.getAttribute('aria-haspopup')).toBe('menu')
    fireEvent.click(item)
    const flyout = screen.getByRole('menu', { name: 'Priority for Book hotel for the cruise' })
    // Beside the main menu, inside it, with the main menu still open.
    expect(menu.contains(flyout)).toBe(true)
    expect(item.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(screen.getByRole('menuitemradio', { name: /^P1/ }))
    await waitFor(() => expect(state.updateTask).toHaveBeenCalledWith('t1', { priority: 4 }))
    expect(screen.queryByRole('menu')).toBeNull()
    expect(pick).not.toHaveBeenCalled()
  })

  it('renames in place: Enter saves, Esc puts it back', () => {
    render(<TaskLine task={task} d={d} pick={vi.fn()} compact />)
    rightClick('Book hotel for the cruise')
    fireEvent.click(screen.getByRole('menuitem', { name: /^Rename/ }))
    const field = screen.getByRole('textbox', { name: 'Rename “Book hotel for the cruise”' }) as HTMLInputElement
    fireEvent.change(field, { target: { value: 'Book the cruise hotel' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    fireEvent.blur(field)
    expect(state.updateTask).toHaveBeenCalledWith('t1', { title: 'Book the cruise hotel' })

    state.updateTask.mockClear()
    rightClick('Book hotel for the cruise')
    fireEvent.click(screen.getByRole('menuitem', { name: /^Rename/ }))
    const again = screen.getByRole('textbox') as HTMLInputElement
    fireEvent.change(again, { target: { value: 'Something else' } })
    fireEvent.keyDown(again, { key: 'Escape' })
    fireEvent.blur(again)
    expect(state.updateTask).not.toHaveBeenCalled()
    expect(screen.getByText('Book hotel for the cruise')).toBeTruthy()
  })

  it('does the one-click actions: done, delete, open the card, a new chat', () => {
    const pick = vi.fn()
    render(<TaskLine task={task} d={d} pick={pick} compact />)
    const choose = (label: RegExp) => { rightClick('Book hotel for the cruise'); fireEvent.click(screen.getByRole('menuitem', { name: label })) }
    choose(/^Mark done/)
    expect(state.completeTask).toHaveBeenCalledWith('t1')
    choose(/^Delete/)
    expect(state.deleteTask).toHaveBeenCalledWith('t1')
    choose(/^Open task/)
    expect(card.openTaskCard).toHaveBeenCalledWith('t1')
    choose(/^New chat/)
    expect(pick).toHaveBeenCalledWith('t1')
  })

  it('goes back from a flyout with Esc or ←, then closes and gives focus back to the row', () => {
    render(<TaskLine task={task} d={d} pick={vi.fn()} compact />)
    const main = screen.getByRole('button', { name: /^Book hotel for the cruise/ })
    main.focus()
    rightClick('Book hotel for the cruise')
    fireEvent.contextMenu(screen.getByRole('menuitem', { name: /^Priority/ }), { clientX: 300, clientY: 400 })
    expect(screen.getByRole('menu').style.left).toBe('120px')

    // → on the item opens the flyout with focus in it.
    const item = screen.getByRole('menuitem', { name: /^Due date/ })
    item.focus()
    fireEvent.keyDown(item, { key: 'ArrowRight' })
    const due = screen.getByRole('menu', { name: /^Due date for/ })
    expect(due.contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' })
    expect(screen.queryByRole('menu', { name: /^Due date for/ })).toBeNull()
    expect(document.activeElement).toBe(item)

    fireEvent.click(screen.getByRole('menuitem', { name: /^Priority/ }))
    fireEvent.keyDown(screen.getByRole('menu', { name: /^Priority for/ }), { key: 'Escape' })
    expect(screen.queryByRole('menu', { name: /^Priority for/ })).toBeNull()
    expect(screen.getByRole('menu', { name: /^Task:/ })).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('menu', { name: /^Task:/ }), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(main)
  })

  it('follows the pointer: resting on an item flies its menu out, resting on a plain one folds it', async () => {
    render(<TaskLine task={task} d={d} pick={vi.fn()} compact />)
    rightClick('Book hotel for the cruise')
    fireEvent.pointerEnter(screen.getByRole('menuitem', { name: /^Repeat/ }))
    await waitFor(() => expect(screen.getByRole('menu', { name: /^Repeat Book/ })).toBeTruthy())
    expect(document.activeElement?.closest('[aria-label^="Repeat Book"]')).toBeNull()
    fireEvent.pointerEnter(screen.getByRole('menuitem', { name: /^Mark done/ }))
    await waitFor(() => expect(screen.queryByRole('menu', { name: /^Repeat Book/ })).toBeNull())
    expect(screen.getByRole('menu', { name: /^Task:/ })).toBeTruthy()
  })

  it('moves the task to a folder from the Move to flyout', () => {
    const before = getState().projects
    ;(getState() as any).projects = [
      { id: 'p1', name: 'Travel', icon: null, parentId: null },
      { id: 'p2', name: 'Cruise', icon: null, parentId: 'p1' },
    ]
    try {
      render(<TaskLine task={task} d={d} pick={vi.fn()} compact />)
      rightClick('Book hotel for the cruise')
      fireEvent.click(screen.getByRole('menuitem', { name: /^Move to/ }))
      const flyout = screen.getByRole('menu', { name: 'File “Book hotel for the cruise”' })
      const rows = Array.from(flyout.querySelectorAll('[role="menuitemradio"]')).map((el) => el.textContent)
      expect(rows).toEqual(['Personal', 'Travel', 'Cruise'])
      expect(screen.getByRole('menuitemradio', { name: /^Personal/ }).getAttribute('aria-checked')).toBe('true')
      fireEvent.click(screen.getByRole('menuitemradio', { name: /^Cruise/ }))
      expect(state.setTaskFolder).toHaveBeenCalledWith('t1', 'p2')
      expect(screen.queryByRole('menu')).toBeNull()
    } finally {
      ;(getState() as any).projects = before
    }
  })

  it('offers a sheet row only what Totem can change: no rename, due, priority, repeat or delete', () => {
    render(<TaskLine task={sheetRow} d={d} pick={vi.fn()} compact />)
    rightClick('Reply to the vendor')
    const labels = screen.getAllByRole('menuitem').map((el) => el.textContent)
    expect(labels.some((l) => l?.startsWith('Done for me'))).toBe(true)
    expect(labels.some((l) => l?.startsWith('Open in the sheet'))).toBe(true)
    expect(labels.some((l) => l?.startsWith('Move to'))).toBe(true)
    for (const gone of ['Rename', 'Due date', 'Priority', 'Repeat', 'Open in Tasks', 'Delete']) expect(labels.some((l) => l?.startsWith(gone))).toBe(false)
  })
})
