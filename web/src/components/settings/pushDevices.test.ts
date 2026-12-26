import { describe, expect, it } from 'vitest'
import { deviceRows, removable, removeQuestion, testWords, type PushDevice } from './pushDevices'

const NOW = new Date(2026, 11, 20, 12).getTime()
const device = (id: string, over: Partial<PushDevice> = {}): PushDevice => ({
  id, label: 'iPhone (app)', state: 'active', createdAt: new Date(2026, 11, 3, 9, 15).getTime(), lastDeliveredAt: null,
  lastError: null, name: 'iPhone 17', via: 'Totem app 1.2.0', dropped: false, ...over,
})
const titles = (list: PushDevice[]) => deviceRows(list, undefined, NOW).live.map((r) => r.title)

describe('device names', () => {
  it('uses the name alone while it is the only one', () => {
    expect(titles([device('a'), device('b', { name: 'Mac', via: 'Chrome' })]).sort()).toEqual(['Mac', 'iPhone 17'])
  })

  it('tells two alike apart by what differs first', () => {
    expect(titles([device('a', { name: 'Mac', via: 'Chrome' }), device('b', { name: 'Mac', via: 'Safari' })]).sort()).toEqual(['Mac, Chrome', 'Mac, Safari'])
    const days = titles([device('a'), device('b', { createdAt: new Date(2026, 10, 9, 9).getTime() })])
    expect(new Set(days).size).toBe(2)
    expect(days[0]).toMatch(/^iPhone 17, Totem app 1\.2\.0, added .*3/)
    const minutes = titles([device('a'), device('b', { createdAt: new Date(2026, 11, 3, 18, 40).getTime() })])
    expect(new Set(minutes).size).toBe(2)
    expect(new Set(titles([device('a'), device('b'), device('c')])).size).toBe(3)
  })

  it('leaves a live device its plain name and dates its dropped twin', () => {
    const { live, dropped } = deviceRows([device('a'), device('b', { state: 'expired', dropped: true, createdAt: 1 })], undefined, NOW)
    expect(live[0].title).toBe('iPhone 17')
    expect(dropped[0].title).toMatch(/^iPhone 17, .*added /)
  })

  it('puts this device first', () => {
    const { live } = deviceRows([device('a', { createdAt: NOW }), device('b')], (d) => d.id === 'b', NOW)
    expect(live.map((r) => [r.id, r.mine])).toEqual([['b', true], ['a', false]])
  })
})

describe('dropped devices', () => {
  it('are only the ones the push service said are gone', () => {
    const { live, dropped } = deviceRows([
      device('quiet', { lastDeliveredAt: 1 }),
      device('refused', { state: 'expired', dropped: false, lastError: 'http 400' }),
      device('gone', { state: 'expired', dropped: true, lastError: 'http 410' }),
    ], undefined, NOW)
    expect(dropped.map((r) => r.id)).toEqual(['gone'])
    expect(live.map((r) => r.id).sort()).toEqual(['quiet', 'refused'])
    expect(live.find((r) => r.id === 'refused')!.line).toContain('Refused by the push service (http 400)')
    expect(removable(dropped)).toEqual(['gone'])
  })

  it('from an older bridge are listed but cannot be cleared', () => {
    const { dropped } = deviceRows([device('gone', { state: 'expired', dropped: undefined, name: undefined, via: undefined })], undefined, NOW)
    expect(dropped[0].title).toBe('iPhone (app)')
    expect(removable(dropped)).toEqual([])
  })

  it('are counted in the question', () => {
    expect(removeQuestion(1).title).toBe('Remove 1 dropped device?')
    expect(removeQuestion(3).title).toBe('Remove 3 dropped devices?')
  })
})

it('a test names the device it did not reach as the list does', () => {
  const rows = deviceRows([device('a')], undefined, NOW).live
  const words = testWords({ ok: true, reason: null, delivered: 1, results: [{ id: 'a', label: 'iPhone (app)', ok: false, status: 410, gone: true, error: null }] }, rows, 'Focus modes')
  expect(words).toBe('Sent to 1 device. If nothing shows, check Focus modes. iPhone 17: no longer registered.')
})
