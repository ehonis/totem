// Fakes for the Feed's tests: a fetch that answers the sources' URLs with fixture
// feeds, a clock, and a Curator that never starts an agent. No test reaches the
// network (docs/feed.md → Tests).
import { openFeedDatabase } from './db.ts'
import { createFeedService } from './service.ts'
import type { FeedSource } from './sources.ts'

export const TZ = 'America/New_York'

/** Noon local on a day key in TZ (EST/EDT handled by the caller's choice of day). */
export function at(dayKey: string, hh = 12, mm = 0, offsetHours = -5) {
  const [y, m, d] = dayKey.split('-').map(Number)
  return Date.UTC(y, m - 1, d, hh - offsetHours, mm)
}

const rss = (items: { id: string; title: string; link: string; at: number; description?: string }[]) => `<?xml version="1.0"?><rss><channel>${items.map((i) => `<item><title>${i.title}</title><guid>${i.id}</guid><link>${i.link}</link><pubDate>${new Date(i.at).toUTCString()}</pubDate>${i.description ? `<description>${i.description}</description>` : ''}</item>`).join('')}</channel></rss>`
const atom = (items: { id: string; title: string; link: string; at: number }[]) => `<feed>${items.map((i) => `<entry><id>${i.id}</id><title>${i.title}</title><link href="${i.link}"/><published>${new Date(i.at).toISOString()}</published><media:description>About ${i.title}</media:description></entry>`).join('')}</feed>`

const WORDS = ('rockets gardens compilers oceans pianos glaciers bridges lanterns deserts violins harbors meadows engines '
  + 'canyons orchards satellites rivers forests telescopes marathons volcanoes islands kettles ferries summits '
  + 'lighthouses quarries tunnels comets prairies').split(' ')

/**
 * Distinct words per source and number, so no two fixture headlines read as one story,
 * across sources too (the Feed merges one story from two sources: feed/sources/dedupe.ts).
 */
function titleWords(prefix: string, n: number) {
  const shift = [...prefix].reduce((a, c) => a + c.charCodeAt(0), 0)
  return [0, 1, 2].map((j) => `${WORDS[(shift + n * 3 + j * 11) % WORDS.length]}${prefix}`).join(' ') + ` ${n}`
}

/** A fetch answering every source with `n` fresh entries, numbered from `start`. */
export function fakeFetch(clock: () => number, { n = 8, start = 0 } = {}) {
  const calls: string[] = []
  let offset = start
  const net = { down: false }
  const fn = async (url: string) => {
    calls.push(String(url))
    if (net.down) throw new Error('getaddrinfo ENOTFOUND')
    const t = clock() - 3_600_000
    const u = String(url)
    const make = (prefix: string) => Array.from({ length: n }, (_, k) => ({
      id: `${prefix}-${offset + k}`,
      title: `${prefix} ${titleWords(prefix, offset + k)}`,
      link: `https://example.com/${prefix}/${offset + k}`,
      at: t - k * 60_000,
      description: `A short description of ${prefix} ${offset + k}.`,
    }))
    let body: string
    let type = 'application/xml'
    if (u.includes('hn.algolia.com')) {
      type = 'application/json'
      const ai = u.includes('hitsPerPage=100')
      body = JSON.stringify({ hits: make(ai ? 'claude' : 'hn').map((x, k) => ({ objectID: `${ai ? 'a' : 'b'}${offset + k}`, title: x.title, url: x.link, created_at_i: Math.floor(x.at / 1000), points: 900 + k })) })
    } else if (u.includes('youtube.com/feeds')) {
      body = atom(make('video').map((x, k) => ({ ...x, link: `https://www.youtube.com/watch?v=${String(offset + k).padStart(11, 'A')}` })))
    } else if (u.includes('news.google.com') || u.includes('bbci')) {
      body = rss(make(u.includes('apnews') ? 'ap' : u.includes('reuters') ? 'reuters' : 'bbc'))
    } else {
      body = rss(make('good'))
    }
    return new Response(body, { status: 200, headers: { 'content-type': type } })
  }
  return Object.assign(fn, { calls, next: (k = n) => { offset += k }, setDown: (down: boolean) => { net.down = down } })
}

export function fakeCurator({ on = false } = {}) {
  const runs: { prompt: string; web: boolean; purpose: string }[] = []
  let reply: (prompt: string, purpose: string) => string = () => '{"cards":[]}'
  return {
    runs,
    enabledFlag: on,
    setReply(fn: (prompt: string, purpose: string) => string) { reply = fn },
    curator: {
      enabled: () => on,
      run: async (prompt: string, opts: { web: boolean; purpose: string }) => { runs.push({ prompt, ...opts }); return reply(prompt, opts.purpose) },
    },
  }
}

export function harness({ day = '2026-12-11', curatorOn = false, file = ':memory:', sources = undefined as FeedSource[] | undefined } = {}) {
  let now = at(day)
  const clock = () => now
  const fetch = fakeFetch(clock)
  const cur = fakeCurator({ on: curatorOn })
  const log: any[] = []
  const reads: string[] = []
  const db = openFeedDatabase({ file })
  const service = createFeedService({
    db, tz: TZ, now: clock, fetchImpl: fetch as any, curator: cur.curator, ...(sources ? { sources } : {}),
    actionLog: { record: (e) => log.push(e) },
    readerFetch: async (url) => { reads.push(url); return { title: 'T', site: 'example.com', url, blocks: [{ kind: 'p', text: 'Body' }], minutes: 1 } },
  })
  return { db, service, fetch, cur, log, reads, clock, setNow: (t: number) => { now = t }, advance: (ms: number) => { now += ms } }
}
