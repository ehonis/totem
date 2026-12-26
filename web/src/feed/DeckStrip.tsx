import { useEffect, useRef } from 'react'
import IconCheck from '@tabler/icons-react/dist/esm/icons/IconCheck.mjs'
import IconChevronLeft from '@tabler/icons-react/dist/esm/icons/IconChevronLeft.mjs'
import IconChevronRight from '@tabler/icons-react/dist/esm/icons/IconChevronRight.mjs'
import IconFlag from '@tabler/icons-react/dist/esm/icons/IconFlag.mjs'
import IconHeartFilled from '@tabler/icons-react/dist/esm/icons/IconHeartFilled.mjs'
import IconTilde from '@tabler/icons-react/dist/esm/icons/IconTilde.mjs'
import IconX from '@tabler/icons-react/dist/esm/icons/IconX.mjs'
import { TI } from '../chat/ui'
import { lookOf } from './deck'
import { focusCard } from './DeckStage'
import { KIND_ICONS } from './kindIcons'
import { cardKind } from './model'
import { cardName, markOf } from './stageInput'
import type { FeedCard } from './types'

const MARKS = { right: IconCheck, close: IconTilde, wrong: IconX, kept: IconHeartFilled }

/**
 * The day's deck, small: a tile a card in its kind's colour, a tick or a cross on a
 * game he has played, and a gap where each round begins. One tab stop, on the tile of
 * the card on the stage; pressing one goes to its card.
 */
export default function DeckStrip({ cards, index, breaks, hint, onMove }: {
  cards: FeedCard[]; index: number; breaks: Map<number, string>; hint: string | null; onMove: (i: number) => void
}) {
  const list = useRef<HTMLDivElement>(null)
  const n = cards.length
  useEffect(() => {
    const el = list.current
    const tile = el?.children[index] as HTMLElement | undefined
    if (!el || !tile) return
    el.scrollLeft = tile.offsetLeft - (el.clientWidth - tile.offsetWidth) / 2
    if (el.contains(document.activeElement)) tile.focus({ preventScroll: true })
  }, [index, n])
  /** To a card, which takes the focus: Space there turns it over, and would only press this again here. */
  const open = (e: React.MouseEvent<HTMLElement>, i: number) => {
    e.currentTarget.blur()
    if (i === index) focusCard(); else onMove(i)
  }
  /** One step. With the keyboard the button keeps the focus, for the next step. */
  const step = (e: React.MouseEvent<HTMLElement>, by: number) => { if (e.detail) e.currentTarget.blur(); onMove(index + by) }
  return (
    <nav className="deck-strip" aria-label="Today's cards">
      <div className="deck-strip-row">
        <button type="button" className="deck-step" aria-label="Previous card" disabled={index <= 0} onClick={(e) => step(e, -1)}><TI icon={IconChevronLeft} size={18} /></button>
        <div className="deck-tiles" ref={list}>
          {cards.map((c, i) => {
            const mark = markOf(c)
            return (
              <button
                key={c.id} type="button" className={`deck-tile${breaks.has(i) ? ' round' : ''}`} style={{ '--kind': lookOf(c.type).color } as React.CSSProperties}
                aria-current={i === index ? 'true' : undefined} aria-label={cardName(c, i, n)} title={`${lookOf(c.type).label}${breaks.has(i) ? ` (${breaks.get(i)})` : ''}`}
                data-mark={mark || undefined} data-past={i < index || undefined} tabIndex={i === index ? 0 : -1} onClick={(e) => open(e, i)}
              >
                <TI icon={mark ? MARKS[mark] : KIND_ICONS[cardKind(c.type)]} size={16} stroke={mark ? 2.75 : 2} />
              </button>
            )
          })}
          <button type="button" className="deck-tile end" aria-current={index === n ? 'true' : undefined} aria-label="End of the deck" title="End of the deck" tabIndex={index === n ? 0 : -1} onClick={(e) => open(e, n)}>
            <TI icon={IconFlag} size={16} stroke={2} />
          </button>
        </div>
        <button type="button" className="deck-step" aria-label="Next card" disabled={index >= n} onClick={(e) => step(e, 1)}><TI icon={IconChevronRight} size={18} /></button>
      </div>
      <p className="deck-hint">{hint}</p>
    </nav>
  )
}
