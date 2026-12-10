import { useCallback, useRef, useState, type MouseEvent } from 'react'
import { TI, useDismiss } from '../chat/ui'
import { IconArrowUpRight, IconClock, IconCopy, IconDots, IconHome, IconLinkOff, IconTerminal2, IconWorld } from '../chat/icons'
import ProjectIcon from '../chat/ProjectIcon'
import type { Project } from '../chat/types'
import { copyT3Link, onT3LinkClick, openT3Web, t3Href, touchDevice } from '../t3code'
import { pushToast } from '../toast'
import type { T3Row } from '../tasksnav/lists'
import { linkT3, snoozeT3, unlinkT3 } from './state'
import { snoozeT3WithToast, T3SnoozeMenu, t3Label } from './T3Threads'
import TaskBadge from './TaskBadge'

// A T3 Code thread linked to a task, in the chats panel beside the chats
// (tasksnav/lists.ts t3InPlay): drawn as a chat is, a card in the list or a slim row
// under its task in By task, but a click opens the thread in T3 Code (t3code.ts picks
// the app or the web for this device) rather than a chat. Totem cannot see what the
// thread is doing, so where a chat's card says that, this one says "T3 Code ↗". It
// stays while its task is open; snoozing it (here and in T3 Code, todos/t3-snooze.ts)
// takes it off until it wakes, and unlinking it for good. Its "…" (on hover, and always
// there on a touch screen, as a chat's is) has Snooze, Open on the web, Copy link and Unlink.

const copy = async (row: T3Row) =>
  pushToast((await copyT3Link(row.thread, row.thread.title)) ? 'Link copied.' : 'The link could not be copied.', 'info')

function T3Menu({ row, onClose, onSnooze }: { row: T3Row; onClose: () => void; onSnooze: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useDismiss(true, ref, onClose)
  const { thread } = row
  const pick = (fn: () => void) => () => { onClose(); fn() }
  return (
    <div className="vc-menu vc-thread-menu" ref={ref} role="menu" onClick={(e) => e.stopPropagation()}>
      <button type="button" role="menuitem" onClick={pick(onSnooze)}><TI icon={IconClock} size={16} /><span>Snooze…</span></button>
      <button type="button" role="menuitem" onClick={pick(() => openT3Web(thread))}><TI icon={IconWorld} size={16} /><span>Open on the web</span></button>
      <button type="button" role="menuitem" onClick={pick(() => void copy(row))}><TI icon={IconCopy} size={16} /><span>Copy link</span></button>
      <div className="vc-menu-sep" />
      <button type="button" role="menuitem" className="danger" onClick={pick(() => void unlink(row))}><TI icon={IconLinkOff} size={16} /><span>Unlink from “{row.task.title}”</span></button>
    </div>
  )
}

async function unlink(row: T3Row) {
  const { task, thread } = row
  if (!(await unlinkT3(task.ref, thread.id))) return
  pushToast(`Unlinked ${t3Label(thread)}.`, 'info', {
    action: { label: 'Undo', onClick: async () => { await linkT3(task.ref, thread.webUrl, thread.title || undefined) } },
  })
}

export default function T3ThreadItem({ row, card = false, place }: {
  row: T3Row
  /** A card in the list (with its task under it), else a slim row under its task. */
  card?: boolean
  /** The task's project or folder, for a card's first line; null is Home, as for a chat. */
  place?: { project: Project | null; label: string }
}) {
  const { thread, task } = row
  const web = touchDevice()
  const title = t3Label(thread)
  const open = web ? 'Open in T3 Code' : 'Open in the T3 Code app'
  const link = {
    href: t3Href(thread),
    ...(web ? { target: '_blank', rel: 'noreferrer' } : {}),
    onClick: (event: MouseEvent) => onT3LinkClick(event, thread),
    title: `${title}\n${open}`,
  }
  const [menu, setMenu] = useState(false)
  const [snoozing, setSnoozing] = useState(false)
  const more = useRef<HTMLButtonElement>(null)
  const close = useCallback(() => setMenu(false), [])
  const openSnooze = useCallback(() => setSnoozing(true), [])
  const snooze = (until: Date | null) => void snoozeT3WithToast(thread, until, (at) => snoozeT3(task.ref, thread.id, at))
  const tools = (
    <>
      <button ref={more} type="button" className="vc-thread-more" onClick={(e) => { e.stopPropagation(); setMenu((m) => !m) }} aria-label={`Options for ${title}`} aria-haspopup="menu" aria-expanded={menu}>
        <TI icon={IconDots} size={16} />
      </button>
      {menu && <T3Menu row={row} onClose={close} onSnooze={openSnooze} />}
      {snoozing && (
        <T3SnoozeMenu anchor={more.current} now={new Date()}
          todo={{ id: `t3-${thread.id}`, title, dueDate: null, snoozedUntil: thread.snoozedUntil ?? null }}
          onClose={() => setSnoozing(false)} onSnooze={snooze} onWake={() => snooze(null)}
        />
      )}
    </>
  )
  if (!card) {
    return (
      <div className={`vc-thread sb-t3 ${menu || snoozing ? 'menu-open' : ''}`}>
        <a className="vc-thread-main" {...link} aria-label={`${title}, T3 Code thread. ${open}`}>
          <TI icon={IconTerminal2} size={16} className="vc-thread-icon sb-t3-icon" />
          <span className="vc-thread-title">{title}</span>
          <TI icon={IconArrowUpRight} size={13} className="sb-t3-go" />
        </a>
        {tools}
      </div>
    )
  }
  return (
    <div className={`vc-thread sb-card sb-t3 receded ${menu || snoozing ? 'menu-open' : ''}`}>
      <a className="vc-thread-main sb-card-main" {...link} aria-label={`${title}, T3 Code thread, ${place?.label || 'Home'}. ${open}`}>
        <span className="sb-line sb-place">
          {place?.project ? <ProjectIcon p={place.project} size={12} /> : <TI icon={IconHome} size={12} className="vc-proj-icon" />}
          <span className="sb-place-name">{place?.label || 'Home'}</span>
          <span className="sb-status sb-t3-status">T3 Code<TI icon={IconArrowUpRight} size={12} /></span>
        </span>
        <span className="sb-line sb-title-line">
          <TI icon={IconTerminal2} size={15} className="vc-thread-icon sb-t3-icon" />
          <span className="vc-thread-title">{title}</span>
        </span>
      </a>
      <div className="sb-meta">
        <TaskBadge taskRef={task.ref} />
      </div>
      {tools}
    </div>
  )
}
