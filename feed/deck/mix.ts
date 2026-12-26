// How many of what a day holds, and in which order (docs/feed.md → The deck). Pure.
import type { FeedMix } from '../../web/src/feed/types.ts'
import { isFact, isGame } from '../../web/src/feed/deck.ts'

export interface Counts { facts: number; games: number; onthisday: number; you: number; stories: number }
export const DECK_SIZE = 12

/** The day's edition. Each adds up to DECK_SIZE. */
export const EDITION_MIX: Record<FeedMix, Counts> = {
  fun: { facts: 4, games: 4, onthisday: 1, you: 1, stories: 2 },
  balanced: { facts: 3, games: 3, onthisday: 1, you: 1, stories: 4 },
  news: { facts: 2, games: 2, onthisday: 1, you: 0, stories: 7 },
}
/** Another round, for one refresh: games and facts first. */
export const ROUND_MIX: Record<FeedMix, Counts> = {
  fun: { facts: 4, games: 4, onthisday: 0, you: 0, stories: 2 },
  balanced: { facts: 3, games: 4, onthisday: 0, you: 0, stories: 3 },
  news: { facts: 2, games: 3, onthisday: 0, you: 0, stories: 5 },
}

/** Whether games are dealt: both clients can play one (#557, #558). The pool fills either way. */
export const GAMES_READY: boolean = true

/** What a deck asks for. With games off their slots go to facts and stories, facts first. */
export function mixOf(kind: 'edition' | 'refresh', mix: FeedMix, games: boolean): Counts {
  const m = (kind === 'edition' ? EDITION_MIX : ROUND_MIX)[mix]
  return games ? m : { ...m, games: 0, facts: m.facts + Math.ceil(m.games / 2), stories: m.stories + Math.floor(m.games / 2) }
}

export type Group = 'learn' | 'play' | 'news'
export const groupOf = (type: string): Group => (isGame(type) ? 'play' : isFact(type) || type === 'you' ? 'learn' : 'news')

/**
 * The order: a fact opens it (never news when there is anything else), no two cards of
 * one type in a row while another type is left, and learning, playing and news take
 * turns. Cards keep their given order within a type. The same cards always come out in
 * the same order.
 */
export function arrange<T extends { type: string }>(cards: T[]): T[] {
  const left = [...cards]
  const out: T[] = []
  const take = (i: number) => { out.push(...left.splice(i, 1)) }
  const count = (f: (c: T) => boolean) => left.filter(f).length
  while (left.length) {
    const last = out.at(-1)
    if (!last) {
      const first = [(c: T) => c.type === 'fact', (c: T) => isFact(c.type), (c: T) => groupOf(c.type) !== 'news', () => true]
        .map((f) => left.findIndex(f)).find((i) => i >= 0)
      take(first)
      continue
    }
    let best = -1
    let bestScore = -Infinity
    const seen = new Set<string>()
    left.forEach((card, i) => {
      if (seen.has(card.type)) return
      seen.add(card.type)
      const ofType = count((c) => c.type === card.type)
      const ofGroup = count((c) => groupOf(c.type) === groupOf(card.type))
      const score = (card.type === last.type ? -100 : 0)
        // More than half of what is left: used now, or two of it end up side by side.
        + (ofType * 2 > left.length ? 50 : 0)
        + (groupOf(card.type) === groupOf(last.type) ? 0 : 2)
        + ofGroup / left.length + ofType / (left.length * 10)
      if (score > bestScore) { best = i; bestScore = score }
    })
    take(best)
  }
  return out
}
