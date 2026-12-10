// A task row's right-click menu in the chats panel's By task order: the task card's
// settings one click away (rename, due date, priority, repeat, folder; snooze on a sheet row), done,
// delete, and the ways out (its card, the Tasks page, the sheet, a new chat). A choice
// with options of its own (due date, priority, repeat, folder, a sheet row's snooze) flies out beside
// it, so it is all one menu (todos/Menu.tsx `submenu`). Every change goes through
// work/state.ts, as the task card's do, so the card, the Tasks page and the panel agree.
import React, { useRef, useState } from 'react'
import {
  ArrowPathIcon, ArrowTopRightOnSquareIcon, CalendarDaysIcon, ChatBubbleLeftIcon, CheckCircleIcon, FlagIcon, FolderIcon, MoonIcon,
  PencilIcon, PencilSquareIcon, SunIcon, TableCellsIcon, TrashIcon, UserIcon,
} from '../icons'
import Menu, { type Flyout, type MenuEntry } from '../todos/Menu'
import { DueMenu, PriorityMenu, priorityName, RepeatMenu, SnoozeMenu } from '../todos/TaskMenus'
import { repeatWords } from '../todos/TaskRow'
import { dueText } from '../todos/format'
import { wakeLabel } from '../todos/board'
import { PERSONAL } from '../todos/folders'
import { useChat } from '../chat/store'
import ProjectIcon from '../chat/ProjectIcon'
import { openTaskCard, showInTasks } from '../work/card'
import { folderOf, folderOrder, snoozeSubject, type WorkTask } from '../work/groups'
import { completeTask, deleteTask, reopenTask, setTaskFolder, snoozeTask, updateTask } from '../work/state'

export type Point = { x: number; y: number }

/** The menu key sends no position: the menu then opens over the row's left side. */
function menuPoint(event: React.MouseEvent, row: HTMLElement | null): Point {
  if (event.clientX || event.clientY) return { x: event.clientX, y: event.clientY }
  const r = row?.getBoundingClientRect()
  return r ? { x: r.left + 24, y: r.top + r.height / 2 } : { x: 80, y: 80 }
}

/**
 * A task row's right-click: the handler for the row, the menu to draw beside it, and
 * the rename field to draw in place of the row's title while Rename is on.
 */
export function useTaskContextMenu(task: WorkTask, row: React.RefObject<HTMLElement>, onNewChat: () => void) {
  const [point, setPoint] = useState<Point | null>(null)
  const [renaming, setRenaming] = useState(false)
  const onContextMenu = renaming ? undefined : (event: React.MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    setPoint(menuPoint(event, row.current))
  }
  const menu = point && (
    <TaskContextMenu
      key={`${point.x},${point.y}`} task={task} point={point} onClose={() => setPoint(null)} onNewChat={onNewChat}
      onRename={task.kind === 'local' ? () => setRenaming(true) : undefined}
    />
  )
  const field = renaming ? <RenameField task={task} onDone={() => setRenaming(false)} /> : null
  return { open: point !== null, renaming, onContextMenu, menu, field }
}

/** The row's title as a field: Enter or leaving saves, Esc puts it back. */
function RenameField({ task, onDone }: { task: WorkTask; onDone: () => void }) {
  const [draft, setDraft] = useState(task.title)
  const cancelled = useRef(false)
  return (
    <input
      className="st-task-rename" autoFocus value={draft} aria-label={`Rename “${task.title}”`}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        const next = draft.trim()
        if (!cancelled.current && next && next !== task.title) void updateTask(task.ref, { title: next })
        onDone()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.blur() }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelled.current = true; e.currentTarget.blur() }
      }}
    />
  )
}

function TaskContextMenu({ task, point, onClose, onNewChat, onRename }: {
  task: WorkTask
  point: Point
  onClose: () => void
  onNewChat: () => void
  /** Rename in place; absent for a sheet row, whose title is the sheet's. */
  onRename?: () => void
}) {
  const projects = useChat((s) => s.projects)
  const now = new Date()
  const todo = task.todo
  const subject = snoozeSubject(task)
  const snoozed = Boolean(subject?.snoozedUntil && new Date(subject.snoozedUntil) > now)
  const folder = folderOf(task, projects)

  const folders = (): MenuEntry[] => [
    { key: 'none', label: PERSONAL, icon: UserIcon, checked: !folder, onSelect: () => { if (folder) void setTaskFolder(task.ref, null) } },
    ...folderOrder(projects).map((p): MenuEntry => ({
      key: p.id, label: p.name, iconNode: <ProjectIcon p={p} size={15} />, indent: Boolean(p.parentId), checked: folder?.id === p.id,
      onSelect: () => { if (folder?.id !== p.id) void setTaskFolder(task.ref, p.id) },
    })),
  ]

  const items: MenuEntry[] = [
    { key: 'card', label: 'Open task', icon: PencilSquareIcon, onSelect: () => openTaskCard(task.ref) },
    ...(onRename ? [{ key: 'rename', label: 'Rename', icon: PencilIcon, onSelect: onRename }] : []),
    { key: 'chat', label: 'New chat', icon: ChatBubbleLeftIcon, onSelect: onNewChat },
    'separator',
    ...(todo ? [
      {
        key: 'due', label: 'Due date', icon: CalendarDaysIcon, detail: todo.dueDate ? dueText(todo.dueDate, now, todo.status, todo.dueWhen) : 'None',
        submenu: (flyout: Flyout, done: () => void) => (
          <DueMenu flyout={flyout} anchor={null} now={now} dueDate={todo.dueDate} dueWhen={todo.dueWhen} status={todo.status} title={todo.title} idKey={`nav-${todo.id}`} onClose={done} onDue={(due) => void updateTask(task.ref, due)} />
        ),
      },
      {
        key: 'priority', label: 'Priority', icon: FlagIcon, iconClass: `tk-prio-${5 - todo.priority}`, detail: priorityName(todo.priority),
        submenu: (flyout: Flyout, done: () => void) => (
          <PriorityMenu flyout={flyout} anchor={null} priority={todo.priority} title={todo.title} onClose={done} onPriority={(priority) => void updateTask(task.ref, { priority })} />
        ),
      },
      {
        key: 'repeat', label: 'Repeat', icon: ArrowPathIcon, detail: todo.recurrence ? repeatWords(todo.recurrence).replace(/^every /, '') : 'Never',
        submenu: (flyout: Flyout, done: () => void) => (
          <RepeatMenu flyout={flyout} anchor={null} recurrence={todo.recurrence} title={todo.title} onClose={done} onRepeat={(recurrence) => void updateTask(task.ref, { recurrence })} />
        ),
      },
    ] : []),
    ...(!task.done && subject ? [{
      key: 'snooze', label: snoozed ? 'Snoozed' : 'Snooze', icon: MoonIcon, detail: snoozed ? wakeLabel(new Date(subject.snoozedUntil!), now) : undefined,
      submenu: (flyout: Flyout, done: () => void) => (
        <SnoozeMenu flyout={flyout} anchor={null} now={now} todo={subject} onClose={done} onSnooze={(until) => void snoozeTask(task.ref, until)} onWake={() => void snoozeTask(task.ref, null)} />
      ),
    }] : []),
    ...(snoozed ? [{ key: 'wake', label: 'Wake now', icon: SunIcon, onSelect: () => void snoozeTask(task.ref, null) }] : []),
    // A sub-task is filed with its parent: moving the parent moves it.
    ...(todo?.parentId ? [] : [{
      key: 'folder', label: 'Move to', icon: FolderIcon, detail: folder?.name || PERSONAL,
      submenu: (flyout: Flyout, done: () => void) => <Menu flyout={flyout} anchor={null} label={`File “${task.title}”`} items={folders()} onClose={done} width={240} />,
    }]),
    'separator',
    task.done
      ? { key: 'reopen', label: task.kind === 'sheet' ? 'Put back on my list' : 'Reopen', icon: ArrowPathIcon, onSelect: () => void reopenTask(task.ref) }
      : { key: 'done', label: task.kind === 'sheet' ? 'Done for me' : 'Mark done', icon: CheckCircleIcon, detail: task.kind === 'sheet' ? 'Sheet unchanged' : undefined, onSelect: () => void completeTask(task.ref) },
    todo
      ? { key: 'tasks', label: 'Open in Tasks', icon: ArrowTopRightOnSquareIcon, onSelect: () => showInTasks(task.ref) }
      : { key: 'sheet', label: 'Open in the sheet', icon: TableCellsIcon, disabled: !task.url, onSelect: () => { if (task.url) window.open(task.url, '_blank', 'noopener,noreferrer') } },
    ...(todo ? ['separator' as const, { key: 'delete', label: 'Delete', icon: TrashIcon, danger: true, onSelect: () => void deleteTask(task.ref) }] : []),
  ]
  return <Menu anchor={null} point={point} label={`Task: ${task.title}`} items={items} onClose={onClose} width={250} />
}
