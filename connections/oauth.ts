// What every browser sign-in Totem starts has in common (MCP servers in bridge.ts,
// Calendar, Gmail, Drive and YouTube): where the service sends the browser back, the
// state that guards that address, and the page it lands on. docs/connections.md.
//
// The callback is served before the sign-in gate, on the public address too: whoever
// approves may be in another browser. So the state is the whole guard. It is 192 random
// bits, claimed (used up) before anything is done with what came along, good for 15
// minutes, and only answers for the sign-in it was given out for.

import { randomBytes } from 'node:crypto'

export const SIGN_IN_TTL_MS = 15 * 60_000

/** The address of each kind of sign-in. A phone or a dashboard pastes one of these back. */
export const CALLBACK_PATHS = Object.freeze({
  mcp: '/mcp-oauth/callback',
  calendar: '/gcal-oauth/callback',
  gmail: '/gmail-oauth/callback',
  drive: '/drive-oauth/callback',
  youtube: '/youtube-oauth/callback',
})
export type CallbackKind = keyof typeof CALLBACK_PATHS

export const localRedirect = (port: number | string, path: string) => `http://localhost:${port}${path}`

/**
 * The public address with its scheme. Typed without one it means https, but this machine's
 * own name means http: nobody else can open that.
 */
export function withScheme(address: string): string {
  const text = address.trim()
  // `://`, because `localhost:8787` and `example.com:8443` read as a scheme too.
  if (!text || /^[a-z][a-z\d+.-]*:\/\//i.test(text)) return text
  let host = ''
  try { host = new URL(`http://${text}`).hostname } catch {}
  return `${/^((.+\.)?localhost\.?|127\.[\d.]+|0\.0\.0\.0|\[::1\])$/.test(host) ? 'http' : 'https'}://${text}`
}

/** The same path on Totem's public address, or '' unless that is a plain https address. */
export function publicRedirect(publicUrl: string, path: string): string {
  let url: URL
  try { url = new URL(withScheme(publicUrl)) } catch { return '' }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return ''
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}${path}`
}

/** What a dialog needs to know of a redirect. `redirectHost`/`redirectPort` are what older apps read. */
export function redirectInfo(redirectUri: string) {
  const url = new URL(redirectUri)
  return {
    redirectUri,
    redirectHost: url.hostname,
    redirectPort: url.port || (url.protocol === 'https:' ? '443' : '80'),
    // https is only ever the public address, which any browser can open.
    returns: url.protocol === 'https:',
  }
}

/**
 * Which sign-in a callback path belongs to, or null. An MCP server on the public
 * address has a path of its own (`…/callback/<server id>`): a code meant for one server
 * can then not be brought back with another's state (RFC 9700 §4.4, mix-up).
 */
export function callbackKind(path: string): CallbackKind | null {
  for (const [kind, at] of Object.entries(CALLBACK_PATHS)) if (path === at) return kind as CallbackKind
  return /^\/mcp-oauth\/callback\/[^/]+$/.test(path) ? 'mcp' : null
}

/** The callback in an address copied from the browser, or null when it isn't one. */
export function readCallback(address: unknown): { kind: CallbackKind; path: string; query: URLSearchParams } | null {
  const text = typeof address === 'string' ? address.trim() : ''
  if (!text || text.length > 16_384) return null
  let url: URL
  // Some browsers copy the address without its http://.
  try { url = new URL(/^https?:\/\//i.test(text) ? text : `http://${text}`) } catch { return null }
  // A public address with a path in front (https://example.com/totem) keeps it here.
  const at = url.pathname.search(/\/(mcp|gcal|gmail|drive|youtube)-oauth\/callback(\/|$)/)
  const path = at < 0 ? '' : url.pathname.slice(at)
  const kind = callbackKind(path)
  return kind && { kind, path, query: url.searchParams }
}

/** The sign-ins waiting for their browser to come back, by state. In memory: a restart ends them. */
export function createSignInStates<T extends object>({ ttl = SIGN_IN_TTL_MS, now = Date.now }: { ttl?: number; now?: () => number } = {}) {
  const waiting = new Map<string, { data: T; at: number }>()
  const get = (state: string) => {
    const s = waiting.get(state)
    if (s && now() - s.at >= ttl) waiting.delete(state)
    return waiting.has(state) ? s!.data : null
  }
  return {
    issue(data: T): string {
      for (const state of [...waiting.keys()]) get(state)
      const state = randomBytes(24).toString('base64url')
      waiting.set(state, { data, at: now() })
      return state
    },
    /** Look without using it up. */
    peek: get,
    /** Uses the state up, whatever comes of it: a second callback, even at the same moment, gets null. */
    claim(state: string): T | null {
      const data = get(state)
      waiting.delete(state)
      return data
    },
    drop(match: (data: T) => boolean) {
      for (const [state, s] of waiting) if (match(s.data)) waiting.delete(state)
    },
  }
}

export const USED_LINK = 'This sign-in link expired or was already used. Start again from Totem.'
export const WRONG_SIGN_IN = 'That address is from a different sign-in. Copy the one from the page this sign-in opened.'

/** An OAuth error code, for people to read. Nothing else a service sends is repeated: it can quote the code or a token. */
export function errorCode(value: unknown): string {
  return typeof value === 'string' && /^[a-z_]{1,40}$/.test(value) ? value : ''
}

/** Why a code exchange failed, from the answer's status and its `error`. */
export function exchangeProblem(status: number, body: any): string {
  const code = errorCode(body?.error)
  return `The service did not accept the sign-in (HTTP ${status}${code ? `, ${code}` : ''}). Start again from Totem.`
}

export interface CallbackResult { ok: boolean; message: string }

// The address of this page carries the code and state, so it is kept nowhere, sent to
// nobody as a referrer, and loads nothing.
export const CALLBACK_HEADERS = Object.freeze({
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
})

/** The page the browser lands on after the approval. */
export function callbackPage(result: CallbackResult): string {
  const title = result.ok ? 'Connected' : 'Sign-in problem'
  const color = result.ok ? '#1fbf85' : '#f0506e'
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${title}</title><style>body{margin:0;display:grid;place-items:center;min-height:100vh;` +
    `font:16px/1.5 -apple-system,system-ui,sans-serif;background:#0f1014;color:#e8e8ea}` +
    `.card{max-width:340px;padding:28px 24px;text-align:center}h1{font-size:18px;margin:0 0 8px;color:${color}}` +
    `p{color:#a0a0a8;font-size:14px;margin:0}</style></head><body><div class="card">` +
    `<h1>${title}</h1><p>${String(result.message || '').replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)}</p></div></body></html>`
}
