// A small accessible menu for the Tasks page: snooze, due date, priority and the
// header's "…". Portalled to <body> (AGENTS.md § Gotchas: a fixed box inside a
// scroller is placed against the wrong frame), placed against its anchor in
// viewport pixels, or at a right-click's pointer (`point`), flipped up or left
// where there is no room.
//
// Opening moves focus to the first item; ↑/↓ (and j/k), Home and End move between
// items; Enter or Space picks; Esc, Tab-out or a click outside closes; focus goes
// back to whatever had it before, so the list's keyboard cursor is never lost.
//
// An item with a `submenu` flies its menu out beside this one, as a desktop context
// menu's ▸ items do: on hover (after a short pause, so a diagonal move to it does not
// switch on the way), a click, Enter or →. The flyout is drawn inside this menu's box,
// so a click in it is not "outside"; ← or Esc goes back to its item, a pick closes both.
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Hi, CheckIcon, ChevronRightIcon } from '../icons'
import './menu.css'

/** What a submenu's own menu is handed: where it flies out from, and how it goes back. */
export interface Flyout {
  /** The item it belongs to: its top lines up with it, and focus goes back to it. */
  from: HTMLElement
  /** The menu it flies out of: it sits beside that box, flipped left where there is no room. */
  parent: HTMLElement
  /** Opened from the keyboard: its first item takes focus. */
  focus: boolean
  /** ← or Esc: close the flyout and give its item focus. */
  onBack: () => void
  /** The pointer reached it, so a pending switch away is called off. */
  onEnter: () => void
}

export interface MenuItem {
  key: string
  label: string
  /** Right-aligned: the time a snooze ends, the date a due choice lands on. */
  detail?: string
  icon?: React.ComponentType<React.SVGProps<SVGSVGElement>>
  iconClass?: string
  /** An icon that is not a Heroicon (a project's own). */
  iconNode?: React.ReactNode
  /** One step in, as a folder under its project. */
  indent?: boolean
  checked?: boolean
  disabled?: boolean
  danger?: boolean
  /** A menu of its own that flies out beside this one. `done` closes every menu; a pick calls it. */
  submenu?: (flyout: Flyout, done: () => void) => React.ReactNode
  onSelect?: () => void
}

export type MenuEntry = MenuItem | 'separator' | { heading: string }

interface MenuProps {
  /** The element the menu hangs from; its rectangle places the menu. */
  anchor: HTMLElement | null
  /** A right-click's pointer, in viewport pixels: the menu opens there instead of under `anchor`. */
  point?: { x: number; y: number } | null
  /** Set when this menu is another's submenu: it is placed beside that menu, not portalled. */
  flyout?: Flyout
  label: string
  items: MenuEntry[]
  onClose: () => void
  /** Extra controls under the items (a date field); its own keys are left alone. */
  footer?: React.ReactNode
  width?: number
}

const ITEM = '[role="menuitem"]:not([disabled]), [role="menuitemradio"]:not([disabled])'
/** How long the pointer rests on an item before the flyout follows it. */
const HOVER_MS = 120

interface Sub { key: string; el: HTMLElement; focus: boolean }

export default function Menu({ anchor, point = null, flyout, label, items, onClose, footer, width = 260 }: MenuProps) {
  const box = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<React.CSSProperties>({ top: -9999, left: -9999 })
  const returnTo = useRef<HTMLElement | null>(flyout ? flyout.from : typeof document !== 'undefined' ? document.activeElement as HTMLElement | null : null)
  const close = useRef(onClose)
  close.current = onClose
  const [sub, setSub] = useState<Sub | null>(null)
  const hover = useRef<ReturnType<typeof setTimeout> | null>(null)
  const later = (next: Sub | null) => {
    if (hover.current) clearTimeout(hover.current)
    hover.current = setTimeout(() => { hover.current = null; setSub(next) }, HOVER_MS)
  }
  const stay = () => { if (hover.current) { clearTimeout(hover.current); hover.current = null } }
  useEffect(() => stay, [])

  useLayoutEffect(() => {
    const height = box.current?.offsetHeight ?? 300
    if (flyout) {
      const outer = flyout.parent.getBoundingClientRect()
      const row = flyout.from.getBoundingClientRect()
      const left = outer.right - 2 + width > window.innerWidth - 8 ? Math.max(8, outer.left - width + 2) : outer.right - 2
      setPlace({ left, top: Math.max(8, Math.min(row.top - 6, window.innerHeight - height - 8)) })
      return
    }
    if (point) {
      const left = point.x + width + 8 > window.innerWidth ? Math.max(8, point.x - width) : Math.max(8, point.x)
      const below = window.innerHeight - point.y
      setPlace({ left, top: below < height + 8 && point.y > below ? Math.max(8, point.y - height) : Math.min(point.y, Math.max(8, window.innerHeight - height - 8)) })
      return
    }
    const rect = anchor?.getBoundingClientRect()
    if (!rect) { setPlace({ top: 80, left: Math.max(8, window.innerWidth - width - 16) }); return }
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))
    const below = window.innerHeight - rect.bottom
    setPlace(below < height + 12 && rect.top > below
      ? { left, top: Math.max(8, rect.top - height - 6) }
      : { left, top: rect.bottom + 6 })
  }, [anchor, point?.x, point?.y, flyout?.from, width, items.length, Boolean(footer)])

  /** This menu's own items, not a flyout's drawn inside it. */
  const own = () => Array.from(box.current?.querySelectorAll<HTMLElement>(ITEM) ?? []).filter((el) => el.parentElement === box.current)

  useEffect(() => {
    if (!flyout || flyout.focus) own()[0]?.focus()
    const back = returnTo.current
    function outside(event: PointerEvent) {
      const target = event.target as Node
      if (box.current?.contains(target) || anchor?.contains(target)) return
      close.current()
    }
    // A flyout is inside its parent's box, so the parent's listener already covers it.
    if (!flyout) document.addEventListener('pointerdown', outside, true)
    return () => {
      if (!flyout) document.removeEventListener('pointerdown', outside, true)
      // Back to where focus was, unless the choice moved it somewhere on purpose.
      if (back && document.contains(back) && (document.activeElement === document.body || box.current?.contains(document.activeElement))) back.focus({ preventScroll: true })
    }
  }, [anchor])

  function open(entry: MenuItem, el: HTMLElement, focus: boolean) {
    stay()
    setSub({ key: entry.key, el, focus })
  }

  function back() {
    stay()
    const el = sub?.el
    setSub(null)
    el?.focus({ preventScroll: true })
  }

  function keydown(event: React.KeyboardEvent) {
    // A flyout's keys are its own; they reach here only because its box is inside this one.
    if ((event.target as HTMLElement).closest('.tk-menu') !== box.current) return
    const typing = (event.target as HTMLElement).closest('input, textarea, select')
    if (event.key === 'Escape' || (flyout && event.key === 'ArrowLeft' && !typing)) {
      event.preventDefault(); event.stopPropagation()
      if (flyout) flyout.onBack(); else close.current()
      return
    }
    if (event.key === 'Tab') {
      // Tab stays inside while a footer field is here; with items only it closes.
      if (!footer) { event.preventDefault(); close.current() }
      return
    }
    if (typing) return
    const list = own()
    if (!list.length) return
    const at = list.indexOf(document.activeElement as HTMLElement)
    const go = (index: number) => { event.preventDefault(); event.stopPropagation(); stay(); setSub(null); list[(index + list.length) % list.length]?.focus() }
    if (event.key === 'ArrowDown' || event.key === 'j') go(at + 1)
    else if (event.key === 'ArrowUp' || event.key === 'k') go(at < 0 ? list.length - 1 : at - 1)
    else if (event.key === 'Home') go(0)
    else if (event.key === 'End') go(list.length - 1)
    else if (event.key === 'ArrowRight') {
      event.preventDefault(); event.stopPropagation()
      const entry = items.find((e): e is MenuItem => typeof e === 'object' && 'key' in e && e.key === list[at]?.dataset.key)
      if (entry?.submenu && list[at]) open(entry, list[at], true)
    }
    else event.stopPropagation()
  }

  const openEntry = sub ? items.find((e): e is MenuItem => typeof e === 'object' && 'key' in e && e.key === sub.key) : undefined

  if (typeof document === 'undefined') return null
  const menu = (
    <div
      ref={box} className={`tk-menu${flyout ? ' flyout' : ''}`} role="menu" aria-label={label} style={{ ...place, width }}
      onKeyDown={keydown} onContextMenu={(event) => { event.preventDefault(); event.stopPropagation() }}
      onPointerEnter={flyout?.onEnter}
    >
      {items.map((entry, index) => {
        if (entry === 'separator') return <div key={`sep-${index}`} className="tk-menu-sep" role="separator" />
        if ('heading' in entry) return <div key={`h-${index}`} className="tk-menu-heading" role="presentation">{entry.heading}</div>
        const isOpen = sub?.key === entry.key
        return (
          <button
            key={entry.key}
            data-key={entry.key}
            type="button"
            role={entry.checked === undefined ? 'menuitem' : 'menuitemradio'}
            aria-checked={entry.checked === undefined ? undefined : entry.checked}
            aria-haspopup={entry.submenu ? 'menu' : undefined}
            aria-expanded={entry.submenu ? isOpen : undefined}
            tabIndex={-1}
            disabled={entry.disabled}
            className={`tk-menu-item${entry.danger ? ' danger' : ''}${entry.indent ? ' indent' : ''}${isOpen ? ' open' : ''}`}
            onPointerEnter={(event) => {
              if (entry.disabled) return
              // The highlight follows the pointer, as keys move it, but never out of a field being typed in.
              if (!(document.activeElement as HTMLElement | null)?.closest?.('input, textarea, select')) event.currentTarget.focus({ preventScroll: true })
              if (entry.submenu) { if (!isOpen) later({ key: entry.key, el: event.currentTarget, focus: false }); else stay() }
              else if (sub) later(null)
            }}
            onClick={(event) => {
              // A click opens at once; Enter and Space (detail 0) also move focus into it.
              if (entry.submenu) { open(entry, event.currentTarget, event.detail === 0); return }
              entry.onSelect?.()
              close.current()
            }}
          >
            <span className="tk-menu-icon" aria-hidden="true">
              {entry.iconNode ?? (entry.icon ? <Hi icon={entry.icon} size={15} className={entry.iconClass} /> : entry.checked ? <Hi icon={CheckIcon} size={14} /> : null)}
            </span>
            <span className="tk-menu-label">{entry.label}</span>
            {entry.detail && <span className="tk-menu-detail">{entry.detail}</span>}
            {(entry.icon || entry.iconNode) && entry.checked && <Hi icon={CheckIcon} size={14} className="tk-menu-check" />}
            {entry.submenu && <Hi icon={ChevronRightIcon} size={12} className="tk-menu-more" />}
          </button>
        )
      })}
      {footer && <div className="tk-menu-footer">{footer}</div>}
      {sub && openEntry?.submenu && box.current && (
        <React.Fragment key={sub.key}>
          {openEntry.submenu({ from: sub.el, parent: box.current, focus: sub.focus, onBack: back, onEnter: stay }, () => close.current())}
        </React.Fragment>
      )}
    </div>
  )
  return flyout ? menu : createPortal(menu, document.body)
}
