// A GET of an address the owner typed (an RSS feed), made the way the reader view
// makes its own (feed/reader.ts): public addresses only, checked before each hop
// and again on the connection itself, every redirect checked, the body read up to
// a cap. Never the bridge's own network, never a sign-in in the URL.
import { lookup as dnsLookup } from 'node:dns/promises'
import { assertPublic, pinnedFetch, readCapped } from '../reader.ts'
import type { Resolve } from '../reader.ts'

const TIMEOUT_MS = 10_000
const MAX_FEED_BYTES = 1_500_000

export async function guardedText(rawUrl: string, { accept = 'application/rss+xml, application/atom+xml, application/xml, text/xml', fetchImpl, resolve = dnsLookup as unknown as Resolve }: { accept?: string; fetchImpl?: typeof fetch; resolve?: Resolve } = {}): Promise<string> {
  const get = fetchImpl || pinnedFetch(resolve)
  let url = new URL(rawUrl)
  for (let hop = 0; hop < 4; hop += 1) {
    await assertPublic(url, resolve)
    const r = await get(url.toString(), { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept, 'user-agent': 'totem-bridge/1.0' } })
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
      r.body?.cancel().catch(() => {})
      url = new URL(r.headers.get('location'), url)
      continue
    }
    if (!r.ok) { r.body?.cancel().catch(() => {}); throw new Error(`HTTP ${r.status}`) }
    return readCapped(r, MAX_FEED_BYTES)
  }
  throw new Error('too many redirects')
}
