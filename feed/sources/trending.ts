// GitHub trending in the owner's stack: repositories created in the last week in
// the languages he names, over a star floor, from GitHub's public search (no
// token; ten searches a minute is plenty for one read every six hours). They go
// into at most one `trending` card a Feed day, and only when one clears the
// floor: on a quiet week there is no card at all.
import { clip, safeUrl } from '../cards/registry.ts'
import type { FeedSource } from '../sources.ts'

const DAY = 86_400_000

function weekAgo(now: number) {
  return new Date(now - 7 * DAY).toISOString().slice(0, 10)
}

export function trendingSource({ languages, minStars, fetchImpl = globalThis.fetch, now = () => Date.now() }: { languages: string[]; minStars: number; fetchImpl?: typeof fetch; now?: () => number }): FeedSource {
  return {
    id: 'trending',
    label: 'GitHub trending',
    kind: 'custom',
    itemKind: 'repo',
    topics: ['dev'],
    salience: 50,
    maxAgeDays: 7,
    credit: false,
    everyMs: 6 * 60 * 60_000,
    roundup: { label: 'Trending on GitHub', lines: 4, type: 'trending', minLines: 1, oncePerDay: true, order: (a, b) => (b.data.stars || 0) - (a.data.stars || 0) },
    raw: null,
    async read() {
      const items = []
      const failures = []
      for (const language of languages.slice(0, 5)) {
        const q = `created:>${weekAgo(now())} stars:>=${minStars} language:"${language.replace(/"/g, '')}"`
        const url = `https://api.github.com/search/repositories?${new URLSearchParams({ q, sort: 'stars', order: 'desc', per_page: '10' })}`
        try {
          const r = await fetchImpl(url, { signal: AbortSignal.timeout(8000), headers: { accept: 'application/vnd.github+json', 'user-agent': 'totem-bridge/1.0' } })
          if (!r.ok) throw new Error(`HTTP ${r.status}`)
          const doc: any = await r.json()
          for (const repo of doc.items || []) {
            const link = safeUrl(repo.html_url)
            if (!link || !/^https:\/\/github\.com\//.test(link) || typeof repo.full_name !== 'string') continue
            const created = Date.parse(repo.created_at)
            items.push({
              sourceId: 'trending',
              externalId: `gh:${repo.id}`,
              kind: 'repo',
              title: clip(repo.full_name, 100),
              summary: repo.description ? clip(repo.description, 240) : null,
              url: link,
              author: repo.owner?.login ? clip(repo.owner.login, 60) : null,
              topics: ['dev', language.toLowerCase()],
              minutes: null,
              data: { stars: Number(repo.stargazers_count) || 0, language: repo.language ? clip(repo.language, 30) : clip(language, 30) },
              publishedAt: Number.isFinite(created) ? created : null,
            })
          }
        } catch (err) {
          failures.push(`${language}: ${err?.message || err}`)
        }
      }
      if (!items.length && failures.length) throw new Error(failures.join('; '))
      // Best first across languages, so the card's lines are the week's biggest.
      return items.sort((a, b) => b.data.stars - a.data.stars)
    },
  }
}
