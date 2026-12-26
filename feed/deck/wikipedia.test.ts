// Run with: node --test feed/deck/wikipedia.test.ts
import test from 'node:test'
import assert from 'node:assert/strict'

import { savedDay, wikiPage } from './testing.ts'
import { dayUrl, hookSentence, pageOf, parseDay, sentences, summaryUrl, tidy } from './wikipedia.ts'

test('a saved day reads into events, hooks and articles', () => {
  const day = parseDay(savedDay('2026-12-25'))
  assert.equal(day.hooks.length, 9)
  assert.deepEqual(day.hooks[3], {
    text: 'A five-metre-high (16 ft) bridge was built in 2015 for use by Christmas Island red crabs during their annual migration.',
    title: 'Christmas Island red crab migration', url: 'https://en.wikipedia.org/wiki/Christmas_Island_red_crab_migration',
  })
  assert.ok(day.events.length >= 10)
  assert.ok(day.events.every((e) => Number.isInteger(e.year) && e.pages.length))
  assert.ok(!day.events.some((e) => /pictured|depicted/.test(e.text)), 'the feed\'s "(pictured)" is not part of the line')
})

test('anything of an unexpected shape is left out, never thrown on', () => {
  for (const bad of [null, undefined, 'x', [], {}, { onthisday: 'x', dyk: 4, mostread: { articles: null } }, { onthisday: [{ text: 5 }, { year: 'x', text: 'long enough to be a real line', pages: [{}] }] }]) {
    assert.deepEqual(parseDay(bad), { events: [], hooks: [], articles: [] })
  }
})

test('a page links only to Wikipedia, and its picture only from Commons', () => {
  const pic = (source: string) => ({ originalimage: { source, width: 3000, height: 2000 } })
  const commons = pageOf(wikiPage('X', 'y', 'z', pic('https://upload.wikimedia.org/wikipedia/commons/a/ab/Photo.jpg?utm=1')))
  assert.equal(commons.picture.page, 'https://commons.wikimedia.org/wiki/File:Photo.jpg')
  assert.ok(commons.picture.urls.every((u) => u.startsWith('https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/Photo.jpg/')))
  // A file kept on Wikipedia itself is usually not free to reuse; a drawing is no photo.
  for (const u of ['https://upload.wikimedia.org/wikipedia/en/a/ab/Poster.jpg', 'https://evil.example/wikipedia/commons/a/ab/Photo.jpg', 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Flag.svg']) {
    assert.equal(pageOf(wikiPage('X', 'y', 'z', pic(u))).picture, null, u)
  }
  assert.equal(pageOf({ ...wikiPage('X', 'y', 'z'), content_urls: { desktop: { page: 'https://evil.example/wiki/X' } } }), null)
  assert.equal(pageOf({ ...wikiPage('X', 'y', 'z'), type: 'disambiguation' }), null)
})

test('birth years are read only from a person\'s description', () => {
  assert.equal(pageOf(wikiPage('A', 'English computer scientist (born 1955)', '')).born, 1955)
  assert.equal(pageOf(wikiPage('B', 'German composer (1685–1750)', '')).born, 1685)
  assert.equal(pageOf(wikiPage('C', 'Film directed by a director (1950)', '')).born, null)
})

test('"Did you know" lines, sentences and tidying', () => {
  assert.equal(hookSentence('... that Santa parachuted (pictured) from an aeroplane?'), 'Santa parachuted from an aeroplane.')
  assert.equal(hookSentence('...'), '')
  assert.equal(tidy('The seal (seal pictured) , he said'), 'The seal, he said')
  assert.deepEqual(sentences('J. S. Bach wrote it. St. Mark\'s is in Venice, U.S. visitors say. "It is." So.'), ['J. S. Bach wrote it.', 'St. Mark\'s is in Venice, U.S. visitors say.', '"It is."', 'So.'])
  assert.equal(dayUrl('2026-12-25'), 'https://en.wikipedia.org/api/rest_v1/feed/featured/2026/12/25')
  assert.equal(summaryUrl('https://en.wikipedia.org/wiki/AC/DC'), 'https://en.wikipedia.org/api/rest_v1/page/summary/AC%2FDC')
})
