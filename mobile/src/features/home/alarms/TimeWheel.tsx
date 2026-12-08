// The alarm's time off iOS (the web preview): a typed "HH:MM", kept once it reads
// as a time. iOS uses TimeWheel.ios.tsx.
import React, { useEffect, useState } from 'react'
import { TextInput } from 'react-native'
import { colors, fonts } from '../../../theme'
import type { TimeWheelProps } from './time'

export default function TimeWheel({ value, onChange }: TimeWheelProps) {
  const [text, setText] = useState(value)
  useEffect(() => { setText(value) }, [value])
  return (
    <TextInput
      value={text}
      accessibilityLabel="Time"
      onChangeText={(t) => { setText(t); if (/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) onChange(t) }}
      onBlur={() => setText(value)}
      placeholder="HH:MM"
      placeholderTextColor={colors.muted}
      keyboardAppearance="dark"
      keyboardType="numbers-and-punctuation"
      style={{
        backgroundColor: colors.bg, borderWidth: 1, borderColor: colors.line, borderRadius: 12, color: colors.text,
        paddingHorizontal: 14, minHeight: 64, fontSize: 40, fontFamily: fonts[700], fontVariant: ['tabular-nums'],
      }}
    />
  )
}
