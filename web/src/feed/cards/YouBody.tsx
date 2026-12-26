import IconArrowRight from '@tabler/icons-react/dist/esm/icons/IconArrowRight.mjs'
import { TI } from '../../chat/ui'
import { typeSize } from '../stageInput'
import type { YouData } from '../types'
import type { BodyProps } from './index'

/** A line counted from his own data: its number set large, the line under it, and the page it came from. */
export default function YouBody({ card, head, onPage }: BodyProps) {
  const d = card.data as YouData
  const text = d.text || card.title || ''
  const number = /\d[\d,.]*\d|\d/.exec(text)?.[0]
  return (
    <div className="deck-side deck-front">
      <div className="deck-words">
        {head}
        {number && <p className="deck-count" aria-hidden>{number}</p>}
        <p className="deck-say" data-size={typeSize(text)}>{text}</p>
        {d.page?.startsWith('/') && !d.page.startsWith('//') && (
          <button type="button" className="deck-turn" onClick={() => onPage(d.page!)}>Open {d.pageLabel || 'it'}<TI icon={IconArrowRight} size={17} /></button>
        )}
      </div>
    </div>
  )
}
