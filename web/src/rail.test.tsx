import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./chat/UsageChips', () => ({ default: () => null }))
vi.mock('./components/DesktopUpdate', () => ({ default: () => null }))

const { pushToast } = await import('./toast')
vi.mock('./toast', async (orig) => ({ ...(await orig<typeof import('./toast')>()), pushToast: vi.fn() }))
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
  beforeEach(() => {
    vi.stubGlobal('__TOTEM_VERSION__', { version: '1.1.0', date: '2026-12-03', commit: 'test' })
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.clearAllMocks()
    document.head.querySelector('script[type="module"]')?.remove()
  })

  it.each([
    ['/assets/index-A.js', 'Totem is up to date.'],
    ['/assets/index-B.js', 'A Totem update is ready.'],
    [null, 'Couldn’t check for updates. Try again.'],
  ])('checks the deployed bundle on demand (%s)', async (build, message) => {
    document.head.insertAdjacentHTML('beforeend', '<script type="module" src="/assets/index-A.js"></script>')
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ build }) })))
    draw()
    const button = screen.getByRole('button', { name: 'Check for updates' })
    fireEvent.click(button)
    expect(button).toHaveProperty('disabled', true)
    await waitFor(() => expect(button).toHaveProperty('disabled', false))
    expect(fetch).toHaveBeenCalledWith('/version', expect.objectContaining({ cache: 'no-store' }))
    const [text, , opts] = vi.mocked(pushToast).mock.calls[0]
    expect(text).toBe(message)
    expect(opts?.action?.label).toBe(build === '/assets/index-B.js' ? 'Reload' : undefined)
  })

  it('opens Totems from the logo, with its report badge', () => {
    const { onSelect, onTogglePanel } = draw({ badges: { totems: { count: 2, title: '2 totems have reports waiting' } } })
    const logo = screen.getByRole('button', { name: 'Totems, 2 totems have reports waiting' })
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
    expect(order.slice(-3)).toEqual(['Inbox', 'Settings', 'Check for updates'])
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

  /** A window with room for `slots` rail buttons (44px each: jsdom lays nothing out). */
  function shortWindow(slots: number) {
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.matches('.sh-rail') ? 700 : this.matches('.sh-rail-tabs') ? slots * 44 : 0
    })
  }
  const PAGES = [tab('overview', 'Overview'), tab('fleet', 'Fleet'), tab('analytics', 'Analytics'), tab('money', 'Money')]
  const BRAIN = [tab('brain', 'Brain')]
  const onRail = () => [...document.querySelectorAll('.sh-rail-tabs > button')].map((b) => b.getAttribute('aria-label'))
  const openMore = () => {
    fireEvent.click(screen.getByRole('button', { name: /^More/ }))
    return screen.getAllByRole('menuitemradio').map((i) => i.querySelector('.tk-menu-label')?.textContent ?? i.textContent)
  }

  it('keeps Brain under More, after the pages and before the foot', () => {
    const { onSelect } = draw({ tabs: PAGES, more: BRAIN })
    expect(onRail()).toEqual(['Overview', 'Fleet', 'Analytics', 'Money', 'More'])
    expect(screen.queryByRole('button', { name: 'Brain' })).toBeNull()
    // The Tab order is the order drawn: More comes after the last page and before Inbox.
    const all = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'))
    expect(all.indexOf('More')).toBe(all.indexOf('Money') + 1)
    expect(all.indexOf('Inbox')).toBe(all.indexOf('More') + 1)
    expect(openMore()).toEqual(['Brain'])
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Brain' }))
    expect(onSelect).toHaveBeenCalledWith('brain')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('puts the pages a short window has no room for into More, in their order', () => {
    shortWindow(3)
    draw({ tabs: PAGES, more: BRAIN })
    expect(onRail()).toEqual(['Overview', 'Fleet', 'More'])
    expect(openMore()).toEqual(['Analytics', 'Money', 'Brain'])
  })

  it('leaves only More when there is room for one button', () => {
    shortWindow(1)
    draw({ tabs: PAGES, more: BRAIN, active: 'chat' })
    expect(onRail()).toEqual(['More'])
    expect(openMore()).toEqual(['Overview', 'Fleet', 'Analytics', 'Money', 'Brain'])
  })

  it('marks More, and the page in it, while that page is open', () => {
    shortWindow(3)
    draw({ tabs: PAGES, more: BRAIN, active: 'money' })
    const more = screen.getByRole('button', { name: 'More, Money open' })
    expect(more.getAttribute('aria-current')).toBe('page')
    expect(document.querySelectorAll('.sh-rail [aria-current="page"]')).toHaveLength(1)
    openMore()
    expect(screen.getAllByRole('menuitemradio').filter((i) => i.getAttribute('aria-checked') === 'true').map((i) => i.textContent)).toEqual(['Money'])
  })

  it('leaves More unmarked for a page that stands on the rail', () => {
    draw({ tabs: PAGES, more: BRAIN, active: 'money' })
    expect(screen.getByRole('button', { name: 'More' }).getAttribute('aria-current')).toBeNull()
    expect(screen.getByRole('button', { name: 'Money' }).getAttribute('aria-current')).toBe('page')
  })

  it('opens from the keyboard onto the first page, and gives focus back on Escape', () => {
    draw({ tabs: PAGES, more: BRAIN })
    const more = screen.getByRole('button', { name: 'More' })
    expect(more.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(more)
    expect(more.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement?.textContent).toBe('Brain')
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(more)
  })

  it('shows on More what waits on a page inside it', () => {
    shortWindow(3)
    draw({ tabs: PAGES, more: BRAIN, badges: { money: { count: 2 }, fleet: { count: 1 } } })
    // Fleet is on the rail and wears its own.
    expect(screen.getByRole('button', { name: 'More, 2 waiting' }).querySelector('.sh-badge')?.textContent).toBe('2')
  })

  it('has a dot for unread notifications only while the chats panel, which shows them, is hidden', () => {
    draw({ more: BRAIN, unread: 3 })
    expect(screen.getByRole('button', { name: 'More' }).querySelector('.sh-dot')).toBeNull()
    cleanup()
    draw({ more: BRAIN, unread: 3, panelOpen: false })
    expect(screen.getByRole('button', { name: 'More, unread notifications' }).querySelector('.sh-dot')).not.toBeNull()
  })

  it('says in each name what its mark shows, since a label hides it from a screen reader', () => {
    shortWindow(3)
    draw({
      tabs: PAGES, more: BRAIN, foot: [tab('inbox', 'Inbox')], active: 'money', unread: 3, panelOpen: false,
      badges: { money: { count: 2 }, fleet: { count: 1, title: '1 machine is down' }, inbox: { count: 4 } },
    })
    for (const name of ['Overview', 'Fleet, 1 machine is down', 'More, Money open, 2 waiting, unread notifications', 'Inbox, 4']) {
      expect(screen.getByRole('button', { name })).toBeTruthy()
    }
  })

  it('lists the quick panels and the terminal under the pages', () => {
    const onSelect = vi.fn()
    draw({ more: BRAIN, tools: [{ key: 'terminal', label: 'Terminal', onSelect }] })
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Terminal' }))
    expect(onSelect).toHaveBeenCalledOnce()
  })
})
