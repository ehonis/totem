// The wildcard: one card per edition from outside the owner's usual sources and
// topics, labelled as such (docs/feed.md → Extras). It is drawn as the card its item
// would have been (a post, a read, a video), inside a "Wildcard" frame: `inner` names
// that type and the rest of `data` is that type's own fields.
//
// No item kind maps here: an edition picks its wildcard itself (feed/extras/wildcard.ts)
// and makes it with `wildcardDraft`, so the card never turns up by kind alone.
import { registerCardType, typeForItem } from './registry.ts'
import type { CuratorNotes, FeedItem } from './registry.ts'

export const WILDCARD_LABEL = 'Wildcard'

function wildcardData(item: FeedItem, notes?: CuratorNotes) {
  const inner = typeForItem(item)
  if (!inner || inner.type === 'wildcard') return { inner: 'post', label: WILDCARD_LABEL }
  return { ...inner.data(item, notes), inner: inner.type, label: WILDCARD_LABEL }
}

export default registerCardType({
  type: 'wildcard',
  label: WILDCARD_LABEL,
  itemKinds: [],
  admit: (item, notes) => {
    const inner = typeForItem(item)
    return Boolean(inner && (!inner.admit || inner.admit(item, notes)))
  },
  data: wildcardData,
})
