// The strip atop the composer while `$task` has made the box a task line: what the
// words were read as (due day, priority, folder, as the Tasks page's quick-add line
// shows them), each with a × that keeps the word as text, and a × that turns the
// box back into a message. The due chip is always there ("Add date" until one is
// typed or picked) and opens the Tasks page's due menu: a picked date wins over a
// typed one.
//
// As a follow-up (`sub`) it says which task the new one goes under, and whether the
// chat's own task is marked done with it; the folder is the parent's, so not shown.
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
import { IconChecklist, IconCalendar, IconFlag, IconLoader2, IconX, IconSubtask, IconCheck } from './icons'

export interface PickedDue { dueDate: string | null; dueWhen: DueWhen | null }

/** The line is a follow-up: a sub-task of the chat's task (todos/service.ts followUp). */
export interface SubLine {
  /** The chat's task. */
  of: string
  /** The task it already belongs to; null when this follow-up makes one, named by `name` or the AI. */
  parent: string | null
  name: string
  onName: (name: string) => void
  /** Mark the chat's task done as the follow-up is added; null when it is the parent, which stays open. */
  done: boolean | null
  onDone: (done: boolean) => void
  /** A new chat's line: this chat starts on the follow-up, rather than a chat of its own. */
  startsThisChat?: boolean
}

const PRIORITY = { 4: 'P1', 3: 'P2', 2: 'P3', 1: 'P4' } as const

export default function NewTaskBar({ hints, picked, folderId, typedFolder, projects, now, busy, onIgnore, onPick, onMenuClosed, onLeave, sub }: {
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
  sub?: SubLine
}) {
  const folder = folderFor(folderId, projects)
  const keep = (e: React.MouseEvent) => e.preventDefault()
  const typed = hints.find((h) => h.kind === 'due' && h.dueDate)
  const due: PickedDue | null = picked ?? (typed ? { dueDate: typed.dueDate!, dueWhen: typed.dueWhen ?? null } : null)
  const dueButton = useRef<HTMLButtonElement>(null)
  const [menu, setMenu] = useState(false)
  return (
    <div className={`vc-newtask${sub ? ' is-sub' : ''}`} aria-label={sub ? 'New follow-up task' : 'New task'}>
      <span className="vc-newtask-tag">
        {busy ? <TI icon={IconLoader2} size={14} className="vc-spin" /> : <TI icon={sub ? IconSubtask : IconChecklist} size={14} />}
        {sub ? 'Follow-up' : 'New task'}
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
      {sub && (
        <span className="vc-newtask-chip under" title={sub.parent ? `Goes under “${sub.parent}” with “${sub.of}”` : `“${sub.of}” and this one go under a new task`}>
          under
          {sub.parent ? <b>{sub.parent}</b> : (
            <input
              aria-label="Name the task they go under" placeholder="a name the AI picks" value={sub.name} size={Math.max(16, sub.name.length + 1)}
              onChange={(e) => sub.onName(e.target.value)} disabled={busy}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); onMenuClosed() } }}
            />
          )}
        </span>
      )}
      {sub && sub.done !== null && (
        <label className={`vc-newtask-chip done-toggle${sub.done ? ' on' : ''}`} title={`Mark “${sub.of}” done as this is added`}>
          <input type="checkbox" checked={sub.done} onChange={(e) => sub.onDone(e.target.checked)} disabled={busy} />
          <span className="vc-newtask-box">{sub.done && <TI icon={IconCheck} size={10} />}</span>
          <span className="vc-newtask-of">Done: {sub.of}</span>
        </label>
      )}
      {!sub && <span className="vc-newtask-chip folder" title={typedFolder ? undefined : 'Where this chat is; type #folder for another'}>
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
      </span>}
      <span className="vc-newtask-help">↵ adds it and starts {sub?.startsThisChat ? 'this chat on it' : sub ? 'its chat' : 'a chat'}</span>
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
