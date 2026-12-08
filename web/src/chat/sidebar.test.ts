import { describe, it, expect } from 'vitest'
import { sidebarLists, inScope, placeLabel, scopeLabel, validScope, drawnOrder, nextAfterSettle, inPlay } from './sidebar'
import { playByTask } from '../tasksnav/lists'
import type { WorkTask } from '../work/groups'
import { DAY_MS, HOUR_MS } from './settle'
import type { ChatThread, Project } from './types'

const NOW = new Date(2026, 10, 24, 10, 0).getTime()
// Written in a week ago; a test that orders chats says when he last wrote in each (`lastOwnerAt`).
const msg = [{ id: 'm', role: 'user' as const, content: 'hi', createdAt: NOW - 7 * DAY_MS }]
const chat = (id: string, extra: Partial<ChatThread> = {}): ChatThread => ({ id, kind: 'regular', messages: msg, createdAt: NOW - 7 * DAY_MS, updatedAt: NOW - HOUR_MS, ...extra })
const project = (id: string, name: string, parentId?: string): Project => ({ id, name, instructions: '', fileCount: 0, chatCount: 0, createdAt: 0, updatedAt: 0, ...(parentId ? { parentId } : {}) }) as Project
const PROJECTS = [project('acme', 'Acme'), project('net', 'Network refresh', 'acme'), project('trips', 'Trips')]
const ids = (list: ChatThread[]) => list.map((t) => t.id)
const base = { now: NOW, autoDays: 3, live: () => false, projects: PROJECTS }

describe('the chats panel’s shelves', () => {
  it('puts a chat waiting for something under Working, never settled on its own, as T3 Code parks a thread', () => {
    const wait = { id: 'w_abcdefgh', threadId: 'w', kind: 'tool' as const, label: 'Customer reply', describe: 'x', createdAt: NOW, checks: 1 }
    const old = { updatedAt: NOW - 10 * DAY_MS, lastOwnerAt: NOW - 10 * DAY_MS }
    const lists = sidebarLists([
      chat('w', { ...old, waits: [wait] }),
      chat('w-done', { ...old, waits: [wait], doneAt: NOW - DAY_MS }),
      chat('w-asks', { waits: [wait] }),
      chat('idle', old),
    ], { ...base, needsYou: (t) => t.id === 'w-asks' })
    expect(ids(lists.working)).toEqual(['w', 'w-done'])
    expect(ids(lists.inbox)).toEqual(['w-asks'])
    expect(ids(lists.settled)).toEqual(['idle'])
    expect(ids(sidebarLists([chat('w', { waits: [wait], settledOverride: 'settled', settledAt: NOW })], base).settled)).toEqual(['w'])
  })

  it('lists a settled ghost chat nowhere', () => {
    const lists = sidebarLists([
      chat('ghost', { kind: 'temporary', settledOverride: 'settled', settledAt: NOW }),
      chat('ghost-live', { kind: 'temporary' }),
    ], base)
    expect(ids(lists.inbox)).toEqual(['ghost-live'])
    expect(lists.settled).toEqual([])
  })

  it('lists every chat in every project and folder in one list, the one he last wrote in first', () => {
    const lists = sidebarLists([
      chat('home', { lastOwnerAt: NOW - 3 * HOUR_MS }),
      chat('folder', { projectId: 'net', lastOwnerAt: NOW - HOUR_MS }),
      chat('project', { projectId: 'trips', lastOwnerAt: NOW - 2 * HOUR_MS }),
    ], base)
    expect(ids(lists.inbox)).toEqual(['folder', 'project', 'home'])
  })

  it('keeps every chat in its place while replies stream in, in the list and under Working', () => {
    // A reply bumps `updatedAt` on every event; two running chats used to swap on each one.
    const a = chat('a', { lastOwnerAt: NOW - 2 * HOUR_MS })
    const b = chat('b', { lastOwnerAt: NOW - 3 * HOUR_MS })
    const c = chat('c', { lastOwnerAt: NOW - 4 * HOUR_MS })
    const live = (id: string) => id === 'b' || id === 'c'
    for (const [ua, ub, uc] of [[NOW - DAY_MS, NOW, NOW - 1], [NOW, NOW - 1, NOW - DAY_MS], [NOW - 5, NOW - 9, NOW]]) {
      const threads = [{ ...c, updatedAt: uc }, { ...a, updatedAt: ua }, { ...b, updatedAt: ub }]
      expect(ids(sidebarLists(threads, base).inbox)).toEqual(['a', 'b', 'c'])
      const running = sidebarLists(threads, { ...base, live })
      expect(ids(running.inbox)).toEqual(['a'])
      expect(ids(running.working)).toEqual(['b', 'c'])
      expect(ids(inPlay(running, NOW))).toEqual(['a', 'b', 'c'])
    }
  })

  it('moves a chat up when he writes in it, takes it off the shelf, or it wakes', () => {
    const order = (extra: Partial<ChatThread>) => ids(sidebarLists([chat('a', { lastOwnerAt: NOW - HOUR_MS }), chat('b', { lastOwnerAt: NOW - 2 * HOUR_MS, ...extra })], base).inbox)
    expect(order({})).toEqual(['a', 'b'])
    expect(order({ messages: [{ id: 'm2', role: 'user', content: 'and', createdAt: NOW - 60_000 }] })).toEqual(['b', 'a'])
    expect(order({ unsettledAt: NOW - 60_000 })).toEqual(['b', 'a'])
    expect(order({ snoozedUntil: NOW - 60_000 })).toEqual(['b', 'a'])
    // A /compact the bridge ran is not him writing.
    expect(order({ messages: [{ id: 'm2', role: 'user', content: '/compact', command: 'compact', createdAt: NOW - 60_000 }] })).toEqual(['a', 'b'])
  })

  it('puts a running reply under Working, but one waiting on him stays in the list', () => {
    const live = (id: string) => id === 'run' || id === 'asks'
    const lists = sidebarLists([chat('run'), chat('asks'), chat('idle')], { ...base, live, needsYou: (t) => t.id === 'asks' })
    expect(ids(lists.working)).toEqual(['run'])
    expect(ids(lists.inbox).sort()).toEqual(['asks', 'idle'])
  })

  it('keeps pinned chats on top, and pinned wins over Working', () => {
    const lists = sidebarLists([chat('p', { pinned: true }), chat('q')], { ...base, live: (id) => id === 'p' })
    expect(ids(lists.pinned)).toEqual(['p'])
    expect(lists.working).toEqual([])
  })

  it('has one Settled shelf for every project, most recently settled first, and Snoozed soonest first', () => {
    const lists = sidebarLists([
      chat('old', { projectId: 'net', updatedAt: NOW - 5 * DAY_MS }),
      chat('by-hand', { projectId: 'trips', settledOverride: 'settled', settledAt: NOW - HOUR_MS }),
      chat('later', { snoozedUntil: NOW + 5 * HOUR_MS }),
      chat('soon', { projectId: 'acme', snoozedUntil: NOW + HOUR_MS }),
    ], base)
    expect(ids(lists.settled)).toEqual(['by-hand', 'old'])
    expect(ids(lists.snoozed)).toEqual(['soon', 'later'])
    expect(lists.inbox).toEqual([])
  })

  it('leaves out totems’ own chats and empty ones, but lists the open chat and a running one', () => {
    const lists = sidebarLists([
      chat('totem', { totemId: 'daily-brief' }),
      chat('empty', { messages: [] }),
      chat('summary', { messages: [], messageCount: 4 }),
      chat('open', { messages: [] }),
      chat('starting', { messages: [] }),
    ], { ...base, activeId: 'open', live: (id) => id === 'starting' })
    expect(ids(lists.inbox).sort()).toEqual(['open', 'summary'])
    expect(ids(lists.working)).toEqual(['starting'])
  })

  it('settles a chat once its linked task is done, and brings it back when the task is reopened', () => {
    const linked = chat('linked', { taskId: 'task-1', projectId: 'net' })
    expect(ids(sidebarLists([{ ...linked, taskDoneAt: NOW - 60_000 }], base).settled)).toEqual(['linked'])
    expect(ids(sidebarLists([linked], base).inbox)).toEqual(['linked'])
  })

  it('keeps a chat that waits on him in the list, whatever would settle it on its own, but not against his own Settle', () => {
    const asks = chat('asks', { taskId: 'task-1', taskDoneAt: NOW - 60_000, updatedAt: NOW - 5 * DAY_MS })
    const needsYou = (t: ChatThread) => t.id === 'asks'
    expect(ids(sidebarLists([asks], { ...base, needsYou }).inbox)).toEqual(['asks'])
    expect(ids(sidebarLists([{ ...asks, settledOverride: 'settled', settledAt: NOW - HOUR_MS }], { ...base, needsYou }).settled)).toEqual(['asks'])
  })

  it('keeps the chat on screen in place while it would otherwise settle', () => {
    const done = chat('done', { doneAt: NOW - 60_000 })
    expect(ids(sidebarLists([done], { ...base, openId: 'done' }).inbox)).toEqual(['done'])
    expect(ids(sidebarLists([done], base).settled)).toEqual(['done'])
  })
})

describe('the scope', () => {
  it('narrows to one project with its folders, or to Home, and a deleted project counts as Home', () => {
    expect(inScope({ projectId: 'net' }, 'acme', PROJECTS)).toBe(true)
    expect(inScope({ projectId: 'acme' }, 'acme', PROJECTS)).toBe(true)
    expect(inScope({ projectId: 'trips' }, 'acme', PROJECTS)).toBe(false)
    expect(inScope({ projectId: 'net' }, 'net', PROJECTS)).toBe(true)
    expect(inScope({ projectId: 'acme' }, 'net', PROJECTS)).toBe(false)
    expect(inScope({}, 'home', PROJECTS)).toBe(true)
    expect(inScope({ projectId: 'gone' }, 'home', PROJECTS)).toBe(true)
    expect(inScope({ projectId: 'trips' }, 'home', PROJECTS)).toBe(false)
    const lists = sidebarLists([chat('a', { projectId: 'net' }), chat('b')], { ...base, scope: 'acme' })
    expect(ids(lists.inbox)).toEqual(['a'])
  })

  it('names places and scopes, and forgets a scope whose project is gone', () => {
    expect(placeLabel({ projectId: 'net' }, PROJECTS)).toBe('Acme › Network refresh')
    expect(placeLabel({ projectId: 'trips' }, PROJECTS)).toBe('Trips')
    expect(placeLabel({}, PROJECTS)).toBe('')
    expect(scopeLabel('all', PROJECTS)).toBe('All chats')
    expect(scopeLabel('net', PROJECTS)).toBe('Network refresh')
    expect(validScope('gone', PROJECTS)).toBe('all')
    expect(validScope('net', PROJECTS)).toBe('net')
    expect(validScope(null, PROJECTS)).toBe('all')
  })
})

describe('the next chat after settling the open one', () => {
  // a, b, c: latest first.
  const three = [chat('a', { lastOwnerAt: NOW - HOUR_MS }), chat('b', { lastOwnerAt: NOW - 2 * HOUR_MS }), chat('c', { lastOwnerAt: NOW - 3 * HOUR_MS })]
  const order = (threads: ChatThread[], extra: Partial<Parameters<typeof sidebarLists>[1]> = {}) => drawnOrder(sidebarLists(threads, { ...base, ...extra }))

  it('is the row below a chat in the middle', () => {
    expect(nextAfterSettle(order(three), 'b')).toBe('c')
  })

  it('is the row above the last one', () => {
    expect(nextAfterSettle(order(three), 'c')).toBe('b')
  })

  it('is nothing when it was the only chat: the view goes to the new chat', () => {
    expect(nextAfterSettle(order([chat('only')]), 'only')).toBeNull()
  })

  it('stays inside the scope', () => {
    const threads = [chat('acme1', { projectId: 'acme', lastOwnerAt: NOW - HOUR_MS }), chat('home1', { lastOwnerAt: NOW - 2 * HOUR_MS }), chat('net1', { projectId: 'net', lastOwnerAt: NOW - 3 * HOUR_MS })]
    expect(nextAfterSettle(order(threads), 'acme1')).toBe('home1')
    expect(nextAfterSettle(order(threads, { scope: 'acme' }), 'acme1')).toBe('net1')
    expect(nextAfterSettle(order(threads, { scope: 'trips' }), 'acme1')).toBeNull()
  })

  it('goes from the last pinned chat to the first of the list, and from the list’s first back to a pinned one only when nothing is below', () => {
    const threads = [chat('p', { pinned: true }), chat('x', { updatedAt: NOW - HOUR_MS })]
    expect(order(threads)).toEqual(['p', 'x'])
    expect(nextAfterSettle(order(threads), 'p')).toBe('x')
    expect(nextAfterSettle(order(threads), 'x')).toBe('p')
  })

  it('never lands on a shelf: snoozed and settled chats are not rows to move to', () => {
    const threads = [chat('a'), chat('z', { snoozedUntil: NOW + HOUR_MS }), chat('s', { settledOverride: 'settled', settledAt: NOW - HOUR_MS })]
    expect(order(threads)).toEqual(['a'])
    expect(nextAfterSettle(order(threads), 'a')).toBeNull()
  })

  it('counts Working, drawn under the list in Recent', () => {
    const threads = [chat('a', { lastOwnerAt: NOW - 2 * HOUR_MS }), chat('run', { lastOwnerAt: NOW - HOUR_MS })]
    expect(order(threads, { live: (id) => id === 'run' })).toEqual(['a', 'run'])
    expect(nextAfterSettle(order(threads, { live: (id) => id === 'run' }), 'a')).toBe('run')
  })

  it('skips Working while its shelf is folded: the row above, else the new chat', () => {
    const live = (id: string) => id === 'run'
    const lists = sidebarLists([chat('a', { lastOwnerAt: NOW - 2 * HOUR_MS }), chat('b', { lastOwnerAt: NOW - 3 * HOUR_MS }), chat('run', { lastOwnerAt: NOW - HOUR_MS })], { ...base, live })
    expect(nextAfterSettle(drawnOrder(lists), 'b')).toBe('run')
    expect(drawnOrder(lists, null, { working: false })).toEqual(['a', 'b'])
    expect(nextAfterSettle(drawnOrder(lists, null, { working: false }), 'b')).toBe('a')
    const alone = sidebarLists([chat('a'), chat('run')], { ...base, live })
    expect(nextAfterSettle(drawnOrder(alone, null, { working: false }), 'a')).toBeNull()
  })

  it('keeps the open chat in its place even when it would settle on its own', () => {
    const done = chat('b', { lastOwnerAt: NOW - 2 * HOUR_MS, doneAt: NOW - 2 * HOUR_MS })
    const threads = [three[0], done, three[2]]
    expect(order(threads, { openId: 'b' })).toEqual(['a', 'b', 'c'])
    expect(nextAfterSettle(order(threads, { openId: 'b' }), 'b')).toBe('c')
  })

  it('goes to the first row for a chat the list doesn’t draw', () => {
    expect(nextAfterSettle(order(three), 'elsewhere')).toBe('a')
    expect(nextAfterSettle([], 'elsewhere')).toBeNull()
  })

  it('follows By task: a task’s chats sit together where the task does', () => {
    const task = (ref: string): WorkTask => ({ ref, kind: 'local', title: ref, dueDate: null, priority: 1, done: false, status: '', updatedAt: 0, folderId: null })
    // Latest first: t1 (on task T), loose, t2 (on task T), run (Working, on no task).
    const threads = [
      chat('t1', { taskId: 'T', lastOwnerAt: NOW - HOUR_MS }),
      chat('loose', { lastOwnerAt: NOW - 2 * HOUR_MS }),
      chat('t2', { taskId: 'T', lastOwnerAt: NOW - 3 * HOUR_MS }),
      chat('run', { lastOwnerAt: NOW - 4 * HOUR_MS }),
    ]
    const lists = sidebarLists(threads, { ...base, live: (id) => id === 'run' })
    const byTask = drawnOrder(lists, playByTask(inPlay(lists, NOW), [task('T')]))
    expect(byTask).toEqual(['t1', 't2', 'loose', 'run'])
    expect(nextAfterSettle(byTask, 't1')).toBe('t2')
    expect(nextAfterSettle(byTask, 't2')).toBe('loose')
    // Recent would have gone from t1 to loose.
    expect(nextAfterSettle(drawnOrder(lists), 't1')).toBe('loose')
  })
})
