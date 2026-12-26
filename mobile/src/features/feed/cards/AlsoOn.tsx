import React from 'react'
import { Linking, StyleSheet, View } from 'react-native'
import type { AlsoOn as AlsoOnLink, FeedCard } from '../../../lib/feed/types'
import { colors } from '../../../theme'
import { T } from '../../../ui/Text'

/** "Also on YouTube": the same story from another source, a link on this card rather than a second card. */
export default function AlsoOn({ card, onOpened }: { card: FeedCard; onOpened: (card: FeedCard) => void }) {
  const links: AlsoOnLink[] = Array.isArray(card.data.alsoOn) ? card.data.alsoOn.filter((a) => a && /^https?:\/\//i.test(a.url)) : []
  if (!links.length) return null
  return (
    <View style={s.row}>
      <T style={s.text}>
        Also on{' '}
        {links.map((a, i) => (
          <T key={a.url} style={s.text}>
            {i > 0 ? (i === links.length - 1 ? ' and ' : ', ') : ''}
            <T style={s.link} onPress={() => { onOpened(card); void Linking.openURL(a.url) }} accessibilityRole="link">{a.platform}</T>
          </T>
        ))}
      </T>
    </View>
  )
}

const s = StyleSheet.create({
  row: { marginTop: 12 },
  text: { fontSize: 14, color: colors.muted },
  link: { fontSize: 14, fontWeight: '600', color: colors.accent2 },
})
