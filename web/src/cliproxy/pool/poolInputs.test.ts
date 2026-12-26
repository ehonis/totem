import { describe, expect, it } from 'vitest'
import { lacksFiveHourWindow, poolInputsFor } from './poolInputs'
import { providerPoolCards } from './poolCards'
import { FORECAST_DEFAULTS } from './poolSettings'
import { buildLinkedPoolModels } from './poolLinked'
import { buildPoolModel } from './poolModel'
import type { ProxyAccount, ProxyHistorySample } from '../api'
import { HOUR_MS } from './poolModel'
import { createCliproxySource } from '../../../../cliproxy/source.ts'
import { normalizeHistory } from '../../../../cliproxy/history.ts'
import { buildForecast, buildPlan } from '../../../../ai-usage/forecast.ts'
const now = Date.UTC(2026, 10, 6)
const reset = now + 4 * HOUR_MS
const account = (extra = {}) =>
  ({
    id: 'claude:proxy:a',
    backend: 'claude',
    displayName: 'Seat A',
    source: 'cliproxy',
    fetchedAt: now,
    plan: 'Max 5x',
    meters: [
      { key: 'session:', remainingPct: 90, windowMinutes: 300, resetsAt: reset },
      { key: 'weekly_all:', remainingPct: 0, windowMinutes: 10080, resetsAt: reset + 48 * HOUR_MS },
      { key: 'weekly_scoped:opus', remainingPct: 88 },
    ],
    ...extra,
  }) as ProxyAccount

describe('Totem quota graph inputs', () => {
  it('preserves a historical weekly lockout when a post-reset usage check fails', async () => {
    const initial = now - 2 * HOUR_MS
    const weeklyReset = now - HOUR_MS
    let time = initial
    let failed = false
    const files = [{ name: 'a', provider: 'claude', auth_index: 'idx', status: 'active' }]
    const recorded: unknown[] = []
    const client = {
      configured: () => true, fingerprint: () => 'config', baseUrl: () => 'http://proxy.example.net', scrub: (s: string) => s,
      request: async (_method: string, path: string, options?: any) => {
        if (path === '/quota/history') { recorded.push({ t: time, ...options.json }); return {} }
        return { files }
      },
      upstream: async (_index: string, call: { url: string }) => {
        if (call.url.endsWith('/profile')) return { statusCode: 200, body: {} }
        if (failed) throw new Error('usage check unavailable')
        return { statusCode: 200, body: { limits: [
          { kind: 'session', percent: 20, resets_at: new Date(now + 3 * HOUR_MS).toISOString() },
          { kind: 'weekly_all', percent: 100, resets_at: new Date(weeklyReset).toISOString() },
        ] } }
      },
    }
    const source = createCliproxySource({ client, now: () => time })
    await source.read({ watched: true })
    time = now
    failed = true
    const { accounts } = await source.read({ watched: true })
    const history = normalizeHistory({ samples: recorded }, files, now).samples as ProxyHistorySample[]
    const weekly = poolInputsFor('claude', accounts, history, 'weekly')
    const five = poolInputsFor('claude', accounts, history, 'five-hour')
    const models = buildLinkedPoolModels(weekly, five, { now, burnWindowHours: 3, futureFactor: 1, recordedFromMs: initial, projectToMs: now + HOUR_MS })
    expect(models.fiveHour.recorded.find((p) => p.t === initial + HOUR_MS / 2)?.v).toBe(0)
    expect(models.fiveHour.recorded.find((p) => p.t === weeklyReset)?.v).toBe(80)
    expect(models.fiveHour.current).toBe(80)
  })
  it('maps the all-model weekly limit, keeps raw five-hour data and lets the linked model gate it', () => {
    const a = account()
    const history: ProxyHistorySample[] = [
      {
        t: now - HOUR_MS,
        accountId: a.id,
        provider: 'claude',
        source: 'passive',
        windows: {
          five_hour: { used: 10, resetAtMs: reset, windowMinutes: 300 },
          seven_day: { used: 100, resetAtMs: reset + 48 * HOUR_MS, windowMinutes: 10080 },
        },
      },
    ]
    const weekly = poolInputsFor('claude', [a], history, 'weekly')
    const five = poolInputsFor('claude', [a], history, 'five-hour')
    expect(weekly[0].remaining).toBe(0)
    expect(five[0].remaining).toBe(90)
    expect(five[0].size).toBe(5)
    const model = buildLinkedPoolModels(weekly, five, {
      now,
      burnWindowHours: 3,
      futureFactor: 1,
      recordedFromMs: now - HOUR_MS,
      projectToMs: now + HOUR_MS,
    }).fiveHour
    expect(model.current).toBe(0)
    expect(model.recorded.every((p) => p.v === 0)).toBe(true)
    expect(model.projected[0].v).toBe(0)
  })
  it("reads Claude's Fable cap live and from history, and gives Codex none", () => {
    const a = account({
      meters: [
        { key: 'weekly_all:', remainingPct: 33, windowMinutes: 10080, resetsAt: reset },
        { key: 'weekly_scoped:Fable', remainingPct: 28, windowMinutes: 10080, resetsAt: reset },
      ],
    })
    const history: ProxyHistorySample[] = [
      { t: now - HOUR_MS, accountId: a.id, provider: 'claude', source: 'passive', windows: { seven_day: { used: 60, resetAtMs: reset, windowMinutes: null }, seven_day_fable: { used: 70, resetAtMs: reset, windowMinutes: null } } },
      { t: now - 2 * HOUR_MS, accountId: a.id, provider: 'claude', source: 'passive', windows: { seven_day: { used: 59, resetAtMs: reset, windowMinutes: null } } },
    ]
    const [fable] = poolInputsFor('claude', [a], history, 'fable')
    expect(fable.remaining).toBe(28)
    expect(fable.resetAtMs).toBe(reset)
    expect(fable.samples).toEqual([{ t: now - HOUR_MS, remaining: 30, resetAtMs: reset }])
    expect(poolInputsFor('claude', [account()], [], 'fable')[0].remaining).toBeNull()
    const codex = account({ id: 'codex:proxy:b', backend: 'codex', meters: [{ key: 'weekly_scoped:Fable', remainingPct: 5 }] })
    expect(poolInputsFor('codex', [codex], [], 'fable')[0].remaining).toBeNull()
  })
  it('matches Codex primary and secondary by their actual duration', () => {
    const a = account({
      id: 'codex:proxy:b',
      backend: 'codex',
      meters: [
        { key: 'primary', remainingPct: 12, windowMinutes: 10080 },
        { key: 'secondary', remainingPct: 34, windowMinutes: 300 },
      ],
    })
    expect(poolInputsFor('codex', [a], [], 'weekly')[0].remaining).toBe(12)
    expect(poolInputsFor('codex', [a], [], 'five-hour')[0].remaining).toBe(34)
  })
  it('excludes disabled seats and local accounts, while including seats hidden from the floating panel', () => {
    const list = [account({ disabled: true }), account({ source: 'local' }), account({ hidden: true })]
    expect(poolInputsFor('claude', list, [], 'five-hour')).toHaveLength(1)
  })
  it('weights Claude plans by price, so Max 20x is 100% and a Max 5x seat 50%', () => {
    const big = account({ id: 'claude:proxy:big', plan: 'Max 20x', planSize: 20, meters: [{ key: 'session:', remainingPct: 100, windowMinutes: 300 }] })
    const team = account({ id: 'claude:proxy:team', plan: 'Team', planSize: 5, meters: [{ key: 'session:', remainingPct: 100, windowMinutes: 300 }] })
    const inputs = poolInputsFor('claude', [big, team], [], 'five-hour')
    expect(inputs.map((a) => a.size)).toEqual([10, 5])
    const model = buildPoolModel(inputs, { now, burnWindowHours: 3, futureFactor: 1, projectToMs: now + HOUR_MS })
    expect(model.capacity).toBe(150)
    expect(model.current).toBe(150)
  })
  it('scales each Codex graph to a 115% pool for Pro and Team', () => {
    const meters = [
      { key: 'primary', remainingPct: 100, windowMinutes: 300, resetsAt: reset },
      { key: 'secondary', remainingPct: 100, windowMinutes: 10080, resetsAt: reset + 48 * HOUR_MS },
    ]
    const accounts = [
      account({ id: 'codex:proxy:pro', backend: 'codex', plan: 'Pro', planSize: 1, meters }),
      account({ id: 'codex:proxy:team', backend: 'codex', plan: 'Team', planSize: 1, meters }),
    ]
    const models = buildLinkedPoolModels(
      poolInputsFor('codex', accounts, [], 'weekly'),
      poolInputsFor('codex', accounts, [], 'five-hour'),
      { now, burnWindowHours: 3, futureFactor: 1, projectToMs: now + HOUR_MS },
    )
    for (const model of [models.weekly, models.fiveHour, models.combined]) {
      expect(model.capacity).toBeCloseTo(115)
      expect(model.current).toBeCloseTo(115)
      expect(model.accounts.map((a) => a.share)).toEqual([100, 15])
    }
    const forecast = buildForecast({ accounts }, [], { now, tz: 'UTC' })
    expect(forecast.providers[0].capacityPoolPct).toBe(115)
    expect(forecast.providers[0].usableNowPoolPct).toBe(115)
    const plan = buildPlan({ accounts }, [], { now, tz: 'UTC', size: 'full', reservePct: 0 })
    expect(plan.best?.accountId).toBe(accounts[0].id)
    expect(plan.tooBig).toMatchObject([{ accountId: accounts[1].id }])
  })
  it('feeds Antigravity active history into the linked pool model with recorded curve and burn rate', () => {
    const agy = account({
      id: 'antigravity:proxy:agy.json',
      backend: 'antigravity',
      plan: null,
      planSize: 1,
      meters: [
        { key: 'five_hour', remainingPct: 60, windowMinutes: 300, resetsAt: reset },
        { key: 'seven_day', remainingPct: 88, windowMinutes: 10080, resetsAt: reset + 5 * 24 * HOUR_MS },
      ],
    })
    const history: ProxyHistorySample[] = [
      {
        t: now - 2 * HOUR_MS,
        accountId: agy.id,
        provider: 'antigravity',
        source: 'active',
        windows: {
          five_hour: { used: 10, resetAtMs: reset, windowMinutes: null },
          seven_day: { used: 8, resetAtMs: reset + 5 * 24 * HOUR_MS, windowMinutes: null },
        },
      },
      {
        t: now - HOUR_MS,
        accountId: agy.id,
        provider: 'antigravity',
        source: 'active',
        windows: {
          five_hour: { used: 25, resetAtMs: reset, windowMinutes: null },
          seven_day: { used: 10, resetAtMs: reset + 5 * 24 * HOUR_MS, windowMinutes: null },
        },
      },
    ]
    const weekly = poolInputsFor('antigravity', [agy], history, 'weekly')
    const five = poolInputsFor('antigravity', [agy], history, 'five-hour')
    const linked = buildLinkedPoolModels(weekly, five, {
      now,
      burnWindowHours: 3,
      futureFactor: 1,
      recordedFromMs: now - 2 * HOUR_MS,
      projectToMs: now + 6 * HOUR_MS,
    })
    expect(linked.fiveHour.current).toBe(60)
    expect(linked.fiveHour.recorded.length).toBeGreaterThan(2)
    expect(linked.fiveHour.recorded[0].v).toBe(90)
    expect(linked.fiveHour.burnPerHour).toBeGreaterThan(0)
    expect(linked.weekly.current).toBe(88)
    expect(linked.weekly.recorded[0].v).toBe(92)
  })

  describe('a plan with no 5-hour limit', () => {
    const week = { used: 40, resetAtMs: reset + 48 * HOUR_MS, windowMinutes: 10080 }
    const five = { used: 10, resetAtMs: reset, windowMinutes: 300 }
    const sample = (accountId: string, source: 'active' | 'passive', t: number, withFive: boolean, provider = 'claude'): ProxyHistorySample => ({
      t, accountId, provider, source, windows: withFive ? { five_hour: five, seven_day: week } : { seven_day: week },
    } as ProxyHistorySample)
    const big = account({ id: 'claude:proxy:big', plan: 'Max 20x', planSize: 20 })
    const small = account({ id: 'claude:proxy:small' })

    it('is read from the latest usage check, not from request headers', () => {
      expect(lacksFiveHourWindow('claude', [sample(big.id, 'active', now - HOUR_MS, false)])).toBe(true)
      expect(lacksFiveHourWindow('claude', [sample(big.id, 'active', now - 2 * HOUR_MS, true), sample(big.id, 'active', now - HOUR_MS, false)])).toBe(true)
      expect(lacksFiveHourWindow('claude', [sample(big.id, 'active', now - 2 * HOUR_MS, false), sample(big.id, 'active', now - HOUR_MS, true)])).toBe(false)
      expect(lacksFiveHourWindow('claude', [sample(big.id, 'passive', now - HOUR_MS, false)])).toBe(false)
      expect(lacksFiveHourWindow('claude', [])).toBe(false)
      expect(lacksFiveHourWindow('antigravity', [sample('antigravity:proxy:g', 'active', now - HOUR_MS, false, 'antigravity')])).toBe(false)
    })

    it('keeps a Codex 5-hour window when only headers omit it or the next check reports it again', () => {
      const weekly: ProxyHistorySample = {
        accountId: 'pro', provider: 'codex', source: 'active', t: now - HOUR_MS, windows: { primary: week },
      }
      const both = { ...weekly, t: now, windows: { primary: week, secondary: five } }
      const unknown = { ...weekly, windows: { primary: { ...week, windowMinutes: null } } }
      expect(lacksFiveHourWindow('codex', [weekly])).toBe(true)
      expect(lacksFiveHourWindow('codex', [unknown])).toBe(false)
      expect(lacksFiveHourWindow('codex', [{ ...weekly, source: 'passive' }])).toBe(false)
      expect(lacksFiveHourWindow('codex', [both, weekly])).toBe(false)
    })

    it('projects Codex weekly usage after a plan stops reporting its old 5-hour window', () => {
      const pro = account({
        id: 'pro', backend: 'codex', plan: 'Pro',
        meters: [{ key: 'primary', remainingPct: 53, windowMinutes: 10080, resetsAt: week.resetAtMs }],
      })
      const team = account({
        id: 'team', backend: 'codex', plan: 'Team',
        meters: [
          { key: 'primary', remainingPct: 100, windowMinutes: 300, resetsAt: reset },
          { key: 'secondary', remainingPct: 0, windowMinutes: 10080, resetsAt: week.resetAtMs },
        ],
      })
      const old: ProxyHistorySample = {
        accountId: pro.id, provider: 'codex', source: 'active', t: now - 48 * HOUR_MS,
        windows: { primary: five, secondary: week },
      }
      const samples = [old]
      for (let h = 0; h <= 3; h++) {
        const t = now - (3 - h) * HOUR_MS
        samples.push(
          { ...old, t, source: h === 0 ? 'active' : 'passive', windows: { primary: { ...week, used: 32 + 5 * h } } },
          { ...old, t, accountId: team.id, windows: { primary: { ...five, used: 0 }, secondary: { ...week, used: 100 } } },
        )
      }
      const [card] = providerPoolCards({
        accounts: [pro, team], samples, now,
        settings: { ...FORECAST_DEFAULTS, window: 'weekly' },
        range: { startMs: now - 72 * HOUR_MS, endMs: now + 24 * HOUR_MS },
      })
      expect(card.model.current).toBe(53)
      expect(card.model.burnPerHour).toBeCloseTo(5)
      expect(card.model.projected.find((p) => p.t === now + 2 * HOUR_MS)?.v).toBeCloseTo(43)
      expect(card.model.poolEmptyAtMs).not.toBeNull()
    })

    it('counts its weekly spending in the forecast pace', () => {
      const weekOnly = (t: number, used: number) => ({ t, accountId: big.id, provider: 'claude', source: 'active', windows: { seven_day: { used, resetAtMs: reset + 48 * HOUR_MS, windowMinutes: 10080 } } }) as ProxyHistorySample
      const idle = (t: number) => ({ t, accountId: small.id, provider: 'claude', source: 'active', windows: { five_hour: { used: 0, resetAtMs: null, windowMinutes: 300 }, seven_day: { used: 100, resetAtMs: reset + 72 * HOUR_MS, windowMinutes: 10080 } } }) as ProxyHistorySample
      const history = [0, 1, 2, 3].flatMap((h) => [weekOnly(now - (3 - h) * HOUR_MS, 10 + 5 * h), idle(now - (3 - h) * HOUR_MS)])
      const live = account({ id: big.id, plan: 'Max 20x', meters: [{ key: 'weekly_all:', remainingPct: 75, windowMinutes: 10080, resetsAt: reset + 48 * HOUR_MS }] })
      const capped = account({ id: small.id, meters: [{ key: 'session:', remainingPct: 100, windowMinutes: 300 }, { key: 'weekly_all:', remainingPct: 0, windowMinutes: 10080, resetsAt: reset + 72 * HOUR_MS }] })
      const linked = buildLinkedPoolModels(
        poolInputsFor('claude', [live, capped], history, 'weekly'),
        poolInputsFor('claude', [live, capped], history, 'five-hour'),
        { now, burnWindowHours: 3, futureFactor: 1, recordedFromMs: now - 4 * HOUR_MS, projectToMs: now + 4 * HOUR_MS },
      )
      // 5 points an hour of the Max 20x seat, which is 100% of this pool.
      expect(linked.weekly.burnPerHour).toBeCloseTo(5, 0)
      expect(linked.weekly.projected.find((p) => p.t === now + 2 * HOUR_MS)?.v).toBeCloseTo(65, 0)
    })

    it('leaves the account out of the 5-hour pool, where the Max 5x alone is then 100%, and keeps it in the weekly one', () => {
      const history = [
        sample(big.id, 'active', now - HOUR_MS, false),
        sample(big.id, 'passive', now - HOUR_MS / 2, true),
        sample(small.id, 'active', now - HOUR_MS, true),
      ]
      expect(poolInputsFor('claude', [big, small], history, 'weekly')).toHaveLength(2)
      const fiveInputs = poolInputsFor('claude', [big, small], history, 'five-hour')
      expect(fiveInputs).toHaveLength(1)
      const claude = buildLinkedPoolModels(
        poolInputsFor('claude', [big, small], history, 'weekly'), fiveInputs,
        { now, burnWindowHours: 3, futureFactor: 1, recordedFromMs: now - 6 * HOUR_MS, projectToMs: now + 6 * HOUR_MS },
      )
      expect(claude.fiveHour.capacity).toBe(100)
      expect(claude.weekly.capacity).toBe(150)
    })
  })
})
