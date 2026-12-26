import { describe, expect, it } from 'vitest'
import { accountLine, accountState, driverName, loginRows, meterState, resetWords } from './loginRows'

const NOW = Date.UTC(2026, 11, 20, 12)
const login = (over: any = {}) => ({
  id: 'claude:proxy:a', backend: 'claude', label: 'a.json', displayName: 'first@example.com', email: 'first@example.com', plan: 'Max 20x', status: 'ok', state: 'ok',
  meters: [{ key: 'five_hour', label: '5-hour limit', remainingPct: 80 }], ...over,
})
const rows = (...accounts: any[]) => loginRows({ ok: true, accounts, providers: {} }, NOW)
const times = (text: string, part: string) => text.split(part).length - 1

describe('a login on Usage', () => {
  it('says its email once, whatever it is called', () => {
    for (const over of [{}, { displayName: 'Work' }, { displayName: 'Work (first@example.com)' }, { displayName: 'First@Example.com' }, { org: 'first@example.com' }]) {
      const [r] = rows(login(over))
      expect(times(`${r.title} ${r.line}`.toLowerCase(), 'first@example.com')).toBe(1)
    }
  })

  it('keeps a plan an email only happens to contain', () => {
    expect(rows(login({ displayName: 'max@example.com', email: 'max@example.com', plan: 'Max' }))[0].line).toBe('Claude · Max')
  })

  it('carries a word of state only when something is wrong or running out', () => {
    expect(rows(login())[0].state).toEqual({ word: '', tone: '' })
    expect(rows(login({ servingRecently: true }))[0].state.word).toBe('')
    expect(rows(login({ state: 'low' }))[0].state.word).toBe('Low')
    expect(rows(login({ state: 'limited', limitedUntil: NOW + 40 * 60_000 }))[0].state.word).toBe('Limited, back in 40m')
    expect(rows(login({ state: 'error', authProblem: true }))[0].state.word).toBe('Sign in again')
    expect(rows(login({ state: 'disabled' }))[0].state.word).toBe('Off')
  })

  it('names the date once a weekday could mean a nearer day', () => {
    const DAY = 86_400_000
    const at = (days: number) => {
      const ts = NOW + days * DAY
      const state = rows(login({ state: 'limited', limitedUntil: ts }))[0].state.word.replace('Limited, back ', '')
      expect(resetWords({ resetsAt: ts } as any, NOW)).toBe(`Resets ${state}`)
      return state
    }
    const say = (days: number, how: Intl.DateTimeFormatOptions) => new Date(NOW + days * DAY).toLocaleDateString([], how)
    for (const days of [1, 5]) expect(at(days)).toMatch(new RegExp(`^${say(days, { weekday: 'short' })} \\d`))
    for (const days of [6, 7, 10, 29]) expect(at(days)).toMatch(new RegExp(`^${say(days, { month: 'short', day: 'numeric' })}, \\d`))
  })

  it('takes the state from the bridge, not from the bars', () => {
    const empty = [{ key: 'weekly_scoped:fable', label: 'Fable', remainingPct: 0 }, { key: 'five_hour', label: '5-hour limit', remainingPct: 1 }]
    expect(rows(login({ state: 'ok', meters: empty }))[0].state.word).toBe('')
  })

  it('says why one could not be read and draws no bars for it', () => {
    const [r] = rows(login({ state: 'error', status: 'error', error: 'refresh refused' }))
    expect([r.state.word, r.problem, r.meters]).toEqual(['Can’t read', 'refresh refused', []])
  })

  it('says how old a kept reading is', () => {
    const [r] = rows(login({ stale: true, staleError: 'timed out', fetchedAt: NOW }))
    expect(r.problem).toMatch(/^As of .+\. The latest read failed: timed out$/)
    expect(r.meters).toHaveLength(1)
  })

  it('leaves a hidden login out and uses proper names', () => {
    expect(rows(login({ hidden: true }), login({ id: 'g', backend: 'antigravity', displayName: 'Two', email: null, plan: null })).map((r) => r.line)).toEqual(['Antigravity'])
    expect(['claude', 'codex', 'cursor', 'antigravity', 'opencode', 'claude_work', 'other'].map(driverName))
      .toEqual(['Claude', 'Codex', 'Grok Build', 'Antigravity', 'OpenCode', 'Claude (work)', 'other'])
  })

  it('puts a word beside a bar once it is low', () => {
    expect([100, 60, 25, 24, 9, 1, 0, null].map((left) => meterState(left).word)).toEqual(['', '', '', 'Low', 'Low', 'Low', 'Used up', ''])
  })
})

describe('an account on Providers', () => {
  const account = { name: 'Claude', driver: 'claude', cli: 'claude', installed: true, authenticated: true, account: { email: 'first@example.com', plan: 'Max 20x' } }

  it('says who is signed in, once', () => {
    expect(accountLine(account)).toBe('first@example.com · Max 20x')
    expect(accountLine({ ...account, name: 'Work' })).toBe('Claude · first@example.com · Max 20x')
    expect(accountLine({ ...account, name: 'first@example.com' })).toBe('Claude · Max 20x')
    expect(accountLine({ ...account, driver: 'opencode', name: 'OpenCode', account: null })).toBe('Signs in from its own CLI')
    // "Not signed in" is said beside it.
    expect(accountLine({ ...account, driver: 'antigravity', name: 'Antigravity', account: null, authenticated: false })).toBe('')
  })

  it('has a state only when it cannot answer', () => {
    expect(accountState(account).word).toBe('')
    expect(accountState({ ...account, authenticated: null }).word).toBe('')
    expect(accountState({ ...account, authenticated: false }).word).toBe('Not signed in')
    expect(accountState({ ...account, installed: false }).word).toBe('Not installed')
    expect(accountState({ ...account, authenticated: false }).tone).toBe('bad')
    expect(accountState({ ...account, authenticated: false, enabled: false }).tone).toBe('off')
    expect(accountLine({ ...account, installed: false })).toBe('claude not found')
  })
})
