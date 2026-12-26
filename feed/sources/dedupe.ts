// Repeats across sources: the same take on X and YouTube (or a blog post and the
// video about it) is one card, not two. A new item whose story matches an item
// another source brought in the last few days is not stored as a second
// candidate; the first one gains an "also on" link instead.
//
// The match is judged on titles only (a post's first line, at most 140 characters),
// never a post's whole text: a long post shares three words with almost anything.
// And it is symmetric: at least three shared words, and 60% of the *longer* title's,
// so a short title does not match a long one that merely contains its words. The
// notifier's own story check has the last word on what is *not* the same story: a
// launch and its outage, a release and its delay, GPT-6.2 and GPT-6.3 (AGENTS.md →
// Every push goes through notifier.deliver). A false merge hides a card; a missed
// one only shows a repeat.
import { storyScore } from '../../notify/dedupe.ts'
import { storyWords } from '../../notify/feed.ts'
import { clip, safeUrl } from '../cards/registry.ts'

export const REPEAT_WINDOW_MS = 3 * 86_400_000
/** Only these kinds are merged; headlines, repos and newsletters have their own cards. */
export const MERGED_KINDS = new Set(['post', 'video', 'read'])
const MAX_ALSO_ON = 3

interface Comparable { id?: string; sourceId: string; kind: string; title: string; url?: string | null; data?: Record<string, any> | null }

/** The text a repeat is judged on: the title's first line, clipped. */
const storyText = (i: Comparable) => String(i.title || '').split('\n')[0].slice(0, 140)

/** Two titles about the same thing, by the strict symmetric rule above. */
export function sameTake(a: string, b: string) {
  const x = storyWords(a)
  const y = storyWords(b)
  if (Math.min(x.size, y.size) < 3) return false
  let shared = 0
  for (const w of x) if (y.has(w)) shared += 1
  if (!(shared >= 3 && shared / Math.max(x.size, y.size) >= 0.6)) return false
  return !storyScore({ title: a }, { title: b }).different && !storyScore({ title: b }, { title: a }).different
}

/** The item `raw` repeats, from another source, or null. `recent` should hold only items inside the window. */
export function findRepeat<T extends Comparable>(raw: Comparable, recent: T[]): T | null {
  if (!MERGED_KINDS.has(raw.kind)) return null
  const text = storyText(raw)
  for (const item of recent) {
    if (item.sourceId === raw.sourceId || !MERGED_KINDS.has(item.kind)) continue
    if (sameTake(text, storyText(item))) return item
  }
  return null
}

/** What the card says about the other place this was seen. */
export function platformOf(raw: Comparable): string {
  if (raw.kind === 'video') return 'YouTube'
  if (raw.kind === 'post') return clip(raw.data?.platform || 'X', 30)
  try { return new URL(String(raw.url)).hostname.replace(/^www\./, '') } catch { return 'the web' }
}

/** `data` with the repeat added to its `alsoOn` list (one per platform, at most three). */
export function withAlsoOn(data: Record<string, any>, raw: Comparable): Record<string, any> {
  const url = safeUrl(raw.url)
  if (!url) return data
  const list = Array.isArray(data.alsoOn) ? data.alsoOn.filter((a) => a && typeof a.url === 'string') : []
  const platform = platformOf(raw)
  if (list.some((a) => a.platform === platform || a.url === url) || list.length >= MAX_ALSO_ON) return data
  return { ...data, alsoOn: [...list, { platform, url }] }
}
