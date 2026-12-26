import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { api, getJSON, getJobs, getHabits, getTodoBoard, ApiError, AuthError } from './api'

// Identical GETs in flight at once share one request (#385): the Overview and the
// totem directory both read /api/jobs at boot. Habit reads never share one: the day
// editors order reads by when each was asked.

const deferred = () => {
  let resolve!: (r: Response) => void, reject!: (e: unknown) => void
  const promise = new Promise<Response>((a, b) => { resolve = a; reject = b })
  return { promise, resolve, reject }
}
let pending: Array<{ url: string; init: RequestInit; d: ReturnType<typeof deferred> }> = []
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  pending = []
  localStorage.clear()
  vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit = {}) => { const d = deferred(); pending.push({ url, init, d }); return d.promise }))
})
afterEach(async () => {
  // Settle whatever a test left in flight, so the next one starts with none.
  for (const p of pending) p.d.resolve(json({}))
  await new Promise((r) => setTimeout(r, 0))
  vi.unstubAllGlobals()
})

describe('GETs in flight together', () => {
  it('make one request, and each caller gets its own copy of the answer', async () => {
    const a = getJobs(), b = getJobs(), c = getJSON('/api/jobs', { share: true })
    expect(pending).toHaveLength(1)
    pending[0].d.resolve(json({ jobs: [{ id: 'one' }] }))
    const [ra, rb, rc] = await Promise.all([a, b, c])
    expect(ra).toEqual({ jobs: [{ id: 'one' }] })
    ra.jobs.push({ id: 'mutated' })
    ra.jobs[0].id = 'changed'
    expect(rb).toEqual({ jobs: [{ id: 'one' }] })
    expect(rc).toEqual({ jobs: [{ id: 'one' }] })
  })

  it('keep nothing once settled: the next read asks again', async () => {
    const first = getJobs()
    pending[0].d.resolve(json({ jobs: [] }))
    await first
    const second = getJobs()
    expect(pending).toHaveLength(2)
    pending[1].d.resolve(json({ jobs: [{ id: 'new' }] }))
    expect(await second).toEqual({ jobs: [{ id: 'new' }] })
  })

  it('never share a habit read, so each keeps its own place in the day editors\' read order', async () => {
    void getHabits(40); void getHabits(40)
    expect(pending.map((p) => p.url)).toEqual(['/api/habits?days=40', '/api/habits?days=40'])
  })

  it('never share across different URLs or different credentials', async () => {
    void getHabits(40); void getHabits(35)
    expect(pending.map((p) => p.url)).toEqual(['/api/habits?days=40', '/api/habits?days=35'])
    void getJobs()
    localStorage.setItem('bridge_secret', 'other-secret')
    void getJobs()
    expect(pending).toHaveLength(4)
    expect(new Headers(pending[3].init.headers).get('authorization')).toBe('Bearer other-secret')
    expect(new Headers(pending[2].init.headers).get('authorization')).toBeNull()
  })

  it('carry a failure to every waiter, as its own error', async () => {
    const a = getJobs(), b = getJobs()
    pending[0].d.resolve(json({ error: { message: 'nope', code: 'BROKEN' } }, 500))
    await expect(a).rejects.toBeInstanceOf(ApiError)
    await expect(b).rejects.toMatchObject({ status: 500, code: 'BROKEN', message: 'nope' })
    const c = getJobs(), d = getJobs()
    pending[1].d.resolve(json({ error: 'unauthorized' }, 401))
    await expect(c).rejects.toBeInstanceOf(AuthError)
    await expect(d).rejects.toBeInstanceOf(AuthError)
    const e = getJobs(), f = getJobs()
    pending[2].d.reject(new TypeError('Failed to fetch'))
    await expect(e).rejects.toThrow('Failed to fetch')
    await expect(f).rejects.toThrow('Failed to fetch')
  })

  it('let one caller give up without cancelling the others', async () => {
    const gaveUp = new AbortController()
    const a = getJSON('/api/jobs', { signal: gaveUp.signal, share: true })
    const b = getJSON('/api/jobs', { share: true })
    expect(pending).toHaveLength(1)
    expect(pending[0].init.signal).toBeUndefined()
    gaveUp.abort()
    await expect(a).rejects.toMatchObject({ name: 'AbortError' })
    pending[0].d.resolve(json({ jobs: [] }))
    expect(await b).toEqual({ jobs: [] })
  })

  it('reads an empty or unparseable body as {} as before', async () => {
    const a = getJobs()
    pending[0].d.resolve(new Response('', { status: 200 }))
    expect(await a).toEqual({})
  })

  it('share only where a read opts in: every other GET is its own request', async () => {
    void getTodoBoard(); void getTodoBoard(); void getJSON('/api/jobs')
    expect(pending).toHaveLength(3)
  })

  it('never answer a read made after a write with a request sent before it', async () => {
    let state = 'before'
    const gates: Array<() => void> = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit = {}) => {
      if ((init.method || 'GET') !== 'GET') { state = 'after'; return json({}) }
      const seen = state // the bridge reads its state when the request arrives
      await new Promise<void>((r) => gates.push(r))
      return json({ jobs: [{ id: 'j', state: seen }] })
    }))
    const poll = getJobs() // the totem directory's read, still on its way
    await api('/api/jobs', { method: 'PATCH', body: '{}' }) // the owner's change lands
    const refresh = getJobs() // the page reloads after its write
    gates.forEach((r) => r())
    expect((await poll).jobs[0].state).toBe('before')
    expect((await refresh).jobs[0].state).toBe('after')
  })

  it('drop shared reads when a write starts, so one sent during it is not reused after', async () => {
    const before = getJobs()
    const write = api('/api/jobs', { method: 'PATCH', body: '{}' })
    const during = getJobs()
    expect(pending.map((p) => p.init.method || 'GET')).toEqual(['GET', 'PATCH', 'GET'])
    pending[1].d.resolve(json({}))
    await write
    void getJobs()
    expect(pending).toHaveLength(4)
    pending[0].d.resolve(json({})); pending[2].d.resolve(json({}))
    await before; await during
  })
})
