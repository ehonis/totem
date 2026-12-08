// A level (brightness, warmth, volume) as the platform's own slider (SwiftUI's
// Slider through @expo/ui, already in the build). It shows the value at once and
// sends it when the finger lifts, or a moment after a VoiceOver adjustment, as the
// web's range input sends once the thumb rests. Off iOS: Level.tsx. What both share
// is in LevelHead.tsx: never import `./Level` here, which on iOS is this file.
import React, { useEffect, useRef, useState } from 'react'
import { View } from 'react-native'
import { Host, Slider, Text as SwiftText } from '@expo/ui/swift-ui'
import { accessibilityValue, disabled as disabledModifier, labelsHidden, tint } from '@expo/ui/swift-ui/modifiers'
import { colors } from '../../theme'
import { LevelHead, snapLevel, spokenValue, type LevelProps } from './LevelHead'

export type { LevelProps }

export default function Level({ label, value, min, max, step = 1, disabled, format, valueText, onCommit, tone }: LevelProps) {
  const [local, setLocal] = useState<number | null>(null)
  const dragging = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const latest = useRef<number | null>(null)
  const commit = useRef(onCommit)
  commit.current = onCommit
  const send = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    const v = latest.current
    latest.current = null
    setLocal(null)
    if (v !== null) commit.current(v)
  }
  // Leaving (the sheet closed mid-adjustment) still sends the value the thumb rests on.
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
    const v = latest.current
    latest.current = null
    if (v !== null) commit.current(v)
  }, [])
  const shown = local ?? value
  return (
    <View style={{ gap: 4, opacity: disabled ? 0.45 : 1 }}>
      <LevelHead label={label} shown={format ? format(shown) : String(shown)} />
      <Host matchContents={{ vertical: true }} colorScheme="dark" style={{ alignSelf: 'stretch', minHeight: 44 }}>
        <Slider
          value={shown}
          min={min}
          max={max}
          step={step}
          // The label is VoiceOver's name for it; the head above draws it.
          label={<SwiftText>{label}</SwiftText>}
          modifiers={[
            tint(tone ?? colors.accent), labelsHidden(),
            accessibilityValue(spokenValue({ valueText, format }, shown)),
            disabledModifier(Boolean(disabled)),
          ]}
          onValueChange={(raw) => {
            const v = snapLevel(raw, min, max, step)
            latest.current = v
            setLocal(v)
            // A VoiceOver swipe changes the value with no drag around it: send after a beat.
            if (!dragging.current) {
              if (timer.current) clearTimeout(timer.current)
              timer.current = setTimeout(send, 300)
            }
          }}
          onEditingChanged={(editing) => {
            dragging.current = editing
            if (!editing) send()
          }}
        />
      </Host>
    </View>
  )
}
