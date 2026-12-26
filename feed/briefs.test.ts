import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { openFeedDatabase } from './db.ts'
import { createFeedService } from './service.ts'
import { topicSources } from './sources/rss.ts'
import { at, fakeFetch, TZ } from './testing.ts'

const config = { topics: ['trees', 'rivers', 'birds', 'music', 'pottery', 'history'].map((id, index) => ({
  id, label: id, icon: 'compass', discovery: index >= 4, feeds: { Magazine: 'https://example.org/' + id },
})) }
const sources = topicSources(config, async (url) => [1, 2, 3, 4].map((n) =>
  `<item><title>${url} &#8211; ${n}</title><link>${url}/${n}</link><description>Details ${n}</description>
  <img width="1" height="1" src="https://example.org/pixel.gif"/>
  <media:content medium="video" url="https://example.org/movie"><media:thumbnail url="https://example.org/photo.jpg?a=1&amp;b=2"/></media:content></item>`).join(''))

test('topics rotate across editions, including a separate discovery, and covers come only from dealt stories', async () => {
  const db = openFeedDatabase({ file: ':memory:' })
  const now = () => at('2026-12-10')
  const service = createFeedService({
    db, tz: TZ, now, sources, fetchImpl: fakeFetch(now) as any,
    fetchImage: async (url) => {
      assert.equal(url, 'https://example.org/photo.jpg?a=1&b=2')
      return { bytes: Buffer.from('photo'), ext: 'jpg' }
    },
  })
  service.updateSettings({ enabled: true })
  const first = (await service.openEdition()).editions[0].cards
  assert.deepEqual(first.map((c) => c.data.label), ['trees', 'rivers', 'birds', 'pottery'])
  assert.equal(first[3].data.discovery, true)
  assert.match(first[0].data.lines[0].title, /–/)
  assert.equal((await service.cover(first[0].id)).ext, 'jpg')
  await assert.rejects(service.cover('unknown'), { code: 'NO_COVER' })
  const next = (await service.refresh()).editions[1].cards
  assert.equal(next[0].data.label, 'music')
  assert.equal(next.at(-1).data.label, 'history')
  service.updateSettings({ enabled: false })
  await assert.rejects(service.cover(first[0].id), { code: 'FEED_OFF' })
  db.close()
})

test('automatic briefs prepare the free edition, batch outside the lock and fill only missing cards', async () => {
  const db = openFeedDatabase({ file: ':memory:' })
  let time = at('2026-12-10')
  const runs = []
  const service = createFeedService({
    db, tz: TZ, now: () => time, sources, autoSummary: true,
    curator: {
      enabled: () => false,
      run: async (prompt, opts) => new Promise<string>((resolve) => {
        const input = JSON.parse(prompt.split('\n').at(-1))
        runs.push({ ...opts, input, resolve })
      }),
    },
  })
  await service.ingestTick()
  assert.equal(runs.length, 0)
  service.updateSettings({ enabled: true })
  await service.ingestTick()
  const opened = await service.openEdition()
  const cards = opened.editions[0].cards
  assert.equal(opened.building, false)
  assert.equal(opened.summarizing, true)
  assert.ok(cards.every((card) => card.summarizing))
  assert.equal(opened.refreshes.used, 0)
  assert.equal(runs[0].web, false)
  assert.equal(runs[0].input.length, cards.length)
  assert.match(runs[0].input[0].stories[0].excerpt, /Details/)
  const refresh = await service.refresh()
  assert.ok(refresh.editions[1].cards.every((card) => card.summarizing))
  assert.equal(runs.length, 1)
  runs[0].resolve(JSON.stringify({ cards: [
    { id: cards[0].id, summary: 'One brief.' },
    { id: refresh.editions[1].cards[0].id, summary: 'Outside the batch.' },
  ] }))
  await setImmediate()
  assert.equal(service.state().editions[0].cards[0].summary, 'One brief.')
  assert.equal(service.state().editions[1].cards[0].summary, null)
  assert.equal(runs.length, 2)
  runs[1].resolve('bad reply')
  await setImmediate()
  await service.ingestTick()
  assert.equal(runs.length, 2)
  assert.equal(service.state().briefRetryAt, time + 10 * 60_000)
  time += 11 * 60_000
  await service.ingestTick()
  assert.ok(!runs[2].input.some((r) => r.id === cards[0].id))
  service.updateSettings({ enabled: false })
  runs[2].resolve(JSON.stringify({ cards: [{ id: cards[1].id, summary: 'Late.' }] }))
  await setImmediate()
  assert.equal(db.prepare('SELECT count(*) AS n FROM cards WHERE summary IS NOT NULL').get().n, 1)
  db.close()
})
