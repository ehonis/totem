// What the four games share: the answers, the gap in a sentence, and how a played card
// ends. Nothing here ever knows the right answer before he has given one: it comes with
// `result` (the web's web/src/feed/cards/gameParts.tsx).
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { StyleSheet, Text, View, useWindowDimensions, type LayoutChangeEvent } from 'react-native'
import Animated, { FadeIn, FadeInDown } from 'react-native-reanimated'
import IconCheck from '@tabler/icons-react-native/dist/esm/icons/IconCheck.mjs'
import IconX from '@tabler/icons-react-native/dist/esm/icons/IconX.mjs'
import { AuthError } from '../../../lib/api'
import { gapParts, lookOf, resultLabel, truthLabel } from '../../../lib/feed/deck'
import type { FeedCard, GameAnswer, GameData } from '../../../lib/feed/types'
import { T } from '../../../ui/Text'
import { Press } from '../../../ui/kit'
import { impact, success, thud } from '../../../ui/haptics'
import { useCalm } from '../../habits/motion'
import { announce } from '../announce'
import { askedAloud, typeSize } from '../deckPlay'
import { INK, Say, SourceLine, ink, smaller } from './deckParts'

const NOT_COUNTED = "That didn't reach Totem, so it wasn't counted. Answer again."

/** One answer at a time, and only one: `pending` holds the pick while it is on its way. */
export function useAnswer(card: FeedCard, onAnswer: (card: FeedCard, answer: GameAnswer) => Promise<void>) {
  const [pending, setPending] = useState<GameAnswer | null>(null)
  const [failed, setFailed] = useState(false)
  const sending = useRef(false)
  const played = Boolean(card.data.result)
  const give = useCallback(async (answer: GameAnswer) => {
    if (sending.current || played) return
    sending.current = true
    thud()
    setPending(answer)
    setFailed(false)
    try {
      await onAnswer(card, answer)
    } catch (e) {
      if (!(e instanceof AuthError)) { setFailed(true); announce(NOT_COUNTED) }
    } finally {
      sending.current = false
      setPending(null)
    }
  }, [card, onAnswer, played])
  return { pending, failed, give }
}

/** Whether this card was answered while it stood here, not on an earlier visit. */
export function useFresh(played: boolean): boolean {
  const before = useRef(played)
  return played && !before.current
}

/** The sentence a question is about, with its gap drawn as a gap, filled in once he has answered. */
export function Prompt({ card, by = 0 }: { card: FeedCard; by?: number }) {
  const d = card.data as GameData
  const parts = gapParts(d.prompt)
  const text = d.prompt || d.question || card.title || ''
  const truth = parts.length > 1 ? truthLabel(card) : null
  return (
    <Say size={smaller(typeSize(text), by + (d.result ? 1 : 0))} accessibilityLabel={askedAloud(card)}>
      {parts.length > 1
        ? parts.map((part, i) => (
          <React.Fragment key={i}>
            {i > 0 ? (truth
              ? <Text style={{ color: lookOf(card.type).color, backgroundColor: INK }}>{`\u00a0${truth}\u00a0`}</Text>
              : <Text style={{ backgroundColor: ink(0.2) }}>{'\u00a0'.repeat(9)}</Text>) : null}
            {part}
          </React.Fragment>
        ))
        : text}
    </Say>
  )
}

/** The answers, each a full line, or two to a line when they are short. Played, only his and the right one stay, so there is room to read why. */
export function Options({ card, options, pending, pairs, onPick }: {
  card: FeedCard; options: string[]; pending: GameAnswer | null; onPick: (i: number) => void
  /** Two to a line though they are longer, to leave the picture its room. */
  pairs?: boolean
}) {
  const { result } = card.data as GameData
  const { fontScale } = useWindowDimensions()
  const short = options.every((o) => o.length <= 13)
  const half = short ? fontScale <= 1.6 : Boolean(pairs && !result && fontScale <= 1.3 && options.every((o) => o.length <= 34))
  return (
    <View style={st.opts}>
      {options.map((o, i) => {
        const truth = result?.truth.choice === i
        const mine = result ? result.answer.choice === i : pending?.choice === i
        if (result && !truth && !mine) return null
        const color = truth ? lookOf(card.type).color : INK
        const said = !result ? '' : truth && mine ? ', your answer, right' : truth ? ', the right answer' : ', your answer, wrong'
        return (
          <Press
            key={i}
            disabled={Boolean(result) || Boolean(pending)}
            onPress={() => onPick(i)}
            accessibilityRole="button"
            accessibilityLabel={`${o}${said}`}
            accessibilityState={{ disabled: Boolean(result) || Boolean(pending), busy: !result && mine }}
            pressedOpacity={0.7}
            disabledOpacity={1}
            style={[st.opt, half && st.half, { backgroundColor: truth ? INK : result ? 'transparent' : ink(mine ? 0.28 : 0.11) }, result && !truth ? st.wrong : null]}
          >
            <T size={short && !result ? 20 : 17} weight={600} color={color} style={{ flex: 1 }} maxFontSizeMultiplier={2.4}>{o}</T>
            {truth ? <IconCheck size={20} color={color} strokeWidth={2.5} /> : result ? <IconX size={20} color={INK} strokeWidth={2.5} /> : null}
          </Press>
        )
      })}
    </View>
  )
}

/**
 * How a played game ends: what he scored, why it is true in full, and the source.
 * Spoken as it lands, and brought into view when the card is longer than the screen.
 */
export function Result({ card, note, fresh, failed, onReveal }: { card: FeedCard; note?: string | null; fresh: boolean; failed: boolean; onReveal?: (y: number) => void }) {
  const calm = useCalm()
  const d = card.data as GameData
  const { result } = d
  const told = useRef(false)
  useEffect(() => {
    if (!result || !fresh || told.current) return
    told.current = true
    if (result.right) success()
    else impact()
    const truth = truthLabel(card)
    announce([resultLabel(result), truth && `The answer: ${truth}`, note, result.why].filter(Boolean).join('. '))
  }, [result, fresh, card, note])
  const shown = useRef(false)
  const onLayout = (e: LayoutChangeEvent) => {
    if (!fresh || shown.current) return
    shown.current = true
    onReveal?.(e.nativeEvent.layout.y)
  }
  if (failed && !result) return <T size={15} weight={600} color={INK} lineHeight={21}>{NOT_COUNTED}</T>
  if (!result) return null
  return (
    <Animated.View style={{ gap: 5 }} onLayout={onLayout} entering={!fresh ? undefined : calm ? FadeIn.duration(180) : FadeInDown.duration(320).delay(120)}>
      <T size={20} weight={700} color={INK} lineHeight={26}>{resultLabel(result)}</T>
      {note ? <T size={16} weight={600} color={INK} lineHeight={22}>{note}</T> : null}
      <T size={16} color={INK} lineHeight={23}>{result.why}</T>
      <SourceLine source={d.source} creditUrl={d.picture?.creditUrl} />
    </Animated.View>
  )
}

/** The question under its sentence. */
export const Question = ({ children }: { children: React.ReactNode }) => <T size={17} weight={600} color={INK} lineHeight={23}>{children}</T>

/** Pushes what follows to the card's foot, where his thumb is. */
export const Spacer = () => <View style={{ flexGrow: 1 }} />

const st = StyleSheet.create({
  opts: { flexDirection: 'row', flexWrap: 'wrap', gap: 9 },
  opt: { flexGrow: 1, flexBasis: '100%', flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 50, paddingHorizontal: 16, paddingVertical: 9, borderRadius: 15 },
  half: { flexBasis: '45%' },
  wrong: { borderWidth: 2, borderColor: ink(0.55), paddingHorizontal: 14, paddingVertical: 7 },
})
