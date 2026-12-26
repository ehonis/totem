// The Feed (web/src/feed/FeedView.tsx, docs/feed.md → The page on the iPhone): today's
// deck, one card at a time, then an end card. It ends: at 0 refreshes nothing on this
// page can ask for more, and the bridge refuses if anything tries. What the page does
// with the bridge is deckSession.ts; this file draws it.
import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { AppState, StyleSheet, View } from 'react-native'
import { useIsFocused } from 'expo-router'
import { useDrawerStatus } from 'expo-router/drawer'
import { ApiError, AuthError } from '../../lib/api'
import { answerCard, askFeed, getFeed, onFeedSettingsSaved, openEdition, rateTaste, refreshFeed, savePlace, sendSignal, sendSignals } from '../../lib/feed/api'
import { feedErrorText } from '../../lib/feed/model'
import type { FeedCard } from '../../lib/feed/types'
import { weekBanner } from '../../lib/feed/wrapped/model'
import { NAV_ICONS } from '../../lib/navIcons'
import { pushError } from '../../lib/toast'
import { navigateTo } from '../../shell/nav'
import { Screen, useTabBarSpace } from '../../shell/Screen'
import { colors } from '../../theme'
import { T } from '../../ui/Text'
import { Btn, Spinner } from '../../ui/kit'
import { success, tap } from '../../ui/haptics'
import AskSheet from './AskSheet'
import DeckEnd from './DeckEnd'
import DeckPager from './DeckPager'
import DeckTop from './DeckTop'
import FeedCardView from './FeedCard'
import KeptShelf from './KeptShelf'
import Reader from './Reader'
import { announce } from './announce'
import { FACE_RADIUS } from './cards/deckParts'
import { END, cardName, overDeck } from './deckPlay'
import { createDeckSession } from './deckSession'
import { SLOT_SIDE } from './styles'
import { Slides, useWrapped } from './wrapped/Wrapped'

/** The last card of the deck he finished, so coming back the same day opens the end card. */
const DONE_KEY = 'totem.feed.done'
const done = {
  get: () => { try { return globalThis.localStorage?.getItem(DONE_KEY) ?? null } catch { return null } },
  set: (id: string) => { try { globalThis.localStorage?.setItem(DONE_KEY, id) } catch { /* it opens at his place instead */ } },
}
const why = (e: unknown) => (e instanceof AuthError ? 'signed-out' : e instanceof ApiError && e.status < 500 ? 'refused' : 'lost')
const textOf = (e: any) => feedErrorText(e instanceof ApiError ? e.code : undefined, e?.message || String(e))

/** Whether the app itself is in front, not another app or the lock screen. */
function useAwake(): boolean {
  const [awake, setAwake] = useState(AppState.currentState !== 'background')
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setAwake(s === 'active'))
    return () => sub.remove()
  }, [])
  return awake
}

export default function FeedScreen() {
  const focused = useIsFocused()
  const drawer = useDrawerStatus() === 'open'
  const awake = useAwake()
  const [sheet, setSheet] = useState<null | 'kept' | 'ask'>(null)
  const [reader, setReader] = useState<FeedCard | null>(null)
  const [trouble, setTrouble] = useState('')
  // A toast cannot be seen over a sheet, so what goes wrong while Ask is open is said in it.
  const say = useRef<(message: string) => void>(pushError)
  say.current = sheet === 'ask' ? setTrouble : pushError
  const [session] = useState(() => createDeckSession({
    api: { getFeed, openEdition, refreshFeed, askFeed, sendSignal, sendSignals, answerCard, savePlace, rateTaste },
    why, textOf, say: (m) => say.current(m), done,
  }))
  const view = useSyncExternalStore(session.subscribe, session.get)
  const { state, cards, index, busy } = view

  useEffect(() => { session.show(focused && awake) }, [session, focused, awake])
  useEffect(() => () => session.show(false), [session])
  useEffect(() => onFeedSettingsSaved(() => void session.load()), [session])
  const wrapped = useWrapped(focused && Boolean(state?.enabled))
  const { aside, covered } = overDeck({ focused, drawer, sheet: sheet != null, slides: Boolean(wrapped.deck), reader: Boolean(reader) })
  useEffect(() => { session.cover(aside) }, [session, aside])

  const openReader = useCallback((card: FeedCard) => { setReader(card); session.opened(card) }, [session])
  const watchedHalf = useCallback((card: FeedCard) => session.signal(card, 'watched_half'), [session])
  const turned = useCallback((card: FeedCard) => session.signal(card, 'turned'), [session])
  const readEnd = useCallback((card: FeedCard) => session.signal(card, 'read_end'), [session])
  const close = useCallback(() => { setSheet(null); setTrouble('') }, [])
  // The page under VoiceOver changes with nothing it stands on having moved.
  const next = useCallback(() => {
    const { cards: all, index: at } = session.get()
    tap()
    session.goTo(at + 1)
    const card = all[at + 1]
    announce(card ? cardName(card, at + 1, all.length) : 'The end of the deck')
  }, [session])
  const spend = async (kind: 'refresh' | 'prompt', text?: string, keep?: boolean) => {
    tap()
    setTrouble('')
    if (await session.spend(kind, text, keep)) { success(); close() }
  }
  const settings = (hash: string | null = null) => { close(); navigateTo({ tab: 'settings', sub: 'feed', hash }) }

  const barSpace = useTabBarSpace()
  const slides = wrapped.deck ? <Slides wrap={wrapped.deck} onClose={wrapped.close} onChange={wrapped.setDeck} /> : null

  let body: React.ReactNode
  if (state?.enabled && cards.length) {
    body = (
      <>
        <DeckTop view={view} week={Boolean(weekBanner(wrapped.state))} onKept={() => setSheet('kept')} onAsk={() => setSheet('ask')} onMove={session.goTo} />
        <DeckPager
          index={index} count={cards.length + 1} foot={barSpace + 4} slotKey={(i) => cards[i]?.id ?? END} onMove={session.goTo}
          renderSlot={(i, active) => {
            const card = cards[i]
            return card ? (
              <FeedCardView
                card={card} label={cardName(card, i, cards.length)} now={view.now} active={active} covered={covered} dayKey={state.dayKey}
                onSignal={session.signal} onRead={openReader} onOpened={session.opened} onWatchedHalf={watchedHalf} onExtras={session.extras} onTaste={session.taste}
                onAnswer={session.answer} onTurned={turned} onPage={navigateTo} onNext={next}
              />
            ) : (
              <DeckEnd state={state} cards={cards} active={active} counted={view.counted} busy={Boolean(busy)} onRound={() => void spend('refresh')} onKept={() => setSheet('kept')} onMove={session.goTo} />
            )
          }}
        />
      </>
    )
  } else if (state && !state.enabled) {
    const Icon = NAV_ICONS.feed
    body = (
      <Notice foot={barSpace} icon={<Icon size={30} color={colors.muted} />} title="The Feed is off" text="A deck of facts, games and a few good stories, new every morning. It ends. Nothing is fetched until you turn it on.">
        <Btn title="Turn it on in Settings" kind="primary" onPress={() => settings('feed-enabled')} />
      </Notice>
    )
  } else if (view.error && !state) {
    body = <Notice foot={barSpace} title="Couldn't load the Feed" text={view.error}><Btn title="Try again" onPress={() => void session.load()} /></Notice>
  } else if (!state || busy === 'open' || state.building) {
    body = <Dealing foot={barSpace} line={state ? "Dealing today's deck…" : undefined} />
  } else {
    body = (
      <Notice foot={barSpace} title="Nothing to deal yet" text="Totem couldn't read any of its sources just now. Trying again is free until today's deck is dealt.">
        <Btn title="Try again" disabled={Boolean(busy)} onPress={() => void session.build()} />
      </Notice>
    )
  }

  return (
    <Screen title="Feed">
      {body}
      {reader ? <Reader card={reader} onClose={() => setReader(null)} onReadEnd={readEnd} /> : null}
      {sheet === 'kept' ? <KeptShelf onClose={close} onUnkeep={session.unkeep} /> : null}
      {sheet === 'ask' && state ? (
        <AskSheet state={state} busy={busy} error={trouble} wrapped={wrapped} onAsk={(text, save) => void spend('prompt', text, save)} onRound={() => void spend('refresh')} onSettings={() => settings()} onClose={close}>{slides}</AskSheet>
      ) : slides}
    </Screen>
  )
}

function Notice({ icon, title, text, foot, children }: { icon?: React.ReactNode; title: string; text: string; foot: number; children: React.ReactNode }) {
  return (
    <View style={[st.notice, { paddingBottom: foot + 40 }]}>
      {icon}
      <T size={22} weight={700} align="center" accessibilityRole="header">{title}</T>
      <T size={16} muted align="center" lineHeight={24} style={{ marginBottom: 6 }}>{text}</T>
      {children}
    </View>
  )
}

/** The deck before its cards are in: the same shape, face down. */
function Dealing({ line, foot }: { line?: string; foot: number }) {
  return (
    <View style={{ flex: 1, paddingHorizontal: SLOT_SIDE, paddingTop: 52, paddingBottom: foot + 54 }}>
      <View style={st.blank}><Spinner label={line} /></View>
    </View>
  )
}

const st = StyleSheet.create({
  notice: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, paddingHorizontal: 32 },
  blank: { flex: 1, borderRadius: FACE_RADIUS, backgroundColor: colors.bg2, alignItems: 'center', justifyContent: 'center' },
})
