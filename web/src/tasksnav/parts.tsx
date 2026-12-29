// The tasks in the chats panel (ChatsNav.tsx): the data (open tasks in the panel's scope
// by due day, snoozed sheet rows, each task's chats), a task's row with its check and
// New chat buttons (and Snooze on a sheet row), a task with its chats and sub-tasks under
// it, and the Tasks card at the panel's foot.
import React, { useCallback, useMemo, useRef, useState } from 'react'
import { useChat } from '../chat/store'
import { useLiveIds } from '../chat/liveIds'
import { ThreadItem } from '../chat/ThreadList'
import T3ThreadItem from '../work/T3ThreadItem'
import type { SidebarScope } from '../chat/sidebar'
import ProjectIcon from '../chat/ProjectIcon'
import { TI } from '../chat/ui'
import { IconChecklist, IconChevronDown, IconChevronRight, IconSquare, IconSquareCheck, IconTable, IconZzz, IconMessagePlus, IconUser, IconAlarmOff, IconRefresh, IconSubtask } from './icons'
import { SnoozeMenu } from '../todos/TaskMenus'
import { wakeLabel } from '../todos/board'
import { chatsByTask, dueLabel, folderOf, snoozeSubject, type WorkTask } from '../work/groups'
import { completeTask, loadWork, snoozeTask, useWork } from '../work/state'
import { openTaskCard } from '../work/card'
import { nestSections, parentOf, progressLabel, type TaskFamily } from '../work/subtasks'
import { useTaskContextMenu } from './TaskContextMenu'
import { PERSONAL } from '../todos/folders'
import { dueNow, scopedTasks, snoozedTasks, taskActivity, taskSections, wakeOf, type TaskGroup } from './lists'
import type { ChatThread, Project } from '../chat/types'
import '../work/work.css'
import './tasksnav.css'

export function useTaskData(scope: SidebarScope, now: number) {
  const tasks = useWork((s) => s.tasks)
  const loaded = useWork((s) => s.loaded)
  const error = useWork((s) => s.error)
  // Only the chats with a task: a word streamed into any other chat changes nothing here.
  const linked = useKept(useChat((s) => s.threads).filter(hasTask), sameItems)
  const projects = useChat((s) => s.projects)
  const running = useLiveIds()
  const draftTaskId = useChat((s) => (!s.activeId ? s.draftTaskId : null))
  const live = useCallback((id: string) => running.has(id), [running])
  const scoped = useMemo(() => scopedTasks(tasks, scope, projects), [tasks, scope, projects])
  const sections = useMemo(() => taskSections(scoped, new Date(now)), [scoped, now])
  const snoozed = useMemo(() => snoozedTasks(scoped, now), [scoped, now])
  // How many chats each task has and what they are doing. The same map until one of those
  // changes, so a word streamed into a task's chat redraws no task.
  const work = useKept(useMemo(
    () => new Map([...chatsByTask(linked, tasks)].map(([ref, chats]) => [ref, { count: chats.length, activity: taskActivity(chats, live) }])),
    [linked, tasks, live],
  ), sameWork)
  const open = sections.reduce((n, s) => n + s.tasks.length, 0)
  return useMemo(
    () => ({ now, tasks, projects, live, loaded, error, draftTaskId, sections, snoozed, work, open }),
    [now, tasks, projects, live, loaded, error, draftTaskId, sections, snoozed, work, open],
  )
}

const hasTask = (t: ChatThread) => !!t.taskId && !!t.messages?.length

const sameItems = <T,>(a: T[], b: T[]) => a.length === b.length && a.every((x, i) => x === b[i])
type TaskWork = Map<string, { count: number; activity: ReturnType<typeof taskActivity> }>
const sameWork = (a: TaskWork, b: TaskWork) => a.size === b.size && [...a].every(([ref, w]) => b.get(ref)?.count === w.count && b.get(ref)?.activity === w.activity)

/**
 * Last time's value while it is the `same` as this one. It writes a ref during render, which
 * is safe here: the write is idempotent (it only ever holds a value equal to what this render
 * returns), so a render React throws away leaves nothing a later render could read wrongly.
 */
export function useKept<T>(value: T, same: (a: T, b: T) => boolean): T {
  const ref = useRef(value)
  if (ref.current !== value && !same(ref.current, value)) ref.current = value
  return ref.current
}

export type TaskData = ReturnType<typeof useTaskData>

/** What the panel does with New chat on a task: start a chat for it in its folder (pick.ts), and show the chat page. */
export type PickTask = (ref: string) => void

/** Nothing to list, or the list could not be read (said, with Retry; never "No open tasks"). */
export function TasksEmpty({ d }: { d: TaskData }) {
  if (d.error && !d.open) {
    return (
      <div className="st-empty st-error" role="status">
        <span>Couldn’t load your tasks · {d.error}</span>
        <button type="button" className="st-more" onClick={() => void loadWork()}><TI icon={IconRefresh} size={13} />Retry</button>
      </div>
    )
  }
  return d.loaded && !d.open ? <p className="st-empty">No open tasks.</p> : null
}

/** A task's folder, small: its icon and name, Personal when unfiled. */
export function FolderTag({ task, projects }: { task: WorkTask; projects: Project[] }) {
  const folder = folderOf(task, projects)
  const parent = folder?.parentId ? projects.find((p) => p.id === folder.parentId) : undefined
  return (
    <span className="st-folder" title={parent ? `${parent.name} › ${folder!.name}` : folder?.name || PERSONAL}>
      {folder ? <ProjectIcon p={folder} size={12} /> : <TI icon={IconUser} size={12} />}
      <span>{folder?.name || PERSONAL}</span>
    </span>
  )
}

export function DueTag({ task, now }: { task: WorkTask; now: Date }) {
  const due = dueLabel(task.dueDate, now)
  return due ? <span className={`wk-due ${due.tone}`}>{due.text}</span> : null
}

/** The square box every task here is led by (a chat is led by its model's logo): done for a local task, done for him alone for a sheet row (the sheet is untouched). */
export function TaskCheck({ task, size = 20 }: { task: WorkTask; size?: number }) {
  const sheet = task.kind === 'sheet'
  return (
    <button
      type="button" className={`wk-check st-check ${sheet ? 'sheet' : `prio-${task.priority}`}`} onClick={(e) => { e.stopPropagation(); void completeTask(task.ref) }}
      aria-label={sheet ? `Mark “${task.title}” done for you (the sheet is unchanged)` : `Mark “${task.title}” done`}
      title={sheet ? `${task.status ? `${task.status} on the sheet. ` : ''}Mark done for you; the sheet is unchanged` : 'Mark done'}
    >
      <TI icon={IconSquare} size={size} className="wk-check-off" />
      <TI icon={IconSquareCheck} size={size} className="wk-check-on" />
    </button>
  )
}

/** A sheet row's zzz button and its menu (Settings → Tasks › Snooze options, or a time). Tasks are not snoozed. */
export function SnoozeButton({ task, now, onOpenChange }: { task: WorkTask; now: Date; onOpenChange?: (open: boolean) => void }) {
  const [open, setOpen] = useState(false)
  const subject = snoozeSubject(task)
  const ref = useRef<HTMLButtonElement>(null)
  const toggle = (v: boolean) => { setOpen(v); onOpenChange?.(v) }
  return (
    <>
      <button ref={ref} type="button" className="vc-thread-act" onClick={(e) => { e.stopPropagation(); toggle(!open) }} aria-label={`Snooze “${task.title}”`} title="Snooze" aria-haspopup="menu" aria-expanded={open}>
        <TI icon={IconZzz} size={15} />
      </button>
      {open && subject && <SnoozeMenu
        anchor={ref.current} now={now} todo={subject} onClose={() => toggle(false)}
        onSnooze={(until) => void snoozeTask(task.ref, until)} onWake={() => void snoozeTask(task.ref, null)}
      />}
    </>
  )
}

/**
 * One task: its box, its title with the folder under it, its due day, and on hover New
 * chat (and Snooze on a sheet row). A click on the row opens the task (its card), never a
 * chat; New chat is the way to start one. Memoised, like the chat rows: `d` (useTaskData)
 * and `pick` stay the same objects while a reply streams.
 */
export const TaskLine = React.memo(function TaskLine({ task, d, pick, compact = false, quiet = false, sub = false }: {
  task: WorkTask; d: TaskData; pick: PickTask; compact?: boolean
  /** Its chats in play are drawn right under it: no chat count or dot. */
  quiet?: boolean
  /** Drawn indented under its parent's row, so it names neither the parent nor the folder. */
  sub?: boolean
}) {
  const [menu, setMenu] = useState(false)
  const now = new Date(d.now)
  const work = quiet ? undefined : d.work.get(task.ref)
  const activity = work?.activity ?? null
  const selected = d.draftTaskId === task.ref
  // A sub-task away from its parent's row names the parent where the folder goes (they share it).
  const parent = sub ? null : parentOf(task, d.tasks)
  const parts = progressLabel(task)
  const count = work?.count ?? 0
  const start = () => pick(task.ref)
  // The row picked for the chat being written stays in view (the list is long).
  const ref = useRef<HTMLDivElement>(null)
  const context = useTaskContextMenu(task, ref, start)
  // Only when it becomes the pick, never on arrival, which would scroll the composer away.
  const was = useRef(selected)
  React.useEffect(() => {
    if (selected && !was.current) ref.current?.scrollIntoView?.({ block: 'nearest' })
    was.current = selected
  }, [selected])
  return (
    <div
      ref={ref} className={`st-task ${compact ? 'compact' : ''} ${sub ? 'sub' : ''} ${selected ? 'on' : ''} ${menu || context.open ? 'menu-open' : ''} ${context.renaming ? 'renaming' : ''}`}
      onContextMenu={context.onContextMenu}
    >
      <TaskCheck task={task} size={sub ? 17 : 20} />
      {context.field ?? <button type="button" className="st-task-main" onClick={() => openTaskCard(task.ref)} title={`Open “${task.title}”`} aria-haspopup="dialog">
        <span className="st-task-title">
          <span className="st-task-name">{task.title}</span>
          {activity === 'live' ? <span className="vc-live-dot" aria-label="A chat is answering" /> : activity === 'waiting' ? <span className="vc-reply-dot" aria-label="A chat is waiting on you" /> : null}
        </span>
        {(!sub || parts || count > 0) && (
          <span className="st-task-sub">
            {parent
              ? <span className="st-folder st-parent" title={`Part of ${parent.title}`}><TI icon={IconSubtask} size={12} /><span>{parent.title}</span></span>
              : !sub && <FolderTag task={task} projects={d.projects} />}
            {task.kind === 'sheet' && <span className="st-count st-sheet" title="From the shared sheet"><TI icon={IconTable} size={12} /></span>}
            {parts && <span className="st-count st-parts" title={`${parts} sub-tasks done`}>{parts}</span>}
            {count > 0 && <span className="st-count">{count} chat{count === 1 ? '' : 's'}</span>}
          </span>
        )}
      </button>}
      <DueTag task={task} now={now} />
      <div className="st-task-acts">
        {task.kind === 'sheet' && <SnoozeButton task={task} now={now} onOpenChange={setMenu} />}
        <button type="button" className="vc-thread-act" onClick={(e) => { e.stopPropagation(); start() }} aria-label={`New chat for “${task.title}”`} title="New chat for this task">
          <TI icon={IconMessagePlus} size={15} />
        </button>
      </div>
      {context.menu}
    </div>
  )
})

/** A snoozed sheet row: when it is back, and Wake now. */
export const SnoozedLine = React.memo(function SnoozedLine({ task, d, pick }: { task: WorkTask; d: TaskData; pick: PickTask }) {
  const wake = wakeOf(task)
  const ref = useRef<HTMLDivElement>(null)
  const context = useTaskContextMenu(task, ref, () => pick(task.ref))
  return (
    <div
      ref={ref} className={`st-task snoozed ${context.open ? 'menu-open' : ''} ${context.renaming ? 'renaming' : ''}`}
      onContextMenu={context.onContextMenu}
    >
      <TI icon={IconZzz} size={14} className="st-snoozed-glyph" />
      {context.field ?? <span className="st-task-main static">
        <span className="st-task-title"><span className="st-task-name">{task.title}</span></span>
        <span className="st-task-sub">
          <FolderTag task={task} projects={d.projects} />
          {wake && <span className="st-wake">Back {wakeLabel(new Date(wake), new Date(d.now))}</span>}
        </span>
      </span>}
      <div className="st-task-acts">
        <button type="button" className="vc-thread-act" onClick={() => void snoozeTask(task.ref, null)} aria-label={`Wake “${task.title}” now`} title="Wake now">
          <TI icon={IconAlarmOff} size={15} />
        </button>
      </div>
      {context.menu}
    </div>
  )
})

const hasRows = (group: TaskGroup) => group.chats.length > 0 || group.t3.length > 0

function GroupChats({ group, d, activeId, onOpen }: { group: TaskGroup; d: TaskData; activeId: string | null; onOpen: (id: string) => void }) {
  if (!hasRows(group)) return null
  return (
    <div className="tn-group-chats">
      {group.chats.map((t) => <ThreadItem key={t.id} t={t} card now={d.now} active={t.id === activeId} live={d.live(t.id)} onOpen={onOpen} />)}
      {group.t3.map((r) => <T3ThreadItem key={r.key} row={r} />)}
    </div>
  )
}

/** A task with everything in play for it on one line down from its box: its chats, then each open sub-task with its own chats a step further in. */
export const TaskGroupRows = React.memo(function TaskGroupRows({ group, d, pick, activeId, onOpen }: { group: TaskFamily; d: TaskData; pick: PickTask; activeId: string | null; onOpen: (id: string) => void }) {
  return (
    <div className="tn-group" role="group" aria-label={group.task.title}>
      <TaskLine task={group.task} d={d} pick={pick} compact quiet={hasRows(group)} />
      <div className="tn-group-body">
        <GroupChats group={group} d={d} activeId={activeId} onOpen={onOpen} />
        {group.subs.map((s) => (
          <div key={s.task.ref} className="tn-sub">
            <TaskLine task={s.task} d={d} pick={pick} compact quiet={hasRows(s)} sub />
            <GroupChats group={s} d={d} activeId={activeId} onOpen={onOpen} />
          </div>
        ))}
      </div>
    </div>
  )
})

const OPEN_KEY = 'totem.tasks.openDue'
const readOpen = (): string[] => { try { const v = JSON.parse(localStorage.getItem(OPEN_KEY) || 'null'); return Array.isArray(v) ? v : [] } catch { return [] } }

function Fold({ id, label, count, open, toggle, children }: { id: string; label: string; count: number; open: boolean; toggle: (id: string) => void; children?: React.ReactNode }) {
  return (
    <div className={`tn-section ${id}`}>
      <button type="button" className="tn-section-head" onClick={() => toggle(id)} aria-expanded={open}>
        <TI icon={open ? IconChevronDown : IconChevronRight} size={14} />
        <span className="tn-section-name">{label}</span>
        <span className="tn-count">{count}</span>
      </button>
      {children}
    </div>
  )
}

/**
 * The Tasks card at the panel's foot: the open tasks in the scope that are not drawn
 * among the chats above (`skip`), by due day (Today, Overdue, Next 7 days, Later, No date), then the
 * snoozed sheet rows. Each folds, all folded until he opens one, kept per device.
 * `folded`: only its header, while Snoozed or Settled is open under it; `onUnfold` closes that.
 */
export function TasksCard({ d, pick, skip, folded, onUnfold }: { d: TaskData; pick: PickTask; skip: ReadonlySet<string>; folded: boolean; onUnfold: () => void }) {
  const [opened, setOpened] = useState(readOpen)
  const toggle = useCallback((id: string) => setOpened((cur) => {
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]
    try { localStorage.setItem(OPEN_KEY, JSON.stringify(next)) } catch { /* private window */ }
    return next
  }), [])
  const nested = useMemo(() => {
    const left = d.sections.map((s) => ({ ...s, tasks: s.tasks.filter((t) => !skip.has(t.ref)) }))
    const { sections, under } = nestSections(left)
    return { sections: sections.filter((s) => s.tasks.length), under, due: dueNow(left) }
  }, [d.sections, skip])
  const { sections, under, due } = nested
  const says = (d.loaded || !!d.error) && !d.open
  if (!sections.length && !d.snoozed.length && !says) return null
  return (
    <section className={`tn-card ${folded ? 'folded' : ''}`} aria-label="Tasks">
      {/* Folded, the whole header brings the card back; on the keyboard the open shelf's own button does. */}
      <header className="tn-card-head" onClick={folded ? onUnfold : undefined}>
        <TI icon={IconChecklist} size={16} />
        <h3>Tasks</h3>
        {due > 0 && <span className="tn-due" title={`${due} task${due === 1 ? '' : 's'} due today or overdue`}>{due} due</span>}
      </header>
      {!folded && (
        <div className="tn-card-body">
          {sections.map((s) => {
            const open = opened.includes(s.id)
            // Folded, the task picked for the chat being written still shows, naming its parent if it has one.
            const rows = open ? s.tasks : s.tasks.filter((t) => t.ref === d.draftTaskId)
            return (
              <Fold key={s.id} id={s.id} label={s.label} count={s.tasks.length} open={open} toggle={toggle}>
                {rows.map((t) => <TaskLine key={t.ref} task={t} d={d} pick={pick} compact sub={open && under.has(t.ref)} />)}
              </Fold>
            )
          })}
          <TasksEmpty d={d} />
          {d.snoozed.length > 0 && (
            <Fold id="snoozed" label="Snoozed sheet rows" count={d.snoozed.length} open={opened.includes('snoozed')} toggle={toggle}>
              {opened.includes('snoozed') && d.snoozed.map((t) => <SnoozedLine key={t.ref} task={t} d={d} pick={pick} />)}
            </Fold>
          )}
        </div>
      )}
    </section>
  )
}
