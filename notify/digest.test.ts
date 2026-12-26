// Run with: node --test notify/digest.test.ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createNotifyStore } from './store.ts'
import { createDigest, keepsFacts, parseCopy, factsForPrompt } from './digest.ts'

const TZ = 'America/New_York'
const NOW = Date.UTC(2026, 8, 15, 11, 15) // 07:15 in New York

const fact = (over) => ({
  kind: 'habit.streak-ending',
  category: 'habit.slipping',
  salience: 60,
  slot: 'morning',
  title: 'a fact',
  body: '',
  revalidate: { collector: 'habits', factKey: 'k' },
  ...over,
})

async function harness({ facts = [], writeCopy = null, settings = () => ({}), sentKeys = null } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'totem-digest-'))
  const store = createNotifyStore({
    queueFile: join(dir, 'q.json'),
    subscriptionsFile: join(dir, 's.json'),
    ledgerFile: join(dir, 'l.json'),
    feedbackFile: join(dir, 'f.jsonl'),
    now: () => NOW,
  })
  const digest = createDigest({
    collect: async () => ({ facts }),
    store,
    writeCopy,
    settings,
    sentKeys,
    // Short, so the timeout path is a fast test rather than a 90 second one.
    budgetMs: 50,
  })
  return { store, digest }
}

test('a quiet day is a skipped run, not a push that says nothing to report', async () => {
  const { digest, store } = await harness({ facts: [] })
  const result = await digest({ now: NOW, tz: TZ })
  assert.equal(result.status, 'skipped')
  assert.equal((await store.listQueue()).length, 0)
})

test('facts become queued entries at their own times', async () => {
  const { digest, store } = await harness({
    facts: [
      fact({ kind: 'birthday.today', category: 'person.birthday', salience: 100, title: 'Marion turns 65 today' }),
      fact({ slot: 'evening', title: 'streak ends tonight' }),
    ],
  })
  const result = await digest({ now: NOW, tz: TZ })
  assert.equal(result.status, 'ok')
  assert.equal(result.planned, 2)
  const queue = await store.listQueue()
  assert.deepEqual(queue.map((e) => e.title), ['Marion turns 65 today', 'streak ends tonight'])
  assert.ok(queue[1].deliverAt > queue[0].deliverAt)
})

test('the AI rewrites the wording and nothing else', async () => {
  const { digest, store } = await harness({
    facts: [fact({ title: 'Help the Business is 3 of 4', body: '2 days left' })],
    writeCopy: async () => [{ title: 'One more and Help the Business is done', body: '3 of 4, 2 days left.' }],
  })
  const result = await digest({ now: NOW, tz: TZ })
  assert.equal(result.voiced, 1)
  const [entry] = await store.listQueue()
  assert.equal(entry.title, 'One more and Help the Business is done')
})

test('one bad line falls back alone, and the good ones keep the better wording', async () => {
  const { digest, store } = await harness({
    facts: [
      fact({ title: 'Marion turns 65 today', slot: 'morning' }),
      fact({ title: 'Sleep has been under goal', body: '7 of the last 7 days below 85%', slot: 'evening' }),
    ],
    writeCopy: async () => [
      { title: 'A birthday today!', body: 'nice' },
      { title: 'Sleep has been under goal for a week', body: '7 of the last 7 days below 85%.' },
    ],
  })
  await digest({ now: NOW, tz: TZ })
  const queue = await store.listQueue()
  assert.equal(queue.find((e) => e.title.includes('Marion')).title, 'Marion turns 65 today')
  assert.equal(queue.find((e) => e.title.includes('Sleep')).title, 'Sleep has been under goal for a week')
})

test('an AI that times out or throws still ships the digest', async () => {
  for (const writeCopy of [
    async () => { throw new Error('provider logged out') },
    async () => new Promise(() => {}), // never resolves
  ]) {
    const { digest, store } = await harness({ facts: [fact({ title: 'Marion turns 65 today' })], writeCopy })
    const result = await digest({ now: NOW, tz: TZ })
    assert.equal(result.status, 'ok')
    assert.equal(result.output, '1 notification planned.')
    assert.equal(result.voiced, 0)
    assert.equal((await store.listQueue())[0].title, 'Marion turns 65 today')
  }
})

test('a reply with the wrong number of lines is rejected wholesale', async () => {
  const { digest, store } = await harness({
    facts: [fact({ title: 'one' }), fact({ title: 'two', slot: 'evening' })],
    writeCopy: async () => [{ title: 'only one line', body: '' }],
  })
  const result = await digest({ now: NOW, tz: TZ })
  assert.equal(result.output, '2 notifications planned.')
  assert.equal(result.voiced, 0)
  assert.deepEqual((await store.listQueue()).map((e) => e.title), ['one', 'two'])
})

test('the report says how many were planned and left out, whoever wrote the words', async () => {
  const { digest } = await harness({
    facts: [fact({ title: 'one' }), fact({ title: 'two', slot: 'evening' })],
    settings: () => ({ cap: 1 }),
    writeCopy: async (entries) => entries.map((e) => ({ title: `${e.title}, warmly`, body: '' })),
  })
  const result = await digest({ now: NOW, tz: TZ })
  assert.equal(result.output, '1 notification planned, 1 left out.')
  assert.equal(result.voiced, 1)
})

test('a cap of zero plans nothing and says why', async () => {
  const { digest } = await harness({ facts: [fact({})], settings: () => ({ cap: 0 }) })
  const result = await digest({ now: NOW, tz: TZ })
  assert.equal(result.status, 'skipped')
  assert.equal(result.output, 'Nothing planned. 1 update left out: over the daily limit of 0 (0 went out today).')
})

test('the limit is blamed only when what went out today used it up', async () => {
  // Five updates, a limit of four, nothing sent: one is over the limit, but quiet hours stopped the rest.
  const facts = Array.from({ length: 5 }, (_, i) => fact({ kind: `usage.${i}`, category: 'usage.idle', subject: `s${i}`, dedupeKey: `k${i}`, title: `Update ${i}` }))
  const quiet = () => ({ cap: 4, quietHours: { start: '00:00', end: '23:59' } })
  const run = async (over) => (await (await harness({ settings: quiet, ...over })).digest({ now: NOW, tz: TZ })).output
  assert.equal(await run({ facts }), 'Nothing planned. 5 updates left out: due in quiet hours.')
  assert.equal(await run({ facts: facts.slice(0, 2), sentKeys: () => ['k0'] }), 'Nothing planned. 2 updates left out: already sent, or due in quiet hours.')
  assert.equal(await run({ facts: facts.slice(0, 2), sentKeys: () => ['k0', 'k1'] }), 'Nothing planned. 2 updates left out: already sent.')
})

test('keepsFacts catches a lost number or name, and allows a genuine rewrite', () => {
  const entry = { title: 'Help the Business is 3 of 4', body: '2 days left' }
  assert.equal(keepsFacts(entry, 'One more and Help the Business is done — 3 of 4, 2 days left.'), true)
  assert.equal(keepsFacts(entry, 'Nearly there on Help the Business, 2 days left.'), false) // lost 3 and 4
  assert.equal(keepsFacts(entry, 'You are 3 of 4 with 2 days to go.'), false)               // lost the name
})

test('parseCopy survives a code fence, a preamble, and an array', () => {
  const expected = [{ title: 'a', body: 'b' }, { title: 'c', body: 'd' }]
  assert.deepEqual(parseCopy('```json\n{"title":"a","body":"b"}\n{"title":"c","body":"d"}\n```'), expected)
  assert.deepEqual(parseCopy('Here you go:\n{"title":"a","body":"b"}\n{"title":"c","body":"d"}'), expected)
  assert.deepEqual(parseCopy('[{"title":"a","body":"b"},{"title":"c","body":"d"}]'), expected)
  assert.deepEqual(parseCopy('1. {"title":"a","body":"b"}\n2. {"title":"c","body":"d"}'), expected)
  assert.deepEqual(parseCopy('total nonsense'), [])
})

test('the prompt numbers the facts so line N maps to entry N', () => {
  assert.equal(
    factsForPrompt([{ title: 'first', body: 'x' }, { title: 'second', body: '' }]),
    '1. first — x\n2. second',
  )
})

test('the cap is a budget for the day, not for each run', async () => {
  // The evening digest planning four more on top of the four the morning already
  // delivered is how a notification budget quietly becomes twice what was asked.
  const { digest, store } = await harness({
    facts: [
      fact({ subject: 'a', title: 'first', slot: 'morning' }),
      fact({ subject: 'b', title: 'second', slot: 'evening' }),
    ],
    settings: () => ({ cap: 2 }),
  })
  await digest({ now: NOW, tz: TZ })

  // The morning's first entry goes out.
  const { claimed } = await store.claimDue({ at: NOW })
  await store.finish(claimed[0].id, { outcome: 'delivered' })

  // The evening run sees one already spent and plans only one more.
  const evening = await digest({ now: NOW, tz: TZ, source: 'evening-digest' })
  assert.equal(evening.planned, 1)
  const queue = await store.listQueue()
  assert.equal(queue.filter((e) => e.state === 'pending').length, 1)
  assert.equal(queue.filter((e) => e.state === 'delivered').length, 1)
})

test('a day already at its cap plans nothing and says why', async () => {
  const facts = [fact({ subject: 'a', title: 'first' })]
  const { digest, store } = await harness({ facts, settings: () => ({ cap: 1 }) })
  await digest({ now: NOW, tz: TZ })
  facts[0] = fact({ subject: 'b', title: 'second' })
  const { claimed } = await store.claimDue({ at: NOW })
  await store.finish(claimed[0].id, { outcome: 'delivered' })

  const second = await digest({ now: NOW, tz: TZ, source: 'evening-digest' })
  assert.equal(second.status, 'skipped')
  assert.match(second.output, /1 update left out: over the daily limit of 1 \(1 went out today\)\.$/)
})

test('a later run replaces what an earlier one left undelivered', async () => {
  const { digest, store } = await harness({ facts: [fact({ subject: 'a', title: 'still true', slot: 'evening' })] })
  await digest({ now: NOW, tz: TZ })
  const evening = await digest({ now: NOW, tz: TZ, source: 'evening-digest' })
  assert.equal(evening.superseded, 1)
  const queue = await store.listQueue()
  assert.equal(queue.length, 1)
  assert.equal(queue[0].source, 'evening-digest')
})

test('an ad-hoc reminder is never superseded by a digest', async () => {
  const { digest, store } = await harness({ facts: [fact({ subject: 'a', title: 'planned' })] })
  await store.enqueue({ category: 'reminder.adhoc', title: 'Call the dentist', deliverAt: NOW + 3600_000 })
  await digest({ now: NOW, tz: TZ })
  await digest({ now: NOW, tz: TZ, source: 'evening-digest' })
  assert.ok((await store.listQueue()).some((e) => e.title === 'Call the dentist'))
})

test('a fact already delivered today is not re-planned by the evening run', async () => {
  const { digest, store } = await harness({
    facts: [fact({ subject: 'sleep', title: 'Sleep under goal', slot: 'evening' })],
  })
  await digest({ now: NOW, tz: TZ })
  // At its own slot, not hours past it: beyond the catch-up grace an entry is
  // recorded as missed rather than delivered.
  const [queued] = await store.listQueue()
  const { claimed } = await store.claimDue({ at: queued.deliverAt })
  await store.finish(claimed[0].id, { outcome: 'delivered' })

  const evening = await digest({ now: NOW, tz: TZ, source: 'evening-digest' })
  assert.equal(evening.status, 'skipped')
  assert.equal((await store.listQueue({ state: 'pending' })).length, 0)
})

test('a fact the dedupe gate already sent is not planned, so it costs no slot of the cap', async () => {
  const asked = []
  const { digest, store } = await harness({
    facts: [
      fact({ kind: 'usage.spent', category: 'usage.blocked', subject: 'cursor:spent', dedupeKey: 'usage:cursor:spent:2026-10-03T14', title: 'Quota spent' }),
      fact({ kind: 'metric.off-goal', category: 'goal.slipping', subject: 'g1', title: 'nearly there' }),
    ],
    sentKeys: async (at) => { asked.push(at); return new Set(['usage:cursor:spent:2026-10-03T14']) },
  })
  const result = await digest({ now: NOW, tz: TZ })
  assert.equal(result.planned, 1)
  assert.deepEqual((await store.listQueue()).map((e) => e.title), ['nearly there'])
  // The fact's own key, not "this subject, today", is what is matched, and the
  // log is read once per run rather than once per fact.
  assert.deepEqual(asked, [NOW])
})

test('a fact with its own key is queued under it, with how long it stays said', async () => {
  const until = NOW + 5 * 86_400_000
  const { digest, store } = await harness({
    facts: [fact({ kind: 'usage.spent', category: 'usage.blocked', subject: 'cursor:spent', dedupeKey: 'usage:cursor:spent:w1', dedupeUntil: until, title: 'Quota spent' })],
  })
  await digest({ now: NOW, tz: TZ })
  const [entry] = await store.listQueue()
  assert.equal(entry.dedupeKey, 'usage:cursor:spent:w1')
  assert.equal(entry.dedupeUntil, until)
})
