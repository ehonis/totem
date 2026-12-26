import type { QuizData } from '../types'
import type { BodyProps } from './index'
import { Options, Prompt, Result, useAnswer, useFresh, usePicture } from './gameParts'

/** A quiz: the sentence, three or four answers under it, 1–4 on the keyboard. */
export default function QuizBody({ card, head, active, onAnswer, onNext }: BodyProps) {
  const d = card.data as QuizData
  const { pending, failed, give } = useAnswer(card, onAnswer)
  const fresh = useFresh(Boolean(d.result))
  const picture = usePicture(card, d.picture)
  const options = d.options || []
  const showPicture = Boolean(d.picture) && !picture.failed
  return (
    <div className={`deck-side deck-front deck-game${showPicture ? ' pictured' : ''}${d.result ? ' played' : ''}`}>
      <div className="deck-words">
        {head}
        <div className="deck-ask">
          <Prompt card={card} />
          {d.prompt && !d.result && <p className="deck-question">{d.question}</p>}
        </div>
        <Options card={card} options={options} active={active} pending={pending} onPick={(choice) => void give({ choice })} wide={options.every((o) => o.length <= 6)} />
        <Result card={card} active={active} fresh={fresh} failed={failed} onNext={onNext} />
      </div>
      {showPicture && (
        <div className="deck-picture">
          {picture.url && <img src={picture.url} alt={d.picture?.alt || ''} onLoad={picture.onLoad} onError={picture.onError} className={picture.ready ? 'ready' : undefined} />}
        </div>
      )}
    </div>
  )
}
