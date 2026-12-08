import React from 'react'
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'

// The Mac app's title strip carries the AI usage pills on every page; the chat
// header and the rail's foot leave them out while it does, so they show once.
// Full screen (no strip), the phone layout, Windows and browsers keep the old
// places: the header on a chat, the rail's foot elsewhere.

const now = Date.now()
const usage = {
  accounts: [{ id: 'claude:a', backend: 'claude', label: 'a', state: 'ok', meters: [{ key: '5h', label: '5-hour limit', remainingPct: 83, resetsAt: now + 7200e3 }], headroomPct: 83, fetchedAt: now }],
  pools: [{ backend: 'claude', usable: 1, total: 1, headroomPct: 83 }],
}
vi.stubGlobal('__TOTEM_VERSION__', { version: '1.1', date: '2026-01-01', commit: '' })
vi.mock('./useAiUsageLive', () => ({ useAiUsageLive: () => ({ data: usage, err: null }) }))

const { default: ChatHeader } = await import('./chat/ChatHeader')
const { Rail } = await import('./components/Shell')
const { default: TitleStripUsage } = await import('./components/TitleStrip')

const Icon = () => <svg />
const tab = (id: string) => ({ id, label: id, icon: Icon as any })

/** What App draws on a page that is not the chat (the rail asks for pills there), plus a chat's header. */
function Page() {
  return (
    <div className="app shell">
      <Rail tabs={[tab('overview')]} bottom={tab('settings')} active="overview" onSelect={() => {}} panelOpen onTogglePanel={() => {}} badges={{}} usage />
      <main className="main"><div className="vc"><ChatHeader onNewChat={() => {}} onOpenProject={() => {}} onTotems={() => {}} panels={[]} title="Trip" /></div></main>
      <TitleStripUsage />
    </div>
  )
}

let wide = true
beforeEach(() => {
  wide = true
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('min-width: 721px') ? wide : !wide, media: q, addEventListener() {}, removeEventListener() {} }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.stubGlobal('__TOTEM_VERSION__', { version: '1.1', date: '2026-01-01', commit: '' })
  delete document.documentElement.dataset.desktop
  document.documentElement.classList.remove('wc-fullscreen')
})

const where = (c: HTMLElement) => ({
  strip: c.querySelectorAll('.sh-strip-usage .vc-usage-chip').length,
  header: c.querySelectorAll('.vc-top .vc-usage-chip').length,
  rail: c.querySelectorAll('.sh-rail .vc-usage-chip').length,
})

describe('the AI usage pills in the Mac app', () => {
  it('sit in the title strip, and neither the chat header nor the rail shows them', () => {
    document.documentElement.dataset.desktop = 'macos'
    const { container } = render(<Page />)
    expect(where(container)).toEqual({ strip: 1, header: 0, rail: 0 })
    // The header's "…" has no AI usage row either: the strip already shows it.
    expect(container.querySelector('.vc-top')?.textContent).not.toContain('AI usage')
  })

  it('go back to the header and the rail in full screen, and return with the strip', async () => {
    document.documentElement.dataset.desktop = 'macos'
    const { container } = render(<Page />)
    await act(async () => { document.documentElement.classList.add('wc-fullscreen'); await Promise.resolve() })
    expect(where(container)).toEqual({ strip: 0, header: 1, rail: 1 })
    await act(async () => { document.documentElement.classList.remove('wc-fullscreen'); await Promise.resolve() })
    expect(where(container)).toEqual({ strip: 1, header: 0, rail: 0 })
  })

  it('keep the phone placement in a narrow Mac window', () => {
    document.documentElement.dataset.desktop = 'macos'
    wide = false
    const { container } = render(<Page />)
    expect(where(container)).toEqual({ strip: 0, header: 1, rail: 1 })
  })

  it('are unchanged in the Windows app and in a browser', () => {
    for (const desktop of ['windows', undefined]) {
      if (desktop) document.documentElement.dataset.desktop = desktop
      else delete document.documentElement.dataset.desktop
      const { container } = render(<Page />)
      expect(where(container), desktop || 'browser').toEqual({ strip: 0, header: 1, rail: 1 })
      cleanup()
    }
  })
})
