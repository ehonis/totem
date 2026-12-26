// The last card (web/src/feed/DeckEnd.tsx): today's score set large, the best run, what
// he learned and kept, and one line about tomorrow. Another round costs a refresh and
// says so; games he passed over are offered once, never counted against him.
import React from 'react'
import { StyleSheet, View } from 'react-native'
import IconChevronRight from '@tabler/icons-react-native/dist/esm/icons/IconChevronRight.mjs'
import IconHeartFilled from '@tabler/icons-react-native/dist/esm/icons/IconHeartFilled.mjs'
import IconRefresh from '@tabler/icons-react-native/dist/esm/icons/IconRefresh.mjs'
import { dayText, deckLines, isFact, isGame, lookOf } from '../../lib/feed/deck'
import { endCard, liveStats } from '../../lib/feed/model'
import type { FeedCard, FeedState } from '../../lib/feed/types'
import { colors } from '../../theme'
import { T } from '../../ui/Text'
import { Press } from '../../ui/kit'
import { CardScroll, FACE_RADIUS, growTo } from './cards/deckParts'
import { Spacer } from './cards/gameParts'
import { answeredLine } from './deckPlay'

/** How many of today's kept facts, and of the games he missed, the end card shows. */
const HERE = 3

export default function DeckEnd({ state, cards, active, counted, busy, onRound, onKept, onMove }: {
  state: FeedState; cards: FeedCard[]; active: boolean; counted: boolean; busy: boolean; onRound: () => void; onKept: () => void; onMove: (i: number) => void
}) {
  const end = endCard(liveStats(state), state.refreshes, state.nextEditionAt)
  const deck = state.deck
  const lines = deck ? deckLines(deck) : null
  const kept = cards.filter((c) => isFact(c.type) && c.liked)
  const missed = cards.filter((c) => isGame(c.type) && c.data.result && !c.data.result.right)
  const skipped = cards.findIndex((c) => isGame(c.type) && !c.data.result)
  const left = deck ? deck.games.total - deck.games.played : 0
  const score = deck?.games.played ? { n: deck.games.right, of: `of ${deck.games.played} right today` }
    : deck?.learned.today ? { n: deck.learned.today, of: `${deck.learned.today === 1 ? 'fact' : 'facts'} learned today` } : null
  const more = [lines?.run, (deck?.games.played || !deck?.learned.today) && lines?.learned].filter(Boolean)
  const mini = (c: FeedCard, text: string) => (
    <Press key={c.id} onPress={() => onMove(cards.indexOf(c))} accessibilityRole="button" accessibilityHint="Opens the card" style={st.mini}>
      <View style={[st.dot, { backgroundColor: lookOf(c.type).color }]} />
      <T size={16} lineHeight={22} numberOfLines={2} style={{ flex: 1 }}>{text}</T>
    </Press>
  )
  return (
    <View style={st.card}>
      <CardScroll active={active} light style={{ gap: 16 }}>
        <View style={{ gap: 4 }}>
          {score ? (
            <View accessible accessibilityLabel={`${score.n} ${score.of}`} style={st.score}>
              <T size={84} brand lineHeight={94} maxFontSizeMultiplier={1.15} style={{ letterSpacing: -4, fontVariant: ['tabular-nums'] }}>{score.n}</T>
              <T size={22} weight={600} lineHeight={28} maxFontSizeMultiplier={growTo(22, 40)} style={{ flexShrink: 1, marginBottom: 14 }}>{score.of}</T>
            </View>
          ) : null}
          <T size={24} weight={700} lineHeight={30} accessibilityRole="header" style={{ letterSpacing: -0.4 }}>{end.title}</T>
          <T size={16} muted lineHeight={23}>{counted ? end.line : 'Counting what you read…'}</T>
        </View>
        {more.length || (left > 0 && skipped >= 0) ? (
          <View style={{ gap: 4 }}>
            {more.map((l) => <T key={String(l)} size={17} weight={600} lineHeight={24}>{l}</T>)}
            {left > 0 && skipped >= 0 ? (
              <Press onPress={() => onMove(skipped)} accessibilityRole="button" style={st.link}>
                <T size={17} weight={600} color={colors.accent}>{left === 1 ? 'One game' : `${left} games`} still to play</T>
                <IconChevronRight size={18} color={colors.accent} />
              </Press>
            ) : null}
          </View>
        ) : null}
        {missed.length ? <List title="The ones you missed">{missed.slice(0, HERE).map((c) => mini(c, answeredLine(c)))}</List> : null}
        {deck && deck.kept > 0 ? (
          <List title={kept.length ? 'Kept today' : null}>
            {kept.slice(0, HERE).map((c) => mini(c, dayText(c.title, c.data.year)))}
            <Press onPress={onKept} accessibilityRole="button" style={st.link}>
              <IconHeartFilled size={17} color={colors.red} />
              <T size={16} weight={600}>All {deck.kept} kept</T>
            </Press>
          </List>
        ) : null}
        <Spacer />
        <View style={{ gap: 12 }}>
          {lines?.next ? <T size={17} weight={600} lineHeight={24}>{lines.next}</T> : null}
          <Press onPress={onRound} disabled={!end.canRefresh || busy} accessibilityRole="button" accessibilityState={{ disabled: !end.canRefresh || busy, busy }}
            disabledOpacity={1} style={[st.round, { backgroundColor: end.canRefresh ? colors.text : colors.bg3 }]}>
            <IconRefresh size={19} color={end.canRefresh ? colors.bg : colors.muted} strokeWidth={2} />
            <T size={17} weight={600} color={end.canRefresh ? colors.bg : colors.muted}>{busy ? 'Dealing…' : 'Another round'}</T>
          </Press>
          <T size={14} muted align="center" lineHeight={20}>{end.canRefresh ? `Uses one refresh, ${state.refreshes.left} left today.` : 'No refreshes left.'}{lines?.next ? '' : ` ${end.next}.`}</T>
        </View>
      </CardScroll>
    </View>
  )
}

const List = ({ title, children }: { title: string | null; children: React.ReactNode }) => (
  <View style={{ gap: 2 }}>
    {title ? <T size={16} weight={600} accessibilityRole="header">{title}</T> : null}
    {children}
  </View>
)

const st = StyleSheet.create({
  card: { flex: 1, borderRadius: FACE_RADIUS, overflow: 'hidden', backgroundColor: colors.bg2, marginBottom: 8 },
  score: { flexDirection: 'row', alignItems: 'flex-end', flexWrap: 'wrap', columnGap: 12 },
  mini: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44, paddingVertical: 6 },
  dot: { width: 10, height: 10, borderRadius: 3 },
  link: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 44, alignSelf: 'flex-start' },
  round: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, minHeight: 54, borderRadius: 16, paddingHorizontal: 18, paddingVertical: 10 },
})
