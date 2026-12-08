// Saved snooze lists are read again when the page wakes, and a task read that failed is tried
// again rather than leaving the defaults until a reload.
import { describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'

const h = vi.hoisted(() => ({ wake: [] as Array<() => void>, loadPrefs: vi.fn(async () => {}), getTodoPreferences: vi.fn() }))
vi.mock('../chat/store', () => ({
  getState: () => ({ prefs: {} }),
  useChat: (select: (s: { prefs: object }) => unknown) => select({ prefs: {} }),
  loadPrefs: h.loadPrefs,
  onChatWake: (fn: () => void) => { h.wake.push(fn); return () => {} },
}))
vi.mock('../api', () => ({ getTodoPreferences: h.getTodoPreferences }))

import { readTaskSnoozePresets, setTaskSnoozePresets, taskSnoozeSaveStarted, useTaskSnoozePresets } from './settings'
import { DEFAULT_TASK_SNOOZE_PRESETS } from './presets'

describe('snooze settings freshness', () => {
  it('retries a failed task read and re-reads both lists on wake', async () => {
    const mine = [{ kind: 'at', day: 'today', time: '15:00' }]
    h.getTodoPreferences.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ preferences: { snoozePresets: mine } })
    const { result } = renderHook(() => useTaskSnoozePresets())
    await waitFor(() => expect(h.getTodoPreferences).toHaveBeenCalledTimes(1))
    expect(result.current).toBe(DEFAULT_TASK_SNOOZE_PRESETS)

    // The page wakes (focus, tab shown, online): the chat settings and the task list are read again.
    expect(h.wake.length).toBeGreaterThan(0)
    await act(async () => { h.wake.forEach((fn) => fn()) })
    expect(h.loadPrefs).toHaveBeenCalled()
    await waitFor(() => expect(result.current).toEqual(mine))
    expect(h.getTodoPreferences).toHaveBeenCalledTimes(2)
  })

  it('drops a task read that a save began after', async () => {
    const old = [{ kind: 'at', day: 'today', time: '15:00' }]
    const saved = [{ kind: 'at', day: 'today', time: '16:00' }]
    let answer: (v: unknown) => void = () => {}
    h.getTodoPreferences.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    const { result } = renderHook(() => useTaskSnoozePresets())
    const reading = readTaskSnoozePresets()
    taskSnoozeSaveStarted()
    act(() => setTaskSnoozePresets(saved))
    await act(async () => { answer({ preferences: { snoozePresets: old } }); await reading })
    expect(result.current).toEqual(saved)
  })
})
