// GitHub trending in the owner's stack: a few new repositories in one card, each
// linked, with its stars and language. At most one a Feed day (feed/sources/trending.ts).
import { clip, registerCardType, safeUrl } from './registry.ts'

export default registerCardType({
  type: 'trending',
  label: 'Trending',
  itemKinds: [],
  data: () => ({}),
  compose: (items) => {
    const lines = items.map((item) => ({
      itemId: item.id,
      name: clip(item.title, 100),
      description: item.summary ? clip(item.summary, 200) : null,
      url: safeUrl(item.url),
      stars: Number.isFinite(item.data.stars) ? item.data.stars : null,
      language: item.data.language ? clip(item.data.language, 30) : null,
    })).filter((l) => l.url)
    return lines.length ? { label: items[0]?.data.roundupLabel || 'Trending on GitHub', lines } : null
  },
})
