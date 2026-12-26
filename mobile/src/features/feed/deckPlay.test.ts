// The phone's deck: what a scroll means, where the slider stands, and what VoiceOver hears.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { nudge } from '../../lib/feed/deck.ts'
import { DRAWER_EDGE } from '../../shell/drawerGesture.ts'
import { NOTCHES, TRACK_LEFT, TRACK_SLOP, askedAloud, cardName, createPager, isNear, notchOf, overDeck, pageAt, pageOf, revealTo, swipeSteps, valueAt } from './deckPlay.ts'

const here = dirname(fileURLToPath(import.meta.url))
const H = 700

test('a swipe is one card, named as it passes half way, and only once', () => {
  const p = createPager(0)
  assert.equal(p.scrolled(300, H, 13), null)
  assert.equal(p.scrolled(360, H, 13), 1)
  assert.equal(p.scrolled(500, H, 13), null)
  assert.equal(p.scrolled(700, H, 13), null)
  assert.equal(p.scrolled(340, H, 13), 0, 'he pulled it back')
})

test('the scroll Next makes is never read as cards he chose', () => {
  const p = createPager(2)
  assert.equal(p.go(3, false), true, 'the next card glides in')
  assert.equal(p.scrolled(2.1 * H, H, 13), null)
  assert.equal(p.scrolled(2.7 * H, H, 13), null)
  assert.equal(p.index, 3)
  assert.equal(p.go(9, false), false, 'a longer way is a jump: the cards between are not drawn')
  assert.equal(p.scrolled(3 * H, H, 13), null, 'the last frame of where it was')
  assert.equal(p.scrolled(9 * H, H, 13), null)
  assert.equal(p.scrolled(9.6 * H, H, 13), 10, 'and his own swipe counts again')
  assert.equal(p.go(10, false), null)
  assert.equal(p.go(11, true), false, 'with Reduce Motion nothing glides')
})

test('a finger on the deck takes over the page’s own scroll', () => {
  const p = createPager(0)
  p.go(1, false)
  p.scrolled(0.3 * H, H, 13)
  p.held()
  assert.equal(p.scrolled(0.2 * H, H, 13), 0)
})

test('nothing is a card before the pager knows its height, and the ends hold', () => {
  assert.equal(createPager(4).scrolled(0, 0, 13), null)
  assert.equal(pageAt(-80, H, 13), 0)
  assert.equal(pageAt(99 * H, H, 13), 12)
})

test('only the card on screen and its neighbours are drawn', () => {
  assert.deepEqual(Array.from({ length: 13 }, (_, i) => i).filter((i) => isNear(i, 5)), [4, 5, 6])
  assert.deepEqual(Array.from({ length: 13 }, (_, i) => i).filter((i) => isNear(i, 0)), [0, 1])
})

test('a drag on the guess’s track is never the drawer’s, and an upward swipe over it is the deck’s', () => {
  assert.ok(TRACK_LEFT > DRAWER_EDGE)
  assert.ok(TRACK_SLOP.x < TRACK_SLOP.y, 'sideways is claimed sooner than up or down gives it away')
  const guess = readFileSync(join(here, 'cards/GuessBody.tsx'), 'utf8')
  assert.match(guess, /activeOffsetX\(\[-TRACK_SLOP\.x, TRACK_SLOP\.x\]\)\.failOffsetY\(\[-TRACK_SLOP\.y, TRACK_SLOP\.y\]\)/)
  assert.match(readFileSync(join(here, '../../app/(app)/_layout.tsx'), 'utf8'), /swipeEdgeWidth: DRAWER_EDGE/)
})

test('the slider lands on its own grid and holds its ends', () => {
  assert.equal(valueAt(150, 300, 1500, 2000, 1), 1750)
  assert.equal(valueAt(151, 300, 0, 100, 5), 50)
  assert.equal(valueAt(-40, 300, 1500, 2000, 1), 1500)
  assert.equal(valueAt(999, 300, 1500, 2000, 1), 2000)
  assert.equal(valueAt(10, 0, 5, 9, 1), 5, 'before it is laid out')
  assert.equal(valueAt(33, 100, 0, 1, 0.1), 0.3)
  assert.equal(valueAt(100, 300, 0, 100, 1), nudge(33, 0, 0, 100, 1))
})

test('it ticks a set number of times end to end, however fine its grid', () => {
  const felt = new Set(Array.from({ length: 5001 }, (_, v) => notchOf(v, 0, 5000)))
  assert.equal(felt.size, NOTCHES + 1)
  assert.equal(swipeSteps(0, 5000, 1), 250)
  assert.equal(swipeSteps(0, 8, 1), 1)
})

const quiz = (result: unknown = null) => ({ type: 'quiz', title: 'Quiz', liked: false, data: { prompt: 'The opera _____ opened in 1709.', question: 'Which opera?', options: ['Alba', 'Brina'], result } }) as any

test('VoiceOver hears a gap until he has answered, and never the answer', () => {
  assert.equal(askedAloud(quiz()), 'The opera blank opened in 1709.')
  assert.equal(cardName(quiz(), 2, 12), 'Card 3 of 12, Quiz, not played')
  const played = quiz({ answer: { choice: 0 }, truth: { choice: 1 }, right: false, points: 0, why: 'Because.', at: 1 })
  assert.equal(askedAloud(played), 'The opera Brina opened in 1709.')
  assert.equal(cardName(played, 2, 12), 'Card 3 of 12, Quiz, answered wrong')
  assert.equal(askedAloud({ type: 'duel', title: 'This or that', data: { question: 'Which came first?' } } as any), 'Which came first?')
})

test('a card about him opens the app’s own page, and offers none the app has not got', () => {
  assert.deepEqual(pageOf('/productivity/habits'), { tab: 'productivity', app: 'habits' })
  assert.deepEqual(pageOf('/chat'), { tab: 'chat' })
  for (const path of ['/dev', '//evil.example', 'https://evil.example/chat', '/productivity/goals', '/constructor', '', null]) assert.equal(pageOf(path), null, String(path))
})

test('the words the desktop stage shares are the same here', () => {
  const web = readFileSync(join(here, '../../../../web/src/feed/stageInput.ts'), 'utf8')
  const app = readFileSync(join(here, 'deckPlay.ts'), 'utf8')
  const bodyOf = (source: string, name: string) => {
    const from = source.search(new RegExp(`^export (function|const) ${name}\\b`, 'm'))
    assert.ok(from >= 0, `${name} is missing`)
    return source.slice(from, source.indexOf('\n\n', from))
  }
  for (const name of ['END', 'opensAt', 'typeSize', 'markOf', 'cardName', 'scoreLine', 'answeredLine']) assert.equal(bodyOf(app, name).trim(), bodyOf(web, name).trim(), `${name} has drifted from web/src/feed/stageInput.ts`)
})

test('a result scrolls a card only as far as its first lines need, and never the picture away', () => {
  // On screen already: the card stays as he answered it.
  assert.equal(revealTo({ at: 0, box: 560, y: 400 }), null)
  assert.equal(revealTo({ at: 120, box: 440, y: 480 }), null, 'he had scrolled down to answer')
  // Below the edge: just into view, so the number and his answer above it stay.
  const to = revealTo({ at: 0, box: 440, y: 420 })!
  assert.ok(to > 0 && to < 60, `${to}`)
  assert.ok(420 < to + 440)
  assert.ok(revealTo({ at: 0, box: 440, y: 420, text: 3 })! > 2 * to, 'larger words need more room')
  // A card about its picture stops while the picture is still there, though the result is further down.
  assert.equal(revealTo({ at: 0, box: 440, y: 700, most: 27 }), 27)
  assert.equal(revealTo({ at: 0, box: 440, y: 700, most: 0 }), null, 'a picture at its least size stays whole')
  assert.equal(revealTo({ at: 40, box: 440, y: 700, most: 27 }), null, 'and is never scrolled back under his finger')
  assert.equal(revealTo({ at: 0, box: 0, y: 10 }), null, 'a card not measured yet')
})

test('an open drawer covers the deck as a sheet does: nothing under it is seen, no video plays on', () => {
  const none = { focused: true, drawer: false, sheet: false, slides: false, reader: false }
  assert.deepEqual(overDeck(none), { aside: false, covered: false })
  for (const over of ['drawer', 'sheet', 'slides'] as const) assert.deepEqual(overDeck({ ...none, [over]: true }), { aside: true, covered: true }, over)
  assert.deepEqual(overDeck({ ...none, reader: true }), { aside: false, covered: true }, 'reading a card is time on it')
  assert.deepEqual(overDeck({ ...none, focused: false }), { aside: false, covered: true })
})
