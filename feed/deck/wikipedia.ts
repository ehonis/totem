// Wikipedia's daily feed, read into plain data (docs/feed.md → The deck). Its text is
// CC BY-SA 4.0 and untrusted: it is only ever parsed here, checked, and shown as text.
//
// GET https://en.wikipedia.org/api/rest_v1/feed/featured/YYYY/MM/DD answers with the
// day's featured article (`tfa`), most-read articles, and "On this day" (`onthisday`),
// for past days too. "Did you know" (`dyk`) is only there for the current UTC day and
// carries no article text, so each hook's article is read once by its summary
// (GET /api/rest_v1/page/summary/<title>, the same fields as a page in the feed).
import { neat, plain } from './check.ts'

export const FEATURED_URL = 'https://en.wikipedia.org/api/rest_v1/feed/featured/'
export const SUMMARY_URL = 'https://en.wikipedia.org/api/rest_v1/page/summary/'
export const SITE = 'Wikipedia'
export const LICENSE = 'CC BY-SA 4.0'

export interface Picture {
  /** Addresses to try in order, largest first; all Wikimedia's. */
  urls: string[]
  width: number
  height: number
  /** The file's page on Commons, where its author and licence are. */
  page: string
}
export interface Page {
  title: string
  description: string
  /** The article's first paragraph, plain text. */
  extract: string
  url: string
  picture: Picture | null
  at: { lat: number; lon: number } | null
  /** Year of birth, for a person. */
  born: number | null
}
export interface Happened { year: number; text: string; pages: Page[] }
export interface Hook { text: string; title: string; url: string }
export interface WikipediaDay { events: Happened[]; hooks: Hook[]; articles: Page[] }

const isPage = (u: string) => /^https:\/\/en\.wikipedia\.org\/wiki\/[^?#]+$/.test(u)

/** Widths Wikimedia keeps ready (the feed's own links use them); others are refused or slow. */
const WIDTHS = [1920, 960]
const COMMONS = /^https:\/\/(?:upload|thumb)\.wikimedia\.org\/wikipedia\/commons\/(?:thumb\/)?([0-9a-f]\/[0-9a-f]{2})\/([^/?#]+\.(?:jpe?g|png|webp))(?:\/|$)/i

/**
 * A page's picture, only from Commons (a file kept on Wikipedia itself is usually not
 * free to reuse), and only a photo or a scan: drawings of flags, maps and logos are SVGs.
 */
function pictureOf(p: any): Picture | null {
  const original = String(p?.originalimage?.source || '').split('?')[0]
  const small = String(p?.thumbnail?.source || '').split('?')[0]
  const m = COMMONS.exec(original)
  const width = Number(p?.originalimage?.width) || 0
  const height = Number(p?.originalimage?.height) || 0
  if (!m || width < 500 || height < 330) return null
  const [, dir, file] = m
  const urls = WIDTHS.filter((w) => w < width).map((w) => `https://thumb.wikimedia.org/wikipedia/commons/thumb/${dir}/${file}/${w}px-${file}`)
  if (width <= WIDTHS[0]) urls.unshift(original)
  if (COMMONS.test(small)) urls.push(small)
  return { urls: [...new Set(urls)], width, height, page: `https://commons.wikimedia.org/wiki/File:${file}` }
}

export function pageOf(p: any): Page | null {
  const title = neat(p?.titles?.normalized || p?.normalizedtitle || p?.title).replace(/_/g, ' ')
  const url = String(p?.content_urls?.desktop?.page || '')
  if (!title || !isPage(url) || (p?.type && p.type !== 'standard')) return null
  const description = neat(p?.description)
  // A bracket Wikipedia left out of a title leaves its space behind: "Take Me Home ".
  const extract = neat(p?.extract).replace(/"([^"]{1,80}) "(?=[\s,.])/g, '"$1"')
  const lat = Number(p?.coordinates?.lat)
  const lon = Number(p?.coordinates?.lon)
  return {
    title,
    description,
    extract,
    url,
    picture: pictureOf(p),
    at: p?.coordinates && Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null,
    born: isPerson({ title, description }) ? bornIn(plain(description)) : null,
  }
}

/** "(born 1955)", "(1865-1912)", "(c. 1450-1516)". */
const bornIn = (d: string) => Number(/\((?:born\s+(?:[^()]*\s)?|c\.\s*)?(\d{3,4})(?:\)|\s*-\s*(?:c\.\s*)?\d{3,4}\))/.exec(d)?.[1]) || null

const PERSON = /\b(?:actor|actress|singer|musician|composer|songwriter|rapper|painter|sculptor|artist|photographer|architect|writer|author|poet|novelist|playwright|journalist|director|producer|filmmaker|animator|cartoonist|comedian|dancer|choreographer|scientist|physicist|chemist|biologist|astronomer|mathematician|engineer|inventor|astronaut|cosmonaut|aviator|explorer|mountaineer|climber|philosopher|historian|priest|player|footballer|cricketer|cyclist|runner|swimmer|boxer|wrestler|racing driver|chef|designer|entrepreneur|businessman|businesswoman|king|queen|emperor|empress|monarch|pope|conductor|jurist|lawyer|athlete|naturalist|botanist|geologist|economist|linguist|philanthropist|theologian|farmer|skier|skater|tennis|golfer|guitarist|pianist|drummer|violinist|conductor|presenter|broadcaster|programmer|zoologist)\b/i

export const isPerson = (p: { title: string; description: string }) =>
  PERSON.test(p.description)
  && !/\b(?:film|album|song|series|novel|book|painting|team|band|group|opera|list|empire|state|kingdom|people|period|version)\b/i.test(p.description.replace(/\([^)]*\)/g, '')
    // A "film producer" or an "opera singer" is a person, not a film or an opera.
    .replace(/\b(?:film|opera|song|book|band|team|series)\s+(?=\p{L}+(?:er|or|ist|ress|ian)\b)/giu, ''))

const PICTURED = /\s*\((?:[^()]*\b)?(?:pictured|depicted|shown|audio featured|video featured)\b[^()]*\)/gi
/** A line as it reads on its own, without the feed's "(pictured)". */
export const tidy = (s: unknown) => neat(s).replace(PICTURED, '').replace(/[{}]/g, '').replace(/\s+([,.;:?!])/g, '$1').replace(/\s+/g, ' ').trim()

/** "... that X?" as a sentence: "X." */
export function hookSentence(text: unknown): string {
  const s = tidy(text).replace(/^(?:\.{3}|…)\s*that\s+/i, '').replace(/\s*\?$/, '').trim()
  if (!s || /^(?:\.{3}|…)/.test(s)) return ''
  return `${s[0].toUpperCase()}${s.slice(1)}${/[.!]["']?$/.test(s) ? '' : '.'}`
}

const decode = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }

/** The article a "Did you know" is about: the one in bold. */
function hookOf(d: any): Hook | null {
  const text = hookSentence(d?.text)
  const html = String(d?.html || '').slice(0, 8000)
  const url = /<b\b[^>]{0,200}>\s{0,5}(?:<[a-z]+\b[^>]{0,200}>\s{0,5}){0,3}<a\b[^>]{0,400}?href="(https:\/\/en\.wikipedia\.org\/wiki\/[^"?#]{1,300})"/.exec(html)?.[1]
  if (!text || !url || !isPage(url)) return null
  return { text, url, title: neat(decode(url.slice(url.lastIndexOf('/wiki/') + 6)).replace(/_/g, ' ')) }
}

const list = (v: unknown): any[] => (Array.isArray(v) ? v : [])

/** One day of the feed. Anything of an unexpected shape is left out, never thrown on. */
export function parseDay(json: any): WikipediaDay {
  const events = list(json?.onthisday).map((o) => ({
    year: Number(o?.year), text: tidy(o?.text), pages: list(o?.pages).map(pageOf).filter(Boolean),
  })).filter((o) => Number.isInteger(o.year) && o.text.length >= 20 && o.pages.length)
  const articles = [json?.tfa, ...list(json?.mostread?.articles)].map(pageOf).filter(Boolean)
  return { events, hooks: list(json?.dyk).map(hookOf).filter(Boolean), articles }
}

export const dayUrl = (dayKey: string) => `${FEATURED_URL}${dayKey.replace(/-/g, '/')}`
export const summaryUrl = (articleUrl: string) => `${SUMMARY_URL}${articleUrl.slice(articleUrl.lastIndexOf('/wiki/') + 6).replace(/\//g, '%2F')}`

const ABBREV = /(?:\b(?:Mr|Mrs|Ms|Dr|St|Sr|Jr|vs|No|c|ca|approx|Mt|Lt|Col|Gen|Prof|Inc|Ltd|Co|Corp|Rev|Fr|e\.g|i\.e|lit|fl|r|b|d|op|Op)|\b[A-Z](?:\.[A-Z])*)\.$/

/** A paragraph's sentences. "St. Mark", "J. S. Bach" and "U.S." do not end one. */
export function sentences(text: string): string[] {
  const out: string[] = []
  let start = 0
  // An article's first paragraph is under two thousand letters.
  const s = neat(text).slice(0, 6_000)
  for (const m of s.matchAll(/[.!?]["')”’]?\s+(?=["'(“‘]?[\p{Lu}\p{N}])/gu)) {
    const piece = s.slice(start, m.index + m[0].trimEnd().length)
    if (ABBREV.test(piece)) continue
    out.push(piece.trim())
    start = m.index + m[0].length
  }
  if (start < s.length) out.push(s.slice(start).trim())
  return out.filter(Boolean)
}
