// Under a card's body (the web's web/src/feed/extras/CardExtras.tsx): "Explain like
// I'm busy" (one paragraph) and, on a long post, thread, read or video, "3 key
// points". Each is asked once, on a tap, and kept on the card; neither spends a
// refresh (docs/feed.md → Extras).
import React, { useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import IconBolt from '@tabler/icons-react-native/dist/esm/icons/IconBolt.mjs'
import IconListDetails from '@tabler/icons-react-native/dist/esm/icons/IconListDetails.mjs'
import { ApiError, AuthError } from '../../../lib/api'
import { collapseCard, explainCard } from '../../../lib/feed/extras/api'
import { COLLAPSE_LABEL, EXPLAIN_LABEL, extraErrorText, extrasOf, showsExtras } from '../../../lib/feed/extras/model'
import type { CardExtras as Extras, FeedCard } from '../../../lib/feed/types'
import { pushError } from '../../../lib/toast'
import { alpha, colors } from '../../../theme'
import { T } from '../../../ui/Text'
import { tap } from '../../../ui/haptics'

interface Props {
  card: FeedCard
  onExtras: (card: FeedCard, extras: Extras) => void
}

export default function CardExtras({ card, onExtras }: Props) {
  const x = extrasOf(card)
  const [busy, setBusy] = useState<null | 'explain' | 'collapse'>(null)
  if (!showsExtras(x)) return null

  const ask = async (kind: 'explain' | 'collapse') => {
    if (busy) return
    tap()
    setBusy(kind)
    try {
      onExtras(card, await (kind === 'explain' ? explainCard(card.id) : collapseCard(card.id)))
    } catch (e: any) {
      if (!(e instanceof AuthError)) pushError(extraErrorText(e instanceof ApiError ? e.code : undefined, e?.message || String(e)))
    } finally {
      setBusy(null)
    }
  }

  const offerExplain = x.offers.explain && !x.explain
  const offerCollapse = x.offers.collapse && !x.points?.length
  return (
    <View style={xs.wrap}>
      {x.points && x.points.length > 0 ? (
        <View style={xs.points} accessibilityLabel="Key points">
          {x.points.map((p, i) => (
            <View key={i} style={xs.point}>
              <T size={16} weight={700} color={colors.accent2} lineHeight={23} style={xs.num}>{i + 1}</T>
              <T size={16} lineHeight={23} style={{ flex: 1 }}>{p}</T>
            </View>
          ))}
        </View>
      ) : null}
      {x.explain ? <T size={16} lineHeight={24} style={xs.explain} selectable>{x.explain}</T> : null}
      {offerExplain || offerCollapse ? (
        <View style={xs.row}>
          {offerCollapse ? (
            <Pressable style={[xs.btn, busy ? xs.dim : null]} disabled={Boolean(busy)} onPress={() => void ask('collapse')} accessibilityRole="button">
              <IconListDetails size={16} color={colors.muted} strokeWidth={1.75} />
              <T size={15} color={colors.text}>{busy === 'collapse' ? 'Reading…' : COLLAPSE_LABEL}</T>
            </Pressable>
          ) : null}
          {offerExplain ? (
            <Pressable style={[xs.btn, busy ? xs.dim : null]} disabled={Boolean(busy)} onPress={() => void ask('explain')} accessibilityRole="button">
              <IconBolt size={16} color={colors.muted} strokeWidth={1.75} />
              <T size={15} color={colors.text}>{busy === 'explain' ? 'Thinking…' : EXPLAIN_LABEL}</T>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}

const xs = StyleSheet.create({
  wrap: { gap: 10, marginTop: 16 },
  points: { gap: 6, padding: 14, borderRadius: 14, backgroundColor: alpha(colors.accent2, 0.08), borderWidth: 1, borderColor: alpha(colors.accent2, 0.2) },
  point: { flexDirection: 'row', gap: 8, alignItems: 'flex-start' },
  num: { width: 16 },
  explain: { padding: 14, borderRadius: 14, backgroundColor: colors.bg3, color: alpha(colors.text, 0.9) },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  btn: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 44, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1, borderColor: colors.line },
  dim: { opacity: 0.6 },
})
