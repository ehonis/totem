// The card extras and Weekly Wrapped on the Feed page, against a fake bridge (every
// api module mocked): Explain and the saves call only their own routes, never a
// refresh; a wrap asked in the prompt box at 0 refreshes asks Wrapped, not the web;
// too little answers one line; a wrap opens as slides; the chat icon starts a chat
// about the card. Nothing reaches the network.
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FeedCard, FeedState } from '../types'

const card = (id: string, over: Partial<FeedCard> = {}): FeedCard => ({
  id, type: 'read', title: `Card ${id}`, summary: 'A summary', reason: null, url: 'https://example.com/a', author: null, source: { id: 's', label: 'Example' },
  publishedAt: null, data: { site: 'example.com', minutes: 6 }, liked: false, disliked: false, chips: [], opened: false,
  extras: { offers: { explain: true, collapse: true }, explain: null, points: null, saved: { memory: false, task: false } }, ...over,
} as FeedCard)

let cards: FeedCard[] = []
const feed = (): FeedState => ({
  enabled: true, dayKey: '2026-12-11', nextEditionAt: Date.now() + 3_600_000,
  refreshes: { perDay: 5, used: 5, left: 0, nextReset: Date.now() + 3_600_000 }, pending: null,
  editions: [{ id: 'e1', kind: 'edition', prompt: null, curated: false, createdAt: 1, cards: cards.map((c) => ({ ...c })) }],
  prompts: [], stats: { cards: 0, liked: 0, minutes: 0 }, building: false,
} as unknown as FeedState)

const feedApi = vi.hoisted(() => ({ getFeed: vi.fn(), openEdition: vi.fn(), refreshFeed: vi.fn(), askFeed: vi.fn(), sendSignal: vi.fn(), sendSignals: vi.fn(), getReader: vi.fn(), answerCard: vi.fn(), savePlace: vi.fn(), getKept: vi.fn(), rateTaste: vi.fn() }))
vi.mock('../api', () => ({ FEED_SETTINGS_SAVED: 'totem:feed-settings-saved', ...feedApi }))
const extrasApi = vi.hoisted(() => ({ explainCard: vi.fn(), collapseCard: vi.fn(), saveCardToMemory: vi.fn(), saveCardAsTask: vi.fn() }))
vi.mock('./api', () => extrasApi)
const wrapApi = vi.hoisted(() => ({ getWrapped: vi.fn(), askWrap: vi.fn(), acceptSuggestion: vi.fn(), declineSuggestion: vi.fn() }))
vi.mock('../wrapped/api', () => wrapApi)
const chat = vi.hoisted(() => ({ startChatAbout: vi.fn(), chatAboutAuthError: vi.fn() }))
vi.mock('../../chat/about/start', () => chat)

import FeedView from '../FeedView'

const extras = (over = {}) => ({ offers: { explain: true, collapse: true }, explain: null, points: null, saved: { memory: false, task: false }, ...over })
const week = {
  id: 'w1', kind: 'week', part: null, range: { from: '2026-11-30', to: '2026-12-06' }, parts: ['dev', 'prompting', 'life'],
  slides: [
    { part: 'intro', kicker: 'Nov 30 – Dec 6', big: 'Your week', unit: 'wrapped', line: 'Three parts of it had enough to show.' },
    { part: 'dev', kicker: 'Dev', big: '6', unit: 'pull requests merged', line: 'Most in totem.' },
    { part: 'suggestions', kicker: 'Between the lines', big: 'For next week', line: 'Accept one.' },
  ],
  suggestions: [{ id: 's1', title: 'Settle stale threads', body: 'Some may wait on you.', evidence: '30 threads, 6 PRs', effect: 'task', decision: 'pending', applied: false }],
  createdAt: 1,
}

beforeEach(() => {
  cards = [card('c1')]
  feedApi.getFeed.mockReset().mockImplementation(async () => feed())
  feedApi.openEdition.mockReset().mockImplementation(async () => feed())
  feedApi.refreshFeed.mockReset()
  feedApi.askFeed.mockReset()
  feedApi.sendSignal.mockReset().mockResolvedValue({ liked: false, disliked: false, chips: [], opened: true })
  feedApi.sendSignals.mockReset().mockResolvedValue({ recorded: 0 })
  for (const f of Object.values(extrasApi)) f.mockReset()
  for (const f of Object.values(wrapApi)) f.mockReset()
  wrapApi.getWrapped.mockResolvedValue({ week: null, parts: [] })
  chat.startChatAbout.mockReset().mockResolvedValue(undefined)
})
afterEach(cleanup)

/** The ask box and the wrap chips stand behind one button. */
const openAsk = async () => fireEvent.click(await screen.findByRole('button', { name: 'Ask' }))
const show = () => render(<FeedView onAuthError={() => {}} onNavigate={() => {}} />)

describe('card extras', () => {
  it('explains a card on a tap, spending nothing, and keeps the answer on the card', async () => {
    extrasApi.explainCard.mockResolvedValue(extras({ explain: 'One short paragraph.' }))
    show()
    fireEvent.click(await screen.findByRole('button', { name: /Explain like I’m busy/ }))
    expect(await screen.findByText('One short paragraph.')).toBeTruthy()
    expect(extrasApi.explainCard).toHaveBeenCalledWith('c1')
    expect(screen.queryByRole('button', { name: /Explain like I’m busy/ })).toBeNull()
    expect(feedApi.refreshFeed).not.toHaveBeenCalled()
    expect(feedApi.askFeed).not.toHaveBeenCalled()
  })

  it('collapses a long card into three points', async () => {
    extrasApi.collapseCard.mockResolvedValue(extras({ points: ['One', 'Two', 'Three'] }))
    show()
    fireEvent.click(await screen.findByRole('button', { name: /3 key points/ }))
    const list = await screen.findByRole('list', { name: 'Key points' })
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['One', 'Two', 'Three'])
  })

  it('saves to memory or as a task only from the long-press menu, each once', async () => {
    extrasApi.saveCardToMemory.mockResolvedValue(extras({ saved: { memory: true, task: false } }))
    show()
    await screen.findByText('Card c1')
    expect(extrasApi.saveCardToMemory).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /^More:/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Save to memory' }))
    await waitFor(() => expect(extrasApi.saveCardToMemory).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: /^More:/ }))
    const done = await screen.findByRole('menuitem', { name: 'Saved to memory' })
    expect((done as HTMLButtonElement).disabled).toBe(true)
    expect(extrasApi.saveCardAsTask).not.toHaveBeenCalled()
  })

  it('draws a wildcard labelled, as the card it wraps', async () => {
    cards = [card('w', { type: 'wildcard', data: { inner: 'read', site: 'moss.example', label: 'Wildcard' } })]
    show()
    expect(await screen.findByText('Wildcard')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Read Card w here/ })).toBeTruthy()
  })

  it('starts a chat about the card from its quiet icon', async () => {
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Chat about this card' }))
    expect(chat.startChatAbout).toHaveBeenCalledTimes(1)
    expect(chat.startChatAbout.mock.calls[0][0]).toMatchObject({ place: 'feed.card', title: 'Feed card: Card c1' })
  })

  it('sends a lapsed session to sign-in, and says when the chat could not start', async () => {
    const { AuthError } = await import('../../api')
    chat.startChatAbout.mockRejectedValueOnce(new AuthError('signed out'))
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Chat about this card' }))
    await waitFor(() => expect(chat.chatAboutAuthError).toHaveBeenCalledTimes(1))
  })
})

describe('Weekly Wrapped', () => {
  it('asks Wrapped, not the web, for a wrap typed at 0 refreshes', async () => {
    wrapApi.askWrap.mockResolvedValue({ refused: 'Not enough dev this week for a wrap: it needs at least 3 merged pull requests or 5 T3 Code threads.' })
    show()
    await openAsk()
    const box = await screen.findByRole('textbox', { name: /Ask the Feed/ })
    expect((box as HTMLInputElement).disabled).toBe(false)
    fireEvent.change(box, { target: { value: 'AI news' } })
    expect((screen.getByRole('button', { name: 'Ask (one refresh)' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(box, { target: { value: 'dev wrap' } })
    fireEvent.click(screen.getByRole('button', { name: 'Wrap (free)' }))
    await waitFor(() => expect(wrapApi.askWrap).toHaveBeenCalledWith('dev'))
    expect(await screen.findByText(/^Not enough dev this week/)).toBeTruthy()
    expect(feedApi.askFeed).not.toHaveBeenCalled()
    expect(feedApi.refreshFeed).not.toHaveBeenCalled()
  })

  it('opens a wrap from a chip as slides, and steps through them', async () => {
    wrapApi.askWrap.mockResolvedValue({ wrap: { ...week, id: null, kind: 'part', suggestions: [] } })
    show()
    await openAsk()
    fireEvent.click(await screen.findByRole('listitem', { name: /^Wrap my week/ }))
    const deck = await screen.findByRole('dialog', { name: 'Wrapped' })
    expect(within(deck).getByText('Your week')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'ArrowRight' })
    expect(within(deck).getByText('pull requests merged')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('leaves Space to a focused button, and turns the slide with it elsewhere', async () => {
    const outro = { part: 'outro', kicker: 'That was the week', big: 'See you Sunday', line: 'Next wrap in seven days.' }
    wrapApi.getWrapped.mockResolvedValue({ week: { ...week, slides: [...week.slides, outro] }, parts: [] })
    show()
    fireEvent.click(await screen.findByRole('button', { name: /Your week, wrapped/ }))
    const deck = await screen.findByRole('dialog', { name: 'Your week, wrapped' })
    const close = within(deck).getByRole('button', { name: 'Close' })
    expect(document.activeElement).toBe(close)
    fireEvent.keyDown(close, { key: ' ' })
    expect(within(deck).getByText('Your week')).toBeTruthy()
    fireEvent.keyDown(document.body, { key: ' ' })
    expect(within(deck).getByText('pull requests merged')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'ArrowLeft' })
    fireEvent.keyDown(document, { key: 'ArrowRight' })
    fireEvent.keyDown(document, { key: 'ArrowRight' })
    const accept = within(deck).getByRole('button', { name: 'Accept' })
    accept.focus()
    fireEvent.keyDown(accept, { key: ' ' })
    expect(within(deck).queryByText('See you Sunday')).toBeNull()
    expect(within(deck).getByRole('button', { name: 'Accept' })).toBe(accept)
  })

  it('shows the Sunday wrap’s banner and accepts a suggestion only on his tap', async () => {
    wrapApi.getWrapped.mockResolvedValue({ week, parts: [] })
    wrapApi.acceptSuggestion.mockResolvedValue({ applied: true, result: 'task:t1' })
    show()
    fireEvent.click(await screen.findByRole('button', { name: /Your week, wrapped/ }))
    const deck = await screen.findByRole('dialog', { name: 'Your week, wrapped' })
    fireEvent.keyDown(document, { key: 'ArrowRight' })
    fireEvent.keyDown(document, { key: 'ArrowRight' })
    expect(within(deck).getByText('Accept to make it a task')).toBeTruthy()
    expect(wrapApi.acceptSuggestion).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(within(deck).getByRole('button', { name: 'Accept' })) })
    expect(wrapApi.acceptSuggestion).toHaveBeenCalledWith('s1')
    expect(await within(deck).findByText('Made a task')).toBeTruthy()
  })
})
