// Run with: node --test feed/video.test.ts
import test from 'node:test'
import assert from 'node:assert/strict'

import { youtubeId } from './cards/video.ts'

test('a YouTube id is exactly 11 characters, never the start of a longer run (R2-N1)', () => {
  assert.equal(youtubeId('https://www.youtube.com/watch?v=abcdefghijk'), 'abcdefghijk')
  assert.equal(youtubeId('https://www.youtube.com/watch?feature=x&v=abcdefghijk&t=30'), 'abcdefghijk')
  assert.equal(youtubeId('https://youtu.be/abcdefghijk?si=1'), 'abcdefghijk')
  assert.equal(youtubeId('https://www.youtube.com/shorts/abcdefghijk'), 'abcdefghijk')
  assert.equal(youtubeId('https://www.youtube.com/watch?v=12345678901EXTRA'), null)
  assert.equal(youtubeId('https://youtu.be/abcdefghijkl'), null)
  assert.equal(youtubeId('https://www.youtube.com/watch?v=short'), null)
})
