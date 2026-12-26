import { describe, expect, it } from 'vitest'
import { NO_EXTRAS, drawnType, extrasOf, saveItems, showsExtras } from './model'

describe('card extras', () => {
  it('draws a wildcard as the card it wraps', () => {
    expect(drawnType({ type: 'wildcard', data: { inner: 'read' } })).toBe('read')
    expect(drawnType({ type: 'wildcard', data: {} })).toBe('wildcard')
    expect(drawnType({ type: 'video', data: {} })).toBe('video')
  })
  it('offers nothing on a card a bridge sent without extras', () => {
    expect(extrasOf({})).toBe(NO_EXTRAS)
    expect(showsExtras(NO_EXTRAS)).toBe(false)
    expect(showsExtras({ ...NO_EXTRAS, offers: { explain: true, collapse: false } })).toBe(true)
  })
  it('saves only from a card made from an item, and says once it is done', () => {
    expect(saveItems({ type: 'roundup' })).toEqual([])
    // Bundles of items, like a roundup: the bridge refuses both saves on them (#476 r5 F18).
    expect(saveItems({ type: 'trending' })).toEqual([])
    expect(saveItems({ type: 'digest' })).toEqual([])
    const items = saveItems({ type: 'read', extras: { ...NO_EXTRAS, saved: { memory: true, task: false } } })
    expect(items.map((i) => [i.kind, i.done])).toEqual([['memory', true], ['task', false]])
  })
})
