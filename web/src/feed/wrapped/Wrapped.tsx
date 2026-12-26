import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import IconChevronLeft from '@tabler/icons-react/dist/esm/icons/IconChevronLeft.mjs'
import IconChevronRight from '@tabler/icons-react/dist/esm/icons/IconChevronRight.mjs'
import IconConfetti from '@tabler/icons-react/dist/esm/icons/IconConfetti.mjs'
import IconExternalLink from '@tabler/icons-react/dist/esm/icons/IconExternalLink.mjs'
import IconX from '@tabler/icons-react/dist/esm/icons/IconX.mjs'
import { ApiError, AuthError } from '../../api'
import { TI } from '../../chat/ui'
import { pushError } from '../../toast'
import { acceptSuggestion, askWrap, declineSuggestion, getWrapped } from './api'
import { WRAP_CHIPS, clampSlide, rangeLabel, slideTone, suggestionStatus, weekBanner } from './model'
import type { Slide, Wrap, WrapAsk, WrapState, WrapSuggestion } from './model'
import './wrapped.css'

// Weekly Wrapped on the Feed page (docs/feed.md → Wrapped): the Sunday wrap's banner,
// the chips that ask for a wrap now, the one-line refusal when there is too little,
// and the full-screen slides. Nothing here spends a refresh.

export function useWrapped(onAuthError: () => void) {
  const [state, setState] = useState<WrapState | null>(null)
  const [deck, setDeck] = useState<Wrap | null>(null)
  const [refused, setRefused] = useState<string | null>(null)
  const [asking, setAsking] = useState<WrapAsk | null>(null)
  const auth = useRef(onAuthError)
  auth.current = onAuthError

  const load = useCallback(async () => {
    try { setState(await getWrapped()) } catch (e) { if (e instanceof AuthError) auth.current() }
  }, [])
  useEffect(() => { void load() }, [load])

  const ask = useCallback(async (part: WrapAsk) => {
    setAsking(part)
    setRefused(null)
    try {
      const answer = await askWrap(part)
      if ('refused' in answer) setRefused(answer.refused)
      else setDeck(answer.wrap)
    } catch (e: any) {
      if (e instanceof AuthError) auth.current()
      else pushError(e?.message || String(e))
    } finally {
      setAsking(null)
    }
  }, [])

  const openWeek = useCallback(() => { if (state?.week) setDeck(state.week) }, [state])
  const close = useCallback(() => { setDeck(null); void load() }, [load])
  return { state, deck, refused, asking, ask, openWeek, close, dismissRefusal: () => setRefused(null), setDeck }
}

export function WeekBanner({ state, onOpen }: { state: WrapState | null; onOpen: () => void }) {
  const line = weekBanner(state)
  if (!line || !state?.week) return null
  return (
    <button type="button" className="feed-wrap-banner" onClick={onOpen}>
      <span className="feed-wrap-banner-icon"><TI icon={IconConfetti} size={20} /></span>
      <span className="feed-wrap-banner-text"><b>{line}</b><span>{rangeLabel(state.week.range)}</span></span>
      <TI icon={IconChevronRight} size={16} />
    </button>
  )
}

export function WrapChips({ asking, refused, onAsk, onDismiss }: { asking: WrapAsk | null; refused: string | null; onAsk: (part: WrapAsk) => void; onDismiss: () => void }) {
  return (
    <>
      <div className="feed-chips feed-wrap-chips" role="list" aria-label="Wrapped (free)">
        {WRAP_CHIPS.map((c) => (
          <button key={c.ask} type="button" role="listitem" className={`feed-chip${c.ask === 'week' ? ' feed-wrap-chip' : ''}`} disabled={Boolean(asking)}
            title={`${c.label}: the last seven days, free`} onClick={() => onAsk(c.ask)}>
            {c.ask === 'week' && <TI icon={IconConfetti} size={13} />}{asking === c.ask ? 'Wrapping…' : c.label}
          </button>
        ))}
      </div>
      {refused && (
        <p className="feed-wrap-refused" role="status">
          <span>{refused}</span>
          <button type="button" className="feed-icon-btn" aria-label="Dismiss" onClick={onDismiss}><TI icon={IconX} size={14} /></button>
        </p>
      )}
    </>
  )
}

/** The full-screen slides: tap the right side or → for the next, left or ← for the last, Esc to close. */
export function Slides({ wrap, onClose, onChange, onAuthError }: { wrap: Wrap; onClose: () => void; onChange: (wrap: Wrap) => void; onAuthError: () => void }) {
  const [i, setI] = useState(0)
  const slides = wrap.slides
  const slide = slides[clampSlide(i, slides)]
  const next = useCallback(() => setI((n) => clampSlide(n + 1, slides)), [slides])
  const prev = useCallback(() => setI((n) => clampSlide(n - 1, slides)), [slides])
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose() }
      else if (e.key === 'ArrowRight') { e.preventDefault(); next() }
      // Space on a focused control is that control's (Close, Accept): only elsewhere does it turn the slide.
      else if (e.key === ' ' && !(e.target as Element | null)?.closest?.('button, a, input, textarea, select, [role="button"]')) { e.preventDefault(); next() }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); prev() }
    }
    document.addEventListener('keydown', key)
    closeRef.current?.focus()
    return () => document.removeEventListener('keydown', key)
  }, [onClose, next, prev])

  if (!slide) return null
  const tap = (e: React.MouseEvent) => {
    // A tap on something to read or act on (a suggestion, the card) never turns the slide.
    if ((e.target as Element).closest('button, a, .wrap-sugs, .wrap-card, .wrap-facts')) return
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    if (e.clientX - r.left < r.width / 3) prev(); else next()
  }

  return createPortal(
    <div className={`wrap-deck tone-${slideTone(slide.part)}`} role="dialog" aria-modal="true" aria-label={wrap.kind === 'week' ? 'Your week, wrapped' : 'Wrapped'} onClick={tap}>
      <div className="wrap-bars" aria-hidden>
        {slides.map((_, k) => <i key={k} className={k < i ? 'done' : k === i ? 'now' : ''} />)}
      </div>
      <button ref={closeRef} type="button" className="wrap-close" aria-label="Close" onClick={onClose}><TI icon={IconX} size={20} /></button>
      <div className="wrap-slide" key={i} aria-live="polite">
        <SlideBody slide={slide} wrap={wrap} onChange={onChange} onAuthError={onAuthError} />
      </div>
      <div className="wrap-nav">
        <button type="button" aria-label="Previous" disabled={i === 0} onClick={prev}><TI icon={IconChevronLeft} size={18} /></button>
        <span>{i + 1} / {slides.length}</span>
        <button type="button" aria-label="Next" disabled={i >= slides.length - 1} onClick={next}><TI icon={IconChevronRight} size={18} /></button>
      </div>
    </div>,
    document.body,
  )
}

function SlideBody({ slide, wrap, onChange, onAuthError }: { slide: Slide; wrap: Wrap; onChange: (wrap: Wrap) => void; onAuthError: () => void }) {
  return (
    <>
      <div className="wrap-kicker">{slide.kicker}</div>
      <div className="wrap-big">{slide.big}{slide.unit && <span className="wrap-unit">{slide.unit}</span>}</div>
      <p className="wrap-line">{slide.line}</p>
      {slide.facts && slide.facts.length > 0 && (
        <dl className="wrap-facts">
          {slide.facts.map((f) => <div key={f.label}><dt>{f.label}</dt><dd>{f.value}</dd></div>)}
        </dl>
      )}
      {slide.list && slide.list.length > 0 && <ul className="wrap-list">{slide.list.map((t, k) => <li key={k}>{t}</li>)}</ul>}
      {slide.card && (
        <div className="wrap-card">
          <b>{slide.card.title}</b>
          {slide.card.reason && <span>{slide.card.reason}</span>}
          {slide.card.url && <a href={slide.card.url} target="_blank" rel="noopener noreferrer"><TI icon={IconExternalLink} size={13} />{slide.card.source || 'Open'}</a>}
        </div>
      )}
      {slide.part === 'suggestions' && <Suggestions wrap={wrap} onChange={onChange} onAuthError={onAuthError} />}
    </>
  )
}

function Suggestions({ wrap, onChange, onAuthError }: { wrap: Wrap; onChange: (wrap: Wrap) => void; onAuthError: () => void }) {
  const [busy, setBusy] = useState<string | null>(null)
  const update = (id: string, patch: Partial<WrapSuggestion>) =>
    onChange({ ...wrap, suggestions: wrap.suggestions.map((s) => (s.id === id ? { ...s, ...patch } : s)) })
  const act = async (s: WrapSuggestion, yes: boolean) => {
    setBusy(s.id)
    try {
      if (yes) { await acceptSuggestion(s.id); update(s.id, { decision: 'accepted', applied: true }) }
      else { await declineSuggestion(s.id); update(s.id, { decision: 'declined' }) }
    } catch (e: any) {
      if (e instanceof AuthError) onAuthError()
      else pushError(e instanceof ApiError && e.code === 'APPROVAL_CODE_REQUIRED' ? 'Enter your approval code to accept.' : e?.message || String(e))
    } finally {
      setBusy(null)
    }
  }
  if (!wrap.suggestions.length) return <p className="wrap-line">Nothing stood out enough to suggest this week.</p>
  return (
    <ul className="wrap-sugs">
      {wrap.suggestions.map((s) => {
        const open = !s.applied && s.decision !== 'declined'
        return (
          <li key={s.id}>
            <b>{s.title}</b>
            <span>{s.body}</span>
            {s.evidence && <small>{s.evidence}</small>}
            <div className="wrap-sug-acts">
              <em>{suggestionStatus(s)}</em>
              {open && (
                <>
                  {s.decision !== 'accepted' && <button type="button" disabled={busy === s.id} onClick={() => void act(s, false)}>No thanks</button>}
                  <button type="button" className="yes" disabled={busy === s.id} onClick={() => void act(s, true)}>{s.decision === 'accepted' ? 'Do it now' : 'Accept'}</button>
                </>
              )}
            </div>
          </li>
        )
      })}
    </ul>
  )
}
