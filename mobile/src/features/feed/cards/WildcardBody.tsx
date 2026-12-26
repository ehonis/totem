import React from 'react'
import { View } from 'react-native'
import IconArrowsShuffle from '@tabler/icons-react-native/dist/esm/icons/IconArrowsShuffle.mjs'
import { WILDCARD_LABEL, WILDCARD_NOTE, drawnType } from '../../../lib/feed/extras/model'
import { colors } from '../../../theme'
import { T } from '../../../ui/Text'
import type { BodyProps } from './index'
import PostBody from './PostBody'
import ReadBody from './ReadBody'
import VideoBody from './VideoBody'

const INNER = { read: ReadBody, video: VideoBody } as const

/** The edition's one off-topic card (the web's WildcardBody.tsx): labelled, then drawn as the card it wraps. */
export default function WildcardBody(props: BodyProps) {
  const Inner = INNER[drawnType(props.card) as keyof typeof INNER] || PostBody
  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginBottom: 12, flexWrap: 'wrap' }}>
        <IconArrowsShuffle size={16} color={colors.accent2} />
        <T size={15} weight={600} color={colors.accent2}>{WILDCARD_LABEL}</T>
        <T size={14} muted>· {WILDCARD_NOTE}</T>
      </View>
      <Inner {...props} />
    </>
  )
}
