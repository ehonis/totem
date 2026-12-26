import React from 'react'
import { T } from '../../../ui/Text'
import { feedStyles as fs } from '../styles'
import type { BodyProps } from './index'

/** A post, drawn from its data: never the platform's own embed. */
export default function PostBody({ card }: BodyProps) {
  const text = card.data.text || card.summary || card.title || ''
  return (
    <>
      {card.title && card.data.text && card.title !== card.data.text ? <T style={fs.title}>{card.title}</T> : null}
      <T style={fs.post} selectable>{text}</T>
    </>
  )
}
