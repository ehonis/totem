// A short read: a 2–3 line summary first, the article in the in-app reader view.
// A read whose length is known and over MAX_READ_MINUTES is kept out (quick-fix content
// only); one with no length yet passes until the Curator estimates it.
import { MAX_READ_MINUTES, clip, registerCardType, safeUrl } from './registry.ts'

function minutesOf(item, notes) {
  const m = Number(notes?.minutes ?? item.minutes)
  return Number.isFinite(m) && m > 0 ? Math.round(m) : null
}

export default registerCardType({
  type: 'read',
  label: 'Read',
  itemKinds: ['read'],
  admit: (item, notes) => {
    const m = minutesOf(item, notes)
    return m == null || m <= MAX_READ_MINUTES
  },
  data: (item, notes) => ({
    site: item.data.site ? clip(item.data.site, 60) : siteOf(item.url),
    minutes: minutesOf(item, notes),
    points: Number.isFinite(item.data.points) ? item.data.points : null,
    discussion: safeUrl(item.data.discussion),
  }),
})

function siteOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, '') } catch { return null }
}
