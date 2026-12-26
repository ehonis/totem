// The card-type registry: every kind of card the Feed can show, one file each.
//
// A type says which item kinds it draws (an item's `kind` is set by the source
// that produced it), whether an item may become a card at all, and which fields
// the card carries in `data`. Anything not returned by `data()` is dropped, so a
// card's shape is exactly what its type says.
//
// Adding a type (docs/feed.md → Card types): a file here that calls
// `registerCardType`, imported from ./index.ts; its renderer in
// web/src/feed/cards/ and mobile/src/features/feed/cards/, registered in each
// one's index; the type name in CARD_TYPE_NAMES in web/src/feed/types.ts (and
// its byte copy in the app). A card of a type a client does not know is drawn
// as a plain post from its title, summary and link, never dropped.

export const MAX_READ_MINUTES = 5

export interface FeedItem {
  id: string
  sourceId: string
  externalId: string
  kind: string
  title: string
  summary: string | null
  url: string | null
  author: string | null
  topics: string[]
  minutes: number | null
  data: Record<string, any>
  publishedAt: number | null
  fetchedAt: number
}

/** What the Curator said about an item (feed/curator.ts). */
export interface CuratorNotes {
  reason?: string
  summary?: string
  minutes?: number
  worthFrom?: number
  topics?: string[]
}

export interface CardTypeDef {
  type: string
  label: string
  /** Item kinds a card of this type is made from, one item per card. */
  itemKinds: string[]
  /** False keeps the item out of every edition (a read over the length cap). */
  admit?: (item: FeedItem, notes?: CuratorNotes) => boolean
  /** The card's own fields. */
  data: (item: FeedItem, notes?: CuratorNotes) => Record<string, unknown>
  /** A type made of several items (the roundup): builds one card's data from them. */
  compose?: (items: FeedItem[]) => Record<string, unknown> | null
}

const TYPES = new Map<string, CardTypeDef>()

export function registerCardType(def: CardTypeDef) {
  if (!/^[a-z][a-z0-9-]{1,30}$/.test(def.type)) throw new Error(`bad card type name: ${def.type}`)
  if (TYPES.has(def.type)) throw new Error(`card type ${def.type} is registered twice`)
  TYPES.set(def.type, def)
  return def
}

export const cardType = (type: string) => TYPES.get(type) || null
export const cardTypes = () => [...TYPES.values()]

/** The type that draws an item of this kind, or null when none does. */
export function typeForItem(item: Pick<FeedItem, 'kind'>): CardTypeDef | null {
  for (const def of TYPES.values()) if (def.itemKinds.includes(item.kind)) return def
  return null
}

export const clip = (s: unknown, n: number) => {
  const text = String(s ?? '').replace(/\s+/g, ' ').trim()
  return text.length > n ? `${text.slice(0, n - 1).trimEnd()}…` : text
}

/** Only http(s) links reach a card. */
export function safeUrl(u: unknown): string | null {
  try {
    const url = new URL(String(u ?? ''))
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null
  } catch {
    return null
  }
}
