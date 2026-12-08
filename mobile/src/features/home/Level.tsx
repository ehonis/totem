// A level (brightness, warmth, volume) off iOS: the web preview and Android. A
// track the finger drags, which shows the value at once and sends it when the
// finger lifts, or when it goes away mid-drag (a sheet closed), as Level.ios.tsx
// does. iOS uses the platform's own slider (Level.ios.tsx).
import React, { useEffect, useRef, useState } from 'react'
import { PanResponder, StyleSheet, View, type LayoutChangeEvent } from 'react-native'
import { colors } from '../../theme'
import { LevelHead, snapLevel as snap, spokenValue, type LevelProps } from './LevelHead'

export type { LevelProps }

export default function Level({ label, value, min, max, step = 1, disabled, format, valueText, onCommit, tone }: LevelProps) {
  const [local, setLocal] = useState<number | null>(null)
  const width = useRef(1)
  const latest = useRef({ min, max, step, onCommit })
  latest.current = { min, max, step, onCommit }
  // The value under the finger while a drag is under way, not yet sent.
  const pending = useRef<number | null>(null)
  const hold = (v: number) => { pending.current = v; setLocal(v) }
  useEffect(() => () => {
    const v = pending.current
    pending.current = null
    if (v !== null) latest.current.onCommit(v)
  }, [])
  const shown = local ?? value
  const at = (x: number) => { const l = latest.current; return snap(l.min + (Math.max(0, Math.min(width.current, x)) / width.current) * (l.max - l.min), l.min, l.max, l.step) }
  const pan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: (e) => hold(at(e.nativeEvent.locationX)),
    onPanResponderMove: (e) => hold(at(e.nativeEvent.locationX)),
    onPanResponderRelease: (e) => { const v = at(e.nativeEvent.locationX); pending.current = null; setLocal(null); latest.current.onCommit(v) },
    onPanResponderTerminate: () => { pending.current = null; setLocal(null) },
  })).current
  const pct = max > min ? ((shown - min) / (max - min)) * 100 : 0
  const words = format ? format(shown) : String(shown)
  return (
    <View style={{ gap: 8, opacity: disabled ? 0.45 : 1 }}>
      <LevelHead label={label} shown={words} />
      <View
        style={st.hit}
        onLayout={(e: LayoutChangeEvent) => { width.current = Math.max(1, e.nativeEvent.layout.width) }}
        {...(disabled ? {} : pan.panHandlers)}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityValue={{ text: spokenValue({ valueText, format }, shown) }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e) => {
          if (disabled) return
          const next = snap(value + (e.nativeEvent.actionName === 'increment' ? 1 : -1) * Math.max(step, (max - min) / 10), min, max, step)
          onCommit(next)
        }}
      >
        <View style={[st.track, tone ? { backgroundColor: tone } : null]}>
          <View style={[st.fill, { width: `${pct}%` }, tone ? { backgroundColor: 'transparent' } : null]} />
        </View>
        <View style={[st.thumb, { left: `${pct}%` }]} />
      </View>
    </View>
  )
}

const st = StyleSheet.create({
  // 44 pt tall, so the whole strip around the thin track takes the finger.
  hit: { height: 44, justifyContent: 'center', marginHorizontal: 13 },
  track: { height: 6, borderRadius: 3, backgroundColor: colors.bg3, overflow: 'hidden' },
  fill: { height: 6, backgroundColor: colors.accent },
  thumb: { position: 'absolute', width: 26, height: 26, marginLeft: -13, borderRadius: 13, backgroundColor: colors.white, top: 9, shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 4, shadowOffset: { width: 0, height: 2 } },
})
