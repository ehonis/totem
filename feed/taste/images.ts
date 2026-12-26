// A real design example's picture, fetched once by the bridge and kept under
// data/feed-taste/images/, so the owner's devices load it from Totem and never
// from the site (docs/feed.md → Taste training). Held to the reader's rules
// (feed/reader.ts): public addresses only, checked before each hop and pinned on
// the connection, every redirect checked, GET with no cookies, a size cap. Only
// PNG, JPEG, WebP and GIF are kept, by their first bytes as well as their type.
import { lookup as dnsLookup } from 'node:dns/promises'

import { assertPublic, pinnedFetch } from '../reader.ts'
import type { Resolve } from '../reader.ts'

export const MAX_IMAGE_BYTES = 4_000_000
const TIMEOUT_MS = 10_000

export type ImageExt = 'png' | 'jpg' | 'webp' | 'gif'

/** The image's kind from its first bytes, or null when it is not one Totem keeps. */
export function sniffImage(bytes: Uint8Array): ImageExt | null {
  const b = bytes
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg'
  if (b.length >= 12 && String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP') return 'webp'
  if (b.length >= 6 && String.fromCharCode(...b.slice(0, 4)) === 'GIF8') return 'gif'
  return null
}

/** PNG width and height from its header, for the card's aspect ratio; null for other kinds. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (sniffImage(bytes) !== 'png' || bytes.length < 24) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return { width: view.getUint32(16), height: view.getUint32(20) }
}

/**
 * Width and height from the image's own header (PNG, JPEG, GIF, WebP), for the
 * card's aspect ratio, so a tapped spot lands on the picture as drawn; null when
 * the header cannot be read.
 */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
  const kind = sniffImage(bytes)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const ok = (width: number, height: number) => (width > 0 && height > 0 && width < 100_000 && height < 100_000 ? { width, height } : null)
  try {
    if (kind === 'png') return pngSize(bytes)
    if (kind === 'gif' && bytes.length >= 10) return ok(view.getUint16(6, true), view.getUint16(8, true))
    if (kind === 'webp' && bytes.length >= 30) {
      const chunk = String.fromCharCode(...bytes.slice(12, 16))
      if (chunk === 'VP8X') return ok(1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)), 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)))
      if (chunk === 'VP8 ') return ok(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff)
      if (chunk === 'VP8L') { const b = view.getUint32(21, true); return ok((b & 0x3fff) + 1, ((b >> 14) & 0x3fff) + 1) }
      return null
    }
    if (kind === 'jpg') {
      // Walk the segments to the first start-of-frame marker.
      let at = 2
      while (at + 9 < bytes.length) {
        if (bytes[at] !== 0xff) return null
        // Any number of 0xFF fill bytes may come before a marker.
        if (bytes[at + 1] === 0xff) { at += 1; continue }
        const marker = bytes[at + 1]
        if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { at += 2; continue }
        const length = view.getUint16(at + 2)
        if ((marker >= 0xc0 && marker <= 0xcf) && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return ok(view.getUint16(at + 7), view.getUint16(at + 5))
        if (length < 2) return null
        at += 2 + length
      }
    }
  } catch { return null }
  return null
}

async function readCapped(r: Response, max: number): Promise<Buffer> {
  if (!r.body) return Buffer.alloc(0)
  const reader = r.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > max) throw new Error('the image is too large')
      chunks.push(value)
    }
  } finally {
    reader.cancel().catch(() => {})
  }
  return Buffer.concat(chunks)
}

export async function fetchPublicImage(rawUrl: string, { fetchImpl, resolve = dnsLookup as unknown as Resolve }: { fetchImpl?: typeof fetch; resolve?: Resolve } = {}): Promise<{ bytes: Buffer; ext: ImageExt }> {
  const get = fetchImpl || pinnedFetch(resolve)
  let url = new URL(rawUrl)
  for (let hop = 0; hop < 4; hop += 1) {
    await assertPublic(url, resolve)
    const r = await get(url.toString(), {
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { accept: 'image/png,image/jpeg,image/webp,image/gif', 'user-agent': 'Mozilla/5.0 (compatible; totem-reader/1.0)' },
    })
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
      r.body?.cancel().catch(() => {})
      url = new URL(r.headers.get('location'), url)
      continue
    }
    if (!r.ok) { r.body?.cancel().catch(() => {}); throw new Error(`the image answered ${r.status}`) }
    const type = r.headers.get('content-type') || ''
    if (type && !/^image\/(png|jpe?g|webp|gif)\b/i.test(type)) { r.body?.cancel().catch(() => {}); throw new Error('that link is not a picture') }
    const bytes = await readCapped(r, MAX_IMAGE_BYTES)
    const ext = sniffImage(bytes)
    if (!ext) throw new Error('that link is not a PNG, JPEG, WebP or GIF')
    return { bytes, ext }
  }
  throw new Error('too many redirects')
}
