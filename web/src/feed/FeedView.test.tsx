// The Feed page against a fake bridge (./api mocked): a device clock ahead of the
// bridge's 4:00 AM reads the Feed once, not in a loop (F7); a right-click on a read
// card's body opens the chips rather than the reader (F12); a like reaches the end
// card at once (F8); the chip tapped after a touch long-press counts (R2-F2); cards another
// device deals join the deck without a reload (R2-F4);
// and the end card reads the bridge's numbers only after a batch on its way lands
// (R2-F8). Nothing reaches the network.
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FeedCard, FeedState } from './types'

// jsdom has no PointerEvent; a MouseEvent carries button and coordinates.
if (!(globalThis as any).PointerEvent) {
  ;(globalThis as any).PointerEvent = class extends MouseEvent {
    pointerType: string
    constructor(type: string, init: any = {}) { super(type, init); this.pointerType = init.pointerType || 'mouse' }
  }
}
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })

const card = (id: string, over: Partial<FeedCard> = {}): FeedCard => ({
  id, type: 'post', title: `Card ${id}`, summary: 'A summary', reason: null, url: null, author: 'Someone', source: null,
  publishedAt: null, data: { text: `Text of ${id}` }, liked: false, disliked: false, chips: [], opened: false, ...over,
} as FeedCard)

let nextEditionAt = Date.now() + 3_600_000
let cards: FeedCard[] = []
const feed = (over: Partial<FeedState> = {}): FeedState => ({
  enabled: true, dayKey: '2026-12-11', nextEditionAt,
  refreshes: { perDay: 5, used: 5, left: 0, nextReset: nextEditionAt }, pending: null,
  editions: [{ id: 'e1', kind: 'edition', prompt: null, curated: false, createdAt: 1, cards: cards.map((c) => ({ ...c })) }],
  prompts: [], stats: { cards: 0, liked: 0, minutes: 0 }, building: false,
  ...over,
} as unknown as FeedState)

const api = vi.hoisted(() => ({
  getFeed: vi.fn(),
  openEdition: vi.fn(),
  sendSignal: vi.fn(),
  sendSignals: vi.fn(),
  getReader: vi.fn(),
  savePlace: vi.fn(async () => ({ place: null })),
}))
vi.mock('./api', () => ({
  FEED_SETTINGS_SAVED: 'totem:feed-settings-saved',
  getFeed: api.getFeed,
  openEdition: api.openEdition,
  refreshFeed: vi.fn(), askFeed: vi.fn(),
  sendSignal: api.sendSignal, sendSignals: api.sendSignals, getReader: api.getReader, savePlace: api.savePlace,
  answerCard: vi.fn(), getKept: vi.fn(), rateTaste: vi.fn(),
}))

import FeedView from './FeedView'

// jsdom calls its page "prerender"; nothing counts as read unless it shows.
beforeEach(() => {
  localStorage.clear()
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  nextEditionAt = Date.now() + 3_600_000
  cards = [card('c1')]
  api.getFeed.mockReset().mockImplementation(async () => feed())
  api.openEdition.mockReset().mockImplementation(async () => feed())
  api.sendSignal.mockReset().mockImplementation(async (_id: string, kind: string) => ({ liked: kind === 'like', disliked: false, chips: [], opened: false }))
  api.sendSignals.mockReset().mockResolvedValue({ recorded: 0 })
  api.getReader.mockReset().mockReturnValue(new Promise(() => {}))
})
afterEach(cleanup)

const press = (key: string) => fireEvent.keyDown(document.body, { key })
const endCard = () => screen.getByRole('region', { name: "End of today's feed" })
const show = () => render(<FeedView onAuthError={() => {}} onNavigate={() => {}} />)

describe('FeedView', () => {
  it('keeps the links visible and shows the finished topic brief without an extra tap', async () => {
    cards = [card('topic', {
      type: 'roundup', summary: null, summarizing: true,
      data: { label: 'Craft', discovery: true, icon: 'palette', coverItem: 'one', lines: [{ itemId: 'one', title: 'A new glaze', url: 'https://example.org/glaze' }] },
    })]
    api.getFeed.mockResolvedValueOnce(feed({ summarizing: true }))
    cards[0].summarizing = false
    cards[0].summary = 'A kiln can run on less fuel.'
    show()
    const cover = (await screen.findByRole('heading', { name: 'Craft' })).closest('header')!
    expect(within(cover).getByText('Discovery')).toBeTruthy()
    const photo = cover.querySelector('img')!
    expect(photo.getAttribute('src')).toBe('/api/feed/cards/topic/cover')
    expect(screen.getByText('Summarizing…')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'A new glaze' })).toBeTruthy()
    const brief = await screen.findByText('A kiln can run on less fuel.', {}, { timeout: 3500 })
    expect(cover.nextElementSibling).toBe(brief)
    expect(cover.querySelector('img')).toBe(photo)
    expect(api.openEdition).not.toHaveBeenCalled()
  })

  it('keeps the topic and story links when a roundup without a brief loses its cover', async () => {
    cards = [card('topic', {
      type: 'roundup', summary: null,
      data: { label: 'Craft', discovery: true, coverItem: 'one', lines: [{ itemId: 'one', title: 'A new glaze', url: 'https://example.org/glaze' }] },
    })]
    show()
    const link = await screen.findByRole('link', { name: 'A new glaze' })
    const cover = screen.getByText('Craft').closest('header')!
    expect(cover.nextElementSibling?.contains(link)).toBe(true)
    fireEvent.error(cover.querySelector('img')!)
    expect(cover.isConnected).toBe(false)
    expect(screen.getByRole('heading', { name: 'Craft' })).toBeTruthy()
    expect(screen.getByText('Discovery')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'A new glaze' }).getAttribute('href')).toBe('https://example.org/glaze')
  })

  it('reads the Feed a bounded number of times while the device clock is past the bridge’s 4:00 AM', async () => {
    nextEditionAt = Date.now() - 2 * 60_000
    show()
    await screen.findByText('Text of c1')
    await act(async () => { await new Promise((r) => setTimeout(r, 600)) })
    expect(api.getFeed.mock.calls.length).toBeLessThanOrEqual(2)
  })

  it('opens the chips on a right-click over a read card’s body, not the reader', async () => {
    cards = [card('r1', { type: 'read', title: 'A long read', url: 'https://example.com/a', data: { site: 'example.com' } })]
    show()
    const body = await screen.findByRole('button', { name: /Read A long read here/ })
    fireEvent.contextMenu(body)
    expect(screen.getByRole('menu')).toBeTruthy()
    expect(api.getReader).not.toHaveBeenCalled()
  })

  it('counts a like on the end card at once', async () => {
    cards = [card('c1'), card('c2')]
    api.getFeed.mockImplementation(async () => feed({ stats: { cards: 2, liked: 0, minutes: 1 } }))
    show()
    await screen.findByText('Text of c1')
    // The bridge's own numbers never arrive: the like is counted here.
    api.getFeed.mockReturnValue(new Promise(() => {}))
    fireEvent.click(screen.getByRole('button', { name: 'Like' }))
    press('End')
    expect(within(endCard()).getByText(/liked 1/)).toBeTruthy()
  })

  it('takes the first chip tap after a touch long-press, with no click after the hold (R2-F2)', async () => {
    cards = [card('r1', { type: 'read', title: 'A long read', url: 'https://example.com/a', data: { site: 'example.com' } })]
    show()
    const body = await screen.findByRole('button', { name: /Read A long read here/ })
    fireEvent.pointerDown(body, { button: 0, pointerType: 'touch', clientX: 10, clientY: 10 })
    await wait(560)
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.pointerUp(body, { button: 0, pointerType: 'touch', clientX: 10, clientY: 10 })
    const chip = screen.getAllByRole('menuitemcheckbox')[0]
    fireEvent.pointerDown(chip, { button: 0, pointerType: 'touch' })
    fireEvent.pointerUp(chip, { button: 0, pointerType: 'touch' })
    fireEvent.click(chip)
    expect(api.sendSignal).toHaveBeenCalledTimes(1)
    expect(api.getReader).not.toHaveBeenCalled()
  })

  it('takes in the cards another device’s build deals, with no reload and without moving him (R2-F4)', async () => {
    const before = [card('c1')]
    const after = [card('c1'), card('c2')]
    let calls = 0
    api.getFeed.mockImplementation(async () => { cards = ++calls < 3 ? before : after; return feed({ building: calls < 3 }) })
    show()
    expect(await screen.findByText('Card 1 of 1')).toBeTruthy()
    expect(await screen.findByText('Card 1 of 2', {}, { timeout: 6000 })).toBeTruthy()
    expect(calls).toBe(3)
    expect(screen.queryByText(/where you left off/)).toBeNull()
  }, 10_000)

  it('reads the bridge’s numbers for the end card only after a batch on its way has landed (R2-F8)', async () => {
    cards = [card('c1'), card('c2')]
    let land = () => {}
    api.sendSignals.mockImplementation(() => new Promise((r) => { land = () => r({ recorded: 1 }) }))
    show()
    await screen.findByText('Text of c1')
    // c1 stands on the stage long enough to count as seen; then he goes to the end.
    await wait(1300)
    const reads = api.getFeed.mock.calls.length
    press('End')
    await waitFor(() => expect(document.activeElement).toBe(endCard()))
    expect(api.sendSignals).toHaveBeenCalledTimes(1)
    expect(api.sendSignals.mock.calls[0][0]).toContainEqual({ cardId: 'c1', kind: 'seen' })
    // The card beside it was only peeking in: never seen.
    expect(api.sendSignals.mock.calls[0][0].some((s: any) => s.cardId === 'c2')).toBe(false)
    await wait(50)
    expect(api.getFeed.mock.calls.length).toBe(reads)
    await act(async () => { land() })
    await waitFor(() => expect(api.getFeed.mock.calls.length).toBe(reads + 1))
  })
})
