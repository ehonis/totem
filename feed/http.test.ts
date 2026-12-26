// Run with: node --test feed/http.test.ts
// The adapter over a real HTTP server on a free port (no bridge): every route that
// could make cards refuses at 0, and a GET never builds.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'

import { createFeedHttpHandler } from './http.ts'
import { harness } from './testing.ts'
import { deckHarness } from './deck/testing.ts'

async function serve(service) {
  const handler = createFeedHttpHandler({ service })
  const server = createServer(async (req, res) => {
    if (!(await handler(req, res, new URL(req.url, 'http://x')))) { res.writeHead(404); res.end() }
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const { port } = server.address() as any
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: r.status, body: (await r.json()) as any }
  }
  return { call, base: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(r)) }
}

test('the routes: off by default, a free edition, refreshes to 0, then 429 on every card-making route', async () => {
  const h = harness()
  const api = await serve(h.service)
  try {
    assert.deepEqual((await api.call('GET', '/api/feed/status')).body, { enabled: false })
    assert.equal((await api.call('POST', '/api/feed/edition/open')).body.error.code, 'FEED_OFF')
    assert.equal((await api.call('PUT', '/api/feed/settings', { enabled: true, refreshesPerDay: 2 })).body.enabled, true)
    // GET reads only: no edition until the page opens one.
    const got = await api.call('GET', '/api/feed')
    assert.equal(got.status, 200)
    assert.deepEqual(got.body.editions, [])
    assert.equal(h.fetch.calls.length, 0)
    const opened = await api.call('POST', '/api/feed/edition/open')
    assert.equal(opened.body.editions.length, 1)
    // Today keeps 5; the 2 starts tomorrow. Spend all 5.
    for (let i = 0; i < 5; i += 1) {
      h.fetch.next()
      h.advance(31 * 60_000)
      assert.equal((await api.call('POST', '/api/feed/refresh')).status, 200)
    }
    const cards = h.db.prepare('SELECT COUNT(*) AS n FROM cards').get().n
    for (const [method, path, body] of [
      ['POST', '/api/feed/refresh', undefined],
      ['POST', '/api/feed/prompt', { text: 'AI news this week' }],
      ['POST', '/api/feed/edition/open', undefined],
    ] as const) {
      const r = await api.call(method, path, body)
      if (path === '/api/feed/edition/open') assert.equal(r.status, 200)
      else {
        assert.equal(r.status, 429, path)
        assert.equal(r.body.error.code, 'NO_REFRESHES_LEFT')
      }
    }
    assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM cards').get().n, cards)
    assert.equal(h.cur.runs.length, 0)
    const state = (await api.call('GET', '/api/feed')).body
    assert.equal(state.refreshes.left, 0)
    assert.deepEqual(state.pending, { perDay: 2, from: '2026-12-12' })
  } finally {
    await api.close()
  }
})

test('ratings, prompts and the profile round-trip through the routes', async () => {
  const h = harness()
  const api = await serve(h.service)
  try {
    await api.call('PUT', '/api/feed/settings', { enabled: true })
    const card = (await api.call('POST', '/api/feed/edition/open')).body.editions[0].cards[0]
    assert.equal((await api.call('POST', `/api/feed/cards/${card.id}/signal`, { kind: 'like' })).body.liked, true)
    assert.equal((await api.call('POST', `/api/feed/cards/${card.id}/signal`, { kind: 'shout' })).body.error.code, 'INVALID_SIGNAL')
    assert.equal((await api.call('POST', '/api/feed/signals', { signals: [{ cardId: card.id, kind: 'seen' }, { cardId: card.id, kind: 'dwell', value: 90 }] })).body.recorded, 2)
    assert.equal((await api.call('GET', '/api/feed')).body.stats.minutes, 2)
    const saved = (await api.call('POST', '/api/feed/prompts', { text: 'Dev tools' })).body.prompts
    assert.deepEqual(saved.map((p) => p.text), ['Dev tools'])
    assert.deepEqual((await api.call('DELETE', `/api/feed/prompts/${saved[0].id}`)).body.prompts, [])
    assert.equal((await api.call('PUT', '/api/feed/profile', { text: 'You like short reads.' })).body.text, 'You like short reads.')
    assert.equal((await api.call('GET', '/api/feed/nope')).status, 404)
  } finally {
    await api.close()
  }
})

test('the deck\'s routes: an answer once, a picture, the place, the kept shelf and the mix', async () => {
  const h = deckHarness({ day: '2026-12-25' })
  const api = await serve(h.service)
  try {
    assert.equal((await api.call('GET', '/api/feed/kept')).body.error.code, 'FEED_OFF')
    assert.equal((await api.call('PUT', '/api/feed/settings', { enabled: true, mix: 'fun' })).body.mix, 'fun')
    assert.equal((await api.call('PUT', '/api/feed/settings', { mix: 'loud' })).body.error.code, 'INVALID_SETTING')
    const cards = (await api.call('POST', '/api/feed/edition/open')).body.editions[0].cards
    const game = cards.find((c) => c.data.options)
    const bad = await api.call('POST', `/api/feed/cards/${game.id}/answer`, { choice: 77 })
    assert.equal(bad.status, 400)
    assert.equal(bad.body.error.code, 'INVALID_ANSWER')
    const one = await api.call('POST', `/api/feed/cards/${game.id}/answer`, { choice: 0 })
    assert.equal(one.status, 200)
    assert.equal(one.body.card.data.result.answer.choice, 0)
    assert.equal(one.body.deck.games.played, 1)
    const two = await api.call('POST', `/api/feed/cards/${game.id}/answer`, { choice: 1 })
    assert.deepEqual(two.body.card.data.result, one.body.card.data.result)
    assert.equal((await api.call('POST', '/api/feed/cards/nope/answer', { choice: 0 })).status, 404)
    const pictured = cards.find((c) => c.data.picture)
    const pic = await fetch(`${api.base}/api/feed/cards/${pictured.id}/picture`)
    assert.equal(pic.status, 200)
    assert.equal(pic.headers.get('content-type'), 'image/jpeg')
    assert.ok(!/wikimedia|File:/i.test(JSON.stringify([...pic.headers])), 'nothing in the headers names it')
    assert.equal((await api.call('GET', `/api/feed/cards/${cards.find((c) => c.type === 'read').id}/picture`)).status, 404)
    assert.equal((await api.call('PUT', '/api/feed/place', { cardId: cards[3].id })).body.place, cards[3].id)
    assert.equal((await api.call('PUT', '/api/feed/place', {})).status, 404)
    assert.equal((await api.call('PUT', '/api/feed/place', null)).status, 404)
    const fact = cards.find((c) => c.type === 'fact')
    await api.call('POST', `/api/feed/cards/${fact.id}/signal`, { kind: 'like' })
    assert.deepEqual((await api.call('GET', '/api/feed/kept')).body.cards.map((c) => c.id), [fact.id])
    assert.equal((await api.call('GET', '/api/feed/kept?q=zzzz')).body.total, 0)
  } finally {
    await api.close()
  }
})
