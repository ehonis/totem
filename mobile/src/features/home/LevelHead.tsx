// What both levels share (Level.tsx off iOS, Level.ios.tsx on it): the props, the
// label-and-value line above the slider, and snapping to a step. In its own file
// because on iOS Metro resolves `./Level` to Level.ios.tsx itself.
import React from 'react'
import { StyleSheet, View } from 'react-native'
import { colors } from '../../theme'
import { T } from '../../ui/Text'

export interface LevelProps {
  label: string
  value: number
  min: number
  max: number
  step?: number
  disabled?: boolean
  /** The value as words beside the label ("40%", "Warm"). */
  format?: (value: number) => string
  /** What VoiceOver says for the value, when `format` alone says too little. */
  valueText?: (value: number) => string
  /** Sent once the thumb rests: on lifting the finger, or a moment after a VoiceOver adjustment. */
  onCommit: (value: number) => void
  /** A track tint: the warmth slider's warm-to-cool. */
  tone?: string
}

export const snapLevel = (v: number, min: number, max: number, step: number) =>
  Math.min(max, Math.max(min, Math.round((v - min) / step) * step + min))

/** What VoiceOver reads for a value. */
export const spokenValue = ({ valueText, format }: Pick<LevelProps, 'valueText' | 'format'>, v: number) =>
  (valueText ? valueText(v) : format ? format(v) : String(v))

export function LevelHead({ label, shown }: { label: string; shown: string }) {
  // The slider itself carries the label and value for VoiceOver; this line is for the eye.
  return (
    <View style={st.head} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <T size={13} muted>{label}</T>
      <T size={13} color={colors.text} style={{ fontVariant: ['tabular-nums'] }}>{shown}</T>
    </View>
  )
}

const st = StyleSheet.create({
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' },
})
