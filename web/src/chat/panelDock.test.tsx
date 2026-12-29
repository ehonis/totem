// The foot of the chats panel (PanelDock.tsx, tasksnav/parts.tsx): the Tasks card, and
// Snoozed and Settled under it.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { WorkTask } from '../work/groups'
import type { ChatThread } from './types'

const state = vi.hoisted(() => ({
  updateTask: vi.fn(), completeTask: vi.fn(), reopenTask: vi.fn(), deleteTask: vi.fn(), snoozeTask: vi.fn(), setTaskFolder: vi.fn(),
  loadWork: vi.fn(), useWork: () => undefined, findTask: () => undefined, unlinkT3: vi.fn(), linkT3: vi.fn(), snoozeT3: vi.fn(),
}))
const card = vi.hoisted(() => ({ openTaskCard: vi.fn(), showInTasks: vi.fn() }))
vi.mock('../work/state', () => state)
vi.mock('../work/card', () => card)

import PanelDock from './PanelDock'
import type { TaskData } from '../tasksnav/parts'
import { taskSections } from '../tasksnav/lists'

const now = new Date('2026-12-07T15:00:00')
const task = (ref: string, dueDate: string | null): WorkTask => ({ ref, kind: 'local', title: `Task ${ref}`, dueDate, priority: 1, done: false, status: '', updatedAt: 0, folderId: null })
const tasks = [task('late', '2026-12-05'), task('above', '2026-12-05'), task('soon', '2026-12-09')]
const data = (over: Partial<TaskData> = {}) => ({
  now: now.getTime(), tasks, projects: [], live: () => false, loaded: true, error: null, draftTaskId: null,
  sections: taskSections(tasks, now), snoozed: [], work: new Map(), open: 3, ...over,
}) as unknown as TaskData
const chats = (kind: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${kind}${i}`, title: `${kind} ${i}`, messages: [] }) as unknown as ChatThread)

const pick = vi.fn()
const dock = (over: Partial<React.ComponentProps<typeof PanelDock>> = {}) => (
  <PanelDock d={data()} pick={pick} skip={new Set(['above'])} scope="all" snoozed={chats('snoozed', 2)} settled={chats('settled', 12)} snoozedMore={[]} activeId={null}
    row={() => (t) => <p key={t.id}>{t.title}</p>} {...over} />
)
const head = (name: RegExp) => screen.getByRole('button', { name })

beforeEach(() => localStorage.clear())
afterEach(() => { cleanup(); pick.mockClear(); card.openTaskCard.mockClear() })

describe('the Tasks card', () => {
  it('starts folded, leaves out the tasks drawn above, and remembers what he opened', () => {
    const { unmount } = render(dock())
    const region = screen.getByRole('region', { name: 'Tasks' })
    expect(within(region).getByText('1 due')).toBeTruthy()
    expect(head(/^Overdue\s*1$/).getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('Task late')).toBeNull()
    fireEvent.click(head(/^Overdue/))
    expect(screen.getByText('Task late')).toBeTruthy()
    expect(screen.queryByText('Task above')).toBeNull()
    unmount()
    render(dock())
    expect(screen.getByText('Task late')).toBeTruthy()
  })

  it('a click on a task opens the task; only New chat starts a chat', () => {
    render(dock())
    fireEvent.click(head(/^Next 7 days/))
    fireEvent.click(screen.getByText('Task soon'))
    expect(card.openTaskCard).toHaveBeenCalledWith('soon')
    expect(pick).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'New chat for “Task soon”' }))
    expect(pick).toHaveBeenCalledWith('soon')
  })

  it('still shows the task picked for the chat being written, in a folded day', () => {
    render(dock({ d: data({ draftTaskId: 'soon' }) }))
    expect(screen.getByText('Task soon')).toBeTruthy()
  })

  it('says so when there are none, or they could not be read, and draws nothing before that', () => {
    const none = { sections: [], open: 0 }
    const { rerender } = render(dock({ d: data({ ...none, loaded: false }) }))
    expect(screen.queryByRole('region', { name: 'Tasks' })).toBeNull()
    rerender(dock({ d: data(none) }))
    expect(screen.getByText('No open tasks.')).toBeTruthy()
    rerender(dock({ d: data({ ...none, error: 'offline' }) }))
    expect(screen.getByText(/Couldn’t load your tasks/)).toBeTruthy()
    // Every open task is above, with its chats: no empty card.
    rerender(dock({ skip: new Set(['late', 'above', 'soon']) }))
    expect(screen.queryByRole('region', { name: 'Tasks' })).toBeNull()
  })
})

describe('Snoozed and Settled', () => {
  it('open one at a time, fold the Tasks card meanwhile, and its header brings it back', () => {
    render(dock())
    fireEvent.click(head(/^Settled/))
    expect(screen.queryByRole('button', { name: /^Overdue/ })).toBeNull()
    expect(screen.getAllByText(/^settled /)).toHaveLength(10)
    fireEvent.click(head(/^Show 2 more/))
    expect(screen.getAllByText(/^settled /)).toHaveLength(12)
    fireEvent.click(head(/^Snoozed/))
    expect(screen.queryByText(/^settled /)).toBeNull()
    expect(screen.getAllByText(/^snoozed /)).toHaveLength(2)
    fireEvent.click(screen.getByRole('heading', { name: 'Tasks' }))
    expect(head(/^Overdue/)).toBeTruthy()
    expect(screen.queryByText(/^snoozed /)).toBeNull()
  })

  it('keep the open chat in sight while folded, and are left out while empty', () => {
    render(dock({ activeId: 'settled3', snoozed: [] }))
    expect(screen.getByText('settled 3')).toBeTruthy()
    expect(screen.getAllByText(/^settled /)).toHaveLength(1)
    expect(screen.queryByRole('button', { name: /^Snoozed/ })).toBeNull()
  })

  it('give the Tasks card back when the open one empties', () => {
    const { rerender } = render(dock())
    fireEvent.click(head(/^Snoozed/))
    rerender(dock({ snoozed: [] }))
    expect(head(/^Overdue/)).toBeTruthy()
    // The next chat he snoozes must not open the shelf by itself.
    rerender(dock())
    expect(head(/^Snoozed/).getAttribute('aria-expanded')).toBe('false')
    expect(head(/^Overdue/)).toBeTruthy()
  })
})
