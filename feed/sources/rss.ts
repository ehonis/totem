// RSS entries from Settings are short reads. Private topic feeds supply headlines
// for a roundup. Both paths use the guarded GET in net.ts.
import { parseEntries } from '../sources.ts'
import { feedUrl, MAX_RSS_FEEDS } from './config.ts'
import { clip, safeUrl } from '../cards/registry.ts'
import type { FeedSource } from '../sources.ts'

function siteOf(url: string | null) {
  try { return new URL(String(url)).hostname.replace(/^www\./, '') } catch { return null }
}

interface Topic {
  id: string
  label: string
  icon: string
  discovery: boolean
  outlets: Map<string, string>
}

type GetText = (url: string) => Promise<string>

export function topicSources(config: any, getText: GetText): FeedSource[] {
  if (config?.topics === undefined && typeof config?.autoSummary === 'boolean') return []
  if (!Array.isArray(config?.topics)) throw new Error('Expected a topics array')
  const seen = new Set<string>()
  let count = 0
  return config.topics.map((row) => {
    if (typeof row?.id !== 'string' || !/^[a-z][a-z0-9-]{0,35}$/.test(row.id) || seen.has(row.id) || typeof row.label !== 'string' || !row.label.trim()) throw new Error('Invalid or duplicate topic')
    seen.add(row.id)
    if (!row.feeds || typeof row.feeds !== 'object' || Array.isArray(row.feeds)) throw new Error('Expected named feeds')
    const outlets = new Map<string, string>()
    for (const [name, url] of Object.entries(row.feeds || {})) {
      if (++count > MAX_RSS_FEEDS) throw new Error('Too many topic feeds')
      outlets.set(feedUrl(url), clip(name, 30))
    }
    if (!outlets.size) throw new Error('A topic needs a feed')
    const topic = { id: 'topic-' + row.id, label: clip(row.label, 60), icon: clip(row.icon || 'compass', 24), discovery: row.discovery === true, outlets }
    return rssSource({ feeds: [...outlets.keys()], getText, topic })
  })
}

export function rssSource({ feeds, getText, topic }: { feeds: string[]; getText: GetText; topic?: Topic }): FeedSource {
  const id = topic?.id ?? 'rss'
  const label = topic?.label ?? 'Your feeds'
  const topics = topic ? [label] : []
  return {
    id, label, topics,
    kind: 'custom',
    itemKind: topic ? 'headline' : 'read',
    ...(topic && {
      topic: { icon: topic.icon, discovery: topic.discovery },
      roundup: { label, lines: 3, minLines: 1 },
    }),
    salience: 55,
    maxAgeDays: topic ? 10 : 4,
    credit: Boolean(topic),
    everyMs: (topic ? 4 : 1) * 60 * 60_000,
    raw: null,
    async read() {
      const items = []
      const failures = []
      await Promise.all(feeds.slice(0, MAX_RSS_FEEDS).map(async (feed) => {
        try {
          const xml = await getText(feed)
          for (const e of parseEntries(xml, 10)) {
            const url = safeUrl(e.url)
            if (!url || !e.title) continue
            items.push({
              sourceId: id,
              // Scoped to its feed (a feed's address has no spaces): two feeds may both number their entries "42".
              externalId: `${feed} ${String(e.id || url)}`,
              kind: topic ? 'headline' : 'read',
              title: e.title,
              summary: e.description,
              url,
              author: siteOf(url),
              topics,
              minutes: null,
              data: topic
                ? { outlet: topic.outlets.get(feed), roundupLabel: label, image: e.image }
                : { site: siteOf(url), feed },
              publishedAt: Number.isFinite(e.at) ? e.at : null,
            })
          }
        } catch (err) {
          failures.push(`${siteOf(feed) || feed}: ${err?.message || err}`)
        }
      }))
      if (!items.length && failures.length) throw new Error(failures.join('; '))
      return items
    },
  }
}
