// The card extras (docs/feed.md → Extras): what the owner can do with a card beyond
// rating it. Each is his own request on one card and never makes a card, so none
// of them touches the refresh ledger: they work the same at 0 refreshes left.
//
// - explain: "Explain like I'm busy", one paragraph of context written by the agent.
// - collapse: a long thread, video or read as three key points.
// - saveToMemory: the card appended to one note in the notes repo (append only).
// - saveAsTask: the card as a local task (from the long-press menu only).
//
// Explain and collapse run on the Curator's account with no tools at all
// (feed/curator-run.ts): the card's text is the open web's. An answer is kept per
// card, so asking again reads it back instead of starting another run.
//
// Nothing here writes on its own: memory and tasks are written only from the
// owner's call on that card (the routes in ./http.ts), never from an edition, a
// refresh, the Curator or Wrapped.
import { clip } from '../cards/registry.ts'
import { CuratorUnavailable } from '../curator-run.ts'
import { withFeedTransaction } from '../db.ts'
import { FeedError } from '../service.ts'
import type { Curator } from '../service.ts'
import { todayKey } from '../../dates/day-keys.ts'
import { collapsePrompt, explainPrompt, readExplain, readPoints } from './prompts.ts'
import type { CardText } from './prompts.ts'

/** The note saved cards are appended to, inside the notes repo. */
export const MEMORY_NOTE = 'feed/saved.md'
/** A post this long (or a thread of several posts) offers the collapse. */
const LONG_POST = 280
/** A read at least this long offers the collapse. */
const LONG_READ_MINUTES = 3
const EXTRA_KINDS = new Set(['post', 'read', 'video', 'fact', 'onthisday'])

interface Ctx { actor?: string; auth?: string }

export interface CardExtras {
  /** What the card offers: Explain on any card made from an item, the collapse on long ones. */
  offers: { explain: boolean; collapse: boolean }
  explain: string | null
  points: string[] | null
  saved: { memory: boolean; task: boolean }
}

const parse = (s: string, fallback: any) => { try { return JSON.parse(s) } catch { return fallback } }

/** The type a card is drawn as: a wildcard's inner type, else its own. */
export const drawnType = (type: string, data: Record<string, any>) => (type === 'wildcard' ? String(data?.inner || 'post') : type)

/** Which extras a card offers, from its type and what it holds. */
export function offersFor(row: { type: string; item_id: string | null; title: string | null; data: Record<string, any>; item_data: Record<string, any>; minutes: number | null }) {
  const kind = drawnType(row.type, row.data)
  if (!row.item_id || !row.title || !EXTRA_KINDS.has(kind)) return { explain: false, collapse: false }
  const text = String(row.data?.text || row.item_data?.text || '')
  const thread = Array.isArray(row.item_data?.thread) ? row.item_data.thread.length : 0
  const minutes = Number(row.data?.minutes ?? row.minutes) || 0
  const collapse = kind === 'video' || (kind === 'post' && (text.length >= LONG_POST || thread >= 2)) || (kind === 'read' && minutes >= LONG_READ_MINUTES)
  return { explain: true, collapse }
}

export function createFeedExtras({
  db,
  feed,
  tz = 'UTC',
  curator = null,
  writeNote = null,
  createTask = null,
  actionLog = null,
  now = () => Date.now(),
  log = (..._: any[]) => {},
}: {
  db: any
  /** The Feed's service: whether it is on, and its reader for a read's article. */
  feed: { settings: () => { enabled: boolean }; reader: (cardId: string) => Promise<any>; openGame?: (cardId: string) => boolean }
  /** The owner's time zone: a saved card is stamped with his day, not UTC's. */
  tz?: string
  curator?: Curator | null
  /** Appends Markdown to a note in the notes repo (the bridge's writeBrainNote, append mode). */
  writeNote?: ((path: string, markdown: string) => Promise<unknown>) | null
  /** Creates a local task and returns its id (the bridge's todoService.create). */
  createTask?: ((input: { title: string; description: string }, ctx: Ctx) => Promise<string> | string) | null
  actionLog?: any
  now?: () => number
  log?: (...args: any[]) => void
}) {
  if (!db) throw new TypeError('createFeedExtras requires db')
  if (!feed) throw new TypeError('createFeedExtras requires feed')
  const running = new Map<string, Promise<CardExtras>>()

  const audit = (action: string, ctx: Ctx, extra: Record<string, unknown>) => {
    actionLog?.record?.({ action, actor: ctx.actor || 'owner', channel: 'web', status: 'ok', ...(ctx.auth ? { detail: { auth: ctx.auth } } : {}), ...extra })
  }

  const requireOn = () => {
    if (!feed.settings().enabled) throw new FeedError('FEED_OFF', 'The Feed is off. Turn it on in Settings → Feed.', 409)
  }

  function cardRow(cardId: string) {
    const r = db.prepare(`
      SELECT c.id, c.type, c.item_id, c.summary, c.data, i.title, i.url, i.author, i.source_id, i.summary AS item_summary, i.data AS item_data, i.minutes
      FROM cards c LEFT JOIN items i ON i.id = c.item_id WHERE c.id = ?
    `).get(String(cardId))
    if (!r) throw new FeedError('CARD_NOT_FOUND', 'No such card.', 404)
    return { ...r, data: parse(r.data, {}), item_data: parse(r.item_data || '{}', {}) }
  }

  /** A saved question without its answer would be a note about nothing. */
  const refuseOpenGame = (cardId: string) => {
    if (feed.openGame?.(cardId)) throw new FeedError('NOT_ANSWERED', 'Answer this one first.', 409)
  }

  /** What a card offers and what was already asked of it. Reads only. */
  function extrasOf(cardId: string): CardExtras {
    let row
    try { row = cardRow(cardId) } catch { return { offers: { explain: false, collapse: false }, explain: null, points: null, saved: { memory: false, task: false } } }
    const extras = db.prepare('SELECT kind, body FROM card_extras WHERE card_id = ?').all(row.id)
    const saves = new Set(db.prepare('SELECT kind FROM card_saves WHERE card_id = ?').all(row.id).map((s) => s.kind))
    const explain = extras.find((e) => e.kind === 'explain')?.body ?? null
    const points = extras.find((e) => e.kind === 'collapse')
    return {
      offers: offersFor(row),
      explain,
      points: points ? parse(points.body, null) : null,
      saved: { memory: saves.has('memory'), task: saves.has('task') },
    }
  }

  function cardText(row: any, body: string | null): CardText {
    return {
      type: drawnType(row.type, row.data),
      title: row.title || '',
      source: row.data?.site || row.data?.channel || row.data?.platform || row.source_id || null,
      author: row.author || row.data?.handle || null,
      url: row.url || null,
      summary: row.summary || row.item_summary || null,
      body,
    }
  }

  /** The longest text Totem already has for the card, without fetching anything. */
  function heldText(row: any): string | null {
    const d = row.item_data || {}
    if (typeof d.transcript === 'string' && d.transcript.trim()) return d.transcript
    if (Array.isArray(d.thread) && d.thread.length) return d.thread.map((p: any) => String(p?.text ?? p ?? '')).join('\n\n')
    if (d.reader?.blocks) return d.reader.blocks.map((b: any) => String(b?.text ?? '')).join('\n')
    if (typeof d.text === 'string' && d.text.trim()) return d.text
    return null
  }

  async function ask(prompt: string, purpose: string) {
    if (!curator) throw new FeedError('NO_CURATOR', 'This needs a Claude account set up in Settings → Providers.', 409)
    try {
      return await curator.run(prompt, { web: false, purpose })
    } catch (e) {
      if (e instanceof CuratorUnavailable) throw new FeedError('NO_CURATOR', e.message, 409)
      log(`feed: ${purpose} failed: ${e?.message || e}`)
      throw new FeedError('EXTRA_FAILED', 'That did not work this time. Try again in a moment.', 502)
    }
  }

  /** One run per card and kind at a time; a second ask while one runs waits for it. */
  function once(cardId: string, kind: string, fn: () => Promise<CardExtras>) {
    const key = `${cardId}:${kind}`
    const inFlight = running.get(key)
    if (inFlight) return inFlight
    const run = fn().finally(() => running.delete(key))
    running.set(key, run)
    return run
  }

  function store(cardId: string, kind: 'explain' | 'collapse', body: string) {
    db.prepare('INSERT INTO card_extras (card_id, kind, body, at) VALUES (?, ?, ?, ?) ON CONFLICT (card_id, kind) DO NOTHING').run(cardId, kind, body, now())
  }

  async function explain(cardId: string, ctx: Ctx = {}): Promise<CardExtras> {
    requireOn()
    const row = cardRow(cardId)
    if (!offersFor(row).explain) throw new FeedError('NOT_OFFERED', 'This card has nothing to explain.')
    if (db.prepare("SELECT 1 FROM card_extras WHERE card_id = ? AND kind = 'explain'").get(row.id)) return extrasOf(row.id)
    return once(row.id, 'explain', async () => {
      const text = readExplain(await ask(explainPrompt(cardText(row, heldText(row))), 'explain'))
      if (!text) throw new FeedError('EXTRA_FAILED', 'The answer came back empty. Try again in a moment.', 502)
      store(row.id, 'explain', text)
      audit('feed.explain', ctx, { target: `card:${row.id}`, summary: `explained: ${clip(row.title, 120)}` })
      return extrasOf(row.id)
    })
  }

  async function collapse(cardId: string, ctx: Ctx = {}): Promise<CardExtras> {
    requireOn()
    let row = cardRow(cardId)
    if (!offersFor(row).collapse) throw new FeedError('NOT_OFFERED', 'Only a long thread, video or read collapses to key points.')
    if (db.prepare("SELECT 1 FROM card_extras WHERE card_id = ? AND kind = 'collapse'").get(row.id)) return extrasOf(row.id)
    return once(row.id, 'collapse', async () => {
      // A read's article is fetched through the reader (its own guards), once.
      if (drawnType(row.type, row.data) === 'read' && !row.item_data?.reader?.blocks && row.url) {
        try { await feed.reader(row.id); row = cardRow(row.id) } catch { /* the summary will do */ }
      }
      const points = readPoints(await ask(collapsePrompt(cardText(row, heldText(row))), 'collapse'))
      if (!points) throw new FeedError('EXTRA_FAILED', 'The answer came back empty. Try again in a moment.', 502)
      store(row.id, 'collapse', JSON.stringify(points))
      audit('feed.collapse', ctx, { target: `card:${row.id}`, summary: `key points: ${clip(row.title, 120)}` })
      return extrasOf(row.id)
    })
  }

  /** The note a saved card becomes: a heading, where it came from, and what it said. */
  function memoryMarkdown(row: any, day: string) {
    const ex = extrasOf(row.id)
    const lines = [
      `## ${clip(row.title, 160).replace(/^#+\s*/, '')}`,
      '',
      `- Saved from the Feed on ${day}`,
      row.url ? `- ${row.url}` : '',
      row.author ? `- By ${clip(row.author, 80)}` : '',
    ].filter((l, i) => l || i === 1)
    const summary = row.summary || row.item_summary
    if (summary) lines.push('', clip(summary, 800))
    if (ex.explain) lines.push('', `Context: ${ex.explain}`)
    if (ex.points?.length) lines.push('', ...ex.points.map((p) => `- ${p}`))
    return lines.join('\n')
  }

  const dayOf = (t: number) => todayKey(t, tz)

  /** Append the card to the notes repo. Only from the owner's own tap on this card. */
  async function saveToMemory(cardId: string, ctx: Ctx = {}): Promise<CardExtras> {
    requireOn()
    const row = cardRow(cardId)
    if (!row.item_id || !row.title) throw new FeedError('NOT_OFFERED', 'Only a card made from one item can be saved.')
    refuseOpenGame(row.id)
    if (db.prepare("SELECT 1 FROM card_saves WHERE card_id = ? AND kind = 'memory'").get(row.id)) return extrasOf(row.id)
    if (!writeNote) throw new FeedError('NO_MEMORY', 'There is no notes repo to save to.', 409)
    return once(row.id, 'memory', async () => {
      await writeNote(MEMORY_NOTE, memoryMarkdown(row, dayOf(now())))
      db.prepare('INSERT INTO card_saves (card_id, kind, target, at) VALUES (?, ?, ?, ?) ON CONFLICT (card_id, kind) DO NOTHING').run(row.id, 'memory', MEMORY_NOTE, now())
      audit('feed.save.memory', ctx, { target: `card:${row.id}`, summary: `saved to memory (${MEMORY_NOTE}): ${clip(row.title, 120)}` })
      return extrasOf(row.id)
    })
  }

  /** The card as a local task. Only from the owner's long-press menu on this card. */
  async function saveAsTask(cardId: string, ctx: Ctx = {}): Promise<CardExtras & { taskId: string }> {
    requireOn()
    const row = cardRow(cardId)
    if (!row.item_id || !row.title) throw new FeedError('NOT_OFFERED', 'Only a card made from one item can become a task.')
    refuseOpenGame(row.id)
    const done = db.prepare("SELECT target FROM card_saves WHERE card_id = ? AND kind = 'task'").get(row.id)
    if (done) return { ...extrasOf(row.id), taskId: done.target }
    if (!createTask) throw new FeedError('NO_TASKS', 'Tasks are not available.', 409)
    const out = await once(row.id, 'task', async () => {
      const summary = row.summary || row.item_summary
      const description = [row.url, summary ? clip(summary, 600) : '', 'From the Feed.'].filter(Boolean).join('\n\n')
      // The task service audits the task it makes; this write is not logged twice.
      const taskId = await createTask({ title: clip(row.title, 200), description }, ctx)
      withFeedTransaction(db, () => {
        db.prepare('INSERT INTO card_saves (card_id, kind, target, at) VALUES (?, ?, ?, ?) ON CONFLICT (card_id, kind) DO NOTHING').run(row.id, 'task', String(taskId), now())
      })
      return extrasOf(row.id)
    })
    const target = db.prepare("SELECT target FROM card_saves WHERE card_id = ? AND kind = 'task'").get(row.id)?.target
    return { ...out, taskId: target }
  }

  return { extrasOf, explain, collapse, saveToMemory, saveAsTask }
}

export type FeedExtras = ReturnType<typeof createFeedExtras>
