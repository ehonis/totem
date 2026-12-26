import React, { useEffect, useMemo, useRef, useState } from 'react'
import { StyleSheet, View, useWindowDimensions } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated'
import { lookOf, nudge, offBy, valueLabel } from '../../../lib/feed/deck'
import type { GuessData } from '../../../lib/feed/types'
import { drawerPan } from '../../../shell/drawerGesture'
import { T } from '../../../ui/Text'
import { Press } from '../../../ui/kit'
import { tap } from '../../../ui/haptics'
import { useCalm } from '../../habits/motion'
import { TRACK_LEFT, TRACK_SLOP, notchOf, swipeSteps, valueAt } from '../deckPlay'
import { SLOT_SIDE } from '../styles'
import { Big, CardPicture, CardScroll, INK, PAD, ink, useHoldDeck, type CardScroller } from './deckParts'
import { Prompt, Question, Result, Spacer, useAnswer, useFresh } from './gameParts'
import type { BodyProps } from './index'

/** The line's own inset from the card's words, so its left end is clear of the drawer's edge. */
const INSET = TRACK_LEFT - SLOT_SIDE - PAD
const THUMB = 40
const LINE = 12
const BOX = 56

/**
 * A number to guess on a line. It starts with no guess, so nothing is locked in by
 * accident. Played, the line shows his mark and the real one.
 */
export default function GuessBody({ card, head, active, onAnswer }: BodyProps) {
  const d = card.data as GuessData
  const min = Number(d.min ?? 0)
  const max = Number(d.max ?? 100)
  const step = Number(d.step ?? 1) || 1
  const unit = d.unit || ''
  const [value, setValue] = useState(() => nudge(min, (max - min) / step / 2, min, max, step))
  const [touched, setTouched] = useState(false)
  const { pending, failed, give } = useAnswer(card, onAnswer)
  const result = d.result
  const fresh = useFresh(Boolean(result))
  const scroller = useRef<CardScroller>(null)
  const [noPicture, setNoPicture] = useState(!d.picture)
  const mine = result?.answer.value ?? value
  const truth = result?.truth.value
  const longest = [min, max].map((v) => valueLabel(v, unit)).sort((a, b) => b.length - a.length)[0]
  const { fontScale } = useWindowDimensions()
  const change = (v: number) => { setValue(v); setTouched(true) }
  return (
    <CardScroll ref={scroller} active={active} share={result ? 0.2 : 0.26} picture={noPicture ? null : <CardPicture card={card} picture={d.picture!} onFailed={() => setNoPicture(true)} />}>
      {head()}
      <Prompt card={card} by={noPicture ? 1 : 2} />
      {result ? null : <Spacer />}
      <View style={{ gap: 6 }}>
        <View style={[st.asked, fontScale > 1.3 && st.stacked]}>
          {d.prompt && !result ? <View style={{ flexShrink: 1 }}><Question>{d.question}</Question></View> : null}
          <Big size={result || d.prompt ? 46 : 60} room={result || !d.prompt ? 1 : 0.56} longest={longest} style={{ flexShrink: 0 }} accessibilityElementsHidden={!result} aria-hidden={!result || undefined}>
            {result && truth != null ? valueLabel(truth, unit) : touched ? valueLabel(value, unit) : '?'}
          </Big>
        </View>
        {result && truth != null
          ? <Played min={min} max={max} mine={mine} truth={truth} color={lookOf(card.type).color} fresh={fresh} />
          : <Slider min={min} max={max} step={step} unit={unit} value={value} touched={touched} label={d.question || 'Your guess'} disabled={Boolean(pending)} onChange={change} />}
        <View style={st.ends} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
          <T size={14} weight={600} color={INK} style={st.end}>{valueLabel(min, unit)}</T>
          <T size={14} weight={600} color={INK} align="right" style={st.end}>{valueLabel(max, unit)}</T>
        </View>
      </View>
      {result ? null : (
        <Press
          disabled={!touched || Boolean(pending)}
          onPress={() => void give({ value })}
          accessibilityRole="button"
          accessibilityState={{ disabled: !touched || Boolean(pending), busy: Boolean(pending) }}
          disabledOpacity={1}
          style={[st.lock, { backgroundColor: touched ? INK : ink(0.12) }]}
        >
          <T size={17} weight={600} color={touched ? lookOf(card.type).color : INK}>{pending ? 'Locking in…' : touched ? 'Lock it in' : 'Drag along the line'}</T>
        </Press>
      )}
      <Result card={card} fresh={fresh} failed={failed} onReveal={(y) => scroller.current?.reveal(y)}
        note={result && truth != null ? `You said ${valueLabel(mine, unit)}. ${offBy(mine, truth, unit)}.` : null} />
    </CardScroll>
  )
}

/**
 * The line he drags along. A drag that starts sideways is its own, one that starts up or
 * down stays the deck's, and while it is dragged the deck is held still. VoiceOver swipes
 * up and down a twentieth of the way, with single steps as its actions.
 */
function Slider({ min, max, step, unit, value, touched, label, disabled, onChange }: {
  min: number; max: number; step: number; unit: string; value: number; touched: boolean; label: string; disabled: boolean; onChange: (v: number) => void
}) {
  const [width, setWidth] = useState(0)
  const hold = useHoldDeck()
  const notch = useRef(-1)
  const live = useRef({ onChange, hold, value })
  live.current = { onChange, hold, value }
  const gesture = useMemo(() => {
    const to = (x: number) => {
      const v = valueAt(x - INSET, width, min, max, step)
      const n = notchOf(v, min, max)
      if (n !== notch.current) { notch.current = n; tap() }
      live.current.onChange(v)
    }
    const pan = Gesture.Pan().runOnJS(true).enabled(!disabled)
      .activeOffsetX([-TRACK_SLOP.x, TRACK_SLOP.x]).failOffsetY([-TRACK_SLOP.y, TRACK_SLOP.y])
      .onStart((e) => { live.current.hold(true); to(e.x) })
      .onUpdate((e) => to(e.x))
      .onFinalize(() => live.current.hold(false))
    const drawer = drawerPan()
    if (drawer) pan.blocksExternalGesture(drawer)
    const press = Gesture.Tap().runOnJS(true).enabled(!disabled).maxDuration(600).onEnd((e) => to(e.x))
    return Gesture.Exclusive(pan, press)
  }, [width, min, max, step, disabled])
  // Gone mid-drag (the card changed under his finger): the deck must not stay held.
  useEffect(() => () => live.current.hold(false), [])
  const by = (steps: number) => { tap(); onChange(nudge(value, steps, min, max, step)) }
  const jump = swipeSteps(min, max, step)
  const share = max > min ? (value - min) / (max - min) : 0
  return (
    <GestureDetector gesture={gesture}>
      <View
        style={st.track}
        onLayout={(e) => setWidth(Math.max(0, e.nativeEvent.layout.width - INSET * 2))}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityValue={{ text: touched ? valueLabel(value, unit) : `No guess yet, between ${valueLabel(min, unit)} and ${valueLabel(max, unit)}` }}
        accessibilityState={{ disabled }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }, { name: 'one-more', label: 'One step up' }, { name: 'one-less', label: 'One step down' }]}
        onAccessibilityAction={({ nativeEvent: { actionName } }) => {
          if (disabled) return
          by(actionName === 'increment' ? jump : actionName === 'decrement' ? -jump : actionName === 'one-more' ? 1 : -1)
        }}
      >
        <View style={st.line} />
        <View style={[st.thumb, { left: INSET + share * width - THUMB / 2, backgroundColor: touched ? INK : ink(0.55) }]} />
      </View>
    </GestureDetector>
  )
}

/** The line once he has answered: his mark, and the real one, which slides out from it as the answer lands. */
function Played({ min, max, mine, truth, color, fresh }: { min: number; max: number; mine: number; truth: number; color: string; fresh: boolean }) {
  const calm = useCalm()
  const [width, setWidth] = useState(0)
  const at = (v: number) => (max > min ? Math.min(1, Math.max(0, (v - min) / (max - min))) * width : 0)
  const from = at(mine)
  const to = at(truth)
  const slide = useSharedValue(fresh && !calm ? 0 : 1)
  useEffect(() => { slide.value = withTiming(1, { duration: 800, easing: Easing.bezier(0.3, 0.8, 0.2, 1) }) }, [slide])
  const mark = useAnimatedStyle(() => ({ transform: [{ translateX: from + (to - from) * slide.value }] }), [from, to])
  const span = useAnimatedStyle(() => {
    const end = from + (to - from) * slide.value
    return { left: INSET + Math.min(from, end), width: Math.abs(end - from) }
  }, [from, to])
  return (
    <View style={st.track} onLayout={(e) => setWidth(Math.max(0, e.nativeEvent.layout.width - INSET * 2))} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
      <View style={st.line} />
      <Animated.View style={[st.span, span]} />
      <Animated.View style={[st.truth, mark]} />
      <View style={[st.mine, { left: INSET + from - 13, backgroundColor: color }]} />
    </View>
  )
}

const st = StyleSheet.create({
  asked: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', columnGap: 14 },
  stacked: { flexDirection: 'column', alignItems: 'flex-start' },
  track: { height: BOX, justifyContent: 'center' },
  line: { height: LINE, borderRadius: LINE / 2, marginHorizontal: INSET, backgroundColor: ink(0.18) },
  thumb: { position: 'absolute', top: (BOX - THUMB) / 2, width: THUMB, height: THUMB, borderRadius: THUMB / 2 },
  span: { position: 'absolute', top: (BOX - LINE) / 2, height: LINE, backgroundColor: ink(0.45) },
  truth: { position: 'absolute', left: INSET - 17, top: (BOX - 34) / 2, width: 34, height: 34, borderRadius: 17, backgroundColor: INK },
  mine: { position: 'absolute', top: (BOX - 26) / 2, width: 26, height: 26, borderRadius: 13, borderWidth: 4, borderColor: INK },
  ends: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  end: { flexShrink: 1, fontVariant: ['tabular-nums'] },
  lock: { minHeight: 52, borderRadius: 16, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18, paddingVertical: 10 },
})
