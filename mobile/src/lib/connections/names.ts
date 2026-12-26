// What a connection is called on screen. Most have a real name ("Google Calendar");
// a server added by its id alone ("my-server", "krakatoa") would otherwise read as a
// config key. Shared: mobile/src/lib/connections/names.ts is this file, byte for byte.

/** Ids that don't become their name by capitalising a word. */
const KNOWN = new Map(Object.entries({
  github: 'GitHub', gitlab: 'GitLab', t3code: 'T3 Code', posthog: 'PostHog', hubspot: 'HubSpot', paypal: 'PayPal',
  huggingface: 'Hugging Face', youtube: 'YouTube', linkedin: 'LinkedIn', whoop: 'WHOOP', openai: 'OpenAI',
  googledrive: 'Google Drive', googlecalendar: 'Google Calendar', homeassistant: 'Home Assistant', postgres: 'Postgres',
}))
const ACRONYMS = new Set(['ai', 'api', 'aws', 'ci', 'cli', 'crm', 'db', 'gcp', 'mcp', 'sql', 'ui', 'url'])

/** The connection's name as written; an id-like one becomes words, first one capitalised. */
export function displayName(name?: string | null, id?: string | null): string {
  const given = String(name || id || '').trim()
  if (!given || /[A-Z\s.:/]/.test(given)) return given
  const words = given.split(/[-_]+/).filter(Boolean)
  if (!words.length) return given
  const out: string[] = []
  for (let i = 0; i < words.length;) {
    // The longest run that is a known name: "home-assistant-mcp" holds one of two words.
    let end = words.length
    while (end > i && !KNOWN.has(words.slice(i, end).join(''))) end--
    if (end > i) { out.push(KNOWN.get(words.slice(i, end).join(''))!); i = end; continue }
    const w = words[i]
    out.push(ACRONYMS.has(w) ? w.toUpperCase() : i ? w : w[0].toUpperCase() + w.slice(1))
    i++
  }
  return out.join(' ')
}
