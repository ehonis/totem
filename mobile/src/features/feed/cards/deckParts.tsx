// What the deck's cards share: the flat-coloured face, the words set large on it, and a
// scroller for a card whose words do not fit. Docs: docs/feed.md → The page on the iPhone.
import React, { createContext, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { Linking, Pressable, ScrollView, StyleSheet, View, useWindowDimensions, type StyleProp, type TextProps, type ViewStyle } from 'react-native'
import { Image } from 'expo-image'
import { authHeaders } from '../../../lib/api'
import { bridgeUrl } from '../../../lib/connection'
import { CARD_INK } from '../../../lib/feed/deck'
import type { DeckPicture, DeckSource, FeedCard } from '../../../lib/feed/types'
import { alpha } from '../../../theme'
import { T } from '../../../ui/Text'
import { Press } from '../../../ui/kit'
import { revealTo } from '../deckPlay'
import { SLOT_SIDE } from '../styles'

export const INK = CARD_INK
export const FACE_RADIUS = 24
/** Between a card's words and its edge. */
export const PAD = 20
export const ink = (a: number) => alpha(INK, a)

/** A fact's back: a little of its kind's colour in the ink. */
export const backOf = (color: string) =>
  `#${[1, 3, 5].map((i) => Math.round(parseInt(INK.slice(i, i + 2), 16) * 0.87 + parseInt(color.slice(i, i + 2), 16) * 0.13).toString(16).padStart(2, '0')).join('')}`

/** Holds the deck still while something on a card is being dragged (the guess's slider). */
const Hold = createContext<(on: boolean) => void>(() => {})
export const HoldDeck = Hold.Provider
export const useHoldDeck = () => useContext(Hold)

/**
 * What a tap and a long press anywhere on a card do. CardScroll takes them inside its
 * scroller: iOS lets no scroller start a drag under a view that has taken the touch.
 */
export interface CardTouches { onPress?: () => void; onLongPress?: () => void }
const Touches = createContext<CardTouches | null>(null)
export const CardTouch = Touches.Provider

export interface CardScroller { reveal: (y: number) => void }

/** The least of a picture worth drawing: under this it is a stripe, and the card is better off with only its words. */
const LEAST_PICTURE = 84
const SETTLE_MS = 120

/**
 * A card's face: its picture over its words. The picture takes at most `share` of the
 * card and gives up its room first, then goes, so the answers under a long question are
 * on screen without a scroll. What still does not fit scrolls; a card that fits
 * leaves every swipe to the deck, and one that does not is read to its end before the
 * next swipe leaves it (iOS gives a touch to one scroller and never hands over its
 * momentum). Never draw it, or any scroller, inside a touchable (scrollers.test.ts):
 * the card's own taps come through CardTouch and are taken around everything in it.
 */
export const CardScroll = React.forwardRef<CardScroller, {
  active: boolean; light?: boolean; style?: StyleProp<ViewStyle>; children: React.ReactNode
  /** `least`: the card is about its picture, which never gets smaller than this or goes away. `whole`: it keeps all of its share, and the words scroll. */
  picture?: React.ReactNode; share?: number; least?: number; whole?: boolean
}>(
  function CardScroll({ active, light, style, children, picture, share = 0.42, least, whole }, ref) {
    const { fontScale } = useWindowDimensions()
    const touches = useContext(Touches)
    const scroller = useRef<ScrollView>(null)
    const at = useRef(0)
    const size = useRef({ box: 0, all: 0 })
    const words = useRef(0)
    const [box, setBox] = useState(0)
    const [over, setOver] = useState(false)
    const [noRoom, setNoRoom] = useState(false)
    useEffect(() => setNoRoom(false), [share])
    const drawn = picture && !noRoom
    const floor = least ?? LEAST_PICTURE
    const tallest = Math.max(floor, box * share * (fontScale > 1.5 ? 0.6 : 1))
    const measure = (next: Partial<{ box: number; all: number }>) => {
      Object.assign(size.current, next)
      const spill = size.current.box > 0 ? size.current.all - size.current.box : 0
      setBox(size.current.box)
      setOver(spill > 1)
      if (drawn && least == null && spill > 1) setNoRoom(true)
    }
    // Once the card has settled: a picture gives up its room, or goes, as the result comes in.
    const settle = useRef<ReturnType<typeof setTimeout>>(undefined)
    useEffect(() => () => clearTimeout(settle.current), [])
    useImperativeHandle(ref, () => ({ reveal: (y) => {
      clearTimeout(settle.current)
      settle.current = setTimeout(() => {
        const to = revealTo({ at: at.current, box: size.current.box, y: words.current + y, text: fontScale, most: least == null ? undefined : words.current - least })
        if (to != null) scroller.current?.scrollTo({ y: to, animated: true })
      }, SETTLE_MS)
    } }), [least, fontScale])
    useEffect(() => { if (active && over) scroller.current?.flashScrollIndicators?.() }, [active, over])
    return (
      <ScrollView
        ref={scroller}
        style={{ flex: 1 }}
        contentContainerStyle={{ flexGrow: 1 }}
        scrollEnabled={over}
        bounces={false}
        overScrollMode="never"
        nestedScrollEnabled
        scrollsToTop={false}
        showsVerticalScrollIndicator={over}
        indicatorStyle={light ? 'white' : 'black'}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        scrollEventThrottle={32}
        onScroll={(e) => { at.current = e.nativeEvent.contentOffset.y }}
        onLayout={(e) => measure({ box: e.nativeEvent.layout.height })}
        onContentSizeChange={(_w, h) => measure({ all: h })}
      >
        <Pressable {...touches} delayLongPress={450} disabled={!touches} accessible={false} style={{ flexGrow: 1, flexShrink: 0 }}>
          {drawn ? (
            <View style={{ flexGrow: 1000, flexShrink: 0, flexBasis: whole ? tallest : floor, maxHeight: tallest, overflow: 'hidden' }}>{picture}</View>
          ) : null}
          <View style={[st.words, style]} onLayout={(e) => { words.current = e.nativeEvent.layout.y }}>{children}</View>
        </Pressable>
      </ScrollView>
    )
  },
)

const SAY = {
  xxl: { fontSize: 42, lineHeight: 46, letterSpacing: -1 },
  xl: { fontSize: 36, lineHeight: 40, letterSpacing: -0.8 },
  l: { fontSize: 30, lineHeight: 34, letterSpacing: -0.6 },
  m: { fontSize: 25, lineHeight: 30, letterSpacing: -0.45 },
  s: { fontSize: 21, lineHeight: 26, letterSpacing: -0.3 },
  xs: { fontSize: 18, lineHeight: 23, letterSpacing: -0.2 },
} as const
export type SaySize = keyof typeof SAY
const DOWN: Record<SaySize, SaySize> = { xxl: 'xl', xl: 'l', l: 'm', m: 's', s: 'xs', xs: 'xs' }
/** A size up, for words that have the whole card. */
export const larger = (size: SaySize): SaySize => (Object.keys(DOWN) as SaySize[]).find((k) => DOWN[k] === size && k !== size) ?? size
export const smaller = (size: SaySize, by = 1): SaySize => (by > 0 ? smaller(DOWN[size], by - 1) : size)

/** The largest a card's own big words grow with the phone's text size, in points: past this one word fills a line. */
const BIGGEST = 44
export const growTo = (size: number, most = BIGGEST) => Math.max(1, most / size)

/** The sentence a card is about, in large type. Everything smaller on a card grows with the phone's text size, freely. */
export function Say({ size, style, ...rest }: TextProps & { size: SaySize }) {
  return <T {...rest} color={INK} maxFontSizeMultiplier={growTo(SAY[size].fontSize)} style={[{ fontWeight: '700' }, SAY[size], style]} />
}

/** A digit's width in the big numbers' face, as a share of its size. */
const DIGIT = 0.76

/** A number as large as the card allows: a year, a count, a guess. */
export function Big({ size: most = 68, room = 1, longest, style, children, ...rest }: TextProps & {
  size?: number
  /** The share of the card's width it may fill. */
  room?: number
  /** The longest it will get, so a number that changes keeps one size. */
  longest?: string
}) {
  const { width } = useWindowDimensions()
  const size = Math.min(most, Math.floor((room * (width - 2 * (SLOT_SIDE + PAD))) / (DIGIT * Math.max(1, (longest ?? String(children)).length))))
  return <T {...rest} brand color={INK} maxFontSizeMultiplier={1.15} adjustsFontSizeToFit numberOfLines={1} style={[{ fontSize: size, lineHeight: Math.round(size * 1.12), letterSpacing: size * -0.045, fontVariant: ['tabular-nums'] }, style]}>{children}</T>
}

/** A card's own quiet button: Turn over, Try again, Open Chats. */
export function CardBtn({ label, icon: Icon, trailing, light, onPress, style, ...rest }: {
  label: string; icon?: React.ComponentType<any>; trailing?: boolean; light?: boolean; onPress: () => void; style?: StyleProp<ViewStyle>; accessibilityLabel?: string; disabled?: boolean
}) {
  const color = light ? '#f3f4f8' : INK
  const glyph = Icon ? <Icon size={18} color={color} strokeWidth={2} /> : null
  return (
    <Press {...rest} onPress={onPress} accessibilityRole="button" style={[st.btn, { backgroundColor: light ? alpha('#ffffff', 0.13) : ink(0.12) }, style]}>
      {trailing ? null : glyph}
      <T size={15} weight={600} color={color} style={{ flexShrink: 1 }}>{label}</T>
      {trailing ? glyph : null}
    </Press>
  )
}

/** A card's picture through the bridge, never the site's own address. Says when it cannot be drawn. */
export function CardPicture({ card, picture, tries = 0, style, onReady, onFailed }: {
  card: FeedCard; picture: DeckPicture; tries?: number; style?: StyleProp<any>; onReady?: () => void; onFailed: () => void
}) {
  // Kept from one draw to the next: a new source, even with the same address, is fetched again.
  const source = useMemo(() => ({ uri: bridgeUrl(`/api/feed/cards/${encodeURIComponent(card.id)}/picture${tries ? `?try=${tries}` : ''}`), headers: authHeaders() }), [card.id, tries])
  return (
    <Image
      source={source}
      style={[StyleSheet.absoluteFill, style]}
      contentFit="cover"
      transition={200}
      recyclingKey={`${card.id}-${tries}`}
      accessible
      accessibilityLabel={picture.alt}
      accessibilityIgnoresInvertColors
      onLoad={onReady}
      onError={onFailed}
    />
  )
}

/** Where a card's words come from, and its licence. Nothing while a game is open: the link would name the answer. */
export function SourceLine({ source, creditUrl, color = INK }: { source?: DeckSource; creditUrl?: string | null; color?: string }) {
  if (!source?.url) return null
  const link = (label: string, url: string) => (
    <Press onPress={() => void Linking.openURL(url)} accessibilityRole="link" hitSlop={10} style={{ paddingVertical: 4 }}>
      <T size={14} weight={600} color={color} style={{ textDecorationLine: 'underline' }}>{label}</T>
    </Press>
  )
  return (
    <View style={st.source}>
      {link(source.label, source.url)}
      {source.license ? <T size={14} color={color} style={{ opacity: 0.8 }}>{source.license}{source.adapted ? ', shortened' : ''}</T> : null}
      {creditUrl ? link('Picture credit', creditUrl) : null}
    </View>
  )
}

const st = StyleSheet.create({
  words: { flexGrow: 1, flexShrink: 0, padding: PAD, gap: 14 },
  btn: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 8, minHeight: 44, paddingHorizontal: 15, paddingVertical: 8, borderRadius: 14 },
  source: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, rowGap: 2 },
})
