// The quick panels have no button of their own floating over the page any more (it hid a
// habit's check on the Overview and the volume on Home): More on the rail and their
// shortcuts open them, both by command.
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import UsageQuickPanels from './components/UsageQuickPanels'
import { QUICK_PANEL_SHORTCUTS } from './quickPanels'
import { runCommand } from './shortcuts'

const TITLES = { limits: 'AI usage limits', activity: 'AI usage and productivity', repositories: 'Repositories' }

beforeEach(() => { vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {}))) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('the quick panels', () => {
  it('put nothing over the page until one is opened', () => {
    render(<UsageQuickPanels onNavigate={() => {}} onAuthError={() => {}} />)
    expect(screen.queryAllByRole('button')).toEqual([])
    expect(screen.queryByRole('region')).toBeNull()
  })

  for (const { panel, command } of QUICK_PANEL_SHORTCUTS) {
    it(`${TITLES[panel]} opens by its command and closes on Escape`, async () => {
      render(<UsageQuickPanels onNavigate={() => {}} onAuthError={() => {}} />)
      await act(async () => { runCommand(command) })
      expect(screen.getByRole('region', { name: TITLES[panel] })).toBeTruthy()
      fireEvent.keyDown(document.activeElement || document.body, { key: 'Escape' })
      expect(screen.queryByRole('region')).toBeNull()
    })
  }
})
