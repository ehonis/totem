// A taste card: one design, real or generated, to rate (docs/feed.md → Taste
// training). Never made from a source's items: feed/taste/service.ts builds it
// from its own pool and adds at most two taste cards to an edition being built.
import { clip, registerCardType, safeUrl } from './registry.ts'

const IMAGE = /^\/api\/feed\/taste\/images\/[a-f0-9-]{36}\.(png|jpg|webp|gif)$/

export default registerCardType({
  type: 'design',
  label: 'Design',
  itemKinds: [],
  data: () => ({}),
  compose: ([item]) => {
    const d = item?.data || {}
    if (!IMAGE.test(String(d.image || ''))) return null
    const generated = d.origin === 'generated'
    return {
      tasteId: clip(d.tasteId, 40),
      origin: generated ? 'generated' : 'real',
      image: d.image,
      width: Number.isFinite(d.width) ? Math.round(d.width) : null,
      height: Number.isFinite(d.height) ? Math.round(d.height) : null,
      title: clip(d.title, 120),
      site: generated ? null : clip(d.site, 60) || null,
      pageUrl: generated ? null : safeUrl(d.pageUrl),
      notice: clip(d.notice, 160) || null,
      changed: generated ? clip(d.changed, 120) || null : null,
    }
  },
})
