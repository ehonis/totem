// Taste training (docs/feed.md → Taste training): design and writing cards that
// teach Totem the owner's taste, the taste files they feed, and the weekly
// proposed edit to his design and writing skills.
//
// - Off until Settings → Feed › Taste training turns it on (and the Feed is on).
// - Taste cards never make an edition: feed/service.ts asks `draftsFor` only while
//   it writes an edition it was already allowed to build (the free one, or a
//   refresh that spent one), so at 0 refreshes there are none.
// - The pool is made ahead by the Curator's 4am run (`curatorStep`), outside the
//   Feed's build lock, through the Curator's own locked-down runner.
// - Real writing situations come from the owner's received messages, read on the
//   box; only their channel, audience and kind go into a prompt.
// - A skill is never written here. The weekly proposal is staged in the inbox
//   (`stage`, kind `skill`) and only the owner's accept in the dashboard writes it.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { cardType } from '../cards/index.ts'
import { withFeedTransaction } from '../db.ts'
import { ALL_CONTEXTS, contextKey } from './contexts.ts'
import type { Audience, Channel } from './contexts.ts'
import { buildTasteFiles, domainText, tasteDir, writeTasteFiles } from './files.ts'
import type { RatedCard, TasteState } from './files.ts'
import { imageSize, pngSize } from './images.ts'
import type { ImageExt } from './images.ts'
import {
  VARIATION_CSP, designFindPrompt, designVariationPrompt, readDrafts, readFoundDesigns, readSection, readVariation,
  skillSectionPrompt, writingDraftsPrompt,
} from './prompts.ts'
import { currentSection, sha256 } from './proposal.ts'
import type { SkillProposal } from './proposal.ts'
import { realSituations } from './situations.ts'
import type { Received } from './situations.ts'

/** How many of each domain the pool keeps ready. */
const POOL = { design: 3, writing: 3 }
/** About 70/30: a generated design is shown while generated ones are under this share. */
const GENERATED_SHARE = 0.3
const PROPOSAL_EVERY_DAYS = 7
const RATINGS_FOR_PROPOSAL = 5
const NOTE_MAX = 500
const MAX_REGIONS = 8
export const TASTE_IMAGE_NAME = /^[a-f0-9-]{36}\.(png|jpg|webp|gif)$/

export class TasteError extends Error {
  code: string
  status: number
  constructor(code: string, message: string, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}

export interface SkillFile { slug: string; path: string; text: string }

export interface TasteDeps {
  db: any
  /** The data folder; taste files and images go under `<dataDir>/feed-taste`. */
  dataDir: string
  now?: () => number
  actionLog?: any
  log?: (...args: any[]) => void
  /** The Curator's runner (bridge.ts runFeedCurator). Null: no taste cards are made. */
  run?: ((prompt: string, opts: { web: boolean; purpose: string }) => Promise<string>) | null
  /** The owner's recently received messages, read on the box (iMessage, Gmail). */
  readMessages?: () => Promise<Received[]>
  /** The owner's own email addresses, for telling a colleague from a client. */
  ownerAddresses?: () => Promise<string[]>
  /** A skill's file as it is on disk now, by slug; null when the owner has none. */
  skillFile?: (slug: string) => Promise<SkillFile | null>
  /** The slugs of the skills a proposal may edit: design, and the writing skill. */
  skills?: () => Promise<{ design: string | null; writing: string | null }>
  /** Stage a proposed skill edit in the inbox. Never writes the skill. */
  stage?: (proposal: SkillProposal) => Promise<{ id?: string; alreadyProposed?: { id: string; status: string } }>
  /** The inbox id of a proposal for this skill still waiting on the owner, or null. */
  openProposal?: (skill: string) => Promise<string | null>
  fetchImage?: (url: string) => Promise<{ bytes: Buffer; ext: ImageExt }>
  /** A page rendered to a PNG with nothing loaded but itself (browser/manager.ts renderPage). */
  render?: ((html: string, csp: string) => Promise<Buffer>) | null
  /** Whether the Feed itself is on. */
  feedOn?: () => boolean
}

interface Ctx { actor?: string; auth?: string }

const parse = (s: string, fallback: any) => { try { return JSON.parse(s) } catch { return fallback } }

export function createTasteService({
  db, dataDir, now = () => Date.now(), actionLog = null, log = () => {},
  run = null, readMessages = async () => [], ownerAddresses = async () => [],
  skillFile = async () => null, skills = async () => ({ design: null, writing: null }), stage = null, openProposal = async () => null,
  fetchImage = null, render = null, feedOn = null,
}: TasteDeps) {
  if (!db) throw new TypeError('createTasteService requires db')
  // The Feed's own switch, read from the same store unless a caller says otherwise.
  if (!feedOn) feedOn = () => getSetting('enabled', false) === true
  const dir = tasteDir(dataDir, 'feed-taste')
  const imagesDir = join(dir, 'images')

  const audit = (action: string, ctx: Ctx = {}, extra: Record<string, unknown> = {}) => {
    actionLog?.record?.({ action, actor: ctx.actor || 'owner', channel: 'web', status: 'ok', ...(ctx.auth ? { detail: { auth: ctx.auth } } : {}), ...extra })
  }

  /* ----------------------------------------------------------- settings */

  const getSetting = (key: string, fallback: any) => {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
    return row ? parse(row.value, fallback) : fallback
  }
  const putSetting = (key: string, value: unknown) =>
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value))

  /** Off on a fresh install: nothing is read, made or shown until the owner turns it on. */
  const enabled = () => getSetting('tasteEnabled', false) === true
  const settings = () => ({ enabled: enabled() })

  function setEnabled(value: unknown, ctx: Ctx = {}) {
    if (typeof value !== 'boolean') throw new TasteError('INVALID_SETTING', 'enabled must be true or false.')
    putSetting('tasteEnabled', value)
    audit('feed.taste.settings', ctx, { target: 'feed:taste', summary: `taste training ${value ? 'on' : 'off'}` })
    return settings()
  }

  /* ----------------------------------------------------- pool → editions */

  const ready = (domain: string) => db.prepare("SELECT * FROM taste_items WHERE domain = ? AND status = 'ready' ORDER BY created_at").all(domain)

  /** Of the last 30 cards a domain drew, the share Totem made up (1 before any). */
  function generatedShare(domain: 'design' | 'writing'): number {
    const rows = db.prepare("SELECT origin FROM taste_items WHERE domain = ? AND status = 'used' ORDER BY used_at DESC LIMIT 30").all(domain)
    return rows.length ? rows.filter((r) => r.origin === 'generated').length / rows.length : 1
  }

  /**
   * A real one first, but a made-up one whenever they have fallen under their share
   * of what was drawn: for writing that is how the contexts no received message
   * covers (Teams, say) are ever shown while real messages keep coming.
   */
  function pick(domain: 'design' | 'writing') {
    const rows = ready(domain)
    const generated = rows.filter((r) => r.origin === 'generated')
    const real = rows.filter((r) => r.origin === 'real')
    if (generated.length && (!real.length || generatedShare(domain) < GENERATED_SHARE)) return generated[0]
    return real[0] || null
  }

  function draftOf(row) {
    const type = row.domain === 'design' ? 'design' : 'writing'
    const payload = parse(row.data, {})
    const { skillDraft: _hidden, ...shown } = payload
    const data = cardType(type)?.compose?.([{ data: { ...shown, tasteId: row.id, origin: row.origin } } as any])
    return data ? { type, itemId: null, reason: null, summary: null, data } : null
  }

  /**
   * Taste cards for an edition feed/service.ts is writing, inside its transaction:
   * up to two (one of each) in the day's edition, one in a refresh (whichever
   * domain was shown less today), none for a prompt. Taken items are marked used.
   */
  function draftsFor(kind: 'edition' | 'refresh' | 'prompt', dayKey: string) {
    if (kind === 'prompt' || !enabled() || !feedOn()) return []
    const shownToday = (type: string) => db.prepare('SELECT COUNT(*) AS n FROM cards c JOIN editions e ON e.id = c.edition_id WHERE e.day_key = ? AND c.type = ?').get(dayKey, type).n
    const order = shownToday('design') <= shownToday('writing') ? ['design', 'writing'] : ['writing', 'design']
    const out = []
    for (const domain of order) {
      if (out.length >= (kind === 'edition' ? 2 : 1)) break
      const row = pick(domain as 'design' | 'writing')
      if (!row) continue
      const draft = draftOf(row)
      db.prepare("UPDATE taste_items SET status = ?, used_at = ? WHERE id = ?").run(draft ? 'used' : 'dropped', now(), row.id)
      if (draft) out.push(draft)
    }
    return out
  }

  /* -------------------------------------------------------------- ratings */

  function tasteOf(data: any): TasteState {
    const t = data?.taste || {}
    return {
      verdict: t.verdict === 'up' || t.verdict === 'down' ? t.verdict : null,
      pick: t.pick === 'a' || t.pick === 'b' ? t.pick : null,
      note: typeof t.note === 'string' && t.note ? t.note : null,
      regions: Array.isArray(t.regions) ? t.regions : [],
    }
  }

  const unit = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= 1 ? Math.round(n * 1000) / 1000 : null }
  const noteText = (v: unknown) => (v == null ? null : String(v).replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX) || null)

  /**
   * What the owner said on a taste card: `verdict` (up, down, or null to take it
   * back), `pick` (a or b, writing only), `note`, or `region` ({x, y, note}, 0–1
   * across and down the picture; design only). Kept on the card, logged, and the
   * taste files rebuilt. Works while the Feed is on, at any refresh count.
   */
  function rate(cardId: string, kind: unknown, value: unknown, ctx: Ctx = {}) {
    const card = db.prepare('SELECT id, type, data FROM cards WHERE id = ?').get(String(cardId))
    if (!card) throw new TasteError('CARD_NOT_FOUND', 'No such card.', 404)
    if (card.type !== 'design' && card.type !== 'writing') throw new TasteError('NOT_TASTE', 'Only taste cards take these.')
    const data = parse(card.data, {})
    const taste = tasteOf(data)
    let stored: unknown
    let revealed: 'a' | 'b' | null = null
    if (kind === 'verdict') {
      if (card.type !== 'design' || (value !== 'up' && value !== 'down' && value !== null)) throw new TasteError('INVALID_TASTE', 'verdict is up, down or null, on a design card.')
      taste.verdict = value as 'up' | 'down' | null
      stored = value
    } else if (kind === 'pick') {
      if (card.type !== 'writing' || (value !== 'a' && value !== 'b')) throw new TasteError('INVALID_TASTE', 'pick is a or b, on a writing card.')
      taste.pick = value
      stored = value
      const skillDraft = parse(db.prepare('SELECT data FROM taste_items WHERE id = ?').get(String(data.tasteId || ''))?.data || '{}', {}).skillDraft
      if (skillDraft === 'a' || skillDraft === 'b') revealed = skillDraft === 'a' ? 'b' : 'a'
    } else if (kind === 'note') {
      taste.note = noteText(value)
      stored = taste.note
    } else if (kind === 'region') {
      const v: any = value
      const x = unit(v?.x)
      const y = unit(v?.y)
      if (card.type !== 'design' || x == null || y == null) throw new TasteError('INVALID_TASTE', 'region is {x, y} from 0 to 1, on a design card.')
      if (taste.regions.length >= MAX_REGIONS) throw new TasteError('TOO_MANY_REGIONS', `${MAX_REGIONS} tapped spots at most on one card.`)
      const region = { x, y, note: noteText(v?.note) }
      taste.regions = [...taste.regions, region]
      stored = region
    } else {
      throw new TasteError('INVALID_TASTE', 'kind is verdict, pick, note or region.')
    }
    const next = { ...data, taste, ...(revealed ? { variant: revealed } : {}) }
    withFeedTransaction(db, () => {
      db.prepare('UPDATE cards SET data = ? WHERE id = ?').run(JSON.stringify(next), card.id)
      const context = card.type === 'writing' ? contextKey(data.channel, data.audience) : null
      db.prepare('INSERT INTO taste_ratings (card_id, item_id, domain, context, kind, value, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(card.id, db.prepare('SELECT id FROM taste_items WHERE id = ?').get(String(data.tasteId || ''))?.id ?? null, card.type, context, kind, JSON.stringify(stored), now())
    })
    // Words he typed stay out of the action log; only what kind of rating it was.
    audit('feed.taste.rate', ctx, { target: `card:${card.id}`, summary: `${card.type} card: ${kind === 'verdict' ? (value ? `thumbs ${value}` : 'verdict taken back') : kind === 'pick' ? `picked draft ${String(value).toUpperCase()}` : kind === 'note' ? 'a note' : 'a tapped spot'}` })
    try { rebuildFiles() } catch (e) { log(`feed taste: the taste files could not be written: ${e?.message || e}`) }
    return { id: card.id, type: card.type, data: next }
  }

  /* ----------------------------------------------------------- the files */

  function ratedCards(): RatedCard[] {
    return db.prepare("SELECT c.type, c.data, c.created_at, t.data AS pool FROM cards c LEFT JOIN taste_items t ON t.id = json_extract(c.data, '$.tasteId') WHERE c.type IN ('design', 'writing') AND json_extract(c.data, '$.taste') IS NOT NULL ORDER BY c.created_at DESC LIMIT 400")
      .all()
      .map((r) => {
        const data = parse(r.data, {})
        return { type: r.type, at: r.created_at, data, skillDraft: parse(r.pool || '{}', {}).skillDraft || null, taste: tasteOf(data) }
      })
  }

  function rebuildFiles() {
    const files = buildTasteFiles(ratedCards())
    writeTasteFiles(dir, files)
    return files
  }

  /* -------------------------------------------------------------- images */

  function saveImage(bytes: Buffer, ext: ImageExt): string {
    mkdirSync(imagesDir, { recursive: true, mode: 0o700 })
    const name = `${randomUUID()}.${ext}`
    const tmp = join(imagesDir, `${name}.tmp`)
    writeFileSync(tmp, bytes, { mode: 0o600 })
    renameSync(tmp, join(imagesDir, name))
    return name
  }

  /** A saved picture its item never took (a duplicate, or switched off meanwhile). */
  function dropImage(name: string) {
    try { unlinkSync(join(imagesDir, name)) } catch { /* already gone */ }
  }

  /** A stored picture's path, by its file name, or null. */
  function imagePath(name: string): string | null {
    if (!TASTE_IMAGE_NAME.test(String(name))) return null
    const path = join(imagesDir, name)
    return existsSync(path) ? path : null
  }

  /* ---------------------------------------------------------- the pool */

  // Every await (a Curator run, a fetch) can outlast a switch: each write checks again.
  const still = () => enabled() && feedOn()
  const insertItem = (domain: string, origin: string, context: string | null, ref: string | null, data: unknown) =>
    still() && db.prepare('INSERT INTO taste_items (id, domain, origin, context, ref, data, status, created_at) VALUES (?, ?, ?, ?, ?, ?, \'ready\', ?) ON CONFLICT DO NOTHING')
      .run(randomUUID(), domain, origin, context, ref, JSON.stringify(data), now()).changes > 0

  const filesNow = () => buildTasteFiles(ratedCards())

  async function prepareDesign(): Promise<string> {
    const rows = ready('design')
    const lines = []
    const notes = filesNow().get('design.md') || ''
    const realReady = rows.filter((r) => r.origin === 'real').length
    if (realReady < POOL.design - 1 && fetchImage) {
      const avoid = db.prepare("SELECT DISTINCT json_extract(data, '$.site') AS site FROM taste_items WHERE domain = 'design' AND origin = 'real' ORDER BY created_at DESC LIMIT 40").all().map((r) => r.site).filter(Boolean)
      const found = readFoundDesigns(await run(designFindPrompt({ count: 4, notes, avoid }), { web: true, purpose: 'taste-design' }), 4)
      let added = 0
      for (const d of found) {
        if (!still()) break
        if (db.prepare("SELECT 1 FROM taste_items WHERE domain = 'design' AND ref = ?").get(d.pageUrl)) continue
        try {
          const { bytes, ext } = await fetchImage(d.imageUrl)
          if (!still()) break
          const size = imageSize(bytes)
          const name = saveImage(bytes, ext)
          if (insertItem('design', 'real', null, d.pageUrl, { image: `/api/feed/taste/images/${name}`, ...size, title: d.title, site: d.site, pageUrl: d.pageUrl, notice: d.notice })) added += 1
          else dropImage(name)
        } catch (e) {
          log(`feed taste: skipped a design example (${String(e?.message || e).slice(0, 120)})`)
        }
      }
      lines.push(`${added} real design${added === 1 ? '' : 's'}`)
    }
    if (!rows.some((r) => r.origin === 'generated') && render && still()) {
      const base = db.prepare("SELECT data FROM taste_items WHERE domain = 'design' AND origin = 'real' ORDER BY created_at DESC LIMIT 1").get()
      const example = base ? parse(base.data, {}) : { title: 'A product landing page', site: 'a made-up product', notice: 'the hierarchy of the hero' }
      const variation = readVariation(await run(designVariationPrompt({ example, notes }), { web: false, purpose: 'taste-variation' }))
      const png = variation && still() ? await render(variation.html, VARIATION_CSP) : null
      if (png && still()) {
        const size = pngSize(png)
        const name = saveImage(png, 'png')
        if (insertItem('design', 'generated', null, null, { image: `/api/feed/taste/images/${name}`, ...size, title: variation.title, changed: variation.changed, notice: example.notice ? `A take on ${example.title}` : null })) lines.push('1 generated design')
        else dropImage(name)
      }
    }
    return lines.join(', ')
  }

  async function prepareWriting(): Promise<string> {
    if (!still()) return ''
    const rows = ready('writing')
    let need = POOL.writing - rows.length
    if (need <= 0) return ''
    const skill = await skills().then((s) => (s.writing ? skillFile(s.writing) : null)).catch(() => null)
    const files = filesNow()
    const notesFor = (channel: Channel, audience: Audience) => files.get(join('writing', `${contextKey(channel, audience)}.md`)) || ''
    let real = 0
    let generated = 0
    // Real situations first, newest first, each message once; but while no made-up
    // card waits, one place is kept for a context no message covers (Teams, a
    // manager), or a busy inbox would leave those untrained for good.
    const realRoom = rows.some((r) => r.origin === 'generated') ? need : Math.max(0, Math.min(need, POOL.writing - 1 - rows.filter((r) => r.origin === 'real').length))
    const messages = !still() ? [] : await readMessages().catch((e) => { log(`feed taste: no messages to learn from (${e?.message || e})`); return [] })
    for (const s of realSituations(messages, { now: now(), ownerAddresses: await ownerAddresses().catch(() => []) })) {
      if (need <= 0 || real >= realRoom || !still()) break
      if (db.prepare("SELECT 1 FROM taste_items WHERE domain = 'writing' AND ref = ?").get(s.ref)) continue
      // The prompt gets the context and the kind of message: never the words.
      const drafts = readDrafts(await run(writingDraftsPrompt({ channel: s.channel, audience: s.audience, situation: s.situation, real: true, skill: skill?.text || '', notes: notesFor(s.channel, s.audience) }), { web: false, purpose: 'taste-writing' }), { real: true })
      if (!drafts) continue
      if (insertItem('writing', 'real', contextKey(s.channel, s.audience), s.ref, shuffled({ ...drafts, channel: s.channel, audience: s.audience, situation: s.situation, from: s.from, incoming: s.text, scenario: '' }))) { real += 1; need -= 1 }
    }
    // Then made-up situations for the contexts covered least (Teams always is).
    const counts = new Map<string, number>()
    for (const r of db.prepare("SELECT context, COUNT(*) AS n FROM taste_items WHERE domain = 'writing' GROUP BY context").all()) counts.set(r.context, r.n)
    const pending = new Set(ready('writing').map((r) => r.context))
    const contexts = ALL_CONTEXTS.filter((c) => !pending.has(contextKey(c.channel, c.audience)))
      .sort((a, b) => (counts.get(contextKey(a.channel, a.audience)) || 0) - (counts.get(contextKey(b.channel, b.audience)) || 0))
    for (const c of contexts) {
      if (need <= 0 || !still()) break
      const situations = ['scheduling', 'request', 'question', 'update', 'thanks', 'apology', 'invitation', 'checking_in'] as const
      const situation = situations[(counts.get(contextKey(c.channel, c.audience)) || 0) % situations.length]
      const drafts = readDrafts(await run(writingDraftsPrompt({ channel: c.channel, audience: c.audience, situation, real: false, skill: skill?.text || '', notes: notesFor(c.channel, c.audience) }), { web: false, purpose: 'taste-writing' }), { real: false })
      if (!drafts) continue
      if (insertItem('writing', 'generated', contextKey(c.channel, c.audience), null, shuffled({ channel: c.channel, audience: c.audience, situation, ...drafts }))) { generated += 1; need -= 1 }
    }
    return [real ? `${real} writing card${real === 1 ? '' : 's'} from his messages` : '', generated ? `${generated} made-up writing card${generated === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ')
  }

  /**
   * The first draft follows the skill and the second is the variant `differs`
   * describes; which side each is shown on is chosen at random and kept off the
   * card until he picks (then `variant` names the letter shown for the variant).
   */
  function shuffled({ drafts, ...rest }: any) {
    const flip = Math.random() < 0.5
    const [skillText, variant] = drafts
    return {
      ...rest,
      drafts: flip ? [{ id: 'a', text: variant }, { id: 'b', text: skillText }] : [{ id: 'a', text: skillText }, { id: 'b', text: variant }],
      skillDraft: flip ? 'b' : 'a',
    }
  }

  /** Top up the pool. Each part fails on its own; the summary says what was made. */
  async function prepare(): Promise<string> {
    if (!enabled() || !feedOn() || !run) return ''
    const parts = []
    for (const [name, step] of [['design', prepareDesign], ['writing', prepareWriting]] as const) {
      try { const line = await step(); if (line) parts.push(line) } catch (e) {
        log(`feed taste: preparing ${name} cards failed (${e?.message || e})`)
        parts.push(`${name} cards failed: ${String(e?.message || e).slice(0, 120)}`)
      }
    }
    return parts.length ? `Taste cards: ${parts.join('; ')}.` : ''
  }

  /* --------------------------------------------------- weekly proposals */

  /**
   * Once a week per domain, with enough new ratings: a proposed taste section for
   * the skill, staged in the inbox for the owner. The skill is only read here.
   */
  async function propose(): Promise<string> {
    if (!enabled() || !feedOn() || !run || !stage) return ''
    const names = await skills().catch(() => ({ design: null, writing: null }))
    if (!still()) return ''
    const lines = []
    const files = rebuildFiles()
    for (const domain of ['design', 'writing'] as const) {
      const slug = names[domain]
      if (!slug) continue
      const last = db.prepare('SELECT at FROM taste_proposals WHERE domain = ? ORDER BY id DESC LIMIT 1').get(domain)
      if (last && now() - last.at < PROPOSAL_EVERY_DAYS * 86_400_000) continue
      const since = last?.at || 0
      // Cards rated, not taps: changing his mind five times on one card is one rating.
      const n = db.prepare('SELECT COUNT(DISTINCT card_id) AS n FROM taste_ratings WHERE domain = ? AND at > ?').get(domain, since).n
      if (n < RATINGS_FOR_PROPOSAL) continue
      try {
        // One waiting on him already: no run, and the week is not restarted.
        const waiting = await openProposal(slug).catch(() => null)
        if (waiting) { lines.push(`a proposal for /${slug} is already waiting (${waiting})`); continue }
        const file = await skillFile(slug)
        if (!file) { lines.push(`no /${slug} skill found to propose to`); continue }
        const current = currentSection(file.text)
        const reply = await run(skillSectionPrompt({ domain, skill: slug, skillBody: file.text, current, tasteFile: domainText(files, domain) }), { web: false, purpose: `taste-proposal-${domain}` })
        const out = readSection(reply)
        if (!out || out.section.trim() === current.trim()) { lines.push(`nothing new to propose for /${slug}`); continue }
        if (!still()) break
        const staged = await stage({ domain, skill: slug, baseHash: sha256(file.text), section: out.section, previous: current, why: out.why })
        if (!staged.id) { lines.push(`a proposal for /${slug} is already waiting (${staged.alreadyProposed?.id || '?'})`); continue }
        db.prepare('INSERT INTO taste_proposals (domain, skill, inbox_id, status, at) VALUES (?, ?, ?, ?, ?)').run(domain, slug, staged.id, 'staged', now())
        lines.push(`proposed a taste section for /${slug} (${staged.id})`)
      } catch (e) {
        log(`feed taste: the /${slug} proposal failed (${e?.message || e})`)
        lines.push(`the /${slug} proposal failed`)
      }
    }
    return lines.length ? `Taste: ${lines.join('; ')}.` : ''
  }

  /** The Curator's 4am step, after the edition is built and the build lock let go. */
  async function curatorStep(): Promise<string> {
    if (!enabled() || !feedOn()) return ''
    return [await prepare(), await propose()].filter(Boolean).join(' ')
  }

  /** For tests and Settings: what is waiting in the pool. */
  const poolCounts = () => ({ design: ready('design').length, writing: ready('writing').length })

  return { settings, setEnabled, enabled, draftsFor, rate, imagePath, prepare, propose, curatorStep, rebuildFiles, poolCounts, dir }
}

export type TasteService = ReturnType<typeof createTasteService>
