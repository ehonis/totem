// A video left part way plays on from there, from however far he swiped; one that ended starts over.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { VIDEO_REPORT, readReport, videoAt, videoStart } from './videoPlace.ts'

const video = (id: string, more = {}) => ({ id, data: { videoId: 'AAAAAAAAAAA', durationSec: 845, ...more } })
const start = (card: any) => Number(/[?&]start=(\d+)/.exec(videoStart(card)!)?.[1] ?? 0)

test('it plays on from where he left it, on a card drawn again from nothing', () => {
  assert.equal(start(video('a')), 0)
  videoAt(video('a'), 130.7, 845)
  assert.equal(start(video('a')), 130)
  assert.equal(start(video('b')), 0, 'and only that one')
})

test('one that ended starts over, from the part worth watching if it has one', () => {
  videoAt(video('c', { worthFrom: 60 }), 500, 845)
  assert.equal(start(video('c', { worthFrom: 60 })), 500)
  videoAt(video('c', { worthFrom: 60 }), 844.4, 845)
  assert.equal(start(video('c', { worthFrom: 60 })), 60)
})

test('an advert before it is not the video: its clock moves nothing', () => {
  videoAt(video('ad'), 300, 845)
  assert.equal(videoAt(video('ad'), 14.6, 15), false)
  assert.equal(start(video('ad')), 300)
})

test('past half is said once, with the card’s own length when the player has none', () => {
  assert.equal(videoAt(video('d'), 400, 0), false)
  assert.equal(videoAt(video('d'), 430, 0), true)
  assert.equal(videoAt(video('d'), 431, 0), false)
  assert.equal(videoAt(video('e', { durationSec: null }), 431, 0), false)
})

test('both players’ reports read the same, and anything else is nothing', () => {
  assert.deepEqual(readReport('{"at":12.5,"duration":845}'), { at: 12.5, duration: 845 })
  assert.deepEqual(readReport('{"event":"infoDelivery","info":{"currentTime":12.5,"duration":845}}'), { at: 12.5, duration: 845 })
  assert.deepEqual(readReport({ info: { currentTime: 3 } }), { at: 3, duration: 0 })
  for (const x of ['', 'not json', '{}', null, '{"at":"x"}', '{"at":0}', '{"at":null,"duration":4}']) assert.equal(readReport(x), null, String(x))
  assert.doesNotThrow(() => new Function(VIDEO_REPORT))
})

test('the card settles the address when he presses Play and stops when he leaves it', () => {
  const body = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'cards/VideoBody.tsx'), 'utf8')
  assert.match(body, /setPlaying\(videoStart\(card\)\)/)
  assert.match(body, /if \(!active \|\| covered\) setPlaying\(null\)/)
  assert.equal(body.match(/setPlaying\(/g)?.length, 2, 'nothing else may change the address of a video that is playing')
})
