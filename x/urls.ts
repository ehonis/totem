// X addresses: the hosts a read may reach, a handle's one spelling, and the pages
// that mean X ended the session.

/** Hosts the reader's page loads may reach: X and its static CDN. Images are never loaded. */
export const X_HOSTS = Object.freeze(['x.com', 'twimg.com'])

/** The page's own GraphQL reads of a profile's posts, whose answers the reader keeps. */
export const X_DATA_RESPONSE = /^https:\/\/(x\.com|api\.x\.com)\/i\/api\/graphql\/[A-Za-z0-9_-]{1,64}\/(UserTweets|UserTweetsAndReplies|UserMedia)\?/

export class XUrlError extends Error {
  declare status: number
  constructor(message: string) { super(message); this.name = 'XUrlError'; this.status = 400 }
}

const HANDLE = /^[A-Za-z0-9_]{1,15}$/
const RESERVED = new Set(['home', 'explore', 'search', 'i', 'login', 'logout', 'settings', 'messages', 'notifications', 'compose', 'intent', 'share', 'account', 'tos', 'privacy'])

/** "@theo", "theo", "https://x.com/theo/status/1" → "theo". Anything else is refused. */
export function normalizeHandle(raw: unknown): string {
  let text = String(raw ?? '').trim()
  if (!text) throw new XUrlError('An X handle is required.')
  if (text.length > 200) throw new XUrlError('That is too long to be an X handle.')
  const m = /^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/([^/?#]+)/i.exec(text)
  if (m) text = m[1]
  text = text.replace(/^@/, '')
  if (!HANDLE.test(text) || RESERVED.has(text.toLowerCase())) throw new XUrlError(`Not an X handle: ${text.slice(0, 40)}`)
  return text
}

export const profileUrl = (handle: string) => `https://x.com/${normalizeHandle(handle)}`

export const postUrl = (handle: string, id: string) => `https://x.com/${normalizeHandle(handle)}/status/${/^\d{1,25}$/.test(id) ? id : '0'}`

/** Where X sends a browser it has signed out (or never signed in), or anywhere off X. */
export function signedOutPath(url: string): boolean {
  let u: URL
  try { u = new URL(String(url)) } catch { return true }
  if (!/(^|\.)x\.com$/i.test(u.hostname)) return true
  return /^\/(i\/flow\/(login|signup)|login|logout|account\/access|i\/flow\/consent_flow)(\/|$)/i.test(u.pathname)
}
