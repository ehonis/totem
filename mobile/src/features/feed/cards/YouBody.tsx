import React from 'react'
import IconArrowRight from '@tabler/icons-react-native/dist/esm/icons/IconArrowRight.mjs'
import type { YouData } from '../../../lib/feed/types'
import { pageOf, typeSize } from '../deckPlay'
import { Big, CardBtn, CardScroll, Say, smaller } from './deckParts'
import { Spacer } from './gameParts'
import type { BodyProps } from './index'

/** A line counted from his own data: its number set large, the line under it, and the page it came from. */
export default function YouBody({ card, head, active, onPage }: BodyProps) {
  const d = card.data as YouData
  const text = d.text || card.title || ''
  const number = /\d[\d,.]*\d|\d/.exec(text)?.[0]
  const page = pageOf(d.page)
  return (
    <CardScroll active={active}>
      {head()}
      <Spacer />
      {number ? <Big size={96} accessibilityElementsHidden importantForAccessibility="no" aria-hidden>{number}</Big> : null}
      <Say size={smaller(typeSize(text))}>{text}</Say>
      <Spacer />
      {page ? <CardBtn label={`Open ${d.pageLabel || 'it'}`} icon={IconArrowRight} trailing onPress={() => onPage(page)} /> : null}
    </CardScroll>
  )
}
