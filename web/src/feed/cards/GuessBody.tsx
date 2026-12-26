import { useState } from 'react'
import { nudge, offBy, valueLabel } from '../deck'
import type { GuessData } from '../types'
import type { BodyProps } from './index'
import { Prompt, Result, useAnswer, useCardKeys, useFresh, usePicture } from './gameParts'

/**
 * A number to guess on a line. ↑ and ↓ move it without a mouse (faster while held,
 * ten at a time with Shift) and Enter locks it in; it starts with no guess, so
 * nothing is locked in by accident. Played, the line shows his mark and the real one.
 */
export default function GuessBody({ card, head, active, onAnswer, onNext }: BodyProps) {
  const d = card.data as GuessData
  const min = Number(d.min ?? 0)
  const max = Number(d.max ?? 100)
  const step = Number(d.step ?? 1) || 1
  const unit = d.unit || ''
  const middle = nudge(min, (max - min) / step / 2, min, max, step)
  const [value, setValue] = useState(middle)
  const [touched, setTouched] = useState(false)
  const { pending, failed, give } = useAnswer(card, onAnswer)
  const fresh = useFresh(Boolean(d.result))
  const result = d.result
  const picture = usePicture(card, d.picture)
  const showPicture = Boolean(d.picture) && !picture.failed
  const at = (v: number) => (max > min ? ((v - min) / (max - min)) * 100 : 0)
  const mine = result?.answer.value ?? value
  const truth = result?.truth.value
  const change = (v: number) => { setValue(v); setTouched(true) }
  const lock = () => { if (touched) void give({ value }) }

  useCardKeys(active && !result && !pending, (e) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const by = (e.shiftKey ? 10 : e.repeat ? 3 : 1) * (e.key === 'ArrowUp' ? 1 : -1)
      change(nudge(value, by, min, max, step))
      return true
    }
    if (e.key === 'Enter' && touched) { lock(); return true }
    return false
  })

  return (
    <div className={`deck-side deck-front deck-game deck-guess${result ? ' played' : ''}`}>
      <div className="deck-words">
        {head}
        <div className="deck-ask">
          <div className="deck-asked">
            <Prompt card={card} />
            {d.prompt && !result && <p className="deck-question">{d.question}</p>}
          </div>
          {showPicture && (
            <div className="deck-inset">
              {picture.url && <img src={picture.url} alt={d.picture?.alt || ''} onLoad={picture.onLoad} onError={picture.onError} className={picture.ready ? 'ready' : undefined} />}
            </div>
          )}
        </div>
        <div className="deck-line">
          <output className="deck-read" aria-hidden={!result && !touched}>{result && truth != null ? valueLabel(truth, unit) : touched ? valueLabel(value, unit) : '?'}</output>
          <div className="deck-track" style={{ '--at': `${at(mine)}%`, '--truth': `${at(truth ?? mine)}%` } as React.CSSProperties}>
            {result
              ? <><i className="deck-span" /><i className="deck-mark mine" /><i className="deck-mark truth" /></>
              : (
                <input
                  type="range" min={min} max={max} step={step} value={value} disabled={Boolean(pending)}
                  className={touched ? 'on' : undefined}
                  aria-label={d.question || 'Your guess'} aria-valuetext={touched ? valueLabel(value, unit) : `No guess yet, between ${valueLabel(min, unit)} and ${valueLabel(max, unit)}`}
                  onChange={(e) => change(Number(e.target.value))}
                  onPointerDown={() => setTouched(true)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); lock() } }}
                />
              )}
          </div>
          <div className="deck-ends" aria-hidden><span>{valueLabel(min, unit)}</span>{result && <span className="deck-mine">You said {valueLabel(mine, unit)}</span>}<span>{valueLabel(max, unit)}</span></div>
        </div>
        {!result && (
          <div className="deck-lock">
            <button type="button" className="deck-next" disabled={!touched || Boolean(pending)} onClick={lock}>{pending ? 'Locking in…' : 'Lock it in'}</button>
            {!touched && <span>Drag along the line, or press ↑ and ↓</span>}
          </div>
        )}
        <Result card={card} active={active} fresh={fresh} failed={failed} onNext={onNext} note={result && truth != null ? `You said ${valueLabel(mine, unit)}. ${offBy(mine, truth, unit)}.` : null} />
      </div>
    </div>
  )
}
