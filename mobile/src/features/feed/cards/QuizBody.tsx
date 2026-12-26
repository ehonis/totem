import React, { useRef, useState } from 'react'
import type { QuizData } from '../../../lib/feed/types'
import { CardPicture, CardScroll, type CardScroller } from './deckParts'
import { Options, Prompt, Question, Result, Spacer, useAnswer, useFresh } from './gameParts'
import type { BodyProps } from './index'

/** A quiz: the sentence, and three or four answers under his thumb. */
export default function QuizBody({ card, head, active, onAnswer }: BodyProps) {
  const d = card.data as QuizData
  const { pending, failed, give } = useAnswer(card, onAnswer)
  const fresh = useFresh(Boolean(d.result))
  const scroller = useRef<CardScroller>(null)
  const [noPicture, setNoPicture] = useState(!d.picture)
  return (
    <CardScroll ref={scroller} active={active} share={d.result ? 0.26 : 0.3} picture={noPicture ? null : <CardPicture card={card} picture={d.picture!} onFailed={() => setNoPicture(true)} />}>
      {head()}
      <Prompt card={card} by={noPicture ? 0 : 1} />
      {d.prompt && !d.result ? <Question>{d.question}</Question> : null}
      {d.result ? null : <Spacer />}
      <Options card={card} options={d.options || []} pending={pending} onPick={(choice) => void give({ choice })} />
      <Result card={card} fresh={fresh} failed={failed} onReveal={(y) => scroller.current?.reveal(y)} />
    </CardScroll>
  )
}
