import React from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { dayEditors, getHabits } from '../api'
import { DayModal, type DayModalProps } from '../components/HabitsView'

afterEach(() => {
  cleanup()
  dayEditors.reset()
  vi.unstubAllGlobals()
})

const habit: DayModalProps['habit'] = {
  id: 'spanish', name: 'Spanish', description: '', color: '#40c463', cadence: 'daily',
  target: 1, createdAt: '2024-01-01', archived: false,
  metric: {
    label: 'Practice', unit: 'min', min: null, max: null, goal: null, decimals: 0,
    direction: 'higher', chart: 'line', source: 'manual', pinned: false, parts: [],
  },
}

const date = '2024-02-29'
const entry = { count: 2, value: 22 }
const snapshot = (count: number) => ({ today: date, dayEdits: 1, entries: { [date]: { spanish: { count, value: 27, note: 'later' } } } })
const save = () => userEvent.click(screen.getByRole('button', { name: 'Save day' }))

it.each([1, -1])('retries the original step (%i) mounted or reopened on a stale parent', async delta => {
  const sent: any[] = []
  const data = snapshot(2 + delta)
  vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
    if (init.method === 'POST') {
      sent.push(JSON.parse(init.body))
      if (sent.length < 3) throw new Error('Response lost')
    }
    return Response.json(data)
  }))
  // The Habits page reads the year before any sheet opens; that read says the bridge keeps receipts.
  await getHabits()
  const onData = vi.fn()
  const props = { habit, date, entry, onClose: vi.fn(), onData, onAuthError: vi.fn() }
  const view = render(<DayModal {...props} />)
  await userEvent.click(screen.getByRole('button', { name: delta > 0 ? 'One more' : 'One less' }))
  await save()
  await waitFor(() => expect(onData).toHaveBeenCalledWith(data))
  view.rerender(<DayModal {...props} entry={data.entries[date].spanish} />)
  await save()
  view.unmount()
  const reopened = render(<DayModal {...props} />)
  await save()
  expect(sent[0]).toEqual({ id: habit.id, date, habitCreatedAt: habit.createdAt, editId: expect.any(String), delta })
  expect(sent).toEqual([sent[0], sent[0], sent[0]])
  reopened.unmount()

  render(<DayModal {...props} />)
  await userEvent.click(screen.getByRole('button', { name: 'One more' }))
  await save()
  expect(sent[3].editId).not.toBe(sent[0].editId)
  expect(sent[3].delta).toBe(1)
})
