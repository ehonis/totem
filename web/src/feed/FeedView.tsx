import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import IconHeart from '@tabler/icons-react/dist/esm/icons/IconHeart.mjs'
import IconSparkles from '@tabler/icons-react/dist/esm/icons/IconSparkles.mjs'
import { ApiError, AuthError } from '../api'
import { TI } from '../chat/ui'
import { NAV_ICONS } from '../navIcons'
import { parseLocation, type NavTarget } from '../router'
import { pushError } from '../toast'
import { FEED_SETTINGS_SAVED, answerCard, askFeed, openEdition, rateTaste, refreshFeed, savePlace, sendSignal } from './api'
// The page's own sheets first: the extras' and Wrapped's sheets add to them and must win ties.
import '../productivity/kit.css'
import './feed.css'
import AskPanel from './AskPanel'
import DeckEnd from './DeckEnd'
import DeckStage from './DeckStage'
import DeckStrip from './DeckStrip'
import FeedCardView from './FeedCard'
import KeptShelf from './KeptShelf'
import Reader from './Reader'
import { isFact, isGame } from './deck'
import { BUILD_POLL_FOR_MS, BUILD_POLL_MS, CHIP_OPTIONS, editionBreaks, feedErrorText, needsEdition, rated, streamOf, turnsOver, withCard } from './model'
import { END, cardName, opensAt, scoreLine } from './stageInput'
import type { CardExtras, FeedCard, FeedState, GameAnswer, SignalKind } from './types'
import { Slides, useWrapped } from './wrapped/Wrapped'
import { weekBanner } from './wrapped/model'
import { useFeedReads } from './useFeedReads'
import { useQuietSignals } from './useQuietSignals'

// The Feed (docs/feed.md → The page on the desktop): today's deck on a stage, one card
// at a time, then the end card. It ends: at 0 refreshes nothing on this page can ask
// for more, and the bridge refuses if anything tries.

type Busy = null | 'open' | 'refresh' | 'prompt'

/** His place is sent once he has settled on a card, not for each one he passes. */
const PLACE_MS = 700
/** Back at the page after this long, it asks where the deck stands: he may have played on elsewhere. */
const AWAY_MS = 20_000
/** The last card of the deck he finished, so coming back the same day opens the end card. */
const DONE_KEY = 'totem.feed.done'
const doneCard = () => { try { return localStorage.getItem(DONE_KEY) } catch { return null } }
const setDoneCard = (id: string) => { try { localStorage.setItem(DONE_KEY, id) } catch { /* only this page's memory of it */ } }

export default function FeedView({ onAuthError, onNavigate }: { onAuthError: () => void; onNavigate: (to: NavTarget) => void }) {
  const [state, setState] = useState<FeedState | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<Busy>(null)
  const [reader, setReader] = useState<FeedCard | null>(null)
  const [asking, setAsking] = useState(false)
  const [shelf, setShelf] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  // Where he is: a card's id, END, or null until the deck is in.
  const [at, setAt] = useState<string | null>(null)
  const [resumed, setResumed] = useState(false)
  const auth = useRef(onAuthError)
  auth.current = onAuthError
  const authError = useCallback(() => auth.current(), [])
  const askButton = useRef<HTMLButtonElement>(null)
  const keptButton = useRef<HTMLButtonElement>(null)

  const fail = useCallback((e: any) => {
    if (e instanceof AuthError) { auth.current(); return }
    pushError(feedErrorText(e instanceof ApiError ? e.code : undefined, e?.message || String(e)))
  }, [])

  const { read, write, touch, changes } = useFeedReads()
  const opening = useRef(false)
  const build = useCallback(async () => {
    if (opening.current) return
    opening.current = true
    setBusy('open')
    try { setState(await write(openEdition())); setError('') } catch (e) { fail(e) } finally { opening.current = false; setBusy(null) }
  }, [fail, write])

  /** Every read of the Feed ends here, whatever asked for it: a day with no deck yet has one dealt. */
  const take = useCallback((s: FeedState) => {
    setState(s)
    setError('')
    if (needsEdition(s)) void build()
  }, [build])

  // Once per new-edition time: a device clock ahead of the bridge's would otherwise
  // read the Feed again on every answer, which still names the old time.
  const turnedFor = useRef<number | null>(null)
  const load = useCallback(async (turning?: number) => {
    try {
      const s = await read()
      if (!s) return
      // Only a read that arrived has turned the page over: a laptop waking up has no network yet.
      if (turning) turnedFor.current = turning
      take(s)
    } catch (e: any) {
      if (e instanceof AuthError) auth.current()
      // The bridge answered with a reason, or it never answered at all.
      else setError(e instanceof ApiError ? e.message : 'Totem is not answering. Your cards and answers are safe, and the deck opens where you left it.')
    }
  }, [read, take])

  useEffect(() => { void load() }, [load])
  useEffect(() => {
    const saved = () => void load()
    window.addEventListener(FEED_SETTINGS_SAVED, saved)
    return () => window.removeEventListener(FEED_SETTINGS_SAVED, saved)
  }, [load])

  // A page left open past 4:00 AM turns over to the new day.
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(t)
  }, [])
  const turning = useRef(false)
  useEffect(() => {
    if (state && !busy && !turning.current && turnsOver(now, state.nextEditionAt, turnedFor.current)) {
      turning.current = true
      void load(state.nextEditionAt).finally(() => { turning.current = false })
    }
  }, [now, state, busy, load])

  // Poll during a build, then sleep until the next retry if a brief failed.
  const pollingSince = useRef<number | null>(null)
  const [pollMiss, setPollMiss] = useState(0)
  useEffect(() => {
    if (!state || busy) { pollingSince.current = null; return }
    let delay = BUILD_POLL_MS
    if (state.building || state.summarizing) {
      pollingSince.current ??= Date.now()
      if (Date.now() - pollingSince.current > BUILD_POLL_FOR_MS) return
    } else {
      pollingSince.current = null
      if (!state.briefRetryAt) return
      delay = Math.max(30_000, state.briefRetryAt - Date.now())
    }
    let cancelled = false
    const t = window.setTimeout(() => {
      read().then((next) => {
        if (cancelled) return
        if (!next) setPollMiss((n) => n + 1)
        else if (next.building) setState(next)
        else take(next)
      }, (e) => {
        if (cancelled) return
        if (e instanceof AuthError) auth.current()
        else setPollMiss((n) => n + 1)
      })
    }, delay)
    return () => { cancelled = true; window.clearTimeout(t) }
  }, [state, busy, pollMiss, read, take])

  /* ------------------------------------------------------------ the place */

  const cards = useMemo(() => streamOf(state), [state])
  const count = cards.length + 1
  // A new day's cards, or the first ones: open where he stopped.
  const found = at === END ? cards.length > 0 : cards.some((c) => c.id === at)
  const place = found ? at : opensAt(cards, state?.deck?.place, doneCard())
  const index = place === END ? cards.length : Math.max(0, cards.findIndex((c) => c.id === place))
  const day = useRef<string | null>(null)
  // The bridge's word for where he is, as far as this page has followed it or changed it.
  const known = useRef<string | null>(null)
  useEffect(() => {
    if (!state || !cards.length) return
    const turned = day.current != null && day.current !== state.dayKey
    day.current = state.dayKey
    if (found && !turned) return
    const open = opensAt(cards, state.deck?.place, doneCard())
    known.current = state.deck?.place ?? null
    setAt(open)
    setResumed(open !== END && open !== cards[0].id)
  }, [state, cards, found])

  // The place not saved yet, and the timer that will send it.
  const owed = useRef<string | null>(null)
  const placeTimer = useRef(0)
  const sendPlace = useCallback(() => {
    window.clearTimeout(placeTimer.current)
    placeTimer.current = 0
    const id = owed.current
    if (!id) return
    owed.current = null
    write(savePlace(id)).then(() => { known.current = id }, (e) => {
      if (e instanceof AuthError) auth.current()
      // One that never arrived is sent again; one the bridge refused is another day's card.
      else if (!(e instanceof ApiError && e.status < 500)) owed.current ??= id
    })
  }, [write])
  useEffect(() => () => sendPlace(), [sendPlace])
  useEffect(() => { if (!placeTimer.current) sendPlace() }, [now, sendPlace])

  // How often he has moved, so nothing that arrives late takes him off the card he chose since.
  const moves = useRef(0)
  /** To a card, or the end: his own move, which is what his place is. */
  const stand = useCallback((id: string) => {
    moves.current += 1
    setResumed(false)
    setAt(id)
    if (id === END) return
    owed.current = id
    window.clearTimeout(placeTimer.current)
    placeTimer.current = window.setTimeout(sendPlace, PLACE_MS)
  }, [sendPlace])
  const goTo = useCallback((i: number) => {
    if (!cards[i] && cards.length) setDoneCard(cards[cards.length - 1].id)
    stand(cards[i]?.id ?? END)
  }, [cards, stand])
  const next = useCallback(() => goTo(index + 1), [goTo, index])

  // Back from the phone: its answers, and its place if it moved on.
  const standing = useRef(place)
  standing.current = place
  useEffect(() => {
    let left = 0
    const away = () => { left ||= Date.now(); sendPlace() }
    const back = () => {
      if (document.visibilityState !== 'visible' || !left) return
      const gone = Date.now() - left
      left = 0
      // The minute's tick stands still while a laptop sleeps: 4:00 may have passed.
      setNow(Date.now())
      if (gone < AWAY_MS) return
      const stood = moves.current
      read().then((s) => {
        if (!s) return
        const to = s.dayKey === day.current && moves.current === stood ? s.deck?.place : null
        take(s)
        if (!to || to === known.current) return
        known.current = to
        owed.current = null
        if (to === standing.current || !streamOf(s).some((c) => c.id === to)) return
        setAt(to)
        setResumed(true)
      }, (e) => { if (e instanceof AuthError) auth.current() })
    }
    const vis = () => (document.visibilityState === 'hidden' ? away() : back())
    document.addEventListener('visibilitychange', vis)
    window.addEventListener('blur', away)
    window.addEventListener('focus', back)
    return () => { document.removeEventListener('visibilitychange', vis); window.removeEventListener('blur', away); window.removeEventListener('focus', back) }
  }, [sendPlace, read, take])

  /* ---------------------------------------------------------- what he does */

  const onStage = !shelf && index < cards.length ? cards[index] : null
  const { flush, later } = useQuietSignals(onStage?.id ?? null)
  // Reaching the end card sends what was read so far and takes the bridge's numbers back.
  const atEnd = !shelf && cards.length > 0 && index === cards.length
  useEffect(() => {
    if (!atEnd) return
    let live = true
    flush().then(read).then((s) => {
      if (!live || !s) return
      if (s.dayKey !== day.current) take(s)
      else setState((prev) => (prev ? { ...prev, stats: s.stats, deck: s.deck } : s))
    }).catch(() => {})
    return () => { live = false }
  }, [atEnd, flush, read, take])

  const spend = async (kind: 'refresh' | 'prompt', text?: string, keep = false): Promise<boolean> => {
    if (busy || !state) return false
    const before = new Set(cards.map((c) => c.id))
    const began = changes.current
    setBusy(kind)
    try {
      const dealt = kind === 'refresh' ? await refreshFeed() : await askFeed(text || '', keep)
      // He may have played on while it was dealt.
      const after = changes.current === began ? dealt : (await read().catch(() => null)) ?? dealt
      const first = streamOf(after).find((c) => !before.has(c.id))
      setState(after)
      // He asked for these: the stage goes to the first of them.
      if (first) { stand(first.id); setShelf(false); setAsking(false) }
      return true
    } catch (e) {
      fail(e)
      // The count may have moved (another device, the day turned): read it again.
      void read().then((s) => { if (s) take(s) }, () => {})
      return false
    } finally {
      setBusy(null)
    }
  }

  // The last signal sent for each card, and its last rating: an older one's reply says nothing new.
  const sent = useRef(new Map<string, number>())
  const signal = useCallback((card: FeedCard, kind: SignalKind) => {
    const mine = (sent.current.get(card.id) || 0) + 1
    const rates = /^(un)?(dis)?like$/.test(kind)
    sent.current.set(card.id, mine)
    if (rates) sent.current.set(`rating ${card.id}`, mine)
    // The shelf's count moves with the heart, before the bridge answers.
    const shelfBy = !isFact(card.type) ? 0 : kind === 'like' && !card.liked ? 1 : (kind === 'unlike' || kind === 'dislike') && card.liked ? -1 : 0
    const show = (update: (c: FeedCard) => FeedCard, by: number) =>
      setState((s) => (s ? { ...withCard(s, card.id, update), ...(s.deck && by ? { deck: { ...s.deck, kept: Math.max(0, s.deck.kept + by) } } : {}) } : s))
    show((c) => rated(c, kind), shelfBy)
    write(sendSignal(card.id, kind)).then(
      (st) => { if (sent.current.get(card.id) === mine) show((c) => ({ ...c, ...st }), 0) },
      (e) => {
        if (e instanceof AuthError) { auth.current(); return }
        const chip = CHIP_OPTIONS.some((c) => c.kind === kind)
        // What he did not press a button for goes with the next batch.
        if (!rates && !chip) { if (!(e instanceof ApiError && e.status < 500)) later(card.id, kind); return }
        pushError('That did not save. Try it again.')
        if (chip) show((c) => ({ ...c, chips: c.chips.filter((k) => k !== kind) }), 0)
        else if (sent.current.get(`rating ${card.id}`) === mine) show((c) => ({ ...c, liked: card.liked, disliked: card.disliked }), -shelfBy)
      },
    )
  }, [write, later])
  const opened = useCallback((card: FeedCard) => { if (!card.opened) signal(card, 'opened') }, [signal])
  const watchedHalf = useCallback((card: FeedCard) => signal(card, 'watched_half'), [signal])
  const turned = useCallback((card: FeedCard) => signal(card, 'turned'), [signal])
  const openReader = useCallback((card: FeedCard) => { setReader(card); opened(card) }, [opened])
  const readEnd = useCallback((card: FeedCard) => signal(card, 'read_end'), [signal])
  const closeReader = useCallback(() => setReader(null), [])
  const extras = useCallback((card: FeedCard, x: CardExtras) => { touch(); setState((s) => (s ? withCard(s, card.id, (c) => ({ ...c, extras: x })) : s)) }, [touch])
  // The bridge scores it, and answers with the card as every device will now show it.
  const answer = useCallback(async (card: FeedCard, given: GameAnswer) => {
    try {
      const r = await write(answerCard(card.id, given))
      setState((s) => (s ? { ...withCard(s, card.id, (c) => ({ ...c, ...r.card })), deck: r.deck } : s))
    } catch (e) {
      if (e instanceof AuthError) auth.current()
      throw e
    }
  }, [write])
  // Weekly Wrapped: free, so the chips and a wrap asked in the prompt box work at 0 refreshes.
  const wrapped = useWrapped(authError)
  const showingWrap = Boolean(wrapped.deck)
  useEffect(() => { if (showingWrap) setAsking(false) }, [showingWrap])
  // A taste card's rating: kept on the card the bridge sends back. A refusal says why.
  const taste = useCallback(async (card: FeedCard, kind: 'verdict' | 'pick' | 'note' | 'region', value: unknown) => {
    try {
      const rating = await write(rateTaste(card.id, kind, value))
      setState((s) => (s ? withCard(s, card.id, (c) => ({ ...c, data: rating.data })) : s))
    } catch (e) {
      if (e instanceof AuthError) auth.current()
      else pushError((e as Error)?.message || 'That did not save.')
      throw e
    }
  }, [write])
  const openPage = useCallback((path: string) => onNavigate(parseLocation(new URL(path, window.location.origin) as unknown as Location)), [onNavigate])
  const settings = useCallback((hash?: string) => onNavigate({ tab: 'settings', sub: 'feed', hash: hash ?? null }), [onNavigate])
  const closeShelf = useCallback(() => { setShelf(false); window.requestAnimationFrame(() => keptButton.current?.focus({ preventScroll: true })) }, [])
  const unkeep = useCallback(async (card: FeedCard) => {
    await write(sendSignal(card.id, 'unlike'))
    setState((s) => (s ? { ...withCard(s, card.id, (c) => ({ ...c, liked: false })), ...(s.deck ? { deck: { ...s.deck, kept: Math.max(0, s.deck.kept - 1) } } : {}) } : s))
  }, [write])
  const closeAsk = useCallback((refocus?: boolean) => { setAsking(false); if (refocus) askButton.current?.focus({ preventScroll: true }) }, [])

  /* ------------------------------------------------------------- the page */

  const building = busy === 'open' || Boolean(state?.building && !busy)
  const score = scoreLine(state?.deck)
  const week = weekBanner(wrapped.state)
  const page = (body: React.ReactNode, where?: React.ReactNode, waiting = false) => (
    <div className="view deck" aria-busy={waiting || undefined}>
      <header className="deck-top">
        <div className="deck-where">
          <h1 className="pk-title">Feed</h1>
          {where}
        </div>
        {state?.enabled && (
          <div className="deck-tools">
            {score && !shelf && <span className="deck-running">{score}</span>}
            {week && <button type="button" className="pk-btn deck-week" onClick={wrapped.openWeek}>{week}</button>}
            {state.deck && <button ref={keptButton} type="button" className="pk-btn" aria-pressed={shelf} onClick={() => { setAsking(false); setShelf(!shelf) }}><TI icon={IconHeart} size={16} />Kept{state.deck.kept > 0 && <span className="deck-n">{state.deck.kept}</span>}</button>}
            <button ref={askButton} type="button" className="pk-btn deck-ask-button" aria-haspopup="dialog" aria-expanded={asking} onClick={() => setAsking(!asking)}><TI icon={IconSparkles} size={16} />Ask</button>
            {asking && (
              <AskPanel state={state} busy={busy} wrapped={wrapped} onAsk={(text, save) => spend('prompt', text, save)} onRound={() => void spend('refresh')} onSettings={() => settings()} onClose={closeAsk} />
            )}
          </div>
        )}
      </header>
      {body}
      {reader && <Reader card={reader} onClose={closeReader} onReadEnd={readEnd} onAuthError={authError} />}
      {wrapped.deck && <Slides wrap={wrapped.deck} onClose={wrapped.close} onChange={wrapped.setDeck} onAuthError={authError} />}
    </div>
  )

  if (error && !state) {
    return page(
      <Notice alert title="Couldn't load the Feed" text={error}>
        <button type="button" className="pk-btn" onClick={() => void load()}>Try again</button>
      </Notice>,
    )
  }
  if (!state) return page(<Dealing />, undefined, true)
  if (!state.enabled) {
    const Icon = NAV_ICONS.feed
    return page(
      <Notice title="The Feed is off" text="A deck of facts, games and a few good stories, new every morning. It ends. Nothing is fetched until you turn it on." icon={<Icon width={26} height={26} />}>
        <button type="button" className="pk-btn pk-primary" onClick={() => settings('feed-enabled')}>Turn it on in Settings</button>
      </Notice>,
    )
  }
  if (shelf) return page(<KeptShelf onBack={closeShelf} onAuthError={authError} onUnkeep={unkeep} />)
  if (!cards.length) {
    if (building) return page(<Dealing line="Dealing today's deck…" />, undefined, true)
    return page(
      <Notice title="Nothing to deal yet" text="Totem couldn't read any of its sources just now. Trying again is free until today's deck is dealt.">
        <button type="button" className="pk-btn" disabled={Boolean(busy)} onClick={() => void build()}>Try again</button>
      </Notice>,
    )
  }

  const breaks = new Map(editionBreaks(state.editions).map((b) => [b.at, b.label]))
  return page(
    <>
      <DeckStage
        index={index} count={count} paused={Boolean(reader || wrapped.deck || asking)}
        slotKey={(i) => cards[i]?.id ?? END} onMove={goTo}
        renderSlot={(i, active) => {
          const card = cards[i]
          return card ? (
            <FeedCardView
              card={card} now={now} label={cardName(card, i, cards.length)} active={active} covered={Boolean(reader || wrapped.deck)} dayKey={state.dayKey}
              onSignal={signal} onRead={openReader} onOpened={opened} onWatchedHalf={watchedHalf} onExtras={extras} onAuthError={authError} onTaste={taste}
              onAnswer={answer} onTurned={turned} onNext={active ? next : undefined} onPage={openPage}
            />
          ) : <DeckEnd state={state} cards={cards} busy={Boolean(busy)} onRound={() => void spend('refresh')} onKept={() => setShelf(true)} onMove={goTo} />
        }}
      />
      <DeckStrip cards={cards} index={index} breaks={breaks} hint={hintFor(cards[index])} onMove={goTo} />
    </>,
    <p className="deck-count-line" aria-live="off">
      {index < cards.length ? `Card ${index + 1} of ${cards.length}` : 'The end of the deck'}{resumed && <span>, where you left off</span>}
    </p>,
  )
}

/** The keys that play this card, under the strip. */
function hintFor(card: FeedCard | undefined): string {
  if (!card) return 'Left arrow goes back through the deck'
  if (isGame(card.type) && !card.data.result) {
    if (card.type === 'guess') return 'Up and down arrows move your guess, Enter locks it in'
    const n = card.data.options?.length || 2
    return `${n > 2 ? `1 to ${n}` : '1 or 2'} to answer${card.type === 'spot' ? ', Space zooms out' : ''}`
  }
  return isFact(card.type) ? 'Space turns it over, arrow keys move through the deck' : 'Arrow keys move through the deck'
}

function Notice({ title, text, icon, alert, children }: { title: string; text: string; icon?: React.ReactNode; alert?: boolean; children?: React.ReactNode }) {
  return (
    <div className="deck-notice">
      <div className="pk-card feed-notice" role={alert ? 'alert' : undefined}>
        {icon && <span className="feed-notice-icon">{icon}</span>}
        <strong>{title}</strong>
        <p>{text}</p>
        {children}
      </div>
    </div>
  )
}

/** The stage before its cards are in: the same shapes, face down. */
function Dealing({ line }: { line?: string }) {
  return (
    <>
      <div className="deck-stage">
        {[0, 1].map((i) => <div key={i} className="deck-slot" data-off={i} aria-hidden><div className="feed-card"><div className="feed-face deck-blank" /><div className="feed-acts" /></div></div>)}
        <p className="deck-dealing" role="status">{line || ''}</p>
      </div>
      <div className="deck-strip" aria-hidden><div className="deck-strip-row"><div className="deck-tiles">{Array.from({ length: 12 }, (_, i) => <span key={i} className="deck-tile blank" />)}</div></div><p className="deck-hint" /></div>
    </>
  )
}
