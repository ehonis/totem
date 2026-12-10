// Sub-tasks among the work store's tasks (todos/service.ts: one level deep, a
// sub-task filed with its parent). Pure: the chats panel, the task card and the
// composer's task strip read a task's parent and parts through these.
import type { WorkTask } from './groups'

/** The task this one is a sub-task of, when the store has it. */
export function parentOf(task: WorkTask | null | undefined, tasks: readonly WorkTask[]): WorkTask | null {
  const id = task?.todo?.parentId
  return (id && tasks.find((t) => t.ref === id)) || null
}

/** A task's sub-tasks in the store, open ones first by due day, then the finished ones; none for a sheet row. */
export function subtasksOf(ref: string, tasks: readonly WorkTask[]): WorkTask[] {
  const kids = tasks.filter((t) => t.kind === 'local' && t.todo?.parentId === ref && !t.todo.deletedAt)
  const due = (t: WorkTask) => t.dueDate || '￿'
  return kids.sort((a, b) => Number(a.done) - Number(b.done)
    || due(a).localeCompare(due(b))
    || (a.todo!.createdAt < b.todo!.createdAt ? -1 : a.todo!.createdAt > b.todo!.createdAt ? 1 : 0))
}

/** "1/3": a parent's finished sub-tasks out of all of them, from the bridge's count; null for a task with none. */
export function progressLabel(task: WorkTask | null | undefined): string | null {
  const n = task?.todo?.subtasks
  return n && n.total > 0 ? `${n.done}/${n.total}` : null
}

/**
 * The chats panel's due sections with each open sub-task moved under its parent, when
 * the parent is listed too (not in `skip`, the tasks drawn as groups with their chats).
 * A family stands in the first section any of its tasks falls in, as the Tasks page
 * places one by its soonest due day (board.ts withSubtasks). A sub-task whose parent is
 * not listed stays where its own due day put it. `under` names the sub-tasks drawn
 * indented under their parent.
 */
export function nestSections<S extends { tasks: WorkTask[] }>(sections: readonly S[], skip?: ReadonlySet<string>): { sections: S[]; under: Set<string> } {
  const byRef = new Map<string, WorkTask>()
  for (const s of sections) for (const t of s.tasks) if (!skip?.has(t.ref)) byRef.set(t.ref, t)
  const kids = new Map<string, WorkTask[]>()
  const home = new Map<string, number>()
  sections.forEach((s, i) => {
    for (const t of s.tasks) {
      const p = t.todo?.parentId
      if (!p || p === t.ref || !byRef.has(p) || skip?.has(t.ref)) continue
      kids.set(p, [...(kids.get(p) || []), t])
      if (!home.has(p) || home.get(p)! > i) home.set(p, i)
    }
  })
  const under = new Set<string>()
  if (!kids.size) return { sections: sections.slice(), under }
  sections.forEach((s, i) => { for (const t of s.tasks) if (kids.has(t.ref) && home.get(t.ref)! > i) home.set(t.ref, i) })
  const placed = new Set<string>()
  const out = sections.map((s, i) => {
    const tasks: WorkTask[] = []
    for (const t of s.tasks) {
      const p = t.todo?.parentId
      const root = p && kids.get(p)?.includes(t) ? p : kids.has(t.ref) ? t.ref : null
      if (!root) { tasks.push(t); continue }
      if (home.get(root) !== i || placed.has(root)) continue
      placed.add(root)
      tasks.push(byRef.get(root)!)
      for (const kid of kids.get(root)!) { tasks.push(kid); under.add(kid.ref) }
    }
    return { ...s, tasks }
  })
  return { sections: out, under }
}
