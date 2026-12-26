// Run with: node --test feed/*.test.ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { MIGRATIONS, openFeedDatabase } from './db.ts'
import { feedDayKey, feedDayStart, nextReset } from './day.ts'
import { FeedError } from './service.ts'
import { CuratorUnavailable } from './curator-run.ts'
import { TZ, at, harness } from './testing.ts'

const code = (e: unknown) => (e instanceof FeedError ? e.code : String(e))
const cardCount = (h) => h.db.prepare('SELECT COUNT(*) AS n FROM cards').get().n

async function on(h) {
  h.service.updateSettings({ enabled: true })
  return h.service.openEdition()
}

test('a fresh install has the Feed off: no edition, no refresh, no fetch', async () => {
  const h = harness()
  assert.equal(h.service.state().enabled, false)
  await assert.rejects(h.service.openEdition(), (e) => code(e) === 'FEED_OFF')
  await assert.rejects(h.service.refresh(), (e) => code(e) === 'FEED_OFF')
  await assert.rejects(h.service.refresh({ prompt: 'AI news' }), (e) => code(e) === 'FEED_OFF')
  assert.equal(h.fetch.calls.length, 0)
  assert.equal(h.cur.runs.length, 0)
  assert.deepEqual(h.service.state().editions, [])
})

test('migrations run twice on the same file and keep its rows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'feed-db-'))
  try {
    const file = join(dir, 'feed.db')
    const first = openFeedDatabase({ file })
    first.prepare("INSERT INTO prompts (id, text, position, created_at) VALUES ('p1', 'AI news', 0, 1)").run()
    first.prepare("INSERT INTO refresh_allowance (effective_day, per_day) VALUES ('2026-12-12', 3)").run()
    first.close()
    const second = openFeedDatabase({ file })
    assert.deepEqual(second.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version), MIGRATIONS.map((m) => m.version))
    assert.equal(second.prepare('SELECT COUNT(*) AS n FROM prompts').get().n, 1)
    assert.equal(second.prepare("SELECT per_day FROM refresh_allowance WHERE effective_day = '2026-12-12'").get().per_day, 3)
    assert.equal(second.prepare('PRAGMA foreign_keys').get().foreign_keys, 1)
    assert.equal(second.prepare('PRAGMA journal_mode').get().journal_mode, 'wal')
    second.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the Feed day turns at 4:00 AM local, across both DST nights', () => {
  // Spring forward: 2026-03-08 02:00 EST → 03:00 EDT.
  assert.equal(feedDayKey(Date.UTC(2026, 2, 8, 7, 59), TZ), '2026-03-07') // 03:59 EDT
  assert.equal(feedDayKey(Date.UTC(2026, 2, 8, 8, 0), TZ), '2026-03-08') // 04:00 EDT
  // The day that began at 04:00 EST on the 7th ends at 04:00 EDT on the 8th: 23 hours.
  assert.equal(feedDayStart('2026-03-08', TZ) - feedDayStart('2026-03-07', TZ), 23 * 3_600_000)
  assert.equal(nextReset(Date.UTC(2026, 2, 8, 4, 0), TZ), Date.UTC(2026, 2, 8, 8, 0))
  // Fall back: 2026-11-01 02:00 EDT → 01:00 EST. The day before is 25 hours long.
  assert.equal(feedDayKey(Date.UTC(2026, 10, 1, 8, 59), TZ), '2026-10-31') // 03:59 EST
  assert.equal(feedDayKey(Date.UTC(2026, 10, 1, 9, 0), TZ), '2026-11-01') // 04:00 EST
  assert.equal(feedDayStart('2026-11-01', TZ) - feedDayStart('2026-10-31', TZ), 25 * 3_600_000)
  assert.equal(nextReset(Date.UTC(2026, 10, 1, 5, 30), TZ), Date.UTC(2026, 10, 1, 9, 0))
})

test('today\'s edition is free, about ten cards, and built once per day', async () => {
  const h = harness()
  const s = await on(h)
  assert.equal(s.editions.length, 1)
  const cards = s.editions[0].cards
  assert.ok(cards.length >= 8 && cards.length <= 10, `${cards.length} cards`)
  assert.ok(cards.some((c) => c.type === 'roundup'))
  assert.ok(cards.some((c) => c.type === 'video'))
  assert.ok(cards.some((c) => c.type === 'read'))
  assert.equal(s.refreshes.used, 0)
  assert.equal(s.refreshes.left, 5)
  await h.service.openEdition()
  await Promise.all([h.service.openEdition(), h.service.openEdition()])
  assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM editions').get().n, 1)
  assert.equal(h.cur.runs.length, 0, 'opening never runs the Curator')
})

test('refreshes count down and stop at 0: no route, no prompt, no Curator run makes more cards', async () => {
  const h = harness()
  await on(h)
  for (let i = 0; i < 5; i += 1) {
    h.fetch.next()
    h.advance(31 * 60_000)
    const s = await h.service.refresh()
    assert.equal(s.refreshes.left, 4 - i)
  }
  const before = cardCount(h)
  const fetches = h.fetch.calls.length
  await assert.rejects(h.service.refresh(), (e) => code(e) === 'NO_REFRESHES_LEFT' && (e as FeedError).status === 429)
  await assert.rejects(h.service.refresh({ prompt: 'AI news this week' }), (e) => code(e) === 'NO_REFRESHES_LEFT')
  await h.service.openEdition()
  assert.equal(cardCount(h), before)
  assert.equal(h.fetch.calls.length, fetches, 'refused before anything was fetched')
  assert.equal(h.cur.runs.length, 0, 'refused before the agent started')
  // The Curator's own run annotates; it never adds a free edition once one exists.
  h.cur.setReply(() => '{"cards":[]}')
  await h.service.curatorRun()
  assert.equal(cardCount(h), before)
  assert.equal(h.service.state().refreshes.left, 0)
})

test('an edition with nothing in it is not written, so a later open is still free', async () => {
  const h = harness()
  h.service.updateSettings({ enabled: true })
  h.fetch.setDown(true)
  const empty = await h.service.openEdition()
  assert.equal(empty.editions.length, 0)
  assert.equal(empty.refreshes.used, 0)
  // The sources come back; a failed source is tried again after two minutes, not thirty.
  h.fetch.setDown(false)
  h.advance(3 * 60_000)
  const state = await h.service.openEdition()
  assert.equal(state.editions.length, 1)
  assert.ok(state.editions[0].cards.length >= 8)
  assert.equal(state.refreshes.used, 0)
})

test('two taps on the last refresh take it once', async () => {
  const h = harness()
  h.service.updateSettings({ enabled: true, refreshesPerDay: 1 })
  // The change applies tomorrow; move there so today's allowance is 1.
  h.setNow(at('2026-12-12'))
  await h.service.openEdition()
  h.fetch.next()
  h.advance(31 * 60_000)
  const results = await Promise.allSettled([h.service.refresh(), h.service.refresh()])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(h.db.prepare("SELECT COUNT(*) AS n FROM refreshes WHERE day_key = '2026-12-12'").get().n, 1)
})

test('a refresh that finds nothing new gives the refresh back', async () => {
  const h = harness()
  h.service.updateSettings({ enabled: true, refreshesPerDay: 20 })
  h.setNow(at('2026-12-12'))
  await h.service.openEdition()
  // No new items arrive (the fake keeps answering the same entries): refresh until dry.
  let refused = null
  for (let i = 0; i < 20 && !refused; i += 1) {
    const left = h.service.state().refreshes.left
    try { await h.service.refresh() } catch (e) { refused = { e, left } }
  }
  assert.ok(refused, 'the candidates ran out')
  assert.equal(code(refused.e), 'NOTHING_NEW')
  assert.equal(h.service.state().refreshes.left, refused.left)
})

test('a change to refreshes per day applies from the next 4:00 AM, not today', async () => {
  const h = harness()
  await on(h)
  const s = h.service.updateSettings({ refreshesPerDay: 2 })
  assert.equal(s.refreshesPerDay, 5)
  assert.deepEqual(s.pending, { perDay: 2, from: '2026-12-12' })
  assert.equal(h.service.state().refreshes.left, 5)
  h.setNow(at('2026-12-12', 3, 59)) // still the 11th's Feed day
  assert.equal(h.service.state().refreshes.perDay, 5)
  h.setNow(at('2026-12-12', 4, 0))
  assert.equal(h.service.state().refreshes.perDay, 2)
  assert.equal(h.service.state().refreshes.left, 2)
  assert.equal(h.service.settings().pending, null)
  // A new day's edition, then refreshes counted against 2.
  await h.service.openEdition()
  assert.equal(h.service.state().editions.length, 1)
  // Changing it back today is again for tomorrow, and changing to today's value clears it.
  assert.deepEqual(h.service.updateSettings({ refreshesPerDay: 4 }).pending, { perDay: 4, from: '2026-12-13' })
  assert.equal(h.service.updateSettings({ refreshesPerDay: 2 }).pending, null)
  assert.throws(() => h.service.updateSettings({ refreshesPerDay: 99 }), (e) => code(e) === 'INVALID_SETTING')
})

test('ratings persist and change the next ranking', async () => {
  const h = harness()
  await on(h)
  const cards = h.service.state().editions[0].cards.filter((c) => c.source)
  const hn = cards.find((c) => c.source.id === 'hn-big')
  const ai = cards.find((c) => c.source.id === 'ai-models')
  assert.ok(hn && ai)
  const rank = () => h.service.candidates().map((i) => i.sourceId)
  const firstOf = (list, id) => list.indexOf(id)
  h.fetch.next()
  h.advance(31 * 60_000)
  await h.service.ingest()
  const before = rank()
  const hnFirst = firstOf(before, 'hn-big') < firstOf(before, 'ai-models')
  // Like whichever is behind, dislike the one ahead: the order must flip.
  const [up, down] = hnFirst ? [ai, hn] : [hn, ai]
  h.service.signal(up.id, 'like')
  h.service.signal(down.id, 'dislike')
  h.service.signal(down.id, 'less_topic')
  const after = rank()
  assert.ok(firstOf(after, up.source.id) < firstOf(after, down.source.id), `${up.source.id} should now rank above ${down.source.id}`)
  // Persisted and reported on the card.
  const state = h.service.state().editions[0].cards.find((c) => c.id === up.id)
  assert.equal(state.liked, true)
  assert.deepEqual(h.service.state().editions[0].cards.find((c) => c.id === down.id).chips, ['less_topic'])
  // Taking a like back takes its weight back.
  h.service.signal(up.id, 'unlike')
  assert.equal(h.service.cardState(up.id).liked, false)
  assert.equal(h.log.filter((e) => e.action === 'feed.rate').length, 4)
})

test('a re-rolled card is a weak "not today", never a dislike', async () => {
  const h = harness()
  await on(h)
  const touched = h.service.state().editions[0].cards[0]
  h.service.signal(touched.id, 'opened')
  h.fetch.next()
  h.advance(31 * 60_000)
  await h.service.refresh()
  const rerolled = h.db.prepare("SELECT card_id FROM signals WHERE kind = 'reroll'").all().map((r) => r.card_id)
  assert.ok(rerolled.length > 3)
  assert.ok(!rerolled.includes(touched.id))
  assert.equal(h.db.prepare("SELECT COUNT(*) AS n FROM signals WHERE kind = 'dislike'").get().n, 0)
})

test('with the Curator on, a refresh is curated; its notes land on the cards', async () => {
  const h = harness({ curatorOn: true })
  await on(h)
  h.fetch.next()
  h.advance(31 * 60_000)
  h.cur.setReply((prompt) => {
    const ids = [...prompt.matchAll(/"id":"([^"]+)"/g)].map((m) => m[1]).slice(0, 6)
    return `Here you go:\n{"cards":[${ids.map((id, k) => `{"id":"${id}","reason":"Reason ${k}","summary":"Summary ${k}.","topics":["space"]}`).join(',')},{"id":"not-a-candidate","reason":"x"}]}`
  })
  const s = await h.service.refresh()
  const refresh = s.editions[1]
  assert.equal(refresh.curated, true)
  const items = refresh.cards.filter((c) => c.type !== 'roundup')
  assert.equal(items.length, 6)
  assert.equal(items[0].reason, 'Reason 0')
  assert.equal(items[0].summary, 'Summary 0.')
  assert.equal(h.cur.runs[0].web, false)
})

test('the Curator\'s run notes an edition opened before it, in place, never a second one', async () => {
  const h = harness({ curatorOn: true })
  const opened = await on(h)
  const ids = opened.editions[0].cards.map((c) => c.id)
  h.cur.setReply((prompt, purpose) => {
    if (purpose === 'profile') return '{"profile":"x"}'
    const found = [...prompt.matchAll(/"id":"([^"]+)"/g)].map((m) => m[1])
    return JSON.stringify({ cards: found.map((id) => ({ id, reason: 'Because', summary: 'Two lines.' })) })
  })
  const out = await h.service.curatorRun()
  assert.equal(out.status, 'ok')
  const s = h.service.state()
  assert.equal(s.editions.length, 1)
  assert.deepEqual(s.editions[0].cards.map((c) => c.id), ids)
  assert.equal(s.editions[0].curated, true)
  assert.ok(s.editions[0].cards.filter((c) => c.type !== 'roundup').every((c) => c.reason === 'Because'))
})

test('a prompt costs one refresh, searches the web, and keeps only real links', async () => {
  const h = harness()
  await on(h)
  h.cur.setReply(() => JSON.stringify({ cards: [
    { type: 'read', title: 'AI this week', url: 'https://example.org/ai', source: 'example.org', summary: 'Three things.', reason: 'You asked', minutes: 4 },
    { type: 'read', title: 'Too long', url: 'https://example.org/long', minutes: 25 },
    { type: 'read', title: 'No link', url: 'javascript:alert(1)' },
    { type: 'video', title: 'A talk', url: 'https://www.youtube.com/watch?v=abcdefghijk', worthFrom: 252, source: 'YouTube' },
  ] }))
  const s = await h.service.refresh({ prompt: '  AI news this week ', save: true })
  const edition = s.editions[1]
  assert.equal(edition.kind, 'prompt')
  assert.equal(edition.prompt, 'AI news this week')
  assert.deepEqual(edition.cards.map((c) => c.title), ['AI this week', 'A talk'])
  assert.equal(edition.cards[1].data.worthFrom, 252)
  assert.equal(edition.cards[1].data.videoId, 'abcdefghijk')
  assert.equal(s.refreshes.left, 4)
  assert.deepEqual(s.prompts.map((p) => p.text), ['AI news this week'])
  assert.equal(h.cur.runs[0].web, true)
  // An answer with nothing usable gives the refresh back.
  h.cur.setReply(() => 'sorry, nothing')
  await assert.rejects(h.service.refresh({ prompt: 'gardening' }), (e) => code(e) === 'NOTHING_NEW')
  assert.equal(h.service.state().refreshes.left, 4)
})

test('the taste profile is the owner\'s to read and edit; the Curator rewrites it weekly', async () => {
  const h = harness({ curatorOn: true })
  await on(h)
  h.service.setProfile('You like space and compilers.')
  assert.equal(h.service.profile().text, 'You like space and compilers.')
  assert.equal(h.service.profile().by, 'owner')
  const cards = h.service.state().editions[0].cards
  for (const c of cards.slice(0, 3)) h.service.signal(c.id, 'like')
  h.cur.setReply((_p, purpose) => (purpose === 'profile' ? '{"profile":"You like space, compilers and pianos."}' : '{"cards":[]}'))
  await h.service.curatorRun()
  assert.equal(h.service.profile().by, 'curator')
  assert.equal(h.service.profile().text, 'You like space, compilers and pianos.')
  // Not again within the week.
  const runs = h.cur.runs.length
  h.setNow(at('2026-12-13'))
  await h.service.openEdition()
  await h.service.curatorRun()
  assert.equal(h.cur.runs.filter((r) => r.purpose === 'profile').length, 1)
  assert.ok(h.cur.runs.length > runs)
})

test('the reader opens reads only and caches the article', async () => {
  const h = harness()
  const s = await on(h)
  const read = s.editions[0].cards.find((c) => c.type === 'read')
  const video = s.editions[0].cards.find((c) => c.type === 'video')
  assert.equal((await h.service.reader(read.id)).blocks[0].text, 'Body')
  await assert.rejects(h.service.reader(video.id), (e) => code(e) === 'NO_READER')
})

test('the reader fetches nothing while the Feed is off (R2-F7)', async () => {
  const h = harness()
  const s = await on(h)
  const read = s.editions[0].cards.find((c) => c.type === 'read')
  h.service.updateSettings({ enabled: false })
  await assert.rejects(h.service.reader(read.id), (e) => code(e) === 'FEED_OFF')
  assert.equal(h.reads.length, 0, 'no page was fetched')
})

test('a Curator that cannot run leaves the morning\'s cards as they are and the run finishes (R2-F5)', async () => {
  const h = harness()
  const s = await on(h)
  for (const c of s.editions[0].cards.slice(0, 3)) h.service.signal(c.id, 'like')
  h.cur.setReply(() => { throw new CuratorUnavailable('The Feed\'s Curator needs a Claude account.') })
  const out = await h.service.curatorRun()
  assert.equal(out.status, 'ok')
  assert.match(out.output, /No notes on today's cards: .*Claude account/)
  assert.match(out.output, /taste profile rewrite failed/, 'the profile step still ran')
  assert.ok(h.log.some((e) => e.action === 'feed.curator'), 'audited')
  const after = h.service.state().editions
  assert.equal(after.length, 1)
  assert.deepEqual(after[0].cards.map((c) => c.id), s.editions[0].cards.map((c) => c.id))
  assert.equal(h.db.prepare('SELECT curated FROM editions').get().curated, 0)
})

for (const [what, meanwhile] of [
  ['the Feed is turned off', (h) => h.service.updateSettings({ enabled: false })],
  ['4:00 passes', (h) => h.setNow(at('2026-12-12', 4, 1))],
] as const) {
  test(`notes that come back after ${what} are not written (R2-F5)`, async () => {
    const h = harness()
    const s = await on(h)
    const ids = s.editions[0].cards.map((c) => c.id)
    h.cur.setReply(() => {
      meanwhile(h)
      return JSON.stringify({ cards: ids.map((id) => ({ id, reason: 'Because.', summary: 'Late notes.' })) })
    })
    const out = await h.service.curatorRun()
    assert.equal(out.status, 'ok')
    assert.match(out.output, /No notes written/)
    assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM cards WHERE reason = ?').get('Because.').n, 0)
    assert.equal(h.db.prepare('SELECT curated FROM editions').get().curated, 0)
  })
}

test('a build\'s answer is read after the build lets go, so it never says building (F1)', async () => {
  const h = harness()
  const opened = await on(h)
  assert.equal(opened.building, false)
  h.fetch.next()
  h.advance(31 * 60_000)
  assert.equal((await h.service.refresh()).building, false)
  h.cur.setReply(() => JSON.stringify({ cards: [{ type: 'read', title: 'Found', url: 'https://example.org/found', source: 'example.org' }] }))
  assert.equal((await h.service.refresh({ prompt: 'something' })).building, false)
})

test('no path makes cards once the refreshes are gone, even on a day that began with an empty edition (F3)', async () => {
  const h = harness()
  h.service.updateSettings({ enabled: true })
  // The morning's sources are down: the free edition writes nothing.
  h.fetch.setDown(true)
  assert.equal((await h.service.openEdition()).editions.length, 0)
  // He spends all five refreshes on prompts.
  h.cur.setReply((prompt) => JSON.stringify({ cards: [{ type: 'read', title: `Found ${prompt.length}`, url: `https://example.org/${Math.random()}`, source: 'example.org' }] }))
  for (let i = 0; i < 5; i += 1) await h.service.refresh({ prompt: `ask ${i}` })
  assert.equal(h.service.state().refreshes.left, 0)
  const before = cardCount(h)
  // The sources recover. A refresh, the free edition and the Curator's run all add nothing.
  h.fetch.setDown(false)
  h.advance(3 * 60_000)
  await assert.rejects(h.service.refresh(), (e) => code(e) === 'NO_REFRESHES_LEFT' && (e as FeedError).status === 429)
  const opened = await h.service.openEdition()
  assert.equal(opened.editions.length, 5)
  h.cur.enabledFlag = true
  await h.service.curatorRun()
  assert.equal(cardCount(h), before)
  assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM editions WHERE seq = 0').get().n, 0)
})

test('a refresh before any edition is a refresh, and at 0 a day refuses one (F3)', async () => {
  const h = harness()
  h.service.updateSettings({ enabled: true, refreshesPerDay: 0 })
  h.setNow(at('2026-12-12'))
  // At 0 a day, a refresh with no edition yet is refused, not turned into the free edition.
  await assert.rejects(h.service.refresh(), (e) => code(e) === 'NO_REFRESHES_LEFT' && (e as FeedError).status === 429)
  assert.equal(cardCount(h), 0)
  // The free edition is still the day's one edition.
  assert.equal((await h.service.openEdition()).editions.length, 1)
  // With refreshes: a refresh taken before the free edition counts, and then there is no free edition.
  const g = harness()
  g.service.updateSettings({ enabled: true })
  const first = await g.service.refresh()
  assert.equal(first.refreshes.used, 1)
  assert.equal(first.editions[0].kind, 'refresh')
  const after = await g.service.openEdition()
  assert.equal(after.editions.length, 1, 'no free edition after a refresh')
})

test('a full saved-prompt list is refused before a refresh is taken (F5)', async () => {
  const h = harness()
  await on(h)
  for (let i = 0; i < 12; i += 1) h.service.addPrompt(`saved ${i}`)
  h.cur.setReply(() => JSON.stringify({ cards: [{ type: 'read', title: 'Found', url: 'https://example.org/x', source: 'example.org' }] }))
  await assert.rejects(h.service.refresh({ prompt: 'one more', save: true }), (e) => code(e) === 'TOO_MANY_PROMPTS')
  assert.equal(h.service.state().refreshes.left, 5)
  assert.equal(h.cur.runs.length, 0, 'no agent ran')
  assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM refreshes').get().n, 0)
  // A prompt saved from the box is cut to a saved prompt's length.
  h.service.removePrompt(h.service.listPrompts()[0].id)
  await h.service.refresh({ prompt: 'x'.repeat(250), save: true })
  assert.ok(h.service.listPrompts().some((p) => p.text === 'x'.repeat(120)))
})

test('a clock set back across 4am never rewrites an allowance that already applied (F10)', async () => {
  const h = harness()
  await on(h)
  h.service.updateSettings({ refreshesPerDay: 2 })
  h.setNow(at('2026-12-12'))
  assert.equal(h.service.state().refreshes.perDay, 2)
  // The clock jumps back to the 11th; a change made now is still for the 13th.
  h.setNow(at('2026-12-11'))
  h.service.updateSettings({ refreshesPerDay: 7 })
  h.setNow(at('2026-12-12'))
  assert.equal(h.service.state().refreshes.perDay, 2, 'the 12th kept the allowance it began with')
  h.setNow(at('2026-12-13'))
  assert.equal(h.service.state().refreshes.perDay, 7)
})

test('a refresh that ends after 4am is not written under the day that ended; its refresh comes back (F11)', async () => {
  const h = harness()
  await on(h)
  h.setNow(at('2026-12-12', 3, 59) + 55_000) // 03:59:55, still the 11th
  h.cur.setReply(() => { h.setNow(at('2026-12-12', 4, 0) + 5_000); return JSON.stringify({ cards: [{ type: 'read', title: 'Late', url: 'https://example.org/late', source: 'example.org' }] }) })
  await assert.rejects(h.service.refresh({ prompt: 'late night' }), (e) => code(e) === 'NEW_DAY')
  assert.equal(h.db.prepare("SELECT COUNT(*) AS n FROM refreshes").get().n, 0, 'released')
  assert.equal(h.db.prepare("SELECT COUNT(*) AS n FROM editions WHERE kind = 'prompt'").get().n, 0)
})

test('refreshes per day takes a whole number only; a refunded refresh leaves no re-roll signals (F16)', async () => {
  const h = harness()
  await on(h)
  for (const v of ['', null, false, '3', 2.5, -1]) {
    assert.throws(() => h.service.updateSettings({ refreshesPerDay: v as any }), (e) => code(e) === 'INVALID_SETTING', String(v))
  }
  assert.equal(h.service.settings().pending, null)
  // The fake keeps answering the same entries, so refreshes eventually find nothing new.
  h.service.updateSettings({ refreshesPerDay: 20 })
  h.setNow(at('2026-12-12'))
  await h.service.openEdition()
  let refused = false
  for (let i = 0; i < 20 && !refused; i += 1) {
    const rerolls = h.db.prepare("SELECT COUNT(*) AS n FROM signals WHERE kind = 'reroll'").get().n
    try { await h.service.refresh() } catch (e) {
      assert.equal(code(e), 'NOTHING_NEW')
      assert.equal(h.db.prepare("SELECT COUNT(*) AS n FROM signals WHERE kind = 'reroll'").get().n, rerolls, 'no re-roll signals for a refunded refresh')
      refused = true
    }
  }
  assert.ok(refused)
})

test('notes written onto an opened edition keep the Curator\'s minutes, start time and topics (F18)', async () => {
  const h = harness({ curatorOn: true })
  const opened = await on(h)
  const video = opened.editions[0].cards.find((c) => c.type === 'video')
  const read = opened.editions[0].cards.find((c) => c.type === 'read')
  h.cur.setReply((prompt, purpose) => {
    if (purpose === 'profile') return '{"profile":"x"}'
    return JSON.stringify({ cards: [
      { id: video.id, reason: 'R', summary: 'S', worthFrom: 90, topics: ['talks'] },
      { id: read.id, reason: 'R', summary: 'S', minutes: 3 },
    ] })
  })
  await h.service.curatorRun()
  const cards = h.service.state().editions[0].cards
  assert.equal(cards.find((c) => c.id === video.id).data.worthFrom, 90)
  assert.equal(cards.find((c) => c.id === read.id).data.minutes, 3)
  const topics = JSON.parse(h.db.prepare('SELECT i.topics FROM cards c JOIN items i ON i.id = c.item_id WHERE c.id = ?').get(video.id).topics as string)
  assert.ok(topics.includes('talks'))
})
