import IconChevronRight from '@tabler/icons-react/dist/esm/icons/IconChevronRight.mjs'
import { TI } from '../../chat/ui'
import type { BodyProps } from './index'

/** A short read: its title and the 2–3 line summary, opening into the in-app reader. */
export default function ReadBody({ card, onRead }: BodyProps) {
  return (
    <button type="button" className="feed-read" onClick={() => onRead(card)} aria-label={`Read ${card.title || 'this'} here`}>
      {card.title && <span className="feed-title">{card.title}</span>}
      {card.summary && <span className="feed-sum">{card.summary}</span>}
      <span className="feed-read-cue">Read here<TI icon={IconChevronRight} size={13} /></span>
    </button>
  )
}
