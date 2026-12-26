// Over the deck: how far through it he is, his score, and the two ways off it (Kept, Ask).
import React from 'react'
import { StyleSheet, View } from 'react-native'
import IconHeart from '@tabler/icons-react-native/dist/esm/icons/IconHeart.mjs'
import IconSparkles from '@tabler/icons-react-native/dist/esm/icons/IconSparkles.mjs'
import { lookOf } from '../../lib/feed/deck'
import { alpha, colors } from '../../theme'
import { T } from '../../ui/Text'
import { Press } from '../../ui/kit'
import { tap } from '../../ui/haptics'
import type { DeckView } from './deckSession'
import { cardName, scoreLine } from './deckPlay'

export default function DeckTop({ view, week, onKept, onAsk, onMove }: { view: DeckView; week: boolean; onKept: () => void; onAsk: () => void; onMove: (i: number) => void }) {
  const { state, cards, index, busy } = view
  const n = cards.length
  const card = cards[index]
  const aside = busy === 'prompt' ? 'Searching the web…' : busy === 'refresh' ? 'Dealing another round…'
    : view.resumed ? 'Where you left off' : index === 0 && !view.moved ? 'Swipe up for the next' : scoreLine(state?.deck)
  const kept = state?.deck?.kept ?? 0
  const move = (by: number) => { const to = Math.min(n, Math.max(0, index + by)); if (to !== index) { tap(); onMove(to) } }
  return (
    <View style={st.top}>
      <View style={st.strip} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
        {cards.map((c, i) => <View key={c.id} style={[st.tick, { backgroundColor: i <= index ? lookOf(c.type).color : alpha(colors.text, 0.16), opacity: i < index ? 0.55 : 1 }]} />)}
      </View>
      <View style={st.row}>
        <View
          style={st.where}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel="Place in the deck"
          accessibilityValue={{ text: `${card ? cardName(card, index, n) : 'The end of the deck'}${aside ? `. ${aside}` : ''}` }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={(e) => move(e.nativeEvent.actionName === 'increment' ? 1 : -1)}
        >
          <T size={15} weight={600} maxFontSizeMultiplier={1.5} style={{ flexShrink: 0, fontVariant: ['tabular-nums'] }}>{card ? `${index + 1} of ${n}` : 'The end'}</T>
          {aside ? <T size={15} muted numberOfLines={1} maxFontSizeMultiplier={1.5} style={{ flexShrink: 1, fontVariant: ['tabular-nums'] }}>{aside}</T> : null}
        </View>
        {state?.deck ? (
          <Press onPress={onKept} style={st.btn} accessibilityRole="button" accessibilityLabel={kept ? `Kept, ${kept}` : 'Kept'}>
            <IconHeart size={20} color={colors.text} strokeWidth={1.75} />
            {kept ? <T size={15} weight={600} maxFontSizeMultiplier={1.5} style={{ fontVariant: ['tabular-nums'] }}>{kept}</T> : null}
          </Press>
        ) : null}
        <Press onPress={onAsk} style={st.btn} accessibilityRole="button" accessibilityLabel={week ? 'Ask the Feed. Your week is wrapped' : 'Ask the Feed'}>
          <IconSparkles size={20} color={colors.text} strokeWidth={1.75} />
          {week ? <View style={st.badge} /> : null}
        </Press>
      </View>
    </View>
  )
}

const st = StyleSheet.create({
  top: { paddingHorizontal: 16, paddingTop: 2 },
  strip: { flexDirection: 'row', gap: 3 },
  tick: { flex: 1, height: 4, borderRadius: 2 },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 46 },
  where: { flex: 1, flexDirection: 'row', alignItems: 'baseline', gap: 9 },
  btn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minWidth: 44, height: 44, paddingHorizontal: 8 },
  badge: { position: 'absolute', top: 9, right: 7, width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent },
})
