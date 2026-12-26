import React, { useEffect, useRef, useState } from 'react'
import { StyleSheet, View, type ViewProps } from 'react-native'
import Animated, { Easing, interpolate, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated'
import IconRotate from '@tabler/icons-react-native/dist/esm/icons/IconRotate.mjs'
import { dayText, lookOf, yearsAgo } from '../../../lib/feed/deck'
import type { OnThisDayData } from '../../../lib/feed/types'
import { T } from '../../../ui/Text'
import { impact } from '../../../ui/haptics'
import { useCalm } from '../../habits/motion'
import { announce } from '../announce'
import { typeSize } from '../deckPlay'
import { Big, CardBtn, CardPicture, CardScroll, CardTouch, FACE_RADIUS, INK, Say, SourceLine, backOf, larger, smaller } from './deckParts'
import { Spacer } from './gameParts'
import type { BodyProps } from './index'

const NO_STORY = 'There is no more to this one than its first line. The source has the rest.'
const BACK_INK = '#f3f4f8'

/** The side facing away: not drawn over, not tapped, not read out. */
const facing = (away: boolean): ViewProps => ({
  pointerEvents: away ? 'none' : 'auto', accessibilityElementsHidden: away, importantForAccessibility: away ? 'no-hide-descendants' : 'auto', 'aria-hidden': away || undefined,
})

/**
 * A fact, and "on this day" with its year set as large as the card allows: the sentence
 * and its picture on the front, its story and source on the back. A tap anywhere on it
 * turns it over. A picture that will not load leaves the words the whole card.
 */
export default function FactBody({ card, head, active, dayKey, onTurned, onMenu }: BodyProps) {
  const d = card.data as OnThisDayData
  const calm = useCalm()
  const [turned, setTurned] = useState(false)
  const [noPicture, setNoPicture] = useState(!d.picture)
  const told = useRef(false)
  const at = useSharedValue(0)
  const year = card.type === 'onthisday' ? d.year ?? null : null
  const text = dayText(card.title || d.text, year)
  const ago = yearsAgo(year, dayKey)
  const story = d.story || NO_STORY
  const { color } = lookOf(card.type)

  const turn = () => {
    impact()
    if (!told.current) { told.current = true; onTurned(card) }
    setTurned(!turned)
    announce(turned ? text : story)
  }
  useEffect(() => {
    at.value = withTiming(turned ? 1 : 0, calm ? { duration: 180 } : { duration: 460, easing: Easing.bezier(0.3, 0.8, 0.25, 1) })
  }, [turned, calm, at])
  const front = useAnimatedStyle(() => (calm
    ? { opacity: 1 - at.value, transform: [] }
    : { opacity: at.value < 0.5 ? 1 : 0, transform: [{ perspective: 1200 }, { rotateY: `${interpolate(at.value, [0, 1], [0, 180])}deg` }] }), [calm])
  const back = useAnimatedStyle(() => (calm
    ? { opacity: at.value, transform: [] }
    : { opacity: at.value < 0.5 ? 0 : 1, transform: [{ perspective: 1200 }, { rotateY: `${interpolate(at.value, [0, 1], [-180, 0])}deg` }] }), [calm])

  return (
    <CardTouch value={{ onPress: turn, onLongPress: onMenu }}>
      <Animated.View style={[StyleSheet.absoluteFill, st.side, { backgroundColor: color }, front]} {...facing(turned)}>
        <CardScroll active={active && !turned} picture={noPicture ? null : <CardPicture card={card} picture={d.picture!} onFailed={() => setNoPicture(true)} />}>
          {head()}
          {noPicture ? <Spacer /> : null}
          {year != null ? (
            <View style={{ gap: 2 }}>
              <Big size={noPicture ? 92 : 64}>{year}</Big>
              {ago ? <T size={16} weight={600} color={INK}>{ago}</T> : null}
            </View>
          ) : null}
          <Say size={noPicture && year == null ? larger(typeSize(text)) : smaller(typeSize(text))}>{text}</Say>
          <Spacer />
          <CardBtn label="Turn over" icon={IconRotate} onPress={turn} />
        </CardScroll>
      </Animated.View>
      <Animated.View style={[StyleSheet.absoluteFill, st.side, { backgroundColor: backOf(color) }, back]} {...facing(!turned)}>
        <CardScroll active={active && turned} light>
          {head(color)}
          <T size={story.length > 420 ? 18 : 20} color={BACK_INK} lineHeight={story.length > 420 ? 27 : 30}>{story}</T>
          <SourceLine source={d.source} creditUrl={noPicture ? null : d.picture?.creditUrl} color={color} />
          <Spacer />
          <CardBtn label="Turn back" icon={IconRotate} light onPress={turn} />
        </CardScroll>
      </Animated.View>
    </CardTouch>
  )
}

const st = StyleSheet.create({
  side: { borderRadius: FACE_RADIUS, overflow: 'hidden' },
})
