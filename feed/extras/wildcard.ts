// Picking an edition's wildcard (docs/feed.md → Extras): one card from outside what
// the owner usually sees, so the Feed does not narrow to the same three topics.
//
// The pick is the candidate furthest from the edition's own cards and the owner's
// learned taste: a source none of the edition's cards come from, no topic they share,
// and a learned score near zero (unknown to him, not disliked). It takes the place of
// the edition's last item card, so an edition stays its size; a prompt's edition,
// which is what he asked for, gets none. Pure, so it is tested without a store.
import { cardType } from '../cards/index.ts'
import type { FeedItem } from '../cards/index.ts'
import type { Scores } from '../rank.ts'

/** An edition needs at least this many item cards before one becomes the wildcard. */
export const WILDCARD_MIN_CARDS = 4
/** A candidate the owner has taught the ranking to dislike this much is never a wildcard. */
const DISLIKED = -0.5

interface Draft { type: string; itemId: string | null; reason: string | null; summary: string | null; data: Record<string, unknown> }

const lower = (s: string | null | undefined) => String(s || '').toLowerCase()

/** What the owner's ratings say about an item, without recency or salience. */
export function learnedScore(item: Pick<FeedItem, 'sourceId' | 'author' | 'topics'>, scores: Scores): number {
  return (scores.source.get(lower(item.sourceId)) || 0)
    + (item.author ? scores.author.get(lower(item.author)) || 0 : 0)
    + (item.topics || []).reduce((sum, t) => sum + (scores.topic.get(lower(t)) || 0), 0)
}

/** The candidate to use as the wildcard, or null. `pool` is best first. */
export function pickWildcard(chosen: FeedItem[], pool: FeedItem[], scores: Scores): FeedItem | null {
  const taken = new Set(chosen.map((i) => i.id))
  const sources = new Set(chosen.map((i) => lower(i.sourceId)))
  const topics = new Set(chosen.flatMap((i) => (i.topics || []).map(lower)))
  const def = cardType('wildcard')
  let best: { item: FeedItem; distance: number; rank: number } | null = null
  pool.forEach((item, rank) => {
    if (taken.has(item.id) || sources.has(lower(item.sourceId))) return
    if ((item.topics || []).some((t) => topics.has(lower(t)))) return
    if (def?.admit && !def.admit(item)) return
    const learned = learnedScore(item, scores)
    if (learned <= DISLIKED) return
    const distance = Math.abs(learned)
    if (!best || distance < best.distance || (distance === best.distance && rank < best.rank)) best = { item, distance, rank }
  })
  return best ? (best as { item: FeedItem }).item : null
}

/** The wildcard card's draft for an item, drawn as its own type inside the frame. */
export function wildcardDraft(item: FeedItem): Draft | null {
  const def = cardType('wildcard')
  if (!def || (def.admit && !def.admit(item))) return null
  return { type: 'wildcard', itemId: item.id, reason: null, summary: item.summary || null, data: def.data(item) }
}

/**
 * The edition's drafts with its last item card swapped for a wildcard, when there is
 * one to pick and the edition is big enough. Never adds a card, never removes a
 * roundup, and returns `drafts` unchanged otherwise.
 */
export function withWildcard<T extends Draft>(drafts: T[], pool: FeedItem[], scores: Scores): T[] {
  if (drafts.some((d) => d.type === 'wildcard')) return drafts
  const byId = new Map(pool.map((i) => [i.id, i]))
  const itemDrafts = drafts.map((d, i) => ({ d, i })).filter(({ d }) => d.itemId && byId.has(d.itemId))
  if (itemDrafts.length < WILDCARD_MIN_CARDS) return drafts
  const last = itemDrafts[itemDrafts.length - 1]
  const kept = itemDrafts.slice(0, -1).map(({ d }) => byId.get(d.itemId))
  const item = pickWildcard(kept, pool.filter((i) => i.id !== last.d.itemId), scores)
  const draft = item && wildcardDraft(item)
  if (!draft) return drafts
  const out = drafts.slice()
  out[last.i] = draft as T
  return out
}
