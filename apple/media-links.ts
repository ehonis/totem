// Signed links for the pictures and files in the Messages tab.
//
// An <img>, <video> or <audio> tag, a download and a new tab cannot send the
// bearer, so a dashboard unlocked with BRIDGE_SECRET alone (no session cookie)
// got a 401 for every photo and showed "Photo in iCloud" over a file that was on
// the Mac. Each JSON answer now carries a signature for exactly the pictures and
// files it names, and these GETs are answered on it, as chat files are
// (chat/files.ts). A signature opens one attachment, contact picture or group
// photo, read only, and nothing else: it is not a session and approves nothing.
//
// The expiry is rounded to half a day, so a thread read again on every new
// message keeps the same URLs and no picture reloads. The key comes from the
// bridge secret, whose holder can read all of this anyway, so links outlive a
// restart; with no secret it is random and lives as long as the process.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

const STEP_MS = 12 * 60 * 60 * 1000

/** What a media path names, spelled one way: `attachments/12`, `avatar?handle=%2B1555…`, `chats/3/photo`; else null. */
export function mediaKey(pathname: string, params: URLSearchParams): string | null {
  const sub = /^\/api\/apple\/(attachments\/\d+|chats\/\d+\/photo|avatar)$/.exec(pathname)?.[1]
  if (!sub) return null
  if (sub !== 'avatar') return sub
  const handle = params.get('handle')
  return handle ? avatarKey(handle) : null
}

const avatarKey = (handle: string) => `avatar?handle=${encodeURIComponent(handle)}`

/** Every picture and file an answer from /api/apple names. */
export function mediaIn(value: any, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) { for (const v of value) mediaIn(v, out); return out }
  if (!value || typeof value !== 'object') return out
  const file = (id: unknown) => { if (Number.isInteger(id)) out.add(`attachments/${id}`) }
  for (const a of [...(value.attachments || []), ...(value.media || []), value.attachment]) file(a?.id)
  file(value.stickerId)
  file(value.imageId)
  file(value.iconId)
  if (value.photo === true) {
    if (value.handle && typeof value.handle === 'string') out.add(avatarKey(value.handle))
    if (value.isGroup === true && Number.isInteger(value.id)) out.add(`chats/${value.id}/photo`)
    for (const p of value.phones || []) out.add(avatarKey(String(p.number)))
    for (const e of value.emails || []) out.add(avatarKey(String(e.address)))
  }
  for (const v of Object.values(value)) if (v && typeof v === 'object') mediaIn(v, out)
  return out
}

export function createMediaLinks({ secret = '', now = Date.now }: { secret?: string; now?: () => number } = {}) {
  const key = secret ? createHmac('sha256', secret).update('apple-media-links').digest() : randomBytes(32)
  const sign = (what: string, exp: number) => createHmac('sha256', key).update(`apple-media:${exp}:${what}`).digest('base64url')

  const signAll = (names: string[]) => {
    const exp = (Math.floor(now() / STEP_MS) + 2) * STEP_MS
    return { exp, sigs: Object.fromEntries(names.map((what) => [what, sign(what, exp)])) }
  }

  return {
    /** `body` plus the signatures for the pictures and files it names: `{ exp, sigs: { <key>: <sig> } }`. */
    withLinks<T extends object>(body: T) {
      return { ...body, mediaLinks: signAll([...mediaIn(body)]) }
    },
    /** Newer signatures for links a page already holds, by the names it was given; anything else is left out. */
    renew(names: unknown) {
      const held = (Array.isArray(names) ? names : []).filter((n) => {
        if (typeof n !== 'string' || !URL.canParse(`/api/apple/${n}`, 'http://x')) return false
        const url = new URL(`/api/apple/${n}`, 'http://x')
        return mediaKey(url.pathname, url.searchParams) === n
      })
      return { mediaLinks: signAll(held) }
    },
    /** Whether this URL carries a live signature for exactly the thing it names. */
    verify(url: URL): boolean {
      const what = mediaKey(url.pathname, url.searchParams)
      const exp = url.searchParams.get('exp') || ''
      if (!what || !/^\d{1,15}$/.test(exp)) return false
      const at = Number(exp)
      if (at <= now() || at > now() + 2 * STEP_MS) return false
      const a = Buffer.from(sign(what, at)), b = Buffer.from(url.searchParams.get('sig') || '')
      return a.length === b.length && timingSafeEqual(a, b)
    },
  }
}
