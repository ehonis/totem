import React, { useRef, useState } from 'react'
import { linkTask, clearTaskDraft } from '../chat/store'
import type { ChatThread } from '../chat/types'
import { TI } from '../chat/ui'
import { IconCircleCheck, IconChecklist, IconLink, IconX, IconTable, IconSubtask } from '../chat/icons'
import { dueLabel } from './groups'
import { TaskPicker } from './pickers'
import { completeTask, findTask, useWork } from './state'
import { openTaskCard } from './card'
import { parentOf } from './subtasks'
import { FolderChip } from './FolderField'
import './work.css'

// The strip over the composer that says which task a chat is for, drawn like the
// queue's drawer: the task (a click unfolds and flashes the card pinned at the
// chat's top right, TaskCard.tsx, or opens it as a sheet on a phone), its folder
// and due day, Mark done, and the link to change or drop it. On a new chat started
// from a task it says so, with × to start a plain chat instead. A sub-task names its
// parent before its title, and Follow-up opens the composer's line for the next part
// (in a new chat too: the chat then starts on that part).

interface Props {
  /** The open chat, once it has messages. */
  thread: ChatThread | null
  /** A new chat being started from a task. */
  draftTaskId: string | null
  /** The chat's project, where a task made from the picker is filed. */
  projectId: string | null
  /** Turns the composer into a follow-up's line (Composer `subtask`); only for a local task. */
  onFollowUp?: () => void
}

const followUpTitle = (started: boolean, parent?: string) => started
  ? (parent ? `Add another part of “${parent}” and start its chat ($sub)` : 'Add what comes next as a sub-task and start its chat ($sub)')
  : (parent ? `Add another part of “${parent}” and start this chat on it ($sub)` : 'Add what comes next as a sub-task and start this chat on it ($sub)')

/** Nothing (and no task reads) unless the chat has a task. */
export default function TaskBar(props: Props) {
  const ref = props.thread?.taskId || props.draftTaskId
  return ref ? <TaskStrip {...props} taskRef={ref} /> : null
}

function TaskStrip({ thread, projectId, onFollowUp, taskRef: ref }: Props & { taskRef: string }) {
  // Subscribing keeps the store fresh while the strip is up.
  const task = useWork(() => findTask(ref))
  const parent = useWork((s) => parentOf(task, s.tasks))
  const loaded = useWork((s) => s.loaded)
  const [picking, setPicking] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const due = task && !task.done ? dueLabel(task.dueDate, new Date()) : null
  const title = task?.title || (loaded ? 'A task that is no longer on your list' : 'Reading the task…')
  return (
    <div className="wk-taskbar" role="group" aria-label="Linked task">
      <TI icon={task?.kind === 'sheet' ? IconTable : IconChecklist} size={14} className="wk-taskbar-icon" />
      <span className="wk-taskbar-label">{thread ? 'Task' : 'New chat for'}</span>
      {parent && (
        <button type="button" className="wk-taskbar-parent" onClick={() => openTaskCard(parent.ref)} title={`Part of “${parent.title}”: open it`} aria-haspopup="dialog">
          <span className="wk-taskbar-parent-name">{parent.title}</span><span aria-hidden>›</span>
        </button>
      )}
      <button type="button" className={`wk-taskbar-title ${task ? '' : 'gone'}`} onClick={task ? () => openTaskCard(task.ref) : undefined} title={task ? `${task.title}: edit it` : undefined} aria-haspopup={task ? 'dialog' : undefined}>
        {title}{task?.done ? ' (done)' : ''}
      </button>
      {task && <FolderChip folderId={task.folderId} short className="wk-taskbar-folder" />}
      {due && <span className={`wk-due ${due.tone}`}>{due.text}</span>}
      {onFollowUp && task?.kind === 'local' && (
        <button type="button" className="wk-taskbar-btn" onClick={onFollowUp} title={followUpTitle(!!thread, parent?.title)}>
          <TI icon={IconSubtask} size={14} />Follow-up
        </button>
      )}
      {thread && task?.kind === 'local' && !task.done && (
        <button type="button" className="wk-taskbar-btn" onClick={() => completeTask(task.ref)} title="Mark the task done">
          <TI icon={IconCircleCheck} size={14} />Done
        </button>
      )}
      {thread ? (
        <button ref={anchor} type="button" className="wk-taskbar-btn" onClick={() => setPicking((v) => !v)} aria-label="Change or unlink the task" title="Change or unlink the task">
          <TI icon={IconLink} size={14} />
        </button>
      ) : (
        <button type="button" className="wk-taskbar-btn" onClick={clearTaskDraft} aria-label="Start a plain chat instead" title="Start a plain chat instead">
          <TI icon={IconX} size={14} />
        </button>
      )}
      {thread && picking && (
        <TaskPicker
          open anchor={anchor} onClose={() => setPicking(false)} align="end"
          value={thread.taskId || null} projectId={projectId}
          onPick={(next) => linkTask(thread.id, next)}
        />
      )}
    </div>
  )
}
