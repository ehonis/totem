// Ranking before the model: per-author, per-source and per-topic scores learned
// from the owner's ratings, then recency and the source's own salience. Not
// fine-tuning, and no model: the Curator picks from what this puts first.

export const SIGNAL_KINDS = [
  'like', 'unlike', 'dislike', 'undislike',
  'less_topic', 'too_long', 'already_knew',
  'seen', 'opened', 'turned', 'read_end', 'watched_half', 'dwell', 'reroll',
] as const
/** Written by the bridge alone, never taken from a client: what became of a game. */
export type GameSignal = 'answered_right' | 'answered_wrong' | 'skipped'
export type SignalKind = (typeof SIGNAL_KINDS)[number]

/** Rating chips on a long press. */
export const CHIP_KINDS = ['less_topic', 'too_long', 'already_knew'] as const

/**
 * What each signal is worth to the source, the author and each topic of the
 * card's item. Likes and dislikes count by the card's final state (a like taken
 * back is no like), every other signal once per card.
 */
const WEIGHTS: Record<string, { source: number; author: number; topic: number }> = {
  like: { source: 1, author: 1.5, topic: 0.6 },
  dislike: { source: -1, author: -1.5, topic: -0.6 },
  less_topic: { source: 0, author: 0, topic: -1.5 },
  too_long: { source: -0.4, author: -0.2, topic: 0 },
  already_knew: { source: -0.3, author: 0, topic: -0.2 },
  opened: { source: 0.2, author: 0.2, topic: 0.1 },
  read_end: { source: 0.4, author: 0.4, topic: 0.2 },
  watched_half: { source: 0.4, author: 0.4, topic: 0.2 },
  // The daily deck (docs/feed.md → The deck). Turning a fact over is a small yes. A wrong
  // answer says he has something to learn there: more of the topic, not of the game.
  turned: { source: 0.1, author: 0, topic: 0.1 },
  answered_right: { source: 0.15, author: 0, topic: 0.1 },
  answered_wrong: { source: 0.05, author: 0, topic: 0.2 },
  skipped: { source: -0.15, author: 0, topic: -0.05 },
  // A card re-rolled away untouched: a weak "not today", never a dislike.
  reroll: { source: -0.05, author: -0.05, topic: -0.02 },
}

export interface SignalRow { cardId: string; kind: string; at: number; sourceId: string | null; author: string | null; topics: string[] }
export interface Scores { source: Map<string, number>; author: Map<string, number>; topic: Map<string, number> }

const HALF_LIFE_DAYS = 45

/** The scores the ratings add up to, older ones fading (a 45-day half-life). */
export function computeScores(rows: SignalRow[], now = Date.now()): Scores {
  const scores: Scores = { source: new Map(), author: new Map(), topic: new Map() }
  const byCard = new Map<string, SignalRow[]>()
  for (const row of rows) {
    if (!byCard.has(row.cardId)) byCard.set(row.cardId, [])
    byCard.get(row.cardId).push(row)
  }
  const add = (map: Map<string, number>, key: string | null, v: number) => {
    if (!key || !v) return
    const k = key.toLowerCase()
    map.set(k, (map.get(k) || 0) + v)
  }
  for (const list of byCard.values()) {
    list.sort((a, b) => a.at - b.at)
    const counted = new Set<string>()
    const kinds: { kind: string; at: number }[] = []
    let rating: { kind: string; at: number } | null = null
    for (const s of list) {
      if (s.kind === 'like' || s.kind === 'dislike') rating = { kind: s.kind, at: s.at }
      else if (s.kind === 'unlike' && rating?.kind === 'like') rating = null
      else if (s.kind === 'undislike' && rating?.kind === 'dislike') rating = null
      else if (WEIGHTS[s.kind] && !counted.has(s.kind)) { counted.add(s.kind); kinds.push({ kind: s.kind, at: s.at }) }
    }
    if (rating) kinds.push(rating)
    const first = list[0]
    for (const { kind, at } of kinds) {
      const w = WEIGHTS[kind]
      const fade = Math.pow(0.5, Math.max(0, now - at) / (HALF_LIFE_DAYS * 86_400_000))
      add(scores.source, first.sourceId, w.source * fade)
      add(scores.author, first.author, w.author * fade)
      for (const t of first.topics || []) add(scores.topic, t, w.topic * fade)
    }
  }
  return scores
}

export interface Rankable { id: string; sourceId: string; author: string | null; topics: string[]; publishedAt: number | null; fetchedAt: number; data?: Record<string, any> }

/** One item's score: what the owner taught it, plus how fresh and how big it is. */
export function scoreItem(item: Rankable, scores: Scores, { now = Date.now(), salience = 50 } = {}): number {
  const learned = (scores.source.get(item.sourceId.toLowerCase()) || 0)
    + (item.author ? scores.author.get(item.author.toLowerCase()) || 0 : 0)
    + (item.topics || []).reduce((sum, t) => sum + (scores.topic.get(t.toLowerCase()) || 0), 0)
  const hours = Math.max(0, now - (item.publishedAt || item.fetchedAt)) / 3_600_000
  const points = Number(item.data?.points) || 0
  return learned + salience / 100 - hours / 48 + (points ? Math.log10(1 + points) / 4 : 0)
}

/** Best first. Ties go to the newer item, then the id, so a ranking is repeatable. */
export function rankItems<T extends Rankable>(items: T[], scores: Scores, { now = Date.now(), salienceOf = (_: T): number => 50 }: { now?: number; salienceOf?: (item: T) => number } = {}): T[] {
  return items
    .map((item) => ({ item, s: scoreItem(item, scores, { now, salience: salienceOf(item) }) }))
    .sort((a, b) => b.s - a.s || (b.item.publishedAt || 0) - (a.item.publishedAt || 0) || a.item.id.localeCompare(b.item.id))
    .map((x) => x.item)
}
