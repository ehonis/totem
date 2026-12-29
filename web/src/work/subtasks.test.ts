import { describe, it, expect } from 'vitest'
import { familiesOf, familyRefs, familyRows, nestSections, parentOf, progressLabel, subtasksOf } from './subtasks'
import type { WorkTask } from './groups'
import { playByTask } from '../tasksnav/lists'
import type { ChatThread } from '../chat/types'

const task = (ref: string, over: Partial<WorkTask> & { parentId?: string | null; subtasks?: { total: number; done: number } | null; createdAt?: string } = {}): WorkTask => {
  const { parentId = null, subtasks = null, createdAt = '2026-12-01T00:00:00Z', ...rest } = over
  return {
    ref, kind: 'local', title: ref, dueDate: null, priority: 1, done: false, status: '', updatedAt: 0, folderId: null,
    todo: { id: ref, parentId, subtasks, createdAt, deletedAt: null } as unknown as WorkTask['todo'],
    ...rest,
  } as WorkTask
}

describe('sub-tasks in the work store', () => {
  const parent = task('p', { subtasks: { total: 3, done: 1 } })
  const a = task('a', { parentId: 'p', dueDate: '2026-12-12' })
  const b = task('b', { parentId: 'p', done: true })
  const c = task('c', { parentId: 'p', dueDate: '2026-12-11' })
  const all = [parent, a, b, c, task('x')]

  it('finds a task’s parent and its parts, open first by due day', () => {
    expect(parentOf(a, all)?.ref).toBe('p')
    expect(parentOf(parent, all)).toBeNull()
    expect(subtasksOf('p', all).map((t) => t.ref)).toEqual(['c', 'a', 'b'])
    expect(progressLabel(parent)).toBe('1/3')
    expect(progressLabel(a)).toBeNull()
  })

  it('gathers a family in the first section any of its tasks falls in', () => {
    const sections = [
      { id: 'today', tasks: [c] },
      { id: 'soon', tasks: [a, task('x')] },
      { id: 'undated', tasks: [parent] },
    ]
    const { sections: out, under } = nestSections(sections)
    expect(out.map((s) => s.tasks.map((t) => t.ref))).toEqual([['p', 'c', 'a'], ['x'], []])
    expect([...under].sort()).toEqual(['a', 'c'])
  })

  it('leaves a sub-task whose parent is not listed where its own due day put it', () => {
    const { sections, under } = nestSections([{ id: 'today', tasks: [parent, a] }, { id: 'soon', tasks: [task('lonely', { parentId: 'gone' })] }])
    expect(sections.map((s) => s.tasks.map((t) => t.ref))).toEqual([['p', 'a'], ['lonely']])
    expect([...under]).toEqual(['a'])
  })
})

describe('a family among the chats', () => {
  const chat = (id: string, taskId?: string) => ({ id, taskId, messages: [], createdAt: 0, updatedAt: 0 }) as unknown as ChatThread
  const tasks = [
    task('p', { subtasks: { total: 3, done: 1 } }), task('late', { parentId: 'p', dueDate: '2026-12-12' }), task('soon', { parentId: 'p', dueDate: '2026-12-11' }),
    task('old', { parentId: 'p', done: true }), task('x'),
  ]
  // As the panel gives them: each chat in its place, latest first.
  const drawn = (chats: ChatThread[], list = tasks) => familiesOf(playByTask(chats, list), list)
  const shape = (items: ReturnType<typeof familiesOf>) => items.map((i) => (i.kind === 'chat' ? i.chat.id
    : `${i.group.task.ref}[${i.group.chats.map((c) => c.id)}]${i.group.subs.map((s) => ` ${s.task.ref}[${s.chats.map((c) => c.id)}]`).join('')}`))

  it('gathers a sub-task’s chats under its parent, where the first of them stood', () => {
    const items = drawn([chat('1', 'late'), chat('2'), chat('3', 'p'), chat('4', 'x')])
    // Every open sub-task is listed, by due day; the finished one only counts.
    expect(shape(items)).toEqual(['p[3] soon[] late[1]', '2', 'x[4]'])
    expect([...familyRefs(items)].sort()).toEqual(['late', 'p', 'soon', 'x'])
    expect(familyRows(items).map((r) => (r.kind === 'chat' ? r.chat.id : r.group.chats.map((c) => c.id)))).toEqual([['3', '1'], '2', ['4']])
  })

  it('leaves out a chatless sub-task filed outside the panel’s scope, never one with a chat', () => {
    const items = familiesOf(playByTask([chat('1', 'late')], tasks), tasks, () => false)
    expect(shape(items)).toEqual(['p[] late[1]'])
  })

  it('heads a group with the sub-task itself once its parent is finished', () => {
    const list = tasks.map((t) => (t.ref === 'p' ? { ...t, done: true } : t))
    expect(shape(drawn([chat('1', 'late'), chat('2', 'soon')], list))).toEqual(['late[1]', 'soon[2]'])
  })
})
