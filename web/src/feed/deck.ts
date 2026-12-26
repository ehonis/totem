// The daily deck's pure logic (docs/feed.md → The deck), one copy for the bridge, the
// web and the iPhone app: mirrored byte for byte to mobile/src/lib/feed/deck.ts
// (mobile/src/features/feed/shared.test.ts). The bridge scores an answer with this
// file and keeps the result, so every device shows the same one. Tested on the web
// (web/src/feed/deck.test.ts). No DOM, no React, no fetch.
import type { DeckState, DuelData, FeedCard, FeedMix, GameAnswer, GameResult, GuessData, QuizData, SpotData } from './types.ts'

export const GAME_TYPES = ['quiz', 'guess', 'duel', 'spot'] as const
export const FACT_TYPES = ['fact', 'onthisday'] as const
export type GameType = (typeof GAME_TYPES)[number]

export const isGame = (type: string): type is GameType => (GAME_TYPES as readonly string[]).includes(type)
/** A card that turns over: a sentence on the front, its story on the back. */
export const isFact = (type: string) => (FACT_TYPES as readonly string[]).includes(type)
export const isDeckType = (type: string) => isGame(type) || isFact(type) || type === 'you'

export const answered = (card: Pick<FeedCard, 'type' | 'data'>) => isGame(card.type) && Boolean(card.data?.result)

/* --------------------------------------------------------------- looks */

/** How each kind of card looks on both clients: what it is called and its flat colour. */
export interface KindLook { label: string; color: string }
/** The dark ink every kind's colour is read in (at least 7:1 on each of them). */
export const CARD_INK = '#10121a'
/** Stories sit on the page's own surface; this colour stands for them in the strip. */
export const STORY_COLOR = '#9aa7c0'
export const KIND_LOOKS: Record<GameType | (typeof FACT_TYPES)[number] | 'you', KindLook> = {
  fact: { label: 'Did you know', color: '#ffc94d' },
  onthisday: { label: 'On this day', color: '#f29bc1' },
  you: { label: 'About you', color: '#e9ecf4' },
  quiz: { label: 'Quiz', color: '#7aa5ff' },
  guess: { label: 'Best guess', color: '#3fd0c9' },
  duel: { label: 'This or that', color: '#ff8a66' },
  spot: { label: 'Name the picture', color: '#b49bff' },
}
const STORY_LABELS: Record<string, string> = {
  read: 'Read', video: 'Video', roundup: 'Roundup', wildcard: 'Wildcard', trending: 'GitHub trending', digest: 'Newsletters',
  design: 'Design to rate', writing: 'Writing to rate',
}
/** The look of any card; a story, or a kind this client does not know, gets the stories' one. */
export const lookOf = (type: string): KindLook =>
  (KIND_LOOKS as Record<string, KindLook | undefined>)[type] || { label: STORY_LABELS[type] || 'Post', color: STORY_COLOR }

export const MIX_OPTIONS: { id: FeedMix; label: string; note: string }[] = [
  { id: 'fun', label: 'Mostly fun', note: 'Facts and games, two stories' },
  { id: 'balanced', label: 'Balanced', note: 'Facts and games, four stories' },
  { id: 'news', label: 'Mostly news', note: 'Seven stories, a few facts and games' },
]
export const DEFAULT_MIX: FeedMix = 'balanced'
export const isMix = (v: unknown): v is FeedMix => MIX_OPTIONS.some((m) => m.id === v)

/* -------------------------------------------------------------- scoring */

/** The most one game is worth. */
export const MAX_POINTS = 3

/** How close a guess is, 0 (a whole slider away) to 1 (exact). */
export function closeness(value: number, truth: number, min: number, max: number): number {
  if (!(max > min)) return value === truth ? 1 : 0
  return Math.max(0, 1 - Math.abs(value - truth) / (max - min))
}

/** Points for picking right at a zoom step: 3 while it is closest in, down to 1. */
export const spotPoints = (zoom: number, steps: number) => Math.max(1, MAX_POINTS - Math.min(Math.max(0, zoom), Math.max(0, steps - 1)))

/** What an answer is worth. A guess counts as right within a tenth of the slider. */
export function scoreAnswer(type: string, data: QuizData & GuessData & DuelData & SpotData, truth: { choice?: number; value?: number }, answer: GameAnswer): { right: boolean; points: number } {
  if (type === 'guess') {
    const near = closeness(Number(answer.value), Number(truth.value), Number(data.min), Number(data.max))
    const points = near >= 0.98 ? 3 : near >= 0.9 ? 2 : near >= 0.75 ? 1 : 0
    return { right: points >= 2, points }
  }
  const right = answer.choice === truth.choice
  if (!right) return { right, points: 0 }
  return { right, points: type === 'spot' ? spotPoints(answer.zoom ?? 0, data.zoom?.length ?? 1) : MAX_POINTS }
}

/** An answer this card can take, or null: an option it has, a value on its slider, a step it zooms to. */
export function validAnswer(type: string, data: QuizData & GuessData & DuelData & SpotData, raw: unknown): GameAnswer | null {
  const a = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  if (type === 'guess') {
    const v = a.value
    return typeof v === 'number' && Number.isFinite(v) && v >= Number(data.min) && v <= Number(data.max) ? { value: v } : null
  }
  const n = data.options?.length ?? 0
  if (typeof a.choice !== 'number' || !Number.isInteger(a.choice) || a.choice < 0 || a.choice >= n) return null
  if (type !== 'spot') return { choice: a.choice }
  const steps = data.zoom?.length ?? 1
  // A step it does not say counts as fully zoomed out, never as the most points.
  const zoom = typeof a.zoom === 'number' && Number.isInteger(a.zoom) && a.zoom >= 0 && a.zoom < steps ? a.zoom : steps - 1
  return { choice: a.choice, zoom }
}

/** Right answers in a row, oldest first: the run now, and the longest. */
export function runsOf(rights: boolean[]): { now: number; best: number } {
  let now = 0
  let best = 0
  for (const r of rights) { now = r ? now + 1 : 0; if (now > best) best = now }
  return { now, best }
}

/* ---------------------------------------------------------------- words */

/** "4,478 m", "71%", "1902": a value as it reads. */
export function valueLabel(value: number, unit = ''): string {
  if (unit === 'year') return String(Math.round(value))
  const n = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(value)
  return unit === '%' ? `${n}%` : unit ? `${n} ${unit}` : n
}

/** "Spot on", "Off by 12 years": how close a guess was. */
export function offBy(value: number, truth: number, unit = ''): string {
  const d = Math.abs(value - truth)
  if (d === 0) return 'Spot on'
  if (unit === 'year') return `Off by ${Math.round(d)} ${Math.round(d) === 1 ? 'year' : 'years'}`
  return `Off by ${valueLabel(Math.round(d * 100) / 100, unit)}`
}

/** The end card's lines: the games, the best run and the facts learned. Never a nag. */
export function deckLines(deck: DeckState): { games: string | null; run: string | null; learned: string | null; next: string | null } {
  const { games, run, learned } = deck
  return {
    games: games.played ? `${games.right} of ${games.played} right today` : null,
    run: run.best >= 2 ? `Best run: ${run.best} in a row` : null,
    learned: learned.total ? `${learned.total} ${learned.total === 1 ? 'fact' : 'facts'} learned` : null,
    next: deck.next,
  }
}

/**
 * A game's sentence around the answer taken out of it: ["The opera ", " opened in 1709."].
 * One part means there is no gap. The parts never hold the answer, so a client draws a
 * box between them and fills it once `result` is there.
 */
export const gapParts = (prompt: string | null | undefined): string[] => String(prompt || '').split(/_{3,}/)

/** The words an "on this day" card says beside its year: "1724: Bach led…" without the "1724: ". */
export function dayText(title: string | null | undefined, year: number | null | undefined): string {
  const t = String(title || '')
  return year != null && t.startsWith(`${year}: `) ? t.slice(String(year).length + 2) : t
}

/** "302 years ago today", or null for a year that is not in the past. */
export function yearsAgo(year: number | null | undefined, dayKey: string): string | null {
  const n = Number(dayKey.slice(0, 4)) - Number(year)
  return year != null && Number.isFinite(n) && n >= 1 ? `${n} ${n === 1 ? 'year' : 'years'} ago today` : null
}

/** The right answer as words: the option, or the value with its unit. Null before he answers. */
export function truthLabel(card: Pick<FeedCard, 'type' | 'data'>): string | null {
  const { result, options, unit } = card.data as GuessData & { options?: (string | { label: string })[] }
  if (!result) return null
  if (result.truth.value != null) return valueLabel(result.truth.value, unit)
  const o = options?.[result.truth.choice ?? -1]
  return o == null ? null : typeof o === 'string' ? o : o.label
}

/** What a played game says first: "Right · 3 points", "Close · 1 point", "Not this time". */
export function resultLabel(result: Pick<GameResult, 'right' | 'points'>): string {
  const p = result.points ? ` · ${result.points} ${result.points === 1 ? 'point' : 'points'}` : ''
  return `${result.right ? 'Right' : result.points ? 'Close' : 'Not this time'}${p}`
}

/** One nudge of the slider: `by` steps, held to its ends and to its own grid. */
export function nudge(value: number, by: number, min: number, max: number, step: number): number {
  const s = step > 0 ? step : 1
  const v = min + Math.round((value - min) / s + by) * s
  return Number(Math.min(max, Math.max(min, v)).toFixed(6))
}

/** "You learned this last week", "You learned this 4 days ago". */
export function learnedLabel(learnedOn: string | null | undefined, dayKey: string): string | null {
  if (!learnedOn) return null
  const days = Math.round((Date.parse(`${dayKey}T00:00:00Z`) - Date.parse(`${learnedOn}T00:00:00Z`)) / 86_400_000)
  if (!Number.isFinite(days) || days < 1) return null
  return days >= 6 ? 'You learned this last week' : `You learned this ${days} ${days === 1 ? 'day' : 'days'} ago`
}

/**
 * Where the page opens: the card he stopped at, or the first one when there is none
 * (or when it is not in today's cards).
 */
export function startAt(cards: Pick<FeedCard, 'id'>[], place: string | null | undefined): number {
  const i = place ? cards.findIndex((c) => c.id === place) : -1
  return i < 0 ? 0 : i
}
