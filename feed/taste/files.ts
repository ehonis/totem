// The taste files (docs/feed.md → Taste training): what the owner said on taste
// cards, one Markdown file per domain and, for writing, per context, under
// data/feed-taste/. They are rebuilt from the store after every rating, so they
// are always a plain reading of it. The weekly skill proposal reads them.
//
// They live only under the data folder: `tasteDir` refuses any folder outside it.
// And they carry no received message's words: a writing entry names the context,
// the kind of message and the drafts (written without seeing it), never what was
// received.
import { lstatSync, mkdirSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, relative, resolve, sep, isAbsolute } from 'node:path'

import { AUDIENCE_NAMES, CHANNEL_NAMES, SITUATIONS, contextKey, isAudience, isChannel, isSituation } from './contexts.ts'

/** `dir` resolved, and only when it is inside `dataDir`. */
export function tasteDir(dataDir: string, dir: string): string {
  const base = resolve(dataDir)
  const target = resolve(base, dir)
  const rel = relative(base, target)
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || rel.split(sep).includes('..')) throw new Error(`taste files live under the data folder, not ${target}`)
  return target
}

export interface TasteState {
  verdict: 'up' | 'down' | null
  pick: 'a' | 'b' | null
  note: string | null
  regions: { x: number; y: number; note: string | null }[]
}

export interface RatedCard {
  type: 'design' | 'writing'
  at: number
  data: Record<string, any>
  /** From the pool, never sent to a client: which draft followed the skill. */
  skillDraft?: 'a' | 'b' | null
  taste: TasteState
}

const day = (at: number) => new Date(at).toISOString().slice(0, 10)
const quote = (s: unknown, n = 300) => `"${String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n)}"`

export function designEntry(card: RatedCard): string {
  const d = card.data
  const t = card.taste
  const parts = [day(card.at), d.origin === 'generated' ? `generated variation${d.changed ? ` (changed: ${d.changed})` : ''}` : `real, ${d.site || 'web'}`, quote(d.title, 120)]
  if (d.notice) parts.push(`look at: ${d.notice}`)
  if (t.verdict) parts.push(t.verdict === 'up' ? 'liked' : 'disliked')
  if (t.note) parts.push(`note: ${quote(t.note)}`)
  for (const r of t.regions) parts.push(`tapped ${Math.round(r.x * 100)}% across, ${Math.round(r.y * 100)}% down${r.note ? `: ${quote(r.note, 200)}` : ''}`)
  return `- ${parts.join(' · ')}`
}

export function writingEntry(card: RatedCard): string {
  const d = card.data
  const t = card.taste
  const parts = [day(card.at), d.origin === 'real' ? 'a real message he received' : `made up: ${d.scenario || 'a situation'}`]
  if (isSituation(d.situation)) parts.push(SITUATIONS[d.situation].toLowerCase())
  const drafts = Array.isArray(d.drafts) ? d.drafts : []
  if (t.pick) {
    const chosen = drafts.find((x) => x.id === t.pick)
    const other = drafts.find((x) => x.id !== t.pick)
    const followed = card.skillDraft ? (card.skillDraft === t.pick ? 'the draft that follows the skill' : `the variant${d.differs ? ` (${d.differs})` : ''}`) : `draft ${t.pick.toUpperCase()}`
    parts.push(`picked ${followed}: ${quote(chosen?.text)}`, `over: ${quote(other?.text)}`)
  } else if (d.differs) {
    parts.push(`the drafts differed: ${d.differs}`)
  }
  // A note under a real message stays on the box with it: what he typed there
  // tends to echo what he received, and this file goes into the Curator's prompts.
  if (t.note) parts.push(d.origin === 'real' ? 'a note (kept on this box: it was about a message he received)' : `note: ${quote(t.note)}`)
  return `- ${parts.join(' · ')}`
}

const rated = (t: TasteState) => Boolean(t.verdict || t.pick || t.note || t.regions.length)

/** The files' contents: `design.md`, and `writing/<channel>-<audience>.md` per context rated. */
export function buildTasteFiles(cards: RatedCard[]): Map<string, string> {
  const files = new Map<string, string>()
  const newest = [...cards].filter((c) => rated(c.taste)).sort((a, b) => b.at - a.at)
  const design = newest.filter((c) => c.type === 'design').slice(0, 80)
  files.set('design.md', `# Design taste\n\nWhat the owner said on the Feed's design cards, newest first. Rebuilt by Totem after every rating.\n\n${design.map(designEntry).join('\n') || '(nothing rated yet)'}\n`)
  const byContext = new Map<string, RatedCard[]>()
  for (const c of newest.filter((x) => x.type === 'writing')) {
    if (!isChannel(c.data.channel) || !isAudience(c.data.audience)) continue
    const key = contextKey(c.data.channel, c.data.audience)
    if (!byContext.has(key)) byContext.set(key, [])
    byContext.get(key).push(c)
  }
  for (const [key, list] of byContext) {
    const { channel, audience } = list[0].data
    files.set(join('writing', `${key}.md`), `# Writing taste: ${CHANNEL_NAMES[channel]}, to ${AUDIENCE_NAMES[audience]}\n\nWhat the owner picked and said on the Feed's writing cards in this context, newest first. Rebuilt by Totem after every rating.\n\n${list.slice(0, 40).map(writingEntry).join('\n')}\n`)
  }
  return files
}

/** Write each file under `dir` (already checked by `tasteDir`), replaced whole. */
export function writeTasteFiles(dir: string, files: Map<string, string>) {
  for (const [name, text] of files) {
    const path = join(dir, name)
    if (relative(dir, path).startsWith('..')) throw new Error(`bad taste file name ${name}`)
    mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 })
    const tmp = `${path}.${process.pid}.tmp`
    writeFileSync(tmp, text, { mode: 0o600 })
    renameSync(tmp, path)
  }
  // A context whose last rating was cleared drops out of the files: its old file goes too.
  const writing = join(dir, 'writing')
  let names: string[] = []
  try { names = readdirSync(writing) } catch { return }
  for (const name of names) {
    if (!/^[a-z_]+-[a-z_]+\.md$/.test(name) || files.has(join('writing', name))) continue
    const path = join(writing, name)
    try { if (lstatSync(path).isFile()) unlinkSync(path) } catch { /* gone already */ }
  }
}

/** One domain's taste files as one text, for the weekly proposal. */
export function domainText(files: Map<string, string>, domain: 'design' | 'writing'): string {
  if (domain === 'design') return files.get('design.md') || ''
  return [...files].filter(([name]) => name.startsWith(`writing${sep}`) || name.startsWith('writing/')).map(([, text]) => text).join('\n')
}
