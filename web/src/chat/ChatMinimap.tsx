// One mark per message he sent, down the left edge of the chat (minimap.ts): point at one
// to read it and how it was answered, click to go there, arrows and Enter from the keyboard.
// Only where the page has a gutter for it, and never on a touch screen. It holds its own
// state, so scrolling and streaming redraw the strip and nothing else.
import React, { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { ChatMessage } from './types'
import { MIN_ITEMS, SPACING, itemAt, markCount, markOf, minimapItems, minimapPreview, turnsInView } from './minimap'

const GUTTER = 60
// One pass over the log: a lookup per message took 27 ms a scroll frame at 150 turns.
const rowsOf = (el: HTMLElement) => new Map([...el.querySelectorAll<HTMLElement>('[data-land^="msg:"]')].map((row) => [row.dataset.land, row]))

export default React.memo(function ChatMinimap({ scroller, threadId, messages, onJump }: {
  scroller: RefObject<HTMLElement>
  threadId: string | null
  messages: ChatMessage[]
  /** The view is about to move to a message: the chat stops following its end. */
  onJump: () => void
}) {
  // A streamed word makes a new `messages`; the marks only follow who said what, and how many.
  const items = useMemo(() => minimapItems(messages), [messages])
  const ids = items.map((i) => i.id).join(' ')
  const [room, setRoom] = useState(false)
  const [view, setView] = useState<[number, number] | null>(null)
  const [at, setAt] = useState<number | null>(null)
  const [height, setHeight] = useState(0)
  const rail = useRef<HTMLButtonElement>(null)
  const shown = room && items.length >= MIN_ITEMS

  useEffect(() => {
    const el = scroller.current
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const list = ids ? ids.split(' ') : []
    let frame = 0
    const read = () => {
      frame = 0
      const box = el.getBoundingClientRect()
      const rows = rowsOf(el)
      const next = turnsInView(list.map((id) => { const r = rows.get(`msg:${id}`); return r ? r.getBoundingClientRect().top - box.top : null }), box.height)
      setView((was) => (was?.[0] === next?.[0] && was?.[1] === next?.[1] ? was : next))
    }
    const soon = () => { if (shown) frame ||= requestAnimationFrame(read) }
    const measure = () => {
      const log = el.querySelector('.vc-log')
      if (log) setRoom(log.getBoundingClientRect().left + 24 - el.getBoundingClientRect().left >= GUTTER)
      if (rail.current) setHeight(rail.current.clientHeight)
      soon()
    }
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    el.addEventListener('scroll', soon, { passive: true })
    measure()
    return () => { ro.disconnect(); el.removeEventListener('scroll', soon); cancelAnimationFrame(frame) }
  }, [scroller, threadId, ids, shown])

  if (!shown) return null
  const marks = markCount(items.length, height)
  const active = at !== null && at < items.length ? at : null
  const activeMark = active === null ? null : markOf(active, items.length, marks)
  const lit = view && [markOf(view[0], items.length, marks), markOf(view[1], items.length, marks)]
  const preview = active === null ? null : minimapPreview(items[active])
  const pointed = (e: React.MouseEvent) => {
    const r = e.currentTarget.getBoundingClientRect()
    return itemAt(items.length, r.top, r.height, e.clientY)
  }
  const go = (i: number) => {
    const el = scroller.current
    const row = el && rowsOf(el).get(`msg:${items[i].id}`)
    if (!el || !row) return
    onJump()
    el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - 24
  }
  const move = (to: number) => setAt(Math.max(0, Math.min(items.length - 1, to)))

  return (
    <div className="vc-map">
      <button
        ref={rail}
        type="button"
        className="vc-map-rail"
        style={{ height: `min(${(items.length - 1) * SPACING}px, max(4rem, 100% - 6rem))` }}
        aria-label={preview ? `Go to message ${active! + 1} of ${items.length}: ${preview.asked.slice(0, 120)}` : 'Messages in this chat'}
        onMouseMove={(e) => { if (!e.buttons) setAt(pointed(e)) }}
        onMouseLeave={() => setAt(null)}
        onMouseDown={(e) => e.preventDefault()}
        onFocus={() => setAt((i) => i ?? view?.[0] ?? 0)}
        onBlur={() => setAt(null)}
        onClick={(e) => go(e.detail === 0 ? active ?? view?.[0] ?? 0 : pointed(e))}
        onKeyDown={(e) => {
          const now = active ?? view?.[0] ?? 0
          if (e.key === 'ArrowDown') move(now + 1)
          else if (e.key === 'ArrowUp') move(now - 1)
          else if (e.key === 'Home') move(0)
          else if (e.key === 'End') move(items.length - 1)
          else if (e.key === 'Escape' && active !== null) setAt(null)
          else return
          e.preventDefault()
          e.stopPropagation()
        }}
      >
        {Array.from({ length: marks }, (_, i) => {
          const far = activeMark === null ? 3 : Math.min(3, Math.abs(i - activeMark))
          return <span key={i} aria-hidden className={`vc-map-mark near-${far}${lit && i >= lit[0] && i <= lit[1] ? ' in' : ''}`} style={{ top: `${marks < 2 ? 0 : (i / (marks - 1)) * 100}%` }} />
        })}
        {preview && (
          <span className="vc-map-card" style={{ top: `${(active! / (items.length - 1)) * 100}%` }}>
            <span className="vc-map-asked">{preview.asked}</span>
            {preview.answer && <span className="vc-map-answer">{preview.answer}</span>}
          </span>
        )}
      </button>
    </div>
  )
})
