// The desktop stage's pure logic (DeckStage.tsx): where it opens, what a wheel does,
// which keys are free, and how each card reads in the strip. No React, no fetch.
import { answered, gapParts, isGame, lookOf, startAt, truthLabel } from './deck'
import type { DeckState, FeedCard, GameData } from './types'

/** The end card's place in the deck, after the last card. */
export const END = 'end'

/**
 * Where the deck opens: the card he stopped at, or the end card once he has been
 * through to it. `finished` is the last card of the deck he finished, so another
 * round (a new last card) opens at his place again.
 */
export function opensAt(cards: Pick<FeedCard, 'id'>[], place: string | null | undefined, finished: string | null): string | null {
  if (!cards.length) return null
  if (finished && finished === cards[cards.length - 1].id) return END
  return cards[startAt(cards, place)].id
}

export interface WheelState {
  sum: number
  at: number
  /** When it last moved something: a card, or the words inside one. */
  stepAt: number
  /** How strong the turn that is running out still is. */
  peak: number
  /** The last delta's size, and whether every one since a rest was that same size: a mouse's notches. */
  size: number
  steady: boolean
}
export const WHEEL_START: WheelState = { sum: 0, at: 0, stepAt: 0, peak: 0, size: 0, steady: false }
const WHEEL_STEP = 40
const WHEEL_REST = 170
const WHEEL_MIN = 320
/** A slow mouse's notch can be this small (3.2 at 125% zoom); a finger set down on a trackpad starts at 1 or 2. */
const WHEEL_TICK = 3
/** A trackpad sends every 8 to 16 ms; two notches of a mouse are never that close. */
const NOTCH_GAP = 40

/**
 * One notch of a mouse or one flick of a trackpad moves one card. A trackpad keeps
 * sending ever smaller deltas for a second after the fingers lift: those never move a
 * second card, but a new, stronger flick does. A mouse's notches can be any size, so
 * they are told by being the same size each time, with a gap between them.
 */
export function wheelStep(s: WheelState, delta: number, t: number): { state: WheelState; step: -1 | 0 | 1 } {
  const size = Math.abs(delta)
  const rested = t - s.at > WHEEL_REST
  const steady = rested || (s.steady && size === s.size)
  const to = (o: Partial<WheelState>): WheelState => ({ sum: 0, at: t, stepAt: s.stepAt, peak: size, size, steady, ...o })
  if (t - s.stepAt < WHEEL_MIN) return { state: to({}), step: 0 }
  const notch = size >= WHEEL_TICK && (rested || (steady && t - s.at >= NOTCH_GAP))
  if (!notch) {
    // Still the last flick running out: only a clear push past where it had sunk to counts.
    if (s.stepAt > 0 && !rested && s.peak > 0 && size <= Math.max(s.peak * 1.6, 12)) return { state: to({ peak: Math.min(s.peak, size) }), step: 0 }
    const sum = rested || Math.sign(delta) !== Math.sign(s.sum || delta) ? delta : s.sum + delta
    if (Math.abs(sum) < WHEEL_STEP) return { state: to({ sum, peak: 0 }), step: 0 }
  }
  return { state: to({ stepAt: t }), step: delta > 0 ? 1 : -1 }
}

/**
 * The same turn of the wheel spent on a long card's own words. What is left of it when
 * they end is still that turn, so the card is read to its end and the next one leaves it.
 */
export const wheelInside = (delta: number, t: number): WheelState =>
  ({ sum: 0, at: t, stepAt: t, peak: Math.abs(delta), size: Math.abs(delta), steady: false })

/** Whether something between the pointer and the stage can still scroll that way. */
export function scrollsInside(from: Element | null, root: Element, delta: number): boolean {
  for (let el = from; el && el !== root; el = el.parentElement) {
    if (el.scrollHeight <= el.clientHeight + 1) continue
    const over = getComputedStyle(el).overflowY
    if (over !== 'auto' && over !== 'scroll') continue
    if (delta > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 0) return true
  }
  return false
}

const TYPING = 'input:not([type="range"]), textarea, select, [contenteditable=""], [contenteditable="true"]'
const PRESSABLE = 'button, a[href], summary, [role="button"], [role="menuitem"], [role="menuitemcheckbox"]'

/**
 * Whether the deck may take this key: not while he types, with a modifier held, under
 * a dialog or a menu, or from a slider he holds; and Space and Enter belong to the
 * button they are on.
 */
export function deckTakes(e: KeyboardEvent): boolean {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return false
  const el = e.target instanceof Element ? e.target : null
  if (el?.closest(TYPING)) return false
  if (el?.closest('input[type="range"]') && /^(Arrow|Page|Home|End)/.test(e.key)) return false
  if ((e.key === ' ' || e.key === 'Enter') && el?.closest(PRESSABLE)) return false
  return !covered()
}

/** Whether a dialog or a menu is open over the page. */
const covered = () => Boolean(document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]'))

/** Whether the focus may be moved to something in `home`: only from there or from nowhere, never out of what he is typing in or pressing. */
export function mayFocus(home: Element | null | undefined): boolean {
  const on = document.activeElement
  return !covered() && (!on || on === document.body || Boolean(home?.contains(on)))
}

/** How big a card's words are set: by how many there are, so a short fact is loud and a long one fits. */
export function typeSize(text: string): 'xl' | 'l' | 'm' | 's' {
  const n = text.length
  return n <= 70 ? 'xl' : n <= 125 ? 'l' : n <= 190 ? 'm' : 's'
}

/** The next size down, for a question that does not fit its card; null at the smallest. */
export const smallerThan = (size: string): string | null => ({ xl: 'l', l: 'm', m: 's', s: 'xs' } as Record<string, string>)[size] ?? null

/** How a card stands in the strip. Never what a question's answer is. */
export type StripMark = 'right' | 'close' | 'wrong' | 'kept' | null
export const markOf = (card: Pick<FeedCard, 'type' | 'data' | 'liked'>): StripMark =>
  answered(card) ? (card.data.result.right ? 'right' : card.data.result.points ? 'close' : 'wrong') : card.liked ? 'kept' : null

/** "Card 3 of 12, Quiz, not played": a card's name for a screen reader. */
export function cardName(card: Pick<FeedCard, 'type' | 'data' | 'liked'>, i: number, n: number): string {
  const mark = markOf(card)
  const said = mark === 'right' ? ', answered right' : mark === 'close' ? ', answered close' : mark === 'wrong' ? ', answered wrong' : isGame(card.type) ? ', not played' : mark === 'kept' ? (/^(fact|onthisday)$/.test(card.type) ? ', kept' : ', liked') : ''
  return `Card ${i + 1} of ${n}, ${lookOf(card.type).label}${said}`
}

/** The score line over the deck: "4 of 5 right", with the run once there is one. Nothing before the first game. */
export function scoreLine(deck: Pick<DeckState, 'games' | 'run'> | null | undefined): string | null {
  if (!deck?.games.played) return null
  const run = deck.run.now >= 2 ? ` · ${deck.run.now} in a row` : ''
  return `${deck.games.right} of ${deck.games.played} right${run}`
}

/** `inert` for React 18, which drops a boolean one: out of the tab order and unread while `on`. */
export const inertWhen = (on: boolean): Record<string, string> => (on ? { inert: '', 'aria-hidden': 'true' } : {})

/** A played game as one line, its answer in place: what he missed, on the end card. */
export function answeredLine(card: FeedCard): string {
  const d = card.data as GameData
  const truth = truthLabel(card)
  if (!truth) return ''
  const parts = gapParts(d.prompt)
  return parts.length > 1 ? parts.join(truth) : d.prompt ? `${truth}: ${d.prompt}` : `${d.question || card.title || ''} ${truth}`.trim()
}
