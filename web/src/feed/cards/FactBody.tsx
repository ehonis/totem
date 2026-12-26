import { useEffect, useRef, useState } from 'react'
import IconRotate from '@tabler/icons-react/dist/esm/icons/IconRotate.mjs'
import { TI } from '../../chat/ui'
import { dayText, yearsAgo } from '../deck'
import { inertWhen, typeSize } from '../stageInput'
import type { OnThisDayData } from '../types'
import type { BodyProps } from './index'
import { SourceLine, useCardKeys, usePicture } from './gameParts'

const NO_STORY = 'There is no more to this one than its first line. The source has the rest.'

/**
 * A fact, and "on this day" with its year set as large as the card allows: the
 * sentence and its picture on the front, its story and source on the back. Space, or
 * the corner button, turns it over. A picture that will not load leaves the words the
 * whole card.
 */
export default function FactBody({ card, head, active, dayKey, onTurned }: BodyProps) {
  const d = card.data as OnThisDayData
  const [turned, setTurned] = useState(false)
  const [said, setSaid] = useState('')
  const told = useRef(false)
  const picture = usePicture(card, d.picture)
  const turnBtn = useRef<HTMLButtonElement>(null)
  const backBtn = useRef<HTMLButtonElement>(null)
  const byHand = useRef(false)
  const year = card.type === 'onthisday' ? d.year ?? null : null
  const text = dayText(card.title || d.text, year)
  const ago = yearsAgo(year, dayKey)
  const showPicture = Boolean(d.picture) && !picture.failed

  const turn = (by: 'key' | 'button') => {
    byHand.current = by === 'button'
    if (!told.current) { told.current = true; onTurned(card) }
    setTurned(!turned)
    setSaid(turned ? text : d.story || NO_STORY)
  }
  // Turning over changes nothing a screen reader is standing on, so the side that shows is said once, then taken away.
  useEffect(() => {
    if (!said) return
    const t = window.setTimeout(() => setSaid(''), 1500)
    return () => window.clearTimeout(t)
  }, [said])
  useCardKeys(active, (e) => { if (e.key !== ' ') return false; turn('key'); return true })
  // The button he pressed is on the side that has just turned away.
  useEffect(() => { if (byHand.current) (turned ? backBtn : turnBtn).current?.focus({ preventScroll: true }) }, [turned])

  // A click anywhere on it turns it too, unless he is on a link or marking words.
  const click = (e: React.MouseEvent) => {
    if ((e.target as Element).closest('a, button') || (window.getSelection()?.toString() || '').trim()) return
    turn('key')
  }

  return (
    <>
      <div className={`deck-flip${turned ? ' turned' : ''}`} onClick={click}>
        <div className={`deck-side deck-front${showPicture ? ' pictured' : ''}${year != null ? ' dated' : ''}`} {...inertWhen(turned)}>
          <div className="deck-words">
            {head}
            {year != null && <p className="deck-year"><b>{year}</b>{ago && <span>{ago}</span>}</p>}
            <p className="deck-say" data-size={typeSize(text)}>{text}</p>
            <button ref={turnBtn} type="button" className="deck-turn" onClick={() => turn('button')}><TI icon={IconRotate} size={17} />Turn over</button>
          </div>
          {showPicture && (
            <div className="deck-picture">
              {picture.url && <img src={picture.url} alt={d.picture?.alt || ''} onLoad={picture.onLoad} onError={picture.onError} className={picture.ready ? 'ready' : undefined} />}
            </div>
          )}
        </div>
        <div className="deck-side deck-back" {...inertWhen(!turned)}>
          <div className="deck-words">
            {head}
            <p className="deck-story" data-long={(d.story || '').length > 420 || undefined}>{d.story || NO_STORY}</p>
            <SourceLine source={d.source} creditUrl={showPicture ? d.picture?.creditUrl : null} />
            <button ref={backBtn} type="button" className="deck-turn" onClick={() => turn('button')}><TI icon={IconRotate} size={17} />Turn back</button>
          </div>
        </div>
      </div>
      <p className="sr-only" role="status">{said}</p>
    </>
  )
}
