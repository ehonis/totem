// A visible slice of an away span (.away-band in the web's styles.css): a band that
// rounds off at the span's own ends and names it where it starts, or where the
// visible row picks it up.
import React from 'react'
import { StyleSheet, View } from 'react-native'
import { alpha, colors } from '../../theme'
import { T } from '../../ui/Text'
import { dayKey, type AwaySpan } from '../../lib/away'

// `bleed` reaches through the cell's own padding so a span reads as one band.
export default function AwaySegment({ span, day, through = day, labelled, bleed = 0 }: { span: AwaySpan; day: Date; through?: Date; labelled: boolean; bleed?: number }) {
  const first = dayKey(day) === span.start
  const last = dayKey(through) === span.end
  return (
    <View
      accessibilityLabel={`Away: ${span.label}`}
      style={[
        st.band,
        first ? { marginLeft: 3 - bleed, borderTopLeftRadius: 9, borderBottomLeftRadius: 9 } : { marginLeft: -bleed },
        last ? { marginRight: 3 - bleed, borderTopRightRadius: 9, borderBottomRightRadius: 9 } : { marginRight: -bleed },
      ]}
    >
      <T size={12} weight={600} lineHeight={20} color={colors.away} numberOfLines={1}>{labelled || first ? span.label : ' '}</T>
    </View>
  )
}

const st = StyleSheet.create({
  band: { minHeight: 20, paddingHorizontal: 4, overflow: 'hidden', backgroundColor: alpha(colors.away, 0.14) },
})
