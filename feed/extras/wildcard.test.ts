// Run with: node --test feed/extras/wildcard.test.ts
import test from 'node:test'
import assert from 'node:assert/strict'

import { EDITION_SIZE } from '../curator.ts'
import { computeScores } from '../rank.ts'
import { harness } from '../testing.ts'
import { FEED_SOURCES } from '../sources.ts'
import { WILDCARD_MIN_CARDS, pickWildcard, withWildcard } from './wildcard.ts'

const item = (id: string, sourceId: string, topics: string[] = [], kind = 'read') => ({
  id, sourceId, externalId: id, kind, title: `Title ${id}`, summary: `About ${id}`, url: `https://example.com/${id}`,
  author: null, topics, minutes: null, data: {}, publishedAt: 0, fetchedAt: 0,
})
const draft = (i: ReturnType<typeof item>) => ({ type: i.kind, itemId: i.id, reason: null, summary: null, data: {} })
const none = computeScores([], 0)
// Only sources switched on reach an edition, so the rare item's source is one of them,
// reading nothing of its own (the test writes its item).
const withGarden = [...FEED_SOURCES, { id: 'rss-garden', label: 'Garden', kind: 'custom' as const, itemKind: 'read' as const, topics: ['gardening'], salience: 50, maxAgeDays: 3, credit: false, raw: null, read: async () => [] }]

test('the wildcard comes from a source and topic the edition does not have', () => {
  const chosen = [item('a', 'hn', ['tech']), item('b', 'theo', ['ai'])]
  const pool = [...chosen, item('c', 'hn', ['science']), item('d', 'rss-garden', ['ai']), item('e', 'rss-garden', ['gardening']), item('f', 'rss-art', ['art'])]
  assert.equal(pickWildcard(chosen, pool, none).id, 'e')
})

test('a candidate he has taught the ranking to dislike is never the wildcard', () => {
  const chosen = [item('a', 'hn', ['tech'])]
  const scores = { source: new Map([['rss-garden', -2]]), author: new Map(), topic: new Map() }
  const pool = [...chosen, item('e', 'rss-garden', ['gardening']), item('f', 'rss-art', ['art'])]
  assert.equal(pickWildcard(chosen, pool, scores).id, 'f')
  assert.equal(pickWildcard(chosen, [chosen[0], item('e', 'rss-garden', ['gardening'])], scores), null)
})

test('the least familiar wins: a learned score near zero over a liked source', () => {
  const chosen = [item('a', 'hn')]
  const scores = { source: new Map([['liked', 3]]), author: new Map(), topic: new Map() }
  assert.equal(pickWildcard(chosen, [item('b', 'liked'), item('c', 'unknown')], scores).id, 'c')
})

test('withWildcard swaps the last item card, keeps the size and leaves roundups', () => {
  const picked = ['a', 'b', 'c', 'd'].map((id, n) => item(id, ['hn', 'theo', 'ai', 'hn'][n], [['tech'], ['dev'], ['ai'], ['tech']][n]))
  const rare = item('z', 'rss-garden', ['gardening'])
  const drafts = [...picked.map(draft), { type: 'roundup', itemId: null, reason: null, summary: null, data: {} }]
  const out = withWildcard(drafts, [...picked, rare], none)
  assert.equal(out.length, drafts.length)
  assert.equal(out[3].type, 'wildcard')
  assert.equal(out[3].itemId, 'z')
  assert.equal(out[3].reason, null, 'its label says why; no reason line repeats it')
  assert.equal((out[3].data as any).inner, 'read')
  assert.equal((out[3].data as any).label, 'Wildcard')
  assert.equal(out[4].type, 'roundup')
  assert.deepEqual(out.slice(0, 3), drafts.slice(0, 3))
})

test('no wildcard in a small edition, or when nothing is off the usual path', () => {
  const few = ['a', 'b', 'c'].map((id) => item(id, `s-${id}`))
  assert.ok(few.length < WILDCARD_MIN_CARDS)
  const fewDrafts = few.map(draft)
  assert.equal(withWildcard(fewDrafts, [...few, item('z', 'rare')], none), fewDrafts)
  const four = ['a', 'b', 'c', 'd'].map((id) => item(id, 'hn'))
  const fourDrafts = four.map(draft)
  assert.equal(withWildcard(fourDrafts, [...four, item('e', 'hn')], none), fourDrafts)
})

test('an edition gets exactly one wildcard and stays its size', async () => {
  const h = harness({ sources: withGarden })
  h.service.updateSettings({ enabled: true })
  // A source the fixtures never use, a day old, so ranking puts it at the back.
  const old = h.clock() - 24 * 3_600_000
  h.db.prepare(`INSERT INTO items (id, source_id, external_id, kind, title, summary, url, author, topics, minutes, data, published_at, fetched_at)
    VALUES ('rare', 'rss-garden', 'r1', 'read', 'Why moss grows north', 'A short read on moss.', 'https://moss.example/a', NULL, '["gardening"]', NULL, '{}', ?, ?)`).run(old, old)
  const state = await h.service.openEdition()
  const cards = state.editions[0].cards
  const wild = cards.filter((c) => c.type === 'wildcard')
  assert.equal(wild.length, 1)
  assert.equal(wild[0].title, 'Why moss grows north')
  assert.equal(wild[0].data.inner, 'read')
  assert.ok(cards.length <= EDITION_SIZE)
})

test('the Curator\'s notes never give the wildcard a reason line', async () => {
  const h = harness({ curatorOn: true, sources: withGarden })
  h.service.updateSettings({ enabled: true })
  const old = h.clock() - 24 * 3_600_000
  h.db.prepare(`INSERT INTO items (id, source_id, external_id, kind, title, summary, url, author, topics, minutes, data, published_at, fetched_at)
    VALUES ('rare', 'rss-garden', 'r1', 'read', 'Why moss grows north', 'A short read on moss.', 'https://moss.example/a', NULL, '["gardening"]', NULL, '{}', ?, ?)`).run(old, old)
  await h.service.openEdition()
  h.cur.setReply((prompt, purpose) => {
    if (purpose === 'profile') return '{"profile":"x"}'
    const found = [...prompt.matchAll(/"id":"([^"]+)"/g)].map((m) => m[1])
    return JSON.stringify({ cards: found.map((id) => ({ id, reason: 'Because', summary: 'Two lines.' })) })
  })
  assert.equal((await h.service.curatorRun()).status, 'ok')
  const cards = h.service.state().editions[0].cards
  const wild = cards.find((c) => c.type === 'wildcard')
  assert.ok(wild, 'the edition has its wildcard')
  assert.equal(wild.reason, null)
  assert.equal(wild.summary, 'Two lines.')
  assert.ok(cards.some((c) => c.type !== 'wildcard' && c.reason === 'Because'))
})
