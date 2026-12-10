// What the chats panel lists of the owner's tasks: the open ones by when they are
// due, the sheet rows he snoozed (soonest back first), and the chats in play gathered
// under the task each works on, with the T3 Code threads linked to it. Pure;
// ChatsNav and tasksnav/parts.tsx draw it.
import { byDue, dueLabel, resolveRef, type WorkTask } from '../work/groups'
import { inScope, type SidebarScope } from '../chat/sidebar'
import { placedAt } from '../chat/settle'
import type { ChatThread, Project } from '../chat/types'
import type { TodoT3Thread } from '../todos/types'

export type TaskSectionId = 'overdue' | 'today' | 'soon' | 'later' | 'undated'
export interface TaskSection { id: TaskSectionId; label: string; tasks: WorkTask[] }

/** Today first, then the rest of what is open, as the Tasks page lists it (board.ts SECTION_ORDER). */
const ORDER: TaskSectionId[] = ['today', 'overdue', 'soon', 'later', 'undated']
const LABEL: Record<TaskSectionId, string> = { overdue: 'Overdue', today: 'Today', soon: 'Next 7 days', later: 'Later', undated: 'No date' }

/** Open and in sight: not done, archived or (a sheet row) snoozed. */
export const isListed = (t: WorkTask) => !t.done && !t.hidden

/** Open tasks under Today, Overdue, Next 7 days, Later and No date, each in due order; empty sections left out. */
export function taskSections(tasks: readonly WorkTask[], now: Date): TaskSection[] {
  const by = new Map<TaskSectionId, WorkTask[]>()
  for (const t of tasks) {
    if (!isListed(t)) continue
    const due = dueLabel(t.dueDate, now)
    const id: TaskSectionId = !due ? 'undated' : due.tone === 'soon' ? 'soon' : due.tone
    const list = by.get(id) || []
    list.push(t)
    by.set(id, list)
  }
  return ORDER.filter((id) => by.has(id)).map((id) => ({ id, label: LABEL[id], tasks: by.get(id)!.sort(byDue) }))
}

/** When a snoozed sheet row comes back, or null when it is not snoozed (tasks are never snoozed). */
export function wakeOf(t: WorkTask): string | null {
  return t.mark?.state === 'snoozed' ? t.mark.until ?? null : null
}

/** Sheet rows snoozed into the future, soonest back first (an archived task is hidden too, but is not snoozed). */
export function snoozedTasks(tasks: readonly WorkTask[], now: number): WorkTask[] {
  const at = (t: WorkTask) => Date.parse(wakeOf(t) || '') || 0
  return tasks.filter((t) => !t.done && t.hidden && at(t) > now).sort((a, b) => at(a) - at(b) || a.ref.localeCompare(b.ref))
}

/** What a task's chats are doing: one answering, one finished and waiting on him, or neither. */
export function taskActivity(chats: readonly ChatThread[] | undefined, live: (id: string) => boolean): 'live' | 'waiting' | null {
  if (!chats?.length) return null
  if (chats.some((c) => live(c.id))) return 'live'
  return chats.some((c) => c.needsReply) ? 'waiting' : null
}

/** The tasks filed inside the panel's scope (a task's folder stands where a chat's project does). */
export function scopedTasks(tasks: readonly WorkTask[], scope: SidebarScope, projects: Project[]): WorkTask[] {
  return scope === 'all' ? tasks.slice() : tasks.filter((t) => inScope({ projectId: t.folderId ?? undefined }, scope, projects))
}

/**
 * A T3 Code thread linked to a task, listed in the panel like a chat. It has no activity
 * Totem can see, so it is in play while its task is (open, not archived) and it is not
 * snoozed (here or in T3 Code, which are kept the same: todos/t3-snooze.ts), and stands
 * where it was linked.
 */
export interface T3Row { key: string; task: WorkTask; thread: TodoT3Thread; at: number }

/** Whether a linked T3 Code thread is snoozed at `now`. */
export const t3Snoozed = (thread: Pick<TodoT3Thread, 'snoozedUntil'>, now: number) =>
  !!thread.snoozedUntil && (Date.parse(thread.snoozedUntil) || 0) > now

/** The T3 Code threads on open tasks inside the scope and not snoozed at `now`, the latest linked first. */
export function t3InPlay(tasks: readonly WorkTask[], scope: SidebarScope, projects: Project[], now: number): T3Row[] {
  const out: T3Row[] = []
  for (const task of scopedTasks(tasks, scope, projects)) {
    if (!isListed(task)) continue
    for (const thread of task.todo?.t3Threads ?? []) {
      if (t3Snoozed(thread, now)) continue
      out.push({ key: `t3:${task.ref}:${thread.id}`, task, thread, at: Date.parse(thread.linkedAt) || 0 })
    }
  }
  return out.sort((a, b) => b.at - a.at || a.key.localeCompare(b.key))
}

/** T3 Code threads snoozed on the open tasks in the scope, soonest to wake first: the Snoozed shelf lists them with the chats. */
export function t3SnoozedRows(tasks: readonly WorkTask[], scope: SidebarScope, projects: Project[], now: number): T3Row[] {
  const out: T3Row[] = []
  const seen = new Set<string>()
  for (const task of scopedTasks(tasks, scope, projects)) {
    if (!isListed(task)) continue
    for (const thread of task.todo?.t3Threads ?? []) {
      // One row per thread, even when two tasks link it.
      const id = `${thread.environmentId}/${thread.threadId}`
      if (!t3Snoozed(thread, now) || seen.has(id)) continue
      seen.add(id)
      out.push({ key: `t3:${task.ref}:${thread.id}`, task, thread, at: Date.parse(thread.snoozedUntil!) || 0 })
    }
  }
  return out.sort((a, b) => a.at - b.at || a.key.localeCompare(b.key))
}

/** A row of the Recent list: a chat, or a T3 Code thread. */
export type RecentItem = { kind: 'chat'; chat: ChatThread } | { kind: 't3'; row: T3Row }

/** Chats (in the panel's order, as given) and T3 Code threads in one list, each where its time puts it (a chat's placedAt). */
export function withT3(chats: readonly ChatThread[], rows: readonly T3Row[], now: number): RecentItem[] {
  const out: RecentItem[] = []
  let j = 0
  for (const chat of chats) {
    const at = placedAt(chat, now)
    while (j < rows.length && rows[j].at > at) out.push({ kind: 't3', row: rows[j++] })
    out.push({ kind: 'chat', chat })
  }
  while (j < rows.length) out.push({ kind: 't3', row: rows[j++] })
  return out
}

export interface TaskGroup { task: WorkTask; chats: ChatThread[]; t3: T3Row[] }
/** A row of the "by task" list: a task with its chats in play, or a chat on no open task. */
export type PlayItem = { kind: 'task'; group: TaskGroup } | { kind: 'chat'; chat: ChatThread }

/**
 * The chats in play (in the order given: the panel's, latest first) gathered under
 * their open task, with each task's T3 Code threads (`t3`, from t3InPlay). A task
 * lands where its latest chat or thread would; a chat with no task, or whose task is
 * done, snoozed, archived or unknown, stays a row of its own (a snoozed sheet row
 * is listed under Snoozed sheet rows, never twice).
 */
export function playByTask(chats: readonly ChatThread[], tasks: readonly WorkTask[], t3: readonly T3Row[] = [], now = 0): PlayItem[] {
  const open = new Map(tasks.filter(isListed).map((t) => [t.ref, t]))
  const groups = new Map<string, TaskGroup>()
  const out: PlayItem[] = []
  const groupOf = (task: WorkTask) => {
    const g = groups.get(task.ref)
    if (g) return g
    const fresh: TaskGroup = { task, chats: [], t3: [] }
    groups.set(task.ref, fresh)
    out.push({ kind: 'task', group: fresh })
    return fresh
  }
  for (const item of withT3(chats, t3, now)) {
    if (item.kind === 't3') { if (open.has(item.row.task.ref)) groupOf(item.row.task).t3.push(item.row); continue }
    const c = item.chat
    const task = c.taskId ? open.get(resolveRef(c.taskId, tasks)) : undefined
    if (!task) { out.push({ kind: 'chat', chat: c }); continue }
    groupOf(task).chats.push(c)
  }
  return out
}

/** Due today or before: the count on the Tasks switch. */
export function dueNow(sections: readonly TaskSection[]): number {
  return sections.filter((s) => s.id === 'overdue' || s.id === 'today').reduce((n, s) => n + s.tasks.length, 0)
}
