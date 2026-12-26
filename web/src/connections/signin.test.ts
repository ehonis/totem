import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { afterPoll, afterSignIn, finishesAlone, googleReturnCopy, pollSignIn, signInCopy } from './signin'

describe('where a poll moves a sign-in', () => {
  it('follows the bridge', () => {
    expect(afterPoll({ state: 'waiting' })).toEqual({ phase: 'waiting' })
    expect(afterPoll({ state: 'done' })).toEqual({ phase: 'done' })
    expect(afterPoll({ state: 'failed', reason: 'denied' })).toEqual({ phase: 'failed', failure: 'denied' })
    expect(afterPoll({ state: 'failed', reason: 'something new' })).toEqual({ phase: 'failed', failure: 'refused' })
  })
  it('reads a sign-in the bridge forgot as expired, so the dialog never waits for ever', () => {
    expect(afterPoll({ state: 'none' })).toEqual({ phase: 'failed', failure: 'expired' })
  })
})

describe('asking how a sign-in went', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  const later = (ms: number) => vi.advanceTimersByTimeAsync(ms)

  it('asks one question at a time, however often it is woken', async () => {
    let out = 0, most = 0, asked = 0
    const poll = pollSignIn({ ms: 2000, visible: () => true, ask: async () => {
      asked++; most = Math.max(most, ++out)
      await new Promise((r) => setTimeout(r, 1500))
      out--
      return 'again'
    } })
    await later(2100)
    for (let i = 0; i < 6; i++) { poll.wake(); await later(100) }
    await later(4700)
    expect(most).toBe(1)
    expect(asked).toBe(2)
    poll.stop()
    await later(10_000)
    expect(asked).toBe(2)
  })
  it('stays quiet while hidden, and asks at once on coming back', async () => {
    let visible = false
    const ask = vi.fn(async () => 'again' as const)
    const poll = pollSignIn({ ms: 2000, visible: () => visible, ask })
    await later(60_000)
    poll.wake()
    expect(ask).not.toHaveBeenCalled()
    visible = true
    poll.wake()
    expect(ask).toHaveBeenCalledTimes(1)
    await later(2100)
    expect(ask).toHaveBeenCalledTimes(2)
  })
  it('keeps going after a question that failed, and ends when told', async () => {
    const ask = vi.fn(async () => { if (ask.mock.calls.length === 1) throw new Error('offline'); return 'stop' as const })
    const poll = pollSignIn({ ms: 2000, visible: () => true, ask })
    await later(20_000)
    poll.wake()
    expect(ask).toHaveBeenCalledTimes(2)
  })
})

describe('the server just signed in to, as the gateway sees it', () => {
  it('counts only until the gateway has answered', () => {
    expect(afterSignIn('vercel', null)).toEqual({})
    expect(afterSignIn('vercel', { ok: true, servers: [{ id: 'vercel', ok: true, toolCount: 3 }] })).toEqual({ tools: 3 })
    expect(afterSignIn('vercel', { ok: true, servers: [{ id: 'vercel', ok: false }] })).toEqual({ down: true })
    expect(afterSignIn('vercel', { ok: true, servers: [] })).toEqual({ missing: 'gone' })
    // A failed check keeps the last list; what it says is from before the sign-in.
    expect(afterSignIn('vercel', { ok: false, servers: [{ id: 'vercel', ok: false }] })).toEqual({ missing: 'unread' })
  })
})

describe('what each step says', () => {
  const say = (over: object) => signInCopy({ phase: 'waiting', name: 'Vercel', ...over })
  it('names the app in every step', () => {
    for (const phase of ['starting', 'credentials', 'waiting'] as const) expect(say({ phase }).title).toBe('Sign in to Vercel')
    expect(say({ phase: 'done', tools: 1 })).toEqual({ title: 'Vercel is connected', body: '1 tool is ready for your agents.' })
    expect(say({ phase: 'failed', failure: 'denied' }).title).toBe('Couldn’t sign in to Vercel')
  })
  it('only promises tools it has counted', () => {
    expect(say({ phase: 'done', tools: null }).body).toBe('Counting its tools…')
    expect(say({ phase: 'done', tools: null, down: true }).body).toMatch(/isn’t answering yet/)
    expect(say({ phase: 'done', missing: 'gone' }).body).toMatch(/removed or switched off/)
    expect(say({ phase: 'done', missing: 'unread' }).body).toMatch(/couldn’t check its tools/)
    expect(say({ phase: 'done', tools: 4, mcpOff: true }).body).toMatch(/^MCP is off/)
  })
  it('claims neither an approval nor an opened page it can’t know of', () => {
    expect(say({ phase: 'failed', failure: 'refused' }).body).not.toMatch(/you approved/i)
    expect(say({}).body).toMatch(/^Approve access on the sign-in page\./)
  })
  it('says the earlier sign-in still works when a renewal fails', () => {
    expect(say({ phase: 'failed', failure: 'denied', again: true }).body).toMatch(/Your earlier sign-in still works\.$/)
  })
  it('turns a failed start into a sentence', () => {
    expect(say({ phase: 'failed', failure: 'start', message: 'fetch failed' }).body).toBe('Vercel isn’t answering right now.')
    expect(say({ phase: 'failed', failure: 'start' }).body).toBe('Vercel didn’t answer the sign-in request.')
    expect(say({ phase: 'failed', failure: 'start', message: 'the sign-in request timed out' }).body).toBe('Vercel isn’t answering right now.')
    expect(say({ phase: 'failed', failure: 'start', message: 'unknown connection' }).body).toBe('Vercel is no longer in your connections.')
  })
  it('never talks about the machinery', () => {
    const all = (['starting', 'credentials', 'waiting', 'done', 'failed'] as const).flatMap((phase) => [say({ phase }), say({ phase, paste: true, failure: 'refused' })])
    expect(all.map((c) => `${c.title} ${c.body}`).join(' ')).not.toMatch(/gateway|token|oauth|manifest/i)
  })
})

describe('the last page of a sign-in', () => {
  const local = { returns: false, redirectHost: 'localhost', redirectPort: '8787' }
  it('opens on the public address, and on localhost only for a dashboard open there', () => {
    expect(finishesAlone({ ...local, returns: true })).toBe(true)
    expect(finishesAlone(local, 'localhost:8787')).toBe(true)
    expect(finishesAlone(local, 'totem.example.com')).toBe(false)
    expect(finishesAlone(local)).toBe(false)
    expect(finishesAlone({ redirectHost: 'localhost', redirectPort: '8787' }), 'a bridge from before').toBe(false)
  })
  it('is described as the phone or the browser sees it', () => {
    const say = (x: object) => signInCopy({ phase: 'waiting', name: 'Vercel', ...x }).body
    expect(say({ phone: true })).toBe('Approve access in Safari, then come back. This finishes by itself.')
    expect(say({ phone: true, paste: true })).toBe('Approve access in Safari. It then can’t open the last page: copy that page’s address and paste it here.')
    expect(say({ paste: true })).toBe('Approve access on the sign-in page. The last page then won’t open: copy that page’s address and paste it here.')
  })
})

describe('Google’s own setting', () => {
  const g = { field: { name: 'GOOGLE_PUBLIC_REDIRECT', source: null }, on: false, client: 'web' as const, addresses: ['https://totem.example.com/gcal-oauth/callback'] }
  it('can be switched on only with a public address and a client that takes it', () => {
    expect(googleReturnCopy(g)).toEqual({ ready: true, note: expect.stringMatching(/Authorized redirect URIs/) })
    expect(googleReturnCopy({ ...g, addresses: [] })).toEqual({ ready: false, note: expect.stringMatching(/https public URL/) })
    expect(googleReturnCopy({ ...g, client: null }).ready).toBe(false)
    expect(googleReturnCopy({ ...g, client: 'desktop' })).toEqual({ ready: false, note: expect.stringMatching(/Web application client/) })
  })
  it('says what is wrong with it also when the server environment set it', () => {
    const env = { ...g, on: true, field: { ...g.field, source: 'env' as const } }
    const where = /^Set in the server environment \(GOOGLE_PUBLIC_REDIRECT\); change it there\. /
    for (const patch of [{}, { addresses: [] }, { client: null }, { client: 'desktop' as const }]) {
      const { ready, note } = googleReturnCopy({ ...env, ...patch })
      expect(note).toMatch(where)
      expect({ ready, note: note.replace(where, '') }).toEqual(googleReturnCopy({ ...g, ...patch }))
    }
  })
})
