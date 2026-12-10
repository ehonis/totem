// The chats panel's Tasks face: the owner's tasks and the shared sheet's action
// items, each carrying the chat folder it is filed under, kept in one small store
// the panel, the task card, the composer's task strip and the pickers all read.
//
// Read on first use, again every minute while something is watching, when the
// window comes back into focus, and whenever the Tasks page or a chat's agent
// changes a task (todos/bus.ts). Every change is drawn at once, put back if the
// bridge says no, and told to the Tasks page, which reads again.
import { useSyncExternalStore } from 'react'
import * as todoApi from '../api'
import { ApiError, AuthError, getSheetFeed, getTodo, getTodoBoard } from '../api'
import { WAKE_FRESH } from '../wake'
import { pushError, pushToast } from '../toast'
import { getState as chatState } from '../chat/store'
import { announcing, onTasksChanged } from '../todos/bus'
import { rollsOnCompletion, wakeLabel } from '../todos/board'
import type { SheetFeed, T3SnoozeSent, Todo, TodoPatch } from '../todos/types'
import { fromSheet, fromTodo, isOpenTodo, resolveRef, type WorkTask } from './groups'

const createBoardTodo = announcing('work', todoApi.createBoardTodo)
const updateBoardTodo = announcing('work', todoApi.updateBoardTodo)
const moveBoardTodo = announcing('work', todoApi.moveBoardTodo)
const deleteBoardTodo = announcing('work', todoApi.deleteBoardTodo)
const restoreBoardTodo = announcing('work', todoApi.restoreBoardTodo)
const fileSheetRow = announcing('work', todoApi.fileSheetRow, { sheet: true })
const markSheetRow = announcing('work', todoApi.markSheetRow, { sheet: true })
const linkT3Thread = announcing('work', todoApi.linkT3Thread)
const unlinkT3Thread = announcing('work', todoApi.unlinkT3Thread)
const followUpBoardTodo = announcing('work', todoApi.followUpTodo)
const snoozeT3Thread = announcing('work', todoApi.snoozeT3Thread)

export interface WorkState {
  /** Local tasks on the board (open and done) plus sheet rows, by ref. */
  tasks: WorkTask[]
  /** The sheet's display name, when one is set up. */
  sheetName: string
  /** Where the sheet's rows land until filed, or null. */
  sheetFolder: string | null
  /**
   * The last read settled which rows the sheet has: a fresh read of it, or the bridge saying
   * none is set up. False after a read that failed or came back `stale` (the bridge could not
   * read the sheet), when the rows held are the last ones known, not proof a row is gone.
   */
  sheetRead: boolean
  loaded: boolean
  error: string
}

let state: WorkState = { tasks: [], sheetName: '', sheetFolder: null, sheetRead: false, loaded: false, error: '' }
const subs = new Set<() => void>()
let onAuthError: () => void = () => {}

function set(patch: Partial<WorkState> | ((s: WorkState) => Partial<WorkState>)) {
  state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) }
  subs.forEach((fn) => fn())
}

export const getWork = () => state

let watchers = 0
let timer = 0
let stopListening: (() => void) | null = null
// When a read last went through. Focus within WAKE_FRESH of it reads nothing (Alt-Tab
// back and forth fired one each time); the minute's poll and every change still read.
let loadedAt = 0
const onFocus = () => { if (Date.now() - loadedAt >= WAKE_FRESH) void loadWork() }

function subscribe(fn: () => void) {
  subs.add(fn)
  watchers += 1
  if (watchers === 1) {
    if (!state.loaded) void loadWork()
    timer = window.setInterval(() => { if (document.visibilityState === 'visible') void loadWork() }, 60_000)
    window.addEventListener('focus', onFocus)
    // The Tasks page or a chat's agent changed something: read again.
    stopListening = onTasksChanged('work', () => { void loadWork() })
  }
  return () => {
    subs.delete(fn)
    watchers -= 1
    if (watchers === 0) {
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
      stopListening?.()
      stopListening = null
    }
  }
}

const idle = () => () => {}

/** `watch` false reads the store without keeping it loaded and polled (a chat with no task). */
export function useWork<T>(select: (s: WorkState) => T, watch = true): T {
  return useSyncExternalStore(watch ? subscribe : idle, () => select(state))
}

/** App's sign-out, for a 401 on any of these reads. */
export function installWorkAuth(fn: () => void) { onAuthError = fn }

function fail(e: unknown, fallback: string) {
  if (e instanceof AuthError) { onAuthError(); return }
  pushError((e instanceof Error && e.message) || fallback)
}

// Local tasks that a chat links to but the board no longer lists (finished long
// ago and archived, say), read one by one so a chat can still name its task.
const fetchedExtra = new Set<string>()

let inflight: Promise<void> | null = null
let again = false
let changes = 0

const local = (todo: Todo, now = new Date()): WorkTask => ({ ...fromTodo(todo), hidden: todo.status !== 'done' && !isOpenTodo(todo, now) })

export function loadWork(): Promise<void> {
  // Asked again while a read is out (a change just landed): one more read after it.
  if (inflight) { again = true; return inflight }
  inflight = (async () => {
    const before = changes
    try {
      const [board, sheet] = await Promise.all([
        getTodoBoard(),
        getSheetFeed().catch(() => null as SheetFeed | null),
      ])
      // A change made while this read was out wins over what it read; read again after it.
      if (changes !== before) { again = true; return }
      const now = new Date()
      const todos = board.todos.filter((t) => !t.deletedAt).map((t) => local(t, now))
      // The board answers for what it lists: a read of one of them still out is older.
      for (const t of todos) if (extraReads.has(t.ref)) extraReads.set(t.ref, extraReads.get(t.ref)! + 1)
      const keep = state.tasks.filter((t) => t.kind === 'local' && fetchedExtra.has(t.ref) && !todos.some((l) => l.ref === t.ref))
      // Only a fresh read or "not set up" says which rows the sheet has. A read that failed, or a
      // stale one with no last good list behind it (the bridge has not read the sheet since it
      // started), keeps the rows already held; a stale one carrying the bridge's last good list
      // is drawn, but proves no row gone either (`sheetRead`).
      const sure = sheet !== null && (!sheet.configured || !sheet.stale)
      const held = !sure && (sheet === null || (sheet.configured && sheet.fetchedAt === null))
      // Rows marked done or snoozed come too, so a chat can still name its row and the card can put it back.
      const rows = held
        ? state.tasks.filter((t) => t.kind === 'sheet')
        : sheet?.configured ? [...sheet.items, ...(sheet.hidden ?? [])].map(fromSheet) : []
      set((s) => ({
        tasks: [...todos, ...keep, ...rows],
        sheetName: held ? s.sheetName : sheet?.configured ? sheet.title || 'Shared sheet' : '',
        sheetFolder: held ? s.sheetFolder : sheet?.configured ? sheet.defaultFolderId ?? null : null,
        sheetRead: sure,
        loaded: true,
        error: '',
      }))
      loadedAt = Date.now()
      // The tasks only a chat names (archived, say) are read again too: a parent's move, trip
      // to the bin or restore changes them on the bridge, and the board does not carry them.
      for (const ref of fetchedExtra) if (!purged.has(ref) && !todos.some((l) => l.ref === ref)) void refreshExtra(ref)
    } catch (e) {
      if (e instanceof AuthError) { onAuthError(); return }
      set({ loaded: true, error: (e instanceof Error && e.message) || 'Tasks could not be read.' })
    } finally {
      inflight = null
      if (again) { again = false; queueMicrotask(() => { void loadWork() }) }
    }
  })()
  return inflight
}

// Each extra task's latest read: an older answer (or one the board has answered since) never draws.
const extraReads = new Map<string, number>()
// Extra tasks the bridge no longer has (purged from the bin): not read again.
const purged = new Set<string>()

/**
 * A task the board does not list, read (again): drawn, or dropped while it is in the bin.
 * It stays tracked, so the next read of the board reads it again (back from the bin, say).
 */
function refreshExtra(ref: string) {
  const seq = (extraReads.get(ref) ?? 0) + 1
  extraReads.set(ref, seq)
  const before = changes
  return getTodo(ref)
    .then(({ todo }) => {
      if (extraReads.get(ref) !== seq || changes !== before) return
      set((s) => {
        const rest = s.tasks.filter((t) => t.ref !== ref)
        return { tasks: todo.deletedAt ? rest : [...rest, local(todo)] }
      })
    })
    .catch((e) => {
      // Purged from the bin: gone for good, so off the list and never read again.
      if (e instanceof ApiError && e.status === 404) { purged.add(ref); set((s) => ({ tasks: s.tasks.filter((t) => t.ref !== ref) })) }
      // Unreachable: keep what is drawn until the next read.
    })
}

/** A task by ref; a local one the board does not list is read in the background. */
export function findTask(stored: string | undefined | null): WorkTask | null {
  if (!stored) return null
  const ref = resolveRef(stored, state.tasks)
  const found = state.tasks.find((t) => t.ref === ref)
  if (found) return found
  if (state.loaded && !ref.startsWith('sheet:') && !fetchedExtra.has(ref)) {
    fetchedExtra.add(ref)
    void refreshExtra(ref)
  }
  return null
}

function replaceTask(next: WorkTask) {
  changes += 1
  set((s) => ({ tasks: s.tasks.some((t) => t.ref === next.ref) ? s.tasks.map((t) => (t.ref === next.ref ? next : t)) : [next, ...s.tasks] }))
}

const quote = (title: string) => `“${title.length > 48 ? `${title.slice(0, 47)}…` : title}”`

// Each local task's edit count: a slow answer to an older edit never draws over a newer one.
const edits = new Map<string, number>()

/**
 * Change a local task's fields (due date, priority, folder, note…): drawn at once,
 * put back if the bridge refuses. Returns the saved task, or null.
 */
export async function updateTask(ref: string, patch: TodoPatch): Promise<Todo | null> {
  const before = state.tasks.find((t) => t.ref === ref)
  if (!before?.todo) return null
  const seq = (edits.get(ref) ?? 0) + 1
  edits.set(ref, seq)
  replaceTask(local({ ...before.todo, ...patch } as Todo))
  try {
    const { todo } = await updateBoardTodo(ref, patch)
    if (edits.get(ref) === seq) replaceTask(local(todo))
    // A parent's folder moves its sub-tasks on the bridge: read them again.
    if ('folderId' in patch && todo.subtasks?.total) void loadWork()
    return todo
  } catch (e) {
    if (edits.get(ref) === seq) replaceTask(before)
    fail(e, 'The change was not saved.')
    return null
  }
}

/**
 * Link a T3 Code thread to a local task (a thread ID or link copied from T3 Code). Answers
 * the refusal's words for the field to show, rather than a toast.
 */
export async function linkT3(ref: string, link: string, title?: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const { todo } = await linkT3Thread(ref, link, title)
    replaceTask(local(todo))
    return { ok: true }
  } catch (e) {
    if (e instanceof AuthError) { onAuthError(); return { ok: false } }
    return { ok: false, error: (e instanceof Error && e.message) || 'The thread could not be linked.' }
  }
}

/** Unlink one of a task's T3 Code threads, by its link id. */
export async function unlinkT3(ref: string, linkId: string): Promise<boolean> {
  try {
    const { todo } = await unlinkT3Thread(ref, linkId)
    replaceTask(local(todo))
    return true
  } catch (e) {
    fail(e, 'The thread could not be unlinked.')
    return false
  }
}

/**
 * Snooze one of a task's T3 Code threads here and in T3 Code, or wake it (null). Answers
 * whether T3 Code heard (work/T3Threads.tsx t3SnoozeToast says so), or null when it failed.
 */
export async function snoozeT3(ref: string, linkId: string, until: Date | null): Promise<T3SnoozeSent | null> {
  try {
    const { todo, t3 } = await snoozeT3Thread(ref, linkId, until)
    replaceTask(local(todo))
    // The snooze is the thread's: other tasks linking it changed too.
    void loadWork()
    return t3
  } catch (e) {
    fail(e, until ? 'The thread could not be snoozed.' : 'The thread could not be woken.')
    return null
  }
}

/** File a task under a project or folder, or make it Personal with null. */
export async function setTaskFolder(ref: string, projectId: string | null) {
  const task = state.tasks.find((t) => t.ref === resolveRef(ref, state.tasks))
  if (!task) return
  if (task.kind === 'local') { await updateTask(task.ref, { folderId: projectId }); return }
  replaceTask({ ...task, folderId: projectId, ...(task.sheet ? { sheet: { ...task.sheet, folderId: projectId, folderDefault: false } } : {}) })
  try {
    await fileSheetRow(task.ref, projectId)
    void loadWork()
  } catch (e) {
    replaceTask(task)
    fail(e, 'The task could not be filed there.')
  }
}

/**
 * Mark a sheet row done or snoozed for the owner only, or put it back with null:
 * kept in Totem, never written to the sheet. Drawn at once, with Undo.
 */
export async function markSheet(ref: string, next: 'done' | 'snoozed' | null, until: Date | null = null) {
  const before = state.tasks.find((t) => t.ref === resolveRef(ref, state.tasks))
  if (!before || before.kind !== 'sheet') return
  const mark = next ? { state: next, at: new Date().toISOString(), ...(next === 'snoozed' && until ? { until: until.toISOString() } : {}) } : undefined
  const { mark: _old, hidden: _hidden, ...plain } = before
  replaceTask({ ...plain, done: next === 'done', ...(next === 'snoozed' ? { hidden: true } : {}), ...(mark ? { mark } : {}) })
  try {
    await markSheetRow(before.ref, next, until)
    // A snooze that has run out since is no mark to put back.
    const prior = before.mark?.state === 'snoozed' && !(before.mark.until && new Date(before.mark.until) > new Date()) ? null : before.mark ?? null
    const undo = { label: 'Undo', onClick: () => { void markSheet(before.ref, prior?.state ?? null, prior?.until ? new Date(prior.until) : null) } }
    if (next === 'done') pushToast(`Done: ${quote(before.title)}. The sheet is unchanged.`, 'info', { action: undo })
    else if (next === 'snoozed' && until) pushToast(`Snoozed until ${wakeLabel(until, new Date())}`, 'info', { action: undo })
    void loadWork()
  } catch (e) {
    replaceTask(before)
    fail(e, next ? 'The row could not be marked.' : 'The row could not be put back.')
  }
}

/** Mark a task done, with Undo; a sheet row is done for the owner only (markSheet). */
export async function completeTask(ref: string) {
  const before = state.tasks.find((t) => t.ref === ref)
  if (before?.kind === 'sheet' && !before.done) { await markSheet(ref, 'done'); return }
  if (!before || before.kind !== 'local' || before.done) return
  // Finishing a parent finishes its open sub-tasks on the bridge too, and reopening it brings them back.
  const kids = state.tasks.filter((t) => t.kind === 'local' && !t.done && t.todo?.parentId === ref)
  replaceTask({ ...before, done: true })
  for (const kid of kids) replaceTask({ ...kid, done: true })
  try {
    const { todo } = await moveBoardTodo(ref, 'done')
    replaceTask({ ...local(todo), done: true })
    const also = kids.length ? `, with ${kids.length} sub-task${kids.length === 1 ? '' : 's'}` : ''
    // A repeating task rolled its next occurrence on the bridge, which only rolls once:
    // reopening this one would leave two open copies, so it gets no Undo (board.ts afterDone).
    if (before.todo && rollsOnCompletion(before.todo)) pushToast(`Done: ${quote(before.title)}${also}. The next one is on your list.`, 'info')
    else pushToast(`Done: ${quote(before.title)}${also}`, 'info', { action: { label: 'Undo', onClick: () => { void reopenTask(ref) } } })
    void loadWork()
  } catch (e) {
    replaceTask(before)
    for (const kid of kids) replaceTask(kid)
    fail(e, 'The task could not be marked done.')
  }
}

export async function reopenTask(ref: string) {
  const before = state.tasks.find((t) => t.ref === ref)
  if (before?.kind === 'sheet') { await markSheet(ref, null); return }
  if (!before || before.kind !== 'local') return
  replaceTask({ ...before, done: false })
  try {
    const { todo } = await moveBoardTodo(ref, 'todo')
    replaceTask({ ...local(todo), done: false })
    // Its parent, or the parts finished with it, came back on the bridge too.
    if (todo.parentId || todo.subtasks?.total) void loadWork()
  } catch (e) {
    replaceTask(before)
    fail(e, 'The task could not be reopened.')
  }
}

/** Snooze a sheet row until `until` (for the owner only), or wake it with null. Tasks are not snoozed. */
export async function snoozeTask(ref: string, until: Date | null) {
  if (state.tasks.find((t) => t.ref === ref)?.kind !== 'sheet') return
  await markSheet(ref, until ? 'snoozed' : null, until)
}

/** Move a local task to the recycle bin, with Undo. */
export async function deleteTask(ref: string) {
  const before = state.tasks.find((t) => t.ref === ref)
  if (!before || before.kind !== 'local') return
  changes += 1
  set((s) => ({ tasks: s.tasks.filter((t) => t.ref !== ref) }))
  // A parent goes to the bin with its sub-tasks, and comes back with them.
  const family = Boolean(before.todo?.subtasks?.total || before.todo?.parentId)
  try {
    await deleteBoardTodo(ref)
    if (family) void loadWork()
    pushToast('Moved to the recycle bin', 'info', {
      action: { label: 'Undo', onClick: () => { void restoreBoardTodo(ref).then(({ todo }) => { replaceTask(local(todo)); if (family) void loadWork() }).catch((e) => fail(e, 'The task could not be restored.')) } },
    })
  } catch (e) {
    replaceTask(before)
    fail(e, 'The task could not be moved to the recycle bin.')
  }
}

/** A new local task, filed under `projectId` when given. Returns it, or null on failure. */
export async function createTask(fields: { title: string; dueDate?: string | null; dueWhen?: Todo['dueWhen']; priority?: Todo['priority'] | null }, projectId: string | null = null): Promise<WorkTask | null> {
  try {
    const { todo } = await createBoardTodo({
      title: fields.title,
      ...(fields.dueDate ? { dueDate: fields.dueDate, ...(fields.dueWhen ? { dueWhen: fields.dueWhen } : {}) } : {}),
      ...(fields.priority ? { priority: fields.priority } : {}),
      ...(projectId ? { folderId: projectId } : {}),
    })
    const task = local(todo)
    replaceTask(task)
    return task
  } catch (e) {
    fail(e, 'The task could not be added.')
    return null
  }
}

/** A sub-task under a task, filed with it. Returns it, or null on failure. */
export async function addSubtask(parentRef: string, fields: { title: string; dueDate?: string | null; dueWhen?: Todo['dueWhen']; priority?: Todo['priority'] | null }): Promise<WorkTask | null> {
  try {
    const { todo } = await createBoardTodo({
      title: fields.title,
      parentId: parentRef,
      ...(fields.dueDate ? { dueDate: fields.dueDate, ...(fields.dueWhen ? { dueWhen: fields.dueWhen } : {}) } : {}),
      ...(fields.priority ? { priority: fields.priority } : {}),
    })
    const task = local(todo)
    replaceTask(task)
    void loadWork()
    return task
  } catch (e) {
    fail(e, 'The sub-task could not be added.')
    return null
  }
}

/**
 * Something that came out of a task, as a sub-task beside it: the bridge wraps a task
 * with no parent under a new one first, named after it until the title model names it
 * (read again a few times while that lands). `completeOriginal` checks the task off too.
 */
export async function followUpTask(
  ref: string,
  fields: { title: string; dueDate?: string | null; dueWhen?: Todo['dueWhen']; priority?: Todo['priority'] | null },
  opts: { completeOriginal?: boolean; parentTitle?: string | null; fromThread?: string | null } = {},
): Promise<{ task: WorkTask; parent: WorkTask; wrapped: boolean } | null> {
  try {
    const result = await followUpBoardTodo(ref, {
      title: fields.title,
      ...(fields.dueDate ? { dueDate: fields.dueDate, ...(fields.dueWhen ? { dueWhen: fields.dueWhen } : {}) } : {}),
      ...(fields.priority ? { priority: fields.priority } : {}),
      ...(opts.completeOriginal ? { completeOriginal: true } : {}),
      ...(opts.parentTitle ? { parentTitle: opts.parentTitle } : {}),
      ...(opts.fromThread ? { fromThread: opts.fromThread } : {}),
    })
    const parent = local(result.parent)
    replaceTask(parent)
    replaceTask(local(result.original))
    const task = local(result.task)
    replaceTask(task)
    if (result.wrapped && !opts.parentTitle) for (const ms of [5_000, 15_000, 40_000]) setTimeout(() => { void loadWork() }, ms)
    return { task, parent, wrapped: result.wrapped }
  } catch (e) {
    fail(e, 'The follow-up could not be added.')
    return null
  }
}

/** The project a new chat for this task opens in: its folder, else where its latest chat is. */
export function taskHome(ref: string): string | null {
  const own = state.tasks.find((t) => t.ref === resolveRef(ref, state.tasks))?.folderId
  const projects = chatState().projects
  if (own && projects.some((p) => p.id === own)) return own
  const latest = chatState().threads.filter((t) => t.taskId && resolveRef(t.taskId, state.tasks) === ref && t.projectId).sort((a, b) => b.updatedAt - a.updatedAt)[0]
  return latest?.projectId && projects.some((p) => p.id === latest.projectId) ? latest.projectId : null
}

/** The store's subscription, for a reader that watches only while it is on screen (the composer's `$` menu). */
export { subscribe as subscribeWork }
