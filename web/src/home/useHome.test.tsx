import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HomeEvent, HomeSnapshot } from './types'

const pushToast = vi.fn()
vi.mock('../toast', () => ({ pushToast: (...args: unknown[]) => pushToast(...args) }))

let emit: (event: HomeEvent) => void = () => {}
const callHomeService = vi.fn()
vi.mock('./api', () => ({
  getHomeStatus: vi.fn(async () => ({ configured: true, connected: true, haVersion: '2026.10.4', error: null })),
  followHomeEvents: vi.fn((onEvent: (e: HomeEvent) => void) => { emit = onEvent; return { stop: () => {} } }),
  callHomeService: (...args: unknown[]) => callHomeService(...args),
}))

const { useHome } = await import('./useHome')
const { optimisticEntity, optimisticAutomation, confirmAutomation } = await import('./state')
const { callHomeService: call } = await import('./api')

const ok = { ok: true, detail: 'Connected' }
const lamp = { id: 'light.bedroom_lamp', domain: 'light', name: 'Bedroom lamp', areaId: 'bedroom', state: 'off', available: true, attrs: {} }
const auto = { id: '17', name: 'Evening', enabled: false, lastTriggered: null, ownedByTotem: false, entityId: 'automation.evening', editable: true }
const snapshot: HomeSnapshot = {
  areas: [{ id: 'bedroom', name: 'Bedroom' }],
  entities: [lamp],
  scenes: [], media: [], automations: [], nextAlarm: null,
  health: { ha: ok, satellite: ok, speaker: ok },
  generatedAt: '2026-11-26T00:00:00.000Z',
}

async function ready() {
  const hook = renderHook(() => useHome({ onAuthError: () => {} }))
  await waitFor(() => expect(hook.result.current.status?.configured).toBe(true))
  act(() => emit({ type: 'snapshot', data: snapshot }))
  return hook
}

const lampState = (h: { result: { current: ReturnType<typeof useHome> } }) => h.result.current.snapshot?.entities.find((e) => e.id === lamp.id)?.state

describe('an optimistic toggle', () => {
  beforeEach(() => { pushToast.mockReset(); callHomeService.mockReset() })

  it('shows at once and puts itself back when Home Assistant refuses', async () => {
    const hook = await ready()
    let settle!: (e: Error) => void
    callHomeService.mockReturnValue(new Promise((_, reject) => { settle = reject }))
    let done!: Promise<boolean>
    act(() => {
      done = hook.result.current.change((s) => optimisticEntity(s, lamp.id, { state: 'on' }),
        () => call({ domain: 'light', service: 'turn_on', target: { entity_id: lamp.id } }), "Couldn't turn Bedroom lamp on")
    })
    expect(lampState(hook)).toBe('on')
    await act(async () => { settle(new Error('Home Assistant refused')); await done })
    expect(lampState(hook)).toBe('off')
    expect(pushToast).toHaveBeenCalledWith("Couldn't turn Bedroom lamp on: Home Assistant refused", 'error')
  })

  it('leaves a live update that landed meanwhile alone', async () => {
    const hook = await ready()
    let settle!: (e: Error) => void
    callHomeService.mockReturnValue(new Promise((_, reject) => { settle = reject }))
    let done!: Promise<boolean>
    act(() => {
      done = hook.result.current.change((s) => optimisticEntity(s, lamp.id, { state: 'on' }),
        () => call({ domain: 'light', service: 'turn_on', target: { entity_id: lamp.id } }), 'failed')
    })
    // The wall switch turned it on for real while the call was out.
    act(() => emit({ type: 'entity', data: { entity: { ...lamp, state: 'on', attrs: { brightness: 255 } } } }))
    await act(async () => { settle(new Error('timeout')); await done })
    expect(lampState(hook)).toBe('on')
  })

  it('puts two quick failed toggles back to what HA last said, not the first guess', async () => {
    const hook = await ready()
    const settles: ((e: Error) => void)[] = []
    callHomeService.mockImplementation(() => new Promise((_, reject) => { settles.push(reject) }))
    const flip = (state: string) => hook.result.current.change((s) => optimisticEntity(s, lamp.id, { state }),
      () => call({ domain: 'light', service: 'turn_on', target: { entity_id: lamp.id } }), 'failed')
    let first!: Promise<boolean>, second!: Promise<boolean>
    act(() => { first = flip('on') })   // off → on (a guess)
    act(() => { second = flip('off') }) // on (the guess) → off
    await act(async () => { settles[0](new Error('no')); await first })
    expect(lampState(hook)).toBe('off') // the second still shows
    await act(async () => { settles[1](new Error('no')); await second })
    // Putting the second back to its own "before" would show the failed first guess, on.
    expect(lampState(hook)).toBe('off')
  })

  it('keeps the change and lays HA\'s answer over it when the call works', async () => {
    const hook = await ready()
    callHomeService.mockResolvedValue({ ok: true, domain: 'light', service: 'turn_on', changed: [{ ...lamp, state: 'on', attrs: { brightness: 128 } }] })
    await act(async () => {
      await hook.result.current.change((s) => optimisticEntity(s, lamp.id, { state: 'on' }),
        () => call({ domain: 'light', service: 'turn_on', target: { entity_id: lamp.id } }), 'failed')
    })
    expect(hook.result.current.snapshot?.entities[0]).toMatchObject({ state: 'on', attrs: { brightness: 128 } })
    expect(pushToast).not.toHaveBeenCalled()
  })

  it('counts an automation the call enabled as confirmed, before any live event says so', async () => {
    const hook = await ready()
    act(() => emit({ type: 'snapshot', data: { ...snapshot, automations: [auto] } }))
    const toggle = (enabled: boolean, run: () => Promise<unknown>) => hook.result.current.change(
      (s) => optimisticAutomation(s, auto.id, { enabled }), run, 'failed', (s, r) => confirmAutomation(s, auto.id, r))
    await act(async () => { await toggle(true, async () => ({ ok: true, id: auto.id, entityId: auto.entityId, enabled: true })) })
    // No SSE arrives. A later disable fails: it goes back to enabled, what the call confirmed.
    await act(async () => { await toggle(false, async () => { throw new Error('refused') }) })
    expect(hook.result.current.snapshot?.automations[0].enabled).toBe(true)
  })
})
