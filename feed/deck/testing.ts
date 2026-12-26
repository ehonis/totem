// The deck's test harness: Wikipedia's daily feed answered from saved days
// (./fixtures/, text under CC BY-SA 4.0, addresses in each page), a Curator that is a
// function, and the Feed's own fakes. No test reaches the network.
import { readFileSync } from 'node:fs'

import { createFeedService } from '../service.ts'
import { TZ, harness } from '../testing.ts'
import { createDeck } from './service.ts'
import type { OwnLine } from './own.ts'
import { dayUrl, parseDay, summaryUrl } from './wikipedia.ts'
import { makeEntries } from './make.ts'
import { feedDayKey } from '../day.ts'
import { addDays } from '../../dates/day-keys.ts'

const SAVED = ['2025-07-14', '2026-12-24', '2026-12-25'] as const
export type SavedDay = (typeof SAVED)[number]
const cache = new Map<string, any>()
/** One saved day, a fresh copy each time. */
export function savedDay(key: SavedDay): any {
  if (!cache.has(key)) cache.set(key, readFileSync(new URL(`./fixtures/${key}.json`, import.meta.url), 'utf8'))
  return JSON.parse(cache.get(key))
}

/** A page as the feed and the summary route give it. */
export const wikiPage = (title: string, description: string, extract: string, more: Record<string, unknown> = {}) => ({
  type: 'standard', titles: { normalized: title }, description, extract,
  content_urls: { desktop: { page: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}` } }, ...more,
})

/** The articles behind two of the saved "Did you know" lines, written for the tests. */
const SUMMARIES = [
  wikiPage('Christmas Island red crab migration', 'Annual migration of crabs', 'Every year the red crabs of Christmas Island walk from the forest to the sea. Roads are closed for them, and in 2015 a bridge five metres high was built so that they could cross above the traffic.'),
  wikiPage('Farmers Santa Parade', 'Annual parade in Auckland, New Zealand', 'The Farmers Santa Parade is held in Auckland each year. It was started by a department store in 1934. In 1937 Santa arrived by parachute from an aeroplane.'),
]

/**
 * A Wikipedia that has the saved days and nothing else. A day it is asked for is
 * answered by the saved one with the same month and day, whatever the year.
 */
export function fakeWikipedia(days: SavedDay[] = [...SAVED]) {
  const calls: string[] = []
  const net = { down: false }
  const getJson = async (url: string) => {
    calls.push(url)
    if (net.down) throw new Error('getaddrinfo ENOTFOUND')
    for (const key of days) if (url.startsWith('https://en.wikipedia.org/api/rest_v1/feed/featured/') && url.endsWith(dayUrl(key).slice(-6))) return savedDay(key)
    const page = SUMMARIES.find((p) => summaryUrl(p.content_urls.desktop.page) === url)
    if (page) return page
    throw new Error('HTTP 404')
  }
  return { getJson, calls, setDown: (down: boolean) => { net.down = down } }
}

/**
 * The Feed with its deck, games on unless a test turns them off. `deckCurator` writes
 * facts; without it there is no model anywhere. `answered` stands in for Wikipedia.
 */
export function deckHarness({ day = '2026-12-24', curatorOn = false, days = undefined as SavedDay[] | undefined, own = null as ((dayKey: string) => Promise<OwnLine[]>) | null,
  deckCurator = null as ((prompt: string) => Promise<string>) | null, file = ':memory:', briefs = null as any, games = true, answered = null as ((url: string) => Promise<any>) | null } = {}) {
  const h = harness({ day, curatorOn, file })
  const wiki = fakeWikipedia(days)
  const pictures: string[] = []
  const lines: string[] = []
  const deck = createDeck({
    db: h.db, tz: TZ, now: h.clock, getJson: answered || wiki.getJson, games,
    fetchImage: async (url) => { pictures.push(url); return { bytes: Buffer.from('picture'), ext: 'jpg' } },
    curator: deckCurator, own, enabled: () => service.settings().enabled, log: (...a) => lines.push(a.join(' ')),
  })
  const service = createFeedService({
    db: h.db, tz: TZ, now: h.clock, fetchImpl: h.fetch as any, curator: h.cur.curator, deck, briefs,
    actionLog: { record: (e) => h.log.push(e) }, log: (...a) => lines.push(a.join(' ')),
  } as any)
  return { ...h, service, deck, wiki, pictures, lines }
}

/**
 * Stock a database a real bridge is about to open: the saved days' facts and games,
 * their "on this day" entries dated today, and every read marked done, so the bridge
 * has a full deck to deal and asks the network for nothing.
 */
export function stockDeck(db: any, tz = TZ) {
  const now = () => Date.now()
  const deck = createDeck({ db, tz, now, fetchImage: async () => { throw new Error('no pictures here') } })
  const day = feedDayKey(now(), tz)
  const added = SAVED.reduce((n, key) => n + deck.add(makeEntries(parseDay(savedDay(key)), { onDay: day.slice(5), thisYear: 2026 })), 0)
  const read = db.prepare('INSERT INTO deck_reads (source, at, ok) VALUES (?, ?, 1) ON CONFLICT(source) DO NOTHING')
  read.run(`own:${day}`, now())
  for (let k = -45; k <= 5; k += 1) for (const year of [0, -1]) {
    const key = addDays(day, k)
    read.run(`wiki:${Number(key.slice(0, 4)) + year}${key.slice(4)}`, now())
  }
  return added
}
