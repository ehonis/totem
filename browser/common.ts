// Small helpers the agent browser and the read-only page load share.
import { plainUserAgent } from './pick.ts'

export class BrowserError extends Error {
  constructor(message) { super(message); this.name = 'BrowserError' }
}

/** "t3.chat" → https://t3.chat, "localhost:5173" → http://localhost:5173 (T3's rule). */
export function normalizeUrl(raw) {
  const s = String(raw || '').trim()
  if (!s) throw new BrowserError('A URL is required.')
  if (s.length > 2048) throw new BrowserError('That URL is longer than 2048 characters.')
  if (/^(about:blank|data:)/i.test(s)) return s
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    if (!/^https?:\/\//i.test(s)) throw new BrowserError(`Only http(s) URLs can be opened, not ${s.split(':')[0]}.`)
    return s
  }
  const host = s.split(/[/?#]/)[0].toLowerCase()
  const loopback = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0)(:\d+)?$/.test(host)
  return `${loopback ? 'http' : 'https'}://${s}`
}

/** The browser's user agent as an ordinary Chrome's, or undefined if it cannot say. */
export async function ownUserAgent(b) {
  try {
    const cdp = await b.newBrowserCDPSession()
    const { userAgent } = await cdp.send('Browser.getVersion')
    await cdp.detach().catch(() => {})
    return plainUserAgent(userAgent) || undefined
  } catch { return undefined }
}

export function cleanPlaywrightError(e) {
  const msg = String(e?.message || e)
  // Playwright's messages lead with the useful line and follow with a call log.
  const first = msg.split('\n=========================== logs')[0].split('\nCall log:')[0].trim()
  return first.replace(/^(locator|page|mouse|keyboard)\.\w+:\s*/i, '').slice(0, 1200)
}
