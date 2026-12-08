import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runToastAction, useToasts } from '../toast'
import type { HomeAutomationConfig } from './types'

const config: HomeAutomationConfig = {
  id: '17',
  alias: 'Evening',
  triggers: [{ trigger: 'time', at: '20:00:00' }],
  actions: [
    { action: 'scene.turn_on', target: { entity_id: 'scene.bedtime' } },
    { delay: '00:00:30' },
    { action: 'light.turn_off', target: { entity_id: 'light.desk_lamp' } },
  ],
}
const saveHomeAutomation = vi.fn(async () => ({ ok: true, id: '17', created: false }))
vi.mock('./api', () => ({
  getHomeAutomation: vi.fn(async () => ({ id: '17', config })),
  saveHomeAutomation: (...args: unknown[]) => saveHomeAutomation(...(args as [])),
  deleteHomeAutomation: vi.fn(),
}))

const { default: AutomationEditor } = await import('./AutomationEditor')

function Toasts() {
  const toasts = useToasts()
  return <ul aria-label="toasts">{toasts.map((t) => <li key={t.id}>{t.text}{t.action && <button type="button" onClick={() => void runToastAction(t)}>{t.action.label}</button>}</li>)}</ul>
}

async function open(onClose = () => {}) {
  const view = render(<><AutomationEditor id="17" snapshot={null} onClose={onClose} onSaved={() => {}} onAlarms={() => {}} onAuthError={() => {}} /><Toasts /></>)
  await waitFor(() => expect(screen.getByRole('region', { name: 'Then' })).toBeInTheDocument())
  return view
}
const then = () => screen.getByRole('region', { name: 'Then' })
const toasts = () => within(screen.getByRole('list', { name: 'toasts' })).queryAllByRole('listitem').map((li) => li.firstChild?.textContent)
const removeStep = (n: number) => fireEvent.click(within(then()).getAllByRole('button', { name: 'Remove' })[n])
const steps = () => within(then()).getAllByRole('listitem').length

describe('removing a step in the automations editor', () => {
  afterEach(() => { cleanup(); saveHomeAutomation.mockClear() })

  it('names the step and puts it back after its old neighbour', async () => {
    await open()
    removeStep(1)
    expect(toasts()).toEqual(['Removed Wait 30 s'])
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(steps()).toBe(3)

    // Remove the light step (it followed the wait), move the wait to the top, then Undo:
    // the light step comes back right after the wait, not at its old index or the end.
    removeStep(2)
    expect(toasts()).toEqual(['Removed Lights off: light.desk_lamp'])
    fireEvent.click(within(then()).getAllByRole('button', { name: 'Move up' })[1])
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    const kinds = within(then()).getAllByRole('listitem').map((li) => li.querySelector('.hm-step-kind, .hm-step-kind-select') as HTMLElement)
      .map((el) => (el instanceof HTMLSelectElement ? el.value : el.textContent))
    expect(kinds).toEqual(['Wait', 'turn_off', 'Set scene'])
  })

  it('takes its Undo toast away on Raw, Close, Save and when the editor goes', async () => {
    let view = await open()
    removeStep(1)
    fireEvent.click(screen.getByRole('tab', { name: 'Raw' }))
    expect(toasts()).toEqual([])

    fireEvent.click(screen.getByRole('tab', { name: 'Form' }))
    removeStep(0)
    expect(toasts()).toHaveLength(1)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    expect(saveHomeAutomation).toHaveBeenCalled()
    expect(toasts().filter((t) => t?.startsWith('Removed'))).toEqual([])
    view.unmount()

    const onClose = vi.fn()
    view = await open(onClose)
    removeStep(2)
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    expect(onClose).toHaveBeenCalled()
    expect(toasts().filter((t) => t?.startsWith('Removed'))).toEqual([])
    view.unmount()

    view = await open()
    removeStep(2)
    view.rerender(<Toasts />)
    expect(toasts().filter((t) => t?.startsWith('Removed'))).toEqual([])
  })
})
