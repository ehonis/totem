import React, { useCallback, useEffect, useRef } from 'react'
import { WHEEL_START, deckTakes, inertWhen, mayFocus, scrollsInside, wheelInside, wheelStep } from './stageInput'

/** How far either side of the card on the stage is kept drawn: the peeking one, and the one after it so it slides in already there. */
const AROUND = 2

/** The card on the stage takes the focus: Space and the numbers are then its own. */
export const focusCard = (root: ParentNode | null = document) =>
  root?.querySelector<HTMLElement>('.deck-slot[data-off="0"] :is([data-card-id], [data-deck-end])')?.focus({ preventScroll: true })

/**
 * The stage: one card in the middle and its neighbours peeking in at the sides. The
 * wheel, a sideways swipe, the arrow keys, or a click on a neighbour moves it. Only
 * the middle one can be reached or read; the others are pictures of what is next.
 */
export default function DeckStage({ index, count, paused, slotKey, renderSlot, onMove, children }: {
  index: number
  /** How many places the deck has, the end card included. */
  count: number
  /** Something is open over it: keys and the wheel stand down. */
  paused: boolean
  slotKey: (i: number) => string
  renderSlot: (i: number, active: boolean) => React.ReactNode
  /** To a place; the stage never asks for one outside the deck. */
  onMove: (i: number) => void
  children?: React.ReactNode
}) {
  const root = useRef<HTMLDivElement>(null)
  const move = useRef({ index, count, paused, onMove })
  move.current = { index, count, paused, onMove }
  const by = useCallback((d: number) => {
    const m = move.current
    const to = Math.min(m.count - 1, Math.max(0, m.index + d))
    if (to !== m.index) m.onMove(to)
  }, [])
  const to = useCallback((i: number) => { if (i !== move.current.index) move.current.onMove(i) }, [])
  const middle = () => root.current?.querySelector<HTMLElement>('.deck-slot[data-off="0"]') || null
  const inside = useRef(false)

  // Keys, on the window so that the card's own (on the document) come first.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const m = move.current
      if (m.paused || !deckTakes(e)) return
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        // A long card is read to its end before ↓ leaves it, and one held down stops there.
        const d = e.key === 'ArrowDown' ? 1 : -1
        const slot = middle()
        const inner = slot && [...slot.querySelectorAll('*')].find((el) => !el.closest('.deck-slot [inert]') && scrollsInside(el, el.parentElement!, d))
        if (!e.repeat) inside.current = false
        if (inner) { inside.current = true; inner.scrollBy({ top: d * 90 }) } else if (!inside.current) by(d)
      } else if (e.key === 'ArrowRight' || e.key === 'PageDown') by(1)
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') by(-1)
      else if (e.key === 'Home') to(0)
      else if (e.key === 'End') to(m.count - 1)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [by, to])

  // The wheel, not passive: a turn that moves the deck must not also move the page.
  useEffect(() => {
    const el = root.current
    if (!el) return
    let state = WHEEL_START
    const wheel = (e: WheelEvent) => {
      if (move.current.paused || e.ctrlKey) return
      const scale = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1
      const sideways = Math.abs(e.deltaX) > Math.abs(e.deltaY)
      const delta = (sideways ? e.deltaX : e.deltaY) * scale
      // A trackpad's last deltas round to nothing, and are still part of the flick.
      if (!delta) { state = { ...state, at: e.timeStamp }; return }
      if (!sideways && scrollsInside(e.target as Element, el, delta)) { state = wheelInside(delta, e.timeStamp); return }
      e.preventDefault()
      const next = wheelStep(state, delta, e.timeStamp)
      state = next.state
      if (next.step) by(next.step)
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [by])

  // The card that arrives takes the focus from the one that left (or from nothing), so
  // a screen reader reads it and Tab goes on from it. A button pressed elsewhere keeps its own.
  const last = useRef(index)
  useEffect(() => {
    if (last.current === index) return
    last.current = index
    if (mayFocus(root.current)) focusCard(root.current)
  }, [index])

  const touch = useRef<{ x: number; y: number } | null>(null)
  const from = Math.max(0, index - AROUND)
  const upTo = Math.min(count - 1, index + AROUND)
  return (
    <div
      ref={root} className="deck-stage"
      onTouchStart={(e) => { const t = e.touches[0]; touch.current = (e.target as Element).closest('input') ? null : { x: t.clientX, y: t.clientY } }}
      onTouchEnd={(e) => {
        const a = touch.current
        const t = e.changedTouches[0]
        touch.current = null
        if (a && Math.abs(t.clientX - a.x) > 60 && Math.abs(t.clientX - a.x) > 2 * Math.abs(t.clientY - a.y)) by(t.clientX < a.x ? 1 : -1)
      }}
    >
      {Array.from({ length: Math.max(0, upTo - from + 1) }, (_, k) => from + k).map((i) => (
        <div key={slotKey(i)} className="deck-slot" data-off={i - index} {...inertWhen(i !== index)}>
          {renderSlot(i, i === index)}
        </div>
      ))}
      {index > 0 && <div className="deck-peek prev" aria-hidden onClick={() => by(-1)} />}
      {index < count - 1 && <div className="deck-peek next" aria-hidden onClick={() => by(1)} />}
      {children}
    </div>
  )
}
