// The Feed's own sources (docs/feed.md → Sources): YouTube, the owner's RSS feeds,
// GitHub trending, the newsletter digest and X. Each is behind its own switch in
// Settings → Feed (feed/sources/config.ts), all off on a fresh install; a source
// that is off is not read at all. The public sources notify/feed.ts watches
// (feed/sources.ts) are always read while the Feed is on.
import { FEED_SOURCES } from '../sources.ts'
import type { FeedSource } from '../sources.ts'
import type { SourcesConfigStore } from './config.ts'
import { newsletterSource } from './newsletters.ts'
import type { NewsletterGmail, NewsletterState } from './newsletters.ts'
import { rssSource } from './rss.ts'
import { trendingSource } from './trending.ts'
import { xSource } from './x.ts'

export interface SourceDeps {
  config: SourcesConfigStore
  youtube?: { source: (o: { likes?: boolean }) => FeedSource } | null
  gmail?: NewsletterGmail | null
  /** The digest's archive retries, one per Feed (bridge.ts). */
  newsletterState?: NewsletterState
  xReader?: { profile: (h: string, o?: any) => Promise<any> } | null
  getText: (url: string) => Promise<string>
  fetchImpl?: typeof fetch
  now?: () => number
}

/** Every source the Feed reads right now: the built-in ones, then each new one that is switched on. */
export function feedSources(deps: SourceDeps): FeedSource[] {
  const c = deps.config.get()
  const out: FeedSource[] = [...FEED_SOURCES]
  if (c.youtube.on && deps.youtube) out.push(deps.youtube.source({ likes: c.youtube.likes }))
  if (c.rss.on && c.rss.feeds.length) out.push(rssSource({ feeds: c.rss.feeds, getText: deps.getText }))
  if (c.trending.on) out.push(trendingSource({ languages: c.trending.languages, minStars: c.trending.minStars, fetchImpl: deps.fetchImpl, now: deps.now }))
  if (c.newsletters.on && deps.gmail) {
    out.push(newsletterSource({ gmail: deps.gmail, query: c.newsletters.query, archive: c.newsletters.archive, archiveOn: () => { const n = deps.config.get().newsletters; return n.on && n.archive }, state: deps.newsletterState }))
  }
  if (c.x.on && c.x.profiles.length && deps.xReader) out.push(xSource({ reader: deps.xReader, profiles: c.x.profiles }))
  return out
}
