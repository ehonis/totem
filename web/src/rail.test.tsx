import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./chat/UsageChips', () => ({ default: () => null }))
vi.mock('./components/DesktopUpdate', () => ({ default: () => null }))
vi.stubGlobal('__TOTEM_VERSION__', { version: '1.1.0', date: '2026-12-03', commit: 'test' })

const { Rail } = await import('./components/Shell')
const { NAV_ICONS } = await import('./navIcons')

const tab = (id: string, label: string) => ({ id, label, icon: NAV_ICONS.overview })

function draw(over: Partial<React.ComponentProps<typeof Rail>> = {}) {
  const onSelect = vi.fn()
  const onTogglePanel = vi.fn()
  render(
    <Rail
      tabs={[tab('overview', 'Overview'), tab('fleet', 'Fleet')]}
      foot={[tab('inbox', 'Inbox')]}
      bottom={tab('settings', 'Settings')}
      active="overview" onSelect={onSelect} panelOpen onTogglePanel={onTogglePanel} badges={{}}
      {...over}
    />,
  )
  return { onSelect, onTogglePanel }
}

describe('the slim rail', () => {
  afterEach(cleanup)

  it('opens Totems from the logo, with its report badge', () => {
    const { onSelect, onTogglePanel } = draw({ badges: { totems: { count: 2, title: '2 totems have reports waiting' } } })
    const logo = screen.getByRole('button', { name: 'Totems' })
    expect(logo.querySelector('.sh-badge')?.textContent).toBe('2')
    fireEvent.click(logo)
    expect(onSelect).toHaveBeenCalledWith('totems')
    expect(onTogglePanel).not.toHaveBeenCalled()
  })

  it('marks the logo as the page while Totems is open', () => {
    draw({ active: 'totems' })
    expect(screen.getByRole('button', { name: 'Totems' }).getAttribute('aria-current')).toBe('page')
  })

  it('puts Inbox at the foot, right above Settings', () => {
    draw()
    const order = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'))
    expect(order.slice(-2)).toEqual(['Inbox', 'Settings'])
    expect(screen.getByRole('button', { name: 'Inbox' }).closest('.sh-rail-foot')).not.toBeNull()
  })

  it('offers Show chats only while the chats panel is hidden', () => {
    draw()
    expect(screen.queryByRole('button', { name: 'Show chats' })).toBeNull()
    cleanup()
    const { onTogglePanel } = draw({ panelOpen: false })
    fireEvent.click(screen.getByRole('button', { name: 'Show chats' }))
    expect(onTogglePanel).toHaveBeenCalledOnce()
  })
})
