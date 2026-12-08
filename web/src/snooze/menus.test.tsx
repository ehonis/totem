// The snooze menus pick against the clock, not a stale minute tick, and a set time that has
// passed while a menu was open is refused aloud (T3's "1:00 PM has passed. Choose another time.").
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

const toast = vi.hoisted(() => ({ pushError: vi.fn() }))
vi.mock('../toast', async (original) => ({ ...(await original<typeof import('../toast')>()), pushError: toast.pushError }))
vi.mock('../api', async (original) => ({ ...(await original<typeof import('../api')>()), getTodoPreferences: vi.fn(async () => ({ preferences: { snoozePresets: null } })) }))

import { SnoozeMenu as TaskSnoozeMenu } from '../todos/TaskMenus'
import ChatSnoozeMenu from '../chat/SnoozeMenu'
import { setTaskSnoozePresets } from './settings'

// Wednesday 2 December 2026, local time.
const at = (h: number, m = 0, s = 0) => new Date(2026, 11, 2, h, m, s)
const TODO = { id: 't1', title: 'Order switches', dueDate: null, snoozedUntil: null }
const PASSED = expect.stringMatching(/has passed\. Choose another time\.$/)

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); toast.pushError.mockClear() })
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('task snooze menu', () => {
  const open = (now: Date, onSnooze = vi.fn()) => {
    render(<TaskSnoozeMenu anchor={document.body} todo={TODO} now={now} onClose={() => {}} onSnooze={onSnooze} onWake={() => {}} />)
    return onSnooze
  }

  it('opens on the clock, not on a page tick a minute old', () => {
    vi.setSystemTime(at(13, 0, 40))
    open(at(12, 59))
    expect(screen.queryByRole('menuitem', { name: /This afternoon/ })).toBeNull()
    expect(screen.getByRole('menuitem', { name: /This evening/ })).toBeVisible()
  })

  it('refuses a time that passed while it was open, and says so', () => {
    vi.setSystemTime(at(12))
    const onSnooze = open(at(12))
    vi.setSystemTime(at(13, 0, 30))
    fireEvent.click(screen.getByRole('menuitem', { name: /This afternoon/ }))
    expect(onSnooze).not.toHaveBeenCalled()
    expect(toast.pushError).toHaveBeenCalledWith(PASSED)
  })

  it('counts a duration from the pick', () => {
    // A list he edited: a duration among the times.
    setTaskSnoozePresets([{ kind: 'after', minutes: 60 }, { kind: 'at', day: 'tomorrow', time: '09:00' }])
    vi.setSystemTime(at(12))
    const onSnooze = open(at(12))
    vi.setSystemTime(at(12, 30))
    fireEvent.click(screen.getByRole('menuitem', { name: /In 1 hour/ }))
    expect(onSnooze).toHaveBeenCalledWith(at(13, 30))
    setTaskSnoozePresets(null)
  })
})

describe('chat snooze menu', () => {
  it('refuses a time that passed while it was open, and says so', () => {
    vi.setSystemTime(at(12, 58))
    const onSnooze = vi.fn()
    const onClose = vi.fn()
    render(<ChatSnoozeMenu onSnooze={onSnooze} onClose={onClose} />)
    vi.setSystemTime(at(13, 0, 10))
    fireEvent.click(screen.getByRole('menuitem', { name: /This afternoon/ }))
    expect(onSnooze).not.toHaveBeenCalled()
    expect(toast.pushError).toHaveBeenCalledWith(PASSED)
    expect(onClose).toHaveBeenCalled()
  })

  it('counts "In 1 hour" from the pick', () => {
    vi.setSystemTime(at(12, 58))
    const onSnooze = vi.fn()
    render(<ChatSnoozeMenu onSnooze={onSnooze} onClose={() => {}} />)
    vi.setSystemTime(at(13, 10))
    fireEvent.click(screen.getByRole('menuitem', { name: /In 1 hour/ }))
    expect(onSnooze).toHaveBeenCalledWith(at(14, 10).getTime())
  })
})
