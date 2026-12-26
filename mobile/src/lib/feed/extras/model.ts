// The card extras' pure logic (docs/feed.md → Extras), one copy for the web and the
// iPhone app: mirrored byte for byte to mobile/src/lib/feed/extras/model.ts
// (mobile/src/features/feed/shared.test.ts checks it). None of these spends a refresh.
import type { CardExtras, FeedCard } from '../types'

export const EXPLAIN_LABEL = 'Explain like I’m busy'
export const COLLAPSE_LABEL = '3 key points'
export const SAVE_MEMORY_LABEL = 'Save to memory'
export const SAVE_TASK_LABEL = 'Save as task'
export const WILDCARD_LABEL = 'Wildcard'
export const WILDCARD_NOTE = 'Outside your usual'

export const NO_EXTRAS: CardExtras = { offers: { explain: false, collapse: false }, explain: null, points: null, saved: { memory: false, task: false } }

export const extrasOf = (card: Pick<FeedCard, 'extras'>): CardExtras => card.extras || NO_EXTRAS

/** The type a card is drawn as: a wildcard draws as the card it wraps. */
export function drawnType(card: Pick<FeedCard, 'type' | 'data'>): string {
  return card.type === 'wildcard' && typeof card.data?.inner === 'string' ? card.data.inner : card.type
}

/** Whether the explain row has anything to offer or show. */
export function showsExtras(x: CardExtras): boolean {
  return x.offers.explain || x.offers.collapse || Boolean(x.explain) || Boolean(x.points?.length)
}

/** The ⋯ menu's saves: each once, and only on a card made from an item (not a bundle of them). */
export function saveItems(card: Pick<FeedCard, 'type' | 'extras'>): { kind: 'memory' | 'task'; label: string; done: boolean }[] {
  if (card.type === 'roundup' || card.type === 'trending' || card.type === 'digest') return []
  const x = extrasOf(card)
  return [
    { kind: 'memory', label: x.saved.memory ? 'Saved to memory' : SAVE_MEMORY_LABEL, done: x.saved.memory },
    { kind: 'task', label: x.saved.task ? 'Saved as a task' : SAVE_TASK_LABEL, done: x.saved.task },
  ]
}

/** One line for an extra that failed, in the Feed's words. */
export function extraErrorText(code: string | undefined, message: string): string {
  switch (code) {
    case 'NO_CURATOR': return 'This needs a Claude account set up in Settings → Providers.'
    case 'EXTRA_FAILED': return 'Couldn’t get an answer just now. Try again.'
    case 'FEED_OFF': return 'The Feed is off.'
    case 'NO_MEMORY': return 'There is no notes repo to save to.'
    default: return message || 'Something went wrong.'
  }
}
