// The Feed's page against a pretend bridge: his place, answers, a new day, and what a
// phone losing its network in the middle does to each (deckSession.ts).
import test, { beforeEach, afterEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { AWAY_MS, PLACE_MS, createDeckSession } from './deckSession.ts'
import type { FeedState } from '../../lib/feed/types.ts'

const HOUR = 3_600_000
const NOON = Date.UTC(2026, 5, 10, 16)
class Refused extends Error {}
class SignedOut extends Error {}
const lost = () => Promise.reject(new Error('Network request failed'))

const cardOf = (id: string) => ({
  id, type: id.startsWith('q') ? 'quiz' : id.startsWith('f') ? 'fact' : 'read', title: id, summary: null, reason: null, url: null, author: null, source: null, publishedAt: null,
  data: {}, liked: false, disliked: false, chips: [], opened: false,
}) as any

/** A bridge with a deck: what it holds is `held`, and every call can be made to fail or to wait. */
function bridge(ids = ['f1', 'q1', 'f2', 'r1', 'q2']) {
  const deck = { mix: 'balanced', place: null as string | null, games: { total: 2, played: 0, right: 0, points: 0 }, run: { now: 0, best: 0 }, learned: { today: 0, total: 0 }, kept: 0, next: null }
  const held = {
    enabled: true, dayKey: '2026-06-10', nextEditionAt: NOON + 16 * HOUR, refreshes: { perDay: 5, used: 0, left: 5, nextReset: 0 }, pending: null,
    editions: [{ id: 'e1', kind: 'edition', prompt: null, curated: false, createdAt: 1, cards: ids.map(cardOf) }], prompts: [], stats: { cards: 0, liked: 0, minutes: 0 }, building: false, deck,
  } as unknown as FeedState & { deck: typeof deck }
  const copy = () => structuredClone(held) as FeedState
  const calls: [string, ...unknown[]][] = []
  const find = (id: string) => held.editions.flatMap((e) => e.cards).find((c) => c.id === id)!
  const does = {
    getFeed: async () => copy(),
    openEdition: async () => { held.editions = [{ id: 'e2', kind: 'edition', prompt: null, curated: false, createdAt: 2, cards: ['f8', 'q8', 'f9'].map(cardOf) }]; return copy() },
    refreshFeed: async () => { held.editions.push({ id: 'e3', kind: 'refresh', prompt: null, curated: false, createdAt: 3, cards: ['q7', 'f7'].map(cardOf) }); held.refreshes.left -= 1; return copy() },
    askFeed: async () => copy(),
    sendSignal: async (id: string, kind: string) => {
      const c = find(id)
      if (/like$/.test(kind)) c.liked = kind === 'like'
      return { id, liked: c.liked, disliked: c.disliked, chips: c.chips, opened: c.opened }
    },
    sendSignals: async () => ({}),
    answerCard: async (id: string, answer: any) => {
      const c = find(id)
      c.data = { ...c.data, result: c.data.result ?? { answer, right: answer.choice === 1, points: answer.choice === 1 ? 3 : 0, truth: { choice: 1 }, why: 'Because.', at: 1 } }
      deck.games.played += 1
      return structuredClone({ card: c, deck }) as any
    },
    savePlace: async (id: string) => { deck.place = id; return { place: id } },
    rateTaste: async () => ({ data: {} }),
  }
  const api = Object.fromEntries(Object.keys(does).map((k) => [k, (...a: unknown[]) => { calls.push([k, ...structuredClone(a)]); return (does as any)[k](...a) }])) as any
  return { held, deck, does: does as any, api, calls, count: (name: string) => calls.filter((c) => c[0] === name).length }
}
function open(b: ReturnType<typeof bridge>, finished: string | null = null) {
  const said: string[] = []
  let last = finished
  const session = createDeckSession({
    api: b.api, why: (e) => (e instanceof SignedOut ? 'signed-out' : e instanceof Refused ? 'refused' : 'lost'), textOf: (e) => (e as Error).message, say: (m) => { said.push(m) },
    done: { get: () => last, set: (id) => { last = id } },
  })
  const on = () => { const v = session.get(); return v.cards[v.index]?.id ?? (v.cards.length ? 'end' : null) }
  return { session, said, on, finished: () => last }
}
const settle = async () => { for (let i = 0; i < 12; i += 1) await new Promise((r) => setImmediate(r)) }
const pass = async (ms: number) => { mock.timers.tick(ms); await settle() }
/** The phone in a pocket: timers stand still and the clock does not. */
const pocket = async (session: any, ms: number) => { session.show(false); await settle(); mock.timers.setTime(Date.now() + ms); session.show(true); await settle() }

beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: NOON }))
afterEach(() => mock.timers.reset())

test('it opens where he stopped, on whichever device, and says so until he moves', async () => {
  const b = bridge()
  b.deck.place = 'f2'
  const p = open(b)
  p.session.show(true); await settle()
  assert.equal(p.on(), 'f2')
  assert.equal(p.session.get().resumed, true)
  p.session.goTo(3)
  assert.equal(p.session.get().resumed, false)
  await pass(PLACE_MS)
  assert.equal(b.deck.place, 'r1')
})

test('his place is sent once he settles, not for each card he passes', async () => {
  const b = bridge(), p = open(b)
  p.session.show(true); await settle()
  p.session.goTo(1); await pass(200); p.session.goTo(2); await pass(200); p.session.goTo(3); await pass(PLACE_MS)
  assert.deepEqual(b.calls.filter((c) => c[0] === 'savePlace'), [['savePlace', 'r1']])
})

test('a place that never arrived is sent again, and never drags him back', async () => {
  const b = bridge(), p = open(b)
  p.session.show(true); await settle()
  p.session.goTo(1); await pass(PLACE_MS)
  assert.equal(b.deck.place, 'q1')
  const save = b.does.savePlace
  b.does.savePlace = lost
  p.session.goTo(3); await pass(PLACE_MS)
  await pocket(p.session, AWAY_MS + 1)
  assert.equal(p.on(), 'r1', 'the bridge still says q1, and he stays where he was')
  b.does.savePlace = save
  await pass(60_000)
  assert.equal(b.deck.place, 'r1')
})

test('a place that arrived but whose answer was lost is not another device moving him', async () => {
  const b = bridge(), p = open(b)
  p.session.show(true); await settle()
  b.does.savePlace = async (id: string) => { b.deck.place = id; throw new Error('timed out') }
  p.session.goTo(1); await pass(PLACE_MS)
  b.does.savePlace = lost
  p.session.goTo(3); await pass(PLACE_MS)
  await pocket(p.session, AWAY_MS + 1)
  assert.equal(p.on(), 'r1')
})

test('back after playing on at the desk: its card and its answers, unless he moves first', async () => {
  const b = bridge(), p = open(b)
  p.session.show(true); await settle()
  b.deck.place = 'r1'
  await b.does.answerCard('q1', { choice: 0 })
  await pocket(p.session, AWAY_MS + 1)
  assert.equal(p.on(), 'r1')
  assert.equal(p.session.get().resumed, true)
  assert.equal(p.session.get().cards[1].data.result.right, false)

  // This time the answer is slow, and he has swiped on by the time it comes.
  b.deck.place = 'f1'
  let answer = () => {}
  const read = b.does.getFeed
  b.does.getFeed = async () => { const s = await read(); await new Promise<void>((r) => { answer = r }); return s }
  p.session.show(false); await settle(); mock.timers.setTime(Date.now() + AWAY_MS + 1); p.session.show(true); await settle()
  b.does.getFeed = read
  p.session.goTo(4); answer(); await settle()
  assert.equal(p.on(), 'q2')
})

test('back within a moment asks nothing', async () => {
  const b = bridge(), p = open(b)
  p.session.show(true); await settle()
  const reads = b.count('getFeed')
  await pocket(p.session, 5000)
  assert.equal(b.count('getFeed'), reads)
})

test('back after 4:00 a new deck is dealt, from its first card, and never an empty page', async () => {
  const b = bridge(), p = open(b)
  p.session.show(true); await settle()
  p.session.goTo(3); await pass(PLACE_MS)
  p.session.show(false); await settle()
  Object.assign(b.held, { dayKey: '2026-06-11', nextEditionAt: NOON + 40 * HOUR, editions: [] }); b.deck.place = null
  mock.timers.setTime(NOON + 20 * HOUR)
  // The phone has just woken: the first read finds no network.
  const read = b.does.getFeed
  b.does.getFeed = lost
  const blank: string[] = []
  p.session.subscribe(() => { const v = p.session.get(); if (!v.cards.length && v.busy !== 'open') blank.push(JSON.stringify(v.busy)) })
  p.session.show(true); await settle()
  assert.equal(p.on(), 'r1', 'yesterday’s cards stay until today’s can be read')
  b.does.getFeed = read
  await pass(4000)
  assert.equal(b.count('openEdition'), 1)
  assert.equal(p.on(), 'f8')
  assert.equal(p.session.get().resumed, false)
  assert.deepEqual(blank, [])
})

test('left open past 4:00 it turns over by itself, once, even with the phone’s clock ahead', async () => {
  const b = bridge(), p = open(b)
  b.held.nextEditionAt = NOON + 30_000
  p.session.show(true); await settle()
  const reads = b.count('getFeed')
  for (let i = 0; i < 5; i += 1) await pass(60_000)
  assert.equal(b.count('getFeed'), reads + 1, 'the bridge still names the old time, and it is asked once')
})

test('an answer is kept through a read that began before it', async () => {
  const b = bridge(), p = open(b)
  p.session.show(true); await settle()
  let go = () => {}
  const read = b.does.getFeed
  b.does.getFeed = async () => { const s = await read(); await new Promise<void>((r) => { go = r }); return s }
  void p.session.load(); await settle()
  b.does.getFeed = read
  await p.session.answer(p.session.get().cards[1], { choice: 1 })
  go(); await settle()
  assert.equal(p.session.get().cards[1].data.result.right, true)
  assert.equal(p.session.get().state!.deck!.games.played, 1)
})

test('an answer that never arrived is not counted, and can be given again', async () => {
  const b = bridge(), p = open(b)
  p.session.show(true); await settle()
  const answer = b.does.answerCard
  b.does.answerCard = lost
  await assert.rejects(p.session.answer(p.session.get().cards[1], { choice: 1 }))
  assert.equal(p.session.get().cards[1].data.result, undefined)
  b.does.answerCard = answer
  await p.session.answer(p.session.get().cards[1], { choice: 1 })
  assert.equal(p.session.get().cards[1].data.result.right, true)
})

test('Keep shows at once, and is taken back with a word when it did not save', async () => {
  const b = bridge(), p = open(b)
  p.session.show(true); await settle()
  b.does.sendSignal = lost
  p.session.signal(p.session.get().cards[0], 'like')
  assert.equal(p.session.get().cards[0].liked, true)
  assert.equal(p.session.get().state!.deck!.kept, 1)
  await settle()
  assert.equal(p.session.get().cards[0].liked, false)
  assert.equal(p.session.get().state!.deck!.kept, 0)
  assert.deepEqual(p.said, ['That did not save. Try it again.'])
})

test('only the card on screen is seen, after a moment, and never under the Kept shelf', async () => {
  const b = bridge(), p = open(b)
  p.session.show(true); await settle()
  await pass(500); p.session.goTo(1); await pass(1300)
  p.session.cover(true); p.session.goTo(2); await pass(5000)
  p.session.show(false); await settle()
  const out = b.calls.filter((c) => c[0] === 'sendSignals').flatMap((c) => c[1] as any[])
  assert.deepEqual(out.filter((s) => s.kind === 'seen').map((s) => s.cardId), ['q1'])
  assert.deepEqual(out.filter((s) => s.kind === 'dwell').map((s) => s.cardId), ['f1', 'q1'])
})

test('a card left from yesterday is never seen or timed once the new day is in (R2-F6)', async () => {
  const b = bridge(), p = open(b)
  p.session.show(true); await settle()
  Object.assign(b.held, { dayKey: '2026-06-11', nextEditionAt: NOON + 40 * HOUR, editions: [{ ...b.held.editions[0], cards: [cardOf('f8')] }] })
  await p.session.load()
  await pass(15_000)
  const out = b.calls.filter((c) => c[0] === 'sendSignals').flatMap((c) => c[1] as any[])
  assert.deepEqual([...new Set(out.map((s) => s.cardId))], ['f8'])
})

test('signals a lost network swallowed go again with the next batch; refused ones do not', async () => {
  const b = bridge(), p = open(b)
  p.session.show(true); await settle()
  const batches: any[][] = []
  b.does.sendSignals = (x: any[]) => { batches.push(x); return lost() }
  await pass(15_000)
  b.does.sendSignals = (x: any[]) => { batches.push(x); return Promise.reject(new Refused('no')) }
  await pass(15_000)
  await pass(15_000)
  const seen = batches.map((x) => x.filter((s) => s.kind === 'seen').length)
  assert.deepEqual(seen, [1, 1, 0])
})

test('the end card has the bridge’s numbers, and opens again the same day', async () => {
  const b = bridge(), p = open(b)
  p.session.show(true); await settle()
  p.session.goTo(4)
  b.held.stats = { cards: 5, liked: 0, minutes: 3 }
  p.session.goTo(5); await settle()
  assert.equal(p.on(), 'end')
  assert.equal(p.session.get().state!.stats.cards, 5)
  assert.equal(p.finished(), 'q2')
  const again = open(b, p.finished())
  again.session.show(true); await settle()
  assert.equal(again.on(), 'end')
})

test('the end card says nothing about what he read until the bridge has counted it', async () => {
  const b = bridge(), p = open(b)
  p.session.show(true); await settle()
  await pass(2000)
  let go = () => {}
  b.does.sendSignals = async () => { await new Promise<void>((r) => { go = r }); (b.held as any).stats = { cards: 1, liked: 0, minutes: 0 } }
  p.session.goTo(5); await settle()
  assert.equal(p.session.get().counted, false)
  go(); await settle()
  assert.equal(p.session.get().counted, true)
  assert.equal(p.session.get().state!.stats.cards, 1)
  // With no answer at all it says what it knows, rather than counting for ever.
  p.session.goTo(0); await pass(2000); b.does.sendSignals = lost; b.does.getFeed = lost
  p.session.goTo(5); await settle()
  assert.equal(p.session.get().counted, true)
})

test('another round goes to its first card; refused, he stays and is told why', async () => {
  const b = bridge(), p = open(b)
  p.session.show(true); await settle()
  p.session.goTo(5); await settle()
  assert.equal(await p.session.spend('refresh'), true)
  assert.equal(p.on(), 'q7')
  b.does.refreshFeed = () => Promise.reject(new Refused('No refreshes left today.'))
  assert.equal(await p.session.spend('refresh'), false)
  assert.equal(p.on(), 'q7')
  assert.equal(p.session.get().busy, null)
  assert.deepEqual(p.said, ['No refreshes left today.'])
})

test('no answer at all says his cards are safe, and it comes back by itself', async () => {
  const b = bridge(), p = open(b)
  const read = b.does.getFeed
  b.does.getFeed = lost
  p.session.show(true); await settle()
  assert.match(p.session.get().error, /not answering\. Your cards and answers are safe/)
  b.does.getFeed = read
  await pass(60_000)
  assert.equal(p.session.get().error, '')
  assert.equal(p.on(), 'f1')
})

test('while another device deals the deck it is read until it is in', async () => {
  const b = bridge(), p = open(b)
  const cards = b.held.editions
  Object.assign(b.held, { editions: [{ ...cards[0], cards: [] }], building: true })
  p.session.show(true); await settle()
  assert.equal(p.on(), null)
  Object.assign(b.held, { editions: cards, building: false })
  await pass(2000)
  assert.equal(p.on(), 'f1')
  const reads = b.count('getFeed')
  await pass(10_000)
  assert.equal(b.count('getFeed'), reads)
})

test('off, it fetches nothing but whether it is on', async () => {
  const b = bridge(), p = open(b)
  Object.assign(b.held, { enabled: false, editions: [] })
  p.session.show(true); await settle(); await pass(60_000)
  assert.equal(b.count('openEdition'), 0)
})
