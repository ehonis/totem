import React from 'react'
import { Pressable, View } from 'react-native'
import IconChevronRight from '@tabler/icons-react-native/dist/esm/icons/IconChevronRight.mjs'
import { colors } from '../../../theme'
import { T } from '../../../ui/Text'
import { feedStyles as fs } from '../styles'
import type { BodyProps } from './index'

/** A short read: its title and the 2–3 line summary, opening into the reader. */
export default function ReadBody({ card, onRead, onMenu }: BodyProps) {
  return (
    <Pressable onPress={() => onRead(card)} onLongPress={onMenu} delayLongPress={450} accessibilityRole="button" accessibilityLabel={`Read ${card.title || 'this'} here`}>
      {card.title ? <T style={fs.title}>{card.title}</T> : null}
      {card.summary ? <T style={fs.sum}>{card.summary}</T> : null}
      <View style={fs.readCue}><T size={16} weight={600} color={colors.accent2}>Read here</T><IconChevronRight size={16} color={colors.accent2} /></View>
    </Pressable>
  )
}
