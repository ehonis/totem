// What the four games share: the numbered answers, the gap in a sentence, the line a
// played card ends on, and the keys that answer without a mouse. Nothing here ever
// knows the right answer before he has given one: it comes with `result`.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import IconArrowRight from '@tabler/icons-react/dist/esm/icons/IconArrowRight.mjs'
import IconCheck from '@tabler/icons-react/dist/esm/icons/IconCheck.mjs'
import IconX from '@tabler/icons-react/dist/esm/icons/IconX.mjs'
import { AuthError } from '../../api'
import { TI } from '../../chat/ui'
import { gapParts, resultLabel, truthLabel } from '../deck'
import { useBridgeImage } from '../taste/useBridgeImage'
import { deckTakes, mayFocus, smallerThan, typeSize } from '../stageInput'
import type { DeckPicture, DeckSource, FeedCard, GameAnswer, GameData } from '../types'

export const pictureUrl = (card: FeedCard) => `/api/feed/cards/${encodeURIComponent(card.id)}/picture`

/**
 * Keys for the card on the stage. It listens on the document, the stage on the
 * window, so a card that takes a key (preventDefault) keeps it from moving the deck.
 */
export function useCardKeys(active: boolean, onKey: (e: KeyboardEvent) => boolean) {
  const latest = useRef(onKey)
  latest.current = onKey
  useEffect(() => {
    if (!active) return
    const key = (e: KeyboardEvent) => { if (deckTakes(e) && latest.current(e)) e.preventDefault() }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [active])
}

/** One answer at a time, and only one: `pending` holds the pick while it is on its way. */
export function useAnswer(card: FeedCard, onAnswer: (card: FeedCard, answer: GameAnswer) => Promise<void>) {
  const [pending, setPending] = useState<GameAnswer | null>(null)
  const [failed, setFailed] = useState(false)
  const sending = useRef(false)
  const pressed = useRef<Element | null>(null)
  const played = Boolean(card.data.result)
  const give = useCallback(async (answer: GameAnswer) => {
    if (sending.current || played) return
    sending.current = true
    pressed.current = document.activeElement
    setPending(answer)
    setFailed(false)
    try { await onAnswer(card, answer) } catch (e) { if (!(e instanceof AuthError)) setFailed(true) } finally { sending.current = false; setPending(null) }
  }, [card, onAnswer, played])
  // The choice he pressed was disabled while it was on its way, which drops the focus: it goes back there to try again.
  useEffect(() => {
    const el = pressed.current
    if (failed && el instanceof HTMLElement && el.isConnected && mayFocus(el.closest('.feed-card'))) el.focus({ preventScroll: true })
  }, [failed])
  return { pending, failed, give }
}

/** Sets the question smaller until all of it stands above the answers, whatever the window's size. */
function useFits(ref: RefObject<HTMLElement>, size: string, played: boolean) {
  useLayoutEffect(() => {
    const el = ref.current
    const room = el?.closest<HTMLElement>('.deck-ask')
    if (!el || !room) return
    const fit = () => {
      el.dataset.size = size
      for (let s = smallerThan(size); s && room.scrollHeight > room.clientHeight + 1; s = smallerThan(s)) el.dataset.size = s
    }
    fit()
    if (typeof ResizeObserver === 'undefined') return
    const seen = new ResizeObserver(fit)
    seen.observe(room)
    return () => seen.disconnect()
  }, [ref, size, played])
}

/** The sentence a question is about, with its gap drawn as a gap, filled in once he has answered. */
export function Prompt({ card }: { card: FeedCard }) {
  const d = card.data as GameData
  const parts = gapParts(d.prompt)
  const text = d.prompt || d.question || card.title || ''
  const truth = parts.length > 1 ? truthLabel(card) : null
  const say = useRef<HTMLParagraphElement>(null)
  useFits(say, typeSize(text), Boolean(d.result))
  return (
    <p ref={say} className="deck-say" data-size={typeSize(text)}>
      {parts.length > 1
        ? parts.map((part, i) => (
          <span key={i}>
            {i > 0 && <span className={`deck-gap${truth ? ' filled' : ''}`}>{truth ? <b>{truth}</b> : <span className="sr-only">blank</span>}</span>}
            {part}
          </span>
        ))
        : text}
    </p>
  )
}

/** Up to four answers, each with the key that gives it. */
export function Options({ card, options, active, pending, onPick, wide }: {
  card: FeedCard; options: string[]; active: boolean; pending: GameAnswer | null; onPick: (i: number) => void; wide?: boolean
}) {
  const { result } = card.data as GameData
  useCardKeys(active && !result, (e) => {
    const i = Number(e.key) - 1
    if (!Number.isInteger(i) || i < 0 || i >= options.length) return false
    onPick(i)
    return true
  })
  return (
    <div className={`deck-opts n${options.length}${wide ? ' wide' : ''}`} role="group" aria-label="Answers">
      {options.map((o, i) => {
        const truth = result?.truth.choice === i
        const mine = result ? result.answer.choice === i : pending?.choice === i
        const state = !result ? (mine ? 'sent' : '') : truth ? 'right' : mine ? 'wrong' : 'rest'
        return (
          <button key={i} type="button" className="deck-opt" data-state={state || undefined} disabled={Boolean(result) || Boolean(pending)} onClick={() => onPick(i)}>
            <span className="deck-key" aria-hidden>{truth ? <TI icon={IconCheck} size={15} stroke={2.5} /> : state === 'wrong' ? <TI icon={IconX} size={15} stroke={2.5} /> : i + 1}</span>
            <span className="deck-opt-text">{o}</span>
            {result && (truth || mine) && <span className="sr-only">{truth && mine ? ', your answer, right' : truth ? ', the right answer' : ', your answer, wrong'}</span>}
          </button>
        )
      })}
    </div>
  )
}

/** Where a card's words come from, and its licence. Without a link while a game is open: it would name the answer. */
export function SourceLine({ source, creditUrl }: { source?: DeckSource; creditUrl?: string | null }) {
  if (!source?.url) return null
  return (
    <p className="deck-source">
      <a href={source.url} target="_blank" rel="noopener noreferrer">{source.label}</a>
      {source.license && <span>{source.license}{source.adapted ? ', shortened' : ''}</span>}
      {creditUrl && <a href={creditUrl} target="_blank" rel="noopener noreferrer">Picture credit</a>}
    </p>
  )
}

/**
 * How a played game ends: what he scored, why it is true, and Next, which stays in
 * view however long that is, and takes the focus when he has just answered so that
 * Enter goes on (unless he is typing elsewhere by then). Read out as it lands.
 */
export function Result({ card, note, active, fresh, failed, onNext }: {
  card: FeedCard; note?: string | null; active: boolean; fresh: boolean; failed: boolean; onNext: () => void
}) {
  const d = card.data as GameData
  const next = useRef<HTMLButtonElement>(null)
  const played = Boolean(d.result)
  const why = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!played || !fresh || !active) return
    if (mayFocus(next.current?.closest('.deck-slot'))) next.current?.focus({ preventScroll: true })
  }, [played, fresh, active])
  // On a short window the card is longer than its stage: bring what he is waiting to read up into it.
  useLayoutEffect(() => {
    const box = why.current?.closest<HTMLElement>('.deck-words, .deck-duel')
    if (played && fresh && box) box.scrollTop += why.current!.getBoundingClientRect().top - box.getBoundingClientRect().top - 12
  }, [played, fresh])
  return (
    <>
      <div ref={why} className="deck-why" role="status">
        {failed && !d.result && <p className="deck-failed">That didn't reach Totem, so it wasn't counted. Answer again.</p>}
        {d.result && (
          <>
            <strong>{resultLabel(d.result)}</strong>
            {note && <span className="deck-note">{note}</span>}
            <p>{d.result.why}</p>
          </>
        )}
      </div>
      {d.result && (
        <div className="deck-onward">
          <SourceLine source={d.source} creditUrl={d.picture?.creditUrl} />
          <button ref={next} type="button" className="deck-next" onClick={onNext}>Next<TI icon={IconArrowRight} size={17} stroke={2.25} /></button>
        </div>
      )}
    </>
  )
}

/** Whether this card was answered while it stood here, not on an earlier visit. */
export function useFresh(played: boolean): boolean {
  const before = useRef(played)
  return played && !before.current
}

/** A card's picture through the bridge: `ready` once drawn, `failed` when it cannot be, with a way to ask again. */
export function usePicture(card: FeedCard, picture: DeckPicture | null | undefined) {
  const [tries, setTries] = useState(0)
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const { url, failed } = useBridgeImage(picture ? `${pictureUrl(card)}${tries ? `?try=${tries}` : ''}` : null)
  return {
    url, ready: state === 'ready', failed: Boolean(picture) && (failed || state === 'failed'),
    onLoad: () => setState('ready'), onError: () => setState('failed'),
    retry: () => { setState('loading'); setTries((n) => n + 1) },
  }
}
