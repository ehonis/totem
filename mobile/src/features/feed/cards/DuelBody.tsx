import React, { useRef } from 'react'
import { StyleSheet, View, useWindowDimensions } from 'react-native'
import IconCheck from '@tabler/icons-react-native/dist/esm/icons/IconCheck.mjs'
import IconX from '@tabler/icons-react-native/dist/esm/icons/IconX.mjs'
import { lookOf } from '../../../lib/feed/deck'
import type { DuelData } from '../../../lib/feed/types'
import { T } from '../../../ui/Text'
import { Press } from '../../../ui/kit'
import { typeSize } from '../deckPlay'
import { CardScroll, INK, Say, growTo, ink, smaller, type CardScroller } from './deckParts'
import { Result, useAnswer, useFresh } from './gameParts'
import type { BodyProps } from './index'

const NAME = { xl: 27, l: 23, m: 20, s: 18 } as const

/** Two sides, one question: the card is split across the middle and he picks a half. */
export default function DuelBody({ card, head, active, onAnswer }: BodyProps) {
  const d = card.data as DuelData
  const { pending, failed, give } = useAnswer(card, onAnswer)
  const result = d.result
  const fresh = useFresh(Boolean(result))
  const scroller = useRef<CardScroller>(null)
  const { color } = lookOf(card.type)
  // Halves of one size, until the words are set so large that each needs its own.
  const { fontScale } = useWindowDimensions()
  return (
    <CardScroll ref={scroller} active={active}>
      {head()}
      <Say size={result ? 's' : smaller(typeSize(d.question || ''))}>{d.question}</Say>
      <View style={[st.halves, !result && { flexGrow: 1 }]}>
        {(d.options || []).map((o, i) => {
          const truth = result?.truth.choice === i
          const mine = result ? result.answer.choice === i : pending?.choice === i
          const dark = i === 1
          const fg = dark ? color : INK
          const size = o.label.length > 40 ? 18 : NAME[typeSize(o.label.length > 22 ? o.label.padEnd(130) : o.label)]
          const said = !result ? '' : truth && mine ? ', your answer, right' : truth ? ', the right answer' : mine ? ', your answer, wrong' : ''
          return (
            <Press
              key={i}
              disabled={Boolean(result) || Boolean(pending)}
              onPress={() => void give({ choice: i })}
              accessibilityRole="button"
              accessibilityLabel={[o.label, o.note, result?.values?.[i]].filter(Boolean).join(', ') + said}
              accessibilityState={{ disabled: Boolean(result) || Boolean(pending), busy: !result && mine }}
              pressedOpacity={0.75}
              disabledOpacity={1}
              style={[st.half, !result && st.open, !result && fontScale <= 1.3 && { flexBasis: 0 }, { opacity: result ? (truth ? 1 : 0.62) : pending && !mine ? 0.5 : 1, backgroundColor: dark ? INK : ink(0.13) }]}
            >
              <View style={{ flex: 1, gap: 3 }}>
                <T size={result ? Math.min(size, 20) : size} weight={700} color={fg} lineHeight={Math.round((result ? Math.min(size, 20) : size) * 1.2)} maxFontSizeMultiplier={growTo(size, 46)}>{o.label}</T>
                {o.note ? <T size={15} color={fg} lineHeight={20}>{o.note}</T> : null}
                {result?.values?.[i] ? <T size={17} weight={600} color={fg} style={{ fontVariant: ['tabular-nums'] }}>{result.values[i]}</T> : null}
              </View>
              {truth ? <IconCheck size={24} color={fg} strokeWidth={2.5} /> : result && mine ? <IconX size={24} color={fg} strokeWidth={2.5} /> : null}
            </Press>
          )
        })}
      </View>
      <Result card={card} fresh={fresh} failed={failed} onReveal={(y) => scroller.current?.reveal(y)} />
    </CardScroll>
  )
}

const st = StyleSheet.create({
  halves: { gap: 10, flexShrink: 0 },
  half: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 18, paddingVertical: 13, borderRadius: 18 },
  open: { flexGrow: 1, flexShrink: 0, minHeight: 96 },
})
