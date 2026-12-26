import { useState } from 'react'
import IconPhotoOff from '@tabler/icons-react/dist/esm/icons/IconPhotoOff.mjs'
import IconZoomOut from '@tabler/icons-react/dist/esm/icons/IconZoomOut.mjs'
import { TI } from '../../chat/ui'
import { spotPoints } from '../deck'
import type { SpotData } from '../types'
import type { BodyProps } from './index'
import { Options, Result, useAnswer, useCardKeys, useFresh, usePicture } from './gameParts'

/** How far out each card's picture was, so going past it and back never zooms it in again. */
const zoomed = new Map<string, number>()

/** Both of the picture's buttons go away once used: the card keeps the focus, where Space and the numbers are its own. */
const toCard = (e: React.MouseEvent) => e.currentTarget.closest<HTMLElement>('.feed-card')?.focus({ preventScroll: true })

/**
 * A picture that starts close in. Zooming out (Space) makes it easier and worth less;
 * answering shows it whole. Its description for a screen reader never names it.
 */
export default function SpotBody({ card, head, active, onAnswer, onNext }: BodyProps) {
  const d = card.data as SpotData
  const steps = d.zoom?.length ? d.zoom : [1]
  const [zoom, setZoom] = useState(() => Math.min(zoomed.get(card.id) ?? 0, steps.length - 1))
  const { pending, failed, give } = useAnswer(card, onAnswer)
  const fresh = useFresh(Boolean(d.result))
  const picture = usePicture(card, d.picture)
  const result = d.result
  const more = !result && zoom < steps.length - 1
  const worth = spotPoints(zoom, steps.length)
  const out = () => { if (more) { zoomed.set(card.id, zoom + 1); setZoom(zoom + 1) } }
  useCardKeys(active && more && !pending, (e) => { if (e.key !== ' ') return false; out(); return true })
  const focus = d.focus || { x: 0.5, y: 0.5 }
  return (
    <div className={`deck-side deck-front deck-game deck-spot${result ? ' played' : ''}`}>
      <div className="deck-window">
        {picture.url && !picture.failed && (
          <img
            src={picture.url} alt={d.picture?.alt || 'The picture to name'} onLoad={picture.onLoad} onError={picture.onError}
            className={picture.ready ? 'ready' : undefined}
            style={{ transform: `scale(${result ? 1 : steps[zoom]})`, transformOrigin: `${focus.x * 100}% ${focus.y * 100}%` }}
          />
        )}
        {picture.failed && (
          <div className="deck-nopicture">
            <TI icon={IconPhotoOff} size={28} />
            <p>This picture didn't load.</p>
            <button type="button" className="deck-turn" onClick={(e) => { toCard(e); picture.retry() }}>Try again</button>
          </div>
        )}
        {more && !picture.failed && (
          <button type="button" className="deck-zoom" disabled={Boolean(pending)} onClick={(e) => { toCard(e); out() }}><TI icon={IconZoomOut} size={17} />Zoom out</button>
        )}
      </div>
      <div className="deck-words">
        {head}
        <p className="deck-question">{d.question}{!result && <span> {worth} {worth === 1 ? 'point' : 'points'} from here</span>}</p>
        <Options card={card} options={d.options || []} active={active} pending={pending} onPick={(choice) => void give({ choice, zoom })} />
        <Result card={card} active={active} fresh={fresh} failed={failed} onNext={onNext} />
      </div>
    </div>
  )
}
