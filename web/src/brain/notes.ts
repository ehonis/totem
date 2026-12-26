// The Brain page's list: the notes among the graph's nodes (GET /api/brain), grouped by
// folder. Pure, and one file for both clients: web/src/brain/notes.ts, byte for byte in
// mobile/src/lib/brain/notes.ts.

export interface BrainNote {
  path: string
  label: string
  /** What tells it apart under its folder's heading: a deeper folder, and its file when two there share a title. */
  hint: string | null
}
export interface BrainFolder { id: string; title: string; data: BrainNote[] }

/** The bridge files a note outside any folder under this name. */
const ROOT = 'root'
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })

/**
 * Folders and their notes, both by name, notes outside a folder last. With a filter, only
 * the notes whose title or path has every word of it.
 */
export function brainFolders(nodes: any, filter = ''): BrainFolder[] {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean)
  const folders = new Map<string, BrainNote[]>()
  for (const n of Array.isArray(nodes) ? nodes : []) {
    if (n?.type !== 'note' || typeof n.path !== 'string' || !n.path) continue
    const label = String(n.label || n.path)
    const text = `${label} ${n.path}`.toLowerCase()
    if (!words.every((w) => text.includes(w))) continue
    const folder = n.path.includes('/') ? n.path.split('/')[0] : ROOT
    const deeper = n.path.split('/').slice(1, -1).join('/')
    const notes = folders.get(folder) ?? []
    notes.push({ path: n.path, label, hint: deeper || null })
    folders.set(folder, notes)
  }
  return [...folders]
    .sort(([a], [b]) => (Number(a === ROOT) - Number(b === ROOT)) || byName(a, b))
    .map(([id, notes]) => {
      const rows = new Map<string, number>()
      const row = (n: BrainNote) => JSON.stringify([n.label, n.hint])
      for (const n of notes) rows.set(row(n), (rows.get(row(n)) ?? 0) + 1)
      const data = notes
        .map((n) => (rows.get(row(n)) === 1 ? n : { ...n, hint: n.path.split('/').slice(1).join('/') || n.path }))
        .sort((a, b) => byName(a.label, b.label) || byName(a.path, b.path))
      return { id, title: id === ROOT ? 'Other notes' : id, data }
    })
}

/** A note's text under its title: without the heading that would say the title twice. */
export function noteBody(markdown: string, title: string): string {
  const [, heading, rest] = /^\s*#[ \t]+(.+?)[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(markdown) ?? []
  return heading === title.trim() ? rest.replace(/^\s+/, '') : markdown
}
