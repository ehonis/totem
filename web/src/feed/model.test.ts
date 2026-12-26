import { describe, expect, it } from 'vitest'

import {
  cardKind, clock, digestArchiveCue, digestToggleLabel, dislikeSignal, editionBreaks, newsToFeedStatus, endCard, feedErrorText, focusCard, likeSignal, liveStats, openLabel, rated, readTag,
  refreshDots, streamOf, timeAgo, turnsOver, videoEmbedUrl, visibleRatios, withCard, worthFromLabel,
} from './model'
import type { FeedCard, FeedEdition, FeedState } from './types'

const card = (id: string, extra: Partial<FeedCard> = {}): FeedCard => ({
  id, type: 'post', title: null, summary: null, reason: null, url: null, author: null, source: null,
  publishedAt: null, data: {}, liked: false, disliked: false, chips: [], opened: false, ...extra,
})
const edition = (id: string, createdAt: number, cards: FeedCard[], extra: Partial<FeedEdition> = {}): FeedEdition => ({
  id, kind: 'edition', prompt: null, curated: false, createdAt, cards, ...extra,
})

describe('refresh dots', () => {
  it('lights one dot per refresh still to spend', () => {
    expect(refreshDots({ perDay: 5, left: 3 })).toEqual([true, true, true, false, false])
    expect(refreshDots({ perDay: 5, left: 0 })).toEqual([false, false, false, false, false])
  })
  it('draws none for 0 a day or more than fit', () => {
    expect(refreshDots({ perDay: 0, left: 0 })).toEqual([])
    expect(refreshDots({ perDay: 20, left: 4 })).toEqual([])
  })
})

describe('the end card', () => {
  const next = Date.UTC(2026, 11, 12, 9, 0) // 4:00 AM in New York
  it('offers a refresh while any are left', () => {
    const end = endCard({ cards: 9, liked: 4, minutes: 6 }, { left: 3 }, next, 'America/New_York')
    expect(end).toMatchObject({ title: "That's it for today", button: 'Refresh · 3 left', canRefresh: true, next: 'New edition at 4:00 AM' })
    expect(end.line).toBe('You read 9 cards and liked 4. Totem will use that tomorrow.')
    expect(end.stats.map((s) => s.value)).toEqual(['9', '4', '6m'])
  })
  it('says no refreshes left at 0 and cannot refresh', () => {
    const end = endCard({ cards: 1, liked: 0, minutes: 0 }, { left: 0 }, next, 'America/New_York')
    expect(end.button).toBe('No refreshes left')
    expect(end.canRefresh).toBe(false)
    expect(end.line).toBe('You read 1 card. Totem will use that tomorrow.')
  })
})

describe('the stream', () => {
  const state = { editions: [edition('b', 20, [card('3')], { kind: 'prompt', prompt: 'AI news' }), edition('a', 10, [card('1'), card('2')])] }
  it('reads the first edition, then each refresh', () => {
    expect(streamOf(state).map((c) => c.id)).toEqual(['1', '2', '3'])
    expect(editionBreaks(state.editions)).toEqual([{ at: 2, label: '“AI news”' }])
  })
  it('draws a type it does not know as a post', () => {
    expect(cardKind('video')).toBe('video')
    expect(cardKind('wrapped-slide')).toBe('post')
  })
})

describe('ratings', () => {
  it('toggles a like and a dislike', () => {
    expect(likeSignal({ liked: false })).toBe('like')
    expect(likeSignal({ liked: true })).toBe('unlike')
    expect(dislikeSignal({ disliked: true })).toBe('undislike')
    const liked = rated(card('1'), 'like')
    expect(liked.liked).toBe(true)
    expect(rated(liked, 'dislike')).toMatchObject({ liked: false, disliked: true })
    expect(rated(card('1'), 'too_long').chips).toEqual(['too_long'])
  })
  it('updates one card in the state', () => {
    const s = { editions: [edition('a', 1, [card('1'), card('2')])] } as FeedState
    expect(streamOf(withCard(s, '2', (c) => rated(c, 'like'))).map((c) => c.liked)).toEqual([false, true])
  })
})

describe('labels', () => {
  it('formats times and lengths', () => {
    expect(clock(252)).toBe('4:12')
    expect(clock(3723)).toBe('1:02:03')
    expect(timeAgo(1000, 1000 + 2 * 3600_000)).toBe('2h')
    expect(timeAgo(1000, 1000 + 30_000)).toBe('now')
    expect(worthFromLabel({ worthFrom: 252 })).toBe('Worth watching from 4:12')
    expect(worthFromLabel({ worthFrom: null })).toBeNull()
    expect(readTag({ minutes: 4 })).toBe('Read · 4 min')
  })
  it('embeds only a valid video id, from where it is worth watching', () => {
    expect(videoEmbedUrl({ videoId: 'dQw4w9WgXcQ', worthFrom: 252 })).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&rel=0&playsinline=1&start=252')
    expect(videoEmbedUrl({ videoId: 'x"><script>' })).toBeNull()
  })
  it('names where a card opens', () => {
    expect(openLabel({ type: 'video', url: 'https://youtube.com/watch?v=x', data: {} })).toBe('Open on YouTube')
    expect(openLabel({ type: 'post', url: 'https://x.com/t3dotgg/status/1', data: {} })).toBe('Open on X')
    expect(openLabel({ type: 'read', url: 'https://www.simonwillison.net/a', data: {} })).toBe('Open on simonwillison.net')
    expect(openLabel({ type: 'read', url: 'javascript:alert(1)', data: {} })).toBeNull()
  })
  it('explains a refusal', () => {
    expect(feedErrorText('NO_REFRESHES_LEFT', 'x')).toMatch(/No refreshes left/)
    expect(feedErrorText(undefined, 'Boom')).toBe('Boom')
  })
})

describe('reading time and the end card\'s numbers', () => {
  it('counts dwell for the one card being read, never two at once', () => {
    const order = ['a', 'b', 'c']
    expect(focusCard(order, new Map([['a', 1], ['b', 1], ['c', 0.3]]))).toBe('a')
    expect(focusCard(order, new Map([['a', 0.55], ['b', 0.9]]))).toBe('b')
    expect(focusCard(order, new Map([['a', 0.4], ['b', 0.2]]))).toBeNull()
  })
  it('counts likes from the cards, so a like shows on the end card at once', () => {
    const s = { stats: { cards: 4, liked: 0, minutes: 3 }, editions: [edition('a', 1, [card('1', { liked: true }), card('2'), card('3', { liked: true })])] }
    expect(liveStats(s)).toEqual({ cards: 4, liked: 2, minutes: 3 })
  })
  it('turns over at 4:00 AM once, even with a device clock ahead of the bridge', () => {
    expect(turnsOver(1000, 2000, null)).toBe(false)
    expect(turnsOver(2000, 2000, null)).toBe(true)
    expect(turnsOver(2500, 2000, 2000)).toBe(false)
    expect(turnsOver(9000, 5000, 2000)).toBe(true)
  })
})

describe('what is on screen (the app)', () => {
  it('measures only the cards in the stream now, never a layout left from yesterday (R2-F6)', () => {
    const layouts = new Map([['old1', { y: 0, h: 400 }], ['old2', { y: 400, h: 400 }], ['new1', { y: 0, h: 400 }]])
    const r = visibleRatios(['new1'], layouts, { offset: 100, top: 100, height: 800 })
    expect([...r.keys()]).toEqual(['new1'])
    expect(r.get('new1')).toBe(1)
  })
  it('counts a card taller than the screen by the screen, and a card half off as half', () => {
    const layouts = new Map([['tall', { y: 0, h: 2000 }], ['half', { y: 2000, h: 400 }]])
    expect(visibleRatios(['tall'], layouts, { offset: 0, top: 0, height: 800 }).get('tall')).toBe(1)
    expect(visibleRatios(['half'], layouts, { offset: 0, top: 1800, height: 400 }).get('half')).toBe(0.5)
    expect(visibleRatios(['missing'], layouts, { offset: 0, top: 0, height: 800 }).size).toBe(0)
  })
})

describe('the newsletter digest (#476 r4 U1, N2)', () => {
  const line = (n: number) => ({ itemId: `i${n}`, from: 'Sender', subject: `Issue ${n}`, snippet: null, url: null, messageId: `me:${n}`, archivable: true })
  it('says when the mail leaves the inbox, from the card itself', () => {
    expect(digestArchiveCue({ archives: true, lines: [line(1), line(2), line(3)] })).toBe('Leaves your inbox once you open this card.')
    expect(digestArchiveCue({ archives: true, lines: [line(1), line(2)] })).toBe('Leaves your inbox once shown.')
    expect(digestArchiveCue({ archives: true, lines: [line(1)] })).toBe('Leaves your inbox once shown.')
  })
  it('says nothing when the card archives nothing', () => {
    expect(digestArchiveCue({ archives: false, lines: [line(1), line(2), line(3)] })).toBeNull()
    expect(digestArchiveCue({ lines: [line(1)] })).toBeNull()
    expect(digestArchiveCue({ archives: true, lines: [] })).toBeNull()
  })
  it('opens one newsletter with "Show", more with "Show all N"', () => {
    expect(digestToggleLabel(false, 1)).toBe('Show')
    expect(digestToggleLabel(false, 3)).toBe('Show all 3')
    expect(digestToggleLabel(true, 3)).toBe('Hide')
  })
})

describe('the news switch status (#476 r4 U2)', () => {
  it('follows the switches as they are, the moment the Feed is turned on', () => {
    expect(newsToFeedStatus(true, { on: true })).toBe('Cards now')
    expect(newsToFeedStatus(true, { on: false })).toBe('Still pushes')
    expect(newsToFeedStatus(false, { on: true })).toBe('The Feed is off, so they push as before')
  })
})
