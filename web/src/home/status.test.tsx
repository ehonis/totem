import React from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HomeStatus } from './types'

let answer: HomeStatus = { configured: false, connected: false, haVersion: null, error: null }
vi.mock('./api', () => ({ getHomeStatus: vi.fn(async () => answer) }))
vi.mock('../chat/UsageChips', () => ({ default: () => null }))
vi.mock('../components/DesktopUpdate', () => ({ default: () => null }))
vi.stubGlobal('__TOTEM_VERSION__', { version: '1.1.0', date: '2026-11-26', commit: 'test' })

const { useHomeStatus, withHomeTab } = await import('./status')
const { Rail } = await import('../components/Shell')
const { NAV_ICONS } = await import('../navIcons')

const TABS = [
  { id: 'overview', label: 'Overview', icon: NAV_ICONS.overview },
  { id: 'fleet', label: 'Fleet', icon: NAV_ICONS.fleet },
  { id: 'cliproxy', label: 'CLIProxy', icon: NAV_ICONS.cliproxy },
]
const HOME = { id: 'home', label: 'Home', icon: NAV_ICONS.home }

// The rail as App builds it: its tabs through withHomeTab, the status from useHomeStatus.
function RailWithHome() {
  const { status } = useHomeStatus(true, () => {})
  return (
    <Rail
      tabs={withHomeTab(TABS, status, HOME)} bottom={{ id: 'settings', label: 'Settings', icon: NAV_ICONS.settings }}
      active="overview" onSelect={() => {}} panelOpen onTogglePanel={() => {}} badges={{}}
    />
  )
}

describe('the Home rail item', () => {
  afterEach(cleanup)

  it('is not on the rail while Home Assistant is not set up', async () => {
    answer = { configured: false, connected: false, haVersion: null, error: null }
    render(<RailWithHome />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Fleet' })).toBeInTheDocument())
    await new Promise((r) => setTimeout(r, 0))
    expect(screen.queryByRole('button', { name: 'Home' })).toBeNull()
  })

  it('comes in after Fleet once it is set up, connected or not', async () => {
    answer = { configured: true, connected: false, haVersion: null, error: 'unreachable' }
    render(<RailWithHome />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Home' })).toBeInTheDocument())
    const order = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'))
    expect(order.indexOf('Home')).toBe(order.indexOf('Fleet') + 1)
  })

  it('withHomeTab leaves the tabs alone without a status', () => {
    expect(withHomeTab(TABS, null, HOME)).toBe(TABS)
    expect(withHomeTab(TABS, { configured: true }, HOME).map((t) => t.id)).toEqual(['overview', 'fleet', 'home', 'cliproxy'])
  })
})
