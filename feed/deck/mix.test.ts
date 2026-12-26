// Run with: node --test feed/deck/mix.test.ts
import test from 'node:test'
import assert from 'node:assert/strict'

import { DECK_SIZE, EDITION_MIX, ROUND_MIX, arrange } from './mix.ts'
import type { Counts } from './mix.ts'

const total = (c: Counts) => Object.values(c).reduce((a, b) => a + b, 0)
const cards = (spec: Record<string, number>) => Object.entries(spec).flatMap(([type, n]) => Array.from({ length: n }, (_, i) => ({ type, i })))

test('a day is twelve cards on every setting, and a balanced one has at most four stories', () => {
  for (const c of Object.values(EDITION_MIX)) assert.equal(total(c), DECK_SIZE)
  for (const c of Object.values(ROUND_MIX)) assert.equal(total(c), 10)
  assert.deepEqual(EDITION_MIX.balanced, { facts: 3, games: 3, onthisday: 1, you: 1, stories: 4 })
  for (const c of [EDITION_MIX.fun, EDITION_MIX.balanced]) assert.ok(c.facts + c.games + c.onthisday >= DECK_SIZE / 2, 'something to do on half of them')
  assert.ok(ROUND_MIX.balanced.games + ROUND_MIX.balanced.facts > ROUND_MIX.balanced.stories)
})

test('a deck opens with a fact and never shows two of a kind in a row', () => {
  for (const spec of [
    { read: 4, onthisday: 1, you: 1, quiz: 1, duel: 1, spot: 1, fact: 3 },
    { read: 2, roundup: 2, fact: 4, quiz: 2, guess: 2 },
    { read: 7, fact: 2, spot: 1, duel: 1, onthisday: 1 }, { post: 3, video: 2, read: 2, quiz: 2, fact: 2, onthisday: 1 },
  ]) {
    const deck = cards(spec)
    const out = arrange(deck)
    assert.equal(out[0].type, 'fact')
    assert.equal(out.length, deck.length)
    assert.deepEqual(new Set(out), new Set(deck), 'nothing dropped, nothing doubled')
    if (spec.read !== 7) for (let i = 1; i < out.length; i += 1) assert.notEqual(out[i].type, out[i - 1].type, out.map((c) => c.type).join(' '))
    assert.deepEqual(arrange(deck), out, 'the same cards, the same order')
  }
})

test('with no fact it still never opens with news when there is anything else', () => {
  assert.equal(arrange(cards({ read: 3, quiz: 1 }))[0].type, 'quiz')
  assert.equal(arrange(cards({ read: 3, onthisday: 1, quiz: 1 }))[0].type, 'onthisday')
  assert.equal(arrange(cards({ read: 2 }))[0].type, 'read')
  assert.deepEqual(arrange([]), [])
})
