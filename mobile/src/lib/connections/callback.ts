// Finishing a sign-in from the address Safari could not open.
//
// A sign-in ends on /<kind>-oauth/callback: on Totem's public address, which Safari can
// open and which finishes it, or on http://localhost, which only the server can load. The
// address of that one is copied over and the bridge reads it (POST /api/sign-in/finish). A
// bridge from before that route has the same path loaded on it instead. The unguessable
// `state` in the query is that page's only guard, so nothing else may be loaded this way.
const CALLBACKS = ['/mcp-oauth/callback', '/gcal-oauth/callback', '/gmail-oauth/callback', '/drive-oauth/callback', '/youtube-oauth/callback']

// Read as the bridge reads it (connections/oauth.ts): also without its http://, or broken over two lines.
const parse = (pasted: string) => /^\s*(?:https?:\/\/)?[^/?#\s]+(\/[^?#\s]*)(\?[^#\s]*)?/i.exec((pasted || '').replace(/[\t\r\n]/g, ''))

/** Whether it is a sign-in's last page. A public one can have a path in front, and ends in the server's id. */
export function isCallback(pasted: string): boolean {
  const path = parse(pasted)?.[1]
  return !!path && (CALLBACKS.some((c) => path.endsWith(c)) || /\/mcp-oauth\/callback\/[^/]+$/.test(path))
}

/** The path an older bridge loads for a pasted localhost callback, or null. */
export function callbackPath(pasted: string): string | null {
  const m = parse(pasted)
  return m && CALLBACKS.includes(m[1]) ? `${m[1]}${m[2] || ''}` : null
}

const NOT_ONE = { ok: false, message: 'That isn’t the address of the last sign-in page. Copy all of it from Safari’s address bar.' }

export async function finishPasted(pasted: string, { ask, load }: {
  /** Hands the address to the bridge. */
  ask: () => Promise<{ ok: boolean; message: string }>
  /** Loads a path on the bridge, for one without that route. */
  load: (path: string) => Promise<{ ok: boolean; status: number; html: string }>
}): Promise<{ ok: boolean; message: string }> {
  if (!isCallback(pasted)) return NOT_ONE
  try {
    return await ask()
  } catch (e: any) {
    if (e?.status !== 404) return { ok: false, message: e?.message || String(e) }
  }
  const path = callbackPath(pasted)
  if (!path) return NOT_ONE
  try {
    const r = await load(path)
    const text = r.html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ')
      .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/\s+/g, ' ').trim()
    return { ok: r.ok, message: r.ok ? 'Signed in.' : (text.slice(0, 200) || `HTTP ${r.status}`) }
  } catch (e: any) {
    return { ok: false, message: e?.message || String(e) }
  }
}
