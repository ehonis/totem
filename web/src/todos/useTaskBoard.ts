// The Tasks page's data and every change it makes, kept apart from the page so the
// list, the detail pane and the keyboard all go through one set of actions.
//
// One board read (GET /api/todos/board) brings open and finished tasks plus the
// archive and recycle-bin counts, so nothing downloads the archive
// to count it. The shared task sheet and the issue states load beside it and never
// hold the list up. Every change is drawn at once and put back if the bridge says
// no; the reversible ones (complete, not doing, delete) offer Undo in the
// dashboard's toast deck.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as todoApi from '../api'
import { AuthError, getIssueStates, getRecentCompletions, getSheetFeed, getTodoBoard } from '../api'
import { pushError, pushToast } from '../toast'
import { announcing, onTasksChanged } from './bus'
import { afterDone, rollsOnCompletion, sheetMarkOf, wakeLabel, withSheetMark } from './board'
import { dateKey, dateLabel } from './format'
import type { IssueStatesResponse, SheetFeed, SheetHiddenItem, SheetItem, SheetMark, Todo, TodoBoardCounts, TodoOutcome, TodoPatch } from './types'

/** How long a ticked row stays in place, checked, before it leaves for Completed. */
export const DONE_BEAT_MS = 650
const UNDO_MS = 6000
const NO_COUNTS: TodoBoardCounts = { archived: 0, deleted: 0 }

// Every change this page makes is told to the chats panel (todos/bus.ts), which reads again.
const addTodoNote = announcing('board', todoApi.addTodoNote)
const createBoardTodo = announcing('board', todoApi.createBoardTodo)
const deleteBoardTodo = announcing('board', todoApi.deleteBoardTodo)
const linkRelatedTodo = announcing('board', todoApi.linkRelatedTodo)
const moveBoardTodo = announcing('board', todoApi.moveBoardTodo)
const restoreBoardTodo = announcing('board', todoApi.restoreBoardTodo)
const setIssueLink = announcing('board', todoApi.setIssueLink)
const linkT3Thread = announcing('board', todoApi.linkT3Thread)
const unlinkT3Thread = announcing('board', todoApi.unlinkT3Thread)
const snoozeT3Thread = announcing('board', todoApi.snoozeT3Thread)
const unlinkRelatedTodo = announcing('board', todoApi.unlinkRelatedTodo)
const updateBoardTodo = announcing('board', todoApi.updateBoardTodo)
const bulkBoardTodos = announcing('board', todoApi.bulkBoardTodos)
const fileSheetRow = announcing('board', todoApi.fileSheetRow, { sheet: true })
const markSheetRow = announcing('board', todoApi.markSheetRow, { sheet: true })

const FIELD: Record<string, string> = {
  title: 'title', description: 'description', dueDate: 'due date', dueWhen: 'time of day', priority: 'priority', area: 'area',
  ventureTag: 'venture', folderId: 'folder', recurrence: 'repeat', position: 'order', tags: 'tags',
}
/** "due date", or "change" for several fields at once. */
export const fieldName = (keys: readonly string[]) => {
  // A due menu sends the date and its part of the day together.
  const named = keys.filter((key) => key !== 'dueWhen' || !keys.includes('dueDate'))
  return named.length === 1 ? FIELD[named[0]] ?? 'change' : named.includes('area') ? 'area' : 'change'
}

export const quote = (title: string) => `“${title.length > 48 ? `${title.slice(0, 47)}…` : title}”`

const message = (cause: unknown, fallback: string) => (cause instanceof Error && cause.message) || fallback

export interface TaskBoardState {
  todos: Todo[]
  counts: TodoBoardCounts
  /** Null until the first read answers; the page names the source from it. */
  sheet: SheetFeed | null
  /** The sheet route itself failed (the feed's own `error` is a failed read of the sheet). */
  sheetError: string
  issues: IssueStatesResponse | null
  /** Finished in the last day, archived or not, so "done today" survives the archive hour. */
  recentDone: Array<{ id: string; completedAt: string; outcome?: TodoOutcome | null }>
  loaded: boolean
  error: string
}

export interface UseTaskBoardOptions {
  onAuthError: () => void
  /** The page's clock, so tests can pin "today". */
  now?: () => Date
  beatMs?: number
}

export function useTaskBoard({ onAuthError, now = () => new Date(), beatMs = DONE_BEAT_MS }: UseTaskBoardOptions) {
  const [state, setState] = useState<TaskBoardState>({
    todos: [], counts: NO_COUNTS, sheet: null, sheetError: '', issues: null, recentDone: [], loaded: false, error: '',
  })
  // Ticked rows waiting out their beat: drawn checked, still in their group.
  const [ticking, setTicking] = useState<ReadonlySet<string>>(new Set())
  // The task just created, for the list to scroll to and flash.
  const [revealId, setRevealId] = useState<string | null>(null)
  const latest = useRef(state)
  latest.current = state
  const authError = useRef(onAuthError)
  authError.current = onAuthError
  const nowRef = useRef(now)
  nowRef.current = now
  // Bumped by every local change, so a read that started before one does not draw over it.
  const changes = useRef(0)
  // Each task's edit count (see update).
  const edits = useRef(new Map<string, number>())
  const mounted = useRef(true)
  useEffect(() => () => { mounted.current = false }, [])

  const fail = useCallback((cause: unknown, fallback: string) => {
    if (cause instanceof AuthError) { authError.current(); return }
    pushError(message(cause, fallback))
  }, [])

  const set = useCallback((patch: Partial<TaskBoardState> | ((current: TaskBoardState) => Partial<TaskBoardState>)) => {
    if (!mounted.current) return
    setState((current) => ({ ...current, ...(typeof patch === 'function' ? patch(current) : patch) }))
  }, [])

  const setTodos = useCallback((fn: (todos: Todo[]) => Todo[]) => {
    changes.current += 1
    set((current) => ({ todos: fn(current.todos) }))
  }, [set])

  const replace = useCallback((next: Todo) => setTodos((todos) => {
    const found = todos.some((todo) => todo.id === next.id)
    return found ? todos.map((todo) => (todo.id === next.id ? next : todo)) : [next, ...todos]
  }), [setTodos])

  const loadIssues = useCallback(async () => {
    try { set({ issues: await getIssueStates() }) } catch (cause) {
      if (cause instanceof AuthError) authError.current()
      // A missing issue-state reader leaves the links as plain links.
    }
  }, [set])

  // Bumped by each mark: a feed read or a mark's answer that began before a later
  // mark would draw that mark's row back, so it is dropped and the later one lands.
  // A read that starts while a mark is still being saved may read the marks from
  // before it, so it is dropped too: the mark's own answer is the fresher feed.
  const markSeq = useRef(0)
  const marking = useRef(0)
  const loadSheet = useCallback(async (refresh = false) => {
    const seq = markSeq.current
    const during = marking.current > 0
    try {
      const feed = await getSheetFeed({ refresh })
      if (seq === markSeq.current && !during) set({ sheet: feed, sheetError: '' })
    } catch (cause) {
      if (cause instanceof AuthError) { authError.current(); return }
      set({ sheetError: message(cause, 'The task sheet could not be read.') })
    }
  }, [set])

  const loadBoard = useCallback(async (): Promise<Todo[] | null> => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const before = changes.current
      try {
        const [board, recent] = await Promise.all([
          getTodoBoard(),
          getRecentCompletions(1).catch(() => ({ todos: [] as TaskBoardState['recentDone'] })),
        ])
        // A change landed while this was in flight: its copy would undo it on screen.
        if (changes.current !== before && attempt < 2) continue
        set({ todos: board.todos, counts: board.counts ?? NO_COUNTS, recentDone: recent.todos, loaded: true, error: '' })
        if (board.todos.some((todo) => todo.issueLink)) void loadIssues()
        return board.todos
      } catch (cause) {
        if (cause instanceof AuthError) { authError.current(); return null }
        set({ error: message(cause, 'Tasks could not load.'), loaded: true })
        return null
      }
    }
    return null
  }, [loadIssues, set])

  const load = useCallback(async () => {
    await Promise.all([loadBoard(), loadSheet()])
  }, [loadBoard, loadSheet])

  useEffect(() => { void load() }, [load])

  // A change made in the chats panel, its task card or by a chat's agent: read again.
  useEffect(() => onTasksChanged('board', (change) => { void loadBoard(); if (change.sheet || change.origin === 'chat') void loadSheet() }), [loadBoard, loadSheet])

  // A snooze set in T3 Code on a linked thread reaches the board through the bridge's sync (every
  // minute or two, todos/t3-snooze.ts); read again as often while one is linked and the page shows.
  const linksT3 = state.todos.some((todo) => (todo.t3Threads?.length ?? 0) > 0)
  useEffect(() => {
    if (!linksT3) return
    const tick = setInterval(() => { if (document.visibilityState === 'visible') void loadBoard() }, 60_000)
    return () => clearInterval(tick)
  }, [linksT3, loadBoard])

  // Being present means the list is today's: read again when the window comes back.
  useEffect(() => {
    let last = Date.now()
    const back = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < 30_000) return
      last = Date.now()
      void load()
    }
    document.addEventListener('visibilitychange', back)
    window.addEventListener('focus', back)
    return () => { document.removeEventListener('visibilitychange', back); window.removeEventListener('focus', back) }
  }, [load])

  const undoable = (text: string, undo: () => unknown) =>
    pushToast(text, 'info', { duration: UNDO_MS, action: { label: 'Undo', onClick: () => { void undo() } } })

  const find = (id: string) => latest.current.todos.find((todo) => todo.id === id)
  // A change to a parent or a sub-task moves the others on the bridge (finishing, reopening,
  // the bin): the list is read again rather than guessed at.
  const inFamily = (todo: Todo) => !!todo.parentId || !!todo.subtasks?.total

  /**
   * Put a task back as it was before a finish or a not-doing: a move back to To do,
   * only when the task is still finished.
   */
  const putBack = useCallback(async (before: Todo) => {
    const now = find(before.id) ?? before
    replace(before)
    try {
      let saved: Todo | undefined
      if (now.status === 'done' && before.status !== 'done') saved = (await moveBoardTodo(before.id, 'todo')).todo
      if (saved) replace(saved)
      if (inFamily(before)) void loadBoard()
    } catch (cause) {
      fail(cause, 'The task could not be put back.')
      void loadBoard()
    }
  }, [fail, loadBoard, replace])

  const complete = useCallback(async (todo: Todo) => {
    const before = find(todo.id) ?? todo
    if (before.status === 'done' || ticking.has(todo.id)) return
    const ids = new Set(latest.current.todos.map((item) => item.id))
    // A parent's open sub-tasks are finished with it on the bridge, and reopening it brings them back.
    const kids = latest.current.todos.filter((item) => item.parentId === todo.id && item.status !== 'done' && !item.deletedAt)
    setTicking((current) => new Set(current).add(todo.id))
    const beat = new Promise((resolve) => setTimeout(resolve, beatMs))
    try {
      const [{ todo: saved }] = await Promise.all([moveBoardTodo(todo.id, 'done'), beat])
      replace(saved)
      set((current) => ({ recentDone: [...current.recentDone.filter((item) => item.id !== saved.id), { id: saved.id, completedAt: saved.completedAt ?? new Date().toISOString(), outcome: saved.outcome }] }))
      // A repeating task rolled its next occurrence on the bridge: read it in.
      const after = rollsOnCompletion(before) || inFamily(before) ? (await loadBoard()) ?? latest.current.todos : latest.current.todos
      const next = afterDone(before, ids, after)
      const also = kids.length ? `, with ${kids.length} sub-task${kids.length === 1 ? '' : 's'}` : ''
      if (next.kind === 'undo') undoable(`Done: ${quote(before.title)}${also}`, () => putBack(before))
      else pushToast(next.dueDate ? `Done. The next ${quote(before.title)} is due ${dateLabel(next.dueDate)}.` : `Done: ${quote(before.title)}`, 'info')
    } catch (cause) {
      fail(cause, 'The task could not be completed.')
    } finally {
      setTicking((current) => { const next = new Set(current); next.delete(todo.id); return next })
    }
  }, [beatMs, fail, loadBoard, putBack, replace, set, ticking])

  const reopen = useCallback(async (todo: Todo) => {
    const before = find(todo.id) ?? todo
    replace({ ...before, status: 'todo', outcome: null, completedAt: null })
    set((current) => ({ recentDone: current.recentDone.filter((item) => item.id !== todo.id) }))
    try {
      replace((await moveBoardTodo(todo.id, 'todo')).todo)
      if (inFamily(before)) void loadBoard()
    } catch (cause) {
      replace(before)
      fail(cause, 'The task could not be reopened.')
    }
  }, [fail, loadBoard, replace, set])

  const notDoing = useCallback(async (todo: Todo) => {
    const before = find(todo.id) ?? todo
    replace({ ...before, status: 'done', outcome: 'not_doing', completedAt: new Date().toISOString() })
    try {
      replace((await moveBoardTodo(todo.id, 'done', 'not_doing')).todo)
      if (inFamily(before)) void loadBoard()
      undoable(`Not doing ${quote(before.title)}`, () => putBack(before))
    } catch (cause) {
      replace(before)
      fail(cause, 'The task could not be marked as not doing.')
    }
  }, [fail, loadBoard, putBack, replace])

  const restore = useCallback(async (todo: Todo) => {
    try {
      const { todo: saved } = await restoreBoardTodo(todo.id)
      replace(saved)
      set((current) => ({ counts: { ...current.counts, deleted: Math.max(0, current.counts.deleted - 1) } }))
      if (inFamily(saved)) void loadBoard()
      return saved
    } catch (cause) {
      fail(cause, 'The task could not be restored.')
      return null
    }
  }, [fail, loadBoard, replace, set])

  const remove = useCallback(async (todo: Todo) => {
    const before = find(todo.id) ?? todo
    setTodos((todos) => todos.filter((item) => item.id !== todo.id))
    try {
      await deleteBoardTodo(todo.id)
      set((current) => ({ counts: { ...current.counts, deleted: current.counts.deleted + 1 } }))
      if (inFamily(before)) void loadBoard()
      undoable('Moved to the recycle bin', () => restore(before))
    } catch (cause) {
      replace(before)
      fail(cause, 'The task could not be moved to the recycle bin.')
    }
  }, [fail, replace, restore, set, setTodos])


  /**
   * One field (or a few) changed in the pane or by a shortcut: drawn at once, put back
   * on refusal. Each task counts its edits, so a slow answer to an older edit never
   * draws over a newer one, and a refusal puts back only the fields it touched (and
   * only when no later edit of that task has gone out since).
   */
  const update = useCallback(async (todo: Todo, patch: TodoPatch) => {
    const before = find(todo.id) ?? todo
    const seq = (edits.current.get(todo.id) ?? 0) + 1
    edits.current.set(todo.id, seq)
    const keys = Object.keys(patch) as Array<keyof TodoPatch>
    replace({ ...before, ...patch } as Todo)
    try {
      const { todo: saved } = await updateBoardTodo(todo.id, patch)
      if (edits.current.get(todo.id) === seq) replace(saved)
      // A parent's folder moves its sub-tasks on the bridge: read them again.
      if ('folderId' in patch && saved.subtasks?.total) void loadBoard()
      return saved
    } catch (cause) {
      if (edits.current.get(todo.id) === seq) {
        const current = find(todo.id)
        if (current) {
          const back: Partial<Todo> = {}
          for (const key of keys) if (key in before) (back as Record<string, unknown>)[key] = (before as unknown as Record<string, unknown>)[key]
          replace({ ...current, ...back })
        }
      }
      if (cause instanceof AuthError) authError.current()
      else pushError(`The ${fieldName(keys)} was not saved: ${message(cause, 'the bridge refused it')}`)
      return null
    }
  }, [loadBoard, replace])

  /**
   * Mark a sheet row done or snoozed for the owner only, or put it back with null.
   * Kept in Totem, never written to the sheet; drawn at once, with Undo.
   */
  const markSheet = useCallback(async function mark(id: string, next: 'done' | 'snoozed' | null, until: Date | null = null): Promise<void> {
    const feed = latest.current.sheet
    if (!feed?.configured) return
    const row: SheetItem | SheetHiddenItem | undefined = feed.items.find((item) => item.id === id) ?? feed.hidden?.find((item) => item.id === id)
    if (!row) return
    const prior: SheetMark | null = sheetMarkOf(row, nowRef.current())
    const seq = ++markSeq.current
    set({ sheet: withSheetMark(feed, id, next ? { state: next, at: new Date().toISOString(), ...(next === 'snoozed' && until ? { until: until.toISOString() } : {}) } : null) })
    marking.current += 1
    try {
      const answer = await markSheetRow(id, next, until).finally(() => { marking.current -= 1 })
      if (seq === markSeq.current) set({ sheet: answer, sheetError: '' })
      const undo = () => mark(id, prior?.state ?? null, prior?.until ? new Date(prior.until) : null)
      if (next === 'done') undoable(`Done: ${quote(row.title)}. The sheet is unchanged.`, undo)
      else if (next === 'snoozed' && until) undoable(`Snoozed until ${wakeLabel(until, nowRef.current())}`, undo)
    } catch (cause) {
      fail(cause, next ? 'The row could not be marked.' : 'The row could not be put back.')
      void loadSheet()
    }
  }, [fail, loadSheet, set])

  /** File a sheet row under a folder (null: Personal, even when the sheet has a default). */
  const fileSheet = useCallback(async (id: string, folderId: string | null) => {
    const feed = latest.current.sheet
    if (feed?.configured) set({ sheet: { ...feed, items: feed.items.map((item) => (item.id === id ? { ...item, folderId, folderDefault: false } : item)) } })
    try {
      await fileSheetRow(id, folderId)
      await loadSheet()
    } catch (cause) {
      fail(cause, 'The row could not be filed there.')
      void loadSheet()
    }
  }, [fail, loadSheet, set])

  /** The note being typed for each task, kept across switching tasks and closing the pane. */
  const noteDrafts = useRef(new Map<string, string>())
  const noteDraft = useCallback((id: string) => noteDrafts.current.get(id) ?? '', [])
  const setNoteDraft = useCallback((id: string, text: string) => {
    if (text) noteDrafts.current.set(id, text); else noteDrafts.current.delete(id)
  }, [])

  const create = useCallback(async (fields: TodoPatch & { title: string }) => {
    try {
      const { todo } = await createBoardTodo(fields)
      replace(todo)
      setRevealId(todo.id)
      // Its parent's count changed on the bridge.
      if (todo.parentId) void loadBoard()
      return todo
    } catch (cause) {
      fail(cause, 'The task could not be added.')
      return null
    }
  }, [fail, loadBoard, replace])

  const linkIssue = useCallback(async (todo: Todo, url: string | null) => {
    try {
      const { todo: saved } = await setIssueLink(todo.id, url)
      replace(saved)
      if (saved.issueLink) void loadIssues()
      return { ok: true as const }
    } catch (cause) {
      if (cause instanceof AuthError) { authError.current(); return { ok: false as const, error: '' } }
      return { ok: false as const, error: message(cause, 'The link could not be saved.') }
    }
  }, [loadIssues, replace])

  const linkT3 = useCallback(async (todo: Todo, link: string, title?: string) => {
    try {
      replace((await linkT3Thread(todo.id, link, title)).todo)
      return { ok: true as const }
    } catch (cause) {
      if (cause instanceof AuthError) { authError.current(); return { ok: false as const, error: '' } }
      return { ok: false as const, error: message(cause, 'The thread could not be linked.') }
    }
  }, [replace])

  const unlinkT3 = useCallback(async (todo: Todo, linkId: string) => {
    try {
      replace((await unlinkT3Thread(todo.id, linkId)).todo)
      return true
    } catch (cause) {
      fail(cause, 'The thread could not be unlinked.')
      return false
    }
  }, [fail, replace])

  const snoozeT3 = useCallback(async (todo: Todo, linkId: string, until: Date | null) => {
    try {
      const { todo: saved, t3 } = await snoozeT3Thread(todo.id, linkId, until)
      replace(saved)
      // The snooze is the thread's: other tasks linking it changed too.
      void load()
      return t3
    } catch (cause) {
      fail(cause, until ? 'The thread could not be snoozed.' : 'The thread could not be woken.')
      return null
    }
  }, [fail, replace, load])

  const addNote = useCallback(async (todo: Todo, body: string) => {
    try {
      const { note } = await addTodoNote(todo.id, body)
      const current = find(todo.id) ?? todo
      replace({ ...current, notes: [...current.notes, note] })
      return true
    } catch (cause) {
      fail(cause, 'The note could not be added.')
      return false
    }
  }, [fail, replace])

  const relate = useCallback(async (todo: Todo, otherId: string, on: boolean) => {
    try { replace((on ? await linkRelatedTodo(todo.id, otherId) : await unlinkRelatedTodo(todo.id, otherId)).todo) } catch (cause) {
      fail(cause, 'The relation could not be saved.')
    }
  }, [fail, replace])

  /** Select mode: one bridge call for many tasks, then a fresh read. */
  const bulk = useCallback(async (ids: string[], operation: 'complete' | 'priority' | 'delete', value?: unknown) => {
    if (!ids.length) return
    const before = ids.map(find).filter(Boolean) as Todo[]
    try {
      await bulkBoardTodos(ids, operation, value)
      await loadBoard()
      const n = ids.length
      const what = `${n.toLocaleString()} task${n === 1 ? '' : 's'}`
      if (operation === 'complete') {
        // A repeating task rolled its next occurrence on the bridge; reopening it would
        // leave two copies, so Undo reopens only the others and says where the rest went.
        // Tasks already finished before were not changed: nothing rolled, nothing to reopen.
        const finishing = before.filter((todo) => todo.status !== 'done')
        const rolled = new Set(finishing.filter(rollsOnCompletion).map((todo) => todo.id))
        const plain = finishing.map((todo) => todo.id).filter((id) => !rolled.has(id))
        const repeat = rolled.size ? `${rolled.size.toLocaleString()} repeating task${rolled.size === 1 ? '' : 's'} rolled to ${rolled.size === 1 ? 'its' : 'their'} next date` : ''
        if (!plain.length) pushToast(repeat ? `Done: ${what}. ${repeat[0].toUpperCase()}${repeat.slice(1)}.` : `Done: ${what}`, 'info')
        else undoable(repeat ? `Done: ${what}; ${repeat}` : `Done: ${what}`, async () => { await bulkBoardTodos(plain, 'move', 'todo'); await loadBoard() })
      }
      else if (operation === 'delete') undoable(`Moved ${what} to the recycle bin`, async () => { await bulkBoardTodos(ids, 'restore'); await loadBoard() })
      else pushToast(`Updated ${what}`, 'info')
    } catch (cause) {
      fail(cause, 'No tasks were changed.')
      void loadBoard()
    }
  }, [fail, loadBoard])

  // "Done today": finished today and not "not doing", from the board, plus anything
  // the archive hour has already filed away (by id, so nothing counts twice).
  const today = dateKey(now())
  const doneTodayCount = useMemo(() => {
    const ids = new Set<string>()
    const onBoard = new Set(state.todos.map((todo) => todo.id))
    for (const todo of state.todos) {
      if (todo.status === 'done' && todo.outcome !== 'not_doing' && todo.completedAt && dateKey(new Date(todo.completedAt)) === today) ids.add(todo.id)
    }
    for (const item of state.recentDone) {
      if (!onBoard.has(item.id) && item.outcome !== 'not_doing' && item.completedAt && dateKey(new Date(item.completedAt)) === today) ids.add(item.id)
    }
    return ids.size
  }, [state.todos, state.recentDone, today])

  return {
    ...state, ticking, revealId, doneTodayCount,
    clearReveal: () => setRevealId(null),
    load, loadBoard, loadSheet,
    complete, reopen, notDoing, remove, restore, update, create, linkIssue, linkT3, unlinkT3, snoozeT3, addNote, relate, bulk, fileSheet, markSheet,
    noteDraft, setNoteDraft,
  }
}

export type TaskBoard = ReturnType<typeof useTaskBoard>
