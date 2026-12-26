// Run with: cd web && npx vitest run src/feed/deck.test.ts
import { describe, expect, it } from 'vitest'

import { CARD_INK, KIND_LOOKS, answered, closeness, dayText, deckLines, gapParts, isDeckType, isFact, isGame, isMix, learnedLabel, lookOf, nudge, offBy, resultLabel, runsOf, scoreAnswer, spotPoints, startAt, truthLabel, validAnswer, valueLabel, yearsAgo } from './deck'
import type { DeckState } from './types'

describe('the deck’s shared logic', () => {
  it('tells games, facts and stories apart', () => {
    expect(['quiz', 'guess', 'duel', 'spot'].every(isGame)).toBe(true)
    expect(['fact', 'onthisday'].every(isFact)).toBe(true)
    expect(isGame('fact')).toBe(false)
    expect([isDeckType('you'), isDeckType('read')]).toEqual([true, false])
    expect([isMix('fun'), isMix('loud'), isMix(null)]).toEqual([true, false, false])
  })

  it('scores a pick, a spot by how far in it was, and a guess by how close', () => {
    expect(scoreAnswer('quiz', { options: ['a', 'b', 'c'] }, { choice: 1 }, { choice: 1 })).toEqual({ right: true, points: 3 })
    expect(scoreAnswer('duel', { options: [] }, { choice: 1 }, { choice: 0 })).toEqual({ right: false, points: 0 })
    expect([0, 1, 2, 9].map((z) => spotPoints(z, 3))).toEqual([3, 2, 1, 1])
    expect(scoreAnswer('spot', { zoom: [5, 2.5, 1] }, { choice: 0 }, { choice: 0, zoom: 2 })).toEqual({ right: true, points: 1 })
    const guess = (value: number) => scoreAnswer('guess', { min: 0, max: 100 }, { value: 50 }, { value })
    expect([50, 45, 30, 0].map((v) => guess(v))).toEqual([{ right: true, points: 3 }, { right: true, points: 2 }, { right: false, points: 1 }, { right: false, points: 0 }])
    expect(closeness(5, 5, 5, 5)).toBe(1)
  })

  it('takes only an answer the card has', () => {
    const slider = { min: 10, max: 20 }
    expect(validAnswer('guess', slider, { value: 12 })).toEqual({ value: 12 })
    for (const raw of [null, {}, { value: 9 }, { value: 21 }, { value: '12' }, { value: Infinity }]) expect(validAnswer('guess', slider, raw)).toBeNull()
    expect(validAnswer('quiz', { options: ['a', 'b', 'c'] }, { choice: 2, extra: 1 })).toEqual({ choice: 2 })
    for (const raw of [{ choice: 3 }, { choice: -1 }, { choice: 1.5 }, 'x']) expect(validAnswer('quiz', { options: ['a', 'b', 'c'] }, raw)).toBeNull()
    // A zoom step it does not say is never worth the most.
    expect(validAnswer('spot', { options: ['a', 'b', 'c'], zoom: [5, 2.5, 1] }, { choice: 0 })).toEqual({ choice: 0, zoom: 2 })
  })

  it('counts runs, and words values and distances', () => {
    expect(runsOf([true, true, false, true])).toEqual({ now: 1, best: 2 })
    expect(runsOf([])).toEqual({ now: 0, best: 0 })
    expect([valueLabel(4478, 'm'), valueLabel(71, '%'), valueLabel(1902, 'year')]).toEqual(['4,478 m', '71%', '1902'])
    expect([offBy(1902, 1902, 'year'), offBy(1901, 1902, 'year'), offBy(1890, 1902, 'year'), offBy(4000, 4478, 'm')]).toEqual(['Spot on', 'Off by 1 year', 'Off by 12 years', 'Off by 478 m'])
  })

  it('says on the end card what he did, and nothing about what he did not', () => {
    const none: DeckState = { mix: 'balanced', place: null, games: { total: 3, played: 0, right: 0, points: 0 }, run: { now: 0, best: 0 }, learned: { today: 0, total: 0 }, kept: 0, next: null }
    expect(deckLines(none)).toEqual({ games: null, run: null, learned: null, next: null })
    expect(deckLines({ ...none, games: { total: 3, played: 2, right: 1, points: 3 }, run: { now: 1, best: 4 }, learned: { today: 1, total: 143 }, next: 'Tomorrow: a story from the 18th century' }))
      .toEqual({ games: '1 of 2 right today', run: 'Best run: 4 in a row', learned: '143 facts learned', next: 'Tomorrow: a story from the 18th century' })
  })

  it('names when he learned it, and opens where he stopped', () => {
    expect([learnedLabel('2026-12-17', '2026-12-24'), learnedLabel('2026-12-20', '2026-12-24'), learnedLabel('2026-12-24', '2026-12-24'), learnedLabel(null, '2026-12-24')])
      .toEqual(['You learned this last week', 'You learned this 4 days ago', null, null])
    const cards = [{ id: 'a' }, { id: 'b' }]
    expect([startAt(cards, 'b'), startAt(cards, 'gone'), startAt(cards, null)]).toEqual([1, 0, 0])
    expect(answered({ type: 'quiz', data: { result: null } } as any)).toBe(false)
    expect(answered({ type: 'quiz', data: { result: { right: true } } } as any)).toBe(true)
  })

  it('gives each kind its own colour, dark words readable on every one, and a story look to the rest', () => {
    const lum = (hex: string) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
    const kinds = ['fact', 'quiz', 'guess', 'duel', 'spot', 'onthisday', 'you']
    expect(new Set(kinds.map((k) => lookOf(k).color)).size).toBe(kinds.length)
    for (const k of Object.keys(KIND_LOOKS)) expect((lum(lookOf(k).color) + 0.05) / (lum(CARD_INK) + 0.05), k).toBeGreaterThan(7)
    expect(lookOf('a-type-from-later').label).toBeTruthy()
  })

  it('splits a sentence at its gap, and says a year once', () => {
    expect(gapParts('The opera _____ opened in 1709.')).toEqual(['The opera ', ' opened in 1709.'])
    expect(gapParts(null)).toEqual([''])
    expect([dayText('1968: Apollo 8 flew.', 1968), dayText('Apollo 8 flew.', 1968), dayText(null, null)]).toEqual(['Apollo 8 flew.', 'Apollo 8 flew.', ''])
    expect([yearsAgo(1968, '2026-12-24'), yearsAgo(2025, '2026-12-24'), yearsAgo(2026, '2026-12-24'), yearsAgo(null, '2026-12-24')]).toEqual(['58 years ago today', '1 year ago today', null, null])
  })

  it('names the answer only once there is a result', () => {
    const quiz = { type: 'quiz', data: { options: ['Lima', 'Cairo'], result: null } } as any
    expect(truthLabel(quiz)).toBeNull()
    expect(truthLabel({ ...quiz, data: { ...quiz.data, result: { truth: { choice: 1 } } } })).toBe('Cairo')
    expect(truthLabel({ type: 'duel', data: { options: [{ label: 'A' }, { label: 'B' }], result: { truth: { choice: 0 } } } } as any)).toBe('A')
    expect(truthLabel({ type: 'guess', data: { unit: 'm', result: { truth: { value: 4478 } } } } as any)).toBe('4,478 m')
    expect([resultLabel({ right: true, points: 3 }), resultLabel({ right: false, points: 1 }), resultLabel({ right: false, points: 0 })]).toEqual(['Right · 3 points', 'Close · 1 point', 'Not this time'])
  })

  it('moves a guess along its own grid and never past its ends', () => {
    expect([nudge(1965, 1, 1960, 2010, 1), nudge(1960, -1, 1960, 2010, 1), nudge(2009, 10, 1960, 2010, 1)]).toEqual([1966, 1960, 2010])
    expect(nudge(0.2, 1, 0, 1, 0.1)).toBe(0.3)
  })
})
