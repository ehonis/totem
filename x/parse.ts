// What the reader takes from an X profile page.
//
// First choice is the page's own data: the GraphQL answers X's app fetched for
// itself while the page loaded (`responses`, kept by readPage's `capture`). Those
// carry each post's id, author, text and time exactly, and survive a redesign of
// the markup. The DOM is read only when no such answer arrived
// (`extractXPage`, run inside the page). Neither touches the page: no clicks, no
// typing, nothing sent.

// Page globals: only touched inside extractXPage, which runs in the page.
declare const document: any

export interface XPost {
  id: string
  handle: string
  name: string | null
  text: string
  url: string
  at: number | null
  likes: number | null
  reposts: number | null
}

const MAX_TEXT = 1200
const clean = (s: unknown) => String(s ?? '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()

/** Every Tweet-shaped object in a GraphQL answer, at any depth (bounded). */
function* tweets(node: any, depth = 0): Generator<any> {
  if (!node || typeof node !== 'object' || depth > 40) return
  if (Array.isArray(node)) {
    for (const child of node) yield* tweets(child, depth + 1)
    return
  }
  if (typeof node.rest_id === 'string' && node.legacy && typeof node.legacy.full_text === 'string') {
    yield node
    // A quoted or reposted post inside is someone else's; it is not walked into.
    return
  }
  for (const value of Object.values(node)) yield* tweets(value, depth + 1)
}

function expand(text: string, legacy: any): string {
  let out = text
  for (const u of legacy?.entities?.urls || []) {
    if (u?.url && u?.expanded_url && /^https?:\/\//.test(u.expanded_url)) out = out.split(u.url).join(u.expanded_url)
  }
  // The trailing t.co link of attached media says nothing in text.
  for (const m of legacy?.entities?.media || []) if (m?.url) out = out.split(m.url).join('')
  return clean(out)
}

/**
 * Posts by `handle` from the page's GraphQL answers, newest first. Replies to
 * other people and reposts are left out: the card is what this person said.
 */
export function postsFromResponses(responses: { url: string; body: string }[] = [], handle: string, limit = 10): XPost[] {
  const want = String(handle).toLowerCase()
  const byId = new Map<string, XPost>()
  for (const r of responses) {
    let json: any
    try { json = JSON.parse(r.body) } catch { continue }
    for (const t of tweets(json)) {
      const legacy = t.legacy
      const user = t.core?.user_results?.result
      const screen = String(user?.core?.screen_name || user?.legacy?.screen_name || '')
      if (screen.toLowerCase() !== want) continue
      if (legacy.retweeted_status_result) continue
      if (legacy.in_reply_to_status_id_str && String(legacy.in_reply_to_screen_name || '').toLowerCase() !== want) continue
      if (!/^\d{1,25}$/.test(t.rest_id) || byId.has(t.rest_id)) continue
      const long = t.note_tweet?.note_tweet_results?.result?.text
      const text = expand(typeof long === 'string' && long ? long : legacy.full_text, legacy)
      if (!text) continue
      const at = Date.parse(legacy.created_at)
      byId.set(t.rest_id, {
        id: t.rest_id,
        handle: screen,
        name: clean(user?.core?.name || user?.legacy?.name || '') || null,
        text: text.slice(0, MAX_TEXT),
        url: `https://x.com/${screen}/status/${t.rest_id}`,
        at: Number.isFinite(at) ? at : null,
        likes: Number.isFinite(legacy.favorite_count) ? legacy.favorite_count : null,
        reposts: Number.isFinite(legacy.retweet_count) ? legacy.retweet_count : null,
      })
    }
  }
  return [...byId.values()].sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, limit)
}

/**
 * The fallback, run inside the page: each post article's text, author link and
 * time. Reads only.
 */
export function extractXPage({ limit = 10 } = {}) {
  const out = []
  for (const article of document.querySelectorAll('article[data-testid="tweet"]')) {
    if (out.length >= limit) break
    const textEl = article.querySelector('[data-testid="tweetText"]')
    const time = article.querySelector('time')
    const link = time ? time.closest('a[href*="/status/"]') : article.querySelector('a[href*="/status/"]')
    const href = link ? link.getAttribute('href') : ''
    const m = /^\/([A-Za-z0-9_]{1,15})\/status\/(\d{1,25})/.exec(href || '')
    if (!m || !textEl) continue
    out.push({ handle: m[1], id: m[2], text: String(textEl.innerText || '').slice(0, 1200), at: time ? time.getAttribute('datetime') : null })
  }
  return { posts: out }
}

/** The DOM fallback's rows as posts by `handle`. */
export function postsFromPage(data: any, handle: string, limit = 10): XPost[] {
  const want = String(handle).toLowerCase()
  const out: XPost[] = []
  for (const p of data?.posts || []) {
    if (String(p?.handle || '').toLowerCase() !== want || !/^\d{1,25}$/.test(String(p?.id || ''))) continue
    const text = clean(p.text).slice(0, MAX_TEXT)
    if (!text || out.some((o) => o.id === p.id)) continue
    const at = Date.parse(p.at)
    out.push({ id: p.id, handle: p.handle, name: null, text, url: `https://x.com/${p.handle}/status/${p.id}`, at: Number.isFinite(at) ? at : null, likes: null, reposts: null })
    if (out.length >= limit) break
  }
  return out
}
