import React, { useCallback, useEffect, useRef, useState } from 'react'
import { AuthError, getNote, getSearchDoc, searchEverything, searchResultAsContext, type SearchHit, type SearchResponse } from '../api'
import { useChat, setActive, openProject, threadTitle } from '../chat/store'
import { queueContext } from '../chat/pendingContext'
import { useDismiss } from '../chat/ui'
import type { Attachment } from '../chat/types'
import type { NavTarget } from '../router'
import { hitLanding, requestLanding } from '../landing'
import { dayWords } from '../search/day'
import { addOpened, addSearch, dropSearch, lookUp, pickRecent, readRecents, saveRecents, settleOpened, type RecentItem, type Recents } from '../search/recents'
import { pushError } from '../toast'
import { walkRows } from '../walkRows'
import Markdown from './Markdown'
import TotemsIcon from './TotemsIcon'
import {
  Hi, MagnifyingGlassIcon, BookOpenIcon, ChatBubbleLeftRightIcon, CheckCircleIcon,
  ClipboardIcon, FolderIcon, ArrowTopRightOnSquareIcon, ChevronDownIcon, ChevronRightIcon, ClockIcon, PlusIcon, XMarkIcon,
} from '../icons'
import './search.css'

// Highlight markers from search/index.ts.
const MARK_START = '\u0002'
const MARK_END = '\u0003'

type IconType = React.ComponentType<React.SVGProps<SVGSVGElement>>
const KINDS: { id: string; label: string; icon: IconType }[] = [
  { id: 'note', label: 'Memory', icon: BookOpenIcon },
  { id: 'chat', label: 'Chats', icon: ChatBubbleLeftRightIcon },
  { id: 'task', label: 'Tasks', icon: CheckCircleIcon },
  { id: 'list', label: 'Lists', icon: ClipboardIcon },
  { id: 'project', label: 'Projects', icon: FolderIcon },
  { id: 'totem', label: 'Totems', icon: TotemsIcon },
]
// The bridge still finds kinds this page has nowhere to open; ask only for these.
const KIND_IDS = KINDS.map((k) => k.id)
const kindOf = (id: string) => KINDS.find((k) => k.id === id)
const noneOpened = (kinds: string[]) => `Nothing you opened lately is in ${KINDS.filter((k) => kinds.includes(k.id)).map((k) => k.label).join(' or ')}.`

/** Text with search highlights as <mark>. */
function Marked({ text }: { text?: string }) {
  if (!text) return null
  const out: React.ReactNode[] = []
  text.split(MARK_START).forEach((chunk, i) => {
    if (i === 0) { out.push(chunk); return }
    const [hit, ...rest] = chunk.split(MARK_END)
    out.push(<mark key={i}>{hit}</mark>, rest.join(''))
  })
  return <>{out}</>
}

function readQuery() {
  return new URLSearchParams(window.location.search).get('q') || ''
}

interface SearchViewProps {
  onAuthError: () => void
  onNavigate: (target: NavTarget) => void
}

export default function SearchView({ onAuthError, onNavigate }: SearchViewProps) {
  const [query, setQuery] = useState(readQuery)
  const [kinds, setKinds] = useState<string[]>([])
  const [res, setRes] = useState<SearchResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState('')
  const [tries, setTries] = useState(0)
  const [recents, setRecents] = useState<Recents>(() => readRecents(localStorage))
  const input = useRef<HTMLInputElement>(null)
  const seq = useRef(0)

  // Read again each time, so another window's searches are not written over.
  const remember = useCallback((change: (r: Recents) => Recents) => setRecents(saveRecents(localStorage, change(readRecents(localStorage)))), [])

  useEffect(() => { input.current?.focus() }, [])

  // Search as you type, a beat after the last key. A stale reply never
  // overwrites a newer one.
  useEffect(() => {
    const q = query.trim()
    const url = new URL(window.location.href)
    if (q) url.searchParams.set('q', q)
    else url.searchParams.delete('q')
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
    const mine = ++seq.current
    setFailed('')
    if (!q) { setRes(null); setLoading(false); return }
    setLoading(true)
    const t = setTimeout(() => {
      searchEverything(q, kinds.length ? kinds : KIND_IDS)
        .then((r) => { if (mine === seq.current) setRes(r) })
        .catch((e) => {
          if (e instanceof AuthError) onAuthError()
          else if (mine === seq.current) { setRes(null); setFailed(e.message || 'Totem didn’t answer.') }
        })
        .finally(() => { if (mine === seq.current) setLoading(false) })
    }, 140)
    return () => clearTimeout(t)
  }, [query, kinds, tries, onAuthError])

  const toggleKind = (id: string) => setKinds((k) => (k.includes(id) ? k.filter((x) => x !== id) : [...k, id]))

  // Counts what he did since: a recent item still being looked up opens only if nothing.
  const did = useRef(0)
  const open = useCallback((hit: RecentItem) => {
    did.current += 1
    const t = hit.target || {}
    // The view it opens scrolls to the item that matched and flashes it (landing.ts).
    const land = hitLanding(t)
    if (land) requestLanding(land.kind, land.id, land.extra)
    if (t.tab === 'chat' && t.thread) { setActive(t.thread); onNavigate('chat'); return }
    if (t.tab === 'chat' && t.project) { openProject(t.project); onNavigate('chat'); return }
    if (t.tab === 'brain' && t.path) { onNavigate({ tab: 'brain', hash: t.path }); return }
    if (t.tab === 'totems' && t.totem) {
      window.history.replaceState(window.history.state, '', `/totems?totem=${encodeURIComponent(t.totem)}`)
      onNavigate('totems')
      return
    }
    onNavigate({ tab: t.tab, app: t.app })
  }, [onNavigate])

  // A result he opened: it and the words that found it are worth offering again.
  const opened = useCallback((hit: SearchHit) => remember((r) => addOpened(addSearch(r, query), hit)), [remember, query])

  // What each recent item is now, asked once a visit: a deleted one leaves the list
  // before he can click it, and a note's section that moved is opened where it is.
  const looked = useRef(new Map<string, Promise<RecentItem | null>>())
  const lookAgain = useCallback((item: RecentItem) => {
    const asked = looked.current.get(item.id) ?? lookUp(item, { doc: getSearchDoc, note: getNote })
    looked.current.set(item.id, asked)
    return asked
  }, [])
  const showRecents = !query.trim()
  useEffect(() => {
    if (!showRecents) return
    for (const item of readRecents(localStorage).opened) {
      if (looked.current.has(item.id)) continue
      void lookAgain(item).then((now) => { if (JSON.stringify(now) !== JSON.stringify(item)) remember((r) => settleOpened(r, item.id, now)) })
    }
    return () => { did.current += 1 }
  }, [showRecents, lookAgain, remember])
  const reopen = useCallback(async (item: RecentItem) => {
    const mine = ++did.current
    // Settings opens over this page, which stays drawn under it: only the address says he left.
    const now = await pickRecent(item, lookAgain(item), () => mine === did.current && window.location.pathname === '/search')
    if (!now) return
    remember((r) => addOpened(settleOpened(r, item.id, now), now))
    open(now)
  }, [lookAgain, remember, open])

  // Save the result as a text attachment and hand it to the composer of the
  // chosen chat (null: a new chat on Home).
  const addToChat = useCallback(async (hit: SearchHit, threadId: string | null) => {
    try {
      const { attachment } = (await searchResultAsContext(hit.id)) as { attachment: Attachment }
      queueContext(attachment)
      if (threadId) setActive(threadId)
      else openProject(null)
      onNavigate('chat')
    } catch (e: any) {
      if (e instanceof AuthError) onAuthError()
      else pushError(e.message)
    }
  }, [onAuthError, onNavigate])

  const q = query.trim()
  const results = res?.results || []
  const total = KIND_IDS.reduce((n, id) => n + (res?.counts?.[id] || 0), 0)

  return (
    <div className="view search-view" onKeyDown={walkRows}>
      <div className="search-box">
        <Hi icon={MagnifyingGlassIcon} size={18} className="search-box-icon" />
        <input
          ref={input}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setQuery('')
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) remember((r) => addSearch(r, query))
          }}
          placeholder="Search memory, chats, tasks, lists…"
          aria-label="Search everything"
          autoComplete="off"
          spellCheck={false}
        />
        {query && (
          <button type="button" className="search-clear" onClick={() => { setQuery(''); input.current?.focus() }} aria-label="Clear">
            <Hi icon={XMarkIcon} size={16} />
          </button>
        )}
      </div>

      <div className="search-kinds" role="group" aria-label="Filter by kind">
        {KINDS.map((k) => {
          const n = res?.counts?.[k.id] || 0
          const on = kinds.includes(k.id)
          return (
            <button key={k.id} type="button" className={`search-kind${on ? ' on' : ''}${q && !n && !on ? ' zero' : ''}`} onClick={() => toggleKind(k.id)} aria-pressed={on}>
              <Hi icon={k.icon} size={14} />
              {k.label}
              {q && n > 0 && <span className="search-kind-n">{n}</span>}
            </button>
          )
        })}
      </div>

      {!q && (
        <RecentLists
          recents={recents}
          kinds={kinds}
          onSearch={(words) => { setQuery(words); input.current?.focus() }}
          onOpen={reopen}
          onChange={(change) => { did.current += 1; remember(change) }}
        />
      )}
      {q && loading && !res && <p className="muted search-hint" role="status">Searching…</p>}
      {q && failed && (
        <div className="search-failed" role="alert">
          <p>Couldn’t search: {failed}</p>
          <button type="button" className="btn sm" onClick={() => setTries((n) => n + 1)}>Try again</button>
        </div>
      )}
      {q && res && !results.length && !loading && <p className="muted search-hint">Nothing matches “{q}”.</p>}
      {res?.loose && results.length > 0 && <p className="muted search-hint">Nothing has every word, so these match some of them.</p>}

      <ol className={`search-results${loading ? ' loading' : ''}`}>
        {results.map((hit) => (
          <ResultCard key={hit.id} hit={hit} onOpen={() => { opened(hit); open(hit) }} onRead={() => opened(hit)} onAddToChat={(threadId) => addToChat(hit, threadId)} onAuthError={onAuthError} />
        ))}
      </ol>
      {res && total > results.length && <p className="muted search-hint">Showing the top {results.length} of {total}. Add a word or pick a kind to narrow it down.</p>}
    </div>
  )
}

/** Before a search: the last searches and the last things opened, or what the page is for. */
function RecentLists({ recents, kinds, onSearch, onOpen, onChange }: {
  recents: Recents
  kinds: string[]
  onSearch: (words: string) => void
  onOpen: (item: RecentItem) => void
  onChange: (change: (r: Recents) => Recents) => void
}) {
  const { searches } = recents
  const all = recents.opened.filter((x) => kindOf(x.kind))
  const opened = all.filter((x) => !kinds.length || kinds.includes(x.kind))
  if (!searches.length && !all.length) {
    return (
      <div className="search-empty">
        <Hi icon={MagnifyingGlassIcon} size={28} />
        <h1>Find anything you’ve kept</h1>
        <p>Your last searches and what you opened from them will be here.</p>
      </div>
    )
  }
  return (
    <div className="search-recents">
      {searches.length > 0 && (
        <section aria-labelledby="search-recent-searches">
          <header>
            <h2 id="search-recent-searches">Recent searches</h2>
            <button type="button" className="search-forget" aria-label="Clear recent searches" onClick={() => onChange((r) => ({ ...r, searches: [] }))}>Clear</button>
          </header>
          <ul>
            {searches.map((words) => (
              <li key={words}>
                <button type="button" className="search-recent" data-row title={words} onClick={() => onSearch(words)}>
                  <Hi icon={ClockIcon} size={16} />
                  <span className="search-recent-title">{words}</span>
                </button>
                <button type="button" className="search-recent-x" aria-label={`Remove “${words}”`} onClick={() => onChange((r) => dropSearch(r, words))}><Hi icon={XMarkIcon} size={14} /></button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {opened.length > 0 && (
        <section aria-labelledby="search-recent-opened">
          <header>
            <h2 id="search-recent-opened">Recently opened</h2>
            <button type="button" className="search-forget" aria-label="Clear recently opened" onClick={() => onChange((r) => ({ ...r, opened: [] }))}>Clear</button>
          </header>
          <ul>
            {opened.map((item) => {
              const kind = kindOf(item.kind)!
              return (
                <li key={item.id}>
                  <button type="button" className="search-recent" data-row title={item.title} onClick={() => onOpen(item)}>
                    <Hi icon={kind.icon} size={16} />
                    <span className="search-recent-title">{item.title}</span>
                    <span className="search-recent-kind">{kind.label}</span>
                  </button>
                  <button type="button" className="search-recent-x" aria-label={`Remove “${item.title}”`} onClick={() => onChange((r) => settleOpened(r, item.id, null))}><Hi icon={XMarkIcon} size={14} /></button>
                </li>
              )
            })}
          </ul>
        </section>
      )}
      {all.length > 0 && !opened.length && <p className="muted search-hint">{noneOpened(kinds)}</p>}
    </div>
  )
}

function ResultCard({ hit, onOpen, onRead, onAddToChat, onAuthError }: {
  hit: SearchHit
  onOpen: () => void
  /** Its full text is on screen, which is opening it too. */
  onRead: () => void
  onAddToChat: (threadId: string | null) => void
  onAuthError: () => void
}) {
  const kind = kindOf(hit.kind)
  const [expanded, setExpanded] = useState(false)
  const [full, setFull] = useState<{ body: string; location: string } | null>(null)

  async function toggle() {
    if (!expanded && !full) {
      try { setFull(await getSearchDoc(hit.id)) }
      catch (e: any) { if (e instanceof AuthError) return onAuthError(); pushError(e.message); return }
    }
    if (!expanded) onRead()
    setExpanded((x) => !x)
  }

  return (
    <li className="search-hit">
      <div className="search-hit-head">
        <span className="search-hit-kind" title={kind?.label}>{kind && <Hi icon={kind.icon} size={14} />}{kind?.label || hit.kind}</span>
        <button type="button" className="search-hit-title" data-row aria-expanded={expanded} onClick={toggle}>
          <Marked text={hit.titleMarked || hit.title} />
        </button>
        {hit.date && <span className="search-hit-date">{dayWords(hit.date)}</span>}
      </div>
      {!expanded && hit.snippet && <p className="search-hit-snippet"><Marked text={hit.snippet} /></p>}
      {expanded && full && (
        <div className="search-hit-full">
          <div className="search-hit-loc">{full.location}</div>
          <Markdown text={full.body} />
        </div>
      )}
      <div className="search-hit-actions">
        <button type="button" className="btn ghost sm" onClick={toggle}>
          <Hi icon={expanded ? ChevronDownIcon : ChevronRightIcon} size={14} /> {expanded ? 'Less' : 'Full text'}
        </button>
        <button type="button" className="btn ghost sm" onClick={onOpen}>
          <Hi icon={ArrowTopRightOnSquareIcon} size={14} /> Open
        </button>
        <AddToChat onPick={onAddToChat} />
      </div>
    </li>
  )
}

/** "Add to chat": a new chat, or one of the recent ones. */
function AddToChat({ onPick }: { onPick: (threadId: string | null) => void }) {
  const threads = useChat((s) => s.threads)
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  useDismiss(open, ref, useCallback(() => setOpen(false), []))

  const f = filter.trim().toLowerCase()
  const recent = threads
    .filter((t) => t.kind !== 'temporary' && t.messages?.length)
    .filter((t) => !f || threadTitle(t).toLowerCase().includes(f))
    .slice(0, 8)
  const pick = (id: string | null) => { setOpen(false); setFilter(''); onPick(id) }

  return (
    <div className="search-add" ref={ref}>
      <button type="button" className="btn sm" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <Hi icon={PlusIcon} size={14} /> Add to chat
      </button>
      {open && (
        <div className="search-add-menu" role="menu">
          <button type="button" role="menuitem" className="search-add-new" onClick={() => pick(null)}>
            <Hi icon={PlusIcon} size={14} /> New chat
          </button>
          {threads.length > 0 && (
            <input
              className="search-add-filter"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Find a chat…"
              autoFocus
              onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); if (e.key === 'Enter' && recent[0]) pick(recent[0].id) }}
            />
          )}
          {recent.map((t) => (
            <button key={t.id} type="button" role="menuitem" onClick={() => pick(t.id)}>
              <Hi icon={ChatBubbleLeftRightIcon} size={14} /> <span>{threadTitle(t)}</span>
            </button>
          ))}
          {f && !recent.length && <div className="muted search-add-none">No chat called that</div>}
        </div>
      )}
    </div>
  )
}
