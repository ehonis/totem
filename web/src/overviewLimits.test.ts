import { describe, expect, it } from 'vitest'
import { limitsLine } from './components/overview/limits'
import { buildPools } from '../../ai-usage/pools'

const NOW = new Date(2026, 11, 2, 9, 0).getTime() // a Wednesday, 9 AM
const HOUR = 3_600_000, DAY = 24 * HOUR

const login = (backend: string, headroomPct: number | null, over: any = {}) => ({
  id: `${backend}:${Math.random()}`, backend, label: backend, status: 'ok', headroomPct,
  state: headroomPct != null && headroomPct < 25 ? 'low' : 'ok',
  meters: headroomPct == null ? [] : [{ key: '5h', label: '5-hour limit', remainingPct: headroomPct }],
  ...over,
})
const spent = (backend: string, until: number | null, over: any = {}) => login(backend, 0, { state: 'limited', limitedUntil: until, ...over })
const proxied = { source: 'cliproxy' }
// The pools the bridge would send for these logins.
const line = (...accounts: any[]) => limitsLine({ ok: true, accounts, pools: buildPools(accounts) }, NOW)
// As the poller publishes: a login hidden in Settings leaves `accounts` and still counts in its pool.
const hiding = (...accounts: any[]) => limitsLine({ ok: true, accounts: accounts.filter((a) => !a.hide), pools: buildPools(accounts) }, NOW)
const hide = { hide: true }
const unread = (backend: string, over: any = {}) => login(backend, null, { status: 'error', state: 'error', ...over })
const signedOut = (backend: string) => unread(backend, { status: 'ok', authProblem: true })

describe('the Overview’s limits line', () => {
  it('says nothing while nothing is limited, a login running low included', () => {
    expect(line()).toBeNull()
    expect(line(login('claude', 80), login('codex', 4))).toBeNull()
    expect(line(login('claude', 80), login('codex', null, { status: 'error', state: 'error' }))).toBeNull()
    expect(limitsLine(null, NOW)).toBeNull()
    expect(limitsLine({ ok: false, error: 'Quota unavailable' }, NOW)).toBeNull()
  })

  it('names the provider that is out and what has room', () => {
    expect(line(login('claude', 83), spent('codex', NOW + 8 * HOUR), login('cursor', 60))).toEqual({
      head: 'Codex is at its limit',
      detail: 'Claude and Grok Build have room',
    })
  })

  it('stays one line however many logins and providers are spent', () => {
    expect(line(
      login('claude', 12), spent('codex', NOW + DAY), spent('codex', NOW + 3 * DAY), spent('codex', NOW + 4 * DAY),
      spent('antigravity', NOW + 2 * HOUR), spent('cursor', NOW + 10 * DAY),
    )).toEqual({
      head: 'Codex, Antigravity and Grok Build are at their limits',
      detail: 'Claude has 12% left',
    })
  })

  it('names them all when nothing works, and says which comes back first', () => {
    expect(line(spent('claude', NOW + 40 * 60_000), spent('claude', NOW + 2 * DAY), spent('codex', NOW + 2 * DAY))).toEqual({
      head: 'Claude and Codex are at their limits',
      detail: 'Claude is back first, in 40m',
    })
    expect(line(spent('claude', NOW + 2 * DAY))).toEqual({ head: 'Claude is at its limit', detail: 'back Fri 9 AM' })
    expect(line(spent('claude', null))).toEqual({ head: 'Claude is at its limit', detail: '' })
  })

  it('makes no guess at who is first when a return time has passed, is not known or is shared', () => {
    expect(line(spent('claude', NOW - HOUR))?.detail).toBe('')
    expect(line(spent('codex', NOW - HOUR), spent('claude', NOW + DAY))?.detail).toBe('')
    expect(line(spent('codex', null), spent('claude', NOW + 2 * HOUR))?.detail).toBe('Claude is back at 11 AM')
    expect(line(spent('codex', NOW + 2 * HOUR), spent('claude', NOW + 2 * HOUR))?.detail).toBe('Claude is back at 11 AM')
  })

  it('says a provider could not be read, or needs signing in, never that it has no room', () => {
    expect(line(spent('claude', null), spent('codex', null), unread('antigravity'))).toEqual({
      head: 'Claude and Codex are at their limits', detail: 'Antigravity could not be read',
    })
    expect(line(unread('claude'), spent('codex', NOW + 2 * HOUR))?.detail).toBe('back at 11 AM · Claude could not be read')
    expect(line(signedOut('claude'), spent('codex', null))?.detail).toBe('Claude needs signing in again')
    expect(line(signedOut('claude'), spent('codex', null), signedOut('antigravity'), unread('cursor'))?.detail)
      .toBe('Grok Build could not be read · Claude and Antigravity need signing in again')
    // One login signed out and one that did not answer: the second may still work.
    expect(line(signedOut('claude'), unread('claude'), spent('codex', null))?.detail).toBe('Claude could not be read')
    expect(line(unread('claude'), spent('codex', null), login('cursor', 70))?.detail).toBe('Grok Build has room')
  })

  it('counts a provider that has no reading yet as one that may work', () => {
    expect(line(spent('claude', NOW + DAY), spent('codex', NOW + DAY), login('antigravity', null))).toEqual({
      head: 'Claude and Codex are at their limits', detail: 'no reading yet for Antigravity',
    })
    expect(line(login('claude', null, { meters: [{ key: 'weekly_scoped:Fable', label: 'Fable', remainingPct: 50 }] }), spent('codex', null)))
      .toEqual({ head: 'Codex is at its limit', detail: 'no reading yet for Claude' })
    expect(line(spent('claude', null), login('claude', null))).toEqual({
      head: '1 of 2 Claude logins is at its limit', detail: 'no reading yet for the other Claude login',
    })
    // Behind the proxy the spent login is not in the line, so there is no "other" one.
    expect(line(spent('claude', null, proxied), login('claude', null, proxied), spent('codex', null, proxied)))
      .toEqual({ head: 'Codex is at its limit', detail: 'no reading yet for Claude' })
  })

  it('does not call a provider spent while a login of it could not be read', () => {
    expect(line(spent('codex', NOW + 2 * HOUR, proxied), unread('codex', proxied))).toEqual({
      head: '1 of 2 Codex logins is at its limit', detail: 'back at 11 AM · the other Codex login could not be read',
    })
    expect(line(spent('codex', NOW + 2 * HOUR), spent('codex', NOW + DAY), signedOut('codex'), signedOut('codex'))).toEqual({
      head: '2 of 4 Codex logins are at their limits', detail: 'first back at 11 AM · the other Codex logins need signing in again',
    })
  })

  it('says a plan its included usage does not cap has room at 0% left', () => {
    expect(line(spent('codex', null), login('cursor', 0))?.detail).toBe('Grok Build has room')
  })

  it('leaves out a spent login the proxy routes around, and counts one the owner picks by hand', () => {
    expect(line(login('claude', 70, proxied), spent('claude', NOW + DAY, proxied))).toBeNull()
    expect(line(login('claude', 70), spent('claude', NOW + DAY), login('codex', 50))).toEqual({
      head: '1 of 2 Claude logins is at its limit', detail: 'Claude and Codex have room',
    })
    expect(line(login('claude', 70), spent('claude', NOW + DAY), spent('claude', NOW + DAY), spent('codex', NOW + DAY))).toEqual({
      head: 'Codex and 2 of 3 Claude logins are at their limits', detail: 'Claude has room',
    })
  })

  it('ignores logins switched off', () => {
    const off = login('cursor', null, { state: 'disabled', disabled: true })
    expect(line(login('claude', 70), off)).toBeNull()
    expect(line(spent('claude', null), login('claude', null, { state: 'disabled' }), off)).toEqual({ head: 'Claude is at its limit', detail: '' })
  })

  it('counts hidden logins, which still serve', () => {
    // Every login of a provider hidden: it still has room, and is never what raises the line.
    expect(hiding(login('claude', 80, hide), spent('codex', null), spent('cursor', null))).toEqual({
      head: 'Codex and Grok Build are at their limits', detail: 'Claude has room',
    })
    expect(hiding(login('claude', 70), spent('codex', null, hide))).toBeNull()
    expect(hiding(spent('claude', NOW + DAY), spent('codex', NOW + HOUR, hide))).toEqual({
      head: 'Claude and Codex are at their limits', detail: 'Codex is back first, in 60m',
    })
    // One hidden beside one shown.
    expect(hiding(login('claude', 80, hide), login('claude', null, { state: 'disabled' }), spent('codex', null))?.detail).toBe('Claude has room')
    expect(hiding(spent('codex', null), login('codex', 80, hide), login('claude', 60))).toEqual({
      head: '1 of 2 Codex logins is at its limit', detail: 'Claude and Codex have room',
    })
    expect(hiding(spent('claude', null, { ...proxied, ...hide }), unread('claude', proxied), login('codex', 60))).toEqual({
      head: '1 of 2 Claude logins is at its limit', detail: 'Codex has room',
    })
    expect(hiding(spent('codex', null, proxied), login('codex', 80, { ...proxied, ...hide }))).toBeNull()
  })

  it('counts local days for a return a weekday would put in the wrong week', () => {
    expect(line(spent('cursor', NOW + 10 * DAY))?.detail).toBe('back in 10 days')
    expect(line(spent('cursor', new Date(2026, 11, 8, 23, 0).getTime()))?.detail).toBe('back Dec 8, 11 PM')
    // Six days and an hour on is a Wednesday again.
    const late = new Date(2026, 11, 2, 23, 30).getTime()
    const accounts = [spent('cursor', new Date(2026, 11, 9, 0, 30).getTime())]
    expect(limitsLine({ ok: true, accounts, pools: buildPools(accounts) }, late)?.detail).toBe('back in 7 days')
  })

  it('reads a bridge that sends no states or pools', () => {
    const meters = (remainingPct: number) => [{ key: '5h', label: '5-hour limit', remainingPct }]
    expect(limitsLine({ ok: true, accounts: [{ id: 'a', backend: 'claude', label: 'a', meters: meters(60) }, { id: 'b', backend: 'codex', label: 'b', meters: meters(0) }] }, NOW))
      .toEqual({ head: 'Codex is at its limit', detail: 'Claude has room' })
  })
})
