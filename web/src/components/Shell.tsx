import React, { useEffect, useRef, useState } from 'react'
import { Hi } from '../icons'
import { manualReload, runningBuild, servedBuild } from '../newBuild'
import { pushToast } from '../toast'
import totemLogo from '../assets/totem-logo.png'
import { ChatsNav, newChatInScope } from '../chat/ChatsNav'
import { ThreadSearchButton } from '../chat/ThreadSearch'
import { requestNewChat } from '../chat/draftsWeb'
import { TI } from '../chat/ui'
import UsageChips from '../chat/UsageChips'
import { useUsageInTitleStrip } from './TitleStrip'
import DesktopUpdate from './DesktopUpdate'
import ResizeHandle, { CHATS_WIDTH } from './ResizeHandle'
import { useRailFit } from './railFit'
import Menu, { type MenuEntry, type MenuItem } from '../todos/Menu'
import { NAV_ICONS } from '../navIcons'
import { IconBell, IconEdit, IconRefresh, IconWaveSine, IconMenu, IconLayoutSidebar, IconLayoutSidebarLeftCollapse, IconX } from '../chat/icons'

// The app shell, after ChatGPT's current layout.
//
// Desktop: a narrow rail of Totem's pages down the far left (the ones used least, and
// any a short window has no room for, under More at its end), and beside it a
// panel holding the chats — "New chat", then Recents — that collapses to give a
// view the full width. The panel is there on every tab, so a chat is one click
// from anywhere, the way ChatGPT keeps history beside whatever you're doing.
//
// Phone: no bottom dock. Each screen has a top bar (☰, its name, new chat) and
// the ☰ opens a drawer with the tabs and the chats together, which is how the
// ChatGPT app is laid out.

export interface TabDef {
  id: string
  label: string
  icon: React.ComponentType<React.SVGProps<SVGSVGElement>>
}

const PANEL_KEY = 'totem.panel.open'

/**
 * ChatGPT's iOS gesture: drag from the left edge to pull the page aside and
 * reveal the sidebar; drag the page back (or tap it) to close. While a finger is
 * down the page follows it (--sh-drag), and on release it settles open or shut.
 * Vertical scrolls are left alone — a gesture only counts once it is clearly
 * sideways.
 */
export function useEdgeSwipe(enabled: boolean, open: boolean, setOpen: (v: boolean) => void) {
  useEffect(() => {
    if (!enabled) return
    const root = document.documentElement
    const width = () => Math.min(window.innerWidth * 0.84, 330)
    let start: { x: number; y: number; t: number; from: 'edge' | 'page' } | null = null
    let dragging = false
    let dx = 0
    const set = (px: number | null) => {
      if (px === null) { root.style.removeProperty('--sh-drag'); root.classList.remove('sh-dragging'); return }
      root.style.setProperty('--sh-drag', `${Math.max(0, Math.min(width(), px))}px`)
      root.classList.add('sh-dragging')
    }
    const onStart = (e: TouchEvent) => {
      const t = e.touches[0]
      if (!t || e.touches.length > 1) return
      if (!open && t.clientX <= 28) start = { x: t.clientX, y: t.clientY, t: Date.now(), from: 'edge' }
      else if (open && t.clientX >= width() - 10) start = { x: t.clientX, y: t.clientY, t: Date.now(), from: 'page' }
      else start = null
      dragging = false
      dx = 0
    }
    const onMove = (e: TouchEvent) => {
      if (!start) return
      const t = e.touches[0]
      const mx = t.clientX - start.x
      const my = t.clientY - start.y
      if (!dragging) {
        if (Math.abs(my) > 12 && Math.abs(my) > Math.abs(mx)) { start = null; return }
        if (Math.abs(mx) < 8) return
        dragging = true
      }
      dx = mx
      set(start.from === 'edge' ? mx : width() + mx)
      if (e.cancelable) e.preventDefault()
    }
    const onEnd = () => {
      if (!start) return
      const fast = Date.now() - start.t < 250
      if (dragging) {
        if (start.from === 'edge') setOpen(dx > width() * 0.35 || (fast && dx > 30))
        else setOpen(!(dx < -width() * 0.3 || (fast && dx < -30)))
      }
      set(null)
      start = null
      dragging = false
    }
    window.addEventListener('touchstart', onStart, { passive: true })
    window.addEventListener('touchmove', onMove, { passive: false })
    window.addEventListener('touchend', onEnd)
    window.addEventListener('touchcancel', onEnd)
    return () => {
      window.removeEventListener('touchstart', onStart)
      window.removeEventListener('touchmove', onMove)
      window.removeEventListener('touchend', onEnd)
      window.removeEventListener('touchcancel', onEnd)
      set(null)
    }
  }, [enabled, open, setOpen])
}

// Messages is list | thread like the Messages app, so the chats panel starts
// hidden there; showing it on Messages is remembered apart from everywhere else.
const FOCUS_PANEL_KEY = 'totem.panel.open.messages'
const readKey = (key: string) => { try { return localStorage.getItem(key) } catch { return null } }
const writeKey = (key: string, v: boolean) => { try { localStorage.setItem(key, String(v)) } catch {} }

export function usePanelOpen(focused = false): [boolean, (v: boolean) => void] {
  const [open, setOpen] = useState(() => readKey(PANEL_KEY) !== 'false')
  const [focusOpen, setFocusOpen] = useState(() => readKey(FOCUS_PANEL_KEY) === 'true')
  const set = (v: boolean) => {
    if (focused) { writeKey(FOCUS_PANEL_KEY, v); setFocusOpen(v) } else { writeKey(PANEL_KEY, v); setOpen(v) }
  }
  return [focused ? focusOpen : open, set]
}

/** A button's aria-label hides its badge from a screen reader, so the label says what the badge does. */
const named = (label: string, badge?: { count: number; title?: string }) => (badge?.count ? `${label}, ${badge.title || badge.count}` : label)

function Badge({ count, title }: { count?: number | null; title?: string }) {
  if (!count) return null
  return <span className="sh-badge" role="status" aria-label={title}>{count > 99 ? '99+' : count}</span>
}

function RailButton({ t, active, onSelect, badges }: {
  t: TabDef
  active: string
  onSelect: (id: string) => void
  badges: Record<string, { count: number; title?: string }>
}) {
  return (
    <button type="button" className={`sh-rail-btn ${active === t.id ? 'on' : ''}`} onClick={() => onSelect(t.id)} aria-label={named(t.label, badges[t.id])} aria-current={active === t.id ? 'page' : undefined}>
      <Hi icon={t.icon} size={21} />
      <Badge count={badges[t.id]?.count} title={badges[t.id]?.title} />
      <span className="sh-tip">{t.label}</span>
    </button>
  )
}

/**
 * The rail's last button: a menu of the pages that are not on it (`hidden`, which had no
 * room, then `more`, which live here) over the quick panels and the terminal (`tools`).
 * It wears the rail's mark, and says so, while the page showing is one of its own.
 */
function RailMore({ hidden, more, tools, active, onSelect, badges, unread }: {
  hidden: TabDef[]
  more: TabDef[]
  tools: MenuItem[]
  active: string
  onSelect: (id: string) => void
  badges: Record<string, { count: number; title?: string }>
  unread: boolean
}) {
  const [at, setAt] = useState<{ el: HTMLElement; x: number; y: number } | null>(null)
  const pages = [...hidden, ...more]
  const here = pages.find((t) => t.id === active)
  const waiting = pages.reduce((n, t) => n + (badges[t.id]?.count || 0), 0)
  const label = ['More', here && `${here.label} open`, waiting && `${waiting} waiting`, unread && 'unread notifications'].filter(Boolean).join(', ')
  // It hangs beside the button, which a resize moves.
  useEffect(() => {
    if (!at) return
    const close = () => setAt(null)
    window.addEventListener('resize', close)
    return () => window.removeEventListener('resize', close)
  }, [at])
  const items: MenuEntry[] = [
    ...pages.map((t) => ({
      key: `page:${t.id}`, label: t.label, icon: t.icon, checked: t.id === active,
      detail: badges[t.id]?.count ? String(badges[t.id].count) : undefined, onSelect: () => onSelect(t.id),
    })),
    ...(pages.length && tools.length ? ['separator' as const] : []),
    ...tools,
  ]
  return (
    <>
      <button
        type="button" className={`sh-rail-btn ${here ? 'on' : ''}`} aria-label={label} aria-current={here ? 'page' : undefined}
        aria-haspopup="menu" aria-expanded={Boolean(at)}
        onClick={(e) => {
          const el = e.currentTarget
          // WebKit does not focus a clicked button, and the menu gives focus back to what had it.
          el.focus({ preventScroll: true })
          const box = el.getBoundingClientRect()
          setAt(at ? null : { el, x: box.right + 8, y: box.top })
        }}
      >
        <Hi icon={NAV_ICONS.more} size={21} />
        {waiting ? <Badge count={waiting} /> : unread && <span className="sh-dot" />}
        <span className="sh-tip">{here ? `More: ${here.label}` : 'More'}</span>
      </button>
      {at && <Menu anchor={at.el} point={at} label="More" items={items} width={232} onClose={() => setAt(null)} />}
    </>
  )
}

export function Rail({ tabs, more = [], tools = [], foot = [], bottom, active, onSelect, panelOpen, onTogglePanel, badges, unread = 0, usage = false, manageProxy }: {
  tabs: TabDef[]
  /** Pages that live under More, whatever the rail's height (Brain). */
  more?: TabDef[]
  /** Under the pages in More: notifications, the quick panels, the terminal. */
  tools?: MenuItem[]
  /** Pinned at the foot, just above Settings (Inbox). */
  foot?: TabDef[]
  bottom: TabDef
  active: string
  onSelect: (id: string) => void
  panelOpen: boolean
  onTogglePanel: () => void
  badges: Record<string, { count: number; title?: string }>
  /** Unread notifications: a dot on More while the chats panel, whose bell shows it, is hidden. */
  unread?: number
  /** The AI usage pills above Settings (off on the chat, whose header has them, and in the Mac app, whose title strip does). */
  usage?: boolean
  manageProxy?: boolean
}) {
  const inStrip = useUsageInTitleStrip()
  const railRef = useRef<HTMLElement>(null)
  const tabsRef = useRef<HTMLDivElement>(null)
  const shown = useRailFit(railRef, tabsRef, tabs.length)
  return (
    <nav className="sh-rail" aria-label="Totem" ref={railRef}>
      {/* The logo is the Totems page; its badge counts totem reports waiting. */}
      <button type="button" className={`sh-rail-brand ${active === 'totems' ? 'on' : ''}`} onClick={() => onSelect('totems')} aria-label={named('Totems', badges.totems)} aria-current={active === 'totems' ? 'page' : undefined}>
        <img src={totemLogo} alt="" className="sh-rail-logo" />
        <Badge count={badges.totems?.count} title={badges.totems?.title} />
        <span className="sh-tip">Totems</span>
      </button>
      {/* The panel hides from its own header; this brings it back from any page. */}
      {!panelOpen && (
        <button type="button" className="sh-rail-btn" onClick={onTogglePanel} aria-label="Show chats">
          <TI icon={IconLayoutSidebar} size={20} />
          <span className="sh-tip">Show chats</span>
        </button>
      )}
      {/* As many pages as fit, in order; the rest are in More (railFit.ts). */}
      <div className="sh-rail-tabs" ref={tabsRef}>
        {tabs.slice(0, shown).map((t) => <RailButton key={t.id} t={t} active={active} onSelect={onSelect} badges={badges} />)}
        <RailMore hidden={tabs.slice(shown)} more={more} tools={tools} active={active} onSelect={onSelect} badges={badges} unread={unread > 0 && !panelOpen} />
      </div>
      <div className="sh-rail-foot">
        <DesktopUpdate />
        {usage && !inStrip && <UsageChips rail onManage={manageProxy ? () => onSelect('cliproxy') : undefined} />}
        {foot.map((t) => <RailButton key={t.id} t={t} active={active} onSelect={onSelect} badges={badges} />)}
        <RailButton t={bottom} active={active} onSelect={onSelect} badges={badges} />
        <Version />
      </div>
    </nav>
  )
}

// The running build: the count goes up by one with every merge to main, and the
// date is that merge's (stamped at build time by build-version.ts).
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
function shortDate(iso: string): string {
  const [, m, d] = iso.split('-').map(Number)
  return m && d ? `${MONTHS[m - 1]} ${d}` : iso
}

function Version({ inline = false }: { inline?: boolean }) {
  const { version, date, commit } = __TOTEM_VERSION__
  const [checking, setChecking] = useState(false)
  const label = checking ? 'Checking for updates' : 'Check for updates'
  async function check() {
    setChecking(true)
    const running = runningBuild()
    const served = await servedBuild().catch(() => null)
    setChecking(false)
    if (!running || !served) {
      pushToast('Couldn’t check for updates. Try again.')
    } else if (running === served) {
      pushToast('Totem is up to date.', 'success')
    } else {
      pushToast('A Totem update is ready.', 'info', {
        duration: 15_000,
        action: { label: 'Reload', icon: IconRefresh, onClick: () => {
          const reason = manualReload()
          if (reason) pushToast(reason, 'info')
        } },
      })
    }
  }
  return (
    <button type="button" className={`sh-version ${inline ? 'inline' : ''}`} onClick={check}
      disabled={checking} aria-label={label} aria-description={`Totem ${version} · ${date}`} aria-busy={checking}
      title={`${label} · Totem ${version} · ${date}${commit ? ` · ${commit}` : ''}`}>
      <span className="sh-version-stamp"><span>{version}</span><span>{shortDate(date)}</span></span>
      <TI icon={IconRefresh} size={inline ? 16 : 13} className={checking ? 'spin' : ''} />
    </button>
  )
}

function Brand() {
  return <span className="sh-brand"><span className="brand-name">Totem</span></span>
}

export function SidePanel({ onOpenChat, onNotifications, unread, onCollapse, chatShowing }: {
  onOpenChat: () => void
  /** The chat page is on screen (ChatsNav's `chatShowing`). */
  chatShowing: boolean
  onNotifications: () => void
  unread: number
  onCollapse: () => void
}) {
  return (
    <aside className="sh-panel" aria-label="Chats">
      <ResizeHandle role="chats" {...CHATS_WIDTH} label="Resize the chats panel" />
      <div className="sh-panel-head">
        <Brand />
        <div className="sh-panel-actions">
          <button type="button" className="sh-icon" onClick={onNotifications} aria-label="Notifications" title="Notifications">
            <TI icon={IconBell} size={19} />
            {unread > 0 && <span className="sh-dot" />}
          </button>
          <button type="button" className="sh-icon" onClick={onCollapse} aria-label="Hide chats" title="Hide chats">
            <TI icon={IconLayoutSidebarLeftCollapse} size={19} />
          </button>
        </div>
      </div>
      {/* Search, with New chat beside it, as T3 Code's sidebar has them. */}
      <div className="sh-search-bar">
        <ThreadSearchButton />
        <button type="button" className="sh-icon sh-new-chat" onClick={() => { newChatInScope(); requestNewChat(); onOpenChat() }} aria-label="New chat" title="New chat">
          <TI icon={IconEdit} size={18} />
        </button>
      </div>
      <ChatsNav onOpenChat={onOpenChat} chatShowing={chatShowing} />
    </aside>
  )
}

/**
 * Phone: the bottom-right corner is a "new chat" button on every screen but the
 * chat itself — the quickest way from a todo list or a calendar to asking Totem
 * something.
 */
export function NewChatFab({ onNewChat, onVoice }: { onNewChat: () => void; onVoice: () => void }) {
  return (
    <>
      {/* Voice in one tap: a new chat that opens straight into voice mode. */}
      <button type="button" className="sh-fab sh-fab-voice" onClick={onVoice} aria-label="Talk to Totem" title="Voice mode">
        <TI icon={IconWaveSine} size={21} stroke={2} />
      </button>
      <button type="button" className="sh-fab" onClick={onNewChat} aria-label="New chat" title="New chat">
        <TI icon={IconEdit} size={22} stroke={2} />
      </button>
    </>
  )
}

export function MobileBar({ title, onMenu, onNewChat }: { title: string; onMenu: () => void; onNewChat: () => void }) {
  return (
    <header className="sh-mbar">
      <button type="button" className="sh-icon" onClick={onMenu} aria-label="Menu"><TI icon={IconMenu} size={22} /></button>
      <span className="sh-mbar-title">{title}</span>
      <button type="button" className="sh-icon" onClick={onNewChat} aria-label="New chat"><TI icon={IconEdit} size={20} /></button>
    </header>
  )
}

export function MobileDrawer({ open, onClose, tabs, bottom, active, onSelect, onOpenChat, badges, onNotifications, unread }: {
  open: boolean
  onClose: () => void
  tabs: TabDef[]
  /** Settings: an icon pinned to the drawer's bottom right, not a row in the list. */
  bottom: TabDef
  active: string
  onSelect: (id: string) => void
  onOpenChat: () => void
  badges: Record<string, { count: number; title?: string }>
  onNotifications: () => void
  unread: number
}) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])
  const go = (id: string) => { onSelect(id); onClose() }
  return (
    <>
      <div className={`sh-scrim ${open ? 'show' : ''}`} onClick={onClose} />
      <aside className={`sh-drawer ${open ? 'open' : ''}`} aria-hidden={!open} aria-label="Menu">
        <div className="sh-panel-head">
          <Brand />
          <div className="sh-panel-actions">
            <button type="button" className="sh-icon" onClick={() => { onNotifications(); onClose() }} aria-label="Notifications">
              <TI icon={IconBell} size={20} />
              {unread > 0 && <span className="sh-dot" />}
            </button>
            <button type="button" className="sh-icon" onClick={onClose} aria-label="Close"><TI icon={IconX} size={21} /></button>
          </div>
        </div>
        <div className="sh-drawer-scroll">
          <button type="button" className="sh-new" onClick={() => { newChatInScope(); requestNewChat(); onOpenChat(); onClose() }}>
            <TI icon={IconEdit} size={19} />New chat
          </button>
          <div className="sh-drawer-nav">
            {tabs.map((t) => (
              <button key={t.id} type="button" className={`sh-drawer-item ${active === t.id ? 'on' : ''}`} aria-current={active === t.id ? 'page' : undefined} onClick={() => go(t.id)}>
                <Hi icon={t.icon} size={20} />
                <span>{t.label}</span>
                <Badge count={badges[t.id]?.count} title={badges[t.id]?.title} />
              </button>
            ))}
          </div>
          <ChatsNav onOpenChat={() => { onOpenChat(); onClose() }} chatShowing={active === 'chat'} />
        </div>
        <div className="sh-drawer-foot">
          <Version inline />
          <DesktopUpdate />
          <button type="button" className={`sh-icon sh-drawer-bottom ${active === bottom.id ? 'on' : ''}`} onClick={() => go(bottom.id)} aria-label={bottom.label} title={bottom.label} aria-current={active === bottom.id ? 'page' : undefined}>
            <Hi icon={bottom.icon} size={22} />
          </button>
        </div>
      </aside>
    </>
  )
}

