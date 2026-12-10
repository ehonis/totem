import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Todo } from '../todos/types'

// A task only a chat names (finished and archived, so not on the board) is read on its own,
// and read again with every read of the board: a parent's move, trip to the bin or restore
// changes it on the bridge. An older answer never draws over a newer one.

const api = vi.hoisted(() => ({
  reads: [] as Array<{ id: string; answer: (todo: Todo) => void }>,
  purged: new Set<string>(),
}))
vi.mock('../api', async (orig) => {
  const real = await orig<typeof import('../api')>()
  return {
    ...real,
    getTodoBoard: vi.fn(async () => ({ todos: [], counts: { archived: 0, deleted: 0 } })),
    getSheetFeed: vi.fn(async () => ({ configured: false })),
    getTodo: vi.fn((id: string) => (api.purged.has(id)
      ? Promise.reject(new real.ApiError('gone', 404, 'TODO_NOT_FOUND'))
      : new Promise<{ todo: Todo }>((resolve) => { api.reads.push({ id, answer: (todo) => resolve({ todo }) }) }))),
  }
})

const { getTodo, getTodoBoard } = await import('../api')
const { findTask, loadWork } = await import('./state')

const child = (fields: Partial<Todo> = {}) => ({
  id: 'kid', title: 'Fix token refresh', description: '', status: 'done', priority: 1, dueDate: null, dueWhen: null,
  recurrence: null, folderId: 'north', parentId: 'p', subtasks: null, position: 0, tags: [], notes: [], externalLinks: [],
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', completedAt: '2026-12-01T00:00:00.000Z',
  archivedAt: '2026-12-02T00:00:00.000Z', deletedAt: null, outcome: 'completed', ...fields,
} as unknown as Todo)

/** The oldest read of `id` still out (reads of other tracked tasks go out with every board read). */
const take = (id: string) => {
  const at = api.reads.findIndex((r) => r.id === id)
  if (at < 0) throw new Error(`no read of ${id} is out`)
  return api.reads.splice(at, 1)[0].answer
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
const readsOf = (id: string) => vi.mocked(getTodo).mock.calls.filter(([asked]) => asked === id).length

afterEach(() => { api.reads.length = 0 })

describe('tasks only a chat names', () => {
  it('follow the bridge through reads of the board, the newest answer winning', async () => {
    await loadWork()
    expect(findTask('kid')).toBeNull()
    take('kid')(child())
    await settle()
    expect(findTask('kid')?.folderId).toBe('north')

    // Two reads out at once (the parent moved between them): the older answers last.
    await loadWork()
    const older = take('kid')
    await loadWork()
    take('kid')(child({ folderId: 'gizmo' }))
    await settle()
    older(child())
    await settle()
    expect(findTask('kid')?.folderId).toBe('gizmo')

    // Binned with its parent: gone from the store; restored: back on the next read.
    await loadWork()
    take('kid')(child({ deletedAt: '2026-12-03T00:00:00.000Z' }))
    await settle()
    expect(findTask('kid')).toBeNull()
    await loadWork()
    take('kid')(child({ folderId: 'gizmo' }))
    await settle()
    expect(findTask('kid')?.title).toBe('Fix token refresh')
  })

  it('a read older than the board changes nothing', async () => {
    findTask('late')
    const binned = take('late')
    // The board lists it now (restored and taken out of the archive): its older read is moot.
    vi.mocked(getTodoBoard).mockResolvedValueOnce({ todos: [child({ id: 'late', archivedAt: null, status: 'todo' })], counts: { archived: 0, deleted: 0 } } as never)
    await loadWork()
    binned(child({ id: 'late', deletedAt: '2026-12-03T00:00:00.000Z' }))
    await settle()
    expect(findTask('late')).not.toBeNull()
  })

  it('a task purged from the bin is read once, and one drawn before leaves the list', async () => {
    api.purged.add('purged')
    findTask('purged')
    await settle()
    await loadWork()
    await settle()
    expect(readsOf('purged')).toBe(1)

    findTask('gone')
    take('gone')(child({ id: 'gone' }))
    await settle()
    expect(findTask('gone')).not.toBeNull()
    api.purged.add('gone')
    await loadWork()
    await settle()
    expect(findTask('gone')).toBeNull()
    await loadWork()
    await settle()
    expect(readsOf('gone')).toBe(2)
  })
})
