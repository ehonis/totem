// The deck played by hand and by keyboard alone against a fake bridge (./api mocked):
// every kind of card, what a screen reader is told before and after an answer, an
// answer that never arrives, a picture that never loads, a deck left half-way and one
// finished, the kept shelf, and another round. Nothing reaches the network.
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DeckState, FeedCard, FeedState } from './types'

const api = vi.hoisted(() => ({
  getFeed: vi.fn(), openEdition: vi.fn(), refreshFeed: vi.fn(), askFeed: vi.fn(), sendSignal: vi.fn(), sendSignals: vi.fn(),
  getReader: vi.fn(), answerCard: vi.fn(), savePlace: vi.fn(), getKept: vi.fn(), rateTaste: vi.fn(),
}))
vi.mock('./api', () => ({ FEED_SETTINGS_SAVED: 'totem:feed-settings-saved', ...api }))
vi.mock('./wrapped/api', () => ({ getWrapped: vi.fn(async () => ({ week: null, parts: [] })), askWrap: vi.fn(), acceptSuggestion: vi.fn(), declineSuggestion: vi.fn() }))
const chat = vi.hoisted(() => ({ startChatAbout: vi.fn(async () => {}), chatAboutAuthError: vi.fn() }))
vi.mock('../chat/about/start', () => chat)

import { ApiError, AuthError } from '../api'
import FeedView from './FeedView'
import VideoBody from './cards/VideoBody'

const source = { label: 'Wikipedia', url: null, license: 'CC BY-SA 4.0' }
const card = (id: string, type: string, data: any, title: string | null = null): FeedCard => ({
  id, type, title, summary: null, reason: null, url: null, author: null, source: { id: 'w', label: 'Wikipedia' }, publishedAt: null, data, liked: false, disliked: false, chips: [], opened: false,
} as FeedCard)
const FACT = card('fact', 'fact', { story: 'It turns once in 243 days.', source: { ...source, url: 'https://example.org/venus' } }, 'A day on Venus is longer than its year.')
const QUIZ = card('quiz', 'quiz', { question: 'Which city is it?', prompt: 'The opera opened in _____.', options: ['Lima', 'Cairo', 'Hanoi', 'Oslo'], source, result: null })
const GUESS = card('guess', 'guess', { question: 'Which year was this?', prompt: 'The first web browser is written.', min: 1960, max: 2010, step: 1, unit: 'year', source, result: null })
const DUEL = card('duel', 'duel', { question: 'Which is further north?', options: [{ label: 'Oslo', note: 'Capital of Norway' }, { label: 'Rome', note: 'Capital of Italy' }], source, result: null })
const SPOT = card('spot', 'spot', { question: 'What is this?', options: ['Longford', 'Cairo', 'Lima'], zoom: [5, 2.5, 1], focus: { x: 0.5, y: 0.5 }, picture: { width: 1200, height: 900, alt: 'A picture to name, shown close up', creditUrl: null }, source, result: null })
const DAY = card('day', 'onthisday', { year: 1968, story: 'They read from orbit.', source: { ...source, url: 'https://example.org/apollo' } }, '1968: Apollo 8 orbits the Moon.')
const YOU = card('you', 'you', { text: 'You closed 14 tasks this week.', page: '/tasks', pageLabel: 'Tasks' })
const TRUTH: Record<string, any> = { quiz: { choice: 1 }, guess: { value: 1990 }, duel: { choice: 0 }, spot: { choice: 0 } }

const deck = (over: Partial<DeckState> = {}): DeckState => ({ mix: 'balanced', place: null, games: { total: 4, played: 0, right: 0, points: 0 }, run: { now: 0, best: 0 }, learned: { today: 0, total: 0 }, kept: 0, next: null, ...over })
let cards: FeedCard[] = []
let place: DeckState = deck()
const feed = (over: Partial<FeedState> = {}): FeedState => ({
  enabled: true, dayKey: '2026-12-24', nextEditionAt: Date.now() + 3_600_000, refreshes: { perDay: 5, used: 0, left: 5, nextReset: Date.now() + 3_600_000 }, pending: null,
  editions: [{ id: 'e1', kind: 'edition', prompt: null, curated: false, createdAt: 1, cards: cards.map((c) => ({ ...c })) }],
  prompts: [], stats: { cards: 0, liked: 0, minutes: 0 }, building: false, deck: place, ...over,
} as unknown as FeedState)
const scored = (c: FeedCard, answer: any, right: boolean, points: number) => ({
  card: { ...c, data: { ...c.data, source: { ...source, url: 'https://example.org/why' }, result: { answer, right, points, truth: TRUTH[c.id], why: 'Because the source says so.', at: 1 } } },
  deck: deck({ games: { total: 4, played: 1, right: right ? 1 : 0, points } }),
})

const realNow = Date.now.bind(Date)
beforeEach(() => {
  ahead = 0
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + ahead)
  localStorage.clear()
  place = deck()
  cards = [QUIZ]
  for (const f of Object.values(api)) f.mockReset()
  chat.startChatAbout.mockClear()
  api.getFeed.mockImplementation(async () => feed())
  api.openEdition.mockImplementation(async () => feed())
  api.sendSignal.mockImplementation(async (_id: string, kind: string) => ({ liked: kind === 'like', disliked: false, chips: [], opened: false }))
  api.sendSignals.mockResolvedValue({ recorded: 0 })
  api.savePlace.mockImplementation(async (id: string) => ({ place: id }))
  api.getKept.mockResolvedValue({ total: 0, cards: [] })
  api.answerCard.mockImplementation(async (id: string, answer: any) => {
    const c = cards.find((x) => x.id === id)!
    const right = answer.choice != null ? answer.choice === TRUTH[id].choice : Math.abs(answer.value - TRUTH[id].value) <= 5
    return scored(c, answer, right, right ? 3 : 0)
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const settle = () => act(async () => {})
const onNavigate = vi.fn()
const show = async (...list: FeedCard[]) => {
  if (list.length) cards = list
  const r = render(<FeedView onAuthError={() => {}} onNavigate={onNavigate} />)
  await screen.findByText(/^Card \d+ of|^The end of the deck/)
  // The text is drawn a tick before the page listens for keys.
  await settle()
  return r
}
/** A key pressed wherever the focus is, as a keyboard does. */
const press = (key: string, init = {}) => fireEvent.keyDown(document.activeElement || document.body, { key, ...init })
const stage = (c: HTMLElement) => c.querySelector('.deck-slot[data-off="0"]') as HTMLElement
const pause = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
/** Something the test lets through, or refuses, when it chooses. */
const held = <T,>() => { let ok!: (v: T) => void; let no!: (e: unknown) => void; const promise = new Promise<T>((a, b) => { ok = a; no = b }); return { promise, ok, no } }
/** Gone from the page for this long, then back at it. Its timers stand still meanwhile, as a sleeping laptop's do. */
let ahead = 0
const backAfter = async (ms: number) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  fireEvent.blur(window)
  await settle()
  ahead += ms
  fireEvent.focus(window)
  await settle()
}

describe('played with the keyboard alone', () => {
  it('answers a quiz with a number, says how it went, and goes on from Next', async () => {
    const { container } = await show(QUIZ, FACT)
    press('1')
    await waitFor(() => expect(api.answerCard).toHaveBeenCalledWith('quiz', { choice: 0 }))
    const s = within(stage(container))
    expect((await s.findByRole('status')).textContent).toMatch(/Not this time.*Because the source says so/)
    expect(s.getByRole('button', { name: /^Lima.*your answer, wrong/ })).toBeTruthy()
    expect(s.getByRole('button', { name: /^Cairo.*the right answer/ })).toBeTruthy()
    // The gap in the sentence is filled in.
    expect(container.querySelector('.deck-say')!.textContent).toBe('The opera opened in Cairo.')
    const next = s.getByRole('button', { name: 'Next' })
    await waitFor(() => expect(document.activeElement).toBe(next))
    // A second press never answers again, and Enter on Next is the button's own.
    press('2')
    await settle()
    expect(api.answerCard).toHaveBeenCalledTimes(1)
    fireEvent.click(next)
    expect(within(stage(container)).getAllByText(FACT.title!).length).toBeGreaterThan(0)
  })

  it('moves a guess with the arrows, locks it in with Enter, and never without a guess', async () => {
    const { container } = await show(GUESS)
    const slider = screen.getByRole('slider', { name: 'Which year was this?' })
    expect(slider.getAttribute('aria-valuetext')).toBe('No guess yet, between 1960 and 2010')
    press('Enter')
    expect(api.answerCard).not.toHaveBeenCalled()
    press('ArrowUp')
    press('ArrowUp', { shiftKey: true })
    expect(slider.getAttribute('aria-valuetext')).toBe('1996')
    press('ArrowDown')
    press('Enter')
    await waitFor(() => expect(api.answerCard).toHaveBeenCalledWith('guess', { value: 1995 }))
    expect(await within(stage(container)).findByText('You said 1995. Off by 5 years.')).toBeTruthy()
  })

  it('picks a side of a duel', async () => {
    const { container } = await show(DUEL)
    press('1')
    await waitFor(() => expect(api.answerCard).toHaveBeenCalledWith('duel', { choice: 0 }))
    expect((await within(stage(container)).findByRole('status')).textContent).toMatch(/^Right · 3 points/)
  })

  it('zooms a picture out with Space for fewer points, and sends the step it was answered at', async () => {
    await show(SPOT)
    expect(screen.getByText('3 points from here')).toBeTruthy()
    press(' ')
    expect(screen.getByText('2 points from here')).toBeTruthy()
    press('1')
    await waitFor(() => expect(api.answerCard).toHaveBeenCalledWith('spot', { choice: 0, zoom: 1 }))
  })

  it('turns a fact over with Space, once counted, and reads only the side that shows', async () => {
    const { container } = await show(FACT)
    const [front, back] = [...container.querySelectorAll('.deck-side')]
    expect([front.getAttribute('aria-hidden'), back.getAttribute('aria-hidden')]).toEqual([null, 'true'])
    press(' ')
    expect([front.getAttribute('aria-hidden'), back.getAttribute('aria-hidden')]).toEqual(['true', null])
    expect(back.hasAttribute('inert')).toBe(false)
    press(' ')
    press(' ')
    expect(api.sendSignal.mock.calls.filter((c) => c[1] === 'turned')).toHaveLength(1)
  })

  it('goes through the whole deck and back, moving the focus with the card', async () => {
    const { container } = await show(DAY, YOU, FACT)
    press('ArrowRight')
    await waitFor(() => expect(document.activeElement!.getAttribute('aria-label')).toBe('Card 2 of 3, About you'))
    expect(within(stage(container)).getByRole('button', { name: 'Open Tasks' })).toBeTruthy()
    // The cards beside it are pictures of what is next: unread and out of the tab order.
    for (const el of container.querySelectorAll('.deck-slot:not([data-off="0"])')) expect([el.hasAttribute('inert'), el.getAttribute('aria-hidden')]).toEqual([true, 'true'])
    press('ArrowDown')
    press('PageDown')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('region', { name: "End of today's feed" })))
    press('ArrowRight')
    press('Home')
    expect(screen.getByText('Card 1 of 3')).toBeTruthy()
  })
})

describe('before an answer', () => {
  it('tells a screen reader nothing about it on any game', async () => {
    const { container } = await show(QUIZ, GUESS, DUEL, SPOT)
    for (const c of cards) {
      const face = stage(container)
      expect(face.innerHTML).not.toMatch(/right answer|your answer|data-state|Because|example\.org|Picture credit/)
      expect(face.querySelector('[data-card-id]')!.getAttribute('aria-label')).toMatch(/not played$/)
      expect(within(face).queryByRole('link', { name: 'Wikipedia' }), c.id).toBeNull()
      press('ArrowRight')
    }
    expect(container.querySelector('.deck-tile[data-mark]')).toBeNull()
  })
})

describe('when something goes wrong', () => {
  it('keeps a game open when its answer never arrived, and takes the next try', async () => {
    api.answerCard.mockRejectedValueOnce(new Error('network'))
    const { container } = await show(QUIZ)
    press('2')
    expect(await within(stage(container)).findByText(/didn't reach Totem, so it wasn't counted/)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Cairo' }) as HTMLButtonElement).disabled).toBe(false)
    press('2')
    expect((await within(stage(container)).findByText(/^Right/))).toBeTruthy()
    expect(within(stage(container)).queryByText(/didn't reach Totem/)).toBeNull()
  })

  it('takes one answer while the first is on its way', async () => {
    api.answerCard.mockReturnValue(new Promise(() => {}))
    await show(QUIZ)
    press('1'); press('2')
    await settle()
    expect(api.answerCard).toHaveBeenCalledTimes(1)
  })

  it('leaves a fact its words when the picture will not load, and offers a close-up again', async () => {
    const { container } = await show({ ...FACT, data: { ...FACT.data, picture: { width: 9, height: 9, alt: 'Venus', creditUrl: null } } }, SPOT)
    const s = () => stage(container)
    fireEvent.error(await within(s()).findByRole('img', { name: 'Venus' }))
    expect(s().querySelector('.pictured, img')).toBeNull()
    expect(within(s()).getAllByText(FACT.title!)).toHaveLength(1)
    press('ArrowRight')
    fireEvent.error(await within(s()).findByRole('img', { name: 'A picture to name, shown close up' }))
    expect(within(s()).getByText("This picture didn't load.")).toBeTruthy()
    fireEvent.click(within(s()).getByRole('button', { name: 'Try again' }))
    expect(await within(s()).findByRole('img', { name: 'A picture to name, shown close up' })).toBeTruthy()
  })

  it('says so when Totem does not answer, and deals on a second try', async () => {
    api.getFeed.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    render(<FeedView onAuthError={() => {}} onNavigate={onNavigate} />)
    expect((await screen.findByRole('alert')).textContent).toMatch(/Totem is not answering\. Your cards and answers are safe/)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Card 1 of 1')).toBeTruthy()
  })

  it('shows face-down cards while it loads, marked busy', () => {
    api.getFeed.mockReturnValue(new Promise(() => {}))
    const { container } = render(<FeedView onAuthError={() => {}} onNavigate={onNavigate} />)
    expect(container.querySelector('.deck[aria-busy="true"] .deck-blank')).toBeTruthy()
  })

  it('sends a lapsed session to sign-in from an answer', async () => {
    api.answerCard.mockRejectedValueOnce(new AuthError('signed out'))
    const out = vi.fn()
    render(<FeedView onAuthError={out} onNavigate={onNavigate} />)
    await screen.findByText('Card 1 of 1')
    await settle()
    press('1')
    await waitFor(() => expect(out).toHaveBeenCalled())
  })
})

describe('where he is', () => {
  it('carries on at the card he stopped at, and says so', async () => {
    place = deck({ place: 'day' })
    const { container } = await show(FACT, QUIZ, DAY, YOU)
    expect(screen.getByText('Card 3 of 4').textContent).toBe('Card 3 of 4, where you left off')
    expect(within(stage(container)).getByText('1968')).toBeTruthy()
  })

  it('saves the card he settles on, not the ones he passes', async () => {
    await show(FACT, DAY, YOU)
    press('ArrowRight'); press('ArrowRight')
    await waitFor(() => expect(api.savePlace).toHaveBeenCalled(), { timeout: 2000 })
    expect(api.savePlace.mock.calls).toEqual([['you']])
  })

  it('opens on the end card once the deck is finished, and at the new cards after another round', async () => {
    const first = await show(FACT, DAY)
    press('End')
    first.unmount()
    await show()
    const end = screen.getByRole('region', { name: "End of today's feed" })
    api.refreshFeed.mockImplementation(async () => { cards = [FACT, DAY, QUIZ]; return feed({ refreshes: { perDay: 5, used: 1, left: 4, nextReset: 0 } as any }) })
    expect(within(end).getByText(/Uses one refresh, 5 left today/)).toBeTruthy()
    fireEvent.click(within(end).getByRole('button', { name: 'Another round' }))
    expect(await screen.findByText('Card 3 of 3')).toBeTruthy()
    expect(api.refreshFeed).toHaveBeenCalledTimes(1)
  })

  it('offers no other round at 0 refreshes', async () => {
    api.getFeed.mockImplementation(async () => feed({ refreshes: { perDay: 5, used: 5, left: 0, nextReset: 0 } as any }))
    await show(FACT)
    press('End')
    const again = within(screen.getByRole('region', { name: "End of today's feed" })).getByRole('button', { name: 'Another round' }) as HTMLButtonElement
    expect(again.disabled).toBe(true)
  })
})

describe('the end card', () => {
  it('gives the score, the best run, what he missed with its answer, and what he kept', async () => {
    place = deck({ games: { total: 2, played: 1, right: 0, points: 0 }, run: { now: 0, best: 6 }, learned: { today: 2, total: 31 }, kept: 4, next: 'Tomorrow: new facts and games at 4:00 AM' })
    const missed = scored(QUIZ, { choice: 0 }, false, 0).card
    const { container } = await show({ ...FACT, liked: true }, missed, DUEL)
    press('End')
    const end = within(screen.getByRole('region', { name: "End of today's feed" }))
    expect(container.querySelector('.deck-score')!.textContent).toBe('0 of 1 right today')
    for (const t of ['Best run: 6 in a row', '31 facts learned', 'Tomorrow: new facts and games at 4:00 AM', FACT.title!]) expect(end.getByText(t)).toBeTruthy()
    expect(end.getByRole('button', { name: 'All 4 kept' })).toBeTruthy()
    fireEvent.click(end.getByRole('button', { name: 'The opera opened in Cairo.' }))
    expect(screen.getByText('Card 2 of 3')).toBeTruthy()
    press('End')
    fireEvent.click(screen.getByRole('button', { name: 'One game still to play' }))
    expect(screen.getByText('Card 3 of 3')).toBeTruthy()
  })

  it('says how many facts he learned once when no game was played', async () => {
    place = deck({ games: { total: 0, played: 0, right: 0, points: 0 }, learned: { today: 8, total: 8 } })
    const { container } = await show(FACT)
    press('End')
    expect(container.querySelector('.deck-end')!.textContent!.match(/learned/g)).toHaveLength(1)
    expect(container.querySelector('.deck-score')!.textContent).toBe('8 facts learned today')
  })
})

describe('a long card under the wheel', () => {
  it('keeps the rest of the turn that read it to its end', async () => {
    const { container } = await show(FACT, DAY)
    const words = stage(container).querySelector<HTMLElement>('[data-card-id]')!
    words.style.overflowY = 'auto'
    let left = 100
    Object.defineProperties(words, { clientHeight: { get: () => 300 }, scrollHeight: { get: () => 400 }, scrollTop: { get: () => 100 - left } })
    const at = performance.now()
    const wheel = (deltaY: number, ms: number) => {
      const e = new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true })
      Object.defineProperty(e, 'timeStamp', { value: at + ms })
      fireEvent(words, e)
    }
    wheel(100, 0)
    left = 0
    for (const [d, ms] of [[90, 16], [80, 32], [70, 48]]) wheel(d, ms)
    expect(screen.getByText('Card 1 of 2')).toBeTruthy()
    wheel(100, 2000)
    expect(screen.getByText('Card 2 of 2')).toBeTruthy()
  })
})

describe('kept', () => {
  const kept = { ...FACT, liked: true }
  it('keeps a fact with its heart, and counts it at once', async () => {
    api.sendSignal.mockReturnValue(new Promise(() => {}))
    await show(FACT)
    fireEvent.click(screen.getByRole('button', { name: 'Keep this fact' }))
    expect(api.sendSignal).toHaveBeenCalledWith('fact', 'like')
    expect(screen.getByRole('button', { name: /^Kept ?1$/ })).toBeTruthy()
  })

  it('finds a kept fact by a word, starts a chat from it, and lets it go', async () => {
    place = deck({ kept: 1 })
    api.getKept.mockImplementation(async (q: string) => (q ? { total: 0, cards: [] } : { total: 1, cards: [kept] }))
    await show(kept)
    fireEvent.click(screen.getByRole('button', { name: /^Kept ?1$/ }))
    const shelf = within(await screen.findByRole('region', { name: 'Kept facts' }))
    fireEvent.click(await shelf.findByRole('button', { name: 'The story' }))
    expect(shelf.getByText('It turns once in 243 days.')).toBeTruthy()
    fireEvent.click(shelf.getByRole('button', { name: 'Chat' }))
    expect((chat.startChatAbout.mock.calls as any)[0][0]).toMatchObject({ place: 'feed.card', title: `Feed card: ${FACT.title}` })
    fireEvent.change(shelf.getByRole('searchbox'), { target: { value: 'mars' } })
    expect(await shelf.findByText('Nothing kept matches “mars”')).toBeTruthy()
    expect(api.getKept).toHaveBeenLastCalledWith('mars')
    fireEvent.change(shelf.getByRole('searchbox'), { target: { value: '' } })
    fireEvent.click(await shelf.findByRole('button', { name: 'Stop keeping this fact' }))
    expect(await shelf.findByText('Nothing kept yet')).toBeTruthy()
    expect(api.sendSignal).toHaveBeenCalledWith('fact', 'unlike')
    press('Escape')
    expect(await screen.findByText('Card 1 of 1')).toBeTruthy()
  })

  it('says the shelf could not load, and tries again', async () => {
    api.getKept.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await show(FACT)
    fireEvent.click(screen.getByRole('button', { name: /^Kept/ }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/Everything you kept is safe/)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Nothing kept yet')).toBeTruthy()
  })
})

describe('a question that comes back', () => {
  it('says when he learned it', async () => {
    await show({ ...QUIZ, data: { ...QUIZ.data, learnedOn: '2026-12-17' } })
    expect(screen.getByText('You learned this last week')).toBeTruthy()
  })
})

describe('coming back to the page', () => {
  it('stays on his card when its place never saved, and sends that place again', async () => {
    place = deck({ place: 'day' })
    let up = false
    api.savePlace.mockImplementation(async (id: string) => { if (!up) throw new TypeError('Failed to fetch'); place = deck({ place: id }); return { place: id } })
    await show(FACT, DAY, YOU)
    press('ArrowRight')
    await waitFor(() => expect(api.savePlace).toHaveBeenCalledTimes(1), { timeout: 2000 })
    // The bridge still has the card before it.
    await backAfter(30_000)
    expect(screen.getByText('Card 3 of 3').textContent).toBe('Card 3 of 3')
    up = true
    await backAfter(30_000)
    expect(place.place).toBe('you')
    expect(screen.getByText('Card 3 of 3').textContent).toBe('Card 3 of 3')
    const tries = api.savePlace.mock.calls.length
    await backAfter(30_000)
    expect(api.savePlace.mock.calls.length).toBe(tries)
  })

  it('goes to the card another device moved on to, and only when it moved', async () => {
    await show(FACT, DAY, YOU)
    // Turning a card tells the bridge he is at it.
    press(' ')
    place = deck({ place: 'fact' })
    await settle()
    await backAfter(30_000)
    expect(screen.getByText('Card 1 of 3').textContent).toBe('Card 1 of 3')
    place = deck({ place: 'you' })
    await backAfter(30_000)
    expect((await screen.findByText('Card 3 of 3')).textContent).toBe('Card 3 of 3, where you left off')
  })

  it.each([['on a card', 'Home'], ['on the end card', 'End']])("has the new day's deck dealt when 4:00 passed while he was away, %s", async (_where, key) => {
    await show(FACT, DAY)
    press(key)
    await settle()
    const fresh = [{ ...YOU, id: 'new' }]
    api.getFeed.mockImplementation(async () => feed({ dayKey: '2026-12-25', editions: [], nextEditionAt: Date.now() + 90_000_000 }))
    api.openEdition.mockImplementation(async () => { cards = fresh; return feed({ dayKey: '2026-12-25', nextEditionAt: Date.now() + 90_000_000 }) })
    await backAfter(12 * 3_600_000)
    expect(await screen.findByText('Card 1 of 1')).toBeTruthy()
    expect(api.openEdition).toHaveBeenCalledTimes(1)
  })

  it('turns to the new day at the end card when its own read is the first to see it', async () => {
    await show(FACT, DAY)
    api.getFeed.mockImplementation(async () => feed({ dayKey: '2026-12-25', editions: [] }))
    api.openEdition.mockImplementation(async () => { cards = [YOU]; return feed({ dayKey: '2026-12-25' }) })
    press('End')
    expect(await screen.findByText('Card 1 of 1')).toBeTruthy()
  })

  it('asks again for the new day when the first try found no network', async () => {
    const soon = Date.now() + 5000
    api.getFeed.mockImplementation(async () => feed({ nextEditionAt: soon }))
    await show(FACT)
    api.getFeed.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    api.getFeed.mockImplementation(async () => { cards = [DAY, YOU]; return feed({ dayKey: '2026-12-25' }) })
    await backAfter(10_000)
    expect(screen.getByText('Card 1 of 1')).toBeTruthy()
    await backAfter(1000)
    expect(await screen.findByText('Card 1 of 2')).toBeTruthy()
  })

  it('never shows a question unplayed again for a read that began before its answer', async () => {
    const { container } = await show(QUIZ)
    const old = held<FeedState>()
    api.getFeed.mockReturnValueOnce(old.promise)
    await backAfter(30_000)
    press('1')
    expect(await within(stage(container)).findByText('Not this time')).toBeTruthy()
    const before = feed()
    cards = [scored(QUIZ, { choice: 0 }, false, 0).card]
    const reads = api.getFeed.mock.calls.length
    await act(async () => { old.ok(before) })
    expect(within(stage(container)).getByText('Not this time')).toBeTruthy()
    await waitFor(() => expect(api.getFeed.mock.calls.length).toBe(reads + 1))
    expect(within(stage(container)).getByText('Not this time')).toBeTruthy()
  })
})

describe('where the focus goes', () => {
  it('leaves him typing in Ask when a slow answer lands', async () => {
    const slow = held<any>()
    api.answerCard.mockReturnValueOnce(slow.promise)
    const { container } = await show(QUIZ)
    press('1')
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    const box = within(screen.getByRole('dialog')).getByRole('textbox')
    box.focus()
    await act(async () => { slow.ok(scored(QUIZ, { choice: 0 }, false, 0)) })
    expect(await within(stage(container)).findByText('Not this time')).toBeTruthy()
    expect(document.activeElement).toBe(box)
  })

  it('puts it back on the choice he pressed when the answer never arrived', async () => {
    const slow = held<any>()
    api.answerCard.mockReturnValueOnce(slow.promise)
    await show(QUIZ)
    const cairo = () => screen.getByRole('button', { name: 'Cairo' })
    cairo().focus()
    fireEvent.click(cairo())
    // A browser takes the focus from a button that is switched off; this one does not.
    const other = screen.getByRole('button', { name: 'Ask' })
    other.focus()
    other.blur()
    await act(async () => { slow.no(new TypeError('Failed to fetch')) })
    await waitFor(() => expect(document.activeElement).toBe(cairo()))
  })

  it('gives it to the card he picked in the strip, so Space turns it over', async () => {
    await show(DAY, FACT)
    for (const tile of [/^Card 2 of 2/, /^Card 2 of 2/]) {
      const b = within(screen.getByRole('navigation', { name: "Today's cards" })).getByRole('button', { name: tile })
      b.focus()
      fireEvent.click(b)
      await waitFor(() => expect(document.activeElement!.getAttribute('data-card-id')).toBe('fact'))
    }
    press(' ')
    expect(api.sendSignal).toHaveBeenCalledWith('fact', 'turned')
  })

  it('gives it to the card after a click on its heart, and leaves it there for the keyboard', async () => {
    await show(FACT)
    const heart = () => screen.getByRole('button', { name: /^(Keep this fact|Kept: take)/ })
    heart().focus()
    fireEvent.click(heart(), { detail: 0 })
    expect(document.activeElement).toBe(heart())
    fireEvent.click(heart(), { detail: 1 })
    expect(document.activeElement!.getAttribute('data-card-id')).toBe('fact')
  })

  it('reads out the side a fact was turned to', async () => {
    const { container } = await show(FACT)
    const said = () => stage(container).querySelector('[role="status"]')!.textContent
    expect(said()).toBe('')
    press(' ')
    expect(said()).toBe('It turns once in 243 days.')
    press(' ')
    expect(said()).toBe(FACT.title)
  })
})

describe('what did not save', () => {
  it('takes a heart back, with its count, and says so', async () => {
    const slow = held<any>()
    api.sendSignal.mockReturnValueOnce(slow.promise)
    await show(FACT)
    fireEvent.click(screen.getByRole('button', { name: 'Keep this fact' }))
    expect(screen.getByRole('button', { name: /^Kept ?1$/ })).toBeTruthy()
    await act(async () => { slow.no(new ApiError('x', 500, 'X')) })
    expect(screen.getByRole('button', { name: 'Keep this fact' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Kept' })).toBeTruthy()
  })

  it('sends what he saw again when the batch never arrived', async () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    await show(FACT, DAY)
    await pause(1300)
    api.sendSignals.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    press('End')
    await settle()
    press('Home')
    press('End')
    await waitFor(() => expect(api.sendSignals).toHaveBeenCalledTimes(2))
    for (const [batch] of api.sendSignals.mock.calls) expect(batch).toContainEqual({ cardId: 'fact', kind: 'seen' })
  })
})

const VIDEO = card('video', 'video', { videoId: 'abcdefghijk', durationSec: 600, worthFrom: 30 }, 'How a lock works')
/** The player saying where it has got to, as YouTube's does. */
const reaches = (frame: HTMLIFrameElement, currentTime: number) => act(async () => {
  window.dispatchEvent(new MessageEvent('message', { origin: 'https://www.youtube.com', source: frame.contentWindow, data: JSON.stringify({ info: { currentTime } }) }))
})

describe('a video on the stage', () => {
  it('plays on when he likes it, and when passing half changes its card', async () => {
    const { container } = await show(VIDEO, FACT)
    fireEvent.click(screen.getByRole('button', { name: 'Play How a lock works' }))
    const frame = container.querySelector('iframe')!
    const src = frame.src
    await reaches(frame, 100)
    fireEvent.click(screen.getByRole('button', { name: 'Like' }))
    await settle()
    expect(screen.getByRole('button', { name: 'Unlike' })).toBeTruthy()
    expect(container.querySelector('iframe')!.src).toBe(src)
    await reaches(frame, 310)
    expect(api.sendSignal.mock.calls.map((c) => c[1])).toContain('watched_half')
    await reaches(frame, 320)
    cards = [{ ...VIDEO, liked: true, opened: true }, FACT]
    await backAfter(120_000)
    expect(container.querySelector('iframe')).toBe(frame)
    expect(frame.src).toBe(src)
  })
})

describe('a card that leaves the stage', () => {
  it('stops its video and closes its menu', async () => {
    const { container } = await show(VIDEO, FACT)
    fireEvent.click(screen.getByRole('button', { name: 'Play How a lock works' }))
    expect(container.querySelector('iframe')).toBeTruthy()
    press('ArrowRight')
    expect(container.querySelector('iframe')).toBeNull()
    fireEvent.contextMenu(stage(container).querySelector('.feed-card')!)
    expect(container.querySelector('[role="menu"]')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^Card 1 of 2/ }))
    expect(container.querySelector('[role="menu"]')).toBeNull()
  })

  it('stops its video under a wrap or the reader, and goes on from where it got to, or from its start once it has ended', async () => {
    const body = (covered: boolean) => <VideoBody {...({ card: VIDEO, active: true, covered, onOpened: () => {}, onWatchedHalf: () => {} } as any)} />
    const { container, rerender } = render(body(false))
    const play = () => fireEvent.click(screen.getByRole('button', { name: 'Play How a lock works' }))
    play()
    const frame = container.querySelector('iframe')!
    expect(frame.src).toContain('start=30')
    await reaches(frame, 95.4)
    rerender(body(true))
    expect(container.querySelector('iframe')).toBeNull()
    rerender(body(false))
    play()
    expect(container.querySelector('iframe')!.src).toContain('start=95')
    await reaches(container.querySelector('iframe')!, 599.8)
    rerender(body(true))
    rerender(body(false))
    play()
    expect(container.querySelector('iframe')!.src).toContain('start=30')
  })
})
