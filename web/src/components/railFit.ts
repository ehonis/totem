import { useLayoutEffect, useState, type RefObject } from 'react'

// How the rail makes room on a short window. What stands around its pages varies (a
// Windows or a Mac window, the title strip, "Show chats", one to three usage pills,
// an update waiting), so no fixed height can say when to fold: the rail measures.
// It gives things up in this order, and never cuts a page off without a word:
//   1. the usage pills fold into the tightest provider, "+N" for the rest;
//   2. pages move from the end of the rail into More, one at a time.
// More is always there (the UNDER_MORE pages live in it), so its own slot is always counted.

/** How many buttons of `slot` px, `gap` apart, stand in `room` px. */
export const slotsIn = (room: number, slot: number, gap: number) => Math.max(0, Math.floor((room + gap + 0.5) / (slot + gap)))

/**
 * What the rail shows: `open` is the slots there are with every pill out, `folded`
 * with the pills folded. `pages` stand on the rail beside More; the rest are in it.
 */
export function fitRail(count: number, open: number, folded: number): { fold: boolean; pages: number } {
  if (count + 1 <= open) return { fold: false, pages: count }
  return { fold: true, pages: Math.min(count, Math.max(0, folded - 1)) }
}

/**
 * Keeps the rail folded to fit: before the first paint, when its height or anything
 * around its pages changes, and when a page is added. Returns how many pages stand on
 * the rail. The pills' fold is `data-fold` on the nav, set here and never by React
 * (as chat/headerFold.ts does), so a re-render cannot wipe it.
 */
export function useRailFit(rail: RefObject<HTMLElement>, tabs: RefObject<HTMLElement>, count: number): number {
  const [pages, setPages] = useState(count)
  useLayoutEffect(() => {
    const nav = rail.current
    const list = tabs.current
    if (!nav || !list) return
    const run = () => {
      // The list takes all the height nothing else needs, so its own height is the room.
      const slots = (fold: string) => {
        if (nav.dataset.fold !== fold) nav.dataset.fold = fold
        const button = list.querySelector<HTMLElement>('.sh-rail-btn')
        return slotsIn(list.clientHeight, button?.offsetHeight || 44, parseFloat(getComputedStyle(list).rowGap) || 0)
      }
      // Not laid out (a hidden window, a test without layout): nothing to fold for.
      if (!nav.clientHeight) { nav.dataset.fold = ''; setPages(count); return }
      const open = slots('')
      const next = fitRail(count, open, count + 1 <= open ? open : slots('pills'))
      setPages(next.pages)
    }
    run()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(run) : null
    ro?.observe(nav)
    ro?.observe(list)
    // A pill arriving or leaving while they are folded changes no height, only the room there would be.
    const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver(run) : null
    const foot = nav.querySelector('.sh-rail-foot')
    if (foot) mo?.observe(foot, { childList: true, subtree: true })
    return () => { ro?.disconnect(); mo?.disconnect() }
  }, [rail, tabs, count])
  return Math.min(pages, count)
}
