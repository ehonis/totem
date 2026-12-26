// The Feed's X source: the posts of the few profiles the owner picked, read with
// his own sign-in through the read-only X reader (x/reader.ts: readPage, GET only,
// an hourly page cap, a pause before every page). Read on the job tick two or
// three times a day, never while a page waits. X sending the browser to its
// sign-in page ends the session: the read fails, the source shows "sign in again"
// in Settings → Feed, and nothing more is read until he does.
import { clip } from '../cards/registry.ts'
import type { FeedSource } from '../sources.ts'

/** Two or three reads a day. */
export const X_EVERY_MS = 8 * 60 * 60_000
const POSTS_PER_PROFILE = 5

export function xSource({ reader, profiles }: { reader: { profile: (h: string, o?: { limit?: number }) => Promise<{ posts: any[] }> }; profiles: string[] }): FeedSource {
  return {
    id: 'x',
    label: 'X',
    kind: 'custom',
    itemKind: 'post',
    topics: [],
    salience: 60,
    maxAgeDays: 2,
    credit: false,
    everyMs: X_EVERY_MS,
    tick: true,
    raw: null,
    async read() {
      const items = []
      let failure = null
      for (const handle of profiles.slice(0, 8)) {
        try {
          const page = await reader.profile(handle, { limit: POSTS_PER_PROFILE })
          for (const p of page.posts) {
            items.push({
              sourceId: 'x',
              externalId: `x:${p.id}`,
              kind: 'post',
              title: clip(p.text.split('\n')[0], 140),
              summary: null,
              url: p.url,
              author: p.name ? `${clip(p.name, 50)} (@${p.handle})` : `@${p.handle}`,
              topics: [],
              minutes: null,
              data: { text: p.text, handle: `@${p.handle}`, platform: 'X', likes: p.likes },
              publishedAt: p.at,
            })
          }
        } catch (e) {
          failure = e
          // A sign-in that ended or the hour's cap reached: nothing more this read.
          // So is X refusing or failing (429, 5xx): the next read waits, backing off.
          if (e?.code === 'X_SIGNED_OUT' || e?.code === 'X_NOT_CONNECTED' || e?.code === 'X_RATE_LIMIT' || e?.code === 'X_UNAVAILABLE' || Number(e?.status) >= 429) break
        }
      }
      if (!items.length && failure) throw failure
      return items
    },
  }
}
