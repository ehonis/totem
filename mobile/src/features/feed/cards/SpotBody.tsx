import React, { useEffect, useRef, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated'
import IconPhotoOff from '@tabler/icons-react-native/dist/esm/icons/IconPhotoOff.mjs'
import IconZoomOut from '@tabler/icons-react-native/dist/esm/icons/IconZoomOut.mjs'
import { spotPoints } from '../../../lib/feed/deck'
import type { SpotData } from '../../../lib/feed/types'
import { T } from '../../../ui/Text'
import { Press } from '../../../ui/kit'
import { impact } from '../../../ui/haptics'
import { useCalm } from '../../habits/motion'
import { announce } from '../announce'
import { CardBtn, CardPicture, CardScroll, INK, ink, type CardScroller } from './deckParts'
import { Options, Question, Result, Spacer, useAnswer, useFresh } from './gameParts'
import type { BodyProps } from './index'

/** How far out each card's picture was, so going past it and back never zooms it in again. */
const zoomed = new Map<string, number>()

/**
 * A picture that starts close in. Zooming out makes it easier and worth less; answering
 * shows it whole. Its description for VoiceOver never names it.
 */
export default function SpotBody({ card, head, active, onAnswer }: BodyProps) {
  const d = card.data as SpotData
  const calm = useCalm()
  const steps = d.zoom?.length ? d.zoom : [1]
  const [zoom, setZoom] = useState(() => Math.min(zoomed.get(card.id) ?? 0, steps.length - 1))
  const [tries, setTries] = useState(0)
  const [failedPicture, setFailedPicture] = useState(false)
  const { pending, failed, give } = useAnswer(card, onAnswer)
  const result = d.result
  const fresh = useFresh(Boolean(result))
  const scroller = useRef<CardScroller>(null)
  const more = !result && zoom < steps.length - 1
  const worth = spotPoints(zoom, steps.length)
  const out = () => {
    if (!more) return
    impact()
    zoomed.set(card.id, zoom + 1)
    setZoom(zoom + 1)
    const now = spotPoints(zoom + 1, steps.length)
    announce(`Zoomed out. ${now} ${now === 1 ? 'point' : 'points'} from here`)
  }
  const scale = result ? 1 : steps[zoom]
  const at = useSharedValue(scale)
  useEffect(() => { at.value = calm ? scale : withTiming(scale, { duration: 520, easing: Easing.bezier(0.3, 0.8, 0.25, 1) }) }, [scale, calm, at])
  const zoomStyle = useAnimatedStyle(() => ({ transform: [{ scale: at.value }] }))
  const focus = d.focus || { x: 0.5, y: 0.5 }
  return (
    <CardScroll ref={scroller} active={active} share={result ? 0.38 : 0.44} least={140} whole={Boolean(result)} picture={(
      <View style={st.window}>
        {d.picture && !failedPicture ? (
          <Animated.View style={[StyleSheet.absoluteFill, { transformOrigin: `${focus.x * 100}% ${focus.y * 100}%` }, zoomStyle]}>
            <CardPicture card={card} picture={{ ...d.picture, alt: d.picture.alt || 'The picture to name' }} tries={tries} onFailed={() => setFailedPicture(true)} />
          </Animated.View>
        ) : (
          <View style={st.none}>
            <IconPhotoOff size={28} color={INK} strokeWidth={1.75} />
            <T size={16} weight={600} color={INK}>This picture didn't load.</T>
            <CardBtn label="Try again" style={{ alignSelf: 'center' }} onPress={() => { setTries(tries + 1); setFailedPicture(false) }} />
          </View>
        )}
        {more && d.picture && !failedPicture ? (
          <Press onPress={out} disabled={Boolean(pending)} accessibilityRole="button" style={st.out}>
            <IconZoomOut size={18} color="#f3f4f8" strokeWidth={2} />
            <T size={15} weight={600} color="#f3f4f8" maxFontSizeMultiplier={1.8}>Zoom out</T>
          </Press>
        ) : null}
      </View>
    )}>
      {head()}
      <View style={{ gap: 2 }}>
        <Question>{d.question}</Question>
        {result ? null : <T size={15} color={INK} lineHeight={21}>{worth} {worth === 1 ? 'point' : 'points'} from here</T>}
      </View>
      {result ? null : <Spacer />}
      <Options card={card} options={d.options || []} pending={pending} pairs onPick={(choice) => void give({ choice, zoom })} />
      <Result card={card} fresh={fresh} failed={failed} onReveal={(y) => scroller.current?.reveal(y)} />
    </CardScroll>
  )
}

const st = StyleSheet.create({
  window: { flex: 1, overflow: 'hidden', backgroundColor: ink(0.14) },
  none: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 16 },
  out: { position: 'absolute', right: 12, bottom: 12, flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 44, paddingHorizontal: 15, borderRadius: 14, backgroundColor: 'rgba(16,18,26,0.82)' },
})
