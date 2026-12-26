// Run with: node --test feed/extras/extras.test.ts
// The card extras: explain, collapse, save to memory, save as task. Behind fakes: no
// network, no agent (feed/testing.ts).
import test from 'node:test'
import assert from 'node:assert/strict'

import { openFeedDatabase } from '../db.ts'
import { createFeedService } from '../service.ts'
import { TZ, at, fakeCurator, fakeFetch } from '../testing.ts'
import { MEMORY_NOTE, createFeedExtras, offersFor } from './extras.ts'

function setup({ day = '2026-12-11', curator = true } = {}) {
  let now = at(day)
  const clock = () => now
  const db = openFeedDatabase({ file: ':memory:' })
  const cur = fakeCurator({ on: false })
  const notes: { path: string; markdown: string }[] = []
  const tasks: { title: string; description: string }[] = []
  const log: any[] = []
  let extras: ReturnType<typeof createFeedExtras>
  const service = createFeedService({
    db, tz: TZ, now: clock, fetchImpl: fakeFetch(clock) as any, curator: cur.curator,
    actionLog: { record: (e) => log.push(e) },
    readerFetch: async (url) => ({ title: 'T', site: 'example.com', url, blocks: [{ kind: 'p', text: 'The article body, long enough to collapse.' }], minutes: 4 }),
    cardExtras: (id) => extras.extrasOf(id),
  })
  extras = createFeedExtras({
    db, feed: service, tz: TZ, curator: curator ? cur.curator : null, now: clock,
    actionLog: { record: (e) => log.push(e) },
    writeNote: async (path, markdown) => { notes.push({ path, markdown }) },
    createTask: async (input) => { tasks.push(input); return `task-${tasks.length}` },
  })
  service.updateSettings({ enabled: true })
  return { db, service, extras, cur, notes, tasks, log, advance: (ms: number) => { now += ms } }
}

const cardsOf = (state) => state.editions.flatMap((e) => e.cards)
const firstOf = (state, type: string) => cardsOf(state).find((c) => c.type === type || c.data?.inner === type)

/** Today's allowance set to 0 straight in the store (a Settings change only applies tomorrow). */
function spendAll(t: ReturnType<typeof setup>) {
  const day = t.service.state().dayKey
  t.db.prepare('INSERT OR REPLACE INTO refresh_allowance (effective_day, per_day) VALUES (?, 0)').run(day)
  assert.equal(t.service.refreshState().left, 0)
}

test('Explain answers one paragraph, works at 0 refreshes, and makes no card', async () => {
  const t = setup()
  const state = await t.service.openEdition()
  const card = firstOf(state, 'read')
  spendAll(t)
  const before = { editions: t.db.prepare('SELECT COUNT(*) AS n FROM editions').get().n, cards: t.db.prepare('SELECT COUNT(*) AS n FROM cards').get().n, refreshes: t.db.prepare('SELECT COUNT(*) AS n FROM refreshes').get().n }
  t.cur.setReply((_p, purpose) => (purpose === 'explain' ? '{"explain":"It is a thing people care about because of reasons."}' : '{}'))
  const out = await t.extras.explain(card.id)
  assert.equal(out.explain, 'It is a thing people care about because of reasons.')
  assert.equal('cards' in out || 'editions' in out, false)
  assert.deepEqual({
    editions: t.db.prepare('SELECT COUNT(*) AS n FROM editions').get().n,
    cards: t.db.prepare('SELECT COUNT(*) AS n FROM cards').get().n,
    refreshes: t.db.prepare('SELECT COUNT(*) AS n FROM refreshes').get().n,
  }, before)
  assert.equal(t.service.refreshState().left, 0)
  // The answer rides on the card in the page's state.
  assert.equal(firstOf(t.service.state(), 'read').extras.explain, out.explain)
  // The run had no tools: the Curator's toolless purpose, never web.
  assert.equal(t.cur.runs.at(-1).web, false)
})

test('asking again reads the kept answer instead of another run', async () => {
  const t = setup()
  const card = firstOf(await t.service.openEdition(), 'read')
  t.cur.setReply(() => '{"explain":"Context."}')
  await t.extras.explain(card.id)
  await t.extras.explain(card.id)
  assert.equal(t.cur.runs.filter((r) => r.purpose === 'explain').length, 1)
})

test('two taps at once start one run', async () => {
  const t = setup()
  const card = firstOf(await t.service.openEdition(), 'read')
  t.cur.setReply(() => '{"explain":"Context."}')
  const [a, b] = await Promise.all([t.extras.explain(card.id), t.extras.explain(card.id)])
  assert.equal(a.explain, b.explain)
  assert.equal(t.cur.runs.filter((r) => r.purpose === 'explain').length, 1)
})

test('the collapse is offered on videos and long reads only, and returns three points', async () => {
  const t = setup()
  const state = await t.service.openEdition()
  const video = firstOf(state, 'video')
  assert.ok(video, 'the fixture edition has a video')
  assert.equal(video.extras.offers.collapse, true)
  t.cur.setReply(() => '{"points":["One.","Two.","Three.","Four."]}')
  const out = await t.extras.collapse(video.id)
  assert.deepEqual(out.points, ['One.', 'Two.', 'Three.'])

  // A short read (no length known) is not offered the collapse.
  const read = cardsOf(state).find((c) => c.type === 'read' && !c.data.minutes)
  assert.equal(read.extras.offers.collapse, false)
  await assert.rejects(t.extras.collapse(read.id), (e: any) => e.code === 'NOT_OFFERED')
  assert.equal(offersFor({ type: 'read', item_id: 'x', title: 'T', data: { minutes: 4 }, item_data: {}, minutes: null }).collapse, true)
  assert.equal(offersFor({ type: 'post', item_id: 'x', title: 'T', data: { text: 'x'.repeat(300) }, item_data: {}, minutes: null }).collapse, true)
  assert.equal(offersFor({ type: 'post', item_id: 'x', title: 'T', data: { text: 'short' }, item_data: {}, minutes: null }).collapse, false)
  assert.deepEqual(offersFor({ type: 'roundup', item_id: null, title: null, data: {}, item_data: {}, minutes: null }), { explain: false, collapse: false })
})

test('extras need the Feed on and a Claude account', async () => {
  const t = setup()
  const card = firstOf(await t.service.openEdition(), 'read')
  t.service.updateSettings({ enabled: false })
  await assert.rejects(t.extras.explain(card.id), (e: any) => e.code === 'FEED_OFF' && e.status === 409)
  await assert.rejects(t.extras.saveToMemory(card.id), (e: any) => e.code === 'FEED_OFF')

  const u = setup({ curator: false })
  const c2 = firstOf(await u.service.openEdition(), 'read')
  await assert.rejects(u.extras.explain(c2.id), (e: any) => e.code === 'NO_CURATOR' && e.status === 409)
})

test('memory and tasks are written only by the owner saving that card, once each', async () => {
  const t = setup()
  // Everything else the Feed does writes neither: an edition, a refresh, the Curator's run.
  const state = await t.service.openEdition()
  t.cur.setReply(() => '{"cards":[]}')
  await t.service.refresh().catch(() => {})
  await t.service.curatorRun()
  assert.equal(t.notes.length, 0)
  assert.equal(t.tasks.length, 0)

  const card = firstOf(state, 'read')
  const saved = await t.extras.saveToMemory(card.id, { actor: 'owner', auth: 'session' })
  await t.extras.saveToMemory(card.id)
  assert.equal(t.notes.length, 1)
  assert.equal(t.notes[0].path, MEMORY_NOTE)
  assert.match(t.notes[0].markdown, new RegExp(`## ${card.title.slice(0, 20)}`))
  assert.match(t.notes[0].markdown, /Saved from the Feed on 2026-12-11/)
  assert.equal(saved.saved.memory, true)
  assert.ok(t.log.some((e) => e.action === 'feed.save.memory'))

  const task = await t.extras.saveAsTask(card.id)
  const again = await t.extras.saveAsTask(card.id)
  assert.equal(t.tasks.length, 1)
  assert.equal(t.tasks[0].title, card.title)
  assert.match(t.tasks[0].description, /From the Feed/)
  assert.equal(task.taskId, 'task-1')
  assert.equal(again.taskId, 'task-1')
  assert.equal(firstOf(t.service.state(), 'read').extras.saved.task, true)
})

test('a roundup cannot be saved or explained', async () => {
  const t = setup()
  const roundup = firstOf(await t.service.openEdition(), 'roundup')
  assert.ok(roundup)
  await assert.rejects(t.extras.saveAsTask(roundup.id), (e: any) => e.code === 'NOT_OFFERED')
  await assert.rejects(t.extras.explain(roundup.id), (e: any) => e.code === 'NOT_OFFERED')
  assert.equal(t.tasks.length, 0)
})

test('an unreadable answer is an error, not an empty explanation', async () => {
  const t = setup()
  const card = firstOf(await t.service.openEdition(), 'read')
  t.cur.setReply(() => 'sorry, no')
  await assert.rejects(t.extras.explain(card.id), (e: any) => e.code === 'EXTRA_FAILED')
  assert.equal(t.extras.extrasOf(card.id).explain, null)
})

test('a wildcard drawn as a read opens in the reader, and its collapse reads the article', async () => {
  const t = setup()
  const state = await t.service.openEdition()
  const read = cardsOf(state).find((c) => c.type === 'read')
  // The same card as a wildcard wrapping a read, as withWildcard makes one.
  t.db.prepare("UPDATE cards SET type = 'wildcard', data = ? WHERE id = ?").run(JSON.stringify({ inner: 'read', label: 'Wildcard', minutes: 4 }), read.id)
  const doc = await t.service.reader(read.id)
  assert.equal(doc.blocks[0].text, 'The article body, long enough to collapse.')
  t.db.prepare("UPDATE items SET data = '{}' WHERE id = (SELECT item_id FROM cards WHERE id = ?)").run(read.id)
  let prompt = ''
  t.cur.setReply((p, purpose) => { if (purpose === 'collapse') prompt = p; return '{"points":["One.","Two.","Three."]}' })
  const out = await t.extras.collapse(read.id)
  assert.deepEqual(out.points, ['One.', 'Two.', 'Three.'])
  assert.match(prompt, /The article body, long enough to collapse\./)
  // A wildcard drawn as a post still has no reader.
  t.db.prepare("UPDATE cards SET data = ? WHERE id = ?").run(JSON.stringify({ inner: 'post' }), read.id)
  await assert.rejects(t.service.reader(read.id), (e: any) => e.code === 'NO_READER')
})

test('a saved card is stamped with the owner\'s day, not UTC\'s', async () => {
  const t = setup()
  const card = firstOf(await t.service.openEdition(), 'read')
  // 10:30 PM in New York on Dec 11 is already Dec 12 in UTC.
  t.advance(Date.parse('2026-12-12T03:30:00Z') - at('2026-12-11'))
  await t.extras.saveToMemory(card.id)
  assert.match(t.notes[0].markdown, /Saved from the Feed on 2026-12-11/)
})
