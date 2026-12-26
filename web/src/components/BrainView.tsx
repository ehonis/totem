import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AuthError, getBrain, getNote } from '../api'
import BrainGraph from '../brain/BrainGraph'
import { buildGraph, type Dot } from '../brain/layout'
import { brainFolders, noteBody, type BrainFolder } from '../brain/notes'
import { Hi, MagnifyingGlassIcon, XMarkIcon } from '../icons'
import { headingIndexAtLine, requestLanding, useLandOn } from '../landing'
import { walkRows } from '../walkRows'
import Markdown from './Markdown'
import '../brain/brain.css'

interface BrainViewProps {
  onAuthError: () => void
  /** A note to open on arrival (`/brain#personal/watches.md`, from Search). */
  openPath?: string
}

interface OpenNote { path: string; markdown?: string; failed?: string }

const plain = (s: string) => s.replace(/[#*`]/g, '').trim().toLowerCase()

export default function BrainView({ onAuthError, openPath }: BrainViewProps) {
  const [data, setData] = useState<{ nodes: any[] } | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [tries, setTries] = useState(0)
  const [filter, setFilter] = useState('')
  /** A folder, person or shared tag he clicked: the list shows its notes. */
  const [about, setAbout] = useState<Dot | null>(null)
  const [note, setNote] = useState<OpenNote | null>(null)
  const [lit, setLit] = useState<string | null>(null)
  const search = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let alive = true
    setFailed(null)
    getBrain().then(
      (d) => { if (alive) { setData(d); setAbout(null) } },
      (e: any) => {
        if (!alive) return
        if (e instanceof AuthError) onAuthError()
        else setFailed(e.message)
      },
    )
    return () => { alive = false }
  }, [onAuthError, tries])

  // ---- the open note ----
  const asked = useRef(0)
  /** Where the focus goes when the note closes. */
  const cameFrom = useRef<HTMLElement | null>(null)
  const openNote = useCallback(async (path: string) => {
    const turn = ++asked.current
    setNote({ path })
    try {
      const n = await getNote(path)
      if (turn === asked.current) setNote({ path, markdown: String(n.markdown ?? '') })
    } catch (e: any) {
      if (turn !== asked.current) return
      if (e instanceof AuthError) onAuthError()
      else setNote({ path, failed: e.message })
    }
  }, [onAuthError])
  const openFromList = useCallback((path: string) => {
    cameFrom.current = document.activeElement as HTMLElement | null
    openNote(path)
  }, [openNote])
  const close = () => {
    asked.current += 1
    setNote(null)
    const back = cameFrom.current
    cameFrom.current = null
    // On a narrow page the list is only back once the note is gone.
    requestAnimationFrame(() => (back?.isConnected ? back : search.current)?.focus())
  }
  useEffect(() => { if (openPath && /\.md$/i.test(openPath)) openNote(openPath) }, [openPath, openNote])

  const graph = useMemo(() => (data ? buildGraph(data) : null), [data])
  const byPath = useMemo(() => new Map(graph?.dots.filter((d) => d.path).map((d) => [d.path!, d])), [graph])
  const total = byPath.size

  const folders = useMemo(() => {
    const only = about && new Set([...about.near].map((d) => d.path))
    return brainFolders(only ? data?.nodes.filter((n) => only.has(n.path)) : data?.nodes, filter)
  }, [data, filter, about])
  const shown = useMemo(() => {
    if (!filter.trim() && !about) return null
    const dots = new Set<Dot>(folders.flatMap((f) => f.data).map((n) => byPath.get(n.path)!))
    if (about) dots.add(about)
    return dots
  }, [folders, filter, about, byPath])

  const pick = useCallback((dot: Dot) => {
    cameFrom.current = null
    if (dot.path) { openNote(dot.path); return }
    const notes = [...dot.near].filter((d) => d.path)
    if (notes.length !== 1 || dot.type === 'folder') { setFilter(''); setAbout(dot); return }
    if (dot.id.startsWith('section:')) requestLanding('note', notes[0].path, { heading: dot.label })
    openNote(notes[0].path!)
  }, [openNote])

  // ---- landing on a section, from Search or from its dot ----
  const reader = useRef<HTMLElement>(null)
  const title = (note && byPath.get(note.path)?.label) || note?.path.split('/').pop()?.replace(/\.md$/i, '') || ''
  const body = note?.markdown === undefined ? '' : noteBody(note.markdown, title)
  useLandOn('note', {
    find: ({ id, extra }) => {
      const el = reader.current
      if (note?.path !== id || note.markdown === undefined || !data || !el) return null
      const text = el.querySelector<HTMLElement>('.brain-note')
      const headings = [...(text?.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6') ?? [])]
      const top = el.querySelector<HTMLElement>('h2')
      if (extra.heading) return headings.find((h) => plain(h.textContent ?? '') === plain(extra.heading)) ?? top
      const k = headingIndexAtLine(note.markdown, Number(extra.line) || 1)
      // The first heading is the note's title when the text under it would only repeat it.
      const all = body === note.markdown ? headings : [top!, ...headings]
      return (k === null ? text?.firstElementChild as HTMLElement : all[k]) ?? top
    },
  })

  if (failed && !data) {
    return (
      <div className="brain-state" role="alert">
        <h1>Couldn’t load your notes</h1>
        <p>{failed}</p>
        <button type="button" className="btn" onClick={() => setTries((n) => n + 1)}>Try again</button>
      </div>
    )
  }
  if (!data || !graph) return <div className="brain-state" role="status"><p>Loading your notes…</p></div>
  if (!total && !note) {
    return (
      <div className="brain-state">
        <h1>No notes yet</h1>
        <p>Ask Totem in a chat to remember something, and its note shows up here.</p>
      </div>
    )
  }

  const found = folders.reduce((n, f) => n + f.data.length, 0)
  return (
    <div
      className="brain-page"
      // A click on the graph puts the focus here, so Esc still closes the note.
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented || !note) return
        e.preventDefault()
        close()
      }}
    >
      <div className={`brain${note ? ' reading' : ''}`}>
        <div className="brain-side" onKeyDown={walkRows}>
          <header>
            <h1>Brain</h1>
            <span>{total} {total === 1 ? 'note' : 'notes'}</span>
          </header>
          <label className="brain-filter">
            <Hi icon={MagnifyingGlassIcon} size={15} />
            <input
              ref={search}
              type="search"
              value={filter}
              placeholder="Filter notes"
              aria-label="Filter notes"
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape' && filter) { e.preventDefault(); setFilter('') } }}
            />
          </label>
          {about && (
            <p className="brain-about">
              <span>{about.type === 'folder' ? 'In' : 'With'} <strong>{about.label}</strong></span>
              <button type="button" aria-label="Show every note" title="Show every note" onClick={() => setAbout(null)}><Hi icon={XMarkIcon} size={14} /></button>
            </p>
          )}
          <NoteList folders={folders} open={note?.path ?? null} onOpen={openFromList} onLight={setLit} />
          {!found && <p className="brain-none">{filter.trim() ? `No note has “${filter.trim()}” in its name.` : about?.type === 'folder' ? `No notes in ${about.label}.` : `No notes mention ${about?.label}.`}</p>}
          <span className="sr-only" role="status">{shown ? `${found} ${found === 1 ? 'note' : 'notes'}` : ''}</span>
        </div>
        <div className="brain-stage">
          <BrainGraph
            graph={graph}
            selected={(note && byPath.get(note.path)) || null}
            lit={(lit && byPath.get(lit)) || null}
            shown={shown}
            reading={!!note}
            onPick={pick}
          />
          {note && (
            <Reader key={note.path} ref={reader} title={title} note={note} body={body} onClose={close} onRetry={() => openNote(note.path)} />
          )}
        </div>
      </div>
    </div>
  )
}

/** Memoised: pointing at a row lights its dot, which must not draw a few hundred rows again. */
const NoteList = memo(function NoteList({ folders, open, onOpen, onLight }: {
  folders: BrainFolder[]
  open: string | null
  onOpen: (path: string) => void
  onLight: (path: string | null) => void
}) {
  const list = useRef<HTMLElement>(null)
  // A note opened from the graph or from Search shows where it is filed.
  useEffect(() => { list.current?.querySelector('[aria-current]')?.scrollIntoView?.({ block: 'nearest' }) }, [open])
  return (
    <nav className="brain-notes" aria-label="Notes" ref={list}>
      {folders.map((f) => (
        <section key={f.id} aria-label={f.title}>
          <h2>{f.title}</h2>
          <ul>
            {f.data.map((n) => (
              <li key={n.path}>
                <button
                  type="button"
                  data-row
                  title={n.path}
                  aria-current={n.path === open || undefined}
                  onClick={() => onOpen(n.path)}
                  onPointerEnter={() => onLight(n.path)}
                  onPointerLeave={() => onLight(null)}
                  onFocus={() => onLight(n.path)}
                  onBlur={() => onLight(null)}
                >
                  <span>{n.label}</span>
                  {n.hint && <small>{n.hint}</small>}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </nav>
  )
})

/** The note, over the graph's right side, or all of it when there is no room beside. */
const Reader = React.forwardRef<HTMLElement, {
  title: string
  note: OpenNote
  body: string
  onClose: () => void
  onRetry: () => void
}>(function Reader({ title, note, body, onClose, onRetry }, ref) {
  const scroller = useRef<HTMLDivElement>(null)
  // The keyboard goes with the note, so the arrows scroll it and Esc closes it.
  useEffect(() => { scroller.current?.focus({ preventScroll: true }) }, [])
  return (
    <article className="brain-reader" ref={ref} aria-label={title}>
      <button type="button" className="brain-close" aria-label="Close note" title="Close (Esc)" onClick={onClose}><Hi icon={XMarkIcon} size={18} /></button>
      <div className="brain-reader-scroll" ref={scroller} tabIndex={0} role="group" aria-label={title}>
        <h2>{title}</h2>
        <p className="brain-path">{note.path}</p>
        {note.failed !== undefined ? (
          <div className="brain-failed" role="alert">
            <p>Couldn’t open this note: {note.failed}</p>
            <button type="button" className="btn sm" onClick={onRetry}>Try again</button>
          </div>
        ) : note.markdown === undefined ? (
          <p className="muted" role="status">Opening…</p>
        ) : body.trim() ? (
          <Markdown text={body} className="brain-note" />
        ) : (
          <p className="muted">This note is empty.</p>
        )}
      </div>
    </article>
  )
})
