// The strip atop the composer while `$task` has made the box a task line: what the
// words were read as (due day, priority, folder, as the Tasks page's quick-add line
// shows them), each with a × that keeps the word as text, and a × that turns the
// box back into a message. The due chip is always there ("Add date" until one is
// typed or picked) and opens the Tasks page's due menu: a picked date wins over a
// typed one.
import React, { useRef, useState } from 'react'
import type { Project } from './types'
import type { Hint } from '../todos/parse'
import { hintKey } from '../todos/parse'
import { dueText } from '../todos/format'
import { folderFor, folderLabel } from '../todos/folders'
import { FolderIcon } from '../work/FolderField'
import { DueMenu } from '../todos/TaskMenus'
import type { DueWhen } from '../todos/types'
import { TI } from './ui'
import { IconChecklist, IconCalendar, IconFlag, IconLoader2, IconX } from './icons'

export interface PickedDue { dueDate: string | null; dueWhen: DueWhen | null }

const PRIORITY = { 4: 'P1', 3: 'P2', 2: 'P3', 1: 'P4' } as const

export default function NewTaskBar({ hints, picked, folderId, typedFolder, projects, now, busy, onIgnore, onPick, onMenuClosed, onLeave }: {
  hints: readonly Hint[]
  /** A due day picked from the chip's menu; it wins over a typed one. Null when none was picked. */
  picked: PickedDue | null
  /** Where the task will be filed (typed with #folder, else where the chat is being started). */
  folderId: string | null
  /** The folder came from a #word, so its chip can be undone like the others. */
  typedFolder: boolean
  projects: readonly Project[]
  now: Date
  busy: boolean
  onIgnore: (key: string) => void
  /** A day picked from the due menu, the date removed there (dueDate null), or the pick undone (null: back to a typed day). */
  onPick: (due: PickedDue | null) => void
  /** The due menu closed: the caret goes back to the box. */
  onMenuClosed: () => void
  onLeave: () => void
}) {
  const folder = folderFor(folderId, projects)
  const keep = (e: React.MouseEvent) => e.preventDefault()
  const typed = hints.find((h) => h.kind === 'due' && h.dueDate)
  const due: PickedDue | null = picked ?? (typed ? { dueDate: typed.dueDate!, dueWhen: typed.dueWhen ?? null } : null)
  const dueButton = useRef<HTMLButtonElement>(null)
  const [menu, setMenu] = useState(false)
  return (
    <div className="vc-newtask" aria-label="New task">
      <span className="vc-newtask-tag">
        {busy ? <TI icon={IconLoader2} size={14} className="vc-spin" /> : <TI icon={IconChecklist} size={14} />}
        New task
        <button type="button" aria-label="Write a message instead" title="Write a message instead" onMouseDown={keep} onClick={onLeave} disabled={busy}>
          <TI icon={IconX} size={11} />
        </button>
      </span>
      <span className={`vc-newtask-chip due${due?.dueDate ? '' : ' no-date'}`}>
        <button
          ref={dueButton} type="button" className="vc-newtask-pick" aria-haspopup="menu" aria-expanded={menu}
          aria-label={due?.dueDate ? `Due ${dueText(due.dueDate, now, 'todo', due.dueWhen)}: change the date` : 'Add a due date'}
          title={typed && picked ? `Picked; overrides “${typed.text}”` : 'Pick a due date'}
          onClick={() => setMenu((open) => !open)} disabled={busy}
        >
          <TI icon={IconCalendar} size={12} />
          {due?.dueDate ? dueText(due.dueDate, now, 'todo', due.dueWhen) : 'Add date'}
        </button>
        {picked?.dueDate ? (
          <button type="button" aria-label="Clear the picked date" title="Clear the picked date" onMouseDown={keep} onClick={() => onPick(null)}>
            <TI icon={IconX} size={11} />
          </button>
        ) : typed && !picked ? (
          <button type="button" aria-label={`Keep “${typed.text}” as text`} onMouseDown={keep} onClick={() => onIgnore(hintKey(typed))}>
            <TI icon={IconX} size={11} />
          </button>
        ) : null}
      </span>
      {hints.filter((h) => h.kind !== 'folder' && h.kind !== 'due').map((h) => (
        <span key={`${h.kind}-${h.start}`} className={`vc-newtask-chip ${h.kind}`}>
          <TI icon={IconFlag} size={12} />
          {h.priority ? PRIORITY[h.priority] : h.text}
          <button type="button" aria-label={`Keep “${h.text}” as text`} onMouseDown={keep} onClick={() => onIgnore(hintKey(h))}>
            <TI icon={IconX} size={11} />
          </button>
        </span>
      ))}
      <span className="vc-newtask-chip folder" title={typedFolder ? undefined : 'Where this chat is; type #folder for another'}>
        <FolderIcon project={folder} size={12} />
        {folderLabel(folderId, projects)}
        {typedFolder && (() => {
          const h = hints.find((x) => x.kind === 'folder')!
          return (
            <button type="button" aria-label={`Keep “${h.text}” as text`} onMouseDown={keep} onClick={() => onIgnore(hintKey(h))}>
              <TI icon={IconX} size={11} />
            </button>
          )
        })()}
      </span>
      <span className="vc-newtask-help">↵ adds it and starts a chat</span>
      {menu && (
        <DueMenu
          anchor={dueButton.current} now={now} dueDate={due?.dueDate ?? null} dueWhen={due?.dueWhen ?? null} status="todo"
          title="the new task" idKey="newtask" onDue={onPick}
          onClose={() => { setMenu(false); onMenuClosed() }}
        />
      )}
    </div>
  )
}
