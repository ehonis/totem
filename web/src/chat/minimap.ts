// The strip of turns beside a chat (ChatMinimap.tsx), T3 Code's timeline minimap: one
// mark per message he sent, evenly spaced, the ones in view brighter.
import type { ChatMessage } from './types'
import { plainRefs } from './refs'

export interface MinimapItem { id: string; asked: string; answer: string }

export const MIN_ITEMS = 2
export const SPACING = 8
/** Marks closer than this run together, so past it neighbours share one. */
const MIN_SPACING = 5

/** Markdown down to a line of words: the preview shows a few lines of it. */
function words(markdown: string): string {
  return plainRefs(markdown.slice(0, 1500))
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function minimapItems(messages: ChatMessage[]): MinimapItem[] {
  const out: MinimapItem[] = []
  for (const m of messages) {
    if (m.role === 'user' && !m.wake) out.push({ id: m.id, asked: m.content, answer: '' })
    else if (m.role === 'assistant' && m.content.trim() && out.length) out[out.length - 1].answer = m.content
  }
  return out
}

/** An item's words, worked out only for the one being pointed at. */
export const minimapPreview = (it: MinimapItem) => ({ asked: words(it.asked) || 'Attachment', answer: words(it.answer) })

export const markCount = (items: number, height: number) =>
  height <= 0 ? items : Math.min(items, Math.max(2, Math.floor(height / MIN_SPACING) + 1))
export const markOf = (item: number, items: number, marks: number) =>
  marks >= items ? item : Math.round((item / (items - 1)) * (marks - 1))
export const itemAt = (items: number, top: number, height: number, y: number) =>
  items < 2 || height <= 0 ? 0 : Math.round(Math.max(0, Math.min(1, (y - top) / height)) * (items - 1))

/**
 * The turns in view, from each turn's top in the scroller (null when not drawn): a turn runs to
 * the next one, so a long reply keeps its mark lit. Null when none is.
 */
export function turnsInView(tops: (number | null)[], height: number): [number, number] | null {
  let first = -1
  let last = -1
  for (let i = 0; i < tops.length; i++) {
    const top = tops[i]
    const end = tops[i + 1] ?? Infinity
    if (top === null || top >= height || end <= 0) continue
    if (first < 0) first = i
    last = i
  }
  return first < 0 ? null : [first, last]
}
