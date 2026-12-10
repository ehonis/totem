import { describe, expect, it } from 'vitest'
import { playByTask, scopedTasks, snoozedTasks, t3InPlay, t3SnoozedRows, taskActivity, taskSections, withT3 } from './lists'
import type { WorkTask } from '../work/groups'
import type { ChatThread } from '../chat/types'
import type { Todo, TodoT3Thread } from '../todos/types'

// Tuesday 24 November 2026, mid-afternoon.
const NOW = new Date(2026, 10, 24, 15, 0)
const task = (ref: string, f: Partial<WorkTask> = {}): WorkTask => ({
  ref, kind: 'local', title: ref, dueDate: null, priority: 1, done: false, status: '', updatedAt: 0, folderId: null, ...f,
})

describe('taskSections', () => {
  it('puts open tasks under when they are due, Today first as on the Tasks page, in due order, and leaves the rest out', () => {
    const sections = taskSections([
      task('later', { dueDate: '2026-12-20' }),
      task('undated'),
      task('today', { dueDate: '2026-11-24' }),
      task('overdue', { dueDate: '2026-11-20' }),
      task('friday', { dueDate: '2026-11-27' }),
      task('tomorrow', { dueDate: '2026-11-25' }),
      task('done', { dueDate: '2026-11-24', done: true }),
      task('snoozed', { dueDate: '2026-11-24', hidden: true }),
    ], NOW)
    expect(sections.map((s) => [s.label, s.tasks.map((t) => t.ref)])).toEqual([
      ['Today', ['today']], ['Overdue', ['overdue']], ['Next 7 days', ['tomorrow', 'friday']], ['Later', ['later']], ['No date', ['undated']],
    ])
  })

  it('sorts the most urgent first within a day', () => {
    const [today] = taskSections([task('low', { dueDate: '2026-11-24', priority: 1 }), task('high', { dueDate: '2026-11-24', priority: 4 })], NOW)
    expect(today.tasks.map((t) => t.ref)).toEqual(['high', 'low'])
  })
})

describe('snoozedTasks', () => {
  it('lists sheet rows snoozed into the future, soonest back first; a hidden task is archived, never snoozed', () => {
    const todo = {} as WorkTask['todo']
    const list = snoozedTasks([
      task('week', { kind: 'sheet', hidden: true, mark: { state: 'snoozed', at: '', until: '2026-12-01T15:00:00.000Z' } }),
      task('row', { kind: 'sheet', hidden: true, mark: { state: 'snoozed', at: '', until: '2026-11-25T15:00:00.000Z' } }),
      task('lapsed', { kind: 'sheet', hidden: true, mark: { state: 'snoozed', at: '', until: '2026-11-20T15:00:00.000Z' } }),
      task('archived', { hidden: true, todo }),
      task('open', { todo }),
    ], NOW.getTime())
    expect(list.map((t) => t.ref)).toEqual(['row', 'week'])
  })
})

describe('taskActivity', () => {
  const chat = (id: string, needsReply = false) => ({ id, needsReply }) as ChatThread
  it('says a chat is answering before it says one is waiting', () => {
    expect(taskActivity([chat('a', true), chat('b')], (id) => id === 'b')).toBe('live')
    expect(taskActivity([chat('a', true)], () => false)).toBe('waiting')
    expect(taskActivity([chat('a')], () => false)).toBeNull()
    expect(taskActivity(undefined, () => false)).toBeNull()
  })
})

describe('playByTask', () => {
  const chat = (id: string, taskId?: string) => ({ id, taskId, messages: [{}] } as unknown as ChatThread)
  it('gathers chats under their open task where its latest chat stands, and keeps the rest as rows', () => {
    const tasks = [task('a'), task('b'), task('done', { done: true })]
    const items = playByTask([chat('1', 'a'), chat('2'), chat('3', 'b'), chat('4', 'a'), chat('5', 'done')], tasks)
    expect(items.map((i) => (i.kind === 'task' ? `${i.group.task.ref}:${i.group.chats.map((c) => c.id).join('+')}` : i.chat.id))).toEqual(['a:1+4', '2', 'b:3', '5'])
  })
  it('leaves a snoozed sheet row\u2019s chats as rows, so the row is listed once (under Snoozed sheet rows)', () => {
    const items = playByTask([chat('1', 'z')], [task('z', { hidden: true })])
    expect(items.map((i) => i.kind)).toEqual(['chat'])
  })
  it('finds a sheet row again after a row was inserted above it', () => {
    const tasks = [task('sheet:7:12:abcd1234', { kind: 'sheet' })]
    const items = playByTask([chat('1', 'sheet:7:11:abcd1234')], tasks)
    expect(items[0].kind).toBe('task')
  })
})

describe('scopedTasks', () => {
  const projects = [{ id: 'p', name: 'P' }, { id: 'f', name: 'F', parentId: 'p' }, { id: 'q', name: 'Q' }] as any
  const tasks = [task('home'), task('inP', { folderId: 'p' }), task('inF', { folderId: 'f' }), task('inQ', { folderId: 'q' })]
  it('keeps a project with its folders, or Home, or everything', () => {
    expect(scopedTasks(tasks, 'p', projects).map((t) => t.ref)).toEqual(['inP', 'inF'])
    expect(scopedTasks(tasks, 'home', projects).map((t) => t.ref)).toEqual(['home'])
    expect(scopedTasks(tasks, 'all', projects)).toHaveLength(4)
  })
})

describe('T3 Code threads in the panel', () => {
  const t3 = (id: string, linkedAt: string): TodoT3Thread => ({
    id, environmentId: 'env', threadId: `thread-${id}`, title: id, appUrl: `t3code://threads/env/thread-${id}`, webUrl: `https://app.t3.codes/threads/env/thread-${id}`, linkedAt,
  })
  const withThreads = (ref: string, threads: TodoT3Thread[], f: Partial<WorkTask> = {}) => task(ref, { todo: { t3Threads: threads } as Todo, ...f })
  const at = (iso: string) => Date.parse(iso)
  const chat = (id: string, writtenAt: number, taskId?: string) => ({ id, taskId, lastOwnerAt: writtenAt, messages: [{}] } as unknown as ChatThread)
  const projects = [{ id: 'p', name: 'P' }, { id: 'q', name: 'Q' }] as any

  it('lists the threads on open tasks in the scope, the latest linked first', () => {
    const tasks = [
      withThreads('a', [t3('old', '2026-11-20T10:00:00Z'), t3('new', '2026-11-23T10:00:00Z')], { folderId: 'p' }),
      withThreads('b', [t3('mid', '2026-11-22T10:00:00Z')]),
      withThreads('done', [t3('gone', '2026-11-24T10:00:00Z')], { done: true }),
      withThreads('snoozed', [t3('away', '2026-11-24T10:00:00Z')], { hidden: true }),
    ]
    expect(t3InPlay(tasks, 'all', projects, 0).map((r) => r.thread.id)).toEqual(['new', 'mid', 'old'])
    expect(t3InPlay(tasks, 'p', projects, 0).map((r) => r.thread.id)).toEqual(['new', 'old'])
    expect(t3InPlay(tasks, 'home', projects, 0).map((r) => r.thread.id)).toEqual(['mid'])
  })

  it('leaves out a thread snoozed (here or in T3 Code) until it wakes', () => {
    const now = Date.parse('2026-11-24T12:00:00Z')
    const tasks = [withThreads('a', [
      { ...t3('asleep', '2026-11-23T10:00:00Z'), snoozedUntil: '2026-11-24T17:00:00Z' },
      { ...t3('woke', '2026-11-22T10:00:00Z'), snoozedUntil: '2026-11-24T09:00:00Z' },
      t3('awake', '2026-11-21T10:00:00Z'),
    ])]
    expect(t3InPlay(tasks, 'all', projects, now).map((r) => r.thread.id)).toEqual(['woke', 'awake'])
    expect(t3InPlay(tasks, 'all', projects, Date.parse('2026-11-24T17:00:01Z')).map((r) => r.thread.id)).toEqual(['asleep', 'woke', 'awake'])
  })

  it('puts the threads still asleep on the Snoozed shelf, soonest wake first, once each', () => {
    const now = Date.parse('2026-11-24T12:00:00Z')
    const late = { ...t3('late', '2026-11-20T10:00:00Z'), snoozedUntil: '2026-11-25T09:00:00Z' }
    const soon = { ...t3('soon', '2026-11-21T10:00:00Z'), snoozedUntil: '2026-11-24T17:00:00Z' }
    const tasks = [
      withThreads('a', [late, { ...t3('woke', '2026-11-22T10:00:00Z'), snoozedUntil: '2026-11-24T09:00:00Z' }, t3('awake', '2026-11-22T10:00:00Z')], { folderId: 'p' }),
      withThreads('b', [soon, { ...late, id: 'late-again' }]),
      withThreads('done', [{ ...t3('gone', '2026-11-24T10:00:00Z'), snoozedUntil: '2026-11-25T09:00:00Z' }], { done: true }),
    ]
    expect(t3SnoozedRows(tasks, 'all', projects, now).map((r) => r.thread.id)).toEqual(['soon', 'late'])
    expect(t3SnoozedRows(tasks, 'p', projects, now).map((r) => r.thread.id)).toEqual(['late'])
    expect(t3SnoozedRows(tasks, 'all', projects, Date.parse('2026-11-26T00:00:00Z'))).toEqual([])
  })

  it('puts each thread among the chats where the time it was linked falls', () => {
    const rows = t3InPlay([withThreads('a', [t3('x', '2026-11-23T10:00:00Z'), t3('y', '2026-11-01T10:00:00Z')])], 'all', projects, 0)
    const items = withT3([chat('1', at('2026-11-24T10:00:00Z')), chat('2', at('2026-11-22T10:00:00Z'))], rows, NOW.getTime())
    expect(items.map((i) => (i.kind === 'chat' ? i.chat.id : i.row.thread.id))).toEqual(['1', 'x', '2', 'y'])
  })

  it('gathers a task\u2019s threads under it with its chats, and lists a task whose only work is in T3 Code', () => {
    const tasks = [withThreads('a', [t3('x', '2026-11-23T10:00:00Z')]), withThreads('b', [t3('y', '2026-11-21T10:00:00Z')])]
    const rows = t3InPlay(tasks, 'all', projects, 0)
    const items = playByTask([chat('1', at('2026-11-24T10:00:00Z'), 'a'), chat('2', at('2026-11-22T10:00:00Z'))], tasks, rows, NOW.getTime())
    expect(items.map((i) => (i.kind === 'task' ? `${i.group.task.ref}:${i.group.chats.map((c) => c.id).join('+')}|${i.group.t3.map((r) => r.thread.id).join('+')}` : i.chat.id)))
      .toEqual(['a:1|x', '2', 'b:|y'])
  })
})
