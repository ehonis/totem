import React from 'react'
import { Linking, Pressable, StyleSheet, View } from 'react-native'
import type { TrendingLine } from '../../../lib/feed/types'
import { alpha, colors } from '../../../theme'
import { T } from '../../../ui/Text'
import { feedStyles as fs } from '../styles'
import type { BodyProps } from './index'

const stars = (n: number | null) => (n == null ? null : n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n))

/** GitHub trending in the owner's stack: a few new repositories, each linked, with stars and language. */
export default function TrendingBody({ card, onOpened, onMenu }: BodyProps) {
  const lines: TrendingLine[] = Array.isArray(card.data.lines) ? card.data.lines : []
  return (
    <View>
      {lines.map((l, i) => {
        const link = l.url && /^https:\/\/github\.com\//i.test(l.url) ? l.url : null
        const meta = [l.language, stars(l.stars) && `★ ${stars(l.stars)}`].filter(Boolean).join(' · ')
        return (
          <Pressable
            key={l.itemId}
            disabled={!link}
            onPress={() => { if (link) { onOpened(card); void Linking.openURL(link) } }}
            onLongPress={onMenu}
            delayLongPress={450}
            style={[s.row, i === 0 && fs.lineFirst]}
            accessibilityRole={link ? 'link' : undefined}
          >
            <View style={s.head}>
              <T style={s.name} numberOfLines={1}>{l.name}</T>
              {meta ? <T style={s.meta}>{meta}</T> : null}
            </View>
            {l.description ? <T style={s.desc}>{l.description}</T> : null}
          </Pressable>
        )
      })}
    </View>
  )
}

const s = StyleSheet.create({
  row: { paddingVertical: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  head: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 10 },
  name: { flex: 1, fontSize: 17, fontWeight: '600', color: colors.text },
  meta: { fontSize: 14, color: colors.muted },
  desc: { marginTop: 4, fontSize: 15, lineHeight: 21, color: alpha(colors.text, 0.75) },
})
