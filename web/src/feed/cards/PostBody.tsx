import { typeSize } from '../stageInput'
import type { BodyProps } from './index'

/** A post, drawn from its data: never the platform's own embed. */
export default function PostBody({ card }: BodyProps) {
  const text = card.data.text || card.summary || card.title || ''
  return (
    <>
      {card.title && card.data.text && card.title !== card.data.text && <div className="feed-title">{card.title}</div>}
      <p className="feed-post" data-size={typeSize(text)}>{text}</p>
    </>
  )
}
