import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ChatSummary } from './api'
import { ChatAvatar } from './Avatar'
import { displayTitle, listTime, previewText } from './format'
import { IconSearch } from './icons'

// ⌘K: jump to any conversation by typing part of a name, a number or a
// participant. Unread and pinned chats come first when nothing is typed.

function score(c: ChatSummary, q: string): number {
  if (!q) return (c.unread || c.markedUnread ? 2 : 0) + (c.pinned ? 1 : 0)
  const title = displayTitle(c.title).toLowerCase()
  if (title.startsWith(q)) return 5
  if (title.split(/\s+/).some((w) => w.startsWith(q))) return 4
  if (title.includes(q)) return 3
  if (c.participants.some((p) => (p.name || '').toLowerCase().includes(q))) return 2
  const digits = q.replace(/\D/g, '')
  if (digits.length >= 3 && c.participants.some((p) => p.handle.replace(/\D/g, '').includes(digits))) return 1
  if (c.participants.some((p) => p.handle.toLowerCase().includes(q))) return 1
  return 0
}

/** The person a chat matched through, when it was not its own name. */
function matchedVia(c: ChatSummary, q: string): string | null {
  const t = q.trim().toLowerCase()
  if (!t || displayTitle(c.title).toLowerCase().includes(t)) return null
  const p = c.participants.find((x) => (x.name || '').toLowerCase().includes(t) || x.handle.toLowerCase().includes(t))
  return p ? p.name || p.handle : null
}

export default function Switcher({ chats, onOpen, onClose }: { chats: ChatSummary[]; onOpen: (id: number) => void; onClose: () => void }) {
  const [q, setQ] = useState('')
  const [at, setAt] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useMemo(() => {
    const t = q.trim().toLowerCase()
    return chats.map((c, i) => ({ c, s: score(c, t), i })).filter((x) => !t || x.s > 0).sort((a, b) => b.s - a.s || a.i - b.i).slice(0, 8).map((x) => x.c)
  }, [chats, q])
  useEffect(() => { input.current?.focus() }, [])
  useEffect(() => { setAt(0) }, [q])
  const pick = (c: ChatSummary | undefined) => { if (c) { onClose(); onOpen(c.id) } }
  return createPortal(
    <div className="msgs-switch-scrim" onMouseDown={onClose}>
      <div className="msgs-switch" role="dialog" aria-modal="true" aria-label="Go to conversation" onMouseDown={(e) => e.stopPropagation()}>
        <label className="msgs-switch-input">
          <IconSearch size={18} stroke={1.8} aria-hidden />
          <input
            ref={input} value={q} placeholder="Go to conversation…" aria-label="Go to conversation"
            role="combobox" aria-expanded="true" aria-controls="msgs-switch-list" aria-activedescendant={list[at] ? `msgs-sw-${list[at].id}` : undefined}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setAt((n) => Math.min(list.length - 1, n + 1)) }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((n) => Math.max(0, n - 1)) }
              else if (e.key === 'Enter') { e.preventDefault(); pick(list[at]) }
              else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose() }
            }}
          />
          <kbd>esc</kbd>
        </label>
        <ul id="msgs-switch-list" role="listbox" className="msgs-switch-list">
          {list.map((c, i) => (
            <li key={c.id} id={`msgs-sw-${c.id}`} role="option" aria-selected={i === at}>
              <button type="button" className={i === at ? 'on' : ''} onMouseEnter={() => setAt(i)} onClick={() => pick(c)}>
                <ChatAvatar chat={c} size={32} />
                <span className="msgs-switch-text">
                  <span>{displayTitle(c.title)}</span>
                  <span className="muted">{matchedVia(c, q) ? `With ${matchedVia(c, q)}` : previewText(c.last)}</span>
                </span>
                <span className="msgs-switch-time">{(c.unread > 0 || c.markedUnread) && <span className="msgs-switch-dot" />}{listTime(c.last?.at)}</span>
              </button>
            </li>
          ))}
          {!list.length && <li className="msgs-list-note">No conversation matches “{q.trim()}”.</li>}
        </ul>
      </div>
    </div>,
    document.body,
  )
}
