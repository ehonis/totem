// The Feed's own sources' switches and settings (docs/feed.md → Sources), kept in
// feed.db's `settings` table next to the Feed's own switch. Every source is off on
// a fresh install and turns on only from Settings → Feed. The owner's writes are
// audited here once (`feed.sources`); the HTTP adapter does not log them again.
//
// Also here, because they are the Feed's settings about pushes:
//   - `newsToFeed`: with the Feed on, the news pushes (world, good news, Theo, HN)
//     stop and become cards. The decision is recorded once, the first time this
//     code runs (`ensureNewsDecision`): on, unless the Feed was already on then,
//     in which case an install that had both keeps its pushes until the owner says.
//   - `editionPush`: one "edition ready" push when the 4am edition is built, off.
import { clip, safeUrl } from '../cards/registry.ts'
import { normalizeHandle } from '../../x/urls.ts'
import { withFeedTransaction } from '../db.ts'
import { isIP } from 'node:net'
import { publicAddress } from '../reader.ts'

export const SOURCE_IDS = ['youtube', 'rss', 'trending', 'newsletters', 'x'] as const
export type SourceId = (typeof SOURCE_IDS)[number]

/**
 * Gmail's search for newsletters: recent, in the inbox, carrying an unsubscribe link,
 * not starred, and not what is about his own accounts, work or money (code hosts and
 * CI, receipts, bills, sign-ins). newsletters.ts checks each message again
 * (`looksTransactional`) before it is shown or archived.
 */
export const DEFAULT_NEWSLETTER_QUERY = 'in:inbox newer_than:2d unsubscribe -is:starred -from:me -in:chats -category:social -category:personal -category:forums -from:(github.com OR gitlab.com OR stripe.com OR paypal.com) -subject:(receipt OR invoice OR order OR payment OR statement OR verify OR password OR "sign in")'
export const MAX_RSS_FEEDS = 30
export const MAX_X_PROFILES = 8
export const MAX_LANGUAGES = 5

export interface SourcesConfig {
  youtube: { on: boolean; likes: boolean }
  rss: { on: boolean; feeds: string[] }
  trending: { on: boolean; languages: string[]; minStars: number }
  newsletters: { on: boolean; query: string; archive: boolean }
  x: { on: boolean; profiles: string[] }
  editionPush: boolean
}

export const DEFAULT_SOURCES_CONFIG: SourcesConfig = Object.freeze({
  youtube: { on: false, likes: true },
  rss: { on: false, feeds: [] },
  trending: { on: false, languages: ['TypeScript'], minStars: 100 },
  newsletters: { on: false, query: DEFAULT_NEWSLETTER_QUERY, archive: true },
  x: { on: false, profiles: [] },
  editionPush: false,
}) as SourcesConfig

export class SourcesConfigError extends Error {
  code = 'INVALID_SETTING'
  status = 400
}

const bad = (message: string) => new SourcesConfigError(message)
const parse = (s: string, fallback: any) => { try { return JSON.parse(s) } catch { return fallback } }

function bool(v: unknown, name: string): boolean {
  if (typeof v !== 'boolean') throw bad(`${name} must be true or false.`)
  return v
}

/** A feed URL: http(s), no sign-in in it, at most 500 characters. */
export function feedUrl(raw: unknown): string {
  const text = String(raw ?? '').trim()
  const url = text.length <= 500 ? safeUrl(text) : null
  if (!url) throw bad(`Not a feed address: ${clip(text, 60)}`)
  const u = new URL(url)
  if (u.username || u.password) throw bad('A feed address cannot carry a sign-in.')
  // A name is checked when the feed is fetched (net.ts); a literal address or local name can be refused now.
  const host = u.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '')
  if (/^localhost$|\.localhost$|\.local$|\.internal$|\.home\.arpa$/i.test(host) || (isIP(host) && !publicAddress(host))) throw bad(`A feed must be on the public internet: ${clip(host, 60)}`)
  return url
}

const LANGUAGE = /^[A-Za-z0-9+#. -]{1,30}$/

/** Merge a patch over the current config, checking every field. Unknown keys are refused. */
export function mergeConfig(current: SourcesConfig, patch: any): SourcesConfig {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw bad('Send an object of source settings.')
  const next: SourcesConfig = JSON.parse(JSON.stringify(current))
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'editionPush') { next.editionPush = bool(value, 'editionPush'); continue }
    if (!(SOURCE_IDS as readonly string[]).includes(key)) throw bad(`No source called ${clip(key, 30)}.`)
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw bad(`${key} takes an object.`)
    const v: any = value
    const target: any = next[key as SourceId]
    for (const field of Object.keys(v)) if (!(field in target)) throw bad(`${key} has no setting ${clip(field, 30)}.`)
    if (v.on !== undefined) target.on = bool(v.on, `${key}.on`)
    if (key === 'youtube' && v.likes !== undefined) target.likes = bool(v.likes, 'youtube.likes')
    if (key === 'rss' && v.feeds !== undefined) {
      if (!Array.isArray(v.feeds) || v.feeds.length > MAX_RSS_FEEDS) throw bad(`At most ${MAX_RSS_FEEDS} feeds.`)
      target.feeds = [...new Set(v.feeds.map(feedUrl))]
    }
    if (key === 'trending') {
      if (v.languages !== undefined) {
        if (!Array.isArray(v.languages) || !v.languages.length || v.languages.length > MAX_LANGUAGES) throw bad(`Name 1 to ${MAX_LANGUAGES} languages.`)
        target.languages = [...new Set(v.languages.map((l) => {
          const s = String(l ?? '').trim()
          if (!LANGUAGE.test(s)) throw bad(`Not a language name: ${clip(s, 30)}`)
          return s
        }))]
      }
      if (v.minStars !== undefined) {
        if (!Number.isInteger(v.minStars) || v.minStars < 10 || v.minStars > 100_000) throw bad('Minimum stars must be a whole number from 10 to 100,000.')
        target.minStars = v.minStars
      }
    }
    if (key === 'newsletters') {
      if (v.query !== undefined) {
        const q = String(v.query ?? '').replace(/\s+/g, ' ').trim()
        if (!q || q.length > 300) throw bad('The Gmail search must be 1 to 300 characters.')
        // Never wider than the inbox: archiving is all this source does to mail.
        if (!/\bin:inbox\b/i.test(q)) throw bad('The Gmail search must include in:inbox.')
        target.query = q
      }
      if (v.archive !== undefined) target.archive = bool(v.archive, 'newsletters.archive')
    }
    if (key === 'x' && v.profiles !== undefined) {
      if (!Array.isArray(v.profiles) || v.profiles.length > MAX_X_PROFILES) throw bad(`At most ${MAX_X_PROFILES} X profiles.`)
      try {
        target.profiles = [...new Set(v.profiles.map(normalizeHandle))]
      } catch (e) { throw bad(e?.message || String(e)) }
    }
  }
  return next
}

/** A stored config read leniently: anything missing or malformed falls back to its default. */
function readConfig(raw: any): SourcesConfig {
  const out: any = JSON.parse(JSON.stringify(DEFAULT_SOURCES_CONFIG))
  if (!raw || typeof raw !== 'object') return out
  for (const id of SOURCE_IDS) {
    for (const [field, def] of Object.entries(out[id])) {
      const v = raw[id]?.[field]
      if (v !== undefined && typeof v === typeof def && Array.isArray(v) === Array.isArray(def)) out[id][field] = v
    }
  }
  if (typeof raw.editionPush === 'boolean') out.editionPush = raw.editionPush
  return out
}

export function createSourcesConfig({ db, actionLog = null, now = () => Date.now() }: { db: any; actionLog?: any; now?: () => number }) {
  if (!db) throw new TypeError('createSourcesConfig requires db')
  const getSetting = (key: string, fallback: any) => {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
    return row ? parse(row.value, fallback) : fallback
  }
  const putSetting = (key: string, value: unknown) =>
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value))

  const get = (): SourcesConfig => readConfig(getSetting('sources', null))

  function update(patch: any, ctx: { actor?: string; auth?: string } = {}) {
    const { newsToFeed, ...rest } = patch || {}
    const next = Object.keys(rest).length ? mergeConfig(get(), rest) : get()
    const news = newsToFeed === undefined ? undefined : bool(newsToFeed, 'newsToFeed')
    withFeedTransaction(db, () => {
      if (news !== undefined) putSetting('newsToFeed', { ...(getSetting('newsToFeed', {}) || {}), on: news, decidedAt: new Date(now()).toISOString(), by: 'owner' })
      putSetting('sources', next)
    })
    const changed = [
      ...SOURCE_IDS.filter((id) => rest[id]).map((id) => `${id}${rest[id].on !== undefined ? ` ${rest[id].on ? 'on' : 'off'}` : ' settings'}`),
      rest.editionPush !== undefined ? `edition push ${rest.editionPush ? 'on' : 'off'}` : '',
      newsToFeed !== undefined ? `news pushes ${newsToFeed ? 'become cards' : 'stay pushes'}` : '',
    ].filter(Boolean)
    actionLog?.record?.({
      action: 'feed.sources', actor: ctx.actor || 'owner', channel: 'web', status: 'ok', target: 'feed',
      summary: changed.join(', ') || 'no change', ...(ctx.auth ? { detail: { auth: ctx.auth } } : {}),
    })
    return next
  }

  /**
   * Record, once, whether news pushes move into the Feed while it is on. On by
   * default; off when the Feed was already on before this code ran, so an install
   * already getting both keeps its pushes. Never decided again.
   */
  function ensureNewsDecision({ feedOn }: { feedOn: boolean }) {
    const existing = getSetting('newsToFeed', null)
    if (existing && typeof existing.on === 'boolean') return existing
    const record = { on: !feedOn, feedWasOn: Boolean(feedOn), decidedAt: new Date(now()).toISOString(), by: 'install' }
    putSetting('newsToFeed', record)
    return record
  }

  /** Whether the news pushes are cards now: the Feed is on and the decision says so. */
  function newsToFeed(feedOn: boolean): boolean {
    if (!feedOn) return false
    const record = getSetting('newsToFeed', null)
    return record?.on === true
  }

  const newsDecision = () => getSetting('newsToFeed', null)

  return { get, update, ensureNewsDecision, newsToFeed, newsDecision }
}

export type SourcesConfigStore = ReturnType<typeof createSourcesConfig>
