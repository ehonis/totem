import { describe, it, expect } from 'vitest'
import { nestSections, parentOf, progressLabel, subtasksOf } from './subtasks'
import type { WorkTask } from './groups'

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

  it('leaves a sub-task where it was when its parent is drawn as a group (skipped) or not listed', () => {
    const sections = [{ id: 'today', tasks: [parent, a] }, { id: 'soon', tasks: [task('lonely', { parentId: 'gone' })] }]
    const skipped = nestSections(sections, new Set(['p']))
    expect(skipped.sections.map((s) => s.tasks.map((t) => t.ref))).toEqual([['p', 'a'], ['lonely']])
    expect(skipped.under.size).toBe(0)
    const plain = nestSections(sections)
    expect(plain.sections[0].tasks.map((t) => t.ref)).toEqual(['p', 'a'])
    expect([...plain.under]).toEqual(['a'])
  })
})
