// The news roundup: a few headlines from several desks in one card (world, good
// news). Made of several headline items, one story per desk in turn, repeats
// folded with notify/feed.ts's own same-story check.
import { sameStory } from '../../notify/feed.ts'
import { clip, registerCardType, safeUrl } from './registry.ts'

export default registerCardType({
  type: 'roundup',
  label: 'Roundup',
  itemKinds: [],
  data: () => ({}),
  compose: (items) => {
    const lines = []
    for (const item of items) {
      if (lines.some((l) => sameStory(l.title, item.title))) continue
      lines.push({ itemId: item.id, outlet: item.data.outlet ? clip(item.data.outlet, 30) : null, title: clip(item.title, 200), url: safeUrl(item.url) })
    }
    return lines.length ? { label: items[0]?.data.roundupLabel || 'News', lines } : null
  },
})
