// The find bar over the open chat (⌘/Ctrl+F), like T3
// Code's: count, previous, next, close. While something is typed the chat's older pages
// load by themselves, so a match from the start of a long chat is found too.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { TI } from './ui'
import { IconChevronDown, IconChevronUp, IconX } from './icons'
import { findMatches, findQuery, nearestMatch, paintMatches, revealMatch, sameMatch, type FindMatch } from './threadFind'

interface Props {
  scroller: RefObject<HTMLElement>
  /** Bumped by each press of the shortcut: focus the box again and select what is in it. */
  focusId: number
  earlier?: 'more' | 'loading' | 'error'
  onLoadEarlier: () => void
  /** He went to a match: not one the messages brought by changing. */
  onMatch: () => void
  onClose: () => void
}

export default function ThreadFindBar({ scroller, focusId, earlier, onLoadEarlier, onMatch, onClose }: Props) {
  const box = useRef<HTMLInputElement>(null)
  const [text, setText] = useState('')
  const [state, setState] = useState({ total: 0, active: 0 })
  const matches = useRef<FindMatch[]>([])
  const active = useRef(-1)
  const query = findQuery(text)

  useEffect(() => { box.current?.focus(); box.current?.select() }, [focusId])
  useEffect(() => () => paintMatches([], -1), [])

  const go = useCallback((i: number, his = true) => {
    active.current = i
    paintMatches(matches.current, i)
    setState({ total: matches.current.length, active: i })
    const m = matches.current[i]
    if (!m || !scroller.current) return
    if (his) onMatch()
    revealMatch(scroller.current, m)
  }, [scroller, onMatch])

  // Matched again whenever the messages change (a reply streaming, an older page, steps opened),
  // staying on the match he is at. Painting changes no DOM, so this never triggers itself.
  useEffect(() => {
    const el = scroller.current
    if (!el) return undefined
    let first = true
    const run = () => {
      const was = first ? undefined : matches.current[active.current]
      const next = findMatches(el, query)
      matches.current = next
      const kept = was ? sameMatch(next, was) : -1
      if (kept >= 0) {
        active.current = kept
        paintMatches(next, kept)
        setState({ total: next.length, active: kept })
      } else go(nearestMatch(next, el.getBoundingClientRect().top), first)
      first = false
    }
    let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => { timer = undefined; run() }, query ? 120 : 0)
    const watch = new MutationObserver(() => { timer ??= setTimeout(() => { timer = undefined; run() }, 200) })
    if (query) watch.observe(el, { childList: true, characterData: true, subtree: true })
    return () => { clearTimeout(timer); watch.disconnect() }
  }, [query, go, scroller])

  // The rest of the chat, page by page, while there is something to look for.
  useEffect(() => { if (query && earlier === 'more') onLoadEarlier() }, [query, earlier, onLoadEarlier])

  const step = (by: 1 | -1) => {
    const n = matches.current.length
    if (n) go((active.current + by + n) % n)
  }
  const reading = !!query && (earlier === 'more' || earlier === 'loading')
  const count = !query ? '' : state.total ? `${state.active + 1}/${state.total}${reading ? '+' : ''}` : reading ? 'Searching…' : 'None'

  return (
    <div className="vc-find" role="search" aria-label="Find in this chat" onKeyDown={(e) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }}>
      <input
        ref={box}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
          e.preventDefault()
          step(e.shiftKey ? -1 : 1)
        }}
        placeholder="Find in this chat"
        aria-label="Find in this chat"
        maxLength={200}
        spellCheck={false}
        autoComplete="off"
      />
      <span className={`vc-find-count${query && !state.total && !reading ? ' none' : ''}`} role="status">{count}</span>
      {query && earlier === 'error' && <button type="button" className="vc-btn sm ghost" title="Older messages couldn’t be loaded, so they are not searched" onClick={onLoadEarlier}>Retry older</button>}
      <button type="button" className="vc-icon-btn" aria-label="Previous match" title="Previous (Shift+Enter)" disabled={!state.total} onClick={() => step(-1)}><TI icon={IconChevronUp} size={16} /></button>
      <button type="button" className="vc-icon-btn" aria-label="Next match" title="Next (Enter)" disabled={!state.total} onClick={() => step(1)}><TI icon={IconChevronDown} size={16} /></button>
      <button type="button" className="vc-icon-btn" aria-label="Close find" title="Close (Esc)" onClick={onClose}><TI icon={IconX} size={16} /></button>
    </div>
  )
}
