import React, { memo, useEffect, useRef, useState } from 'react'
import IconHeart from '@tabler/icons-react/dist/esm/icons/IconHeart.mjs'
import IconHeartFilled from '@tabler/icons-react/dist/esm/icons/IconHeartFilled.mjs'
import IconThumbDown from '@tabler/icons-react/dist/esm/icons/IconThumbDown.mjs'
import IconThumbDownFilled from '@tabler/icons-react/dist/esm/icons/IconThumbDownFilled.mjs'
import IconExternalLink from '@tabler/icons-react/dist/esm/icons/IconExternalLink.mjs'
import IconSparkles from '@tabler/icons-react/dist/esm/icons/IconSparkles.mjs'
import IconDots from '@tabler/icons-react/dist/esm/icons/IconDots.mjs'
import IconMessageCircle from '@tabler/icons-react/dist/esm/icons/IconMessageCircle.mjs'
import { ApiError, AuthError } from '../api'
import { feedCardContext } from '../chat/about/context'
import { chatAboutAuthError, startChatAbout } from '../chat/about/start'
import { TI } from '../chat/ui'
import { pushError, pushSuccess } from '../toast'
import CardExtras from './extras/CardExtras'
import { saveCardAsTask, saveCardToMemory } from './extras/api'
import { drawnType, extraErrorText, saveItems } from './extras/model'
import { CHIP_OPTIONS, cardKind, openLabel, readTag, timeAgo } from './model'
import type { FeedCard as Card, CardExtras as Extras, GameAnswer, SignalKind } from './types'
import { bodyFor } from './cards'
import { isTasteType } from './taste/model'
import AlsoOn from './cards/AlsoOn'
import { answered, isDeckType, isFact, isGame, learnedLabel, lookOf } from './deck'
import { KIND_ICONS } from './kindIcons'

const LONG_PRESS_MS = 480
const DOUBLE_TAP_MS = 320

interface Props {
  card: Card
  now: number
  onSignal: (card: Card, kind: SignalKind) => void
  onRead: (card: Card) => void
  onOpened: (card: Card) => void
  onWatchedHalf: (card: Card) => void
  /** The card's extras changed (an answer, a save); docs/feed.md → Extras. */
  onExtras?: (card: Card, extras: Extras) => void
  /** The session ran out (an extra, a save, or Chat about this answered 401). */
  onAuthError?: () => void
  onTaste?: (card: Card, kind: 'verdict' | 'pick' | 'note' | 'region', value: unknown) => Promise<void> | void
  /** "Card 3 of 12, Quiz": how a screen reader names it. */
  label?: string
  /** On the stage now, not peeking beside it. */
  active?: boolean
  covered?: boolean
  dayKey?: string
  onAnswer?: (card: Card, answer: GameAnswer) => Promise<void>
  onTurned?: (card: Card) => void
  onNext?: () => void
  onPage?: (path: string) => void
}

const nothing = () => {}
const refuse = () => Promise.reject(new Error('not on a stage'))

/**
 * One card: its face (what it is, the type's body, the Curator's reason) and, under
 * it, the actions. A deck card's face is its kind's flat colour; a story's is the
 * page's own surface. Double-tap (double-click) likes, except on a fact, where a click
 * turns it over; long-press (right-click, or the ⋯ button) opens the chips, on a
 * read's body too. A thumbs-down only records: the card stays, as every card does
 * until tomorrow.
 */
function FeedCardView({
  card, now, onSignal, onRead, onOpened, onWatchedHalf, onExtras, onAuthError, onTaste,
  label, active = true, covered = false, dayKey = '', onAnswer = refuse, onTurned = nothing, onNext = nothing, onPage = nothing,
}: Props) {
  const [opened, setMenu] = useState(false)
  // The wheel can take a card away with its menu open.
  const menu = opened && active
  const [burst, setBurst] = useState(0)
  const press = useRef<{ timer: number; x: number; y: number } | null>(null)
  const lastTap = useRef(0)
  const root = useRef<HTMLElement>(null)
  const menuBtn = useRef<HTMLButtonElement>(null)
  const menuEl = useRef<HTMLDivElement>(null)
  const longPressed = useRef(false)
  const Body = bodyFor(card.type)
  // A wildcard is labelled in its body and otherwise drawn as the card it wraps.
  const kind = cardKind(drawnType(card))
  const deck = isDeckType(card.type)
  const fact = isFact(card.type)
  const look = lookOf(card.type)
  // A deck card carries its own source line; a question not answered yet has nothing to save.
  const open = deck ? null : openLabel(card)
  const saves = onExtras && card.type !== 'you' && (!isGame(card.type) || answered(card)) ? saveItems(card) : []
  // A taste card has its own actions (thumbs, a pick, a note, a tapped spot): no
  // like, chips, double-tap or long press, which would teach the ranking instead.
  const taste = isTasteType(card.type)

  useEffect(() => { if (!active) setMenu(false) }, [active])
  useEffect(() => {
    if (!menu) return
    const close = (e: Event) => { if (!(e.target as Element)?.closest?.(`[data-feed-menu="${card.id}"]`)) setMenu(false) }
    const items = () => [...(menuEl.current?.querySelectorAll<HTMLElement>('button:not(:disabled)') || [])]
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); setMenu(false); menuBtn.current?.focus({ preventScroll: true }) }
      const by = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
      if (!by) return
      e.preventDefault()
      const all = items()
      all[(all.indexOf(document.activeElement as HTMLElement) + by + all.length) % all.length]?.focus()
    }
    items()[0]?.focus({ preventScroll: true })
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('pointerdown', close, true); document.removeEventListener('keydown', esc) }
  }, [menu, card.id])

  // Saves are his alone: only these taps write a note or make a task, each once.
  const save = async (what: 'memory' | 'task') => {
    setMenu(false)
    try {
      const x = await (what === 'memory' ? saveCardToMemory(card.id) : saveCardAsTask(card.id))
      onExtras?.(card, x)
      pushSuccess(what === 'memory' ? 'Saved to memory' : 'Saved as a task')
    } catch (e: any) {
      if (e instanceof AuthError) onAuthError?.()
      else pushError(extraErrorText(e instanceof ApiError ? e.code : undefined, e?.message || String(e)))
    }
  }

  const chatAbout = () => {
    startChatAbout(feedCardContext(card)).catch((e: any) => {
      if (e instanceof AuthError) chatAboutAuthError()
      else pushError(e?.message || 'Could not start that chat')
    })
  }

  /** A click on one of the card's buttons leaves the keys with the card, so Space still turns it over; one pressed with the keyboard keeps them. */
  const handBack = (e: React.MouseEvent, or?: HTMLElement | null) => (e.detail ? root.current : or)?.focus({ preventScroll: true })

  const like = () => {
    setBurst((n) => n + 1)
    if (!card.liked) onSignal(card, 'like')
  }

  // A read's body is a button (it opens the reader), but it is the card's text, so a
  // long press or right-click there still opens the chips.
  const interactive = (t: EventTarget | null) => Boolean((t as Element)?.closest?.('button:not(.feed-read), a, iframe, input, [data-feed-menu]'))

  const onPointerDown = (e: React.PointerEvent) => {
    // A new touch ends the last long press, whatever it lands on: a phone may send
    // no click after the hold, and the chip tapped next must not be taken for it.
    longPressed.current = false
    if (taste || e.button !== 0 || interactive(e.target)) return
    const timer = window.setTimeout(() => { longPressed.current = true; setMenu(true); press.current = null }, LONG_PRESS_MS)
    press.current = { timer, x: e.clientX, y: e.clientY }
  }
  const cancelPress = () => { if (press.current) { window.clearTimeout(press.current.timer); press.current = null } }
  const onPointerMove = (e: React.PointerEvent) => {
    if (press.current && Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > 10) cancelPress()
  }
  const onPointerUp = (e: React.PointerEvent) => {
    cancelPress()
    if (taste || fact || longPressed.current || interactive(e.target)) return
    const t = Date.now()
    if (t - lastTap.current < DOUBLE_TAP_MS) { lastTap.current = 0; like() } else lastTap.current = t
  }

  const learned = deck ? learnedLabel(card.data.learnedOn, dayKey) : null
  const meta = kind === 'roundup' ? null
    : deck
    ? <><TI icon={KIND_ICONS[kind]} size={17} stroke={2} /><span className="feed-src">{look.label}</span>{learned && <span className="feed-learned">{learned}</span>}</>
    : taste
    ? <><TI icon={KIND_ICONS[kind]} size={15} /><span className="feed-src">Taste training</span><span>· {card.type === 'design' ? 'Design' : 'Writing'}</span></>
    : kind === 'trending' || kind === 'digest'
    ? <><TI icon={KIND_ICONS[kind]} size={15} /><span className="feed-src">{card.data.label || card.source?.label || 'News'}</span></>
    : kind === 'read'
      ? <><span className="feed-tag">{readTag(card.data)}</span><span>{card.data.site || card.source?.label}</span>{card.data.points ? <span>· {card.data.points} points</span> : null}</>
      : <>
          <span className="feed-av" aria-hidden>{(card.author || card.source?.label || '?').slice(0, 1).toUpperCase()}</span>
          <span className="feed-src">{card.author || card.data.channel || card.source?.label || 'Post'}</span>
          {card.data.platform && <span>· {card.data.platform}</span>}
          {card.publishedAt ? <span>· {timeAgo(card.publishedAt, now)}</span> : null}
        </>

  return (
    <article
      ref={root}
      className={`feed-card is-${kind}${deck ? ' is-deck' : ''}`}
      data-card-id={card.id}
      aria-label={label}
      tabIndex={-1}
      style={deck ? { '--kind': look.color } as React.CSSProperties : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={cancelPress}
      onContextMenu={(e) => { if (!taste && !interactive(e.target)) { e.preventDefault(); cancelPress(); setMenu(true) } }}
      // The click that ends a long press is not a tap: it does not open the reader.
      onClickCapture={(e) => { if (longPressed.current) { e.preventDefault(); e.stopPropagation(); longPressed.current = false } }}
    >
      <div className="feed-face">
        {meta && !deck && <div className="feed-meta">{meta}</div>}
        <div className="feed-body">
          <Body
            card={card} onRead={onRead} onOpened={onOpened} onWatchedHalf={onWatchedHalf} onTaste={onTaste}
            head={deck ? <div className="feed-meta">{meta}</div> : undefined} active={active} covered={covered} dayKey={dayKey} onAnswer={onAnswer} onTurned={onTurned} onNext={onNext} onPage={onPage}
          />
        </div>
        {!deck && (
          <>
            <AlsoOn card={card} onOpened={onOpened} />
            {onExtras && <CardExtras card={card} onExtras={onExtras} onAuthError={onAuthError} />}
            {card.reason && <div className="feed-why"><TI icon={IconSparkles} size={14} />{card.reason}</div>}
          </>
        )}
        {burst > 0 && <span key={burst} className="feed-burst" aria-hidden><TI icon={IconHeartFilled} size={72} /></span>}
      </div>
      {!taste && <div className="feed-acts" onClick={(e) => { if (!(e.target as Element).closest('[data-feed-menu]')) handBack(e) }}>
        <div className="feed-acts-l">
          <button type="button" className={card.liked ? 'on liked' : ''} aria-pressed={card.liked} aria-label={fact ? (card.liked ? 'Kept: take it off the shelf' : 'Keep this fact') : card.liked ? 'Unlike' : 'Like'}
            onClick={() => onSignal(card, card.liked ? 'unlike' : 'like')}>
            <TI icon={card.liked ? IconHeartFilled : IconHeart} size={17} />{fact ? (card.liked ? 'Kept' : 'Keep') : card.liked ? 'Liked' : 'Like'}
          </button>
          <button type="button" className={card.disliked ? 'on' : ''} aria-pressed={card.disliked} aria-label={card.disliked ? 'Take back thumbs down' : 'Not for me'}
            onClick={() => onSignal(card, card.disliked ? 'undislike' : 'dislike')}>
            <TI icon={card.disliked ? IconThumbDownFilled : IconThumbDown} size={17} />
          </button>
          <button ref={menuBtn} type="button" className={menu ? 'on' : ''} aria-haspopup="menu" aria-expanded={menu} aria-label="More: less of this, too long, already knew, save"
            data-feed-menu={card.id} onClick={() => setMenu(!menu)}>
            <TI icon={IconDots} size={17} />
          </button>
          <button type="button" className="feed-chat" aria-label="Chat about this card" title="Chat about this"
            onClick={chatAbout}>
            <TI icon={IconMessageCircle} size={17} />
          </button>
          {card.chips.length > 0 && <span className="feed-noted">Noted</span>}
        </div>
        {open && card.url && (
          <a className="feed-open" href={card.url} target="_blank" rel="noopener noreferrer" onClick={() => onOpened(card)}>
            <TI icon={IconExternalLink} size={14} /><span className="feed-open-label">{open}</span>
          </a>
        )}
      </div>}
      {menu && (
        <div ref={menuEl} className="feed-menu" role="menu" aria-label="This card" data-feed-menu={card.id}>
          {CHIP_OPTIONS.map((c) => (
            <button key={c.kind} type="button" role="menuitemcheckbox" aria-checked={card.chips.includes(c.kind)} className={card.chips.includes(c.kind) ? 'on' : ''}
              onClick={(e) => { if (!card.chips.includes(c.kind)) onSignal(card, c.kind); setMenu(false); handBack(e, menuBtn.current) }}>
              {c.label}
            </button>
          ))}
          {saves.length > 0 && <hr />}
          {saves.map((x) => (
            <button key={x.kind} type="button" role="menuitem" className={x.done ? 'on' : ''} disabled={x.done} onClick={() => void save(x.kind)}>
              {x.label}
            </button>
          ))}
        </div>
      )}
    </article>
  )
}

export default memo(FeedCardView)
