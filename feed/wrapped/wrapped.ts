// Weekly Wrapped (docs/feed.md → Wrapped): the owner's week as full-screen slides.
//
// - The Sunday wrap: the `feed-wrapped` totem (seeded off) builds the week's wrap on
//   Sunday evening, once per week, only when at least MIN_WEEK_PARTS parts clear their
//   bars. It ends on two or three "between the lines" suggestions.
// - A part on demand, from the prompt box or a chip: the last seven days of one part,
//   or of every part. Numbers only, no agent run, no refresh spent, nothing written.
//
// No data, no wrap: a part under its bar, or whose source could not be read, never
// renders; an on-demand wrap with too little answers one line instead.
//
// A suggestion's effect (a task or a note) is fixed when the wrap is built and carried
// out only when the owner accepts it on its slide, and only once. Accepting is one call
// (`apply`), an approval route like a card's Save as task; so is turning it down.
import { randomUUID } from 'node:crypto'

import { clip } from '../cards/registry.ts'
import { CuratorUnavailable } from '../curator-run.ts'
import { withFeedTransaction } from '../db.ts'
import { FeedError } from '../service.ts'
import type { Curator } from '../service.ts'
import { MIN_WEEK_PARTS, PARTS, PART_IDS, isPartId, qualifying, refusalLine } from './parts.ts'
import type { PartId, PartStats, Slide, TasteStats } from './parts.ts'
import { MAX_SUGGESTIONS, MIN_SUGGESTIONS, payloadFor, readSuggestions, ruleSuggestions, suggestPrompt } from './suggest.ts'
import type { Suggestion } from './suggest.ts'
import { dayOf, rollingWeek, wrapWeek } from './week.ts'
import type { Range } from './week.ts'

/** A suggestion made or turned down this recently is not made again. */
const REPEAT_MS = 30 * 86_400_000
/** One suggestion, however it is capitalised or punctuated. */
const sameTitle = (title: unknown) => String(title ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
/** Each source gets this long; one that stalls is no part, not a stalled wrap. Each of its readers gets a little less (`READER_TIMEOUT_MS` in sources.ts). */
const SOURCE_TIMEOUT_MS = 20_000

type Collector<K extends keyof PartStats> = (range: Range) => Promise<PartStats[K]> | PartStats[K]

/** How each part is read. A missing collector, a throw or a timeout is no part. Never Krakatoa. */
export interface WrappedSources {
  dev?: Collector<'dev'>
  prompting?: Collector<'prompting'>
  life?: Collector<'life'>
  fitness?: Collector<'fitness'>
  ai?: Collector<'ai'>
}

interface Ctx { actor?: string; auth?: string }

export interface WrapSuggestionDto {
  id: string
  /** The id an iPhone build from before #555 decides it by (http/retired.ts). */
  recId: string
  title: string
  body: string
  evidence: string
  effect: 'task' | 'note'
  /** `deferred`, and `accepted` with nothing made yet, only on one from before #555. */
  decision: 'pending' | 'accepted' | 'declined' | 'deferred'
  applied: boolean
}

export interface WrapDto {
  id: string | null
  kind: 'week' | 'part'
  part: PartId | null
  range: { from: string; to: string }
  parts: PartId[]
  slides: Slide[]
  suggestions: WrapSuggestionDto[]
  createdAt: number
}

const parse = (s: string, fallback: any) => { try { return JSON.parse(s) } catch { return fallback } }

const within = <T>(p: Promise<T> | T, ms: number): Promise<T> => Promise.race([
  Promise.resolve(p),
  new Promise<T>((_, reject) => { const t = setTimeout(() => reject(new Error('timed out')), ms); (t as any).unref?.() }),
])

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const dayLabel = (key: string) => { const [, m, d] = key.split('-').map(Number); return `${MONTHS[m - 1]} ${d}` }
const PART_WORDS = ['', 'One part', 'Two parts', 'Three parts', 'Four parts', 'Five parts', 'Six parts']

export function createWrapped({
  db,
  feed,
  tz,
  now = () => Date.now(),
  sources = {},
  curator = null,
  oldDecision = () => null,
  createTask = null,
  writeNote = null,
  actionLog = null,
  log = (..._: any[]) => {},
}: {
  db: any
  feed: { settings: () => { enabled: boolean }; sourceLabel?: (id: string) => string | null }
  tz: string
  now?: () => number
  sources?: WrappedSources
  curator?: Curator | null
  /** What the kept `recs` table says of a suggestion made before #555, by its `rec_id`; read only. */
  oldDecision?: (recId: string) => string | null | undefined
  createTask?: ((input: { title: string; description: string }, ctx: Ctx) => Promise<string> | string) | null
  /** Appends Markdown to a note in the notes repo (append only). */
  writeNote?: ((path: string, markdown: string) => Promise<unknown>) | null
  actionLog?: any
  log?: (...args: any[]) => void
}) {
  if (!db) throw new TypeError('createWrapped requires db')
  if (!tz) throw new TypeError('createWrapped requires tz')

  const audit = (action: string, ctx: Ctx, extra: Record<string, unknown>) => {
    actionLog?.record?.({ action, actor: ctx.actor || 'owner', channel: 'web', status: 'ok', ...(ctx.auth ? { detail: { auth: ctx.auth } } : {}), ...extra })
  }
  const requireOn = () => {
    if (!feed.settings().enabled) throw new FeedError('FEED_OFF', 'The Feed is off. Turn it on in Settings → Feed.', 409)
  }

  /* -------------------------------------------------------------- reading */

  const RATING_CHIPS = new Set(['less_topic', 'too_long', 'already_knew'])
  const RATINGS = new Set(['like', 'dislike', 'unlike', 'undislike'])

  /**
   * Each card he touched in the range, with where his rating ended up (as the card
   * shows it, feed/service.ts cardState): a like then a thumbs down is a thumbs down,
   * and liking and unliking five times is one card, not five likes. `weekRating` is that
   * rating only when he rated it inside the range: a card liked last week and only looked
   * at again this week has none, though the replay still starts from last week's like.
   */
  function cardsTouched(range: Range) {
    const rows = db.prepare(`
      SELECT s.card_id, s.kind, s.value, s.at, (s.at >= ?) AS inside, i.topics, i.source_id, i.title, i.url, c.reason
      FROM signals s JOIN cards c ON c.id = s.card_id LEFT JOIN items i ON i.id = c.item_id
      WHERE s.card_id IN (SELECT card_id FROM signals WHERE at >= ? AND at < ?) AND s.at < ?
      ORDER BY s.at, s.id
    `).all(range.startMs, range.startMs, range.endMs, range.endMs)
    const cards = new Map<string, any>()
    for (const r of rows) {
      let c = cards.get(r.card_id)
      if (!c) cards.set(r.card_id, (c = { id: r.card_id, rating: null, ratedInside: false, chips: new Set<string>(), dwell: 0, finished: 0, days: new Set<string>(), topics: parse(r.topics || '[]', []), source: r.source_id, title: r.title, url: r.url, reason: r.reason }))
      if (RATINGS.has(r.kind) && r.inside) c.ratedInside = true
      if (r.kind === 'like' || r.kind === 'dislike') c.rating = r.kind
      else if ((r.kind === 'unlike' && c.rating === 'like') || (r.kind === 'undislike' && c.rating === 'dislike')) c.rating = null
      else if (RATING_CHIPS.has(r.kind) && r.inside) c.chips.add(r.kind)
      if (!r.inside) continue
      c.days.add(dayOf(r.at, tz))
      if (r.kind === 'dwell') c.dwell += Number(r.value) || 0
      if (r.kind === 'read_end' || r.kind === 'watched_half') c.finished += 1
    }
    return [...cards.values()].map((c) => ({ ...c, weekRating: c.ratedInside ? c.rating : null }))
  }

  /** The Feed's own part, from its store. */
  function tasteStats(range: Range): TasteStats {
    const cards = cardsTouched(range)
    const liked = cards.filter((c) => c.weekRating === 'like')
    const count = (values: string[]) => {
      const m = new Map<string, number>()
      for (const v of values) if (v) m.set(v, (m.get(v) || 0) + 1)
      return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => k)
    }
    return {
      ratings: cards.reduce((n, c) => n + (c.weekRating ? 1 : 0) + c.chips.size, 0),
      likes: liked.length,
      dislikes: cards.filter((c) => c.weekRating === 'dislike').length,
      days: new Set(cards.flatMap((c) => [...c.days])).size,
      minutes: Math.round(cards.reduce((sum, c) => sum + c.dwell, 0) / 60),
      topics: count(liked.flatMap((c) => c.topics)).slice(0, 3),
      sources: count(liked.map((c) => c.source)).slice(0, 3).map((id) => feed.sourceLabel?.(id) || id),
    }
  }

  const hostOf = (url: string | null) => { try { return url ? new URL(url).hostname.replace(/^www\./, '') : null } catch { return null } }

  /** The week's best card: liked, then finished, then the longest look; never one he turned down. */
  function bestCard(range: Range): Slide | null {
    const best = cardsTouched(range)
      .filter((c) => c.title && !/^deck:(?:quiz|guess|duel|spot|you)$/.test(c.source || '') && c.rating !== 'dislike' && (c.weekRating === 'like' || c.dwell >= 30))
      .sort((a, b) => Number(b.weekRating === 'like') - Number(a.weekRating === 'like') || b.finished - a.finished || b.dwell - a.dwell || a.id.localeCompare(b.id))[0]
    if (!best) return null
    const liked = best.weekRating === 'like'
    return {
      part: 'best',
      kicker: 'Best card of the week',
      big: liked ? 'Liked' : `${Math.round(best.dwell / 60) || 1} min`,
      // The card itself shows the title just below, so the line says why it won.
      line: best.reason ? clip(best.reason, 160) : liked ? 'The one you liked, and kept reading.' : 'The one you spent the longest on.',
      card: { title: clip(best.title, 200), source: (best.source && feed.sourceLabel?.(best.source)) || hostOf(best.url), url: best.url || null, reason: null },
    }
  }

  async function collect(range: Range, ids: readonly PartId[]): Promise<Partial<PartStats>> {
    const out: Partial<PartStats> = {}
    await Promise.all(ids.map(async (id) => {
      try {
        if (id === 'taste') { out.taste = tasteStats(range); return }
        const read = (sources as any)[id]
        out[id] = read ? ((await within(read(range), SOURCE_TIMEOUT_MS)) ?? null) : null
      } catch (e) {
        log(`feed: wrapped ${id} unreadable: ${e?.message || e}`)
        out[id] = null
      }
    }))
    return out
  }

  function slidesFor(stats: Partial<PartStats>, parts: PartId[], range: Range, { week }: { week: boolean }): Slide[] {
    const slides: Slide[] = []
    if (week) {
      slides.push({ part: 'intro', kicker: `${dayLabel(range.from)} – ${dayLabel(range.to)}`, big: 'Your week', unit: 'wrapped', line: `${PART_WORDS[parts.length] || `${parts.length} parts`} of it had enough to show.` })
    }
    for (const id of parts) slides.push(...PARTS[id].slides(stats[id]))
    if (week) {
      const best = bestCard(range)
      if (best) slides.push(best)
      slides.push({ part: 'suggestions', kicker: 'Between the lines', big: 'For next week', line: 'Accept one and it becomes a task or a note. Nothing changes until you do.' })
      slides.push({ part: 'outro', kicker: 'That was the week', big: 'See you Sunday', line: 'The next wrap comes when the week ends.' })
    }
    return slides
  }

  /* ----------------------------------------------------------- on demand */

  /**
   * A wrap asked for now: one part, or every part (`week`), over the last seven days.
   * Numbers only: no agent, no refresh, nothing written. Too little answers one line.
   */
  async function ask(part: unknown, _ctx: Ctx = {}): Promise<{ wrap: WrapDto } | { refused: string }> {
    requireOn()
    const id = part === 'week' ? 'week' : isPartId(part) ? part : null
    if (!id) throw new FeedError('INVALID_PART', `Ask for one of: week, ${PART_IDS.join(', ')}.`)
    const range = rollingWeek(now(), tz)
    const ids = id === 'week' ? PART_IDS : [id]
    const stats = await collect(range, ids)
    const parts = qualifying(stats)
    if (id === 'week' ? parts.length < MIN_WEEK_PARTS : !parts.length) return { refused: refusalLine(id, parts.length) }
    return {
      wrap: {
        id: null, kind: 'part', part: id === 'week' ? null : id, range: { from: range.from, to: range.to }, parts,
        slides: slidesFor(stats, parts, range, { week: false }), suggestions: [], createdAt: now(),
      },
    }
  }

  /* ----------------------------------------------------------- the Sunday wrap */

  /** The agent's suggestions first, then the numbers' as backups, best first. */
  async function suggestionsFor(stats: Partial<PartStats>, parts: PartId[], recent: string[]): Promise<Suggestion[]> {
    let agent: Suggestion[] = []
    if (curator) {
      try {
        agent = readSuggestions(await curator.run(suggestPrompt({ stats, parts, recent }), { web: false, purpose: 'wrapped' }))
        if (agent.length < MIN_SUGGESTIONS) { log('feed: wrapped suggestions came back thin; using the numbers'); agent = [] }
      } catch (e) {
        if (!(e instanceof CuratorUnavailable)) log(`feed: wrapped suggestions failed (${e?.message || e}); using the numbers`)
      }
    }
    const seen = new Set(recent.map(sameTitle))
    return [...agent, ...ruleSuggestions(stats)].filter((x) => {
      const key = sameTitle(x.title)
      return !seen.has(key) && seen.add(key)
    })
  }

  /** The titles suggested, or turned down, in the last 30 days. */
  function recentTitles(): string[] {
    const since = now() - REPEAT_MS
    return db.prepare(`
      SELECT s.payload FROM wrap_suggestions s JOIN wraps w ON w.id = s.wrap_id
      WHERE MAX(w.created_at, COALESCE(s.declined_at, 0)) >= ? ORDER BY s.rowid
    `).all(since).map((r) => String(parse(r.payload, {}).title || '')).filter(Boolean)
  }

  const weekRow = (key: string) => db.prepare("SELECT * FROM wraps WHERE kind = 'week' AND week_key = ?").get(key)

  /**
   * The `feed-wrapped` totem's run: the week's wrap, once. Under MIN_WEEK_PARTS parts
   * with enough in them, there is no wrap this week and nothing is written.
   */
  async function sundayRun() {
    if (!feed.settings().enabled) return { status: 'skipped', output: 'The Feed is off.' }
    const week = wrapWeek(now(), tz)
    if (weekRow(week.key)) return { status: 'ok', output: `The week of ${dayLabel(week.from)} is already wrapped.` }
    const stats = await collect(week, PART_IDS)
    const parts = qualifying(stats)
    if (parts.length < MIN_WEEK_PARTS) {
      return { status: 'ok', output: `No wrap this week: ${parts.length ? `only ${parts.map((p) => PARTS[p].label).join(', ')} had enough` : 'no part had enough'} (it needs ${MIN_WEEK_PARTS}).` }
    }
    const list = (await suggestionsFor(stats, parts, recentTitles())).slice(0, MAX_SUGGESTIONS)
    const id = randomUUID()
    const slides = slidesFor(stats, parts, week, { week: true })
    let wrote = false
    withFeedTransaction(db, () => {
      if (weekRow(week.key)) return
      db.prepare("INSERT INTO wraps (id, kind, week_key, data, created_at) VALUES (?, 'week', ?, ?, ?)").run(id, week.key, JSON.stringify({ range: { from: week.from, to: week.to }, parts, slides }), now())
      for (const x of list) {
        const sid = randomUUID()
        // `rec_id` is the suggestion's own id: nothing is written to the recs table.
        db.prepare('INSERT INTO wrap_suggestions (id, wrap_id, rec_id, effect, payload) VALUES (?, ?, ?, ?, ?)').run(sid, id, sid, x.effect, JSON.stringify({ ...payloadFor(x, week.from), title: x.title, body: x.body, evidence: x.evidence }))
      }
      wrote = true
    })
    if (!wrote) return { status: 'ok', output: `The week of ${dayLabel(week.from)} is already wrapped.` }
    const output = `Wrapped the week of ${dayLabel(week.from)}: ${parts.map((p) => PARTS[p].label).join(', ')}; ${list.length} suggestion${list.length === 1 ? '' : 's'}.`
    audit('feed.wrapped', { actor: 'system' }, { target: `feed:wrapped:${week.key}`, summary: output })
    return { status: 'ok', output }
  }

  const isApplied = (row: any) => row.applied_at != null && row.result !== 'applying'

  function decisionOf(row: any): WrapSuggestionDto['decision'] {
    if (isApplied(row)) return 'accepted'
    if (row.declined_at != null) return 'declined'
    if (row.rec_id === row.id) return 'pending'
    let old
    try { old = oldDecision(row.rec_id) } catch (e) { log(`feed: wrapped could not read an old decision: ${e?.message || e}`) }
    return old === 'accepted' || old === 'declined' || old === 'deferred' ? old : 'pending'
  }

  function suggestionDtos(wrapId: string): WrapSuggestionDto[] {
    return db.prepare('SELECT * FROM wrap_suggestions WHERE wrap_id = ? ORDER BY rowid').all(wrapId).map((r) => {
      const p = parse(r.payload, {})
      return { id: r.id, recId: r.rec_id, title: p.title || '', body: p.body || '', evidence: p.evidence || '', effect: r.effect, decision: decisionOf(r), applied: isApplied(r) }
    })
  }

  function weekDto(row: any): WrapDto {
    const data = parse(row.data, {})
    return { id: row.id, kind: 'week', part: null, range: data.range, parts: data.parts || [], slides: data.slides || [], suggestions: suggestionDtos(row.id), createdAt: row.created_at }
  }

  /** What the Feed page shows: this week's Sunday wrap once built, and the parts to ask for. */
  async function state() {
    const on = feed.settings().enabled
    const row = on ? weekRow(wrapWeek(now(), tz).key) : null
    return {
      week: row ? weekDto(row) : null,
      parts: PART_IDS.map((id) => ({ id, label: PARTS[id].label, minimum: PARTS[id].minimum })),
    }
  }

  const applying = new Map<string, Promise<{ applied: true; result: string }>>()

  /**
   * The owner accepts a suggestion: its task or note is made, once. Takes nothing but
   * the suggestion's id: the effect and its payload were fixed when the wrap was built.
   * Two taps at once wait on the same run, and answer what it did.
   */
  function apply(suggestionId: string, ctx: Ctx = {}) {
    const id = String(suggestionId)
    const inFlight = applying.get(id)
    if (inFlight) return inFlight
    const run = applyNow(id, ctx).finally(() => applying.delete(id))
    applying.set(id, run)
    return run
  }

  async function applyNow(id: string, ctx: Ctx) {
    requireOn()
    const row = db.prepare('SELECT * FROM wrap_suggestions WHERE id = ?').get(id)
    if (!row) throw new FeedError('SUGGESTION_NOT_FOUND', 'No such suggestion.', 404)
    if (isApplied(row)) return { applied: true as const, result: row.result }
    if (decisionOf(row) === 'declined') throw new FeedError('SUGGESTION_DECLINED', 'You turned this one down, so nothing was made.', 409)
    const p = parse(row.payload, {})
    // Claimed before the effect runs. A claim left 'applying' with no run in this
    // process is a run a restart cut off, so it is taken again.
    const claimed = db.prepare("UPDATE wrap_suggestions SET applied_at = ?, result = 'applying' WHERE id = ? AND declined_at IS NULL AND (applied_at IS NULL OR result = 'applying')").run(now(), row.id)
    if (!claimed.changes) return { applied: true as const, result: db.prepare('SELECT result FROM wrap_suggestions WHERE id = ?').get(row.id)?.result }
    let result: string
    try {
      if (row.effect === 'task') {
        if (!createTask) throw new FeedError('NO_TASKS', 'Tasks are not available.', 409)
        result = `task:${await createTask({ title: p.title, description: p.description }, ctx)}`
      } else if (row.effect === 'note') {
        if (!writeNote) throw new FeedError('NO_MEMORY', 'There is no notes repo to write to.', 409)
        await writeNote(p.path, p.markdown)
        result = `note:${p.path}`
      } else {
        throw new FeedError('UNKNOWN_EFFECT', 'This suggestion cannot be carried out here.', 409)
      }
    } catch (e) {
      db.prepare('UPDATE wrap_suggestions SET applied_at = NULL, result = NULL WHERE id = ?').run(row.id)
      if (e instanceof FeedError) throw e
      log(`feed: wrapped suggestion ${row.id} not applied: ${e?.message || e}`)
      throw new FeedError('APPLY_FAILED', 'That did not work this time. Nothing was written; try again.', 502)
    }
    db.prepare('UPDATE wrap_suggestions SET result = ? WHERE id = ?').run(result, row.id)
    audit('feed.wrapped.apply', ctx, { target: `feed:suggestion:${row.id}`, summary: `${row.effect === 'note' ? 'noted' : 'made a task'}: ${clip(p.title, 120)}` })
    return { applied: true as const, result }
  }

  /** The owner turns a suggestion down. One already made, or being made, stays as it is. */
  function decline(suggestionId: string, ctx: Ctx = {}) {
    requireOn()
    const row = db.prepare('SELECT * FROM wrap_suggestions WHERE id = ?').get(String(suggestionId))
    if (!row) throw new FeedError('SUGGESTION_NOT_FOUND', 'No such suggestion.', 404)
    if (isApplied(row) || applying.has(row.id)) throw new FeedError('SUGGESTION_APPLIED', 'You already accepted this one.', 409)
    if (row.declined_at == null) {
      db.prepare('UPDATE wrap_suggestions SET declined_at = ? WHERE id = ?').run(now(), row.id)
      audit('feed.wrapped.decline', ctx, { target: `feed:suggestion:${row.id}`, summary: `turned down: ${clip(parse(row.payload, {}).title, 120)}` })
    }
    return { declined: true as const }
  }

  /** The suggestion an iPhone build from before #555 names by its `recId`, or null. */
  const suggestionByRecId = (recId: string): string | null =>
    db.prepare('SELECT id FROM wrap_suggestions WHERE rec_id = ?').get(String(recId))?.id ?? null

  return { ask, sundayRun, state, apply, decline, suggestionByRecId, collect, tasteStats, bestCard }
}

export type Wrapped = ReturnType<typeof createWrapped>
