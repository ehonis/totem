// What the Feed reads: the public sources notify/feed.ts already watches, minus the
// npm release checks (an update proposal is an action, so releases stay pushes).
// The definitions, the Atom/RSS parser and the Google News helpers are notify's
// own; this file only reads them into Feed items. Nothing here changes what those
// sources push (docs/feed.md → Sources).
import { DEFAULT_SOURCES, googleNewsUrl, parseFeed, stripOutletSuffix } from '../notify/feed.ts'
import { youtubeId } from './cards/video.ts'
import { safeUrl } from './cards/registry.ts'
import type { FeedItem } from './cards/registry.ts'

export interface FeedSource {
  id: string
  label: string
  /** `custom`: one of the Feed's own sources (feed/sources/), which reads itself with `read`. */
  kind: 'rss' | 'hn' | 'custom'
  /** The item kind this source's entries become (a card type's `itemKinds`, or a bundled kind). */
  itemKind: 'read' | 'video' | 'headline' | 'post' | 'repo' | 'newsletter'
  topics: string[]
  author?: string
  salience: number
  maxAgeDays: number
  /**
   * A bundled source: its items are gathered into one card per edition, a roundup
   * unless `type` names another composed card type. `minLines` is the least that
   * makes a card (2 for a roundup); `oncePerDay` keeps it to one card a Feed day.
   */
  /** A bundled card: its composer (`type`, default roundup), lines, fewest lines worth a card, once a Feed day, and an order other than newest first. */
  roundup?: { label: string; lines: number; type?: string; minLines?: number; oncePerDay?: boolean; order?: (a: any, b: any) => number }
  topic?: { icon: string; discovery: boolean }
  /** Whether a roundup line names its outlet (notify's `credit`: on for world news, where three outlets carry one event; off for good news, where the outlet's name would eat the line). */
  credit: boolean
  raw: any
  /** A custom source's own read. */
  read?: () => Promise<Omit<FeedItem, 'id' | 'fetchedAt'>[]>
  /** How often it is read (default every 30 minutes). */
  everyMs?: number
  /** Read on the job tick only (`ingestTick`), never while a page waits on a build. */
  tick?: boolean
  /** Called with one of its cards the first time the owner is shown it (the digest archives its newsletters). */
  afterShown?: (cards: { type: string; data: Record<string, any> }[]) => Promise<unknown>
}

const TOPICS: Record<string, string[]> = {
  theo: ['dev', 'ai'],
  'ai-models': ['ai'],
  world: ['world'],
  good: ['good news'],
  'hn-big': ['tech'],
}

/** notify/feed.ts's sources as the Feed reads them. */
export const FEED_SOURCES: FeedSource[] = DEFAULT_SOURCES
  .filter((s: any) => s.kind === 'rss' || s.kind === 'hn')
  .map((s: any) => ({
    id: s.id,
    label: s.label,
    kind: s.kind,
    itemKind: s.bundle ? 'headline' : s.kind === 'hn' ? 'read' : isYouTube(s) ? 'video' : 'read',
    topics: TOPICS[s.id] || [],
    author: s.kind === 'rss' && !s.bundle ? s.label : undefined,
    salience: Number(s.salience) || 50,
    maxAgeDays: Number(s.maxAgeDays) || 3,
    ...(s.bundle ? { roundup: { label: s.label, lines: Math.max(3, Number(s.bundle) || 3) } } : {}),
    credit: s.credit !== false,
    raw: s,
  }))

function isYouTube(s) {
  return (s.feeds || []).some((f) => /youtube\.com\/feeds/.test(f.url || ''))
}

const UA = { 'user-agent': 'totem-bridge/1.0' }

async function getText(url, fetchImpl, accept) {
  const r = await fetchImpl(url, { signal: AbortSignal.timeout(8000), headers: { accept, ...UA } })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return r.text()
}

const DESCRIPTION = /<(media:description|description|summary|content)\b[^>]*>([\s\S]*?)<\/\1>/i
const plain = (s) => String(s || '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&')
  .replace(/<[^>]+>/g, ' ')
  .replace(/\s+/g, ' ').trim()

function entryImage(block: string) {
  let fallback: string | null = null
  for (const [tag] of block.matchAll(/<(?:media:thumbnail|media:content|enclosure|img)\b[^<>]{1,4096}>/gi)) {
    if (/\s(?:type=["'](?!image\/)|medium=["'](?!image["']))/i.test(tag)) continue
    if (/\b(?:height|width)=["']?[01]\b|\bclass=["'][^"']*\bemoji\b/i.test(tag)) continue
    const url = safeUrl(tag.match(/\s(?:src|url)=["']([^"']+)["']/i)?.[1]?.replace(/&amp;/g, '&'))
    if (!url || /\.(?:mp4|mp3|webm|mov|m4a|pdf)(?:[?#]|$)/i.test(url)) continue
    if (/^<media:thumbnail\b/i.test(tag)) return url
    fallback ??= url
  }
  return fallback
}

function decodeNumbers(text: string) {
  return text.replace(/&#(x[\da-f]{1,6}|\d{1,7});/gi, (entity, value) => {
    const n = Number(/^x/i.test(value) ? '0' + value : value)
    return n >= 32 && n <= 0x10ffff && !(n >= 0x7f && n <= 0x9f) && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : entity
  })
}

/** Entries with their description, which notify's parser has no use for. */
export function parseEntries(xml: string, limit = 15) {
  const out = []
  for (const [block] of String(xml).matchAll(/<(entry|item)\b[\s\S]*?<\/\1>/gi)) {
    const entry = parseFeed(block, 1)[0]
    if (!entry) continue
    const description = plain(block.match(DESCRIPTION)?.[2] || '')
    out.push({ ...entry, title: decodeNumbers(entry.title), description: description ? decodeNumbers(description).slice(0, 600) : null, image: entryImage(block) })
    if (out.length >= limit) break
  }
  return out
}

type RawItem = Omit<FeedItem, 'id' | 'fetchedAt'>

/** Read one source. Throws only when every one of its feeds failed. */
export async function readFeedSource(source: FeedSource, fetchImpl = globalThis.fetch): Promise<RawItem[]> {
  if (source.read) return source.read()
  const s = source.raw
  if (source.kind === 'hn') {
    const params = new URLSearchParams({ numericFilters: `points>${s.minPoints || 200}`, hitsPerPage: s.match ? '100' : '20', tags: 'story' })
    const r = await fetchImpl(`https://hn.algolia.com/api/v1/search_by_date?${params}`, { signal: AbortSignal.timeout(8000), headers: { accept: 'application/json', ...UA } })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const doc: any = await r.json()
    const matcher = s.match ? new RegExp(s.match.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i') : null
    return (doc.hits || [])
      .filter((h) => h.title && (!matcher || matcher.test(h.title)))
      .map((h) => ({
        sourceId: source.id,
        externalId: `hn:${h.objectID}`,
        kind: source.itemKind,
        title: String(h.title),
        summary: null,
        url: safeUrl(h.url) || `https://news.ycombinator.com/item?id=${encodeURIComponent(String(h.objectID))}`,
        author: null,
        topics: source.topics,
        minutes: null,
        data: { ...(h.story_text ? { excerpt: plain(h.story_text).slice(0, 600) } : {}), points: Number(h.points) || 0, discussion: `https://news.ycombinator.com/item?id=${encodeURIComponent(String(h.objectID))}`, site: null },
        publishedAt: h.created_at_i ? h.created_at_i * 1000 : null,
      }))
  }
  const items: RawItem[] = []
  const failures = []
  for (const feed of s.feeds || [{ url: s.url }]) {
    const url = feed.url || googleNewsUrl(feed.googleNews)
    try {
      const xml = await getText(url, fetchImpl, 'application/rss+xml, application/atom+xml, application/xml, text/xml')
      for (const e of parseEntries(xml)) {
        const title = feed.googleNews ? stripOutletSuffix(e.title) : e.title
        items.push({
          sourceId: source.id,
          externalId: String(e.id || e.url || title),
          kind: source.itemKind,
          title,
          summary: e.description,
          // Only http(s) links are kept: a feed is the web's text, and a javascript:
          // or data: link would otherwise reach a card and the reader.
          url: safeUrl(e.url),
          author: source.author || null,
          topics: source.topics,
          minutes: null,
          data: source.itemKind === 'video'
            ? { videoId: youtubeId(e.url) }
            : source.roundup ? { outlet: source.credit ? feed.outlet || null : null, roundup: source.id, roundupLabel: source.roundup.label, image: e.image } : {},
          publishedAt: Number.isFinite(e.at) ? e.at : null,
        })
      }
    } catch (err) {
      failures.push(`${feed.outlet || url}: ${err?.message || err}`)
    }
  }
  if (!items.length && failures.length) throw new Error(failures.join('; '))
  return items
}
