import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { useChat, setActive, threadTitle } from './store'
import { TI } from './ui'
import { IconSearch } from './icons'
import ThreadIcon from './ThreadIcon'
import { ago } from './settle'
import { searchThreads, normalizeSearch } from './searchChats'
import { revealInSidebar } from './chatsScope'
import { useCommand } from '../useShortcuts'
import { COMMANDS, hotkeyKeys, isMac, readConfig } from '../shortcuts'
import { useSettings } from '../settings'

// T3 Code's "Search" in the chats panel: a row at the top of the panel (and
// ⌘/Ctrl+K from any page) opens a dialog that finds any chat by its name or
// where it lives, in every project, folder and shelf (searchChats.ts). The
// latest chats show before anything is typed; ↑/↓ and Enter open one.

let open = false
const subs = new Set<() => void>()
const emit = () => subs.forEach((fn) => fn())
export function openThreadSearch() { if (!open) { open = true; emit() } }
function closeThreadSearch() { if (open) { open = false; emit() } }
const useOpen = () => useSyncExternalStore((fn) => { subs.add(fn); return () => { subs.delete(fn) } }, () => open)

/** The keys that open it, as keycaps ('' when no hotkey is set). */
export function useSearchKeys(): string[] {
  const settings = useSettings()
  return useMemo(() => hotkeyKeys(readConfig().hotkeys['cmd.chatSearch'] || ''), [settings.shortcuts])
}

/** The panel's "Search" row (the shortcut is in its tooltip; New chat sits beside it, Shell.tsx). */
export function ThreadSearchButton() {
  const keys = useSearchKeys()
  const mac = isMac()
  return (
    <button type="button" className="sh-search" onClick={openThreadSearch} aria-haspopup="dialog" title={keys.length ? `Search every chat (${keys.join(mac ? '' : '+')})` : 'Search every chat'}>
      <TI icon={IconSearch} size={17} />
      <span className="sh-search-label">Search</span>
    </button>
  )
}

/** Mounted once, by App. */
export default function ThreadSearchHost({ onOpenChat }: { onOpenChat: () => void }) {
  const shown = useOpen()
  useCommand(COMMANDS.chatSearch, () => { if (open) closeThreadSearch(); else openThreadSearch() })
  if (!shown) return null
  return <SearchDialog onOpenChat={onOpenChat} />
}

function SearchDialog({ onOpenChat }: { onOpenChat: () => void }) {
  const threads = useChat((s) => s.threads)
  const projects = useChat((s) => s.projects)
  const activeId = useChat((s) => s.activeId)
  const autoDays = useChat((s) => s.prefs.autoSettleDays ?? 3)
  const [query, setQuery] = useState('')
  const [hi, setHi] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [now] = useState(() => Date.now())
  const searching = normalizeSearch(query).length > 0
  const hits = useMemo(() => searchThreads(threads, projects, query, { now, autoDays, titleOf: threadTitle }), [threads, projects, query, now, autoDays])

  // Focus goes in, and back to what had it when it closes (unless opening a chat moved it).
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    input.current?.focus({ preventScroll: true })
    return () => {
      const now = document.activeElement
      if (before && before.isConnected && (!now || now === document.body)) before.focus?.({ preventScroll: true })
    }
  }, [])
  useEffect(() => setHi(0), [query])
  useEffect(() => { list.current?.querySelector<HTMLElement>(`[data-row="${hi}"]`)?.scrollIntoView?.({ block: 'nearest' }) }, [hi])
  // Esc closes it, and takes the key so a side panel behind it stays open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      closeThreadSearch()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  const choose = (i: number) => {
    const hit = hits[i]
    if (!hit) return
    closeThreadSearch()
    revealInSidebar(hit.t)
    setActive(hit.t.id)
    onOpenChat()
  }
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(hits.length - 1, h + 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(0, h - 1)) }
    else if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); choose(hi) }
    else if (e.key === 'Tab') e.preventDefault()
  }

  return createPortal(
    <div className="ts-scrim" onPointerDown={(e) => { if (e.target === e.currentTarget) closeThreadSearch() }}>
      <div className="ts-dialog" role="dialog" aria-modal="true" aria-label="Search chats" onKeyDown={onKey}>
        <label className="ts-search">
          <TI icon={IconSearch} size={16} />
          <input
            ref={input}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search chats…"
            aria-label="Search chats"
            role="combobox"
            aria-expanded
            aria-controls="ts-list"
            aria-activedescendant={hits[hi] ? `ts-row-${hi}` : undefined}
            autoComplete="off"
            spellCheck={false}
          />
          <kbd className="ts-esc">Esc</kbd>
        </label>
        <div className="ts-list" id="ts-list" role="listbox" ref={list}>
          {hits.length === 0
            ? <div className="ts-empty">{searching ? 'No chats match.' : 'Your chats will show up here.'}</div>
            : <div className="ts-section">{searching ? 'Chats' : 'Recent chats'}</div>}
          {hits.map((hit, i) => {
            const detail = [hit.place || 'Home', hit.t.id === activeId ? 'Open now' : '', hit.shelf === 'settled' ? 'Settled' : hit.shelf === 'snoozed' ? 'Snoozed' : ''].filter(Boolean).join(' · ')
            return (
              <button
                key={hit.t.id} type="button" role="option" aria-selected={i === hi} id={`ts-row-${i}`} data-row={i}
                className={`ts-row ${i === hi ? 'on' : ''}`}
                onMouseMove={() => { if (hi !== i) setHi(i) }}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(i)}
              >
                <ThreadIcon t={hit.t} size={16} />
                <span className="ts-text">
                  <span className="ts-title">{hit.title}</span>
                  <span className="ts-detail">{detail}</span>
                </span>
                <span className="ts-time">{ago(hit.at, now)}</span>
              </button>
            )
          })}
        </div>
      </div>
    </div>,
    document.body,
  )
}
