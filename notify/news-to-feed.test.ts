// Run with: node --test notify/news-to-feed.test.ts
//
// The notifications move (#471): with the Feed on, world news, good news, the
// creators and both Hacker News lists stop queueing as pushes and become Feed
// cards; releases (an update to act on), CI and quota pushes are untouched; with
// the Feed off every push goes out exactly as before. And the Feed's one push,
// "edition ready", is off by default.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DEFAULT_SOURCES, NEWS_TO_FEED_CATEGORIES, routeFeedFacts } from './feed.ts'
import { CATEGORIES } from './categories.ts'

const fact = (category, extra = {}) => ({ category, kind: `feed:${category}`, title: category, ...extra })
const scan = () => [
  fact('news.world'), fact('news.good'), fact('news.creator'), fact('news.model'), fact('news.big'),
  fact('news.release', { release: { sourceId: 't3-code', version: '1.2.3' } }),
  fact('news.timex'),
]

test('with the Feed off (or the decision off) every news fact is still pushed', () => {
  const facts = scan()
  const { push, moved } = routeFeedFacts(facts, { toFeed: false })
  assert.equal(push, facts)
  assert.deepEqual(moved, [])
  assert.equal(routeFeedFacts(facts).push.length, facts.length, 'off is the default')
})

test('with the Feed on, the world, good-news, Theo and HN pushes become cards; releases stay', () => {
  const { push, moved } = routeFeedFacts(scan(), { toFeed: true })
  assert.deepEqual(moved.map((f) => f.category).sort(), ['news.big', 'news.creator', 'news.good', 'news.model', 'news.world'])
  assert.deepEqual(push.map((f) => f.category), ['news.release', 'news.timex'])
  // A release is an update proposal to act on, whatever category it sits in.
  assert.deepEqual(routeFeedFacts([fact('news.model', { release: { sourceId: 'x' } })], { toFeed: true }).push.length, 1)
})

test('the moved categories are exactly the sources the Feed reads itself', () => {
  const ids = Object.fromEntries(DEFAULT_SOURCES.map((s) => [s.id, s.category]))
  assert.equal(ids.theo, 'news.creator')
  assert.equal(ids.world, 'news.world')
  assert.equal(ids.good, 'news.good')
  assert.equal(ids['hn-big'], 'news.big')
  assert.equal(ids['ai-models'], 'news.model')
  assert.equal(ids['t3-code'], 'news.release')
  for (const c of NEWS_TO_FEED_CATEGORIES) assert.ok(CATEGORIES[c], c)
  // Actionable categories never move.
  for (const c of ['news.release', 'ci.failed', 'usage.limit', 'job.failed', 'reminder.adhoc']) assert.equal(NEWS_TO_FEED_CATEGORIES.has(c), false, c)
})

test('the edition-ready push is its own category, off by default, held while away', () => {
  const def = CATEGORIES['feed.edition']
  assert.ok(def)
  assert.equal(def.defaultEnabled, false)
  assert.equal(def.away, 'hold')
  assert.equal(def.quietHours, 'defer')
})

test('the bridge queues only what routeFeedFacts leaves to push, and pushes the edition through the queue', async () => {
  const src = await readFile(join(import.meta.dirname, '..', 'bridge.ts'), 'utf8')
  const scanBody = src.slice(src.indexOf('async function runFeedScan'), src.indexOf('await writeFile(FEED_STATE_FILE'))
  assert.match(scanBody, /routeFeedFacts\(facts, \{ toFeed \}\)/)
  assert.match(scanBody, /for \(const fact of pushed\)/)
  assert.doesNotMatch(scanBody, /for \(const fact of facts\)/)
  // The edition push goes through the notification queue (and so notifier.deliver), gated on its switch.
  const ready = src.slice(src.indexOf('onEditionReady: ({ day, cards })'), src.indexOf('onEditionReady: ({ day, cards })') + 600)
  assert.match(ready, /if \(!feedSourcesConfig\.get\(\)\.editionPush\) return/)
  assert.match(ready, /notifyStore\.enqueue\(feedEditionPush\(/)
})

test('the edition-ready push built at 4am waits for the end of quiet hours (#476 F9)', async () => {
  const { feedEditionPush } = await import('./feed-edition.ts')
  const tz = 'America/New_York'
  const fourAm = Date.parse('2026-12-11T09:00:00Z') // 04:00 in New York
  const push = feedEditionPush({ day: '2026-12-11', cards: 9, now: fourAm, tz })
  assert.equal(new Date(push.deliverAt).toISOString(), '2026-12-11T12:00:00.000Z', '07:00 in New York')
  assert.equal(push.category, 'feed.edition')
  const noon = Date.parse('2026-12-11T17:00:00Z')
  assert.equal(feedEditionPush({ day: '2026-12-11', cards: 9, now: noon, tz }).deliverAt, noon, 'outside quiet hours it goes at once')
  const src = await readFile(new URL('../bridge.ts', import.meta.url), 'utf8')
  assert.match(src, /notifyStore\.enqueue\(feedEditionPush\(\{ day, cards, tz: MORNING_BRIEFING_TZ \}\)/)
})
