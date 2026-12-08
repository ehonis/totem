// Settings → Snooze options on the web: a time saves once, when the field is left (the browser's
// time input changes once per segment typed), and a value put back or changed says why.
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { SnoozePresetsRow } from '../components/settings/SnoozePresetsRow'
import { SNOOZE_TIME_HINT, type SnoozePresetSetting } from './presets'

afterEach(cleanup)

const LIST: SnoozePresetSetting[] = [{ kind: 'at', day: 'tomorrow', time: '09:00' }, { kind: 'at', inDays: 3, time: '09:00' }]
const mount = () => {
  const onSave = vi.fn(async (_next: SnoozePresetSetting[] | null) => {})
  render(<SnoozePresetsRow id="task-snooze-options" list="task" saved={LIST} onSave={onSave} description="" />)
  return onSave
}

describe('snooze options editor', () => {
  it('saves a time once, when the field is left, not on every segment typed', () => {
    const onSave = mount()
    const time = screen.getAllByLabelText('Time')[0]
    fireEvent.change(time, { target: { value: '01:00' } })
    fireEvent.change(time, { target: { value: '10:00' } })
    fireEvent.change(time, { target: { value: '10:30' } })
    expect(onSave).not.toHaveBeenCalled()
    fireEvent.blur(time)
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave.mock.calls[0][0]).toContainEqual({ kind: 'at', day: 'tomorrow', time: '10:30' })
  })

  it('saves on Enter too', () => {
    const onSave = mount()
    const time = screen.getAllByLabelText('Time')[0]
    fireEvent.change(time, { target: { value: '08:15' } })
    fireEvent.keyDown(time, { key: 'Enter' })
    expect(onSave).toHaveBeenCalledTimes(1)
  })

  it('puts back a half-typed time and says how to write one', () => {
    const onSave = mount()
    const time = screen.getAllByLabelText('Time')[0] as HTMLInputElement
    fireEvent.change(time, { target: { value: '' } })
    fireEvent.blur(time)
    expect(onSave).not.toHaveBeenCalled()
    expect(time.value).toBe('09:00')
    expect(screen.getByText(SNOOZE_TIME_HINT)).toBeVisible()
  })

  it('keeps days ahead within bounds and says so', () => {
    const onSave = mount()
    const days = screen.getByLabelText('Days ahead')
    fireEvent.change(days, { target: { value: '45' } })
    fireEvent.blur(days)
    expect(onSave.mock.calls[0][0]).toContainEqual({ kind: 'at', inDays: 30, time: '09:00' })
    expect(screen.getByText('Up to 30 days')).toBeVisible()
  })

  it('clears a hint once the row takes a good entry in another field', () => {
    mount()
    const time = screen.getAllByLabelText('Time')[1]
    fireEvent.change(time, { target: { value: '' } })
    fireEvent.blur(time)
    expect(screen.getByText(SNOOZE_TIME_HINT)).toBeVisible()
    const days = screen.getByLabelText('Days ahead')
    fireEvent.change(days, { target: { value: '5' } })
    fireEvent.blur(days)
    expect(screen.queryByText(SNOOZE_TIME_HINT)).toBeNull()
  })
})
