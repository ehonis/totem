// The daily deck (docs/feed.md → The deck): a pool of facts, games and lines about his
// own week, filled in the background and dealt into the day's edition without a model.
// feed/service.ts owns the edition, the refreshes and the audit; this owns the pool,
// what has ever been told, the answers and the place he stopped at.
//
// An unanswered game's answer never leaves here: a card carries it only once he has
// answered, and the first answer is the one that counts, on every device.
import { randomUUID } from 'node:crypto'

import { addDays } from '../../dates/day-keys.ts'
import type { DeckState, FeedMix, GameAnswer, GameResult } from '../../web/src/feed/types.ts'
import { FACT_TYPES, GAME_TYPES, isFact, isGame, runsOf, scoreAnswer, validAnswer } from '../../web/src/feed/deck.ts'
import { typeForItem } from '../cards/index.ts'
import type { FeedItem } from '../cards/index.ts'
import { feedDayKey, feedDayStart } from '../day.ts'
import { withFeedTransaction } from '../db.ts'
import type { Scores } from '../rank.ts'
import { fold, grim, mentions, numbersIn, plain, sameFact } from './check.ts'
import { chance, makeEntries, outdated, playPages } from './make.ts'
import type { DeckKind, Entry } from './make.ts'
import { DECK_SIZE, GAMES_READY, arrange, mixOf } from './mix.ts'
import { ownEntry } from './own.ts'
import type { OwnLine } from './own.ts'
import { dayUrl, pageOf, parseDay, summaryUrl } from './wikipedia.ts'
import type { Page } from './wikipedia.ts'
import { MAX_ARTICLES, MIN_ARTICLE, readWritten, writerPrompt } from './writer.ts'
import type { Article } from './writer.ts'

/** `on this day` is read this many days ahead. */
const AHEAD_DAYS = 3
/** Past days read for more when the pool runs low, never further back than this. */
const BACK_DAYS = 40
/** Three days of facts and games, and of facts when they fill the games' slots: below it, more is read. */
const LOW = { facts: 10, factsAlone: 15, games: 12 }
/** Enough of one kind; more is not kept. */
const FULL: Partial<Record<DeckKind, number>> = { fact: 60, quiz: 30, guess: 30, duel: 30, spot: 30 }
const PASS_EVERY_MS = 10 * 60_000
const RETRY_MS = 30 * 60_000
const READS_A_PASS = 2
/** The longest a first open waits for the pool. Never on a model. */
const OPEN_WAIT_MS = 8_000
const OWN_WAIT_MS = 5_000
/** A question comes back this many days after the fact was dealt. */
const RECALL_DAYS = { from: 3, to: 10 }
const PICTURES_KEPT = 6

export interface Draft { type: string; itemId: string | null; reason: string | null; summary: string | null; data: Record<string, unknown> }

export class DeckError extends Error {
  code: string
  status: number
  constructor(code: string, message: string, status = 400) { super(message); this.code = code; this.status = status }
}

const parse = (s: unknown, fallback: any) => { try { return JSON.parse(String(s)) ?? fallback } catch { return fallback } }
const marks = (list: readonly unknown[]) => list.map(() => '?').join(', ')
const clamp = (v: number, by: number) => Math.max(-by, Math.min(by, v))

/**
 * Why an entry may not be kept, whoever made it: a subject the deck leaves out, a
 * source that cannot be opened, or a game whose words say its answer.
 */
export function entryProblem(e: Entry): string | null {
  const d = e.data
  if (!plain(e.title) || !e.keys.length) return 'nothing to show'
  if (e.type !== 'you' && grim(e.title, d.text, d.story, d.prompt, e.secret?.why, ...(d.options || []).flatMap((o) => (typeof o === 'string' ? [o] : [o?.label, o?.note])))) return 'a subject the deck leaves out'
  if (isFact(e.type)) return /^https:\/\//.test(String(d.source?.url)) ? null : 'no source'
  if (!isGame(e.type)) return null
  const s = e.secret
  if (!s || !/^https:\/\//.test(String(s.url)) || !plain(s.why)) return 'no answer or no source'
  if (d.source?.url || d.picture?.creditUrl || e.url) return 'the link says the answer'
  const said = [e.title, d.question, d.prompt, d.picture?.alt].filter(Boolean).join(' ')
  if (e.type === 'guess') {
    if (!(s.value > d.min && s.value < d.max)) return 'the answer is not on the slider'
    return numbersIn(`${said} ${d.text}`).some((n) => n.value === s.value) ? 'the question says the answer' : null
  }
  if (!Number.isInteger(s.choice) || !d.options?.[s.choice]) return 'no right answer'
  if (e.type !== 'duel' && mentions(said, String(d.options[s.choice]))) return 'the question says the answer'
  return null
}

/** How an entry was made: its type and the first part of its id ("quiz|name", "quiz|year"). */
const madeAs = (type: string, id: string) => `${type}|${id.split(':')[0]}`
const yearOf = (day: string) => Number(day.slice(0, 4))

export function createDeck({
  db, tz, now, getJson = null, fetchImage, curator = null, own = null, games = GAMES_READY, enabled = () => true, log = () => {},
}: {
  db: any
  tz: string
  now: () => number
  /** One guarded GET of a Wikipedia address, parsed. Null reads nothing. */
  getJson?: ((url: string) => Promise<any>) | null
  fetchImage: (url: string) => Promise<{ bytes: Buffer; ext: string }>
  /** The Curator's tool-free run, for facts from the topic feeds. */
  curator?: ((prompt: string) => Promise<string>) | null
  /** Lines about his own week, for a Feed day (./own.ts). */
  own?: ((dayKey: string) => Promise<OwnLine[]>) | null
  /** Whether games are dealt (./mix.ts). They are made and kept either way. */
  games?: boolean
  enabled?: () => boolean
  log?: (...args: any[]) => void
}) {
  /* --------------------------------------------------------------- pool */

  const isShown = db.prepare('SELECT 1 FROM deck_shown WHERE key = ?')
  const insertItem = db.prepare(`
    INSERT INTO items (id, source_id, external_id, kind, title, summary, url, author, topics, minutes, data, published_at, fetched_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?, NULL, ?) ON CONFLICT (source_id, external_id) DO NOTHING
  `)
  const insertPool = db.prepare('INSERT INTO deck_pool (item_id, type, keys, about, words, quality, on_day, good_until, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')

  /** Put entries in the pool, each checked once more, none told before. Returns how many went in. */
  function add(entries: Entry[]): number {
    const at = now()
    let added = 0
    withFeedTransaction(db, () => {
      const shown = db.prepare("SELECT key, words FROM deck_shown WHERE words != ''").all()
      // One that is never to be dealt holds no place, and keeps no newer one out.
      const thisYear = yearOf(feedDayKey(at, tz))
      const rows = db.prepare(`
        SELECT p.type, p.keys, p.words, i.external_id, json_extract(i.data, '$.card.question') AS question, json_extract(i.data, '$.peopleAsOf') AS people_as_of
        FROM deck_pool p JOIN items i ON i.id = p.item_id WHERE p.used_at IS NULL
      `).all().filter((r) => !outdated(r.question, r.people_as_of, thisYear))
      const waiting: { keys: string[]; words: string; made: string }[] = rows.map((r) => ({ keys: parse(r.keys, []), words: r.words, made: madeAs(r.type, r.external_id) }))
      const have = new Map<string, number>()
      for (const r of rows) have.set(r.type, (have.get(r.type) || 0) + 1)
      for (const e of entries) {
        if ((have.get(e.type) || 0) >= (FULL[e.type] ?? Infinity)) continue
        if (entryProblem(e) || e.keys.some((k) => isShown.get(k))) continue
        const shares = (w: { keys: string[] }) => w.keys.some((k) => e.keys.includes(k))
        // The same question on the same thing with other answers, as a day read twice makes.
        if (waiting.some((w) => w.made === madeAs(e.type, e.id) && shares(w))) continue
        // The same fact in other words, told before or waiting under another name.
        if (e.words && (shown.some((s) => sameFact(s.words, e.words)) || waiting.some((w) => w.words && !shares(w) && sameFact(w.words, e.words)))) continue
        if (insert(e, at)) {
          added += 1
          have.set(e.type, (have.get(e.type) || 0) + 1)
          waiting.push({ keys: e.keys, words: e.words, made: madeAs(e.type, e.id) })
        }
      }
    })
    return added
  }

  function insert(e: Entry, at: number): string | null {
    const id = randomUUID()
    const recall = e.recall && !entryProblem(e.recall) ? e.recall : null
    const data = { card: e.data, ...(e.secret ? { secret: e.secret } : {}), ...(recall ? { recall } : {}), ...(e.pictureUrls?.length ? { pictureUrls: e.pictureUrls } : {}), ...(e.peopleAsOf ? { peopleAsOf: e.peopleAsOf } : {}) }
    const r = insertItem.run(id, `deck:${e.type}`, e.id, e.type, e.title, isFact(e.type) ? e.data.story || null : null, e.url, JSON.stringify(e.topics), JSON.stringify(data), at)
    if (!r.changes) return null
    insertPool.run(id, e.type, JSON.stringify(e.keys), JSON.stringify(e.about), e.words, e.quality, e.onDay ?? null, e.goodUntil ?? null, at)
    return id
  }

  interface Ready { itemId: string; type: DeckKind; keys: string[]; about: string[]; quality: number; onDay: string | null; item: FeedItem }
  /** What may be dealt on a day. A game about people not checked this year is not (`outdated`). */
  function ready(day: string): Ready[] {
    return db.prepare(`
      SELECT p.*, i.* FROM deck_pool p JOIN items i ON i.id = p.item_id
      WHERE p.used_at IS NULL AND (p.good_until IS NULL OR p.good_until >= ?) ORDER BY p.created_at, i.external_id, i.source_id
    `).all(day).map((r) => ({
      itemId: r.item_id, type: r.type, keys: parse(r.keys, []), about: parse(r.about, []), quality: r.quality, onDay: r.on_day,
      item: { id: r.id, sourceId: r.source_id, externalId: r.external_id, kind: r.kind, title: r.title, summary: r.summary ?? null, url: r.url ?? null, author: null, topics: parse(r.topics, []), minutes: null, data: parse(r.data, {}), publishedAt: null, fetchedAt: r.fetched_at },
    })).filter((r) => !outdated(r.item.data.card?.question, r.item.data.peopleAsOf, yearOf(day)))
  }

  const counts = (day: string) => {
    const all = ready(day)
    return { facts: all.filter((r) => r.type === 'fact').length, games: all.filter((r) => isGame(r.type)).length }
  }

  /* --------------------------------------------------------------- fill */

  const lastRead = db.prepare('SELECT at, ok FROM deck_reads WHERE source = ?')
  const due = (source: string) => { const r = lastRead.get(source); return !r || (!r.ok && now() - r.at >= RETRY_MS) }
  const noteRead = (source: string, ok: boolean, added: number) =>
    db.prepare('INSERT INTO deck_reads (source, at, ok, added) VALUES (?, ?, ?, ?) ON CONFLICT(source) DO UPDATE SET at = excluded.at, ok = excluded.ok, added = excluded.added').run(source, now(), ok ? 1 : 0, added)

  // Pages from the last few days read, for more wrong answers to choose from. In memory
  // only: after a restart a day chooses from its own, and so does a new year's first, since
  // what an article said of someone last year may no longer be so.
  let known: Page[] = []
  let knownIn = 0

  /** The Wikipedia days still to read, in the order they matter for `day`. */
  function wantedDays(day: string): string[] {
    const out: string[] = []
    // "Did you know" is only there on the current UTC day.
    const utc = new Date(now()).toISOString().slice(0, 10)
    if (due(`wiki:${utc}`)) out.push(utc)
    // "On this day" is the same list every year: last year's page gives tomorrow's early.
    for (let k = 0; k <= AHEAD_DAYS; k += 1) {
      const key = addDays(day, k)
      if (key === utc) continue
      const lastYear = `${Number(key.slice(0, 4)) - 1}${key.slice(4)}`.replace(/-02-29$/, '-02-28')
      if (!lastRead.get(`wiki:${key}`)?.ok && due(`wiki:${lastYear}`)) out.push(lastYear)
    }
    const have = counts(day)
    if (have.facts < (games ? LOW.facts : LOW.factsAlone) || (games && have.games < LOW.games)) {
      for (let k = 1; k <= BACK_DAYS; k += 1) { const key = addDays(utc, -k); if (due(`wiki:${key}`)) out.push(key) }
    }
    return [...new Set(out)]
  }

  async function readWikipedia(key: string, day: string) {
    const source = `wiki:${key}`
    try {
      const read = parseDay(await getJson(dayUrl(key)))
      const hookPages = new Map<string, Page>()
      // One at a time, and only for the day that has them: Wikipedia asks for no bursts.
      for (const h of read.hooks.slice(0, 9)) {
        try { const page = pageOf(await getJson(summaryUrl(h.url))); if (page) hookPages.set(h.url, page) } catch { /* without its article a line makes no card */ }
      }
      // An "on this day" for a date that is nearly a year off would only wait.
      const soon = new Set(Array.from({ length: AHEAD_DAYS + 1 }, (_, k) => addDays(day, k).slice(5)))
      const onDay = key.slice(5)
      const thisYear = yearOf(day)
      if (knownIn !== thisYear) { known = []; knownIn = thisYear }
      const entries = makeEntries(read, { onDay, thisYear, extra: known, hookPages })
        .filter((e) => e.type !== 'onthisday' || soon.has(onDay))
      known = [...playPages(read), ...known].slice(0, 600)
      if (!enabled()) return
      const added = add(entries)
      // Nothing in it, or its "did you know" lines without one article: asked again
      // later. What it did give is kept, and is not made twice.
      const whole = read.events.length + read.hooks.length + read.articles.length > 0 && (!read.hooks.length || hookPages.size > 0)
      noteRead(source, whole, added)
      log(`feed deck: ${whole ? 'read' : 'only partly read'} Wikipedia for ${key}, kept ${added}${read.hooks.length ? `, ${hookPages.size} of ${read.hooks.length} "did you know" articles` : ''}`)
    } catch (e) {
      noteRead(source, false, 0)
      log(`feed deck: Wikipedia for ${key} failed: ${e?.message || e}`)
    }
  }

  async function readOwn(day: string) {
    const source = `own:${day}`
    if (!own || !due(source)) return
    try {
      const lines = await own(day)
      const recent = db.prepare("SELECT key FROM deck_shown WHERE key LIKE 'you:%' AND day_key >= ?").all(addDays(day, -4)).map((r) => r.key.split(':')[1])
      if (!enabled()) return
      noteRead(source, true, add(lines.filter((l) => !recent.includes(l.kind)).map((l) => ownEntry(l, day))))
    } catch (e) {
      noteRead(source, false, 0)
      log(`feed deck: no line from his own data: ${e?.message || e}`)
    }
  }

  let filling: Promise<void> | null = null
  let nextPass = 0
  /** Read a little more for the pool. One pass at a time; never throws. */
  function fill(day: string, { reads = READS_A_PASS } = {}): Promise<void> {
    if (filling) return filling
    filling = (async () => {
      await readOwn(day)
      for (let i = 0; getJson && i < reads && enabled(); i += 1) {
        const [next] = wantedDays(day)
        if (!next) break
        await readWikipedia(next, day)
      }
    })().catch((e) => log(`feed deck: ${e?.message || e}`)).finally(() => { filling = null })
    return filling
  }
  /** On the job tick, a pass every ten minutes. */
  function tick(day: string): Promise<void> {
    if (!enabled() || now() < nextPass) return Promise.resolve()
    nextPass = now() + PASS_EVERY_MS
    return fill(day)
  }
  const within = (p: Promise<unknown>, ms: number) => {
    let timer: ReturnType<typeof setTimeout>
    return Promise.race([p, new Promise((r) => { timer = setTimeout(r, ms) })]).finally(() => clearTimeout(timer))
  }
  /** Before an edition: today's own line, and a bounded read when the pool is bare. */
  async function ensure(day: string) {
    if (own && due(`own:${day}`)) await within(readOwn(day), OWN_WAIT_MS)
    const have = counts(day)
    if (getJson && (have.facts < (games ? 3 : 5) || (games && have.games < 3))) await within(fill(day), OPEN_WAIT_MS)
  }

  /**
   * Facts from his topic feeds, written by the Curator in one run for several days, at
   * most once a day and only while few are waiting. A run that fails or is refused for
   * quota is noted and left: the deck does not need it.
   */
  let writing = false
  async function write(day: string): Promise<string> {
    if (writing) return ''
    writing = true
    try { return await writeFacts(day) } finally { writing = false }
  }
  async function writeFacts(day: string): Promise<string> {
    const source = `curator:${day}`
    if (!curator || !enabled() || lastRead.get(source)) return ''
    const waiting = db.prepare("SELECT COUNT(*) AS n FROM deck_pool p JOIN items i ON i.id = p.item_id WHERE p.type = 'fact' AND p.used_at IS NULL AND i.external_id LIKE 'topic:%'").get().n
    if (waiting >= 4) return ''
    const rows = db.prepare(`
      SELECT id, source_id, title, summary, url, topics FROM items
      WHERE source_id LIKE 'topic-%' AND length(summary) >= ? AND url LIKE 'http%' ORDER BY fetched_at DESC LIMIT 120
    `).all(MIN_ARTICLE)
    const used = new Set(db.prepare("SELECT source FROM deck_reads WHERE source LIKE 'article:%'").all().map((r) => r.source.slice(8)))
    // A few from each topic, none offered twice.
    const per = new Map<string, number>()
    const picked: (Article & { id: string })[] = []
    for (const r of rows) {
      if (picked.length >= MAX_ARTICLES || used.has(r.id) || (per.get(r.source_id) || 0) >= 5 || grim(r.title)) continue
      per.set(r.source_id, (per.get(r.source_id) || 0) + 1)
      let site = ''
      try { site = new URL(r.url).hostname.replace(/^www\./, '') } catch { continue }
      picked.push({ id: r.id, title: plain(r.title), text: plain(r.summary), url: r.url, site, topic: parse(r.topics, [])[0] || '' })
    }
    if (picked.length < 3) return ''
    try {
      const { entries, refused } = readWritten(await curator(writerPrompt(picked)), picked)
      if (!enabled()) return ''
      const added = add(entries)
      noteRead(source, true, added)
      for (const p of picked) noteRead(`article:${p.id}`, true, 0)
      if (refused.length) log(`feed deck: refused ${refused.length} written cards: ${[...new Set(refused)].join('; ').slice(0, 400)}`)
      return added ? `Wrote ${added} ${added === 1 ? 'fact' : 'facts and questions'} for the deck.` : ''
    } catch (e) {
      noteRead(source, false, 0)
      log(`feed deck: the Curator wrote no facts (${e?.message || e})`)
      return ''
    }
  }

  /* --------------------------------------------------------------- deal */

  const todaysCards = (day: string) => db.prepare(`
    SELECT c.id, c.type, c.item_id, p.about, p.keys FROM cards c JOIN editions e ON e.id = c.edition_id LEFT JOIN deck_pool p ON p.item_id = c.item_id
    WHERE e.day_key = ? ORDER BY e.seq, c.position
  `).all(day)

  /** The question that brings back a fact he saw a few days ago (never one he disliked or already knew), once a day. */
  function recallFor(day: string): string | null {
    if (db.prepare("SELECT 1 FROM deck_shown WHERE key LIKE 'recall:%' AND day_key = ?").get(day)) return null
    const rows = db.prepare(`
      SELECT i.id, i.data, e.day_key, MAX(s.kind = 'like') AS liked, MAX(s.kind IN ('turned', 'opened')) AS turned
      FROM cards c JOIN editions e ON e.id = c.edition_id JOIN items i ON i.id = c.item_id JOIN signals s ON s.card_id = c.id
      WHERE c.type IN (${marks(FACT_TYPES)}) AND e.day_key BETWEEN ? AND ? AND json_extract(i.data, '$.recall') IS NOT NULL
      GROUP BY c.id HAVING SUM(s.kind = 'dislike') <= SUM(s.kind = 'undislike') AND SUM(s.kind = 'already_knew') = 0
      ORDER BY liked DESC, turned DESC, e.day_key, e.seq, c.position
    `).all(...FACT_TYPES, addDays(day, -RECALL_DAYS.to), addDays(day, -RECALL_DAYS.from))
    for (const r of rows) {
      const key = `recall:${r.id}`
      if (isShown.get(key)) continue
      const recall: Entry = parse(r.data, {}).recall
      if (outdated(recall.data?.question, recall.peopleAsOf, yearOf(day))) continue
      const entry: Entry = { ...recall, id: key, keys: [key], words: '', about: [], goodUntil: day, data: { ...recall.data, learnedOn: r.day_key } }
      if (entryProblem(entry)) continue
      return insert(entry, now()) || db.prepare('SELECT id FROM items WHERE source_id = ? AND external_id = ?').get(`deck:${entry.type}`, key)?.id || null
    }
    return null
  }

  const draftOf = (item: FeedItem): Draft | null => {
    const def = typeForItem(item)
    if (!def || (def.admit && !def.admit(item))) return null
    return { type: def.type, itemId: item.id, reason: null, summary: null, data: def.data(item) }
  }

  /** How many stories an edition asks for. The rest of its slots are the deck's. */
  const storyCount = (kind: 'edition' | 'refresh', mix: FeedMix) => mixOf(kind, mix, games).stories

  /**
   * The day's cards in order: facts and games by quality, what he likes and chance, one
   * kind of game after another, no subject twice in a day, his stories between them.
   * A slot with nothing to fill it goes to something else, so a short pool still deals.
   */
  function deal({ day, kind, mix, stories, scores }: { day: string; kind: 'edition' | 'refresh'; mix: FeedMix; stories: (n: number) => Draft[]; scores: Scores }): Draft[] {
    const want = mixOf(kind, mix, games)
    const pool = ready(day)
    const today = todaysCards(day)
    const taken = new Set<string>()
    const about = new Set<string>(today.flatMap((c) => parse(c.about, [])))
    const mmdd = day.slice(5)
    // An event kept for its own day is not given away by a game a day early.
    const soon = new Set(Array.from({ length: AHEAD_DAYS }, (_, k) => addDays(day, k + 1).slice(5)))
    const kept = new Set(pool.filter((r) => r.type === 'onthisday' && soon.has(r.onDay)).flatMap((r) => r.keys))
    const topicSeen = new Map<string, number>()
    const picked: { draft: Draft; ready: Ready }[] = []

    const score = (r: Ready) => r.quality
      + clamp(r.item.topics.reduce((s, t) => s + (scores.topic.get(t.toLowerCase()) || 0), 0) * 0.4, 1.5)
      - r.item.topics.reduce((s, t) => s + (topicSeen.get(t) || 0), 0) * 0.4
      + chance(`${day}|${r.item.externalId}`) * 0.3
    const free = (r: Ready) => !r.keys.some((k) => taken.has(k) || isShown.get(k)) && !r.about.some((a) => about.has(a))
    function pick(fits: (r: Ready) => boolean): boolean {
      const best = pool.filter((r) => fits(r) && free(r)).map((r) => ({ r, s: score(r) })).sort((a, b) => b.s - a.s || a.r.item.externalId.localeCompare(b.r.item.externalId))
      for (const { r } of best) {
        const draft = draftOf(r.item)
        if (!draft) continue
        picked.push({ draft, ready: r })
        r.keys.forEach((k) => taken.add(k))
        r.about.forEach((a) => about.add(a))
        r.item.topics.forEach((t) => topicSeen.set(t, (topicSeen.get(t) || 0) + 1))
        return true
      }
      return false
    }
    const times = (n: number, fn: () => boolean) => { let left = n; while (left > 0 && fn()) left -= 1; return left }

    // The kinds of game take turns: what he likes and skips, less what he had lately.
    const recent = new Map<string, number>(db.prepare(`
      SELECT c.type, COUNT(*) AS n FROM cards c JOIN editions e ON e.id = c.edition_id WHERE e.day_key >= ? AND c.type IN (${marks(GAME_TYPES)}) GROUP BY c.type
    `).all(addDays(day, -3), ...GAME_TYPES).map((r) => [r.type, r.n]))
    const kindScore = (t: string) => clamp(scores.source.get(`deck:${t}`) || 0, 1) - (recent.get(t) || 0) * 0.35 + chance(`${day}|${kind}|${t}`) * 0.5
    const kinds = [...GAME_TYPES].sort((a, b) => kindScore(b) - kindScore(a))
    const had = new Map<string, number>()
    const pickGame = () => {
      if (!games) return false
      for (const t of [...kinds].sort((a, b) => (had.get(a) || 0) - (had.get(b) || 0))) {
        const ok = pick((r) => r.type === t && !r.keys.some((k) => kept.has(k)))
        if (ok) { had.set(t, (had.get(t) || 0) + 1); return true }
      }
      return false
    }
    const pickFact = () => pick((r) => r.type === 'fact')
    const pickDay = () => pick((r) => r.type === 'onthisday' && r.onDay === mmdd)

    let toPlay = want.games
    const back = games && kind === 'edition' ? recallFor(day) : null
    if (back) {
      const row = ready(day).find((r) => r.itemId === back)
      const draft = row && draftOf(row.item)
      if (draft) { picked.push({ draft, ready: row }); row.keys.forEach((k) => taken.add(k)); had.set(row.type, 1); toPlay -= 1 }
    }
    let short = 0
    short += times(want.onthisday, pickDay)
    short += times(want.you, () => pick((r) => r.type === 'you'))
    short += times(want.facts, pickFact)
    short += times(toPlay, pickGame)
    // What one kind could not fill, another does: games and facts, then today's dates.
    short = times(short, pickGame)
    short = times(short, pickFact)
    short = times(Math.min(short, 2), pickDay) + Math.max(0, short - 2)
    // Nothing of its own to deal: the caller's edition stands as it was.
    if (!picked.length) return []
    const news = stories(want.stories + short)
    // Stories can be short too (every source down): more of the deck, if there is any.
    times(Math.max(0, (kind === 'edition' ? DECK_SIZE : want.facts + want.games + want.stories) - picked.length - news.length), () => pickGame() || pickFact())
    return arrange([...picked.map((p) => p.draft), ...news])
  }

  /** The drafts were written as today's cards (inside the edition's transaction). */
  function dealt(day: string, itemIds: (string | null)[], { first = false } = {}) {
    const at = now()
    const shown = db.prepare('INSERT INTO deck_shown (key, words, item_id, day_key, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(key) DO NOTHING')
    for (const id of itemIds) {
      const row = id && db.prepare('SELECT keys, words FROM deck_pool WHERE item_id = ?').get(id)
      if (!row) continue
      db.prepare('UPDATE deck_pool SET used_at = ? WHERE item_id = ?').run(at, id)
      for (const key of parse(row.keys, [])) shown.run(key, row.words, id, day, at)
    }
    // What else was made from a fact just told can never be dealt: it stops filling the pool.
    db.prepare(`
      UPDATE deck_pool SET used_at = ? WHERE used_at IS NULL AND EXISTS (SELECT 1 FROM json_each(deck_pool.keys) k JOIN deck_shown s ON s.key = k.value)
    `).run(at)
    // A new day: a game he scrolled past and never answered is a weak "not that kind".
    if (first && games) {
      db.prepare(`
        INSERT INTO signals (card_id, kind, value, at)
        SELECT c.id, 'skipped', NULL, ? FROM cards c JOIN editions e ON e.id = c.edition_id
        WHERE e.day_key >= ? AND e.day_key < ? AND c.type IN (${marks(GAME_TYPES)})
          AND EXISTS (SELECT 1 FROM signals s WHERE s.card_id = c.id AND s.kind = 'seen')
          AND NOT EXISTS (SELECT 1 FROM signals s WHERE s.card_id = c.id AND s.kind = 'skipped')
          AND NOT EXISTS (SELECT 1 FROM deck_answers a WHERE a.card_id = c.id)
      `).run(at, addDays(day, -3), day, ...GAME_TYPES)
    }
  }

  /* ------------------------------------------------------------ answers */

  const gameRow = (cardId: string) => db.prepare('SELECT c.id, c.type, c.data, c.item_id, i.data AS item_data FROM cards c LEFT JOIN items i ON i.id = c.item_id WHERE c.id = ?').get(String(cardId))

  /** A game still waiting for its answer: nothing about it may be explained, saved or linked. */
  const isOpen = (cardId: string) => {
    const row = db.prepare('SELECT c.type, a.card_id AS answered FROM cards c LEFT JOIN deck_answers a ON a.card_id = c.id WHERE c.id = ?').get(String(cardId))
    return Boolean(row) && isGame(row.type) && !row.answered
  }

  /** His answer. The first counts; a second, from any device, gets the first one's result. */
  function answer(cardId: string, raw: unknown): { first: boolean; type: string; right: boolean } {
    const row = gameRow(cardId)
    if (!row) throw new DeckError('CARD_NOT_FOUND', 'No such card.', 404)
    const secret = parse(row.item_data, {}).secret
    if (!isGame(row.type) || !secret) throw new DeckError('NOT_A_GAME', 'That card has nothing to answer.')
    const before = db.prepare('SELECT is_right FROM deck_answers WHERE card_id = ?').get(row.id)
    if (before) return { first: false, type: row.type, right: Boolean(before.is_right) }
    const data = parse(row.data, {})
    const given = validAnswer(row.type, data, raw)
    if (!given) throw new DeckError('INVALID_ANSWER', row.type === 'guess' ? 'Answer with a value on the slider.' : 'Answer with one of the choices.')
    const { right, points } = scoreAnswer(row.type, data, secret, given)
    withFeedTransaction(db, () => {
      const at = now()
      db.prepare('INSERT INTO deck_answers (card_id, answer, is_right, points, at) VALUES (?, ?, ?, ?, ?)').run(row.id, JSON.stringify(given), right ? 1 : 0, points, at)
      db.prepare('INSERT INTO signals (card_id, kind, value, at) VALUES (?, ?, NULL, ?)').run(row.id, right ? 'answered_right' : 'answered_wrong', at)
      // From here on the card has a link and says what was true, like any other.
      db.prepare('UPDATE items SET url = ?, summary = ? WHERE id = ?').run(secret.url, secret.why, row.item_id)
    })
    return { first: true, type: row.type, right }
  }

  /** A deck card's fields as a client may see them now. */
  function view(cardId: string, type: string, data: Record<string, any>, itemData: Record<string, any>): Record<string, any> {
    if (!isGame(type)) return data
    const row = db.prepare('SELECT * FROM deck_answers WHERE card_id = ?').get(cardId)
    const secret = itemData?.secret
    if (!row || !secret) return { ...data, result: null }
    const result: GameResult = {
      answer: parse(row.answer, {}) as GameAnswer, right: Boolean(row.is_right), points: row.points,
      truth: secret.value == null ? { choice: secret.choice } : { value: secret.value },
      why: secret.why, ...(secret.values ? { values: secret.values } : {}), at: row.at,
    }
    return { ...data, source: { ...data.source, url: secret.url }, picture: data.picture ? { ...data.picture, creditUrl: secret.creditUrl ?? null } : null, result }
  }

  /* -------------------------------------------------- place, kept, state */

  function setPlace(day: string, cardId: unknown) {
    const card = db.prepare('SELECT c.id FROM cards c JOIN editions e ON e.id = c.edition_id WHERE c.id = ? AND e.day_key = ?').get(String(cardId ?? ''), day)
    if (!card) throw new DeckError('CARD_NOT_FOUND', 'That card is not in today\'s cards.', 404)
    db.prepare('INSERT INTO deck_places (day_key, card_id, at) VALUES (?, ?, ?) ON CONFLICT(day_key) DO UPDATE SET card_id = excluded.card_id, at = excluded.at').run(day, card.id, now())
    return { place: card.id }
  }

  /** The facts he likes now, newest first, filtered by words. */
  function kept(query = ''): string[] {
    const words = fold(query).split(' ').filter(Boolean).slice(0, 8)
    return db.prepare(`
      SELECT c.id, i.title, c.data, s.at FROM cards c JOIN items i ON i.id = c.item_id
        JOIN signals s ON s.id = (SELECT MAX(id) FROM signals x WHERE x.card_id = c.id AND x.kind IN ('like', 'unlike', 'dislike', 'undislike'))
      WHERE c.type IN (${marks(FACT_TYPES)}) AND s.kind = 'like' ORDER BY s.at DESC, s.id DESC
    `).all(...FACT_TYPES).filter((r) => {
      if (!words.length) return true
      const text = fold(`${r.title} ${parse(r.data, {}).story || ''}`)
      return words.every((w) => text.includes(w))
    }).map((r) => r.id)
  }

  function learned(since: number): number {
    const facts = db.prepare(`
      SELECT COUNT(*) AS n FROM (
        SELECT c.item_id FROM signals s JOIN cards c ON c.id = s.card_id
        WHERE c.type IN (${marks(FACT_TYPES)}) AND s.kind IN ('turned', 'like', 'opened') GROUP BY c.item_id HAVING MIN(s.at) >= ?
      )`).get(...FACT_TYPES, since).n
    return facts + db.prepare('SELECT COUNT(*) AS n FROM deck_answers WHERE at >= ?').get(since).n
  }

  /** One thing about tomorrow, without giving it away. */
  function lookForward(day: string): string | null {
    const next = addDays(day, 1)
    const waiting = db.prepare("SELECT i.data FROM deck_pool p JOIN items i ON i.id = p.item_id WHERE p.type = 'onthisday' AND p.used_at IS NULL AND p.on_day = ? ORDER BY p.quality DESC, i.external_id LIMIT 1").get(next.slice(5))
    const year = parse(waiting?.data, {}).card?.year
    if (year) return `Tomorrow: a story from the ${ordinal(Math.ceil(year / 100))} century`
    return db.prepare("SELECT 1 FROM deck_pool WHERE type = 'fact' AND used_at IS NULL LIMIT 1").get() ? `Tomorrow: new facts${games ? ' and games' : ''} at 4:00 AM` : null
  }

  function state(day: string, mix: FeedMix): DeckState {
    const games = db.prepare(`
      SELECT COUNT(*) AS total, COUNT(a.card_id) AS played, COALESCE(SUM(a.is_right), 0) AS right, COALESCE(SUM(a.points), 0) AS points
      FROM cards c JOIN editions e ON e.id = c.edition_id LEFT JOIN deck_answers a ON a.card_id = c.id WHERE e.day_key = ? AND c.type IN (${marks(GAME_TYPES)})
    `).get(day, ...GAME_TYPES)
    return {
      mix,
      place: db.prepare('SELECT card_id FROM deck_places WHERE day_key = ?').get(day)?.card_id ?? null,
      games: { total: games.total, played: games.played, right: games.right, points: games.points },
      run: runsOf(db.prepare('SELECT is_right FROM deck_answers ORDER BY at, rowid').all().map((r) => Boolean(r.is_right))),
      learned: { today: learned(feedDayStart(day, tz)), total: learned(0) },
      kept: kept().length,
      next: lookForward(day),
    }
  }

  // The last few pictures, so a zoom or a second device is not a second fetch.
  const pictures = new Map<string, { bytes: Buffer; ext: string }>()
  /** A card's picture through the guarded fetch. Its address would name the answer, so no client sees it. */
  async function picture(cardId: string) {
    const row = gameRow(cardId)
    const urls: string[] = parse(row?.item_data, {}).pictureUrls || []
    if (!urls.length) throw new DeckError('NO_PICTURE', 'No picture for this card.', 404)
    const have = pictures.get(row.item_id)
    if (have) return have
    for (const url of urls.slice(0, 4)) {
      try {
        const got = await fetchImage(url)
        pictures.set(row.item_id, got)
        if (pictures.size > PICTURES_KEPT) pictures.delete(pictures.keys().next().value)
        return got
      } catch (e) { log(`feed deck: a picture failed (${e?.message || e})`) }
    }
    throw new DeckError('NO_PICTURE', 'Could not load this picture.', 502)
  }

  return { add, fill, tick, ensure, write, storyCount, deal, dealt, answer, isOpen, view, setPlace, kept, state, picture, ready, wantedDays }
}

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`

export type Deck = ReturnType<typeof createDeck>
