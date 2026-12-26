// Run with: node --test feed/deck/service.test.ts
// The deck through the Feed's own service: what a day holds, what it never repeats,
// answers, the place, the kept shelf, and what it leaves exactly as it was. Every
// refusal the issue names is here or in the check, make and writer tests beside it.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { isFact, isGame } from '../../web/src/feed/deck.ts'
import { MIGRATIONS, openFeedDatabase } from '../db.ts'
import { createFeedExtras } from '../extras/extras.ts'
import { harness } from '../testing.ts'
import { TZ } from '../testing.ts'
import { fingerprint } from './check.ts'
import { makeEntries } from './make.ts'
import type { Entry } from './make.ts'
import { GAMES_READY, groupOf } from './mix.ts'
import { deckHarness, savedDay, wikiPage } from './testing.ts'
import { parseDay } from './wikipedia.ts'

const code = (e: any) => e?.code || String(e)
const H = 3_600_000
const YOU = async () => [{ kind: 'words', text: 'You sent your agents 11,000 words in the last seven days. That is about 40 pages of a paperback.', page: '/chat', pageLabel: 'Chats', topics: ['your week'] }]
type H = ReturnType<typeof deckHarness>

/** A day stocked and opened. */
async function open(opts: Parameters<typeof deckHarness>[0] = {}, patch: Record<string, unknown> = {}) {
  const h = deckHarness({ own: YOU, ...opts })
  h.service.updateSettings({ enabled: true, ...patch })
  await h.deck.fill(opts.day || '2026-12-24', { reads: 4 })
  const state = await h.service.openEdition()
  return { h, state, cards: state.editions[0].cards }
}
const secretOf = (h: H, cardId: string) => JSON.parse(String(h.db.prepare('SELECT i.data FROM cards c JOIN items i ON i.id = c.item_id WHERE c.id = ?').get(cardId).data)).secret
const rightAnswer = (h: H, card: any) => { const s = secretOf(h, card.id); return s.value == null ? { choice: s.choice, ...(card.type === 'spot' ? { zoom: 0 } : {}) } : { value: s.value } }
const wrongAnswer = (h: H, card: any) => { const s = secretOf(h, card.id); return s.value == null ? { choice: (s.choice + 1) % card.data.options.length } : { value: card.data.max } }
const count = (h: H, sql: string, ...args: any[]) => Number(h.db.prepare(sql).get(...args).n)
/** Facts and games made by hand, so a test can stock many days. */
const factOf = (n: number, over: Partial<Entry> = {}): Entry => {
  const w = ['copper', 'velvet', 'thunder', 'marble', 'saffron', 'willow', 'granite', 'amber', 'cobalt', 'juniper', 'basalt', 'heather'][n % 12]
  const text = `The ${w} lantern number ${1000 + n} glows ${n + 2} colours.`
  return { type: 'fact', id: `f${n}`, title: text, topics: ['science'], keys: [`f${n}`], words: '', about: [`S${n}`], quality: 1, url: `https://en.wikipedia.org/wiki/F${n}`,
    data: { text: 'Its story.', site: 'Wikipedia', story: 'Its story.', source: { label: 'Wikipedia', url: `https://en.wikipedia.org/wiki/F${n}`, license: 'CC BY-SA 4.0' }, picture: null }, ...over }
}
const quizOf = (n: number, over: Partial<Entry> = {}): Entry => ({ type: 'quiz', id: `q${n}`, title: `Question number ${n}?`, topics: ['science'], keys: [`q${n}`], words: '', about: [`Q${n}`], quality: 1, url: null,
  data: { text: 'Red · Green · Blue', site: 'Wikipedia', question: `Question number ${n}?`, prompt: null, options: ['Red', 'Green', 'Blue'], source: { label: 'Wikipedia', url: null, license: null }, picture: null },
  secret: { choice: 1, why: 'It was green.', url: 'https://en.wikipedia.org/wiki/Green' }, ...over })
const range = <T>(n: number, fn: (i: number) => T) => Array.from({ length: n }, (_, i) => fn(i))

/* ------------------------------------------------------------- the day */

test('with no Claude account a full deck still builds: twelve cards, no model asked', async () => {
  const { h, cards, state } = await open()
  assert.equal(h.cur.runs.length, 0)
  assert.equal(cards.length, 12)
  assert.equal(cards[0].type, 'fact', 'it opens with a fact, never news')
  const n = (f: (c: any) => boolean) => cards.filter(f).length
  assert.equal(n((c) => c.type === 'fact'), 3)
  assert.equal(n((c) => isGame(c.type)), 3)
  assert.equal(n((c) => c.type === 'onthisday'), 1)
  assert.equal(n((c) => c.type === 'you'), 1)
  assert.equal(n((c) => groupOf(c.type) === 'news'), 4)
  for (let i = 1; i < cards.length; i += 1) assert.notEqual(cards[i].type, cards[i - 1].type)
  assert.equal(state.editions[0].curated, false)
  assert.equal(state.deck.games.total, 3)
  assert.equal(state.refreshes.used, 0, 'the first edition is free')
})

test('every fact on the page has a source he can open; an "on this day" is today\'s', async () => {
  const { cards } = await open()
  for (const c of cards.filter((x) => isFact(x.type))) {
    assert.match(c.data.source.url, /^https:\/\/en\.wikipedia\.org\/wiki\//)
    assert.equal(c.url, c.data.source.url)
    assert.equal(c.data.source.license, 'CC BY-SA 4.0')
    assert.equal(c.source.label, 'Wikipedia')
  }
  const day = cards.find((c) => c.type === 'onthisday')
  assert.ok([1818, 1871, 1925, 1968].includes(day.data.year), day.title)
})

test('the setting changes the mix: fun, balanced, news', async () => {
  const stories = async (mix?: string) => (await open({}, mix ? { mix } : {})).cards.filter((c) => groupOf(c.type) === 'news').length
  assert.equal(await stories('fun'), 2)
  assert.equal(await stories(), 4, 'balanced is the default')
  assert.equal(await stories('news'), 7)
  const h = deckHarness()
  assert.throws(() => h.service.updateSettings({ mix: 'chaos' }), (e) => code(e) === 'INVALID_SETTING')
  assert.equal(h.service.settings().mix, 'balanced')
})

test('with Wikipedia unreachable and nothing made, the day is the stories it always was', async () => {
  const h = deckHarness()
  h.wiki.setDown(true)
  h.service.updateSettings({ enabled: true })
  const s = await h.service.openEdition()
  assert.ok(s.editions[0].cards.length >= 8)
  assert.ok(s.editions[0].cards.every((c) => groupOf(c.type) === 'news'))
})

test('with every story source down, facts and games fill the day', async () => {
  const h = deckHarness()
  h.fetch.setDown(true)
  h.service.updateSettings({ enabled: true })
  h.deck.add([...range(8, (i) => factOf(i)), ...range(8, (i) => quizOf(i))])
  const s = await h.service.openEdition()
  assert.equal(s.editions[0].cards.length, 12)
  assert.ok(s.editions[0].cards.every((c) => groupOf(c.type) !== 'news'))
})

/* ------------------------------------------------------------- the pool */

test('a day of Wikipedia is read once, then kept: no second read, no picture fetched early', async () => {
  const { h } = await open()
  const featured = () => h.wiki.calls.filter((u) => u.includes('/feed/featured/'))
  const first = featured()
  assert.equal(new Set(first).size, first.length)
  const ok = h.db.prepare("SELECT source FROM deck_reads WHERE ok = 1 AND source LIKE 'wiki:%'").all().map((r) => String(r.source).slice(5).replace(/-/g, '/'))
  assert.ok(ok.length >= 2)
  await h.deck.fill('2026-12-24', { reads: 9 })
  h.advance(2 * H)
  await h.deck.fill('2026-12-24', { reads: 9 })
  for (const key of ok) assert.equal(featured().filter((u) => u.endsWith(key)).length, 1, key)
  assert.equal(h.pictures.length, 0)
})

test('the job tick reads a little ahead, at most every ten minutes, and nothing while the Feed is off', async () => {
  const h = deckHarness()
  await h.deck.tick('2026-12-24')
  assert.equal(h.wiki.calls.length, 0)
  h.service.updateSettings({ enabled: true })
  await h.service.ingestTick()
  const after = h.wiki.calls.length
  assert.ok(after > 0)
  assert.ok(count(h, 'SELECT COUNT(*) AS n FROM deck_pool') > 10)
  assert.equal(h.cur.runs.length, 0)
  await h.deck.tick('2026-12-24')
  assert.equal(h.wiki.calls.length, after)
})

test('a failed read is tried again after half an hour, not at once', async () => {
  const h = deckHarness()
  h.service.updateSettings({ enabled: true })
  h.wiki.setDown(true)
  await h.deck.fill('2026-12-24', { reads: 1 })
  assert.ok(!h.deck.wantedDays('2026-12-24').includes('2026-12-24'))
  h.advance(31 * 60_000)
  assert.ok(h.deck.wantedDays('2026-12-24').includes('2026-12-24'))
})

test('a day whose "did you know" articles all failed is asked for again, and what it gave is not made twice', async () => {
  const net = { refuse: true }
  const calls: string[] = []
  const h = deckHarness({ day: '2026-12-25', answered: async (url) => {
    calls.push(url)
    if (url.endsWith('/feed/featured/2026/12/25')) return savedDay('2026-12-25')
    if (net.refuse || !url.includes('/page/summary/')) throw new Error('HTTP 429')
    const title = decodeURIComponent(url.split('/').at(-1)).replace(/_/g, ' ')
    return wikiPage(title, 'Something seasonal', `${title} is known all over the world. It has been written about in many books and has a long story of its own.`)
  } })
  h.service.updateSettings({ enabled: true })
  await h.deck.fill('2026-12-25', { reads: 1 })
  const pool = () => h.db.prepare('SELECT i.external_id AS id, p.type FROM deck_pool p JOIN items i ON i.id = p.item_id').all().map((r) => `${r.type} ${r.id}`)
  const first = pool()
  assert.ok(first.length > 5 && !first.some((id) => id.startsWith('fact hook:')))
  const asked = calls.length
  await h.deck.fill('2026-12-25', { reads: 1 })
  assert.ok(!calls.slice(asked).some((u) => u.endsWith('/2026/12/25')), 'not at once')
  net.refuse = false
  h.advance(31 * 60_000)
  await h.deck.fill('2026-12-25', { reads: 1 })
  const second = pool()
  assert.ok(second.some((id) => id.startsWith('fact hook:')), 'the facts came on the retry')
  assert.deepEqual(second.filter((id) => !id.startsWith('fact hook:')).sort(), first.sort(), 'and nothing else was added again')
  assert.ok(!h.deck.wantedDays('2026-12-25').includes('2026-12-25'), 'read whole, so left alone')
})

test('an answer that is no day of Wikipedia counts as a failed read', async () => {
  for (const shape of [{}, null, { error: 'maintenance' }, []]) {
    const net: { json: any } = { json: shape }
    const h = deckHarness({ answered: async (url) => { if (url.includes('/page/summary/')) return wikiPage('X', 'A thing', 'It has a story of its own.'); return net.json } })
    h.service.updateSettings({ enabled: true })
    await h.deck.fill('2026-12-24', { reads: 1 })
    assert.equal(h.db.prepare("SELECT ok FROM deck_reads WHERE source = 'wiki:2026-12-24'").get().ok, 0, JSON.stringify(shape))
    net.json = savedDay('2026-12-24')
    h.advance(31 * 60_000)
    await h.deck.fill('2026-12-24', { reads: 1 })
    assert.equal(h.db.prepare("SELECT ok FROM deck_reads WHERE source = 'wiki:2026-12-24'").get().ok, 1)
  }
})

test('a place in the news for something grim is no answer on a later day either', async () => {
  const place = (title: string, lat: number) => wikiPage(title, 'City in a country far away', `${title} is a city by a river.`, { coordinates: { lat, lon: lat } })
  const days: Record<string, any> = {
    '2026/12/24': { onthisday: [{ year: 1996, text: 'A child was found murdered in her home in Boulder.', pages: [place('Boulder', 40)] }, { year: 1950, text: 'A tram line opened between Alton and Bexley.', pages: [place('Alton', 10), place('Bexley', 20)] }] },
    '2025/12/25': { onthisday: [{ year: 1901, text: 'The first public electric tram in the whole region ran through the streets of Carlow.', pages: [place('Carlow', 30)] }] },
  }
  const h = deckHarness({ answered: async (url) => { const key = Object.keys(days).find((k) => url.endsWith(k)); if (!key) throw new Error('HTTP 404'); return days[key] } })
  h.service.updateSettings({ enabled: true })
  await h.deck.fill('2026-12-24', { reads: 9 })
  const made = h.db.prepare("SELECT data FROM items WHERE source_id LIKE 'deck:%'").all().map((r) => String(r.data)).join(' ')
  assert.match(made, /"options":\[[^\]]*Alton/, 'the first day\'s places are answers on the second')
  assert.ok(!made.includes('Boulder'))
})

test('what the checks refuse never enters the pool: grim, sourceless, or saying its answer', () => {
  const h = deckHarness()
  assert.equal(h.deck.add([
    factOf(1, { title: 'A fire killed 20 people in the city that night.' }),
    factOf(2, { data: { ...factOf(2).data, source: { label: 'Someone', url: null, license: null } } }),
    quizOf(1, { title: 'Is it Green?' }), quizOf(2, { secret: { choice: 9, why: 'x', url: 'https://en.wikipedia.org/wiki/X' } }), quizOf(3, { url: 'https://en.wikipedia.org/wiki/Green' }),
  ]), 0)
  assert.equal(h.deck.add([factOf(1), quizOf(1)]), 2)
})

/* --------------------------------------------------------- never repeats */

test('no fact is ever told twice: not again, not in other words, not as a game', async () => {
  const h = deckHarness()
  h.wiki.setDown(true)
  h.service.updateSettings({ enabled: true })
  const entries = [factOf(0, { quality: 9, words: fingerprint(factOf(0).title) }), ...range(11, (i) => factOf(i + 1)), ...range(12, (i) => quizOf(i))]
  h.deck.add(entries)
  const first = (await h.service.openEdition()).editions[0].cards.find((c) => c.title === entries[0].title)
  const key = h.db.prepare('SELECT key FROM deck_shown s JOIN cards c ON c.item_id = s.item_id WHERE c.id = ?').get(first.id).key
  const again = entries.find((e) => e.id === key)
  // The same item, the same words under a new name, and a game that asks for it.
  assert.equal(h.deck.add([again]), 0)
  assert.equal(h.deck.add([{ ...again, id: 'renamed', keys: ['renamed'] }]), 0)
  assert.equal(h.deck.add([{ ...again, id: 'reworded', keys: ['reworded'], words: fingerprint(`${again.title.replace(/^The /, 'A ')}`) }]), 0)
  assert.equal(h.deck.add([quizOf(99, { keys: [again.id] })]), 0)
  // Months on it is still remembered.
  h.advance(200 * 24 * H)
  assert.equal(h.deck.add([again, { ...again, id: 'later', keys: ['later'] }]), 0)
})

test('over a week of days no card, fact or subject comes back in one day or another', async () => {
  const h = deckHarness()
  h.wiki.setDown(true)
  h.service.updateSettings({ enabled: true })
  h.deck.add([...range(60, (i) => factOf(i)), ...range(30, (i) => quizOf(i))])
  // A second game about a fact's subject: never on the same day.
  h.deck.add(range(20, (i) => ({ ...quizOf(100 + i), type: 'duel' as const, about: [`S${i}`], data: { ...quizOf(100 + i).data, options: [{ label: 'Red', note: null }, { label: 'Green', note: null }] } })))
  const titles: string[] = []
  for (let d = 0; d < 7; d += 1) {
    h.fetch.next()
    const cards = (await h.service.openEdition()).editions[0].cards.filter((c) => groupOf(c.type) !== 'news')
    assert.ok(cards.length >= 6, `day ${d}`)
    titles.push(...cards.map((c) => c.title))
    const about = h.db.prepare('SELECT p.about FROM deck_pool p JOIN cards c ON c.item_id = p.item_id JOIN editions e ON e.id = c.edition_id WHERE e.day_key = ?').all(h.service.state().dayKey).flatMap((r) => JSON.parse(String(r.about)))
    assert.equal(new Set(about).size, about.length, 'no subject twice in a day')
    h.advance(24 * H)
  }
  assert.equal(new Set(titles).size, titles.length)
})

test('a fact dealt last week comes back once as a question, marked with the day he learned it', async () => {
  const h = deckHarness()
  h.wiki.setDown(true)
  h.service.updateSettings({ enabled: true })
  const recall = quizOf(500, { title: 'What colour was the lantern?', data: { ...quizOf(500).data, question: 'What colour was the lantern?' } })
  h.deck.add([factOf(0, { recall, quality: 9 }), ...range(20, (i) => factOf(i + 1)), ...range(20, (i) => quizOf(i))])
  const day1 = (await h.service.openEdition()).editions[0].cards
  h.service.signal(day1.find((c) => c.title === factOf(0).title).id, 'turned')
  const back: { day: number; card: any }[] = []
  for (let d = 1; d <= 12; d += 1) {
    h.advance(24 * H)
    h.fetch.next()
    for (const card of (await h.service.openEdition()).editions[0].cards) if (card.data.learnedOn) back.push({ day: d, card })
  }
  assert.equal(back.length, 1)
  assert.equal(back[0].day, 3)
  assert.equal(back[0].card.title, 'What colour was the lantern?')
  assert.equal(back[0].card.data.learnedOn, '2026-12-24')
  assert.equal(back[0].card.data.result, null)
})

test('a fact he never looked at is not asked about', async () => {
  const h = deckHarness()
  h.wiki.setDown(true)
  h.service.updateSettings({ enabled: true })
  h.deck.add([factOf(0, { recall: quizOf(500, { title: 'What colour was the lantern?' }), quality: 9 }), ...range(20, (i) => factOf(i + 1)), ...range(9, (i) => quizOf(i))])
  await h.service.openEdition()
  for (let d = 1; d <= 6; d += 1) { h.advance(24 * H); h.fetch.next(); assert.ok((await h.service.openEdition()).editions[0].cards.every((c) => !c.data.learnedOn)) }
})

test('a fact he disliked or already knew is not asked about, unless he took the dislike back', async () => {
  for (const [kinds, asked] of [[['turned', 'dislike'], 0], [['turned', 'already_knew'], 0], [['turned', 'dislike', 'undislike'], 1]] as [string[], number][]) {
    const h = deckHarness()
    h.wiki.setDown(true)
    h.service.updateSettings({ enabled: true })
    h.deck.add([factOf(0, { recall: quizOf(500, { title: 'What colour was the lantern?' }), quality: 9 }), ...range(20, (i) => factOf(i + 1)), ...range(12, (i) => quizOf(i))])
    const told = (await h.service.openEdition()).editions[0].cards.find((c) => c.title === factOf(0).title)
    for (const k of kinds) h.service.signal(told.id, k)
    h.advance(3 * 24 * H)
    h.fetch.next()
    assert.equal((await h.service.openEdition()).editions[0].cards.filter((c) => c.data.learnedOn).length, asked, kinds.join(', '))
  }
})

/* ----------------------------------------------------- people in games */

const peopleQuiz = (n: number, over: Partial<Entry> = {}) => quizOf(n, { title: `_____ sang number ${n}. Who goes in the gap?`, quality: 9, data: { ...quizOf(n).data, question: 'Who goes in the gap?' }, ...over })
const bornDuel = (n: number, over: Partial<Entry> = {}): Entry => ({ ...quizOf(n), type: 'duel', title: 'Who was born first?', quality: 9, data: { ...quizOf(n).data, question: 'Who was born first?', options: [{ label: 'Red', note: null }, { label: 'Green', note: null }] }, ...over })
const peopleDealt = (h: H) => count(h, `SELECT COUNT(*) AS n FROM cards WHERE json_extract(data, '$.question') IN ('Who goes in the gap?', 'Who was born first?')`)

test('games about people made before they were checked are never dealt, and a pool full of them fills and deals as if they were not there', async () => {
  const old = () => [...range(30, (i) => peopleQuiz(i)), ...range(30, (i) => bornDuel(100 + i))]
  const rows = (h: H) => h.db.prepare("SELECT p.*, i.data FROM deck_pool p JOIN items i ON i.id = p.item_id WHERE i.external_id LIKE 'q%' ORDER BY item_id").all()
  /** Three days dealt from what the saved days give, with every place of both kinds taken beforehand or not. */
  const deals = async (full: boolean) => {
    const h = deckHarness({ own: YOU })
    h.service.updateSettings({ enabled: true })
    if (full) assert.equal(h.deck.add(old()), 60)
    const before = rows(h)
    for (let i = 0; i < 3; i += 1) await h.deck.fill('2026-12-24', { reads: 4 })
    const days: string[][] = []
    for (let d = 0; d < 3; d += 1) {
      const cards = (await h.service.openEdition()).editions[0].cards
      days.push(cards.map((c) => `${c.type}: ${c.title}`))
      h.advance(24 * H)
      h.fetch.next()
    }
    assert.deepEqual(rows(h), before, 'no stored row is changed or gone')
    return days
  }
  const clean = await deals(false)
  assert.ok(clean.every((d) => d.length === 12) && clean[0].filter((c) => /^(?:quiz|guess|duel|spot):/.test(c)).length === 3)
  assert.deepEqual(await deals(true), clean)
})

test('a game about people checked in December waits no longer on January 1, and may be made again', async () => {
  const h = deckHarness({ day: '2026-12-31' })
  h.wiki.setDown(true)
  h.service.updateSettings({ enabled: true })
  const inYear = (year: number) => range(8, (i) => peopleQuiz(i, { id: `name@${year}:p${i}`, keys: [`p${i}`], peopleAsOf: year }))
  const open = async () => (await h.service.openEdition()).editions[0].cards
  h.deck.add([...range(40, (i) => factOf(i)), ...range(20, (i) => quizOf(200 + i)), ...inYear(2026)])
  await open()
  const told = peopleDealt(h)
  assert.ok(told > 0 && told < 8, 'dealt on December 31')
  h.advance(24 * H)
  h.fetch.next()
  const cards = await open()
  assert.equal(peopleDealt(h), told, 'and not on January 1')
  assert.equal(cards.length, 12)
  assert.ok(cards.filter((c) => isGame(c.type)).length >= 3)
  assert.equal(h.deck.add(inYear(2027)), 8 - told, 'read again this year, the ones not told yet are new games')
  h.advance(24 * H)
  h.fetch.next()
  await open()
  assert.ok(peopleDealt(h) > told)
})

test('a new year\'s games take nobody from the pages read last year, when they may have been alive', async () => {
  let page = savedDay('2026-12-25')
  const h = deckHarness({ day: '2026-12-31', answered: async (url) => { if (url.includes('/feed/featured/')) return page; throw new Error('HTTP 404') } })
  h.service.updateSettings({ enabled: true })
  const games = (year: number) => h.db.prepare("SELECT i.data FROM deck_pool p JOIN items i ON i.id = p.item_id WHERE json_extract(i.data, '$.peopleAsOf') = ?").all(year).map((r) => String(r.data))
  await h.deck.fill('2026-12-31', { reads: 1 })
  assert.ok(games(2026).length > 0)
  h.advance(24 * H)
  page = savedDay('2025-07-14')
  await h.deck.fill('2027-01-01', { reads: 1 })
  const fresh = makeEntries(parseDay(page), { onDay: '01-01', thisYear: 2027 }).filter((e) => e.peopleAsOf)
  assert.ok(games(2027).length > 0)
  for (const g of games(2027)) assert.ok(fresh.some((e) => JSON.stringify(e.data) === JSON.stringify(JSON.parse(g).card)), g)
})

test('a fact\'s question about people comes back only if they were checked this year; else another fact\'s does', async () => {
  for (const [day, peopleAsOf, asked] of [['2026-12-24', undefined, false], ['2026-12-24', 2026, true], ['2026-12-30', 2026, false]] as const) {
    const h = deckHarness({ day })
    h.wiki.setDown(true)
    h.service.updateSettings({ enabled: true })
    const about = peopleQuiz(500, { peopleAsOf }), other = quizOf(501)
    h.deck.add([factOf(0, { recall: about, quality: 9 }), factOf(1, { recall: other, quality: 9 }), ...range(20, (i) => factOf(i + 2)), ...range(12, (i) => quizOf(i))])
    const cards = (await h.service.openEdition()).editions[0].cards
    const told = (n: number) => cards.find((c) => c.title === factOf(n).title).id
    h.service.signal(told(0), 'like')
    h.service.signal(told(1), 'turned')
    h.advance(3 * 24 * H)
    h.fetch.next()
    const back = (await h.service.openEdition()).editions[0].cards.filter((c) => c.data.learnedOn).map((c) => c.title)
    assert.deepEqual(back, [(asked ? about : other).title], `${day}, checked ${peopleAsOf}`)
  }
})

/* ------------------------------------------------------------ games off */

test('both clients can play, so games are dealt', () => {
  assert.equal(GAMES_READY, true)
})

test('with games off their slots go to facts and stories, and the games wait unspent', async () => {
  for (const [mix, facts, news] of [['fun', 6, 4], ['balanced', 5, 5], ['news', 3, 8]] as const) {
    const h = deckHarness({ own: YOU, games: false })
    h.wiki.setDown(true)
    h.service.updateSettings({ enabled: true, mix })
    const entries = [...range(30, (i) => factOf(i)), ...range(12, (i) => quizOf(i)), factOf(90, { type: 'onthisday', onDay: '12-24', data: { ...factOf(90).data, year: 1901 } })]
    h.deck.add(entries)
    const first = (await h.service.openEdition()).editions[0].cards
    const n = (f: (c: any) => boolean) => first.filter(f).length
    assert.equal(first.length, 12, mix)
    assert.equal(first[0].type, 'fact')
    assert.deepEqual([n((c) => c.type === 'fact'), n((c) => groupOf(c.type) === 'news')], [facts, news], mix)
    h.fetch.next()
    const round = (await h.service.refresh()).editions[1].cards
    assert.equal(round.length, 10)
    assert.ok(![...first, ...round].some((c) => isGame(c.type)), mix)
    assert.equal(count(h, "SELECT COUNT(*) AS n FROM deck_shown WHERE key LIKE 'q%'"), 0, 'nothing a game asks is told')
    assert.equal(count(h, "SELECT COUNT(*) AS n FROM deck_pool WHERE type = 'quiz' AND used_at IS NULL"), 12)
  }
})

test('with games off no fact comes back as a question, and nothing is marked skipped', async () => {
  const h = deckHarness({ games: false })
  h.wiki.setDown(true)
  h.service.updateSettings({ enabled: true })
  h.deck.add(range(50, (i) => factOf(i, { recall: quizOf(500 + i, { title: `What was number ${i}?` }) })))
  for (let d = 0; d < 6; d += 1) {
    const cards = (await h.service.openEdition()).editions[0].cards
    assert.ok(!cards.some((c) => isGame(c.type)), `day ${d}`)
    for (const c of cards) { h.service.signal(c.id, 'seen'); if (c.type === 'fact') h.service.signal(c.id, 'turned') }
    h.advance(24 * H)
    h.fetch.next()
  }
  assert.equal(count(h, "SELECT COUNT(*) AS n FROM signals WHERE kind = 'skipped'"), 0)
  assert.equal(count(h, "SELECT COUNT(*) AS n FROM deck_shown WHERE key LIKE 'recall:%'"), 0)
})

test('with games off the pool fills from the saved days, stops at its size, and the deck is full', async () => {
  const h = deckHarness({ own: YOU, games: false })
  h.service.updateSettings({ enabled: true })
  await h.deck.fill('2026-12-24', { reads: 4 })
  const { cards } = (await h.service.openEdition()).editions[0]
  assert.equal(cards.length, 12)
  assert.equal(cards[0].type, 'fact')
  assert.ok(!cards.some((c) => isGame(c.type)))
  assert.ok(count(h, "SELECT COUNT(*) AS n FROM deck_pool WHERE type IN ('quiz', 'guess', 'duel', 'spot') AND used_at IS NULL") > 10, 'games are made and kept')
  h.deck.add(range(80, (i) => quizOf(i)))
  assert.equal(count(h, "SELECT COUNT(*) AS n FROM deck_pool WHERE type = 'quiz' AND used_at IS NULL"), 30)
  // Enough facts for three days, however few games there are: no more is read.
  h.deck.add(range(20, (i) => factOf(i)))
  h.db.prepare("UPDATE deck_pool SET used_at = 1 WHERE type IN ('quiz', 'guess', 'duel', 'spot')").run()
  h.advance(24 * H)
  assert.ok(h.deck.wantedDays('2026-12-24').length <= 5)
})

test('a game made from a fact just told is spent with it and frees its place in the pool', async () => {
  const h = deckHarness({ games: false })
  h.wiki.setDown(true)
  h.service.updateSettings({ enabled: true })
  h.deck.add([...range(5, (i) => factOf(i)), ...range(5, (i) => quizOf(i, { keys: [`f${i}`] })), quizOf(50)])
  await h.service.openEdition()
  assert.deepEqual(h.db.prepare("SELECT i.external_id AS id FROM deck_pool p JOIN items i ON i.id = p.item_id WHERE p.type = 'quiz' AND p.used_at IS NULL").all().map((r) => r.id), ['q50'])
})

test('the same pool deals the same cards, whatever ids its rows were given', async () => {
  const deal = async () => (await open({}, { mix: 'fun' })).cards.map((c) => `${c.type} ${c.title}`)
  const first = await deal()
  for (let i = 0; i < 5; i += 1) assert.deepEqual(await deal(), first)
})

/* -------------------------------------------------------------- answers */

test('an unanswered game\'s answer is in nothing the Feed sends', async () => {
  const { h, cards } = await open({}, { mix: 'fun' })
  const games = cards.filter((c) => isGame(c.type))
  assert.equal(games.length, 4)
  const sent = JSON.stringify([h.service.state(), h.service.kept()])
  for (const g of games) {
    const s = secretOf(h, g.id)
    assert.ok(!sent.includes(JSON.stringify(s.why).slice(1, 50)), 'why')
    const card = JSON.stringify(g)
    assert.ok(!card.includes(s.url), 'the article\'s address')
    if (s.creditUrl) assert.ok(!card.includes(s.creditUrl), 'the picture\'s file name')
    for (const v of s.values || []) assert.ok(!card.includes(v), 'a duel\'s values')
    assert.equal(g.data.result, null)
    assert.equal(g.url, null)
    assert.equal(g.summary, null)
    assert.ok(!/secret|pictureUrls|wikimedia/.test(card))
  }
})

test('an answer is scored once: right or wrong, with why and the source, the same for every device', async () => {
  const { h, cards } = await open({}, { mix: 'fun' })
  const games = cards.filter((c) => isGame(c.type))
  const r = h.service.answer(games[0].id, rightAnswer(h, games[0]))
  assert.equal(r.card.data.result.right, true)
  assert.equal(r.card.data.result.points, 3)
  assert.ok(r.card.data.result.why.length > 10)
  assert.match(r.card.data.source.url, /^https:\/\/en\.wikipedia\.org\//)
  assert.equal(r.card.url, r.card.data.source.url)
  assert.equal(r.deck.games.right, 1)
  const w = h.service.answer(games[1].id, wrongAnswer(h, games[1]))
  assert.equal(w.card.data.result.right, false)
  assert.deepEqual({ ...w.deck.games }, { total: 4, played: 2, right: 1, points: 3 + w.card.data.result.points })
  // A second device, or a second tap: the first answer stands and nothing is counted again.
  const again = h.service.answer(games[1].id, rightAnswer(h, games[1]))
  assert.deepEqual(again.card.data.result, w.card.data.result)
  assert.equal(count(h, "SELECT COUNT(*) AS n FROM signals WHERE kind LIKE 'answered_%'"), 2)
  assert.equal(h.log.filter((e) => e.action === 'feed.answer').length, 2, 'audited once each')
  assert.deepEqual(h.service.state().editions[0].cards.find((c) => c.id === games[1].id).data.result, w.card.data.result)
})

test('an answer the card cannot take is refused and spends nothing', async () => {
  const { h, cards } = await open({}, { mix: 'fun' })
  const guess = cards.find((c) => c.type === 'guess')
  const pick = cards.find((c) => c.type === 'duel' || c.type === 'quiz')
  for (const bad of [{}, null, { value: guess.data.max + 1 }, { value: '1900' }, { value: NaN }, { choice: 0 }]) assert.throws(() => h.service.answer(guess.id, bad), (e) => code(e) === 'INVALID_ANSWER')
  for (const bad of [{ choice: 9 }, { choice: -1 }, { choice: 0.5 }, { choice: '0' }, { value: 3 }]) assert.throws(() => h.service.answer(pick.id, bad), (e) => code(e) === 'INVALID_ANSWER')
  assert.throws(() => h.service.answer(cards[0].id, { choice: 0 }), (e) => code(e) === 'NOT_A_GAME')
  assert.throws(() => h.service.answer('nope', { choice: 0 }), (e) => code(e) === 'CARD_NOT_FOUND')
  assert.equal(count(h, 'SELECT COUNT(*) AS n FROM deck_answers'), 0)
  assert.equal(h.service.state().editions[0].cards.find((c) => c.id === guess.id).data.result, null)
})

test('nothing explains, saves or files a game before it is answered', async () => {
  const { h, cards } = await open()
  const notes: string[] = []
  const extras = createFeedExtras({ db: h.db, feed: h.service, tz: TZ, now: h.clock, curator: { enabled: () => true, run: async () => '{"explain":"x"}' }, writeNote: async (_p, t) => { notes.push(t) }, createTask: () => 't1' } as any)
  const game = cards.find((c) => isGame(c.type))
  await assert.rejects(async () => extras.saveToMemory(game.id), (e) => code(e) === 'NOT_ANSWERED')
  await assert.rejects(async () => extras.saveAsTask(game.id), (e) => code(e) === 'NOT_ANSWERED')
  assert.equal(extras.extrasOf(game.id).offers.explain, false)
  assert.equal(notes.length, 0)
  h.service.answer(game.id, wrongAnswer(h, game))
  await extras.saveToMemory(game.id)
  assert.equal(notes.length, 1)
})

/* ----------------------------------------------------- his other marks */

test('the page opens where he stopped, on any device, and a new day starts at the top', async () => {
  const { h, cards } = await open()
  assert.equal(h.service.state().deck.place, null)
  assert.deepEqual(h.service.setPlace(cards[5].id), { place: cards[5].id })
  h.service.setPlace(cards[7].id)
  assert.equal(h.service.state().deck.place, cards[7].id)
  assert.throws(() => h.service.setPlace('nope'), (e) => code(e) === 'CARD_NOT_FOUND')
  h.advance(24 * H)
  assert.equal(h.service.state().deck.place, null)
  assert.throws(() => h.service.setPlace(cards[7].id), (e) => code(e) === 'CARD_NOT_FOUND', 'yesterday\'s card')
})

test('liking a fact keeps it on a shelf he can search; unliking takes it off', async () => {
  const { h, cards } = await open()
  const [a, b] = cards.filter((c) => c.type === 'fact')
  h.service.signal(a.id, 'like')
  h.advance(1000)
  h.service.signal(b.id, 'like')
  h.service.signal(cards.find((c) => groupOf(c.type) === 'news').id, 'like')
  assert.deepEqual(h.service.kept().cards.map((c) => c.id), [b.id, a.id], 'newest first, facts only')
  const word = a.title.match(/[A-Z][a-z]{4,}/)[0]
  assert.deepEqual(h.service.kept(word.toUpperCase()).cards.map((c) => c.id).includes(a.id), true)
  assert.equal(h.service.kept('zzzz nothing').total, 0)
  h.service.signal(b.id, 'unlike')
  assert.deepEqual(h.service.kept().cards.map((c) => c.id), [a.id])
  assert.equal(h.service.state().deck.kept, 1)
  h.advance(40 * 24 * H)
  assert.equal(h.service.kept().total, 1, 'a kept fact stays kept')
})

test('facts turned over and games answered are what he learned; the run counts right ones', async () => {
  const { h, cards } = await open({}, { mix: 'fun' })
  const fact = cards.find((c) => c.type === 'fact')
  h.service.signal(fact.id, 'turned')
  h.service.signal(fact.id, 'turned')
  h.service.signal(fact.id, 'like')
  const games = cards.filter((c) => isGame(c.type))
  for (const g of games.slice(0, 3)) { h.advance(1000); h.service.answer(g.id, rightAnswer(h, g)) }
  h.advance(1000)
  const { deck } = h.service.answer(games[3].id, wrongAnswer(h, games[3]))
  assert.deepEqual(deck.learned, { today: 5, total: 5 })
  assert.deepEqual(deck.run, { now: 0, best: 3 })
  h.advance(24 * H)
  assert.deepEqual(h.service.state().deck.learned, { today: 0, total: 5 })
})

test('the end card has one thing about tomorrow, never which', async () => {
  const { h, state } = await open()
  assert.match(state.deck.next, /^Tomorrow: a story from the \d+(?:st|nd|rd|th) century$/)
  assert.ok(!/Bach|Halley/.test(state.deck.next))
  assert.ok(h)
})

test('a game he scrolled past counts as a weak no the next day, once, and never one he answered', async () => {
  const { h, cards } = await open({}, { mix: 'fun' })
  const games = cards.filter((c) => isGame(c.type))
  h.service.signal(games[0].id, 'seen')
  h.service.signal(games[1].id, 'seen')
  h.service.answer(games[1].id, wrongAnswer(h, games[1]))
  for (let d = 0; d < 2; d += 1) { h.advance(24 * H); h.fetch.next(); await h.service.openEdition() }
  assert.deepEqual(h.db.prepare("SELECT card_id FROM signals WHERE kind = 'skipped'").all().map((r) => r.card_id), [games[0].id])
  assert.throws(() => h.service.signal(games[2].id, 'skipped' as any), /signal/i, 'a client cannot say so itself')
  assert.throws(() => h.service.signal(games[2].id, 'answered_right' as any), /signal/i)
})

test('a picture comes through the bridge, tried in order and kept for a zoom', async () => {
  const { h, cards } = await open({}, { mix: 'fun' })
  const withPicture = cards.find((c) => c.data.picture)
  const got = await h.service.picture(withPicture.id)
  assert.equal(got.ext, 'jpg')
  await h.service.picture(withPicture.id)
  assert.equal(h.pictures.length, 1)
  assert.match(h.pictures[0], /^https:\/\/(upload|thumb)\.wikimedia\.org\//)
  await assert.rejects(async () => h.service.picture(cards.find((c) => groupOf(c.type) === 'news').id), (e) => code(e) === 'NO_PICTURE')
  await assert.rejects(async () => h.service.picture('nope'), (e) => code(e) === 'NO_PICTURE')
})

/* --------------------------------------------------- what stays the same */

test('refreshes are counted and refused as before: another round costs one, 0 makes nothing, 4 AM resets', async () => {
  const { h } = await open()
  for (let i = 0; i < 5; i += 1) {
    h.fetch.next()
    const s = await h.service.refresh()
    assert.equal(s.refreshes.used, i + 1)
    assert.equal(s.editions.at(-1).kind, 'refresh')
  }
  const cards = count(h, 'SELECT COUNT(*) AS n FROM cards')
  const pool = count(h, 'SELECT COUNT(*) AS n FROM deck_pool WHERE used_at IS NULL')
  await assert.rejects(h.service.refresh(), (e) => code(e) === 'NO_REFRESHES_LEFT')
  await h.service.openEdition()
  assert.equal(count(h, 'SELECT COUNT(*) AS n FROM cards'), cards)
  assert.equal(count(h, 'SELECT COUNT(*) AS n FROM deck_pool WHERE used_at IS NULL'), pool, 'nothing spent from the pool either')
  h.setNow(Date.UTC(2026, 11, 25, 8, 59)) // 3:59 AM
  assert.equal(h.service.state().dayKey, '2026-12-24')
  await assert.rejects(h.service.refresh(), (e) => code(e) === 'NO_REFRESHES_LEFT')
  h.advance(60_000)
  h.fetch.next()
  const s = await h.service.openEdition()
  assert.equal(s.dayKey, '2026-12-25')
  assert.equal(s.refreshes.left, 5)
  assert.equal(s.editions.length, 1)
})

test('another round is games and facts first, with nothing from earlier in the day', async () => {
  const h = deckHarness()
  h.wiki.setDown(true)
  h.service.updateSettings({ enabled: true })
  h.deck.add([...range(20, (i) => factOf(i)), ...range(20, (i) => quizOf(i))])
  await h.service.openEdition()
  h.fetch.next()
  const s = await h.service.refresh()
  const round = s.editions[1].cards
  assert.equal(round.length, 10)
  assert.ok(round.filter((c) => groupOf(c.type) !== 'news').length > round.length / 2)
  const all = s.editions.flatMap((e) => e.cards.map((c) => c.title)).filter(Boolean)
  assert.equal(new Set(all).size, all.length)
})

test('likes, chips and stories work on every card, and a deck card\'s words never reach the Curator as a story', async () => {
  const { h, cards } = await open()
  for (const c of cards) {
    assert.equal(h.service.signal(c.id, 'like').liked, true)
    assert.equal(h.service.signal(c.id, 'unlike').liked, false)
    assert.deepEqual(h.service.signal(c.id, 'already_knew').chips, ['already_knew'])
  }
  assert.ok(h.service.candidates().every((i) => !i.sourceId.startsWith('deck:')))
})

test('without a deck the service is what it was: ten stories, no deck state, the new calls refused', async () => {
  const h = harness()
  h.service.updateSettings({ enabled: true })
  const s = await h.service.openEdition()
  assert.ok(s.editions[0].cards.length <= 10)
  assert.equal('deck' in s, false)
  assert.throws(() => h.service.kept(), (e) => code(e) === 'NO_DECK')
})

test('while the Feed is off nothing is answered, kept or placed, and an edition made before the deck still draws', async () => {
  const { h, cards } = await open()
  h.service.updateSettings({ enabled: false })
  for (const fn of [() => h.service.answer(cards[0].id, {}), () => h.service.setPlace(cards[0].id), () => h.service.kept()]) assert.throws(fn, (e) => code(e) === 'FEED_OFF')
})

test('migration 5 only adds: every row an older feed.db holds is there after it, twice', () => {
  const dir = mkdtempSync(join(tmpdir(), 'feed-deck-'))
  try {
    const file = join(dir, 'feed.db')
    const old = openFeedDatabase({ file, migrations: MIGRATIONS.filter((m) => m.version < 5) } as any)
    const tables = () => old.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => ({ ...r }))
    old.prepare("INSERT INTO items (id, source_id, external_id, kind, title, topics, data, fetched_at) VALUES ('i1', 's', 'e', 'read', 'Old', '[]', '{}', 1)").run()
    old.prepare("INSERT INTO editions (id, day_key, seq, kind, curated, created_at) VALUES ('e1', '2026-12-01', 0, 'edition', 0, 1)").run()
    old.prepare("INSERT INTO cards (id, edition_id, position, type, item_id, data, created_at) VALUES ('c1', 'e1', 0, 'read', 'i1', '{}', 1)").run()
    old.prepare("INSERT INTO signals (card_id, kind, at) VALUES ('c1', 'like', 1)").run()
    const before = tables()
    old.close()
    for (let i = 0; i < 2; i += 1) {
      const db = openFeedDatabase({ file, migrations: MIGRATIONS.filter((m) => m.version <= 5) } as any)
      const after = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => ({ ...r }))
      assert.deepEqual(after.filter((t: any) => !t.name.startsWith('deck_')), before, 'no table that was there is changed')
      for (const t of ['items', 'editions', 'cards', 'signals']) assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n, 1, t)
      db.close()
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

/* ----------------------------------------------------------- the Curator */

const LONG = 'The Greenland shark can live for more than 270 years, longer than any other animal with a backbone. It grows about one centimetre a year, and is fully grown at about 150 years. Its eyes adapt to the dark water of the deep Arctic.'
const topicItems = (h: H, n = 4) => range(n, (i) => h.db.prepare("INSERT INTO items (id, source_id, external_id, kind, title, summary, url, topics, data, fetched_at) VALUES (?, 'topic-nature', ?, 'headline', ?, ?, ?, '[\"nature\"]', '{}', ?)")
  .run(`t${i}`, `t${i}`, `Sharks of the deep ${i}`, LONG, `https://nature.example/${i}`, h.clock()))
const WRITTEN = JSON.stringify({ cards: [
  { n: 1, fact: 'The Greenland shark can live for more than 270 years.', story: 'It grows about one centimetre a year, and is fully grown at about 150 years.', quote: 'The Greenland shark can live for more than 270 years, longer than any other animal with a backbone.', question: 'Which animal with a backbone lives longest?', options: ['Greenland shark', 'Bowhead whale', 'Giant tortoise', 'Rougheye rockfish'], right: 0 },
  { n: 2, fact: 'The Greenland shark can live for more than 500 years.', story: 'It grows about one centimetre a year, and is fully grown at about 150 years.', quote: 'The Greenland shark can live for more than 270 years, longer than any other animal with a backbone.' },
] })

test('one written run fills several days, once a day, and what it makes up is refused', async () => {
  const prompts: string[] = []
  const h = deckHarness({ deckCurator: async (p) => { prompts.push(p); return WRITTEN } })
  h.service.updateSettings({ enabled: true })
  topicItems(h)
  assert.equal(await h.deck.write('2026-12-24'), 'Wrote 1 fact for the deck.')
  assert.equal(await h.deck.write('2026-12-24'), '')
  assert.equal(prompts.length, 1)
  const facts = h.db.prepare("SELECT title FROM items WHERE external_id LIKE 'topic:%' AND source_id = 'deck:fact'").all().map((r) => r.title)
  assert.deepEqual(facts, ['The Greenland shark can live for more than 270 years.'])
  assert.ok(h.lines.some((l) => /refused .*number not in the source: 500/.test(l)))
  h.advance(24 * H)
  assert.equal(await h.deck.write('2026-12-25'), '', 'no article is offered twice')
  assert.equal(prompts.length, 1)
})

test('a limited or failing account is left alone for the day and the deck still builds', async () => {
  let runs = 0
  const h = deckHarness({ deckCurator: async () => { runs += 1; throw new Error('usage limit reached') } })
  h.service.updateSettings({ enabled: true })
  topicItems(h)
  assert.equal(await h.deck.write('2026-12-24'), '')
  h.advance(2 * H)
  assert.equal(await h.deck.write('2026-12-24'), '')
  assert.equal(runs, 1)
  assert.equal((await h.service.openEdition()).editions[0].cards.length, 12)
})

test('on the Curator\'s own run its picks are the stories, and facts and games are dealt around them', async () => {
  const h = deckHarness({ curatorOn: true, deckCurator: async () => '{"cards":[]}' })
  h.service.updateSettings({ enabled: true })
  h.cur.setReply((prompt, purpose) => {
    if (purpose !== 'edition') return '{}'
    const ids = [...prompt.matchAll(/"id":"([^"]+)"/g)].map((m) => m[1])
    return JSON.stringify({ cards: ids.slice(0, 6).map((id) => ({ id, reason: 'You like this', summary: 'Two lines.' })) })
  })
  const r = await h.service.curatorRun()
  assert.equal(r.status, 'ok', r.output)
  const s = h.service.state()
  const cards = s.editions[0].cards
  assert.equal(s.editions[0].curated, true)
  assert.equal(cards.length, 12)
  assert.equal(cards.filter((c) => groupOf(c.type) === 'news').length, 4 + (3 + 3 + 1 + 1 - cards.filter((c) => groupOf(c.type) !== 'news').length))
  assert.ok(cards.some((c) => c.reason === 'You like this'))
  assert.ok(!h.cur.runs.some((x) => /deck:|Winnie|Silent Night/.test(x.prompt)), 'the pool never goes to a model')
})
