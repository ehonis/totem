import IconCheck from '@tabler/icons-react/dist/esm/icons/IconCheck.mjs'
import IconX from '@tabler/icons-react/dist/esm/icons/IconX.mjs'
import { TI } from '../../chat/ui'
import { typeSize } from '../stageInput'
import type { DuelData } from '../types'
import type { BodyProps } from './index'
import { Result, useAnswer, useCardKeys, useFresh } from './gameParts'

/** Two sides, one question: the card is split down the middle and he picks a half. */
export default function DuelBody({ card, head, active, onAnswer, onNext }: BodyProps) {
  const d = card.data as DuelData
  const { pending, failed, give } = useAnswer(card, onAnswer)
  const fresh = useFresh(Boolean(d.result))
  const options = d.options || []
  const result = d.result
  useCardKeys(active && !result, (e) => {
    const i = Number(e.key) - 1
    if (i !== 0 && i !== 1) return false
    void give({ choice: i })
    return true
  })
  return (
    <div className={`deck-side deck-front deck-game deck-duel${result ? ' played' : ''}`}>
      {head}
      <p className="deck-versus">{d.question}</p>
      <div className="deck-halves" role="group" aria-label="Answers">
        {options.map((o, i) => {
          const truth = result?.truth.choice === i
          const mine = result ? result.answer.choice === i : pending?.choice === i
          const state = !result ? (mine ? 'sent' : undefined) : truth ? 'right' : 'wrong'
          return (
            <button key={i} type="button" className="deck-half" data-state={state} disabled={Boolean(result) || Boolean(pending)} onClick={() => void give({ choice: i })}>
              <span className="deck-key" aria-hidden>{truth ? <TI icon={IconCheck} size={15} stroke={2.5} /> : result && mine ? <TI icon={IconX} size={15} stroke={2.5} /> : i + 1}</span>
              <span className="deck-half-text">
                <b data-size={typeSize(o.label)} data-long={o.label.length > 34 || undefined}>{o.label}</b>
                {o.note && <span>{o.note}</span>}
              </span>
              {result?.values?.[i] && <span className="deck-value">{result.values[i]}</span>}
              {result && (truth || mine) && <span className="sr-only">{truth && mine ? ', your answer, right' : truth ? ', the right answer' : ', your answer, wrong'}</span>}
            </button>
          )
        })}
      </div>
      <Result card={card} active={active} fresh={fresh} failed={failed} onNext={onNext} />
    </div>
  )
}
