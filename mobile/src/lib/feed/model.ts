// The Feed page's pure logic, one copy for the web and the iPhone app: mirrored
// byte for byte to mobile/src/lib/feed/model.ts (mobile/src/features/feed/shared.test.ts).
// Tested on the web (web/src/feed/model.test.ts). No DOM, no React, no fetch.
import type { ChipKind, DigestData, FeedCard, FeedEdition, FeedRefreshes, FeedState, FeedStats, KnownCardType, SignalKind } from './types'
import { CARD_TYPE_NAMES } from './types.ts'

/** Past this many refreshes a day the header shows the count alone, no dots. */
export const MAX_DOTS = 10

/** The header's dots: one per refresh a day, lit while still to spend. */
export function refreshDots(r: Pick<FeedRefreshes, 'perDay' | 'left'>): boolean[] {
  if (r.perDay <= 0 || r.perDay > MAX_DOTS) return []
  return Array.from({ length: r.perDay }, (_, i) => i < r.left)
}

export const leftLabel = (left: number) => `${left} left`

/** A type the client draws, or 'post' for one a newer bridge added. */
export function cardKind(type: string): KnownCardType {
  return (CARD_TYPE_NAMES as readonly string[]).includes(type) ? (type as KnownCardType) : 'post'
}

/** Every card of the day in reading order: the first edition, then each refresh. */
export function streamOf(state: Pick<FeedState, 'editions'> | null): FeedCard[] {
  if (!state) return []
  return [...state.editions].sort((a, b) => a.createdAt - b.createdAt).flatMap((e) => e.cards)
}

/** Where each refresh begins in the stream, for its divider ("Refresh" or the prompt asked). */
export function editionBreaks(editions: FeedEdition[]): { at: number; label: string }[] {
  const out: { at: number; label: string }[] = []
  let at = 0
  for (const e of [...editions].sort((a, b) => a.createdAt - b.createdAt)) {
    if (at > 0 && e.cards.length) out.push({ at, label: e.kind === 'prompt' && e.prompt ? `“${e.prompt}”` : 'Refresh' })
    at += e.cards.length
  }
  return out
}

/** The day has not started: no edition yet. */
export const needsEdition = (state: Pick<FeedState, 'enabled' | 'editions'> | null) => Boolean(state?.enabled && state.editions.length === 0)

export interface EndCard {
  title: string
  line: string
  stats: { value: string; label: string }[]
  button: string
  canRefresh: boolean
  next: string
}

/** The end card: what was read today and what is left. */
export function endCard(stats: FeedStats, refreshes: Pick<FeedRefreshes, 'left'>, nextEditionAt: number, timeZone?: string): EndCard {
  const read = stats.cards
  const line = read === 0
    ? 'Nothing read yet today.'
    : `You read ${read} ${read === 1 ? 'card' : 'cards'}${stats.liked ? ` and liked ${stats.liked}` : ''}. Totem will use that tomorrow.`
  const canRefresh = refreshes.left > 0
  return {
    title: "That's it for today",
    line,
    stats: [
      { value: String(read), label: read === 1 ? 'card' : 'cards' },
      { value: String(stats.liked), label: 'liked' },
      { value: `${stats.minutes}m`, label: 'spent' },
    ],
    button: canRefresh ? `Refresh · ${leftLabel(refreshes.left)}` : 'No refreshes left',
    canRefresh,
    next: `New edition at ${clockLabel(nextEditionAt, timeZone)}`,
  }
}

/** "4:00 AM", in the given zone (the device's when none). */
export function clockLabel(ms: number, timeZone?: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', ...(timeZone ? { timeZone } : {}) }).format(new Date(ms))
  } catch {
    return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(new Date(ms))
  }
}

/** "4:12", "1:02:03": a video position or length. */
export function clock(seconds: number | null | undefined): string {
  const s = Math.max(0, Math.floor(Number(seconds) || 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

/** "now", "12m", "2h", "3d": how long ago, as the card's meta line says it. */
export function timeAgo(ms: number | null | undefined, now: number): string {
  if (!ms) return ''
  const mins = Math.floor((now - ms) / 60000)
  if (mins < 1) return 'now'
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  return `${Math.floor(hours / 24)}d`
}

/** The video card's line: "Worth watching from 4:12". */
export function worthFromLabel(data: { worthFrom?: number | null }): string | null {
  return data.worthFrom && data.worthFrom > 0 ? `Worth watching from ${clock(data.worthFrom)}` : null
}

/** "Read · 4 min". */
export function readTag(data: { minutes?: number | null }): string {
  return data.minutes && data.minutes > 0 ? `Read · ${Math.round(data.minutes)} min` : 'Read'
}

const YT_ID = /^[A-Za-z0-9_-]{6,20}$/

/** The embedded player's address, from the start worth watching; null for no valid id. */
export function videoEmbedUrl(data: { videoId?: string | null; worthFrom?: number | null }, autoplay = true): string | null {
  if (!data.videoId || !YT_ID.test(data.videoId)) return null
  const q = [`autoplay=${autoplay ? 1 : 0}`, 'rel=0', 'playsinline=1']
  if (data.worthFrom && data.worthFrom > 0) q.push(`start=${Math.floor(data.worthFrom)}`)
  return `https://www.youtube-nocookie.com/embed/${data.videoId}?${q.join('&')}`
}

export function videoThumb(data: { videoId?: string | null }): string | null {
  return data.videoId && YT_ID.test(data.videoId) ? `https://i.ytimg.com/vi/${data.videoId}/hqdefault.jpg` : null
}

/** "Open on YouTube", "Open on X", "Open on simonwillison.net": always a deliberate tap. */
export function openLabel(card: Pick<FeedCard, 'type' | 'url' | 'data'>): string | null {
  if (!card.url || !/^https?:\/\//i.test(card.url)) return null
  if (card.type === 'video') return 'Open on YouTube'
  if (card.data?.platform) return `Open on ${card.data.platform}`
  try {
    const host = new URL(card.url).hostname.replace(/^www\./, '')
    if (host === 'x.com' || host === 'twitter.com') return 'Open on X'
    if (host.endsWith('youtube.com') || host === 'youtu.be') return 'Open on YouTube'
    return `Open on ${host}`
  } catch {
    return null
  }
}

export const CHIP_OPTIONS: { kind: ChipKind; label: string }[] = [
  { kind: 'less_topic', label: 'Less of this topic' },
  { kind: 'too_long', label: 'Too long' },
  { kind: 'already_knew', label: 'Already knew' },
]

/** The signal a heart tap sends: a like, or taking one back. */
export const likeSignal = (card: Pick<FeedCard, 'liked'>): SignalKind => (card.liked ? 'unlike' : 'like')
export const dislikeSignal = (card: Pick<FeedCard, 'disliked'>): SignalKind => (card.disliked ? 'undislike' : 'dislike')

/** A card as it reads straight after a rating, before the bridge answers. */
export function rated(card: FeedCard, kind: SignalKind): FeedCard {
  switch (kind) {
    case 'like': return { ...card, liked: true, disliked: false }
    case 'unlike': return { ...card, liked: false }
    case 'dislike': return { ...card, disliked: true, liked: false }
    case 'undislike': return { ...card, disliked: false }
    case 'less_topic': case 'too_long': case 'already_knew':
      return card.chips.includes(kind) ? card : { ...card, chips: [...card.chips, kind] }
    case 'opened': return { ...card, opened: true }
    default: return card
  }
}

/** Replace one card everywhere it appears in the state. */
export function withCard(state: FeedState, id: string, update: (card: FeedCard) => FeedCard): FeedState {
  return { ...state, editions: state.editions.map((e) => ({ ...e, cards: e.cards.map((c) => (c.id === id ? update(c) : c)) })) }
}

/** A card has been seen once this much of it was on screen for this long. */
export const SEEN_VISIBLE = 0.6
export const SEEN_MS = 1200
/** Dwell is sent in one batch at most this often, in seconds per card. */
export const DWELL_FLUSH_MS = 15000

/**
 * The one card being read now: the most visible card at least half on screen, the
 * earlier one on a tie. Dwell is counted for this card alone, so two cards on a
 * tall screen never count the same second twice.
 */
export function focusCard(order: string[], ratios: Map<string, number>, min = 0.5): string | null {
  let best: string | null = null
  let bestRatio = min
  for (const id of order) {
    const r = ratios.get(id) || 0
    if (r > bestRatio || (best == null && r >= bestRatio)) { best = id; bestRatio = r }
  }
  return best
}

/**
 * How much of each card is on screen (0–1; a card taller than the screen counts by
 * the screen's height), from each card's layout and the scroll position. Only the
 * cards in `order`, the stream as it stands: a layout left from yesterday's cards
 * never counts.
 */
export function visibleRatios(order: string[], layouts: Map<string, { y: number; h: number }>, view: { offset: number; top: number; height: number }): Map<string, number> {
  const ratios = new Map<string, number>()
  for (const id of order) {
    const l = layouts.get(id)
    if (!l) continue
    const y = view.offset + l.y
    const shown = Math.max(0, Math.min(y + l.h, view.top + view.height) - Math.max(y, view.top))
    ratios.set(id, l.h > 0 && view.height > 0 ? shown / Math.min(l.h, view.height) : 0)
  }
  return ratios
}

/** While another device or the Curator builds, the page reads the Feed this often, for at most this long. */
export const BUILD_POLL_MS = 2000
export const BUILD_POLL_FOR_MS = 6 * 60_000

/**
 * The end card's numbers as they stand on this device: likes counted from the cards
 * (a like lands at once), cards read and minutes from the bridge, resynced when the
 * end card comes into view.
 */
export function liveStats(state: Pick<FeedState, 'editions' | 'stats'>): FeedStats {
  return { ...state.stats, liked: streamOf(state).filter((c) => c.liked).length }
}

/**
 * Whether a page left open should read the Feed again because 4:00 AM passed: once
 * per new-edition time, so a device clock ahead of the bridge's never reloads in a loop.
 */
export const turnsOver = (now: number, nextEditionAt: number, reloadedFor: number | null) => now >= nextEditionAt && reloadedFor !== nextEditionAt

/** What a refusal from the bridge says to the owner. */
export function feedErrorText(code: string | undefined, message: string): string {
  switch (code) {
    case 'NO_REFRESHES_LEFT': return 'No refreshes left today. A new edition comes at 4:00 AM.'
    case 'NOTHING_NEW': return 'Nothing new to show right now. That refresh was not spent.'
    case 'NO_CURATOR': return message || 'Asking needs a Claude account. Set one up in Settings → Providers.'
    case 'NEW_DAY': return 'A new day began while that was loading. That refresh was not spent.'
    case 'FEED_BUSY': return 'The Feed is already building. Try again in a moment.'
    case 'FEED_OFF': return 'The Feed is off. Turn it on in Settings → Feed.'
    default: return message || 'Something went wrong.'
  }
}

/** The refreshes setting's note when a change waits for tomorrow. */
export function pendingNote(pending: { perDay: number; from: string } | null): string | null {
  return pending ? `Changes to ${pending.perDay} a day from ${pending.from}.` : null
}

/**
 * What a digest card tells the owner it does to his mail, from the card itself: its
 * newsletters leave the inbox once he opens a card that folds lines away (more than
 * two), else once it is shown (feed/service.ts). Nothing when archiving was off.
 */
export function digestArchiveCue(data: Pick<DigestData, 'lines' | 'archives'>): string | null {
  const lines = Array.isArray(data?.lines) ? data.lines : []
  if (data?.archives !== true || !lines.length) return null
  return lines.length > 2 ? 'Leaves your inbox once you open this card.' : 'Leaves your inbox once shown.'
}

/** The digest's open toggle: "Show" for one newsletter, "Show all 3" for more. */
export const digestToggleLabel = (open: boolean, count: number) => (open ? 'Hide' : count === 1 ? 'Show' : `Show all ${count}`)

/**
 * The status beside "News pushes become cards": what the switches say now, not what
 * the server last worked out (`toFeed` is false while the Feed was off), so it reads
 * right the moment the Feed is turned on.
 */
export function newsToFeedStatus(feedOn: boolean, news: { on: boolean }): string {
  if (!feedOn) return 'The Feed is off, so they push as before'
  return news.on ? 'Cards now' : 'Still pushes'
}
