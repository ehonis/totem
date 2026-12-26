// The Feed's one business-rule boundary (docs/feed.md). Every write goes through
// here, and every write the owner makes is audited here once. The HTTP adapter
// (feed/http.ts) and the bridge's Curator runner only call it.
//
// The feed ends. The day's first edition is free and unique per day key; every
// other edition is a refresh, reserved against the day's allowance inside one
// IMMEDIATE transaction before anything is fetched or any agent starts, so two
// taps can never both take the last refresh. At 0, nothing here makes a card.
import { randomUUID } from 'node:crypto'

import { addDays } from '../dates/day-keys.ts'
import { selectRoundups } from './roundups.ts'
import { cardType, typeForItem } from './cards/index.ts'
import type { CuratorNotes, FeedItem } from './cards/index.ts'
import { EDITION_SIZE, annotatePrompt, editionPrompt, profilePrompt, promptRunPrompt, readFound, readPicks, readProfile } from './curator.ts'
import { feedDayKey, nextReset } from './day.ts'
import { withFeedTransaction } from './db.ts'
import { computeScores, rankItems, SIGNAL_KINDS } from './rank.ts'
import { CuratorUnavailable } from './curator-run.ts'
import { withWildcard } from './extras/wildcard.ts'
import { fetchPublicImage } from './taste/images.ts'
import { createBriefs } from './briefs.ts'
import { fetchReadable } from './reader.ts'
import { FEED_SOURCES, readFeedSource } from './sources.ts'
import type { FeedSource } from './sources.ts'
import { DeckError } from './deck/service.ts'
import type { Deck } from './deck/service.ts'
import { arrange, groupOf } from './deck/mix.ts'
import { DEFAULT_MIX, isMix } from '../web/src/feed/deck.ts'
import type { FeedMix } from '../web/src/feed/types.ts'
import { MERGED_KINDS, REPEAT_WINDOW_MS, findRepeat, withAlsoOn } from './sources/dedupe.ts'

export const DEFAULT_REFRESHES = 5
export const MAX_REFRESHES = 20
const INGEST_EVERY_MS = 30 * 60_000
/** A source that failed is tried again sooner, so a blip at 4am does not empty the morning. */
const INGEST_RETRY_MS = 2 * 60_000
const CANDIDATES_FOR_CURATOR = 30
const PER_SOURCE = 3
// Cards made of several items (no item of their own): the taste card's second slot goes before the first.
const BUNDLED_TYPES = new Set(['roundup', 'trending', 'digest'])
const PROFILE_EVERY_DAYS = 7
const RATING_KINDS = new Set(['like', 'unlike', 'dislike', 'undislike', 'less_topic', 'too_long', 'already_knew'])

export class FeedError extends Error {
  code: string
  status: number
  constructor(code: string, message: string, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}

export interface Curator {
  /** Whether the Curator totem is switched on (its job's `enabled`). */
  enabled: () => boolean | Promise<boolean>
  /** One agent run through runAgent, with its own timeoutMs. `web`: the run may search the web. */
  run: (prompt: string, opts: { web: boolean; purpose: string }) => Promise<string>
}

interface Ctx { actor?: string; auth?: string }

/** Titles that may go in a prompt: not a line about his own week, nor a game's question, which says nothing of his taste. */
const NOT_HIS_OWN = "COALESCE(i.source_id, '') NOT IN ('deck:you', 'deck:quiz', 'deck:guess', 'deck:duel', 'deck:spot')"

const parse = (s: string, fallback: any) => { try { return JSON.parse(s) } catch { return fallback } }

function rowToItem(r: any): FeedItem {
  return {
    id: r.id, sourceId: r.source_id, externalId: r.external_id, kind: r.kind, title: r.title,
    summary: r.summary ?? null, url: r.url ?? null, author: r.author ?? null, topics: parse(r.topics, []),
    minutes: r.minutes ?? null, data: parse(r.data, {}), publishedAt: r.published_at ?? null, fetchedAt: r.fetched_at,
  }
}

export function createFeedService({
  db,
  actionLog = null,
  tz,
  now = () => Date.now(),
  fetchImpl = globalThis.fetch,
  sources = FEED_SOURCES,
  curator = null,
  autoSummary = false,
  fetchImage = fetchPublicImage,
  // Never the injected fetch: the reader connects only through its own pinned lookup.
  readerFetch = (url: string) => fetchReadable(url),
  onSourceRun = (_: { source: string; ok: boolean; error?: string; status?: number; code?: string }) => {},
  onEditionReady = (_: { day: string; cards: number }) => {},
  log = (..._: any[]) => {},
  // What the owner asked for on each card (feed/extras/): explanations, key points, saves.
  cardExtras = null as ((cardId: string) => unknown) | null,
  taste = null,
  deck = null,
}: {
  db: any
  actionLog?: any
  tz: string
  now?: () => number
  fetchImpl?: typeof fetch
  /** The sources, or a function giving them now (the Feed's own sources switch on and off: feed/sources/). */
  sources?: FeedSource[] | (() => FeedSource[])
  curator?: Curator | null
  autoSummary?: boolean
  fetchImage?: typeof fetchPublicImage
  readerFetch?: (url: string) => Promise<any>
  /** A source read finished. `status` 409 means it is not set up (nothing to sign in to yet), not failing. */
  onSourceRun?: (run: { source: string; ok: boolean; error?: string; status?: number; code?: string }) => void
  /** The 4am Curator run built the day's edition (the optional "edition ready" push). */
  onEditionReady?: (edition: { day: string; cards: number }) => void
  log?: (...args: any[]) => void
  cardExtras?: ((cardId: string) => unknown) | null
  /** Taste training (feed/taste/service.ts): its cards join editions written here, never their own. */
  taste?: { draftsFor: (kind: 'edition' | 'refresh' | 'prompt', dayKey: string) => any[]; curatorStep: () => Promise<string> } | null
  /** The daily deck (feed/deck/service.ts): facts and games among the stories. Without it an edition is stories alone. */
  deck?: Deck | null
}) {
  if (!db) throw new TypeError('createFeedService requires db')
  if (!tz) throw new TypeError('createFeedService requires tz')
  const allSources = (): FeedSource[] => (typeof sources === 'function' ? sources() : sources)
  /** Item kinds that only reach a card bundled (headlines, repos, newsletters), never one each. */
  const bundledKinds = () => [...new Set(['headline', ...allSources().filter((s) => s.roundup).map((s) => s.itemKind)])]
  let busy: Promise<unknown> | null = null

  const audit = (action: string, ctx: Ctx = {}, extra: Record<string, unknown> = {}) => {
    actionLog?.record?.({ action, actor: ctx.actor || 'owner', channel: 'web', status: 'ok', ...(ctx.auth ? { detail: { auth: ctx.auth, ...((extra.detail as object) || {}) } } : {}), ...extra })
  }

  /**
   * Today's Feed day. The latest day ever seen is kept, so a clock set back across
   * 4am cannot make an allowance that already applied look like tomorrow's (F10).
   */
  const today = () => {
    const day = feedDayKey(now(), tz)
    if (day > seenDay()) putSetting('seenDay', day)
    return day
  }
  const seenDay = (): string => {
    const v = getSetting('seenDay', '')
    return typeof v === 'string' ? v : ''
  }

  /* ----------------------------------------------------------- settings */

  const getSetting = (key: string, fallback: any) => {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
    return row ? parse(row.value, fallback) : fallback
  }
  const putSetting = (key: string, value: unknown) =>
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value))

  const enabled = () => getSetting('enabled', false) === true
  /** How much of a day is fun and how much is news. It applies from the next edition built. */
  const mix = (): FeedMix => { const m = getSetting('mix', DEFAULT_MIX); return isMix(m) ? m : DEFAULT_MIX }

  /** Refreshes allowed on a day: the latest allowance that took effect on or before it. */
  function allowance(dayKey: string): number {
    const row = db.prepare('SELECT per_day FROM refresh_allowance WHERE effective_day <= ? ORDER BY effective_day DESC LIMIT 1').get(dayKey)
    return row ? row.per_day : DEFAULT_REFRESHES
  }

  function pendingAllowance(dayKey: string) {
    const row = db.prepare('SELECT effective_day, per_day FROM refresh_allowance WHERE effective_day > ? ORDER BY effective_day ASC LIMIT 1').get(dayKey)
    return row ? { perDay: row.per_day, from: row.effective_day } : null
  }

  function settings() {
    const day = today()
    return { enabled: enabled(), refreshesPerDay: allowance(day), pending: pendingAllowance(day), mix: mix() }
  }

  function updateSettings(patch: { enabled?: unknown; refreshesPerDay?: unknown; mix?: unknown }, ctx: Ctx = {}) {
    const day = today()
    withFeedTransaction(db, () => {
      if (patch.enabled !== undefined) {
        if (typeof patch.enabled !== 'boolean') throw new FeedError('INVALID_SETTING', 'enabled must be true or false.')
        putSetting('enabled', patch.enabled)
      }
      if (patch.mix !== undefined) {
        if (!isMix(patch.mix)) throw new FeedError('INVALID_SETTING', 'mix must be fun, balanced or news.')
        putSetting('mix', patch.mix)
      }
      if (patch.refreshesPerDay !== undefined) {
        const n = patch.refreshesPerDay
        if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > MAX_REFRESHES) throw new FeedError('INVALID_SETTING', `Refreshes per day must be a whole number from 0 to ${MAX_REFRESHES}.`)
        // A change applies from the next Feed day, never today: today's count stays
        // what it was when the day began (docs/feed.md → Refreshes). "Today" is the
        // latest day ever seen, so a clock set back never rewrites a day that began.
        const base = seenDay() > day ? seenDay() : day
        db.prepare('DELETE FROM refresh_allowance WHERE effective_day > ?').run(base)
        if (n !== allowance(base)) db.prepare('INSERT INTO refresh_allowance (effective_day, per_day) VALUES (?, ?)').run(addDays(base, 1), n)
      }
    })
    audit('feed.settings', ctx, { target: 'feed', summary: [
      patch.enabled !== undefined ? `feed ${patch.enabled ? 'on' : 'off'}` : '',
      patch.refreshesPerDay !== undefined ? `${patch.refreshesPerDay} refreshes a day from tomorrow` : '',
      patch.mix !== undefined ? `mix: ${patch.mix}` : '',
    ].filter(Boolean).join(', ') })
    return settings()
  }

  function refreshState() {
    const day = today()
    const perDay = allowance(day)
    const used = db.prepare('SELECT COUNT(*) AS n FROM refreshes WHERE day_key = ?').get(day).n
    return { perDay, used, left: Math.max(0, perDay - used), nextReset: nextReset(now(), tz) }
  }

  function requireOn() {
    if (!enabled()) throw new FeedError('FEED_OFF', 'The Feed is off. Turn it on in Settings → Feed.', 409)
  }

  /* ------------------------------------------------------------- ingest */

  const insertItem = db.prepare(`
    INSERT INTO items (id, source_id, external_id, kind, title, summary, url, author, topics, minutes, data, published_at, fetched_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (source_id, external_id) DO NOTHING
  `)
  const sameUrl = db.prepare("SELECT id, source_id, EXISTS (SELECT 1 FROM cards c WHERE c.item_id = items.id) AS carded FROM items WHERE url = ? AND source_id NOT LIKE 'deck:%'")
  const itemExists = db.prepare('SELECT 1 FROM items WHERE source_id = ? AND external_id = ?')

  const recentForRepeats = db.prepare("SELECT id, source_id, kind, title, url, data, EXISTS (SELECT 1 FROM cards c WHERE c.item_id = items.id) AS carded FROM items WHERE kind IN ('post', 'video', 'read') AND fetched_at >= ? ORDER BY fetched_at DESC LIMIT 500")

  function storeItem(raw: Omit<FeedItem, 'id' | 'fetchedAt'>, at: number): string | null {
    // Only an item that can still be dealt (its source is on) or already was counts as
    // the first: a waiting item from a source since switched off never reaches a card,
    // so a repeat dropped or merged behind it would vanish with it (#476 F15).
    let activeIds: Set<string> | null = null
    const active = () => (activeIds ||= new Set(allSources().map((src) => src.id)))
    const live = (r) => Boolean(r.carded) || active().has(r.source_id)
    // The same link from two sources is one item (HN's AI and front-page lists overlap).
    if (raw.url && !bundledKinds().includes(raw.kind) && sameUrl.all(raw.url).some(live)) return null
    // The same take from another source (a post and the video about it) is one card:
    // the first keeps its place and links the repeat (feed/sources/dedupe.ts).
    if (raw.sourceId !== 'prompt' && MERGED_KINDS.has(raw.kind) && !itemExists.get(raw.sourceId, raw.externalId)) {
      const recent = recentForRepeats.all(at - REPEAT_WINDOW_MS)
        .filter(live)
        .map((r) => ({ id: r.id, sourceId: r.source_id, kind: r.kind, title: r.title, url: r.url, data: parse(r.data, {}) }))
      const first = findRepeat(raw, recent)
      if (first) {
        const merged = withAlsoOn(first.data, raw)
        if (merged !== first.data) db.prepare('UPDATE items SET data = ? WHERE id = ?').run(JSON.stringify(merged), first.id)
        return null
      }
    }
    const id = randomUUID()
    const r = insertItem.run(id, raw.sourceId, raw.externalId, raw.kind, raw.title, raw.summary, raw.url, raw.author,
      JSON.stringify(raw.topics || []), raw.minutes, JSON.stringify(raw.data || {}), raw.publishedAt, at)
    return r.changes ? id : null
  }

  /**
   * Read every source not read in the last half hour, all at once (one slow source
   * no longer holds up the rest). Never throws; a source that fails is reported.
   */
  // After a failure, when a source is next tried (in memory; a restart falls back to
  // `retryDelay` with one failure). A slow source (YouTube, X) backs off from 15 minutes,
  // doubling up to its own schedule, and waits its whole schedule after a 429, so an X
  // that refuses is asked a few times a day, not every two minutes. A source that is not
  // set up (409) is tried again within the hour, in case it has been since.
  const failures = new Map<string, { count: number; nextAt: number }>()
  function retryDelay(source, count: number, status?: number) {
    const every = source.everyMs || INGEST_EVERY_MS
    if (status === 409) return Math.min(every, 60 * 60_000)
    if (!source.tick) return INGEST_RETRY_MS
    if (status === 429) return every
    return Math.min(every, 15 * 60_000 * 2 ** Math.min(10, Math.max(0, count - 1)))
  }

  async function ingest({ force = false, tick = false } = {}) {
    const at = now()
    // A tick source (slow to read: many channels, a few X pages) is read only on the job tick.
    const due = allSources().filter((source) => {
      if (Boolean(source.tick) !== tick) return false
      if (force) return true
      const last = db.prepare('SELECT last_at, ok FROM ingest_runs WHERE source_id = ?').get(source.id)
      if (!last) return true
      if (last.ok) return at - last.last_at >= (source.everyMs || INGEST_EVERY_MS)
      const failed = failures.get(source.id)
      return at >= (failed ? failed.nextAt : last.last_at + retryDelay(source, 1))
    })
    const results = await Promise.allSettled(due.map((source) => readFeedSource(source, fetchImpl)))
    let added = 0
    due.forEach((source, i) => {
      const result = results[i]
      if (result.status === 'fulfilled') {
        const maxAge = source.maxAgeDays * 86_400_000
        let n = 0
        withFeedTransaction(db, () => {
          for (const item of result.value) {
            if (item.publishedAt && at - item.publishedAt > maxAge) continue
            if (storeItem(item, at)) n += 1
          }
          db.prepare('INSERT INTO ingest_runs (source_id, last_at, ok, error, added) VALUES (?, ?, 1, NULL, ?) ON CONFLICT(source_id) DO UPDATE SET last_at = excluded.last_at, ok = 1, error = NULL, added = excluded.added').run(source.id, at, n)
        })
        added += n
        failures.delete(source.id)
        onSourceRun({ source: source.id, ok: true })
      } else {
        const e: any = result.reason
        const error = String(e?.message || e).slice(0, 300)
        const status = Number(e?.status) || undefined
        const count = (failures.get(source.id)?.count || 0) + 1
        failures.set(source.id, { count, nextAt: at + retryDelay(source, count, status) })
        db.prepare('INSERT INTO ingest_runs (source_id, last_at, ok, error, added) VALUES (?, ?, 0, ?, 0) ON CONFLICT(source_id) DO UPDATE SET last_at = excluded.last_at, ok = 0, error = excluded.error, added = 0').run(source.id, at, error)
        onSourceRun({ source: source.id, ok: false, error, status, ...(e?.code ? { code: String(e.code) } : {}) })
        log(`feed: ${source.id} failed: ${error}`)
      }
    })
    return { added }
  }

  const briefs = autoSummary && curator ? createBriefs({ db, curator, enabled, today, now, log, audit }) : null

  let prepareAfter = 0
  async function ingestAndPrepareEdition() {
    const result = await ingest({ tick: true })
    // The deck's pool is filled here, ahead of the day it is for.
    await deck?.tick(today())
    // With automatic briefs on, have the free edition ready before the first
    // visit. A scheduled Curator still gets first choice of the day's cards.
    if (briefs && enabled() && now() >= prepareAfter && freeEditionOpen(today())) {
      prepareAfter = now() + INGEST_RETRY_MS
      if (!await curator.enabled() && enabled()) await openEdition({ actor: 'system' })
    }
    // Facts written with a model: only where automatic briefs already may (or on the
    // Curator's own run), and nothing waits on them.
    if (deck && briefs && enabled() && !await curator.enabled()) void deck.write(today()).catch((e) => log(`feed deck: ${e?.message || e}`))
    return result
  }

  // A slow source can outlast the 30-second tick.
  let tickBusy: Promise<{ added: number }> | null = null
  function ingestTick() {
    if (!enabled()) return Promise.resolve({ added: 0 })
    briefs?.drain()
    if (tickBusy) return tickBusy
    tickBusy = ingestAndPrepareEdition().finally(() => { tickBusy = null })
    return tickBusy
  }

  /** The last read of each named source, for Settings. */
  function sourceRuns(ids: string[]) {
    const out: Record<string, { lastAt: number; ok: boolean; error: string | null; added: number }> = {}
    for (const id of ids) {
      const row = db.prepare('SELECT last_at, ok, error, added FROM ingest_runs WHERE source_id = ?').get(id)
      if (row) out[id] = { lastAt: row.last_at, ok: Boolean(row.ok), error: row.error || null, added: row.added }
    }
    return out
  }

  /* ---------------------------------------------------------- ranking */

  function signalRows() {
    return db.prepare(`
      SELECT s.card_id AS cardId, s.kind, s.at, i.source_id AS sourceId, i.author, i.topics
      FROM signals s JOIN cards c ON c.id = s.card_id LEFT JOIN items i ON i.id = c.item_id
      WHERE s.kind NOT IN ('seen', 'dwell')
      ORDER BY s.at, s.id
    `).all().map((r) => ({ ...r, topics: parse(r.topics || '[]', []) }))
  }

  const scores = () => computeScores(signalRows(), now())

  /** Items that may still become a card, best first. */
  function candidates(): FeedItem[] {
    const at = now()
    const bundled = bundledKinds()
    const rows = db.prepare(`
      SELECT i.* FROM items i
      WHERE i.kind NOT IN (${bundled.map(() => '?').join(', ')}) AND i.source_id NOT LIKE 'deck:%' AND NOT EXISTS (SELECT 1 FROM cards c WHERE c.item_id = i.id)
      ORDER BY i.fetched_at DESC LIMIT 400
    `).all(...bundled).map(rowToItem)
    // Only the sources switched on now (and what a prompt found): turning a source off
    // takes its waiting items off the next edition at once.
    const active = new Map(allSources().map((src) => [src.id, src]))
    const fresh = rows.filter((item) => {
      const source = active.get(item.sourceId)
      if (!source && item.sourceId !== 'prompt') return false
      const maxAge = (source?.maxAgeDays || 3) * 86_400_000
      const def = typeForItem(item)
      return def && (def.admit ? def.admit(item) : true) && at - (item.publishedAt || item.fetchedAt) <= maxAge
    })
    return rankItems(fresh, scores(), { now: at, salienceOf: (i) => active.get(i.sourceId)?.salience ?? 50 })
  }

  /** At most `perSource` from any one source, in rank order. */
  function varied(items: FeedItem[], count: number, perSource = PER_SOURCE) {
    const out: FeedItem[] = []
    if (count <= 0) return out
    const per = new Map<string, number>()
    for (const item of items) {
      const n = per.get(item.sourceId) || 0
      if (n >= perSource) continue
      per.set(item.sourceId, n + 1)
      out.push(item)
      if (out.length >= count) break
    }
    return out
  }

  /* ------------------------------------------------------- building cards */

  interface Draft { type: string; itemId: string | null; reason: string | null; summary: string | null; data: Record<string, unknown> }

  // A repeat from another source is a link on its card, never a second card
  // (feed/sources/dedupe.ts). The item holds the links; a card's data carries them too.
  function keepAlsoOn(data: Record<string, unknown>, itemData: Record<string, any> | null | undefined) {
    if (Array.isArray(itemData?.alsoOn) && itemData.alsoOn.length) data.alsoOn = itemData.alsoOn.slice(0, 3)
    return data
  }

  function draftFor(item: FeedItem, notes: CuratorNotes = {}): Draft | null {
    const def = typeForItem(item)
    if (!def || (def.admit && !def.admit(item, notes))) return null
    const data = keepAlsoOn(def.data(item, notes), item.data)
    return { type: def.type, itemId: item.id, reason: notes.reason || null, summary: notes.summary || item.summary || null, data }
  }

  function roundupDrafts(): Draft[] {
    return selectRoundups(db, allSources(), today(), now(), rowToItem).map(({ type, ...data }) => ({
      type: String(type), itemId: null, reason: null, summary: typeof data.summary === 'string' ? data.summary : null, data,
    }))
  }

  function examples() {
    const rows = db.prepare(`
      SELECT s.kind, COALESCE(i.title, '') AS title FROM signals s JOIN cards c ON c.id = s.card_id LEFT JOIN items i ON i.id = c.item_id
      WHERE s.kind IN ('like', 'dislike') AND i.title IS NOT NULL AND ${NOT_HIS_OWN} ORDER BY s.at DESC LIMIT 40
    `).all()
    const take = (kind) => [...new Set(rows.filter((r) => r.kind === kind).map((r) => r.title))].slice(0, 5) as string[]
    return { liked: take('like'), disliked: take('dislike') }
  }

  function profileText(): string {
    return db.prepare('SELECT text FROM taste_profile ORDER BY id DESC LIMIT 1').get()?.text || ''
  }

  function rankedDrafts(ups = roundupDrafts(), pool = candidates()): Draft[] {
    const singles = varied(pool, EDITION_SIZE - ups.length).map((i) => draftFor(i)).filter(Boolean)
    const lead = String(ups[0]?.data.sourceId).startsWith('topic-') ? ups.splice(0, 1) : []
    return [...lead, ...withWildcard(singles, pool, scores()), ...ups]
  }

  /** The Curator's picks from the pool, or null when it fails or picks too few. */
  async function curatorPicks(pool: FeedItem[], count: number): Promise<Draft[] | null> {
    try {
      const reply = await curator.run(editionPrompt({ candidates: pool, profile: profileText(), examples: examples(), count }), { web: false, purpose: 'edition' })
      const byId = new Map(pool.map((i) => [i.id, i]))
      const picks = readPicks(reply, byId.keys(), count)
      const drafts = picks.map((p) => draftFor(byId.get(p.id), p.notes)).filter(Boolean)
      if (drafts.length >= Math.min(3, pool.length, count)) {
        for (const p of picks) if (p.notes.topics?.length) mergeTopics(p.id, p.notes.topics)
        return drafts
      }
      log('feed: the Curator picked too few cards; ranking alone')
    } catch (e) {
      log(`feed: the Curator failed (${e?.message || e}); ranking alone`)
    }
    return null
  }

  async function curatedDrafts(kind: 'edition' | 'refresh'): Promise<{ drafts: Draft[]; curated: boolean }> {
    if (deck) {
      const pool = varied(candidates(), CANDIDATES_FOR_CURATOR, 8)
      const picks = pool.length ? await curatorPicks(pool, deck.storyCount(kind, mix())) : null
      const drafts = dealtDrafts(kind, picks || [])
      return { drafts, curated: Boolean(picks) }
    }
    const ups = roundupDrafts()
    const count = EDITION_SIZE - ups.length
    const pool = varied(candidates(), CANDIDATES_FOR_CURATOR, 8)
    if (!pool.length || count <= 0) return { drafts: ups, curated: false }
    const picks = await curatorPicks(pool, count)
    if (picks) return { drafts: [...withWildcard(picks, pool, scores()), ...ups], curated: true }
    return { drafts: rankedDrafts(ups, pool), curated: false }
  }

  /**
   * A deck's few stories: up to half of them bundles (a topic roundup first), the rest
   * single cards, the Curator's picks before the ranking's. Either makes up for the other.
   */
  function storyDrafts(count: number, picks: Draft[]): Draft[] {
    if (count <= 0) return []
    const ups = roundupDrafts()
    const pool = candidates()
    const chosen = new Set(picks.map((d) => d.itemId))
    const more = varied(pool.filter((i) => !chosen.has(i.id)), count).map((i) => draftFor(i)).filter(Boolean)
    const singles = [...picks, ...more]
    const bundles = Math.min(ups.length, Math.max(Math.floor(count / 2), count - singles.length))
    return [...ups.slice(0, bundles), ...withWildcard(singles.slice(0, count - bundles), pool, scores())]
  }

  /** The day's cards with the deck's facts and games among them, or an edition of stories when the deck has none. */
  function dealtDrafts(kind: 'edition' | 'refresh', picks: Draft[] = []): Draft[] {
    const drafts = deck ? deck.deal({ day: today(), kind, mix: mix(), stories: (n) => storyDrafts(n, picks), scores: scores() }) : []
    return drafts.length ? drafts : rankedDrafts()
  }

  function mergeTopics(itemId: string, topics: string[]) {
    const row = db.prepare('SELECT topics FROM items WHERE id = ?').get(itemId)
    if (!row) return
    const merged = [...new Set([...parse(row.topics, []), ...topics])].slice(0, 6)
    db.prepare('UPDATE items SET topics = ? WHERE id = ?').run(JSON.stringify(merged), itemId)
  }

  /**
   * Taste cards join an edition that has cards of its own (never make one, so none
   * at 0 refreshes): the first after the third card, the second before the roundups.
   */
  function withTaste(dayKey: string, kind: string, drafts: Draft[]): Draft[] {
    if (!taste || !drafts.length) return drafts
    const extra = taste.draftsFor(kind as 'edition' | 'refresh' | 'prompt', dayKey)
    if (!extra.length) return drafts
    if (deck && drafts.some((d) => groupOf(d.type) !== 'news')) {
      // In a deck they are stories: each takes one's slot, and at least half the stories stay.
      const stories = drafts.filter((d) => groupOf(d.type) === 'news')
      const out = new Set(stories.slice(stories.length - Math.min(extra.length, Math.floor(stories.length / 2))))
      return arrange([...drafts.filter((d) => !out.has(d)), ...extra])
    }
    const out = [...drafts]
    out.splice(Math.min(3, out.length), 0, extra[0])
    if (extra[1]) {
      // Before the first bundled card (a roundup, trending, the digest), not only a roundup (#476 r5 N5).
      const firstRoundup = out.findIndex((d, i) => BUNDLED_TYPES.has(d.type) && (i > 0 || !String(d.data.sourceId).startsWith('topic-')))
      out.splice(firstRoundup < 0 ? out.length : firstRoundup, 0, extra[1])
    }
    return out
  }

  /** Write an edition and its cards. `seq` 0 is the day's free edition (UNIQUE per day). */
  function writeEdition(dayKey: string, seq: number | null, kind: string, sourceDrafts: Draft[], { curated = false, prompt = null as string | null } = {}) {
    const drafts = withTaste(dayKey, kind, sourceDrafts)
    const id = randomUUID()
    const at = now()
    const n = seq ?? (db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM editions WHERE day_key = ?').get(dayKey).n)
    db.prepare('INSERT INTO editions (id, day_key, seq, kind, prompt, curated, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, dayKey, n, kind, prompt, curated ? 1 : 0, at)
    const insert = db.prepare('INSERT INTO cards (id, edition_id, position, type, item_id, reason, summary, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    drafts.forEach((d, position) => insert.run(randomUUID(), id, position, d.type, d.itemId, d.reason, d.summary, JSON.stringify(d.data), at))
    deck?.dealt(dayKey, drafts.map((d) => d.itemId), { first: n === 0 })
    return id
  }

  /**
   * The first time a card is shown (its first `seen` or `opened`), the source it
   * came from may act on it: the newsletter digest archives what it showed, so
   * nothing leaves the inbox before the owner has had the card in front of him.
   * Never awaited, never fails the signal; audited once here.
   */
  function afterShown(card: { type: string; data: Record<string, any> }) {
    const source = allSources().find((s) => s.id === card.data?.sourceId)
    if (!source?.afterShown) return
    Promise.resolve().then(() => source.afterShown([card])).then((n) => {
      if (Number(n) > 0) audit('feed.source.after', { actor: 'system' }, { target: `feed:${source.id}`, summary: source.id === 'newsletters' ? `archived ${n} newsletter${n === 1 ? '' : 's'} shown in the digest` : `${source.id}: ${n}` })
    }, (e) => log(`feed: ${source.id} after-shown failed: ${e?.message || e}`))
  }

  const firstEdition = (dayKey: string) => db.prepare('SELECT * FROM editions WHERE day_key = ? AND seq = 0').get(dayKey)

  /**
   * Whether the day's free edition may still be built: only while the day has no
   * edition of any kind and no refresh was taken. Once he has spent a refresh (a
   * prompt on a morning whose sources were down, say), a free edition later that
   * day would be cards past the allowance, so there is none (docs/feed.md → Refreshes).
   */
  const freeEditionOpen = (dayKey: string) =>
    !db.prepare('SELECT 1 FROM editions WHERE day_key = ? LIMIT 1').get(dayKey)
    && !db.prepare('SELECT 1 FROM refreshes WHERE day_key = ? LIMIT 1').get(dayKey)

  /** Exclusive through commit. The automatic briefs can run while another edition builds. */
  async function exclusive<T>(fn: () => Promise<T>, { wait = false } = {}): Promise<T> {
    while (busy) {
      if (!wait) throw new FeedError('FEED_BUSY', 'The Feed is already getting cards. Try again in a moment.', 409)
      await busy.catch(() => {})
    }
    const run = fn()
    busy = run
    try {
      return await run
    } finally {
      if (busy === run) busy = null
      briefs?.drain()
    }
  }

  /**
   * The day's free edition, built once per Feed day from ranking alone (no model,
   * so opening never waits on an agent). Idempotent: a second call returns it.
   * The answer is read after the build lets go, so it never says `building`.
   */
  async function openEdition(ctx: Ctx = {}) {
    requireOn()
    if (freeEditionOpen(today())) {
      await exclusive(async () => {
        // The day is read inside the build: one that began at 03:59 builds for the
        // day it finishes in, or not at all.
        const day = today()
        if (!enabled() || !freeEditionOpen(day)) return
        await ingest()
        if (deck) await deck.ensure(day)
        const drafts = dealtDrafts('edition')
        // Nothing to show (every source failed, or a fresh install with nothing read
        // yet): no edition is written, so the next open tries again, still free.
        if (!enabled() || !drafts.length || today() !== day) return
        let wrote = false
        withFeedTransaction(db, () => {
          if (freeEditionOpen(day)) { writeEdition(day, 0, 'edition', drafts); wrote = true }
        })
        if (wrote) {
          audit('feed.edition', ctx, { target: `feed:${day}`, summary: `today's edition, ${drafts.length} cards` })
        }
      }, { wait: true })
    }
    return state()
  }

  /** Take one of today's refreshes, or refuse. The only way a refresh is counted. */
  function reserve(kind: 'refresh' | 'prompt', prompt: string | null) {
    return withFeedTransaction(db, () => {
      const day = today()
      const used = db.prepare('SELECT COUNT(*) AS n FROM refreshes WHERE day_key = ?').get(day).n
      if (used >= allowance(day)) throw new FeedError('NO_REFRESHES_LEFT', 'No refreshes left today. A new edition comes at 4:00 AM.', 429)
      const id = randomUUID()
      db.prepare("INSERT INTO refreshes (id, day_key, kind, prompt, status, at) VALUES (?, ?, ?, ?, 'reserved', ?)").run(id, day, kind, prompt, now())
      return { id, day }
    })
  }

  const release = (id: string) => db.prepare("DELETE FROM refreshes WHERE id = ? AND status = 'reserved'").run(id)

  /** Cards of today's editions nobody touched become a weak "not today". */
  function markRerolled(day: string) {
    const at = now()
    db.prepare(`
      INSERT INTO signals (card_id, kind, value, at)
      SELECT c.id, 'reroll', NULL, ? FROM cards c JOIN editions e ON e.id = c.edition_id
      WHERE e.day_key = ? AND c.item_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM signals s WHERE s.card_id = c.id AND s.kind != 'seen' AND s.kind != 'dwell')
    `).run(at, day)
  }

  /** Saved prompts are at most this long; a prompt saved from the box is cut to it. */
  const PROMPT_SAVE_MAX = 120
  const MAX_SAVED_PROMPTS = 12

  /** Ask the Curator; an install with no Claude account is told so, as a 409. */
  async function askCurator(prompt: string, opts: { web: boolean; purpose: string }) {
    try {
      return await curator.run(prompt, opts)
    } catch (e) {
      if (e instanceof CuratorUnavailable) throw new FeedError('NO_CURATOR', e.message, 409)
      throw e
    }
  }

  /**
   * A refresh: ~10 new cards for one of today's refreshes, or (with `prompt`) cards
   * for what he asked, found with the agent's web search. Every refresh is reserved
   * before anything is fetched or run, and refused at 0; there is no free path here.
   * A build that finds nothing, fails, or ends after 4am gives the refresh back.
   */
  async function refresh({ prompt = null as string | null, save = false } = {}, ctx: Ctx = {}) {
    requireOn()
    const text = prompt == null ? null : String(prompt).replace(/\s+/g, ' ').trim().slice(0, 300)
    if (prompt != null && !text) throw new FeedError('EMPTY_PROMPT', 'Say what you want to see.')
    if (text && !curator) throw new FeedError('NO_CURATOR', 'Asking needs a Claude account set up in Settings → Providers.', 409)
    const saveText = text && save ? text.slice(0, PROMPT_SAVE_MAX) : null
    // Checked before anything is reserved, so a full list never costs a refresh.
    if (saveText && !db.prepare('SELECT 1 FROM prompts WHERE text = ?').get(saveText)
      && db.prepare('SELECT COUNT(*) AS n FROM prompts').get().n >= MAX_SAVED_PROMPTS) {
      throw new FeedError('TOO_MANY_PROMPTS', 'Twelve saved prompts at most. Remove one first.')
    }
    let day = ''
    await exclusive(async () => {
      const reserved = reserve(text ? 'prompt' : 'refresh', text)
      day = reserved.day
      let committed = false
      try {
        let drafts: Draft[] = []
        let curated = false
        if (text) {
          const reply = await askCurator(promptRunPrompt({ prompt: text, profile: profileText(), examples: examples() }), { web: true, purpose: 'prompt' })
          drafts = withFeedTransaction(db, () => readFound(reply).map((found) => {
            const raw = {
              sourceId: 'prompt', externalId: found.url, kind: found.type, title: found.title, summary: found.notes.summary || null,
              url: found.url, author: found.author, topics: found.notes.topics || [], minutes: found.notes.minutes ?? null,
              data: found.type === 'post' ? { text: found.notes.summary || found.title, platform: found.source } : { site: found.source },
              publishedAt: null,
            }
            const itemId = storeItem(raw, now())
              || db.prepare("SELECT id FROM items WHERE source_id = 'prompt' AND external_id = ?").get(found.url)?.id
              || sameUrl.get(found.url)?.id
            const item = itemId ? rowToItem(db.prepare('SELECT * FROM items WHERE id = ?').get(itemId)) : null
            return item ? draftFor(item, found.notes) : null
          }).filter(Boolean))
          curated = true
        } else {
          await ingest()
          const built = (await curator?.enabled()) ? await curatedDrafts('refresh') : { drafts: dealtDrafts('refresh'), curated: false }
          drafts = built.drafts
          curated = built.curated
        }
        if (!drafts.length) {
          throw new FeedError('NOTHING_NEW', text ? 'Nothing good turned up for that. Your refresh was not used.' : 'Nothing new yet. Your refresh was not used.', 404)
        }
        // A build that began before 4am and ended after it is not written under a day
        // that is over (its cards would vanish on the next read): the refresh comes back.
        if (today() !== day) throw new FeedError('NEW_DAY', 'A new Feed day began while that was loading. Your refresh was not used.', 409)
        withFeedTransaction(db, () => {
          if (!text) markRerolled(day)
          const editionId = writeEdition(day, null, text ? 'prompt' : 'refresh', drafts, { curated, prompt: text })
          db.prepare("UPDATE refreshes SET status = 'done', edition_id = ? WHERE id = ?").run(editionId, reserved.id)
          if (saveText) addPromptRow(saveText)
        })
        committed = true
      } finally {
        if (!committed) release(reserved.id)
      }
    })
    audit(text ? 'feed.prompt' : 'feed.refresh', ctx, { target: `feed:${day}`, summary: text ? `asked: ${text}` : 'refreshed' })
    return state()
  }

  /* ------------------------------------------------------ the Curator's run */

  /**
   * The Curator totem's run (job tick, ~4am): read the sources, then build the day's
   * edition with reasons and summaries, or, if he opened the Feed first, write the
   * notes onto that edition in place (the same cards; never a second free edition).
   * It builds nothing once the day has any edition or a refresh was taken.
   * Once a week it rewrites the taste profile from the ratings.
   */
  async function curatorRun() {
    if (!enabled()) return { status: 'skipped', output: 'The Feed is off.' }
    if (!curator) return { status: 'skipped', output: 'No agent to run.' }
    const result = await curatorBuild()
    const wrote = deck ? await deck.write(today()) : ''
    if (wrote) result.output = `${result.output} ${wrote}`
    // Taste cards are made after the build lets go, so an open or a refresh never waits on them.
    const line = taste ? await taste.curatorStep().catch((e) => `Taste cards failed: ${String(e?.message || e).slice(0, 200)}`) : ''
    return line ? { ...result, output: `${result.output} ${line}` } : result
  }

  function curatorBuild() {
    return exclusive(async () => {
      const day = today()
      await ingest()
      const lines = []
      const existing = firstEdition(day)
      if (existing) {
        lines.push(existing.curated ? 'Today\'s edition was already curated.' : await annotate(existing.id, day))
      } else if (!freeEditionOpen(day)) {
        lines.push('Today\'s refreshes already started, so there is no free edition to build.')
      } else {
        if (deck) await deck.ensure(day)
        const { drafts, curated } = await curatedDrafts('edition')
        let wrote = false
        withFeedTransaction(db, () => {
          if (drafts.length && today() === day && freeEditionOpen(day)) { writeEdition(day, 0, 'edition', drafts, { curated }); wrote = true }
        })
        if (wrote) {
          try { onEditionReady({ day, cards: drafts.length }) } catch (e) { log(`feed: edition-ready hook failed: ${e?.message || e}`) }
        }
        lines.push(!drafts.length ? 'Nothing to build today\'s edition from yet.' : wrote ? `Built today's edition: ${drafts.length} cards${curated ? '' : ' (ranked; the Curator did not answer)'}.` : 'Today\'s edition was not built: the day changed or an edition appeared meanwhile.')
      }
      lines.push(await maybeRewriteProfile())
      audit('feed.curator', { actor: 'system' }, { target: `feed:${day}`, summary: lines.filter(Boolean).join(' ') })
      return { status: 'ok', output: lines.filter(Boolean).join(' ') }
    }, { wait: true })
  }

  async function annotate(editionId: string, day: string) {
    const rows = db.prepare('SELECT c.id AS card_id, c.type AS card_type, i.* FROM cards c JOIN items i ON i.id = c.item_id WHERE c.edition_id = ? AND i.source_id NOT LIKE \'deck:%\' ORDER BY c.position').all(editionId)
    if (!rows.length) return 'Nothing to annotate.'
    const items = rows.map((r) => ({ ...rowToItem(r), id: r.card_id }))
    // Like the edition's own build: a Curator that cannot run or fails leaves the
    // cards as ranked, and the run goes on to the profile and the audit.
    let reply
    try {
      reply = await curator.run(annotatePrompt({ items, profile: profileText(), examples: examples() }), { web: false, purpose: 'annotate' })
    } catch (e) {
      log(`feed: the Curator failed on today's notes (${e?.message || e})`)
      return `No notes on today's cards: ${String(e?.message || e).slice(0, 200)}`
    }
    const picks = readPicks(reply, items.map((i) => i.id), items.length)
    const byCard = new Map<string, any>(rows.map((r: any) => [r.card_id, r]))
    // The agent took minutes: the Feed may have been turned off or the day turned meanwhile.
    if (!enabled() || today() !== day) return 'No notes written: the Feed was turned off or the day changed meanwhile.'
    withFeedTransaction(db, () => {
      const update = db.prepare('UPDATE cards SET reason = COALESCE(?, reason), summary = COALESCE(?, summary), data = ? WHERE id = ? AND edition_id = ?')
      for (const p of picks) {
        const row = byCard.get(p.id)
        // The card's fields again with the notes (a read's minutes, a video's
        // "worth watching from"), by the card's own type; the card stays.
        const def = cardType(row.card_type)
        const item = rowToItem(row)
        const data = def ? keepAlsoOn(def.data(item, p.notes), item.data) : null
        // A wildcard's label already says why it is there: no reason line, even the Curator's.
        update.run(row.card_type === 'wildcard' ? null : p.notes.reason || null, p.notes.summary || null, JSON.stringify(data || parse(db.prepare('SELECT data FROM cards WHERE id = ?').get(p.id).data, {})), p.id, editionId)
        if (p.notes.topics?.length) mergeTopics(row.id, p.notes.topics)
      }
      if (picks.length) db.prepare('UPDATE editions SET curated = 1 WHERE id = ?').run(editionId)
    })
    return `Wrote notes on ${picks.length} of today's ${items.length} cards.`
  }

  async function maybeRewriteProfile() {
    const last = db.prepare("SELECT at FROM taste_profile WHERE by = 'curator' ORDER BY id DESC LIMIT 1").get()
    const since = now() - PROFILE_EVERY_DAYS * 86_400_000
    if (last && last.at > since) return ''
    const rows = db.prepare(`
      SELECT s.kind, COALESCE(i.title, '') AS title, i.topics FROM signals s JOIN cards c ON c.id = s.card_id LEFT JOIN items i ON i.id = c.item_id
      WHERE s.at > ? AND s.kind IN ('like', 'dislike', 'less_topic', 'too_long', 'already_knew') AND ${NOT_HIS_OWN} ORDER BY s.at DESC LIMIT 120
    `).all(since)
    if (rows.length < 3) return ''
    const titles = (kind) => [...new Set(rows.filter((r) => r.kind === kind).map((r) => r.title).filter(Boolean))].slice(0, 15) as string[]
    const chips = rows.filter((r) => !['like', 'dislike'].includes(r.kind)).map((r) => `${r.kind.replace('_', ' ')}: ${r.title}`).slice(0, 15)
    try {
      const reply = await curator.run(profilePrompt({ profile: profileText(), liked: titles('like'), disliked: titles('dislike'), chips }), { web: false, purpose: 'profile' })
      const text = readProfile(reply)
      if (!text) return 'The taste profile rewrite came back empty; kept the old one.'
      db.prepare("INSERT INTO taste_profile (text, by, at) VALUES (?, 'curator', ?)").run(text, now())
      return 'Rewrote the taste profile.'
    } catch (e) {
      return `The taste profile rewrite failed: ${e?.message || e}.`
    }
  }

  /* ------------------------------------------------------------ signals */

  function signal(cardId: string, kind: string, value: number | null = null, ctx: Ctx = {}) {
    if (!(SIGNAL_KINDS as readonly string[]).includes(kind)) throw new FeedError('INVALID_SIGNAL', `Unknown signal ${kind}.`)
    const card = db.prepare('SELECT c.id, i.title FROM cards c LEFT JOIN items i ON i.id = c.item_id WHERE c.id = ?').get(String(cardId))
    if (!card) throw new FeedError('CARD_NOT_FOUND', 'No such card.', 404)
    const v = value == null ? null : Number(value)
    if (v != null && (!Number.isFinite(v) || v < 0 || v > 3600)) throw new FeedError('INVALID_SIGNAL', 'value must be 0–3600.')
    // Quiet signals count once per card; dwell adds up.
    if (['seen', 'opened', 'turned', 'read_end', 'watched_half'].includes(kind)
      && db.prepare('SELECT 1 FROM signals WHERE card_id = ? AND kind = ?').get(card.id, kind)) return cardState(card.id)
    let shown = null
    if (kind === 'seen' || kind === 'opened') {
      const row = db.prepare('SELECT type, data FROM cards WHERE id = ?').get(card.id)
      let data: Record<string, any> = {}
      try { data = JSON.parse(row?.data || '{}') || {} } catch {}
      // A digest folded to its first two lines has shown only those: one with more
      // counts as shown once it is opened, so nothing hidden behind "Show all" is
      // archived (#476 r3 F13).
      const needsOpen = row?.type === 'digest' && Array.isArray(data.lines) && data.lines.length > 2
      const first = needsOpen
        ? kind === 'opened'
        : !db.prepare("SELECT 1 FROM signals WHERE card_id = ? AND kind IN ('seen', 'opened')").get(card.id)
      if (first) shown = { type: row?.type, data }
    }
    db.prepare('INSERT INTO signals (card_id, kind, value, at) VALUES (?, ?, ?, ?)').run(card.id, kind, v, now())
    if (shown) afterShown(shown)
    if (RATING_KINDS.has(kind)) audit('feed.rate', ctx, { target: `card:${card.id}`, summary: `${kind.replace('_', ' ')}${card.title ? `: ${card.title}` : ''}` })
    return cardState(card.id)
  }

  function signals(list: unknown, ctx: Ctx = {}) {
    if (!Array.isArray(list) || list.length > 100) throw new FeedError('INVALID_SIGNAL', 'signals must be a list of at most 100.')
    let n = 0
    for (const s of list as any[]) {
      try { signal(s?.cardId, String(s?.kind), s?.value ?? null, ctx); n += 1 } catch (e) { if (!(e instanceof FeedError)) throw e }
    }
    return { recorded: n }
  }

  function cardState(cardId: string) {
    const rows = db.prepare('SELECT kind FROM signals WHERE card_id = ? ORDER BY at, id').all(cardId)
    let rating: 'like' | 'dislike' | null = null
    const chips = new Set<string>()
    let opened = false
    for (const { kind } of rows) {
      if (kind === 'like' || kind === 'dislike') rating = kind
      else if ((kind === 'unlike' && rating === 'like') || (kind === 'undislike' && rating === 'dislike')) rating = null
      else if (kind === 'less_topic' || kind === 'too_long' || kind === 'already_knew') chips.add(kind)
      else if (kind === 'opened') opened = true
    }
    return { id: cardId, liked: rating === 'like', disliked: rating === 'dislike', chips: [...chips], opened }
  }

  /* ------------------------------------------------------- profile, prompts */

  function profile() {
    const row = db.prepare('SELECT text, by, at FROM taste_profile ORDER BY id DESC LIMIT 1').get()
    return row ? { text: row.text, by: row.by, at: row.at } : { text: '', by: null, at: null }
  }

  function setProfile(text: unknown, ctx: Ctx = {}) {
    if (typeof text !== 'string' || text.length > 4000) throw new FeedError('INVALID_PROFILE', 'The taste profile is text of at most 4,000 characters.')
    db.prepare("INSERT INTO taste_profile (text, by, at) VALUES (?, 'owner', ?)").run(text.trim(), now())
    audit('feed.profile', ctx, { target: 'feed:profile', summary: 'edited the taste profile' })
    return profile()
  }

  const listPrompts = () => db.prepare('SELECT id, text FROM prompts ORDER BY position, created_at').all().map((r) => ({ id: r.id, text: r.text }))

  function addPromptRow(text: string) {
    if (db.prepare('SELECT 1 FROM prompts WHERE text = ?').get(text)) return
    const count = db.prepare('SELECT COUNT(*) AS n FROM prompts').get().n
    if (count >= 12) throw new FeedError('TOO_MANY_PROMPTS', 'Twelve saved prompts at most. Remove one first.')
    db.prepare('INSERT INTO prompts (id, text, position, created_at) VALUES (?, ?, ?, ?)').run(randomUUID(), text, count, now())
  }

  function addPrompt(text: unknown, ctx: Ctx = {}) {
    const t = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)
    if (!t) throw new FeedError('EMPTY_PROMPT', 'A saved prompt needs some words.')
    withFeedTransaction(db, () => addPromptRow(t))
    audit('feed.prompt.save', ctx, { target: 'feed:prompts', summary: `saved "${t}"` })
    return listPrompts()
  }

  function removePrompt(id: string, ctx: Ctx = {}) {
    const r = db.prepare('DELETE FROM prompts WHERE id = ?').run(String(id))
    if (!r.changes) throw new FeedError('PROMPT_NOT_FOUND', 'No such saved prompt.', 404)
    audit('feed.prompt.remove', ctx, { target: 'feed:prompts', summary: 'removed a saved prompt' })
    return listPrompts()
  }

  /* --------------------------------------------------------------- reader */

  async function reader(cardId: string) {
    // Off means no fetch at all, the reader's included (docs/feed.md → Settings).
    requireOn()
    const row = db.prepare('SELECT c.type, c.data AS card_data, i.id AS item_id, i.url, i.data FROM cards c LEFT JOIN items i ON i.id = c.item_id WHERE c.id = ?').get(String(cardId))
    if (!row) throw new FeedError('CARD_NOT_FOUND', 'No such card.', 404)
    // A wildcard drawn as a read opens as one (docs/feed.md → Extras).
    const isRead = row.type === 'read' || (row.type === 'wildcard' && parse(row.card_data, {}).inner === 'read')
    if (!row.url || !isRead) throw new FeedError('NO_READER', 'Only reads open in the reader.', 400)
    const data = parse(row.data, {})
    if (data.reader?.blocks) return data.reader
    let doc
    try { doc = await readerFetch(row.url) } catch (e) {
      throw new FeedError('READER_FAILED', `Couldn't load that page: ${String(e?.message || e).slice(0, 160)}`, 502)
    }
    db.prepare('UPDATE items SET data = ? WHERE id = ?').run(JSON.stringify({ ...data, reader: doc }), row.item_id)
    return doc
  }

  /* ---------------------------------------------------------------- reads */

  async function cover(cardId: string) {
    requireOn()
    const row = db.prepare(`
      SELECT json_extract(i.data, '$.image') AS url
      FROM cards c JOIN editions e ON c.edition_id = e.id
      JOIN items i ON i.id = json_extract(c.data, '$.coverItem')
      WHERE c.id = ? AND c.type = 'roundup' AND e.day_key = ?
    `).get(cardId, today())
    if (!row?.url) throw new FeedError('NO_COVER', 'No picture for this card.', 404)
    try { return await fetchImage(row.url) }
    catch { throw new FeedError('NO_COVER', 'Could not load this picture.', 502) }
  }

  const cardsOf = (editionId: string) => drawCards('c.edition_id = ? ORDER BY c.position', editionId)

  /** Cards as a client sees them, picked by a `where` of this file's own. */
  function drawCards(where: string, ...args: unknown[]) {
    const all = allSources()
    const labels = new Map(all.map((src) => [src.id, src.label]))
    // A digest dealt before its archiving was switched off no longer says it archives (#476 r5 N3).
    const archives = new Set(all.filter((src) => src.afterShown).map((src) => src.id))
    return db.prepare(`
      SELECT c.*, i.title, i.url, i.author, i.source_id, i.published_at, i.summary AS item_summary, i.data AS item_data
      FROM cards c LEFT JOIN items i ON i.id = c.item_id WHERE ${where}
    `).all(...args).map((r) => {
      // A repeat that arrived after the card was dealt is on the item: show it too.
      let data = r.item_data ? keepAlsoOn(parse(r.data, {}), parse(r.item_data, {})) : parse(r.data, {})
      if (deck) data = deck.view(r.id, r.type, data, parse(r.item_data, {}))
      if (r.type === 'digest' && data.archives && !archives.has(data.sourceId)) data = { ...data, archives: false }
      const sourceId = r.source_id || data.sourceId || null
      return {
        id: r.id,
        type: r.type,
        title: r.title || null,
        summary: r.summary || r.item_summary || null,
        ...(r.type === 'roundup' && !r.summary && briefs?.inProgress(r.id) ? { summarizing: true } : {}),
        reason: r.reason || null,
        url: r.url || null,
        author: r.author || null,
        source: sourceId ? { id: sourceId, label: labels.get(sourceId) || (sourceId.startsWith('deck:') ? data.site : null) || (sourceId === 'prompt' ? (data.site || data.platform || 'Web') : (data.platform || data.site || sourceId)) } : null,
        publishedAt: r.published_at ?? null,
        data,
        ...cardState(r.id),
        ...(cardExtras ? { extras: cardExtras(r.id) } : {}),
      }
    })
  }

  function stats(day: string) {
    const row = db.prepare(`
      SELECT
        COUNT(DISTINCT CASE WHEN s.kind IN ('seen', 'opened') THEN s.card_id END) AS cards,
        COALESCE(SUM(CASE WHEN s.kind = 'dwell' THEN s.value END), 0) AS seconds
      FROM signals s JOIN cards c ON c.id = s.card_id JOIN editions e ON e.id = c.edition_id WHERE e.day_key = ?
    `).get(day)
    const ids = db.prepare('SELECT c.id FROM cards c JOIN editions e ON e.id = c.edition_id WHERE e.day_key = ?').all(day)
    const liked = ids.filter((r) => cardState(r.id).liked).length
    return { cards: row.cards, liked, minutes: Math.round(row.seconds / 60) }
  }

  /** Everything the page draws, read from the store. Never builds or fetches. */
  function state() {
    const day = today()
    const on = enabled()
    const editions = on
      ? db.prepare('SELECT * FROM editions WHERE day_key = ? ORDER BY seq').all(day).map((e) => ({
        id: e.id, kind: e.kind, prompt: e.prompt, curated: Boolean(e.curated), createdAt: e.created_at, cards: cardsOf(e.id),
      }))
      : []
    return {
      enabled: on,
      dayKey: day,
      nextEditionAt: nextReset(now(), tz),
      refreshes: refreshState(),
      pending: pendingAllowance(day),
      editions,
      prompts: on ? listPrompts() : [],
      stats: stats(day),
      building: Boolean(busy),
      summarizing: on && Boolean(briefs?.running()),
      briefRetryAt: on ? briefs?.retryAt(day) ?? null : null,
      ...(on && deck ? { deck: deck.state(day, mix()) } : {}),
    }
  }

  /* ----------------------------------------------------------------- deck */

  /** The deck's calls, with its refusals as the Feed's own. */
  function onDeck<T>(fn: (d: Deck) => T): T {
    requireOn()
    if (!deck) throw new FeedError('NO_DECK', 'This Feed has no deck.', 404)
    const as = (e: unknown) => (e instanceof DeckError ? new FeedError(e.code, e.message, e.status) : e)
    try {
      const out = fn(deck)
      return out instanceof Promise ? out.catch((e) => { throw as(e) }) as T : out
    } catch (e) { throw as(e) }
  }

  /** His answer to a game: scored here once, and the same from then on for every device. */
  function answer(cardId: string, given: unknown, ctx: Ctx = {}) {
    const { first, type, right } = onDeck((d) => d.answer(cardId, given))
    if (first) audit('feed.answer', ctx, { target: `card:${cardId}`, summary: `${type}: ${right ? 'right' : 'wrong'}` })
    return { card: drawCards('c.id = ?', String(cardId))[0], deck: deck.state(today(), mix()) }
  }

  const setPlace = (cardId: unknown) => onDeck((d) => d.setPlace(today(), cardId))
  const picture = (cardId: string) => onDeck((d) => d.picture(cardId))

  const KEPT_MAX = 200
  function kept(query = '') {
    const ids = onDeck((d) => d.kept(String(query).slice(0, 200)))
    return { total: ids.length, cards: ids.slice(0, KEPT_MAX).map((id) => drawCards('c.id = ?', id)[0]) }
  }

  return {
    state, openEdition, refresh, cover, curatorRun, ingest, ingestTick, sourceRuns,
    settings, updateSettings, refreshState, allowance,
    signal, signals, cardState,
    profile, setProfile,
    listPrompts, addPrompt, removePrompt,
    reader, candidates, scores,
    answer, setPlace, picture, kept,
    /** A game he has not answered: nothing may explain, save or link it yet. */
    openGame: (cardId: string) => Boolean(deck?.isOpen(cardId)),
    sourceLabel: (id: string) => allSources().find((s) => s.id === id)?.label || null,
  }
}

export type FeedService = ReturnType<typeof createFeedService>
