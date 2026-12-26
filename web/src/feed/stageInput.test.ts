// The stage's pure rules: where it opens, what one flick does, which keys are his to type with.
import { afterEach, describe, expect, it } from 'vitest'
import { END, WHEEL_START, answeredLine, cardName, deckTakes, markOf, mayFocus, opensAt, scoreLine, smallerThan, typeSize, wheelInside, wheelStep } from './stageInput'

const cards = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
const turn = (deltas: [number, number][]) => {
  let state = WHEEL_START
  let moved = 0
  for (const [delta, t] of deltas) { const r = wheelStep(state, delta, t); state = r.state; moved += r.step }
  return moved
}
const game = (result: any, more = {}) => ({ id: 'g', type: 'quiz', title: null, liked: false, data: { question: 'Which city?', options: ['Lima', 'Cairo'], result, ...more } }) as any

afterEach(() => { document.body.innerHTML = '' })

describe('where the deck opens', () => {
  it('opens at his place, at the start without one, and at the end once he has finished it', () => {
    expect([opensAt(cards, 'b', null), opensAt(cards, null, null), opensAt(cards, 'gone', null), opensAt([], null, null)]).toEqual(['b', 'a', 'a', null])
    expect(opensAt(cards, 'c', 'c')).toBe(END)
    // Another round put cards after the one he finished on.
    expect(opensAt([...cards, { id: 'd' }], 'c', 'c')).toBe('c')
  })
})

describe('the wheel', () => {
  it('moves one card for one notch, and two for two', () => {
    expect(turn([[120, 1000]])).toBe(1)
    expect(turn([[120, 1000], [120, 1400]])).toBe(2)
    expect(turn([[-120, 1000]])).toBe(-1)
  })
  it('moves one card for a whole trackpad flick, however long it runs on', () => {
    const flick: [number, number][] = Array.from({ length: 60 }, (_, i) => [Math.max(1, Math.round(60 * 0.93 ** i)), 1000 + i * 16])
    expect(turn(flick)).toBe(1)
    // A second flick while the first is dying away is a second card.
    expect(turn([...flick, [50, 1970], [60, 1986]])).toBe(2)
  })
  it('takes a mouse\'s notches at any size, the same number of cards for each', () => {
    const ticks = (size: number, gap: number, n: number) => turn(Array.from({ length: n }, (_, i) => [size, 1000 + i * gap]))
    // Slow ones, from a mouse that sends 4 px to one that sends 120.
    expect([4, 12, 30, 39, 80, 99, 100, 120].map((size) => ticks(size, 400, 10))).toEqual(Array(8).fill(10))
    // Ten in a second and a half keep moving it, whatever they measure.
    expect([12, 30, 80, 99, 100, 120].map((size) => ticks(size, 150, 10))).toEqual(Array(6).fill(4))
    expect(ticks(-80, 400, 3)).toBe(-3)
  })
  it('does nothing for a finger set down on a trackpad', () => { expect(turn([[1, 1000], [2, 1016], [2, 1024], [1, 1040]])).toBe(0) })
  it('moves one card for a free-spinning wheel or a slow drag that never pauses', () => {
    for (const size of [3, 15]) expect(turn(Array.from({ length: 125 }, (_, i) => [size, 1000 + i * 16]))).toBe(1)
  })
  it('spends a flick that scrolled a long card on that card, and the next one leaves it', () => {
    const flick = (at: number): [number, number][] => Array.from({ length: 60 }, (_, i) => [Math.max(1, Math.round(110 * 0.93 ** i)), at + i * 16])
    let state = WHEEL_START
    let moved = 0
    const roll = (deltas: [number, number][], inner: (t: number) => boolean) => { for (const [d, t] of deltas) { if (inner(t)) { state = wheelInside(d, t); continue } const r = wheelStep(state, d, t); state = r.state; moved += r.step } }
    roll(flick(1000), (t) => t < 1200)
    expect(moved).toBe(0)
    roll(flick(2600), () => false)
    expect(moved).toBe(1)
  })
})

describe('keys', () => {
  const key = (target: Element, init: KeyboardEventInit) => { let took: boolean | null = null; const on = (e: KeyboardEvent) => { took = deckTakes(e) }; document.addEventListener('keydown', on); target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init })); document.removeEventListener('keydown', on); return took }
  it('leaves typing, shortcuts, a held slider and a focused button alone', () => {
    document.body.innerHTML = '<input id="t"><input id="r" type="range"><button id="b">x</button><div id="d"></div>'
    const el = (id: string) => document.getElementById(id)!
    expect([key(el('d'), { key: '1' }), key(el('d'), { key: 'ArrowRight' }), key(el('b'), { key: 'ArrowRight' })]).toEqual([true, true, true])
    expect([key(el('t'), { key: '1' }), key(el('r'), { key: 'ArrowRight' }), key(el('b'), { key: ' ' }), key(el('d'), { key: '1', metaKey: true })]).toEqual([false, false, false, false])
  })
  it('stands down under a dialog or a menu', () => {
    document.body.innerHTML = '<div id="d"></div><div role="menu"></div>'
    expect(key(document.getElementById('d')!, { key: 'ArrowRight' })).toBe(false)
  })
  it('moves the focus only from the card or from nowhere, never out of a box he types in', () => {
    document.body.innerHTML = '<div id="home"><button id="in">x</button></div><input id="out">'
    const home = document.getElementById('home')
    const from = (id?: string) => { (document.activeElement as HTMLElement)?.blur(); if (id) document.getElementById(id)!.focus(); return mayFocus(home) }
    expect([from(), from('in'), from('out')]).toEqual([true, true, false])
    document.body.insertAdjacentHTML('beforeend', '<div role="dialog"></div>')
    expect(from()).toBe(false)
  })
})

describe('how a card reads', () => {
  it('says how a game went, and only once it has been played', () => {
    expect(cardName(game(null), 2, 12)).toBe('Card 3 of 12, Quiz, not played')
    expect(markOf(game(null))).toBeNull()
    const said = (r: any) => [markOf(game(r)), cardName(game(r), 0, 1).split(', ').at(-1)]
    expect([said({ right: true, points: 3 }), said({ right: false, points: 1 }), said({ right: false, points: 0 })]).toEqual([['right', 'answered right'], ['close', 'answered close'], ['wrong', 'answered wrong']])
  })
  it('puts the answer in its sentence on the end card, and nothing before there is one', () => {
    const result = { truth: { choice: 1 } }
    expect(answeredLine(game(null, { prompt: 'It is in _____.' }))).toBe('')
    expect([answeredLine(game(result, { prompt: 'It is in _____.' })), answeredLine(game(result, { prompt: 'It has an opera.' })), answeredLine(game(result))]).toEqual(['It is in Cairo.', 'Cairo: It has an opera.', 'Which city? Cairo'])
  })
  it('sets long words smaller, with a smallest', () => {
    expect([20, 100, 150, 300].map((n) => typeSize('x'.repeat(n)))).toEqual(['xl', 'l', 'm', 's'])
    expect([smallerThan('xl'), smallerThan('s'), smallerThan('xs')]).toEqual(['l', 'xs', null])
  })
  it('has no score before the first game, and says the run', () => {
    const deck = (played: number, now: number) => ({ games: { total: 5, played, right: played, points: 0 }, run: { now, best: now } })
    expect([scoreLine(null), scoreLine(deck(0, 0)), scoreLine(deck(1, 1)), scoreLine(deck(3, 3))]).toEqual([null, null, '1 of 1 right', '3 of 3 right · 3 in a row'])
  })
})
