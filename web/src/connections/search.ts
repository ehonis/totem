// Settings → Connections: the one search box. Every kind of row on the page (data
// sources, MCP servers, accounts, built-in data, Claude tools, the catalog) is matched
// here, by name, id and host. Shared: mobile/src/lib/connections/search.ts is this
// file, byte for byte.

/** What a server is reached at: a URL's host, or the command a local one runs. */
export function hostOf(app: { url?: string; command?: string; package?: string }): string {
  if (app.url) return /^[a-z][a-z0-9+.-]*:\/\/(?:[^/?#@]*@)?([^/?#]+)/i.exec(app.url)?.[1] || app.url
  return [app.command, app.package].filter(Boolean).join(' ') || 'Local command'
}

// The host an address without its https:// starts with.
const DOMAIN = /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?=[/?#]|$)/i
const LOCAL = /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?=[/?#]|$)/i

// A pasted address is looked up by its host: the path rarely matches to the letter.
function words(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    .map((w) => (w.includes('://') ? hostOf({ url: w }) : (DOMAIN.exec(w) || LOCAL.exec(w))?.[0] ?? w))
}

/** Whether a row shows for this query: every word is somewhere in its fields. Everything matches an empty one. */
export function matches(query: string, fields: (string | null | undefined)[]): boolean {
  const hay = fields.filter(Boolean).join('\n').toLowerCase()
  return words(query).every((w) => hay.includes(w))
}

type App = { id: string; name?: string; url?: string; command?: string; package?: string; category?: string; description?: string }

/** An installed server or a catalog app; a catalog app is also found by what it is for. */
export const appFields = (app: App, shownName: string, catalog = false) =>
  [shownName, app.name, app.id, hostOf(app), ...(catalog ? [app.category, app.description] : [])]

/** The Accounts rows, which load on their own; `key` is the name each reports itself under. */
export const ACCOUNTS: { key: string; id: string; words: string }[] = [
  { key: 'Google Calendar', id: 'google-calendar', words: 'calendar.google.com' },
  { key: 'Gmail', id: 'gmail', words: 'google mail email mail.google.com' },
  { key: 'Google Drive', id: 'google-drive', words: 'sheets docs drive.google.com' },
  { key: 'WHOOP', id: 'whoop', words: 'sleep recovery bushido whoop.com' },
  { key: 'Strava', id: 'strava', words: 'rides runs bushido strava.com' },
  { key: 'Money', id: 'money', words: 'finance bank plaid plaid.com' },
  { key: 'Home Assistant', id: 'home-assistant', words: 'home lights homeassistant' },
]
export function accountMatches(query: string, key: string): boolean {
  const a = ACCOUNTS.find((x) => x.key === key)
  return !!a && matches(query, [a.key, a.id, a.words])
}

type ClaudeServer = { name: string; tools: { name: string }[] }
/** Claude's connectors: a server found by its name keeps all its tools, one found by a tool shows only those. */
export function claudeMatches<S extends ClaudeServer>(query: string, servers: S[], shownName: (s: S) => string): S[] {
  if (!query.trim()) return servers
  return servers.flatMap((s) => {
    if (matches(query, [shownName(s), s.name])) return [s]
    const tools = s.tools.filter((t) => matches(query, [t.name, shownName(s)]))
    return tools.length ? [{ ...s, tools }] : []
  })
}

// Endings with a company's own label in front: "acme.co.uk", "acme.vercel.app".
const SECOND_LEVEL = new Set(['ac', 'co', 'com', 'edu', 'gov', 'net', 'org'])
const SHARED_HOSTS = new Set(['fly.dev', 'github.io', 'herokuapp.com', 'netlify.app', 'onrender.com', 'pages.dev', 'vercel.app', 'workers.dev'])

/** What an address is called: the label before its ending, so mcp.example.com is "example". */
function hostLabel(host: string): string {
  if (/^[\d.]+$/.test(host)) return host
  const labels = host.toLowerCase().split('.')
  const [second, last] = labels.slice(-2)
  const long = labels.length > 2 && (SHARED_HOSTS.has(`${second}.${last}`) || (last.length === 2 && SECOND_LEVEL.has(second)))
  return labels[Math.max(0, labels.length - (long ? 3 : 2))]
}

/** The custom-server form as the search left it: an address becomes its URL, anything else its name. */
export function customFrom(query: string): { id: string; name: string; url: string } {
  const text = query.trim()
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
  const address = /^https?:\/\/\S+$/i.test(text) ? text
    : /\s/.test(text) ? '' : DOMAIN.test(text) ? `https://${text}` : LOCAL.test(text) ? `http://${text}` : ''
  if (!address) return { id: slug(text), name: text, url: '' }
  return { id: slug(hostLabel(hostOf({ url: address }).replace(/:\d+$/, ''))), name: '', url: address }
}
