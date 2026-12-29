import React, { useCallback, useEffect, useState } from 'react'
import { TI } from './ui'
import { IconArchive, IconPlus, IconZzz } from './icons'
import { TasksCard, type PickTask, type TaskData } from '../tasksnav/parts'
import type { ChatThread } from './types'

// The foot of the chats panel, below the chats and outside their scroll (on a phone, the end
// of the drawer's one scroll): the Tasks card
// (tasksnav/parts.tsx), what is still to do, then Snoozed and Settled, the chats put
// away, as quiet lines under it. One of the two opens at a time, and folds the Tasks card
// to its header while it is open, so the chats above keep their room. Neither is
// remembered.

type Away = 'snoozed' | 'settled'
const SETTLED_FIRST = 10
const SETTLED_PAGE = 25

function AwayShelf({ kind, open, onToggle, threads, activeId, row, more = [] }: {
  kind: Away
  open: boolean
  onToggle: (kind: Away) => void
  threads: ChatThread[]
  activeId: string | null
  row: (t: ChatThread) => React.ReactNode
  /** Rows after the chats that count in the shelf too (Snoozed's T3 Code threads), while it is open. */
  more?: React.ReactNode[]
}) {
  // Settled shows ten, then a page at a time; folding it starts over.
  const [shown, setShown] = useState(SETTLED_FIRST)
  useEffect(() => { if (!open) setShown(SETTLED_FIRST) }, [open])
  if (!threads.length && !more.length) return null
  // Folded, the open chat still shows, so it never vanishes from under him.
  const rows = !open ? threads.filter((t) => t.id === activeId) : kind === 'settled' ? threads.slice(0, shown) : threads
  const hidden = open ? threads.length - rows.length : 0
  return (
    <>
      <button type="button" className="sb-away" onClick={() => onToggle(kind)} aria-expanded={open}>
        <TI icon={kind === 'snoozed' ? IconZzz : IconArchive} size={15} />
        <span className="sb-away-name">{kind === 'snoozed' ? 'Snoozed' : 'Settled'}</span>
        <span className="tn-count">{threads.length + more.length}</span>
      </button>
      {(open || rows.length > 0) && (
        <div className={`sb-away-list ${open ? 'open' : ''}`}>
          {rows.map(row)}
          {open && more}
          {hidden > 0 && (
            <button type="button" className="sb-away-more" onClick={() => setShown((n) => n + SETTLED_PAGE)}>
              <TI icon={IconPlus} size={14} /><span>Show {Math.min(hidden, SETTLED_PAGE)} more</span>
            </button>
          )}
        </div>
      )}
    </>
  )
}

export default function PanelDock({ d, pick, skip, scope, snoozed, settled, snoozedMore, activeId, row }: {
  d: TaskData
  pick: PickTask
  /** The tasks drawn among the chats above, which the card leaves out. */
  skip: ReadonlySet<string>
  scope: string
  snoozed: ChatThread[]
  settled: ChatThread[]
  snoozedMore: React.ReactNode[]
  activeId: string | null
  row: (kind: Away) => (t: ChatThread) => React.ReactNode
}) {
  const [away, setAway] = useState<Away | null>(null)
  useEffect(() => setAway(null), [scope])
  const toggle = useCallback((kind: Away) => setAway((cur) => (cur === kind ? null : kind)), [])
  // A shelf that has emptied while open is not drawn, and must not keep the card folded.
  const open = away === 'snoozed' ? !!(snoozed.length || snoozedMore.length) : away === 'settled' && !!settled.length
  // Emptied, it is closed: the next chat put away must not open it by itself.
  useEffect(() => { if (away && !open) setAway(null) }, [away, open])
  return (
    <div className="sb-dock">
      <TasksCard d={d} pick={pick} skip={skip} folded={open} onUnfold={() => setAway(null)} />
      <AwayShelf kind="snoozed" open={away === 'snoozed'} onToggle={toggle} threads={snoozed} activeId={activeId} row={row('snoozed')} more={snoozedMore} />
      <AwayShelf kind="settled" open={away === 'settled'} onToggle={toggle} threads={settled} activeId={activeId} row={row('settled')} />
    </div>
  )
}
