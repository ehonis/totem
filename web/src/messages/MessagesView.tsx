import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AuthError } from '../api'
import { NAV_ICONS } from '../navIcons'
import {
  Hi, ArrowPathIcon, LockClosedIcon, MagnifyingGlassIcon, PencilSquareIcon, XMarkIcon,
} from '../icons'
import { AppleError, appleEnabled, listChats, markSeen, markUnread, searchMessages, sendReadReceipt, setPinned, type AppleStatus, type ChatSummary, type ReactionStatus, type SearchResult } from './api'
import { displayTitle, highlightParts, listTime, previewText, snippetAround } from './format'
import { draftChats, getDraft } from './drafts'
import { onMessagesChanged, onLiveState } from './live'
import { pushError, pushSuccess, pushToast } from '../toast'
import Thread from './Thread'
import NewMessage from './NewMessage'
import Switcher from './Switcher'
import { ChatAvatar } from './Avatar'
import { IconChecks, IconMail, IconMailOpened, IconPinFilled, IconPinnedOff } from './icons'
import './messages.css'

// Messages from the Mac the bridge runs on: the owner's iMessage and SMS
// history, read from chat.db, and replies sent through the Messages app.
// Two panes on a desktop (conversations | thread), one on a phone, where
// opening a thread pushes a history entry so Back returns to the list.
// Changes arrive over a live stream (live.ts); the poll is only a fallback.

const LIST_POLL_LIVE_MS = 60_000
const LIST_POLL_FALLBACK_MS = 15_000

/** ?chat=<id> on /messages opens that conversation (kept by buildPath in router.ts). */
function chatFromUrl(): number | null {
  const v = new URLSearchParams(window.location.search).get('chat')
  return v && /^\d+$/.test(v) ? Number(v) : null
}

function writeChatToUrl(id: number | null, push: boolean) {
  const url = new URL(window.location.href)
  if (id === null) url.searchParams.delete('chat')
  else url.searchParams.set('chat', String(id))
  const path = url.pathname + url.search + url.hash
  if (path === window.location.pathname + window.location.search + window.location.hash) return
  if (push) window.history.pushState({ ...(window.history.state || {}), msgChat: id }, '', path)
  else window.history.replaceState(window.history.state, '', path)
}

interface Props {
  status: AppleStatus | null
  onRefreshStatus: () => Promise<void> | void
  onAuthError: () => void
  narrow: boolean
  /** A thread (or New message) fills the screen on a phone; the shell hides its bar. */
  onDetailChange?: (open: boolean) => void
}

export default function MessagesView({ status, onRefreshStatus, onAuthError, narrow, onDetailChange }: Props) {
  // Whether Totem can react is learned from the helper in the background: read it
  // again when the tab opens, and once more while the bridge is still checking.
  const checking = !!status?.reactions?.checking
  useEffect(() => { void onRefreshStatus() }, [])
  useEffect(() => {
    if (!checking) return
    const t = setTimeout(() => { void onRefreshStatus() }, 4000)
    return () => clearTimeout(t)
  }, [checking, status])
  if (!status) return <div className="msgs-state"><p className="muted">Checking Messages on this Mac…</p></div>
  if (!appleEnabled(status)) {
    return (
      <StatePanel icon={NAV_ICONS.messages} title="Messages is off">
        <p>Totem reads Messages only when it runs on a Mac with <code>APPLE_ENABLED=true</code> set.</p>
        {status.detail && <p className="muted">{status.detail}</p>}
      </StatePanel>
    )
  }
  const source = status.sources?.messages
  if (source?.state === 'no-access') return <NoAccess detail={source.detail} onRetry={onRefreshStatus} />
  if (source?.state === 'missing' || source?.state === 'error') {
    return (
      <StatePanel icon={NAV_ICONS.messages} title="Messages isn't readable">
        <p>{source.detail || 'Totem could not open the Messages database on this Mac.'}</p>
        <RetryButton onRetry={onRefreshStatus} />
      </StatePanel>
    )
  }
  return <Messages onAuthError={onAuthError} narrow={narrow} onRefreshStatus={onRefreshStatus} onDetailChange={onDetailChange} reactions={status.reactions} />
}

function StatePanel({ icon, title, children }: { icon: React.ComponentType<React.SVGProps<SVGSVGElement>>; title: string; children: React.ReactNode }) {
  return (
    <div className="msgs-state">
      <div className="msgs-state-card">
        <Hi icon={icon} size={26} className="msgs-state-icon" />
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  )
}

function RetryButton({ onRetry }: { onRetry: () => Promise<void> | void }) {
  const [busy, setBusy] = useState(false)
  return (
    <button type="button" className="btn" disabled={busy} onClick={async () => { setBusy(true); try { await onRetry() } finally { setBusy(false) } }}>
      <Hi icon={ArrowPathIcon} size={15} />{busy ? 'Checking…' : 'Check again'}
    </button>
  )
}

function NoAccess({ detail, onRetry }: { detail?: string; onRetry: () => Promise<void> | void }) {
  return (
    <StatePanel icon={LockClosedIcon} title="Totem needs Full Disk Access">
      <p>macOS keeps Messages behind Full Disk Access, and the process running Totem doesn't have it yet.</p>
      {detail && <p className="msgs-state-fix">{detail}</p>}
      <RetryButton onRetry={onRetry} />
    </StatePanel>
  )
}

const isUnread = (c: ChatSummary) => c.unread > 0 || !!c.markedUnread
/** ⌘N reaches the page only in the desktop app; a browser keeps it for a new window. */
const inDesktopApp = () => typeof document !== 'undefined' && !!document.documentElement.dataset.desktop

function Messages({ onAuthError, narrow, onRefreshStatus, onDetailChange, reactions }: { onAuthError: () => void; narrow: boolean; onRefreshStatus: () => Promise<void> | void; onDetailChange?: (open: boolean) => void; reactions?: ReactionStatus }) {
  const [selected, setSelected] = useState<number | null>(chatFromUrl)
  const [landOn, setLandOn] = useState<{ chat: number; id: number } | null>(null)
  const [composing, setComposing] = useState(false)
  const [query, setQuery] = useState('')
  const [chats, setChats] = useState<ChatSummary[] | null>(null)
  const [found, setFound] = useState<SearchResult[]>([])
  const [listError, setListError] = useState<AppleError | Error | null>(null)
  const [live, setLive] = useState(false)
  const [menu, setMenu] = useState<{ chat: ChatSummary; x: number; y: number } | null>(null)
  const [drafts, setDrafts] = useState(() => draftChats())
  const [switcher, setSwitcher] = useState(false)
  const seq = useRef(0)
  const searchRef = useRef<HTMLInputElement>(null)

  const fail = useCallback((e: unknown) => {
    if (e instanceof AuthError) { onAuthError(); return true }
    return false
  }, [onAuthError])

  const loadList = useCallback((q: string) => {
    const mine = ++seq.current
    setDrafts(draftChats())
    // The whole list, always: search filters it here, and search hits need every chat's picture.
    listChats()
      .then((list) => { if (mine === seq.current) { setChats(list); setListError(null) } })
      .catch((e) => { if (!fail(e) && mine === seq.current) setListError(e) })
    if (q.trim().length >= 2) {
      searchMessages(q)
        .then((r) => { if (mine === seq.current) setFound(r.slice(0, 30)) })
        .catch(() => { if (mine === seq.current) setFound([]) })
    } else {
      setFound([])
    }
  }, [fail])
  const queryRef = useRef(query)
  queryRef.current = query
  const reload = useCallback(() => loadList(queryRef.current), [loadList])

  // Search a beat after the last key; the first load is immediate.
  const first = useRef(true)
  useEffect(() => {
    if (first.current) { first.current = false; loadList(query); return }
    const t = setTimeout(() => loadList(query), 250)
    return () => clearTimeout(t)
  }, [query, loadList])

  useEffect(() => onLiveState(setLive), [])
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null
    // A burst of changes (a group chat in full flow) is one list read.
    const off = onMessagesChanged(() => { if (!t) t = setTimeout(() => { t = null; reload() }, 200) })
    return () => { off(); if (t) clearTimeout(t) }
  }, [reload])
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') reload() }, live ? LIST_POLL_LIVE_MS : LIST_POLL_FALLBACK_MS)
    return () => clearInterval(t)
  }, [live, reload])

  // Back/Forward (and a phone's swipe back) move between list and thread.
  useEffect(() => {
    const onPop = () => { setSelected(chatFromUrl()); setComposing(false) }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  // A desktop with nothing chosen opens the newest conversation, as Messages does.
  useEffect(() => {
    if (!narrow && selected === null && !composing && !query && chats?.length) {
      setSelected(chats[0].id)
      writeChatToUrl(chats[0].id, false)
    }
  }, [narrow, selected, composing, query, chats])

  const showingDetail = composing || selected !== null
  useEffect(() => { onDetailChange?.(narrow && showingDetail) }, [narrow, showingDetail, onDetailChange])
  useEffect(() => () => onDetailChange?.(false), [onDetailChange])

  const open = (id: number, at: number | null = null) => {
    setComposing(false)
    setLandOn(at ? { chat: id, id: at } : null)
    setSelected(id)
    writeChatToUrl(id, narrow && selected === null)
  }
  const back = () => {
    if (window.history.state?.msgChat) { window.history.back(); return }
    setSelected(null)
    setComposing(false)
    writeChatToUrl(null, false)
  }
  const startNew = () => {
    setComposing(true)
    if (narrow) { setSelected(null); writeChatToUrl(null, false) }
  }
  // The phone's top bar asks for a new message this way (App.tsx).
  const startNewRef = useRef(startNew)
  startNewRef.current = startNew
  useEffect(() => {
    const on = () => startNewRef.current()
    window.addEventListener('totem:new-message', on)
    return () => window.removeEventListener('totem:new-message', on)
  }, [])

  const togglePin = async (c: ChatSummary, on: boolean) => {
    setChats((list) => list?.map((x) => (x.id === c.id ? { ...x, pinned: on } : x)) || list)
    try { await setPinned(c.id, on) } catch (e) { if (!fail(e)) setListError(e as Error) }
    reload()
  }
  const toggleUnread = async (c: ChatSummary) => {
    const unread = isUnread(c)
    setChats((list) => list?.map((x) => (x.id === c.id ? { ...x, markedUnread: !unread, unread: unread ? 0 : x.unread } : x)) || list)
    try {
      if (unread) await markSeen(c.id, c.lastId || 0)
      else await markUnread(c.id, true)
    } catch (e) { fail(e) }
    reload()
  }

  const receipting = useRef(new Set<number>())
  const readReceipt = async (c: ChatSummary) => {
    if (receipting.current.has(c.id)) return
    receipting.current.add(c.id)
    pushToast('Sending read receipt…', 'info')
    try {
      await sendReadReceipt(c.id)
      pushSuccess('Read receipt sent')
    } catch (e) { if (!fail(e)) pushError(e instanceof Error ? e.message : String(e)) }
    receipting.current.delete(c.id)
    reload()
  }

  // Keyboard: ⌥↑/⌥↓ move between conversations, ⌘/Ctrl+F searches, ⌘/Ctrl+N starts one.
  const ordered = chats ? [...chats.filter((c) => c.pinned), ...chats.filter((c) => !c.pinned)] : []
  const orderedRef = useRef(ordered)
  orderedRef.current = ordered
  const selectedRef = useRef(selected)
  selectedRef.current = selected
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"][aria-modal="true"], .msgs-lightbox')) return
      const mod = e.metaKey || e.ctrlKey
      const typing = (e.target as HTMLElement | null)?.closest?.('textarea, input, [contenteditable="true"]')
      // In a text box ⌥↑/⌥↓ move the caret, as macOS does; only outside one do they switch chats.
      if (e.altKey && !mod && !typing && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        const list = orderedRef.current
        if (!list.length) return
        e.preventDefault()
        const at = list.findIndex((c) => c.id === selectedRef.current)
        const next = list[Math.max(0, Math.min(list.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))]
        if (next) open(next.id)
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setSwitcher(true)
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'n' && !narrow) {
        e.preventDefault()
        startNewRef.current()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (listError instanceof AppleError && listError.code === 'no_access') {
    return <NoAccess detail={listError.message} onRetry={async () => { await onRefreshStatus(); reload() }} />
  }

  const summary = chats?.find((c) => c.id === selected) || null
  const q = query.trim().toLowerCase()
  const matches = !q || !chats ? chats : chats.filter((c) => c.title.toLowerCase().includes(q) || c.identifier.toLowerCase().includes(q)
    || c.participants.some((p) => p.handle.toLowerCase().includes(q) || (p.name || '').toLowerCase().includes(q)))
  const pins = chats?.filter((c) => c.pinned) || []
  const rest = chats?.filter((c) => !c.pinned) || []
  const searching = !!query.trim()

  return (
    <div className={`msgs ${showingDetail ? 'has-detail' : ''}`}>
      <section className="msgs-list" aria-label="Conversations">
        <header className="msgs-list-head">
          <h1>Messages</h1>
          <button type="button" className="msgs-icon-btn" onClick={startNew} title={inDesktopApp() ? 'New message (⌘N)' : 'New message'} aria-label="New message">
            <Hi icon={PencilSquareIcon} size={20} />
          </button>
        </header>
        <div className="msgs-search">
          <Hi icon={MagnifyingGlassIcon} size={16} />
          <input
            ref={searchRef}
            type="search" value={query} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') setQuery('') }}
            placeholder="Search" aria-label="Search conversations and messages"
          />
          {query && (
            <button type="button" onClick={() => setQuery('')} aria-label="Clear search"><Hi icon={XMarkIcon} size={15} /></button>
          )}
        </div>
        <div className="msgs-list-scroll">
          {listError && <p className="msgs-inline-error" role="alert">{listError.message}</p>}
          {chats === null && !listError && <ListSkeleton />}
          {chats && chats.length === 0 && !searching && (
            <p className="msgs-list-note">
              No conversations on this Mac yet. Turn on Messages in iCloud (Messages → Settings → iMessage) to bring your history over.
            </p>
          )}
          {searching && matches && matches.length === 0 && !found.length && <p className="msgs-list-note">Nothing matches “{query.trim()}”.</p>}
          {!searching && pins.length > 0 && (
            <div className="msgs-pins" role="list" aria-label="Pinned">
              {pins.map((c) => (
                <button
                  type="button" role="listitem" key={c.id}
                  className={`msgs-pin ${c.id === selected && !composing ? 'on' : ''} ${isUnread(c) ? 'unread' : ''}`}
                  onClick={() => open(c.id)}
                  onContextMenu={(e) => { e.preventDefault(); setMenu({ chat: c, x: e.clientX, y: e.clientY }) }}
                  aria-label={`${displayTitle(c.title)}${isUnread(c) ? ', unread' : ''}`}
                >
                  <span className="msgs-pin-face"><ChatAvatar chat={c} size={narrow ? 60 : 54} />{isUnread(c) && <span className="msgs-pin-dot" />}</span>
                  <span className="msgs-pin-name">{c.isGroup ? displayTitle(c.title) : displayTitle(c.title).split(/\s+/)[0]}</span>
                </button>
              ))}
            </div>
          )}
          {matches && (searching ? matches : rest).length > 0 && (
            <>
              {searching && <h2 className="msgs-section">Conversations</h2>}
              <ul className="msgs-rows">
                {(searching ? matches! : rest).map((c) => (
                  <ChatRow
                    key={c.id} chat={c} active={c.id === selected && !composing} draft={c.id !== selected && drafts.has(String(c.id)) ? getDraft(c.id) : null}
                    onOpen={() => open(c.id)}
                    onMenu={(x, y) => setMenu({ chat: c, x, y })}
                  />
                ))}
              </ul>
            </>
          )}
          {found.length > 0 && (
            <>
              <h2 className="msgs-section">Messages</h2>
              <ul className="msgs-rows">
                {found.map((r) => {
                  const c = chats?.find((x) => x.id === r.chatId)
                  return (
                    <li key={r.messageId}>
                      <button type="button" className="msgs-row msgs-hit" onClick={() => open(r.chatId, r.messageId)}>
                        <span className="msgs-row-dot" aria-hidden />
                        {c ? <ChatAvatar chat={c} size={40} /> : <span className="msgs-avatar" style={{ width: 40, height: 40 }} />}
                        <span className="msgs-row-main">
                          <span className="msgs-row-top">
                            <span className="msgs-row-title">{displayTitle(r.chat)}</span>
                            <span className="msgs-row-time">{listTime(r.at)}</span>
                          </span>
                          <span className="msgs-row-preview">
                            {r.fromMe ? 'You: ' : c?.isGroup && r.sender ? `${r.sender.split(/\s+/)[0]}: ` : ''}
                            {highlightParts(snippetAround(r.text, query), query).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <React.Fragment key={i}>{p.text}</React.Fragment>))}
                          </span>
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </>
          )}
        </div>
      </section>
      <section className="msgs-detail" aria-label={composing ? 'New message' : 'Conversation'}>
        {composing ? (
          <NewMessage
            chats={chats || []}
            narrow={narrow}
            onAuthError={onAuthError}
            onCancel={narrow ? back : () => setComposing(false)}
            onOpenChat={(id) => open(id)}
            onSent={(chatId) => {
              reload()
              if (chatId !== null) open(chatId)
            }}
          />
        ) : selected !== null ? (
          <Thread
            key={`${selected}:${landOn?.chat === selected ? landOn.id : ''}`}
            chatId={selected}
            summary={summary}
            narrow={narrow}
            landOn={landOn?.chat === selected ? landOn.id : null}
            onBack={back}
            onAuthError={onAuthError}
            onChanged={reload}
            onTogglePin={summary ? (on) => togglePin(summary, on) : undefined}
            reactions={reactions}
            onRefreshStatus={onRefreshStatus}
          />
        ) : (
          <div className="msgs-detail-empty muted">Choose a conversation.</div>
        )}
      </section>
      {switcher && chats && <Switcher chats={ordered} onOpen={(id) => open(id)} onClose={() => setSwitcher(false)} />}
      {menu && (
        <RowMenu
          x={menu.x} y={menu.y} onClose={() => setMenu(null)}
          items={[
            { label: menu.chat.pinned ? 'Unpin' : 'Pin', icon: menu.chat.pinned ? IconPinnedOff : IconPinFilled, run: () => togglePin(menu.chat, !menu.chat.pinned) },
            ...(reactions?.available && menu.chat.receiptDue ? [{ label: 'Send Read Receipt', icon: IconChecks, run: () => void readReceipt(menu.chat) }] : []),
            { label: isUnread(menu.chat) ? 'Mark as Read' : 'Mark as Unread', icon: isUnread(menu.chat) ? IconMailOpened : IconMail, run: () => toggleUnread(menu.chat) },
          ]}
        />
      )}
    </div>
  )
}

function ListSkeleton() {
  return (
    <div className="msgs-list-skeleton" role="status" aria-label="Loading conversations">
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div key={i}><span className="sk-avatar" /><span className="sk-lines"><span style={{ width: `${50 + (i * 13) % 30}%` }} /><span style={{ width: `${70 + (i * 7) % 25}%` }} /></span></div>
      ))}
    </div>
  )
}

function ChatRow({ chat, active, draft, onOpen, onMenu }: { chat: ChatSummary; active: boolean; draft: string | null; onOpen: () => void; onMenu: (x: number, y: number) => void }) {
  const unread = isUnread(chat)
  const press = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pressed = useRef(false)
  // Long-press on a touch screen opens the same menu as a right-click.
  const onTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0]
    pressed.current = false
    press.current = setTimeout(() => { pressed.current = true; onMenu(t.clientX, t.clientY) }, 500)
  }
  const cancel = () => { if (press.current) clearTimeout(press.current); press.current = null }
  return (
    <li>
      <button
        type="button" className={`msgs-row ${active ? 'on' : ''} ${unread ? 'unread' : ''}`}
        onClick={(e) => { if (pressed.current) { e.preventDefault(); pressed.current = false; return } onOpen() }}
        onContextMenu={(e) => { e.preventDefault(); onMenu(e.clientX, e.clientY) }}
        onTouchStart={onTouchStart} onTouchEnd={cancel} onTouchMove={cancel}
        aria-current={active ? 'true' : undefined}
        aria-label={`${displayTitle(chat.title)}${unread ? `, ${chat.unread || ''} unread` : ''}`}
      >
        <span className="msgs-row-dot" aria-hidden>{unread && <span />}</span>
        <ChatAvatar chat={chat} size={42} />
        <span className="msgs-row-main">
          <span className="msgs-row-top">
            <span className="msgs-row-title">{displayTitle(chat.title)}</span>
            <span className="msgs-row-time">{listTime(chat.last?.at)}</span>
          </span>
          <span className="msgs-row-bottom">
            <span className="msgs-row-preview">
              {draft ? <><span className="msgs-draft">Draft:</span> {draft}</> : previewText(chat.last)}
            </span>
          </span>
        </span>
      </button>
    </li>
  )
}

interface MenuItem { label: string; icon: React.ComponentType<any>; run: () => void }

function RowMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.querySelector('button')?.focus()
    const close = (e: Event) => { if (!ref.current?.contains(e.target as Node)) onClose() }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); onClose() } }
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('keydown', key)
    window.addEventListener('resize', onClose)
    return () => { document.removeEventListener('pointerdown', close, true); document.removeEventListener('keydown', key); window.removeEventListener('resize', onClose) }
  }, [onClose])
  const left = Math.min(x, window.innerWidth - 200)
  const top = Math.min(y, window.innerHeight - items.length * 40 - 16)
  return createPortal(
    <div ref={ref} className="msgs-menu" role="menu" style={{ left, top }}>
      {items.map((it) => (
        <button key={it.label} type="button" role="menuitem" onClick={() => { onClose(); it.run() }}>
          <it.icon size={16} stroke={1.7} aria-hidden />{it.label}
        </button>
      ))}
    </div>,
    document.body,
  )
}
