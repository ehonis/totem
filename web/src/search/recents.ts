/**
 * What Search opens on: the last searches and the last things opened from it.
 *
 * They are the owner's own words, so they are kept on this device alone: in its local
 * storage, capped, never in the address or a log. A recent search is sent only when he runs
 * it again; an opened item is looked up on Totem by its id or path (`lookUp`). Pure but for
 * the storage handed in; the iPhone app has the same file at mobile/src/lib/search/recents.ts.
 */

/** The part of a search hit needed to show it again and open it. */
export interface RecentItem {
  id: string
  kind: string
  title: string
  target: Record<string, any> | null
}
export interface Recents { searches: string[]; opened: RecentItem[] }

export const RECENTS_KEY = 'totem.search.recents'
export const MAX_RECENT = 8
const MAX_WORDS = 200

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

const tidy = (q: unknown) => String(q ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_WORDS)
const isItem = (x: any): x is RecentItem => !!x && typeof x.id === 'string' && !!x.id && typeof x.kind === 'string' && typeof x.title === 'string'
const keep = ({ id, kind, title, target }: RecentItem): RecentItem => ({ id, kind, title, target: target && typeof target === 'object' ? target : null })
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : [])

export function readRecents(store: Store): Recents {
  try {
    const saved = JSON.parse(store.getItem(RECENTS_KEY) || '{}')
    return {
      searches: list(saved?.searches).filter((q): q is string => typeof q === 'string' && !!tidy(q)).slice(0, MAX_RECENT),
      opened: list(saved?.opened).filter(isItem).map(keep).slice(0, MAX_RECENT),
    }
  } catch { return { searches: [], opened: [] } }
}

/** Saves and returns them. Refused storage (a private window, a full disk) keeps nothing. */
export function saveRecents(store: Store, next: Recents): Recents {
  try {
    if (next.searches.length || next.opened.length) store.setItem(RECENTS_KEY, JSON.stringify(next))
    else store.removeItem(RECENTS_KEY)
  } catch { /* not kept */ }
  return next
}

/** A search he finished (a result opened, or Enter): first, once, whatever its capitals. */
export function addSearch(r: Recents, query: string): Recents {
  const q = tidy(query)
  if (!q) return r
  return { ...r, searches: [q, ...r.searches.filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, MAX_RECENT) }
}

export function addOpened(r: Recents, item: RecentItem): Recents {
  if (!isItem(item)) return r
  return { ...r, opened: [keep(item), ...r.opened.filter((x) => x.id !== item.id)].slice(0, MAX_RECENT) }
}

export const dropSearch = (r: Recents, query: string): Recents => ({ ...r, searches: r.searches.filter((q) => q !== query) })

/** Swap an item for what it is now, where it is in the list; null takes it out. */
export function settleOpened(r: Recents, id: string, now: RecentItem | null): Recents {
  const seen = new Set<string>()
  const opened = r.opened.flatMap((x) => (x.id !== id ? [x] : now ? [keep(now)] : [])).filter((x) => !seen.has(x.id) && !!seen.add(x.id))
  return { ...r, opened }
}

/**
 * A note's hit is one section, by the line its heading was on, and an edit above it moves
 * that line. Where the section is in the note's text now, or the top of the note when its
 * heading was reworded or taken out. Ids and titles are the ones search/sources.ts gives.
 */
export function findSection(item: RecentItem, markdown: string): RecentItem {
  const path = String(item.target?.path)
  const name = path.replace(/\.md$/i, '').split('/').pop()!.replace(/[-_]+/g, ' ')
  const titled = (heading: string) => (heading && heading.toLowerCase() !== name.toLowerCase() ? `${name} › ${heading}` : name)
  const sections: { line: number; title: string }[] = []
  let fenced = false
  String(markdown ?? '').split('\n').forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced
    const m = !fenced && /^(#{1,6})\s+(.*)$/.exec(line)
    if (m) sections.push({ line: i + 1, title: titled(m[2].replace(/#+\s*$/, '').trim()) })
    // The text above a note's first heading goes by the note's own name.
    else if (!sections.length && line.trim()) sections.push({ line: 1, title: name })
  })
  const was = Number(item.target?.line) || 1
  // Two headings can say the same: the one nearest to where it was.
  const [same] = sections.filter((x) => x.title === item.title).sort((a, b) => Math.abs(a.line - was) - Math.abs(b.line - was))
  const { line, title } = same ?? sections[0] ?? { line: 1, title: name }
  return { ...item, id: `note:${path}#${line}`, title, target: { ...item.target, line } }
}

/**
 * What a recent item is now: itself, moved or renamed; null once it is gone (a 404,
 * or a path that is no note's). Anything else that goes wrong proves nothing, so it is left as it was.
 */
export async function lookUp(item: RecentItem, read: { doc: (id: string) => Promise<RecentItem>; note: (path: string) => Promise<{ markdown: string }> }): Promise<RecentItem | null> {
  try {
    if (item.kind === 'note' && typeof item.target?.path === 'string') return findSection(item, (await read.note(item.target.path)).markdown)
    const doc = await read.doc(item.id)
    // A list's hit also names the row that matched, which only a search knows.
    return { ...keep(doc), target: item.target?.item && doc.target ? { ...doc.target, item: item.target.item } : doc.target }
  } catch (e: any) {
    return e?.status === 404 || e?.status === 400 ? null : item
  }
}

/** A slow bridge must not hold up a click: after this the item is opened as it was saved. */
const LOOK_UP_MS = 1500

/**
 * What to open when he picks a recent item: what it is now, or null when it is gone, or when
 * by the time that is known he has left Search or picked something else (`wanted` says no).
 */
export async function pickRecent(item: RecentItem, look: Promise<RecentItem | null>, wanted: () => boolean): Promise<RecentItem | null> {
  const now = await Promise.race([look, new Promise<RecentItem>((done) => { setTimeout(() => done(item), LOOK_UP_MS) })])
  return wanted() ? now : null
}
