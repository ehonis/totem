// The cards pinned at a chat's top right (ChatView's `.vc-pins`: a project's card,
// chat/ProjectCard.tsx, and the chat's task, work/TaskCard.tsx), as marks on the chat
// that work.css reads.
import React, { useLayoutEffect } from 'react'

/**
 * What the cards pinned at the top right are doing, as `data-pins` on the chat (work.css):
 * `pcard` while a project's card is there, `open` while any card is unfolded. They were
 * `:has()` rules, which the browser re-checked as the chat's DOM changed; the cards
 * (ProjectCard, TaskCard) fold themselves, so their classes are read as they change.
 * `drawn`: false while the chat view is hidden (it draws nothing then), so marking starts
 * again on the new element when it shows.
 */
export function usePinMarks(vc: React.RefObject<HTMLDivElement>, drawn = true) {
  useLayoutEffect(() => (vc.current ? watchPinMarks(vc.current) : undefined), [vc, drawn])
}

/** Keeps `data-pins` on `el` (a `.vc`) in step with its pinned cards; returns the stop. */
export function watchPinMarks(el: HTMLElement): () => void {
  let watched: Element | null = null
  const cards = new MutationObserver(() => mark())
  const mark = () => {
    const pins = [...el.children].find((c) => c.classList.contains('vc-pins')) || null
    if (pins !== watched) {
      cards.disconnect()
      watched = pins
      if (pins) cards.observe(pins, { childList: true, attributes: true, attributeFilter: ['class'], subtree: true })
    }
    const list = pins ? [...pins.children] : []
    const marks = [
      list.some((c) => c.classList.contains('vc-pcard')) && 'pcard',
      list.some((c) => c.classList.contains('vc-pin') && !c.classList.contains('folded')) && 'open',
    ].filter(Boolean).join(' ')
    if ((el.getAttribute('data-pins') || '') !== marks) {
      if (marks) el.setAttribute('data-pins', marks)
      else el.removeAttribute('data-pins')
    }
  }
  const top = new MutationObserver(mark)
  top.observe(el, { childList: true })
  mark()
  return () => { top.disconnect(); cards.disconnect() }
}
