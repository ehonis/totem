import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useChat } from '../chat/store'
import { ThreadItem } from '../chat/ThreadList'
import { TI } from '../chat/ui'
import {
  IconArrowBackUp, IconArrowUpRight, IconCalendar, IconChevronDown, IconChevronUp, IconCircle, IconCircleCheck, IconExternalLink, IconFlag, IconFolder,
  IconMessage, IconPlus, IconRepeat, IconSubtask, IconTable, IconTrash, IconX, IconZzz,
} from '../chat/icons'
import { IconMessagePlus } from '../tasksnav/icons'
import { SHEET_PRIORITY_WORD, wakeLabel } from '../todos/board'
import { dueText } from '../todos/format'
import { DueMenu, PriorityMenu, priorityName, RepeatMenu, SnoozeMenu } from '../todos/TaskMenus'
import { repeatWords } from '../todos/TaskRow'
import '../todos/todos.css'
import { chatsByTask, resolveRef, snoozeSubject, type WorkTask } from './groups'
import { closeTaskCard, newTaskChat, openTaskCard, openTaskChat, pinTask, showInTasks, useTaskCard } from './card'
import { parentOf, subtasksOf } from './subtasks'
import { FolderField } from './FolderField'
import { folderLabel } from '../todos/folders'
import { usePhone, usePinFold } from '../chat/pins'
import { addSubtask, completeTask, deleteTask, findTask, getWork, linkT3, loadWork, reopenTask, setTaskFolder, snoozeT3, snoozeTask, unlinkT3, updateTask, useWork } from './state'
import { T3Threads } from './T3Threads'
import './work.css'

// A task's card, T3 Code's thread card for a task: the check circle and title, one
// row per setting with a dropdown (folder, due day, priority, repeat; snooze on a sheet row), its
// description, the chats working on it and the way to the Tasks page. Every change
// saves at once, through the same store the chats panel reads, and the Tasks page
// reads it again (todos/bus.ts). A sheet row shows read-only, but can be filed.
//
// It is drawn two ways:
// - Pinned (PinnedTask): the open chat's own task sits at the chat's top right for
//   as long as the chat is on screen, under the folder's card on a folder's page
//   (chat/ProjectCard.tsx; ChatView stacks both in `.vc-pins`). Nothing outside closes it; it folds to its
//   title row, and folds itself while the chat column is too narrow to keep it
//   beside the messages. When it is unfolded the messages and composer move left
//   to clear it (work.css). Not on a phone, where the strip opens the sheet.
// - A dialog (TaskCardHost, mounted once by App): any other task, opened from the
//   chats panel or the strip, in a modal over a backdrop, so it is edited without a
//   card hanging over the page. Esc, × or the backdrop close it. On a phone it is a
//   sheet from the bottom.

const PIN_FOLD_KEY = 'totem.taskPin.folded'

/** A menu or picker the card opened is up (they are portalled, and take Esc and outside clicks first). */
const menuUp = () => Boolean(document.querySelector('.wk-combo, .tk-menu'))

/**
 * Mounted once, by App: the dialog for whichever task is open. Only an open card reads
 * the task list: a subscription here keeps the list polled (work/state.ts), which with
 * no card up was a read every minute for nothing.
 */
export default function TaskCardHost() {
  const ref = useTaskCard()
  return ref ? <OpenTaskCard key={ref} taskRef={ref} /> : null
}

/** Waits between reads of the task list while an open card's task is unaccounted for. */
const REREAD_MS = [200, 2_000, 5_000, 15_000, 60_000]

function OpenTaskCard({ taskRef }: { taskRef: string }) {
  // Subscribing keeps the task store fresh while the card is up.
  const task = useWork(() => findTask(taskRef))
  // Nothing may have kept the list current while no card was open, so it is read on opening,
  // and a task that left it (deleted elsewhere) closes its card only after a read that covered
  // the task: one that succeeded and changed the list, and for a sheet row heard from the sheet
  // feed too (`sheetRead`: a fresh read of the sheet, or the bridge saying none is set up; a
  // failed or stale sheet read keeps the rows already held, so a row on screen stays). A read
  // that failed or was put off says nothing about the task: the card waits and reads again;
  // when the reads run out it settles anyway, rather than stay open unseen and polling.
  const [read, setRead] = useState(false)
  useEffect(() => {
    let alive = true
    let timer = 0
    const sheetRow = taskRef.startsWith('sheet:')
    const readList = async (attempt: number) => {
      const before = getWork()
      await loadWork()
      if (!alive) return
      const after = getWork()
      if ((after !== before && !after.error && (!sheetRow || after.sheetRead)) || attempt >= REREAD_MS.length) { setRead(true); return }
      timer = window.setTimeout(() => void readList(attempt + 1), REREAD_MS[attempt])
    }
    void readList(0)
    return () => { alive = false; window.clearTimeout(timer) }
  }, [taskRef])
  useEffect(() => { if (read && !task) closeTaskCard() }, [read, task])
  if (!task) return null
  return <TaskDialog key={task.ref} task={task} />
}

function TaskDialog({ task }: { task: WorkTask }) {
  const phone = usePhone()
  const card = useRef<HTMLDivElement>(null)

  // Leaving saves the field being typed in first (WebKit fires no blur on a field that is removed).
  const close = () => {
    const active = document.activeElement as HTMLElement | null
    if (active && card.current?.contains(active)) active.blur()
    closeTaskCard()
  }
  const latestClose = useRef(close)
  latestClose.current = close

  // Focus moves into the dialog, and back to what had it when it closes (unless
  // closing went somewhere that took focus, like a chat's composer).
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    card.current?.focus({ preventScroll: true })
    return () => {
      const now = document.activeElement
      if (before && before.isConnected && (!now || now === document.body)) before.focus?.({ preventScroll: true })
    }
  }, [])

  // Esc closes it, unless a menu or the folder picker over it is open (they close
  // themselves first); it takes the key, so a side panel listening on window stays.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || menuUp()) return
      event.preventDefault()
      latestClose.current()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  return createPortal(
    <div
      className={`wk-card-scrim${phone ? ' sheet' : ''}`}
      onPointerDown={(event) => { if (event.target === event.currentTarget && !menuUp()) close() }}
    >
      <CardBody task={task} mode={phone ? 'sheet' : 'dialog'} cardRef={card} onClose={close} />
    </div>,
    document.body,
  )
}

/**
 * The open chat's task, pinned at the chat's top right. ChatView mounts it inside
 * `.vc`; `visible` is whether the chat is the page on screen (it stays mounted
 * behind other pages), and only then does opening the task reveal this panel.
 */
export function PinnedTask({ taskRef, visible }: { taskRef: string; visible: boolean }) {
  const phone = usePhone()
  const task = useWork(() => findTask(taskRef))
  if (phone || !task) return null
  return <Pinned key={task.ref} task={task} visible={visible} />
}

function Pinned({ task, visible }: { task: WorkTask; visible: boolean }) {
  const card = useRef<HTMLDivElement>(null)
  // Opening the task elsewhere unfolds it for now, without changing the owner's choice.
  const { folded, setFolded, reveal } = usePinFold(PIN_FOLD_KEY, card)
  const [flash, setFlash] = useState(0)

  useEffect(() => {
    if (!visible) return
    return pinTask(task.ref, () => { reveal(); setFlash((n) => n + 1) })
  }, [visible, task.ref])

  useEffect(() => {
    if (!flash) return
    const t = window.setTimeout(() => setFlash(0), 900)
    return () => window.clearTimeout(t)
  }, [flash])

  return <CardBody task={task} mode="pinned" cardRef={card} folded={folded} onFold={setFolded} flash={flash > 0} />
}

type MenuKind = 'due' | 'priority' | 'repeat' | 'snooze'
type Mode = 'dialog' | 'sheet' | 'pinned'

interface BodyProps {
  task: WorkTask
  mode: Mode
  cardRef: React.RefObject<HTMLDivElement>
  /** A dialog's way out; a pinned card has none. */
  onClose?: () => void
  folded?: boolean
  onFold?: (folded: boolean) => void
  flash?: boolean
}

function CardBody({ task, mode, cardRef, onClose, folded = false, onFold, flash = false }: BodyProps) {
  const [menu, setMenu] = useState<{ kind: MenuKind; anchor: HTMLElement } | null>(null)
  const now = new Date()
  const todo = task.todo
  const projects = useChat((s) => s.projects)
  const sheet = task.sheet
  const pinned = mode === 'pinned'

  const title = useDraft(task.title, (next) => { if (todo && next.trim() && next.trim() !== todo.title) void updateTask(task.ref, { title: next.trim() }) })
  const description = useDraft(todo?.description ?? '', (next) => { if (todo && next !== todo.description) void updateTask(task.ref, { description: next }) })
  const snoozeable = snoozeSubject(task)
  const snoozed = Boolean(snoozeable?.snoozedUntil && new Date(snoozeable.snoozedUntil) > now)
  // Grows with its text (field-sizing is Chromium-only; the desktop app is WebKit).
  const titleBox = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = titleBox.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [title.bind.value, folded])
  const open = (kind: MenuKind) => (event: React.MouseEvent<HTMLButtonElement>) => setMenu({ kind, anchor: event.currentTarget })

  const parent = useWork((s) => parentOf(task, s.tasks))
  const head = (
    <div className="wk-card-head">
      {todo ? (
        <button type="button" className={`wk-check prio-${task.priority} ${task.done ? 'done' : ''}`} onClick={() => void (task.done ? reopenTask(task.ref) : completeTask(task.ref))} aria-label={task.done ? `Reopen “${task.title}”` : `Mark “${task.title}” done`} title={task.done ? 'Reopen' : 'Mark done'}>
          <TI icon={IconCircle} size={18} className="wk-check-off" />
          <TI icon={IconCircleCheck} size={18} className="wk-check-on" />
        </button>
      ) : (
        <button type="button" className={`wk-check sheet ${task.done ? 'done' : ''}`} onClick={() => void (task.done ? reopenTask(task.ref) : completeTask(task.ref))} aria-label={task.done ? `Put “${task.title}” back on your list` : `Mark “${task.title}” done for you (the sheet is unchanged)`} title={task.done ? 'Put back on your list' : 'Mark done for you; the sheet is unchanged'}>
          <TI icon={IconTable} size={16} className="wk-check-off" />
          <TI icon={IconCircleCheck} size={18} className="wk-check-on" />
        </button>
      )}
      {folded ? (
        <button type="button" className="wk-card-title static folded" onClick={() => onFold?.(false)} title="Show the task’s settings">{task.title}</button>
      ) : todo ? (
        <textarea
          ref={titleBox} className="wk-card-title" rows={1} aria-label="Title" {...title.bind}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.blur() }
            if (event.key === 'Escape') { event.preventDefault(); title.revert(); event.currentTarget.blur() }
          }}
        />
      ) : <h2 className="wk-card-title static">{task.title}</h2>}
      {pinned
        ? <button type="button" className="vc-icon-btn sm wk-card-close" onClick={() => onFold?.(!folded)} aria-expanded={!folded} aria-label={folded ? 'Show the task’s settings' : 'Fold the task'} title={folded ? 'Show the task’s settings' : 'Fold'}><TI icon={folded ? IconChevronDown : IconChevronUp} size={15} /></button>
        : <button type="button" className="vc-icon-btn sm wk-card-close" onClick={onClose} aria-label="Close" title="Close (Esc)"><TI icon={IconX} size={15} /></button>}
    </div>
  )

  const leave = pinned ? undefined : onClose
  const classes = ['wk-card', pinned ? 'vc-pin' : '', mode === 'sheet' ? 'sheet' : '', mode === 'dialog' ? 'dialog' : '', pinned ? 'pinned' : '', folded ? 'folded' : '', flash ? 'flash' : ''].filter(Boolean).join(' ')
  const label = pinned ? `This chat’s task: ${task.title}` : `Task: ${task.title}`

  return (
    <div
      ref={cardRef} className={classes} tabIndex={-1}
      {...(pinned ? { role: 'complementary' } : { role: 'dialog', 'aria-modal': true })}
      aria-label={label}
    >
      {parent && !folded && (
        <button type="button" className="wk-card-parent" onClick={() => openTaskCard(parent.ref)} title="Open the task this is part of">
          <TI icon={IconSubtask} size={13} />Part of <span>{parent.title}</span>
        </button>
      )}
      {head}
      {!folded && (
        <>
          <div className="wk-card-rows">
            <CardRow icon={IconFolder} label="Folder">
              {/* A sub-task is filed with its parent: moving the parent moves it. */}
              {todo?.parentId
                ? <span className="wk-card-value is-static" title="Filed with the task it is part of"><span>{folderLabel(task.folderId, projects)}</span></span>
                : <FolderField folderId={task.folderId} title={task.title} onPick={(id) => void setTaskFolder(task.ref, id)} className="wk-card-value" align="end" />}
            </CardRow>
            {todo ? (
              <>
                <CardRow icon={IconCalendar} label="Due">
                  <ValueButton empty={!todo.dueDate} onClick={open('due')} text={todo.dueDate ? dueText(todo.dueDate, now, todo.status, todo.dueWhen) : 'No date'} />
                </CardRow>
                <CardRow icon={IconFlag} label="Priority">
                  <ValueButton empty={todo.priority === 1} onClick={open('priority')} text={priorityName(todo.priority)} tone={`tk-prio-${5 - todo.priority}`} />
                </CardRow>
                <CardRow icon={IconRepeat} label="Repeat">
                  <ValueButton empty={!todo.recurrence} onClick={open('repeat')} text={todo.recurrence ? `Every ${repeatWords(todo.recurrence).replace(/^every /, '')}` : 'Does not repeat'} />
                </CardRow>
              </>
            ) : sheet && (
              <>
                <CardRow icon={IconCalendar} label="Due"><span className="wk-card-static">{sheet.dueDate ? dueText(sheet.dueDate, now) : 'No date'}</span></CardRow>
                <CardRow icon={IconFlag} label="Priority"><span className="wk-card-static">{sheet.priority ? SHEET_PRIORITY_WORD[sheet.priority] : 'None'}</span></CardRow>
                {(sheet.status || task.done) && <CardRow icon={IconCircle} label="Status"><span className="wk-card-static">{task.done ? `Done for you${sheet.status ? ` (${sheet.status} on the sheet)` : ''}` : sheet.status}</span></CardRow>}
                {!task.done && (
                  <CardRow icon={IconZzz} label="Snooze">
                    <ValueButton empty={!snoozed} onClick={open('snooze')} text={snoozed ? `Until ${wakeLabel(new Date(snoozeable!.snoozedUntil!), now)}` : 'Not snoozed'} />
                  </CardRow>
                )}
              </>
            )}
          </div>

          {todo ? (
            <textarea
              className="wk-card-desc" rows={2} aria-label="Description" placeholder="Add a description" {...description.bind}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); event.currentTarget.blur() }
                if (event.key === 'Escape') { event.preventDefault(); description.revert(); event.currentTarget.blur() }
              }}
            />
          ) : sheet?.notes ? <p className="wk-card-notes">{sheet.notes}</p> : null}

          {todo && !todo.parentId && <TaskSubtasks task={task} onLeave={leave} />}
          <TaskChats taskRef={task.ref} onLeave={leave} />
          {todo && <T3Threads threads={todo.t3Threads ?? []} onLink={(link, title) => linkT3(task.ref, link, title)} onUnlink={(thread) => unlinkT3(task.ref, thread.id)} onSnooze={(thread, until) => snoozeT3(task.ref, thread.id, until)} />}

          <div className="wk-card-foot">
            {todo
              ? <button type="button" className="wk-card-link" onClick={() => { leave?.(); showInTasks(task.ref) }}><TI icon={IconArrowUpRight} size={14} />Open in Tasks</button>
              : sheet && <a className="wk-card-link" href={sheet.url} target="_blank" rel="noreferrer"><TI icon={IconExternalLink} size={14} />Open in the sheet</a>}
            {sheet && (
              <button type="button" className="wk-card-link" onClick={() => void (task.done ? reopenTask(task.ref) : completeTask(task.ref))}>
                <TI icon={task.done ? IconArrowBackUp : IconCircleCheck} size={14} />{task.done ? 'Put back on my list' : 'Done for me'}
              </button>
            )}
            {todo && (
              <button type="button" className="wk-card-link danger" onClick={() => { leave?.(); void deleteTask(task.ref) }}><TI icon={IconTrash} size={14} />Delete</button>
            )}
          </div>
        </>
      )}

      {todo && menu?.kind === 'due' && <DueMenu anchor={menu.anchor} now={now} dueDate={todo.dueDate} dueWhen={todo.dueWhen} status={todo.status} title={todo.title} idKey={`card-${todo.id}`} onClose={() => setMenu(null)} onDue={(due) => void updateTask(task.ref, due)} />}
      {todo && menu?.kind === 'priority' && <PriorityMenu anchor={menu.anchor} priority={todo.priority} title={todo.title} onClose={() => setMenu(null)} onPriority={(priority) => void updateTask(task.ref, { priority })} />}
      {todo && menu?.kind === 'repeat' && <RepeatMenu anchor={menu.anchor} recurrence={todo.recurrence} title={todo.title} onClose={() => setMenu(null)} onRepeat={(recurrence) => void updateTask(task.ref, { recurrence })} />}
      {menu?.kind === 'snooze' && snoozeable && <SnoozeMenu anchor={menu.anchor} now={now} todo={snoozeable} onClose={() => setMenu(null)} onSnooze={(until) => void snoozeTask(task.ref, until)} onWake={() => void snoozeTask(task.ref, null)} />}
    </div>
  )
}

/**
 * A task's sub-tasks (one level), each with its check, a click to its card and a new
 * chat for it, and a line to add one. Finishing the task finishes the open ones too.
 */
function TaskSubtasks({ task, onLeave }: { task: WorkTask; onLeave?: () => void }) {
  const tasks = useWork((s) => s.tasks)
  const kids = useMemo(() => subtasksOf(task.ref, tasks), [task.ref, tasks])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const done = kids.filter((k) => k.done).length
  async function add() {
    const title = draft.trim()
    if (!title || busy) return
    setBusy(true)
    if (await addSubtask(task.ref, { title })) setDraft('')
    setBusy(false)
  }
  return (
    <div className="wk-card-section" aria-label="Sub-tasks">
      <div className="wk-card-section-head">
        <TI icon={IconSubtask} size={14} />
        <span>Sub-tasks{kids.length ? <span className="wk-card-count">{done}/{kids.length}</span> : null}</span>
      </div>
      {kids.map((k) => (
        <div key={k.ref} className={`wk-card-sub ${k.done ? 'done' : ''}`}>
          <button type="button" className={`wk-check prio-${k.priority} ${k.done ? 'done' : ''}`} onClick={() => void (k.done ? reopenTask(k.ref) : completeTask(k.ref))} aria-label={k.done ? `Reopen “${k.title}”` : `Mark “${k.title}” done`} title={k.done ? 'Reopen' : 'Mark done'}>
            <TI icon={IconCircle} size={16} className="wk-check-off" />
            <TI icon={IconCircleCheck} size={16} className="wk-check-on" />
          </button>
          <button type="button" className="wk-card-sub-title" onClick={() => openTaskCard(k.ref)} title={`${k.title}: open it`}>{k.title}</button>
          {!k.done && (
            <button type="button" className="vc-icon-btn sm" onClick={() => { onLeave?.(); newTaskChat(k.ref) }} aria-label={`New chat for “${k.title}”`} title="New chat for this sub-task">
              <TI icon={IconMessagePlus} size={14} />
            </button>
          )}
        </div>
      ))}
      <form className="wk-card-sub-add" onSubmit={(e) => { e.preventDefault(); void add() }}>
        <TI icon={IconPlus} size={14} />
        <input
          aria-label={`New sub-task of ${task.title}`} placeholder="Add a sub-task" value={draft} disabled={busy}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape' && draft) { e.stopPropagation(); setDraft('') } }}
        />
      </form>
    </div>
  )
}

/** The chats linked to a task, each one click away, and a new one for it. The card and the Tasks page's pane both show it. */
export function TaskChats({ taskRef, onLeave }: { taskRef: string; onLeave?: () => void }) {
  const threads = useChat((s) => s.threads)
  const tasks = useWork((s) => s.tasks)
  const activeId = useChat((s) => s.activeId)
  const runs = useChat((s) => s.runs)
  const chats = useMemo(() => chatsByTask(threads, tasks).get(resolveRef(taskRef, tasks)) || [], [threads, tasks, taskRef])
  return (
    <div className="wk-card-section" aria-label="Chats">
      <div className="wk-card-section-head">
        <TI icon={IconMessage} size={14} />
        <span>Chats{chats.length ? <span className="wk-card-count">{chats.length}</span> : null}</span>
        <button type="button" className="wk-card-link" onClick={() => { onLeave?.(); newTaskChat(taskRef) }}><TI icon={IconPlus} size={13} />New chat</button>
      </div>
      {chats.length ? (
        <div className="wk-card-chats">
          {chats.map((t) => <ThreadItem key={t.id} t={t} active={t.id === activeId} live={!!runs[t.id]} onOpen={(id) => { onLeave?.(); openTaskChat(id) }} />)}
        </div>
      ) : <p className="wk-card-empty">No chat is working on it yet.</p>}
    </div>
  )
}

function CardRow({ icon, label, children }: { icon: React.ComponentType<any>; label: string; children: React.ReactNode }) {
  return (
    <div className="wk-card-row">
      <span className="wk-card-label"><TI icon={icon} size={15} />{label}</span>
      {children}
    </div>
  )
}

function ValueButton({ text, empty, tone = '', onClick }: { text: string; empty?: boolean; tone?: string; onClick: (event: React.MouseEvent<HTMLButtonElement>) => void }) {
  return (
    <button type="button" className={`wk-card-value${empty ? ' is-empty' : ''} ${tone}`.trim()} aria-haspopup="menu" onClick={onClick}>
      <span>{text}</span><TI icon={IconChevronDown} size={13} className="wk-folder-field-chev" />
    </button>
  )
}

/** A text field that saves when it loses focus, and follows the saved value while not being edited. */
function useDraft(saved: string, commit: (next: string) => void) {
  const [draft, setDraft] = useState(saved)
  const editing = useRef(false)
  // Esc puts the text back and then blurs: that blur must not save what was typed.
  const reverted = useRef(false)
  // What an unmount mid-edit (the card closed some other way) still has to save.
  const latest = useRef({ draft, commit })
  latest.current = { draft, commit }
  useEffect(() => { if (!editing.current) setDraft(saved) }, [saved])
  useEffect(() => () => { if (editing.current) { editing.current = false; latest.current.commit(latest.current.draft) } }, [])
  return {
    revert: () => { reverted.current = true; setDraft(saved); editing.current = false },
    bind: {
      value: draft,
      onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => { editing.current = true; setDraft(event.target.value) },
      onBlur: () => {
        editing.current = false
        if (reverted.current) { reverted.current = false; return }
        commit(draft)
      },
    },
  }
}
