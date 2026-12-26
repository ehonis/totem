// Everything the Feed's page does with the bridge, apart from how it is drawn: reading
// the deck while he plays it, dealing a new day, his place, answers, ratings, refreshes,
// and the quiet signals. The desktop keeps the same rules in web/src/feed/FeedView.tsx,
// useFeedReads.ts and useQuietSignals.ts. No React and no React Native, so node plays
// whole evenings against a pretend bridge (deckSession.test.ts).
import { isFact } from '../../lib/feed/deck.ts'
import { BUILD_POLL_FOR_MS, BUILD_POLL_MS, CHIP_OPTIONS, DWELL_FLUSH_MS, SEEN_MS, needsEdition, rated, streamOf, turnsOver, withCard } from '../../lib/feed/model.ts'
import type { CardExtras, CardState, DeckState, FeedCard, FeedState, GameAnswer, SignalKind } from '../../lib/feed/types.ts'
import { END, opensAt } from './deckPlay.ts'

export type Busy = null | 'open' | 'refresh' | 'prompt'
export type TasteKind = 'verdict' | 'pick' | 'note' | 'region'
export interface SignalOut { cardId: string; kind: SignalKind; value?: number }

export interface DeckApi {
  getFeed: () => Promise<FeedState>
  openEdition: () => Promise<FeedState>
  refreshFeed: () => Promise<FeedState>
  askFeed: (text: string, save: boolean) => Promise<FeedState>
  sendSignal: (cardId: string, kind: SignalKind) => Promise<CardState>
  sendSignals: (batch: SignalOut[]) => Promise<unknown>
  answerCard: (cardId: string, answer: GameAnswer) => Promise<{ card: FeedCard; deck: DeckState }>
  savePlace: (cardId: string) => Promise<unknown>
  rateTaste: (cardId: string, kind: TasteKind, value: unknown) => Promise<{ data: Record<string, any> }>
}

export interface DeckDeps {
  api: DeckApi
  /** Why a call failed: signed out (the app says so itself), refused by the bridge, or it never arrived. */
  why: (e: unknown) => 'signed-out' | 'refused' | 'lost'
  /** A failure as a sentence for him. */
  textOf: (e: unknown) => string
  say: (message: string) => void
  /** The last card of the deck he finished, so coming back the same day opens the end card. */
  done: { get: () => string | null; set: (cardId: string) => void }
}

export interface DeckView {
  state: FeedState | null
  error: string
  busy: Busy
  cards: FeedCard[]
  /** Where he is: a card, or `cards.length` for the end card. */
  index: number
  /** He was brought back to this card, and has not moved yet. */
  resumed: boolean
  /** He has moved through the deck since the page opened. */
  moved: boolean
  /** The end card's numbers are in: until then what he has just read is still on its way. */
  counted: boolean
  now: number
}

/** His place is sent once he has settled on a card, not for each one he passes. */
export const PLACE_MS = 700
/** Back at the page after this long, it asks where the deck stands: he may have played on elsewhere. */
export const AWAY_MS = 20_000
/** A read waits this long for writes already on their way, then asks anyway. */
const WRITES_MS = 5000
const READ_TRIES = 4
/** Signals kept for a bridge that is not answering: about a day's deck of them. */
const HELD = 300
const TICK_MS = 60_000
const WAKE_RETRY_MS = 4000
const NOT_ANSWERING = 'Totem is not answering. Your cards and answers are safe, and the deck opens where you left it.'

const RATES = /^(un)?(dis)?like$/

/**
 * Reading the Feed while he is playing it. A read that began before an answer, a like
 * or his place was saved can land after it and would undo it on the page, so a read
 * and a write that cross are read again.
 */
export function createFeedReads(getFeed: () => Promise<FeedState>) {
  let changes = 0
  const writes = new Set<Promise<void>>()
  return {
    get changes() { return changes },
    /** Something on the page is newer than any read already on its way. */
    touch() { changes += 1 },
    /** Everything that changes the Feed is sent through here. */
    write<T>(sent: Promise<T>): Promise<T> {
      changes += 1
      const landed = () => { changes += 1; writes.delete(done) }
      const done: Promise<void> = sent.then(landed, landed)
      writes.add(done)
      return sent
    },
    /** The Feed with everything he has done in it, or null when he never paused long enough to get one. */
    async read(): Promise<FeedState | null> {
      for (let i = 0; i < READ_TRIES; i += 1) {
        if (writes.size) await Promise.race([Promise.all(writes), new Promise((r) => setTimeout(r, WRITES_MS))])
        const asked = changes
        const state = await getFeed()
        if (asked === changes) return state
      }
      return null
    },
  }
}

/**
 * What a card tells the bridge without a tap: seen (it filled the screen for a
 * moment) and dwell (seconds it stood there), in batches. Only the card on screen
 * counts, never one either side of it: a digest is archived on `seen`.
 */
export function createQuietSignals(send: (batch: SignalOut[]) => Promise<unknown>, lost: (e: unknown) => boolean) {
  const seen = new Set<string>()
  const dwell = new Map<string, number>()
  let queue: SignalOut[] = []
  let on: { id: string; since: number } | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  // Every batch still on its way: a flush resolves only once the earlier ones are in,
  // so the end card never reads the bridge's numbers before a batch lands.
  let inFlight: Promise<void> = Promise.resolve()

  const bank = () => {
    if (!on) return
    const t = Date.now()
    dwell.set(on.id, (dwell.get(on.id) || 0) + Math.max(0, t - on.since))
    on.since = t
  }
  return {
    /** The card on screen, or null while none is (the end card, a sheet over it, another page). */
    show(id: string | null) {
      if (id === (on?.id ?? null)) return
      clearTimeout(timer)
      bank()
      on = id ? { id, since: Date.now() } : null
      if (id && !seen.has(id)) timer = setTimeout(() => { seen.add(id); queue.push({ cardId: id, kind: 'seen' }) }, SEEN_MS)
    },
    flush(): Promise<void> {
      bank()
      for (const [cardId, ms] of dwell) {
        const s = Math.round(ms / 1000)
        if (s >= 1) queue.push({ cardId, kind: 'dwell', value: Math.min(s, 3600) })
      }
      dwell.clear()
      const batch = queue.splice(0, 100)
      // A batch that never arrived goes again with the next.
      const sent = batch.length ? send(batch).then(() => {}, (e) => { if (lost(e)) queue = [...batch, ...queue].slice(0, HELD) }) : Promise.resolve()
      inFlight = Promise.all([inFlight, sent]).then(() => {})
      return inFlight
    },
    /** One signal whose own request did not arrive. */
    later(cardId: string, kind: SignalKind) { queue.push({ cardId, kind }) },
  }
}

export function createDeckSession({ api, why, textOf, say, done }: DeckDeps) {
  const reads = createFeedReads(api.getFeed)
  const { read, write } = reads
  const quiet = createQuietSignals(api.sendSignals, (e) => why(e) !== 'refused')

  let state: FeedState | null = null
  let error = ''
  let busy: Busy = null
  let cards: FeedCard[] = []
  let now = Date.now()
  /** A card's id, END, or null until the deck is in. */
  let at: string | null = null
  let resumed = false
  /** The page is on screen, and nothing but the deck is being read. */
  let shown = false
  let aside = false
  let counted = true

  /* -------------------------------------------------------------- the view */

  const listeners = new Set<() => void>()
  const indexNow = () => (at === END ? cards.length : Math.max(0, cards.findIndex((c) => c.id === at)))
  const look = (): DeckView => ({ state, error, busy, cards, index: indexNow(), resumed, moved: moves > 0, counted, now })
  // How often he has moved, so nothing that arrives late takes him off the card he chose since.
  let moves = 0
  let view = look()
  let ending = false

  /** After any change: the page redraws, and what follows from the change is set going. */
  const changed = () => {
    view = look()
    const index = view.index
    quiet.show(shown && !aside && index < cards.length ? cards[index].id : null)
    const atEnd = shown && !aside && cards.length > 0 && index === cards.length
    if (atEnd && !ending) { finish(); view = look() }
    ending = atEnd
    poll()
    for (const fn of listeners) fn()
    turnOver()
  }

  const fail = (e: unknown) => { if (why(e) !== 'signed-out') say(textOf(e)) }

  /* --------------------------------------------------- the deck and its day */

  let day: string | null = null
  // The bridge's word for where he is, as far as this page has followed it or changed it.
  let known: string | null = null

  const put = (s: FeedState) => {
    state = s
    cards = streamOf(s)
    if (!cards.length) return
    const turned = day != null && day !== s.dayKey
    day = s.dayKey
    if (!turned && (at === END || cards.some((c) => c.id === at))) return
    // A new day's cards, or the first ones: open where he stopped.
    at = opensAt(cards, s.deck?.place, done.get())
    known = s.deck?.place ?? null
    resumed = at !== END && at !== cards[0].id
  }
  const edit = (update: (s: FeedState) => FeedState) => { if (state) { put(update(state)); changed() } }

  let opening = false
  const build = async () => {
    if (opening) return
    opening = true
    busy = 'open'
    changed()
    try { put(await write(api.openEdition())); error = '' } catch (e) { fail(e) } finally { opening = false; busy = null; changed() }
  }

  /** Every read of the Feed ends here, whatever asked for it: a day with no deck yet has one dealt. */
  const take = (s: FeedState) => {
    put(s)
    error = ''
    if (needsEdition(s) && !opening) void build()
    else changed()
  }

  // Once per new-edition time: a phone clock ahead of the bridge's would otherwise
  // read the Feed again on every answer, which still names the old time.
  let turnedFor: number | null = null
  let turning = false
  const load = async (turningOver?: number) => {
    try {
      const s = await read()
      if (!s) return
      // Only a read that arrived has turned the page over: a phone waking up has no network yet.
      if (turningOver) turnedFor = turningOver
      take(s)
    } catch (e) {
      const reason = why(e)
      if (reason === 'signed-out') return
      error = reason === 'refused' ? textOf(e) : NOT_ANSWERING
      changed()
    }
  }
  /** A page left open past 4:00 AM turns over to the new day. */
  const turnOver = () => {
    if (!shown || !state || busy || turning || !turnsOver(now, state.nextEditionAt, turnedFor)) return
    turning = true
    void load(state.nextEditionAt).finally(() => { turning = false })
  }

  // Read again while a deck is being made, then sleep until the next retry if a brief failed.
  let pollTimer: ReturnType<typeof setTimeout> | undefined
  let pollingSince: number | null = null
  const poll = () => {
    clearTimeout(pollTimer)
    if (!shown || !state || busy) { pollingSince = null; return }
    let delay = BUILD_POLL_MS
    if (state.building || state.summarizing) {
      pollingSince ??= Date.now()
      if (Date.now() - pollingSince > BUILD_POLL_FOR_MS) return
    } else {
      pollingSince = null
      if (!state.briefRetryAt) return
      delay = Math.max(30_000, state.briefRetryAt - Date.now())
    }
    const asked = state
    pollTimer = setTimeout(() => {
      read().then((s) => {
        if (state !== asked) return
        if (!s) poll()
        else if (s.building) { put(s); changed() }
        else take(s)
      }, () => { if (state === asked) poll() })
    }, delay)
  }

  /* ------------------------------------------------------------- his place */

  // The place not saved yet, and the timer that will send it.
  let owed: string | null = null
  let placeTimer: ReturnType<typeof setTimeout> | undefined
  // Places sent whose answer never came. The bridge may hold one of them, and that is
  // not another device moving him: it must never bring him back to a card he left.
  const unsure = new Set<string>()
  const sendPlace = () => {
    clearTimeout(placeTimer)
    placeTimer = undefined
    const id = owed
    if (!id) return
    owed = null
    unsure.add(id)
    write(api.savePlace(id)).then(() => { known = id; unsure.clear() }, (e) => {
      // One the bridge refused is another day's card. One that never arrived is sent again.
      if (why(e) === 'refused') unsure.delete(id)
      else owed ??= id
    })
  }
  /** To a card, or the end: his own move, which is what his place is. */
  const stand = (id: string) => {
    moves += 1
    resumed = false
    at = id
    if (id !== END) {
      owed = id
      clearTimeout(placeTimer)
      placeTimer = setTimeout(sendPlace, PLACE_MS)
    }
  }
  const goTo = (i: number) => {
    if (!cards.length) return
    if (!cards[i]) done.set(cards[cards.length - 1].id)
    const id = cards[i]?.id ?? END
    if (id === at) return
    stand(id)
    changed()
  }

  /** Back at the page: the other device's answers, and its place if he moved on there. `over` is the 4:00 it should read past. */
  const follow = async (over: number | null) => {
    const stood = moves
    const s = await read()
    if (!s) return
    if (over) turnedFor = over
    const to = s.dayKey === day && moves === stood ? s.deck?.place ?? null : null
    take(s)
    if (!to || to === known) return
    known = to
    if (unsure.has(to)) return
    owed = null
    if (to === at || !cards.some((c) => c.id === to)) return
    at = to
    resumed = true
    changed()
  }

  /* ----------------------------------------------------- coming and going */

  let left = 0
  let ticking: ReturnType<typeof setInterval> | undefined
  let flushing: ReturnType<typeof setInterval> | undefined
  const tick = () => {
    now = Date.now()
    if (!placeTimer) sendPlace()
    if (!state && error) void load()
    changed()
  }
  /** The page came on screen, or left it (another tab, another app, the lock screen). */
  const show = (on: boolean) => {
    if (on === shown) return
    shown = on
    clearInterval(ticking)
    clearInterval(flushing)
    if (!on) {
      left = Date.now()
      sendPlace()
      changed()
      void quiet.flush()
      return
    }
    ticking = setInterval(tick, TICK_MS)
    flushing = setInterval(() => void quiet.flush(), DWELL_FLUSH_MS)
    // The minute's tick stands still while the phone sleeps: 4:00 may have passed.
    now = Date.now()
    if (!state || !state.enabled) { changed(); void load(); return }
    const gone = now - left
    if (gone < AWAY_MS) { sendPlace(); changed(); return }
    const over = turnsOver(now, state.nextEditionAt, turnedFor) ? state.nextEditionAt : null
    turning = true
    changed()
    // Where he is on the other device first: a place still owed from here is older than that.
    // A phone just woken often has no network for a moment, and a new day is worth asking for again soon.
    void follow(over).catch(() => { if (over) setTimeout(() => { if (shown) tick() }, WAKE_RETRY_MS) }).finally(() => { turning = false; sendPlace() })
  }

  /* ---------------------------------------------------------- what he does */

  /** Reaching the end card sends what was read so far and takes the bridge's numbers back. */
  const finish = () => {
    counted = false
    quiet.flush().then(read).then((s) => {
      if (!s) return
      if (s.dayKey !== day) take(s)
      else edit((prev) => ({ ...prev, stats: s.stats, deck: s.deck }))
    }).catch(() => {}).finally(() => { counted = true; changed() })
  }

  const spend = async (kind: 'refresh' | 'prompt', text = '', keep = false): Promise<boolean> => {
    if (busy || !state) return false
    const before = new Set(cards.map((c) => c.id))
    const began = reads.changes
    busy = kind
    changed()
    try {
      const dealt = kind === 'refresh' ? await api.refreshFeed() : await api.askFeed(text, keep)
      // He may have played on while it was dealt.
      const after = reads.changes === began ? dealt : (await read().catch(() => null)) ?? dealt
      reads.touch()
      put(after)
      const first = cards.find((c) => !before.has(c.id))
      // He asked for these: the deck goes to the first of them.
      if (first) stand(first.id)
      return true
    } catch (e) {
      fail(e)
      // The count may have moved (another device, the day turned): read it again.
      void read().then((s) => { if (s) take(s) }, () => {})
      return false
    } finally {
      busy = null
      changed()
    }
  }

  // The last signal sent for each card, and its last rating: an older one's reply says nothing new.
  const sent = new Map<string, number>()
  const signal = (card: FeedCard, kind: SignalKind) => {
    const mine = (sent.get(card.id) || 0) + 1
    const rates = RATES.test(kind)
    sent.set(card.id, mine)
    if (rates) sent.set(`rating ${card.id}`, mine)
    // The shelf's count moves with the heart, before the bridge answers.
    const shelfBy = !isFact(card.type) ? 0 : kind === 'like' && !card.liked ? 1 : (kind === 'unlike' || kind === 'dislike') && card.liked ? -1 : 0
    const draw = (update: (c: FeedCard) => FeedCard, by: number) => edit((s) => kept(withCard(s, card.id, update), by))
    draw((c) => rated(c, kind), shelfBy)
    write(api.sendSignal(card.id, kind)).then(
      (st) => { if (sent.get(card.id) === mine) draw((c) => ({ ...c, ...st }), 0) },
      (e) => {
        const reason = why(e)
        if (reason === 'signed-out') return
        const chip = CHIP_OPTIONS.some((c) => c.kind === kind)
        // What he did not press a button for goes with the next batch.
        if (!rates && !chip) { if (reason === 'lost') quiet.later(card.id, kind); return }
        say('That did not save. Try it again.')
        if (chip) draw((c) => ({ ...c, chips: c.chips.filter((k) => k !== kind) }), 0)
        else if (sent.get(`rating ${card.id}`) === mine) draw((c) => ({ ...c, liked: card.liked, disliked: card.disliked }), -shelfBy)
      },
    )
  }
  const kept = (s: FeedState, by: number): FeedState => (s.deck && by ? { ...s, deck: { ...s.deck, kept: Math.max(0, s.deck.kept + by) } } : s)

  return {
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } },
    get: () => view,
    load: () => load(),
    build: () => build(),
    show,
    /** A sheet over the deck that is not a card's own (Kept, Ask): the card under it is not being read. */
    cover(on: boolean) { if (on !== aside) { aside = on; changed() } },
    goTo,
    spend,
    signal,
    opened(card: FeedCard) { if (!card.opened) signal(card, 'opened') },
    /** The bridge scores it, and answers with the card as every device will now show it. Rejects when it was not counted. */
    async answer(card: FeedCard, given: GameAnswer) {
      const r = await write(api.answerCard(card.id, given))
      edit((s) => ({ ...withCard(s, card.id, (c) => ({ ...c, ...r.card })), deck: r.deck }))
    },
    /** A taste card's rating, kept on the card the bridge sends back. A refusal says why, and rejects. */
    async taste(card: FeedCard, kind: TasteKind, value: unknown) {
      try {
        const next = await write(api.rateTaste(card.id, kind, value))
        edit((s) => withCard(s, card.id, (c) => ({ ...c, data: next.data })))
      } catch (e) {
        fail(e)
        throw e
      }
    },
    extras(card: FeedCard, x: CardExtras) { reads.touch(); edit((s) => withCard(s, card.id, (c) => ({ ...c, extras: x }))) },
    /** Off the Kept shelf. Rejects when it is still kept. */
    async unkeep(card: FeedCard) {
      await write(api.sendSignal(card.id, 'unlike'))
      edit((s) => kept(withCard(s, card.id, (c) => ({ ...c, liked: false })), -1))
    },
  }
}

export type DeckSession = ReturnType<typeof createDeckSession>
