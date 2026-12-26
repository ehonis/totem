// Find in the open chat (ThreadFindBar.tsx), as T3 Code's thread find does it: the text
// the chat shows is matched, a phrase can cross bold, links and code but not two
// paragraphs, and matches are painted with the CSS Custom Highlight API, so nothing in
// the messages' own DOM changes (the streaming renderer and his selection keep it).

export interface FindMatch {
  /** The message it is in (`data-land`), and which match of that message it is. */
  row: string
  occurrence: number
  range: Range
}

/** What is not the conversation: buttons under a message, a code block's bar, marks for screen readers. */
const SKIP = '.vc-actions, .vc-history, .md-code-head, .md-table-bar, .sr-only, svg, [data-find-ignore]'
const BLOCK = 'p, li, pre, td, th, h1, h2, h3, h4, h5, h6, blockquote, dt, dd, summary, button, div'

/** One character for one character, so an offset in the folded text is an offset in the node. */
function fold(text: string): string {
  let out = ''
  for (const ch of text) {
    const low = /\s/.test(ch) ? ' ' : ch.toLowerCase()
    out += low.length === ch.length ? low : ch
  }
  return out
}

export const findQuery = (text: string) => fold(text.replace(/\s+/g, ' ').trim())

/** Every match of `query` (from findQuery) under `root`, in reading order. */
export function findMatches(root: Element, query: string): FindMatch[] {
  if (!query) return []
  // A space in the query is any run of them on the page: they draw as one.
  const wanted = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, ' +'), 'g')
  const out: FindMatch[] = []
  for (const row of root.querySelectorAll<HTMLElement>('[data-land^="msg:"]')) {
    const id = row.dataset.land!
    let occurrence = 0
    let block: Element | null = null
    let text = ''
    let nodes: { node: Text; start: number }[] = []
    const flush = () => {
      for (const hit of text.matchAll(wanted)) {
        const range = document.createRange()
        const place = (offset: number, end: boolean) => {
          let i = nodes.length - 1
          while (i > 0 && (end ? nodes[i].start >= offset : nodes[i].start > offset)) i--
          return [nodes[i].node, offset - nodes[i].start] as const
        }
        range.setStart(...place(hit.index!, false))
        range.setEnd(...place(hit.index! + hit[0].length, true))
        out.push({ row: id, occurrence: occurrence++, range })
      }
      text = ''
      nodes = []
    }
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n instanceof Element
        ? (n.matches(SKIP) ? NodeFilter.FILTER_REJECT : n.tagName === 'BR' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP)
        : NodeFilter.FILTER_ACCEPT),
    })
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n instanceof Element) { flush(); continue }
      const own = n.parentElement!.closest(BLOCK)
      if (own !== block) { flush(); block = own }
      nodes.push({ node: n as Text, start: text.length })
      text += fold(n.nodeValue || '')
    }
    flush()
  }
  return out
}

/** The match to go to first: the first one from the top of the view down, else the last above it. */
export function nearestMatch(matches: FindMatch[], viewTop: number): number {
  const at = matches.findIndex((m) => m.range.getBoundingClientRect().bottom >= viewTop)
  return at < 0 ? matches.length - 1 : at
}

/** Where a match already gone to is now, after the chat grew above or below it. */
export const sameMatch = (matches: FindMatch[], was: { row: string; occurrence: number }) =>
  matches.findIndex((m) => m.row === was.row && m.occurrence === was.occurrence)

type Registry = { set(name: string, h: unknown): void; delete(name: string): void }
const registry = () => (typeof CSS === 'undefined' ? undefined : (CSS as unknown as { highlights?: Registry }).highlights)
const HighlightCtor = () => (globalThis as unknown as { Highlight?: new (...r: Range[]) => { priority: number } }).Highlight

/** Paint the matches, the current one stronger. Without the API the view still goes to each. */
export function paintMatches(matches: FindMatch[], active: number) {
  const all = registry()
  const Ctor = HighlightCtor()
  if (!all || !Ctor) return
  if (!matches.length) { all.delete('totem-find'); all.delete('totem-find-active'); return }
  const rest = new Ctor()
  for (const [i, m] of matches.entries()) if (i !== active) (rest as unknown as Set<Range>).add(m.range)
  all.set('totem-find', rest)
  if (matches[active]) {
    const one = new Ctor(matches[active].range)
    one.priority = 1
    all.set('totem-find-active', one)
  } else all.delete('totem-find-active')
}

/** Bring a match into view, a third of the way down, unless it is comfortably in view already. */
export function revealMatch(scroller: HTMLElement, match: FindMatch) {
  const view = scroller.getBoundingClientRect()
  let box = match.range.getBoundingClientRect()
  // Inside something that scrolls on its own: a wide code block, a long tool result.
  for (let el = match.range.startContainer.parentElement; el && el !== scroller; el = el.parentElement) {
    const own = el.getBoundingClientRect()
    // Not a title cut off with an ellipsis: nothing would scroll it back.
    if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'hidden' && (box.left < own.left || box.right > own.right)) el.scrollLeft += box.left - own.left - 40
    if (el.scrollHeight > el.clientHeight + 1 && (box.top < own.top || box.bottom > own.bottom)) el.scrollTop += box.top - own.top - own.height / 3
    box = match.range.getBoundingClientRect()
  }
  if (box.top < view.top + 56 || box.bottom > view.bottom - 56) scroller.scrollTop += box.top - view.top - view.height / 3
}
