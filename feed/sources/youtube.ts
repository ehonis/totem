// YouTube for the Feed: new videos from the channels the owner subscribes to and
// the channels of videos he liked, through his own Google sign-in with the
// read-only YouTube scope (`youtube.readonly`, its own opt-in and its own 0600
// token file, data/youtube-tokens.json). YouTube has no watch-history API, so
// subscriptions and likes are what there is.
//
// Read-only: the API calls are GETs of subscriptions, liked videos and video
// lengths, and a channel's uploads come from its public Atom feed. Nothing here
// subscribes, likes, rates or comments.
//
// For the newest few videos a transcript is fetched (the watch page's own caption
// track, a public GET) and kept, timestamped and clipped, on the item, so the
// Curator's summary and "worth watching from" come from what is said, not the
// title alone.
import { createGoogleAccounts, mapLimit } from '../../google/accounts.ts'
import type { GoogleAccountsOptions } from '../../google/accounts.ts'
import { parseEntries } from '../sources.ts'
import { youtubeId, VIDEO_ID } from '../cards/video.ts'
import { clip } from '../cards/registry.ts'
import { readCapped } from '../reader.ts'
import type { FeedSource } from '../sources.ts'

export const YOUTUBE_SCOPE = 'https://www.googleapis.com/auth/youtube.readonly'
const API = 'https://www.googleapis.com/youtube/v3'
const DAY = 86_400_000
const MAX_CHANNELS = 40
const MAX_TRANSCRIPTS = 4
const TRANSCRIPT_CHARS = 4000
/** Shorter than this is a Short: no summary or "worth watching from" to give. */
const MIN_SECONDS = 70

/** "PT1H2M3S" → 3723. */
export function isoSeconds(d: unknown): number | null {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(String(d || ''))
  if (!m || !m[0] || m[0] === 'P' || m[0] === 'PT') return null
  return ((Number(m[1]) || 0) * 86400) + ((Number(m[2]) || 0) * 3600) + ((Number(m[3]) || 0) * 60) + (Number(m[4]) || 0)
}

const stamp = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

/** A YouTube json3 caption file as "[m:ss] words" lines, about every 30 seconds, clipped. */
export function transcriptText(json3: any, max = TRANSCRIPT_CHARS): string | null {
  const lines: string[] = []
  let current: string[] = []
  let started = -1
  for (const ev of json3?.events || []) {
    const text = (ev?.segs || []).map((s) => s?.utf8 || '').join('').replace(/\s+/g, ' ').trim()
    if (!text) continue
    const at = Math.max(0, Math.floor((Number(ev.tStartMs) || 0) / 1000))
    if (started < 0) started = at
    current.push(text)
    if (at - started >= 30) {
      lines.push(`[${stamp(started)}] ${current.join(' ')}`)
      current = []
      started = -1
    }
  }
  if (current.length) lines.push(`[${stamp(Math.max(0, started))}] ${current.join(' ')}`)
  const out = lines.join('\n')
  if (!out) return null
  return out.length > max ? `${out.slice(0, max - 1)}…` : out
}

/** The JSON array that starts at `from` (a `[`), read string-aware, at most `max` characters; null if it does not close. */
export function jsonArrayAt(text: string, from: number, max = 100_000): string | null {
  if (text[from] !== '[') return null
  let depth = 0
  let inString = false
  const end = Math.min(text.length, from + max)
  for (let i = from; i < end; i += 1) {
    const c = text[i]
    if (inString) {
      if (c === '\\') i += 1
      else if (c === '"') inString = false
      continue
    }
    if (c === '"') inString = true
    else if (c === '[' || c === '{') depth += 1
    else if (c === ']' || c === '}') {
      depth -= 1
      if (depth === 0) return c === ']' ? text.slice(from, i + 1) : null
    }
  }
  return null
}

/** The English (or first) caption track's URL from a watch page, as json3. Only youtube.com. */
export function captionUrl(html: string): string | null {
  const text = String(html || '')
  const key = text.indexOf('"captionTracks":')
  if (key < 0) return null
  const array = jsonArrayAt(text, key + '"captionTracks":'.length)
  if (!array) return null
  let tracks: any[]
  try { tracks = JSON.parse(array) } catch { return null }
  if (!Array.isArray(tracks)) return null
  const track = tracks.find((t) => /^en/.test(t?.languageCode || '') && t?.kind !== 'asr') || tracks.find((t) => /^en/.test(t?.languageCode || '')) || tracks[0]
  if (!track?.baseUrl) return null
  try {
    const u = new URL(String(track.baseUrl).replace(/\\u0026/g, '&'))
    if (!onYoutube(u)) return null
    u.searchParams.set('fmt', 'json3')
    return u.toString()
  } catch { return null }
}

const onYoutube = (u: URL) => u.protocol === 'https:' && /(^|\.)youtube\.com$/.test(u.hostname)

/**
 * A public GET on youtube.com (a watch page, a caption track, a channel's feed): every
 * redirect is checked and must stay on https youtube.com, and the body is read up to
 * `max` bytes. Null on anything else.
 */
export async function youtubeText(fetchImpl: typeof fetch, rawUrl: string, { max = 1_500_000, headers = {} as Record<string, string> } = {}): Promise<string | null> {
  let url = new URL(rawUrl)
  for (let hop = 0; hop < 3; hop += 1) {
    if (!onYoutube(url)) return null
    const r = await fetchImpl(url.toString(), { redirect: 'manual', headers, signal: AbortSignal.timeout(8000) })
    const location = r.headers?.get?.('location')
    if (r.status >= 300 && r.status < 400 && location) {
      r.body?.cancel().catch(() => {})
      url = new URL(location, url)
      continue
    }
    if (!r.ok) { r.body?.cancel().catch(() => {}); return null }
    return readCapped(r, max)
  }
  return null
}

/** What Google's refusal means for the owner: a 403 for a disabled API is a setup step, not a fault. */
export function youtubeApiError(path: string, status: number, msg: string) {
  if (status === 403 && /has not been used|is disabled|accessNotConfigured|SERVICE_DISABLED/i.test(msg)) {
    return Object.assign(new Error('The YouTube Data API v3 is not enabled on the Google Cloud project behind Totem\'s OAuth client. Enable it in the Cloud console (APIs & Services → Library → YouTube Data API v3), then sign in again.'), { status: 409, code: 'YOUTUBE_API_DISABLED' })
  }
  return Object.assign(new Error(`YouTube ${path} HTTP ${status}${msg ? `: ${clip(msg, 160)}` : ''}`), { status: status >= 500 ? 502 : status })
}

/**
 * `grantInUse` (bridge.ts) says another Google sign-in shares this OAuth client
 * (Calendar, Gmail, Drive). Revoking any one token at Google ends every grant the
 * owner gave that client, so then Remove only forgets the YouTube token here.
 */
export function createYoutube({ tokensFile, loadClient, redirectUri, fetchImpl = globalThis.fetch, now = Date.now, grantInUse = () => false }: GoogleAccountsOptions = {}) {
  let subsCache: { at: number; account: string; channels: { id: string; title: string }[] } | null = null
  const accounts = createGoogleAccounts({
    name: 'YouTube', scope: YOUTUBE_SCOPE, tokensFile, loadClient, redirectUri, fetchImpl, now, grantInUse,
    // A removed sign-in takes its cached subscriptions with it.
    onForget: (label) => { if (subsCache?.account === label) subsCache = null },
    describe: async (label) => {
      const me = await api(label, '/channels', { part: 'snippet', mine: 'true' })
      return { email: '', channel: clip(me.items?.[0]?.snippet?.title || '', 80) }
    },
  })

  async function api(account: string, path: string, query: Record<string, string>) {
    const token = await accounts.accessToken(account)
    const url = new URL(`${API}${path}`)
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v)
    const r = await fetchImpl(url, { headers: { Authorization: `Bearer ${token}`, accept: 'application/json' }, signal: AbortSignal.timeout(10_000) })
    if (r.status === 401) accounts.forget(account)
    if (!r.ok) {
      let msg = ''
      try { msg = (await r.json())?.error?.message || '' } catch {}
      throw youtubeApiError(path, r.status, msg)
    }
    return r.json()
  }


  async function subscriptions(account: string) {
    if (subsCache && subsCache.account === account && now() - subsCache.at < DAY) return subsCache.channels
    const channels = []
    let pageToken = ''
    for (let page = 0; page < 4; page += 1) {
      const doc = await api(account, '/subscriptions', { part: 'snippet', mine: 'true', maxResults: '50', order: 'relevance', ...(pageToken ? { pageToken } : {}) })
      for (const s of doc.items || []) {
        const id = s?.snippet?.resourceId?.channelId
        if (typeof id === 'string' && /^UC[A-Za-z0-9_-]{22}$/.test(id)) channels.push({ id, title: clip(s.snippet.title || '', 80) })
      }
      pageToken = doc.nextPageToken || ''
      if (!pageToken) break
    }
    subsCache = { at: now(), account, channels }
    return channels
  }

  async function likedChannels(account: string) {
    const doc = await api(account, '/videos', { part: 'snippet', myRating: 'like', maxResults: '25' })
    const out = new Map<string, string>()
    for (const v of doc.items || []) {
      const id = v?.snippet?.channelId
      if (typeof id === 'string' && /^UC[A-Za-z0-9_-]{22}$/.test(id)) out.set(id, clip(v.snippet.channelTitle || '', 80))
    }
    return [...out].map(([id, title]) => ({ id, title }))
  }

  async function durations(account: string, ids: string[]) {
    const out = new Map<string, number>()
    for (let i = 0; i < ids.length; i += 50) {
      const doc = await api(account, '/videos', { part: 'contentDetails', id: ids.slice(i, i + 50).join(',') })
      for (const v of doc.items || []) {
        const s = isoSeconds(v?.contentDetails?.duration)
        if (s != null && typeof v.id === 'string') out.set(v.id, s)
      }
    }
    return out
  }

  async function transcript(videoId: string) {
    if (!VIDEO_ID.test(videoId)) return null
    const page = await youtubeText(fetchImpl, `https://www.youtube.com/watch?v=${videoId}`, { max: 3_000_000, headers: { 'accept-language': 'en', 'user-agent': 'Mozilla/5.0 (compatible; totem-bridge/1.0)' } })
    const url = page && captionUrl(page)
    if (!url) return null
    const body = await youtubeText(fetchImpl, url, { max: 1_000_000 })
    if (!body) return null
    try { return transcriptText(JSON.parse(body)) } catch { return null }
  }

  /** The Feed source over this sign-in: off unless the owner turned it on and signed in. */
  function source({ likes = true }: { likes?: boolean } = {}): FeedSource {
    return {
      id: 'youtube',
      label: 'YouTube',
      kind: 'custom',
      itemKind: 'video',
      topics: ['youtube'],
      salience: 55,
      maxAgeDays: 3,
      credit: false,
      everyMs: 2 * 60 * 60_000,
      // Many channels and a transcript or four: read on the job tick, never while a page waits.
      tick: true,
      raw: null,
      async read() {
        const labels = accounts.accountLabels()
        if (!labels.length) throw Object.assign(new Error('YouTube is not connected: sign in from Settings → Feed.'), { status: 409 })
        const account = labels[0]
        const liked = likes ? await likedChannels(account).catch(() => []) : []
        const likedIds = new Set(liked.map((c) => c.id))
        const subs = await subscriptions(account)
        const channels = [...liked, ...subs.filter((c) => !likedIds.has(c.id))].slice(0, MAX_CHANNELS)
        const cutoff = now() - 3 * DAY
        const found = (await mapLimit(channels, 6, async (ch) => {
          try {
            const xml = await youtubeText(fetchImpl, `https://www.youtube.com/feeds/videos.xml?channel_id=${ch.id}`, { max: 500_000, headers: { accept: 'application/atom+xml, application/xml' } })
            if (!xml) return []
            return parseEntries(xml, 5).filter((e) => Number.isFinite(e.at) && e.at >= cutoff).map((e) => ({ ...e, channel: ch, liked: likedIds.has(ch.id) }))
          } catch { return [] }
        })).flat()
        const ids = [...new Set(found.map((e) => youtubeId(e.url)).filter(Boolean))]
        const lengths = ids.length ? await durations(account, ids.slice(0, 100)).catch(() => new Map()) : new Map()
        const videos = found
          .map((e) => ({ ...e, videoId: youtubeId(e.url) }))
          .filter((e) => e.videoId && (lengths.get(e.videoId) ?? MIN_SECONDS) >= MIN_SECONDS)
          .sort((a, b) => b.at - a.at)
        const transcripts = new Map<string, string>()
        await mapLimit(videos.slice(0, MAX_TRANSCRIPTS), 2, async (v) => {
          const t = await transcript(v.videoId).catch(() => null)
          if (t) transcripts.set(v.videoId, t)
        })
        return videos.map((v) => ({
          sourceId: 'youtube',
          externalId: `yt:${v.videoId}`,
          kind: 'video',
          title: v.title,
          summary: v.description,
          url: `https://www.youtube.com/watch?v=${v.videoId}`,
          author: v.channel.title || null,
          topics: ['youtube'],
          minutes: null,
          data: {
            videoId: v.videoId,
            durationSec: lengths.get(v.videoId) ?? null,
            ...(transcripts.has(v.videoId) ? { transcript: transcripts.get(v.videoId) } : {}),
            ...(v.liked ? { likedChannel: true } : {}),
          },
          publishedAt: v.at,
        }))
      },
    }
  }

  return { ...accounts, source }
}
